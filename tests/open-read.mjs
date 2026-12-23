// OPEN-READ: a read-only open of a small regular file is ONE call of the guest stub (nr 1003: openat + fstat + the whole file
// up to 64 KiB) instead of ~7 (openat, 2x fstat, 3 reads, ...). realbench's backup step: GNU diff -r of Lua's 75 files was
// 10x BusyBox (~16 bridge calls per file pair). Before (INK_NOOPENREAD=1 in the program's environment) vs after, same guest,
// through InkShell's own bridge (serveInkWasi) in Node. Outputs must be identical before/after and match BusyBox.
// node tests/open-read.mjs DIR   (DIR from tests/m3-prep.sh DIR tar gzip diffutils hashtools, plus DIR/lua.tgz; needs `npm i unkernel@<pinned>`)
import { appendFileSync, writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
const sh = async (cmd) => {
  const t0 = performance.now(); let r;
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout: 600000 }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), ms: Math.round(performance.now() - t0) };
};
const inst = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay >/dev/null 2>&1; cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && export INKSOC_RETRY_WAIT=0 INKSOC_LIMIT_WAIT=0 && apk add tar gzip diffutils hashtools 2>&1 | grep -c "^OK"');
const prep = await sh('mkdir -p w && cd w && tar -xzf /mnt/m3/lua.tgz && mkdir r && tar -xzf /mnt/m3/lua.tgz -C r && cp -r lua-5.4.6 work && ' +
  'for f in work/src/*.c; do sed "s/lua_State/LuaState/g" "$f" > "$f.new" && mv "$f.new" "$f"; done; cat lua-5.4.6/src/*.c > big.c; : > e0; ' +
  'head -c 65535 big.c > e64m; head -c 65536 big.c > e64; head -c 65537 big.c > e64p; echo prep ok');
console.log(inst.out, prep.out);
// [name, WASM command, BusyBox command giving the same output (or '')]
const C = [
  ['diff -r same', 'diff -r lua-5.4.6 r/lua-5.4.6; echo rc=$?', 'busybox diff -r lua-5.4.6 r/lua-5.4.6; echo rc=$?'],
  ['diff -r changed', 'diff -r lua-5.4.6 work | grep -c "^>"', 'busybox diff -r lua-5.4.6 work | grep -c "^+[^+]"'],
  ['sha256sum 75 files', 'sha256sum lua-5.4.6/*/* 2>/dev/null', 'busybox sha256sum lua-5.4.6/*/* 2>/dev/null'],
  ['sha256sum edges', 'sha256sum e0 e64m e64 e64p big.c', 'busybox sha256sum e0 e64m e64 e64p big.c'],
  ['sha256sum /proc', 'sha256sum /proc/version', 'busybox sha256sum /proc/version'],
  ['cmp edges', 'cmp e64 e64p; echo rc=$?; cmp e64m e64m; echo rc=$?', ''],
  ['backup step', 'tar -czf b.tgz lua-5.4.6 work && rm -rf rs && mkdir rs && tar -xzf b.tgz -C rs && diff -r lua-5.4.6 rs/lua-5.4.6 && diff -r work rs/work && echo identical', ''],
];
const res = []; let bad = 0;
for (const [name, cmd, bb] of C) {
  const t = { b: 1e9, a: 1e9, ob: null, oa: null };
  for (let i = 0; i < 2; i++) for (const env of ['INK_NOOPENREAD=1', 'OPENREAD=1']) {
    const r = await sh(`cd w && export ${env} && ${cmd}`); const k = env[0] === 'I' ? 'b' : 'a';
    t[k] = Math.min(t[k], r.ms); if (t['o' + k] === null) t['o' + k] = r.out; else if (t['o' + k] !== r.out) t['o' + k] += ' [UNSTABLE]';
  }
  const ref = bb ? (await sh(`cd w && ${bb}`)).out : t.ob;
  const ok = t.oa === t.ob && t.oa === ref && !/UNSTABLE|exec failed/.test(t.oa);
  if (!ok) bad++;
  res.push(`${ok ? 'OK  ' : 'FAIL'} ${name.padEnd(19)} before ${String(t.b).padStart(5)} ms, after ${String(t.a).padStart(5)} ms (${(t.b / t.a).toFixed(1)}x)` +
    (ok ? '' : ` | before: ${t.ob.slice(-120)} | after: ${t.oa.slice(-120)} | ref: ${String(ref).slice(-120)}`));
}
const l = `=== SUMMARY ===\nOPEN-READ [Node ${process.version}, bridge + guest stub nr 1003]: ${bad ? bad + ' FAIL' : 'OK'} (ms, smaller is better; before = INK_NOOPENREAD=1)\n${res.join('\n')}`;
console.log(l); writeFileSync('open-read-summary.txt', l + '\n');
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n');
host.close(); await vm.stop(); process.exit(bad ? 1 : 0);
