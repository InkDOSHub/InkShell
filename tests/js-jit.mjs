// JS-JIT: the guest command `js` (js.js: a script in the host engine's JIT, in the program's own Worker) vs `qjs` (QuickJS, interpreter)
// on the unkernel kernel through InkShell's bridge (inkwasi.js + wasi.js), Node 24 (V8). Checks hello, argv, exit code, uncaught error,
// files in /root (text + bytes), stdin, timers/top-level await, kill by timeout in a hot loop; measures one CPU script in both.
// node tests/js-jit.mjs DIR   (DIR from tests/m3-prep.sh quickjs; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';
import { runCases } from './js-cases.mjs';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const res = [];
const ok = (c, msg, why) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); res.push([c, msg + (!c && why ? ': ' + String(why).replace(/\s+/g, ' ').slice(-110) : '')]); };
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: (m) => console.log('[inkwasi] ' + m) });
const sh = async (cmd, timeout = 240000) => {
  let r; const t0 = Date.now();
  try { r = await vm.exec('sh', ['-c', '. /etc/profile; ' + cmd], { user: 'root', cwd: '/root', timeout }); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  const out = strip(r.stdout + r.stderr).replace(/\s+$/, '');
  console.log(`$ ${cmd.slice(0, 300)}\n${out.slice(-1200)}\n(exit ${r.exitCode}, ${Date.now() - t0} ms)`);
  return { out, code: r.exitCode, ms: Date.now() - t0 };
};

const setup = await sh('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && head -3 /proc/sys/fs/binfmt_misc/inkwasi && ls -l /usr/local/bin/js');
ok(setup.code === 0 && /enabled/.test(setup.out) && /bin\/js/.test(setup.out), 'overlay: binfmt_misc on, /usr/local/bin/js present', setup.out);
const add = await sh('apk add quickjs 2>&1 | grep -E "^(OK|ERROR)"', 400000);
ok(/OK: quickjs installed/.test(add.out), 'apk add quickjs (qjs, the comparison)');

const hello = await sh(`js -e 'console.log("hello", 1+1, {a:[1,2]})'`);
ok(hello.code === 0 && hello.out === 'hello 2 { a: [ 1, 2 ] }', 'hello world (-e)', hello.out);
const start = await sh(`js -e 'console.log(1+1)'`);
ok(start.out === '2', `js -e 'console.log(1+1)' (${start.ms} ms)`);
await sh(`cat > /root/argv.js <<'EOF'\nconsole.log(JSON.stringify(process.argv.slice(1)), process.env.HOME, typeof process.cwd());\nEOF`);
const argv = await sh('cd /root && js argv.js a "b c"');
ok(argv.out === '["/root/argv.js","a","b c"] /root string', 'argv (script path absolute, args kept), env, cwd', argv.out);
const ex = await sh(`js -e 'process.exit(7)'; echo "code $?"; js -e 'console.log("x"); process.exitCode = 4'; echo "code $?"`);
ok(/code 7/.test(ex.out) && /x\ncode 4/.test(ex.out), 'exit code: process.exit(7), process.exitCode = 4');
const thr = await sh(`js -e 'console.log("before"); throw new Error("boom")' 2>/root/err.txt; echo "code $?"; head -1 /root/err.txt`);
ok(/before\ncode 1\nError: boom/.test(thr.out), 'uncaught error: stdout kept, exit 1, message on stderr');
const syn = await sh(`js -e 'let = = 1' 2>&1; echo "code $?"`);
ok(/SyntaxError/.test(syn.out) && /code 1/.test(syn.out), 'syntax error: message + exit 1');
const nf = await sh('js /root/nosuch.js; echo "code $?"');
ok(/cannot read/.test(nf.out) && /code 2/.test(nf.out), 'missing script: message + exit 2');
await sh(`printf 'foo\\n' > /root/in.txt; cat > /root/rw.js <<'EOF'\nconst fs = require('fs');\nconst t = fs.readFileSync('in.txt', 'utf8');\nfs.writeFileSync('/root/out.txt', t.toUpperCase());\nfs.appendFileSync('/root/out.txt', 'more\\n');\nfs.writeFileSync('/root/bin.dat', new Uint8Array([0, 1, 2, 255, 10]));\nconst b = fs.readFileSync('/root/bin.dat');\nfs.mkdirSync('/root/jsd'); fs.writeFileSync('/root/jsd/z', '1');\nconsole.log(b.length, b[3], fs.existsSync('/root/out.txt'), fs.existsSync('/root/no'), fs.readdirSync('/root/jsd').join());\ntry { fs.readFileSync('/root/no'); } catch (e) { console.log(e.code); }\nEOF`);
const rw = await sh('cd /root && js rw.js; cat out.txt; wc -c < bin.dat');
ok(/^5 255 true false z\nENOENT\nFOO\nmore\n\s*5$/.test(rw.out), 'files in /root: read text, write, append, bytes, readdir, mkdir, ENOENT', rw.out);
const sin = await sh(`echo piped | js -e 'console.log(require("fs").readFileSync(0, "utf8").trim().toUpperCase())'`);
ok(sin.out === 'PIPED', 'stdin: fs.readFileSync(0)', sin.out);
const tm = await sh(`js -e 'await new Promise((r) => setTimeout(r, 50)); setTimeout(() => console.log("t2"), 30); console.log("late")'`);
ok(tm.out === 'late\nt2', 'top-level await + timer keeps the process alive');
const mod = await sh(`js -e 'require("left-pad")' 2>&1; echo "code $?"`);
ok(/Cannot find module/.test(mod.out) && /code 1/.test(mod.out), 'npm module: clear error');
// one case per module (fs, path, os, util) and per part of js.js; js-page.mjs runs the same ones in the browsers
const exec = (command, input = '') =>
  vm.exec('sh', ['-c', `. /etc/profile; ${command}`], { user: 'root', cwd: '/root', timeout: 60000, input: new TextEncoder().encode(input) });
for (const { name, pass, why } of await runCases(exec)) {
  if (!pass) console.log(why);
  ok(pass, `case ${name}`, why);
}
// kill: a hot loop ended by timeout (SIGTERM to the guest stub -> the host terminates the Worker), then the next js still works
const kill = await sh(`timeout 3 js -e 'for (;;);'; echo "code $?"; js -e 'console.log("after")'`, 120000);
ok(/code (124|143)[\s\S]*after/.test(kill.out) && kill.ms < 60000, `timeout kills a hot loop (${kill.ms} ms incl. the next js)`, kill.out);

// the comparison: one CPU script (10M-iteration arithmetic + objects/arrays + JSON), same output in both
await sh(`cat > /root/cpu.js <<'EOF'\nlet s = 0;\nfor (let i = 0; i < 10000000; i++) s = (s + (i * 7) % 13 + (i ^ (i >> 3))) | 0;\nconst a = [];\nfor (let i = 0; i < 200000; i++) a.push({ id: i, name: 'n' + i, v: i % 17 });\nconst t = a.filter((x) => x.v > 8).map((x) => x.id + x.v).reduce((p, c) => p + c, 0);\nlet j = 0;\nfor (let r = 0; r < 20; r++) j += JSON.parse(JSON.stringify(a.slice(0, 20000))).length;\nconsole.log(s, t, j);\nEOF`);
const q = await sh('cd /root && qjs cpu.js', 900000);
const jj = await sh('cd /root && js cpu.js', 900000);
const same = q.code === 0 && jj.code === 0 && q.out === jj.out && /^-?\d+ \d+ \d+$/.test(q.out);
ok(same, `cpu script: same output in qjs and js (${q.out.slice(0, 40)} / ${jj.out.slice(0, 40)})`);
const speed = q.ms && jj.ms ? (q.ms / jj.ms).toFixed(1) + 'x' : '?';

const fails = res.filter((r) => !r[0]).length;
const sum = ['=== SUMMARY ===', `JS-JIT: ${res.length - fails}/${res.length} OK [CI-Node]`,
  `cpu script (10M loop + 200k objects + JSON): qjs ${q.ms} ms, js ${jj.ms} ms = js ${speed} faster (incl. guest exec) [CI-Node, V8; WebKit/iPhone: owner check]`,
  `js -e 'console.log(1+1)': ${start.ms} ms (incl. guest exec and Worker start)`,
  ...res.filter((r) => !r[0]).map((r) => 'FAIL ' + r[1]).slice(0, 8)];
console.log(sum.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, sum.join('\n') + '\n');
host.close();
await vm.stop();
process.exit(fails ? 1 : 0);
