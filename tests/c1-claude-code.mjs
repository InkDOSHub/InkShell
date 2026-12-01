// C1 (measure): can the terminal install and run Claude Code? Node 24 + unkernel guest (Alpine aarch64, host sockets), CI only.
// Same engine and guest as the page (the page's network goes through a Wisp relay; here the guest uses host sockets, so
// a relay-only failure is NOT covered). No API key anywhere: only --version / --help. Every step has its own timeout
// (300 s) and the script never fails on a guest step: it records where each step stops. MEM = guest MiB (default 3072).
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledBoot, createImageFromKwsparse, createKernel, directBackend, fetchDistro, openDisk } from 'unkernel';

const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const MEM = +(process.env.MEM || 3072);
const rows = [];
const summary = (l) => { console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n'); };

const work = mkdtempSync(join(tmpdir(), 'c1-'));
const mod = await WebAssembly.compile(readFileSync(join(dirname(fileURLToPath(import.meta.resolve('unkernel'))), 'unkernel.wasm')));
const dataImg = join(work, 'data.img');
await createImageFromKwsparse(dataImg, bundledBoot(mod).datadisk);
const t0 = performance.now();
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: MEM, net: directBackend(), disks: [await openDisk(dataImg)] });
console.log(`boot ${((performance.now() - t0) / 1000).toFixed(1)} s, guest memory ${MEM} MiB`);

async function sh(name, cmd, t = 300) {
  const s0 = performance.now();
  let r;
  try { r = await vm.exec('timeout', [String(t), 'sh', '-c', cmd], { user: 'root' }); }
  catch (e) { r = { stdout: '', stderr: 'exec error: ' + e.message, exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).trim();
  const sec = (performance.now() - s0) / 1000;
  const shown = out.length > 5000 ? out.slice(0, 1200) + '\n[...]\n' + out.slice(-3500) : out;
  console.log(`\n=== ${name}\n$ ${cmd}\n${shown}\n(exit ${r.exitCode}${r.exitCode === 124 ? ' = timeout ' + t + ' s' : ''}, ${sec.toFixed(1)} s)`);
  rows.push({ name, code: r.exitCode, sec, last: out.split('\n').filter(Boolean).slice(-1)[0] || '' });
  return { out, code: r.exitCode };
}

await sh('guest', 'uname -a; cat /etc/alpine-release; free -m; df -m / | tail -1; nproc; ldd --version 2>&1 | head -1');
// Claude Code on Alpine (musl) needs libgcc, libstdc++, ripgrep (Anthropic docs)
const apk = await sh('apk add nodejs npm libgcc libstdc++ ripgrep curl bash', 'apk add nodejs npm libgcc libstdc++ ripgrep curl bash 2>&1 | tail -5');
const node = await sh('node --version, npm --version, arch', 'node --version; npm --version; node -p "process.arch+\' \'+process.platform+\' \'+process.versions.v8"');
await sh('npm registry reachable (npm view)', 'npm view @anthropic-ai/claude-code version engines optionalDependencies --json 2>&1 | head -30', 120);
const inst = await sh('npm i -g @anthropic-ai/claude-code', 'export DISABLE_AUTOUPDATER=1; npm i -g @anthropic-ai/claude-code --no-audit --no-fund --loglevel=http 2>&1 | tail -25; ls -la $(npm root -g)/@anthropic-ai/ 2>&1 | head; du -sm $(npm root -g)/@anthropic-ai 2>&1');
await sh('claude --version (npm)', 'export DISABLE_AUTOUPDATER=1 USE_BUILTIN_RIPGREP=0; command -v claude; claude --version 2>&1 | head -5', 120);
await sh('claude --help (npm)', 'export DISABLE_AUTOUPDATER=1 USE_BUILTIN_RIPGREP=0; claude --help 2>&1 | head -8', 120);
await sh('free + dmesg after npm', 'free -m; dmesg 2>/dev/null | grep -i -E "oom|out of memory|killed process|segfault|unhandled" | tail -5; echo done');

// native installer (documented: curl -fsSL https://claude.ai/install.sh | bash); fetch first so the stop point is visible
await sh('native installer: download install.sh', 'curl -fsSL -o /tmp/install.sh https://claude.ai/install.sh; echo rc=$?; wc -c /tmp/install.sh; head -c 600 /tmp/install.sh', 120);
await sh('native installer: bash install.sh', 'export DISABLE_AUTOUPDATER=1; bash /tmp/install.sh 2>&1 | tail -25; ls -la ~/.local/bin ~/.local/share/claude 2>&1 | head');
await sh('claude --version (native)', 'export DISABLE_AUTOUPDATER=1 USE_BUILTIN_RIPGREP=0; ~/.local/bin/claude --version 2>&1 | head -5', 120);
await sh('final memory', 'free -m; ps | head -5');

let md = `### C1 Claude Code on the unkernel guest (guest ${MEM} MiB, boot ${((performance.now() - t0) / 1000).toFixed(0)} s)\n\n| step | exit | s | last line |\n|---|---|---|---|\n`;
for (const r of rows) md += `| ${r.name} | ${r.code} | ${r.sec.toFixed(0)} | ${r.last.replace(/\|/g, '/').slice(0, 90)} |\n`;
summary(md);
await vm.stop();
process.exit(0);
