// APK-OPTS: options of the apk wrapper (overlay/usr/local/bin/apk) that catalog names ignored, and what Ctrl+C leaves.
// Node + BusyBox on the host, a fake Alpine apk and a one-program catalog; no page, no network.
//   node tests/apk-opts.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const wrapper = root + '/overlay/usr/local/bin/apk';
let ok = 0, fail = 0;
const lines = [];
const check = (c, name, got) => {
  c ? ok++ : fail++;
  const l = (c ? 'OK   ' : 'FAIL ') + name;
  lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got)));
};
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'apkopts-'));
fs.mkdirSync(d + '/bin');
fs.writeFileSync(d + '/prog.wasm', 'PROGRAM');
fs.writeFileSync(d + '/cat', `prog\t${d}/prog.wasm\t${crypto.createHash('sha256').update('PROGRAM').digest('hex')}\t7\tMIT\t${d}/bin/prog,${d}/bin/prog2\ta test program\n`);
// Alpine's apk: "info -e NAME" and "info -L NAME" know only "native"; everything else is logged
fs.writeFileSync(d + '/fake', `#!/bin/sh
echo "$*" >> ${d}/log
case "$*" in
  "info -e native"|"info -L native") echo native; exit 0 ;;
  "info -"*) exit 1 ;;
esac
[ -z "$SLOW" ] || sleep 30
exit 0
`, { mode: 0o755 });
const env = { PATH: process.env.PATH, INKSOC_APK: d + '/fake', INKSOC_CATS: d + '/cat', INKSOC_WASM_DB: d + '/db' };
const apk = (...args) => {
  fs.rmSync(d + '/log', { force: true });
  const r = spawnSync('busybox', ['sh', wrapper, ...args], { env, encoding: 'utf8', timeout: 30000 });
  return { rc: r.status, out: r.stdout + r.stderr, log: fs.existsSync(d + '/log') ? fs.readFileSync(d + '/log', 'utf8').trim() : '' };
};
const has = () => fs.existsSync(d + '/bin/prog');
let r;

// --simulate changes nothing
for (const o of ['-s', '--simulate', '-qs']) {
  r = apk('add', o, 'prog');
  check(r.rc === 0 && !has(), `add ${o} installs nothing`, { ...r, has: has() });
  apk('del', 'prog');
}
apk('add', 'prog');
check(has(), 'add installs the program', r);
r = apk('del', '-s', 'prog');
check(r.rc === 0 && has(), 'del -s removes nothing', { ...r, has: has() });
apk('add', 'prog');
fs.writeFileSync(d + '/db/prog', 'old\n' + d + '/bin/prog\n');
r = apk('upgrade', '-s');
check(fs.readFileSync(d + '/db/prog', 'utf8').startsWith('old\n') && r.log === 'upgrade -s', 'upgrade -s upgrades nothing', r);
r = apk('upgrade');
check(!fs.readFileSync(d + '/db/prog', 'utf8').startsWith('old\n'), 'upgrade still upgrades', r);
apk('del', 'prog');

// another root: Alpine's apk does all of it
for (const o of [['-p', '/x'], ['--root', '/x'], ['--root=/x'], ['-p/x']]) {
  r = apk('add', ...o, 'prog');
  check(!has() && r.log === ['add', ...o, 'prog'].join(' '), `add ${o.join(' ')} goes to Alpine's apk`, { ...r, has: has() });
  apk('del', 'prog');
}
apk('add', 'prog');
r = apk('del', '-p', '/x', 'prog');
check(has() && r.log === 'del -p /x prog', 'del -p /x keeps the program here', { ...r, has: has() });
apk('add', 'prog');
r = apk('add', '-X', 'http://r/-p', 'prog'); // an option's value is not an option
check(/already installed/.test(r.out), 'add -X VALUE still takes the catalog program', r);
apk('del', 'prog');

// info -e / -L, as scripts use them
r = apk('info', '-e', 'prog');
check(r.rc === 1 && r.out === '', 'info -e of a program not installed: exit 1, no output', r);
apk('add', 'prog');
r = apk('info', '-e', 'prog');
check(r.rc === 0 && r.out === 'prog\n', 'info -e of an installed one: its name, exit 0', r);
r = apk('info', '-e', 'prog', 'native');
check(r.rc === 0 && r.out === 'prog\nnative\n', 'info -e of a WebAssembly and a native one', r);
r = apk('info', '-e', 'prog', 'none');
check(r.rc === 1 && r.out === 'prog\n', 'info -e with one missing: exit 1', r);
r = apk('info', '-L', 'prog');
check(r.rc === 0 && r.out.includes(d.slice(1) + '/bin/prog\n') && r.out.includes(d.slice(1) + '/bin/prog2\n'), 'info -L lists its files', r);
r = apk('info', 'prog');
check(r.rc === 0 && /installed: yes/.test(r.out), 'info NAME: the description, as before', r);
apk('del', 'prog');
r = apk('info', 'prog');
check(r.rc === 0 && /installed: no/.test(r.out), 'info NAME, not installed: the description, as before', r);

// a killed apk leaves no process and no files (the timing loop of "apk: download ...")
if (fs.existsSync('/proc/uptime')) {
  for (const sig of ['SIGINT', 'SIGKILL']) {
    const p = spawn('busybox', ['sh', wrapper, 'add', 'native'], { env: { ...env, INKSOC_PROGRESS: '1', SLOW: '1' }, stdio: 'ignore', detached: true });
    await new Promise((res) => setTimeout(res, 1500));
    // as Ctrl+C: the whole foreground group (the background loop ignores SIGINT there); SIGKILL: only apk itself
    process.kill(sig === 'SIGINT' ? -p.pid : p.pid, sig);
    await new Promise((res) => setTimeout(res, 2000));
    // after SIGKILL the shell around Alpine's apk still waits for it, and ends with it: only the loop (its file) counts
    const ps = sig === 'SIGINT' ? `ps -eo pid,pgid,args | awk '$2 == ${p.pid}' | grep 'sh ${wrapper}';` : '';
    const left = spawnSync('sh', ['-c', `${ps} ls /tmp/.apk-timing.${p.pid} 2>/dev/null`], { encoding: 'utf8' }).stdout.trim();
    check(left === '', `${sig} during apk add: no loop left behind`, left);
    try { process.kill(-p.pid, 'SIGKILL'); } catch {}
    for (const f of ['err', 'rc', 'timing']) fs.rmSync(`/tmp/.apk-${f}.${p.pid}`, { force: true });
  }
}
fs.rmSync(d, { recursive: true, force: true });
console.log('=== SUMMARY ===');
for (const l of lines) console.log(l);
console.log(`OK ${ok} FAIL ${fail}`);
process.exit(fail ? 1 : 0);
