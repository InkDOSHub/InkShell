// What: which instructions of real binaries x86jit's decoder rejects. objdump -d each file, feed every instruction's
// bytes to cpu/decode.mjs, and list the rejected mnemonics with counts, one example and the decoder's message.
// usage: node tools/decode-inventory.mjs FILE...   (x86-64 host with binutils; e.g. /usr/lib/x86_64-linux-gnu/libc.so.6)
// objdump also disassembles data in text sections, so rare odd mnemonics (in, out, lret, ...) are often not code.
// VEX/EVEX (c4, c5, 62 prefixes) are AVX and later, which x86jit does not have (CPUID does not offer them).
import { execFileSync } from 'node:child_process';
import { decode } from '../cpu/decode.mjs';
import { lin, makeMachine } from '../cpu/machine.mjs';
import { BASE } from '../cpu/consts.mjs';

const m = makeMachine(),
  at = lin(BASE);
for (const f of process.argv.slice(2)) {
  const out = execFileSync('objdump', ['-d', '-w', f], { maxBuffer: 1 << 30 }).toString();
  const bad = new Map();
  let n = 0,
    nb = 0;
  for (const line of out.split('\n')) {
    const p = line.split('\t');
    if (p.length < 3) continue;
    const bytes = p[1]
        .trim()
        .split(' ')
        .map((h) => parseInt(h, 16)),
      mn = p[2].trim().split(/\s+/)[0];
    if (mn === '(bad)' || bytes.some(isNaN)) continue;
    n++;
    m.u8.fill(0x90, at, at + 32);
    m.u8.set(bytes, at);
    let msg = '';
    try {
      const I = decode(m, BASE);
      if (I.len !== bytes.length) msg = `length ${I.len}, objdump ${bytes.length}`;
    } catch (e) {
      msg = e.message.replace(/ at 0x[0-9a-f]+/, '');
    }
    if (!msg) continue;
    nb++;
    const r = bad.get(mn) || { n: 0, ex: p[1].trim(), msg };
    r.n++;
    bad.set(mn, r);
  }
  console.log(`## ${f}: ${n} instructions, ${nb} not decoded`);
  for (const [k, r] of [...bad].sort((a, b) => b[1].n - a[1].n))
    console.log(`  ${k.padEnd(16)} ${String(r.n).padStart(7)}  ${r.ex.padEnd(30)} ${r.msg}`);
}
