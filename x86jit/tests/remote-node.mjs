// X86-M3 quick check of remote.mjs with a fake stub (Node): the stub's buffer is a 2 MB array at a made-up
// address; the fake makes write/getcwd/openat/read/fstat/close with Node. Runs hello and sum_reg.10000000 in
// flat JIT mode with m.remote set and checks their output. Ends with === SUMMARY ===.
import fs from 'node:fs';
import { makeMachine, loadElf, run, resetCaches } from '../core.mjs?v=7';
import { remoteBackend } from '../remote.mjs?v=1';
const dir = new URL('./bin/', import.meta.url).pathname,
  BASE = 0x7f0000000000,
  SIZE = 1 << 20,
  buf = new Uint8Array(2 << 20);
const calls = new Map();
function fakeStub(out) {
  return (nr, a, d, outLen) => {
    calls.set(nr, (calls.get(nr) || 0) + 1);
    if (d) buf.set(d);
    const at = (p) => p - BASE,
      str = (p) => {
        const o = at(p);
        let e = o;
        while (buf[e]) e++;
        return Buffer.from(buf.subarray(o, e)).toString();
      };
    let r;
    try {
      switch (nr) {
        case 1:
          r =
            a[0] === 1
              ? (out.push(Buffer.from(buf.subarray(at(a[1]), at(a[1]) + a[2])).toString()), a[2])
              : fs.writeSync(a[0], buf, at(a[1]), a[2]);
          break;
        case 0:
          r = fs.readSync(a[0], buf, at(a[1]), a[2], null);
          break;
        case 79: {
          const s = Buffer.from('/fake/cwd\0');
          buf.set(s, at(a[0]));
          r = s.length;
          break;
        }
        case 257:
          r = fs.openSync(str(a[1]), 'r');
          break;
        case 3:
          fs.closeSync(a[0]);
          r = 0;
          break;
        default:
          r = -38;
      }
    } catch (e) {
      r = -(e.errno ? Math.abs(e.errno) : 5);
    }
    return { r, out: outLen ? buf.slice(0, outLen) : null };
  };
}
const res = [],
  fails = [];
for (const [name, want] of [
  ['hello', 'hello from x86-64 (x86jit)\ncwd: /fake/cwd\n'],
  ['sum_reg.10000000', '50000005000000\n'],
]) {
  resetCaches();
  const out = [],
    m = makeMachine({});
  loadElf(m, fs.readFileSync(dir + name), [name], []);
  m.remote = remoteBackend(fakeStub(out), BASE, SIZE);
  const t0 = performance.now();
  run(m, { mode: 'jit' });
  const ms = performance.now() - t0;
  const got = out.join('') + m.out.join(''),
    ok = got === want && m.exited === 0;
  if (!ok) fails.push(`${name}: ${JSON.stringify(got)} code ${m.exited}`);
  res.push(`| ${name} | ${ok ? 'yes' : 'NO'} | ${m.exited} | ${ms.toFixed(0)} |`);
}
console.log(
  '=== SUMMARY ===\nx86jit remote backend, fake stub (Node)\n| program | output = native | exit | ms |\n|---|---|---|---|\n' +
    res.join('\n'),
);
console.log('stub calls by nr: ' + JSON.stringify(Object.fromEntries(calls)));
console.log(fails.length ? 'FAIL: ' + fails.join(' / ') : 'OK');
process.exit(fails.length ? 1 : 0);
