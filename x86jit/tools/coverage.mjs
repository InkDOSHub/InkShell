// Static decoder coverage: decode every instruction address objdump lists and count failures by mnemonic.
// usage: objdump -d --no-show-raw-insn -M intel PROG > dis.txt; node tools/coverage.mjs PROG dis.txt
import { readFileSync } from 'node:fs';
import { makeMachine, loadElf, decode } from '../x86.mjs';
const [prog, dis] = process.argv.slice(2);
const m = makeMachine();
loadElf(m, readFileSync(prog));
let ok = 0,
  bad = 0;
const miss = new Map();
for (const line of readFileSync(dis, 'utf8').split('\n')) {
  const t = /^\s+([0-9a-f]+):\t(\S+)(?:\s+(\S+))?/.exec(line);
  if (!t) continue;
  let mn = t[2];
  if (/^(rep|repz|repnz|lock|data16|bnd|notrack|cs|ds)$/.test(mn)) mn += ' ' + (t[3] || '');
  try {
    decode(m, BigInt('0x' + t[1]));
    ok++;
  } catch {
    bad++;
    miss.set(mn, (miss.get(mn) || 0) + 1);
  }
}
console.log(JSON.stringify({ decoded: ok, failed: bad, pct: +((100 * ok) / (ok + bad)).toFixed(2) }));
console.log(
  [...miss]
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}:${v}`)
    .join(' '),
);
