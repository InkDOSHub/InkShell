// MAC-SMALL: osascript with no terminal and its exit codes, caffeinate stopped by kill, shasum -c, tar after "apk add --native tar".
// The scripts run on the host with BusyBox sh and dash; no page, no network.   node tests/mac-small.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..') + '/overlay/usr/local/', bin = root + 'bin/';
let ok = 0, fail = 0;
const lines = [];
const check = (c, name, got) => {
  c ? ok++ : fail++;
  const l = (c ? 'OK   ' : 'FAIL ') + name;
  lines.push(l); console.log(l + (c ? '' : '\n     got: ' + JSON.stringify(got)));
};
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'macsmall-'));
fs.mkdirSync(d + '/b'); for (const t of fs.readdirSync(bin)) if (/^(shasum|osascript|caffeinate)$/.test(t)) fs.symlinkSync(bin + t, d + '/b/' + t);
const env = { PATH: d + '/b:/usr/bin:/bin', HOME: d };
// setsid: no controlling terminal, as in cron
const run = (sh, args, input = '') => { const r = spawnSync('setsid', ['-w', ...sh, ...args], { cwd: d, env, input, encoding: 'utf8', timeout: 20000 }); return { rc: r.status, out: r.stdout, err: r.stderr }; };

for (const sh of [['busybox', 'sh'], ['dash']]) {
  // mawk (the usual one) and BusyBox awk (offline, before mawk is installed)
  for (const a of ['mawk', 'busybox awk']) { if (a === 'mawk' && !fs.existsSync('/usr/bin/mawk')) continue;
  fs.rmSync(d + '/b/awk', { force: true }); fs.writeFileSync(d + '/b/awk', `#!/bin/sh\nexec ${a} "$@"\n`, { mode: 0o755 });
  const S = `${sh.join(' ')}, ${a}`, osa = (...e) => run(sh, [bin + 'osascript', ...e.flatMap((x) => ['-e', x])]);
  let r = osa('return 2 + 3'); check(r.rc === 0 && r.out === '5\n', `${S}: osascript with no terminal: 5`, r);
  r = osa('display notification "hi"'); check(r.rc === 0 && /hi/.test(r.err), `${S}: a notification with no terminal goes to stderr`, r);
  r = osa('do shell script "echo a; echo b"'); check(r.rc === 0 && /^a[\r\n]b\n$/.test(r.out), `${S}: do shell script: two lines`, r);
  r = osa('do shell script "printf x"'); check(r.rc === 0 && r.out === 'x\n', `${S}: do shell script: output with no newline at its end`, r);
  r = osa('do shell script "true"'); check(r.rc === 0 && r.out === '', `${S}: do shell script: no output`, r);
  r = osa('do shell script "echo a; exit 3"', 'return 1'); check(r.rc === 1 && r.out === '' && /non-zero status\. \(3\)/.test(r.err), `${S}: do shell script "exit 3": an error with (3), the script stops`, r);
  r = osa('return “olá” & " mundo"'); check(r.rc === 0 && r.out === 'olá mundo\n', `${S}: curly quotes`, r);
  r = osa('return 1 ≠ 2'); check(r.rc === 0 && r.out === 'true\n', `${S}: the ≠ sign`, r);
  r = osa('set x to do shell script "echo 4"', 'return x + 1'); check(r.rc === 0 && r.out === '5\n', `${S}: its output is a value`, r);
  }
}

for (const [name, args] of [['until Ctrl-C', []], ['-t 30', ['-t', '30']]]) for (const sig of ['SIGTERM', 'SIGHUP']) {
  const c = spawn('busybox', ['sh', bin + 'caffeinate', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); let o = '';
  c.stdout.on('data', (x) => { o += x; }); c.stderr.on('data', () => {});
  await new Promise((r) => setTimeout(r, 500)); const t = Date.now(); c.kill(sig);
  const rc = await new Promise((r) => { c.on('exit', (a) => r(a)); setTimeout(() => r('still running'), 3000); });
  const left = spawnSync('pgrep', ['-g', String(c.pid)], { encoding: 'utf8' }).stdout.trim();
  check(rc === (sig === 'SIGTERM' ? 143 : 129) && Date.now() - t < 2000 && !left && /InkWake=b2Zm/.test(o), `caffeinate ${name}, ${sig}: ends now, screen lock back on, no sleep left`, { rc, left, o });
  try { process.kill(-c.pid, 'SIGKILL'); } catch (e) {}
}
let r = run(['busybox', 'sh'], [bin + 'caffeinate', 'sh', '-c', 'exit 7']); check(r.rc === 7, 'caffeinate CMD keeps the exit code', r);
r = run(['busybox', 'sh'], [bin + 'caffeinate', '-t', '1']); check(r.rc === 0, 'caffeinate -t 1 ends by itself', r);

const sum = (a, f) => spawnSync(`sha${a}sum`, [f], { cwd: d, encoding: 'utf8' }).stdout;
for (const f of ['a', 'b c']) fs.writeFileSync(`${d}/${f}`, f);
fs.writeFileSync(d + '/s256', sum(256, 'a') + sum(256, 'b c')); fs.writeFileSync(d + '/mix', sum(1, 'a') + sum(512, 'b c').replace('  ', ' *'));
fs.writeFileSync(d + '/miss', sum(256, 'a') + sum(256, 'a').replace('  a', '  gone')); fs.writeFileSync(d + '/bad', sum(256, 'a').replace(/^./, (c) => (c === '0' ? '1' : '0')));
const sha = (...a) => run(['dash'], [bin + 'shasum', ...a]);
r = sha('-a', '256', 'a'); check(r.out === sum(256, 'a'), 'shasum -a 256 FILE', r);
r = sha('a'); check(r.out === sum(1, 'a'), 'shasum FILE = SHA-1', r);
r = sha('-c', 's256'); check(r.rc === 0 && /a: OK/.test(r.out) && /b c: OK/.test(r.out), 'shasum -c of a SHA-256 list with no -a', r);
r = sha('-a', '256', '-c', 'mix'); check(r.rc === 0 && (r.out.match(/OK/g) || []).length === 2, 'shasum -c: SHA-1 and SHA-512 in one list', r);
r = sha('-c', 'miss'); check(r.rc === 1, 'shasum -c: a missing file is an error', r);
r = sha('--ignore-missing', '-c', 'miss'); check(r.rc === 0 && /a: OK/.test(r.out) && !/gone/.test(r.out + r.err), 'shasum --ignore-missing -c', r);
fs.writeFileSync(d + '/allmiss', sum(256, 'a').replace('  a', '  gone')); fs.writeFileSync(d + '/cut', '# list\n\n' + sum(256, 'a') + sum(256, 'b c').slice(9));
r = sha('--ignore-missing', '-c', 'allmiss'); check(r.rc === 1 && /no file was verified/.test(r.err), 'shasum --ignore-missing -c, every file missing: exit 1', r);
r = sha('-c', 'cut'); check(r.rc === 0 && /a: OK/.test(r.out) && /1 line is improperly formatted/.test(r.err), 'shasum -c: a cut checksum line is told', r);
r = sha('--strict', '-c', 'cut'); check(r.rc === 1, 'shasum --strict -c: a cut line: exit 1', r);
r = sha('--status', '-c', 'cut'); check(r.rc === 0 && !r.out && !r.err, 'shasum --status -c: silent', r);
r = sha('--status', '-c', 'bad'); check(r.rc === 1 && !r.out && !r.err, 'shasum --status -c, a wrong checksum: silent, exit 1', r);
r = sha('-c', 'bad'); check(r.rc === 1 && /FAILED/.test(r.out), 'shasum -c: a wrong checksum: exit 1', r);
r = sha('-c', 'a'); check(r.rc === 1 && /no properly formatted/.test(r.err), 'shasum -c: not a list: exit 1', r);
r = run(['dash'], [bin + 'shasum', '-c'], fs.readFileSync(d + '/s256', 'utf8')); check(r.rc === 0 && /a: OK/.test(r.out), 'shasum -c from stdin', r);

// the tar dispatcher, cut out of inksoc-uk-setup, with its fixed paths moved into the test folder
const stub = /cat > \/usr\/local\/sbin\/tar <<'STUB'\n([\s\S]*?)\nSTUB\n/.exec(fs.readFileSync(root + 'sbin/inksoc-uk-setup', 'utf8'))[1];
fs.mkdirSync(d + '/r/bin', { recursive: true }); fs.mkdirSync(d + '/r/usr/bin', { recursive: true });
fs.writeFileSync(d + '/r/bin/busybox', '#!/bin/sh\necho busybox "$@"\n', { mode: 0o755 }); fs.symlinkSync('busybox', d + '/r/bin/tar');
fs.writeFileSync(d + '/tar', stub.replace('#!/bin/busybox sh', '').replace(/ (\/usr\/local\/bin|\/usr\/bin|\/bin)\//g, ` ${d}/r$1/`));
const tar = (...a) => run(['busybox', 'sh'], [d + '/tar', ...a]).out.trim();
let o = tar('-xf', 'x.tar'); check(o === 'busybox tar -xf x.tar', 'tar with only BusyBox: BusyBox tar', o);
fs.writeFileSync(d + '/r/usr/bin/tar', '#!/bin/sh\necho gnu "$@"\n', { mode: 0o755 });
o = tar('--exclude-vcs', '-cf', 'x.tar'); check(o === 'gnu --exclude-vcs -cf x.tar', 'tar after "apk add --native tar": GNU tar', o);

fs.rmSync(d, { recursive: true, force: true });
console.log(['=== SUMMARY ===', ...lines.filter((l) => l.startsWith('FAIL')), `OK ${ok} FAIL ${fail}`].join('\n'));
process.exit(fail ? 1 : 0);
