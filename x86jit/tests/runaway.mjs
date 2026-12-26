// X86-STEAM-RIP: run-node's MAXRSS guard. A tiny static ELF jumps into 64 MB of zeroed bss; x86jit runs the zeros as
// "add [rax],al" block after block, keeping each new block, so memory climbs without a syscall (steamcmd's runaway
// after #994). With MAXRSS the run must stop with "ERROR runaway at rip=..." and a rip inside the bss, in jit and interp.
// MIT, clean room: the ELF layout from the System V ABI, the two instructions from the Intel SDM.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const BASE = 0x400000,
  BSS = 0x401000,
  BSS_LEN = 64 << 20,
  CODE = 0x78;
const elf = Buffer.alloc(0x88);
elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1], 0); // ELF64, little-endian, version 1
elf.writeUInt16LE(2, 16); // ET_EXEC
elf.writeUInt16LE(62, 18); // x86-64
elf.writeUInt32LE(1, 20);
elf.writeBigUInt64LE(BigInt(BASE + CODE), 24); // entry
elf.writeBigUInt64LE(64n, 32); // phoff
elf.writeUInt16LE(64, 52);
elf.writeUInt16LE(56, 54);
elf.writeUInt16LE(1, 56); // one program header
elf.writeUInt32LE(1, 64); // PT_LOAD
elf.writeUInt32LE(7, 68); // rwx
elf.writeBigUInt64LE(BigInt(BASE), 80); // vaddr
elf.writeBigUInt64LE(BigInt(BASE), 88);
elf.writeBigUInt64LE(0x88n, 96); // filesz
elf.writeBigUInt64LE(BigInt(BSS - BASE + BSS_LEN), 104); // memsz: the zeroed bss follows
elf.writeBigUInt64LE(0x1000n, 112);
// lea rax, [rip + (BSS - next)]; jmp rax
elf.set([0x48, 0x8d, 0x05], CODE);
elf.writeInt32LE(BSS - (BASE + CODE + 7), CODE + 3);
elf.set([0xff, 0xe0], CODE + 7);
const dir = mkdtempSync(tmpdir() + '/runaway-'),
  prog = dir + '/runaway';
writeFileSync(prog, elf, { mode: 0o755 });

let ok = 0,
  fail = 0;
for (const mode of ['jit', 'interp']) {
  const t0 = Date.now();
  const r = spawnSync('node', [here + '/../run-node.mjs', prog], {
    env: { ...process.env, MODE: mode, MAXRSS: process.env.CAP || '400' },
    encoding: 'utf8',
    timeout: 90000,
  });
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  const m = (r.stderr || '').match(
    /^ERROR runaway at rip=([0-9a-f]+) \(RSS (\d+) MB > \d+ MB; last 16 block starts ([0-9a-f ]+)\)$/m,
  );
  const rip = m ? parseInt(m[1], 16) : -1;
  const starts = m
    ? m[3]
        .trim()
        .split(' ')
        .map((x) => parseInt(x, 16))
    : [];
  const inBss = (a) => a >= BSS && a < BSS + BSS_LEN;
  if (m && inBss(rip) && starts.length === 16 && starts.every(inBss)) {
    ok++;
    console.log(`OK ${mode}: stopped at rip=${m[1]} after ${s} s, RSS ${m[2]} MB, last 16 block starts in the bss`);
  } else {
    fail++;
    const why = r.error ? r.error.code : `exit ${r.status} signal ${r.signal}`;
    console.log(`FAIL ${mode}: no runaway stop inside the bss (${why}, ${s} s): ${(r.stderr || '').slice(-200)}`);
  }
}
rmSync(dir, { recursive: true });
console.log('=== SUMMARY ===');
console.log(`${fail ? 'FAIL' : 'OK'} runaway guard: ${ok}/2 modes stop with the rip (MAXRSS=400)`);
process.exit(fail ? 1 : 0);
