// X86-MATRIX: which real x86-64 programs x86jit runs, and where each one first fails (report-only, item fix 2).
// Each row is built on the runner (gcc/g++, x86jit/tests/matrix/*.c*) or downloaded from a pinned URL and checked
// against its sha256 (a mismatch stops the run). A built row runs natively and under x86jit (x86jit/run-node.mjs,
// MODE=jit) and is OK when stdout and the exit code match. steamcmd cannot match (natively it updates itself over the
// network, run-node has no sockets), so it reports the last of its start-up lines that x86jit reached.
// usage: node tests/x86-matrix.mjs   (x86-64 Linux host with gcc, g++, curl, unzip; X86M_DIR = work folder)
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const src = repo + '/x86jit/tests/matrix/';
const W = process.env.X86M_DIR || tmpdir() + '/x86-matrix';
const MS = 'https://media.steampowered.com/client/';
// pinned inputs: URL + sha256 (steamcmd's from Valve's manifest media.steampowered.com/client/steam_cmd_linux)
const INPUTS = [
  {
    name: 'busybox',
    url: 'https://busybox.net/downloads/binaries/1.35.0-x86_64-linux-musl/busybox',
    sha: '6e123e7f3202a8c1e9b1f94d8941580a25135382b99e8d3e34fb858bba311348',
  },
  {
    name: 'steamcmd_linux.zip',
    url: MS + 'steamcmd_linux.zip.9efb1d41936da6a3e1b38382f55779c7f4254862',
    sha: '2018eba0bc1e63ef86e1b7860bd9f278f9b3a5c0450886b7f859ba8167927826',
  },
  {
    name: 'steamcmd_bins_linux.zip',
    url: MS + 'steamcmd_bins_linux.zip.436e41ab00db49835f88d53b537b00c3fc2856fd',
    sha: 'd9ecd48d7943dbeaafcfafbdef3307a57e4f31188885c371a2e817a6b708620f',
  },
];
const sha256 = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });

mkdirSync(W, { recursive: true });
let shaOk = 0;
for (const i of INPUTS) {
  const f = W + '/' + i.name;
  if (!existsSync(f) || sha256(f) !== i.sha) sh('curl', ['-fsSL', '--retry', '3', '-m', '300', '-o', f, i.url]);
  const got = sha256(f);
  if (got !== i.sha) {
    console.log(`FAIL ${i.name}: sha256 ${got}, pinned ${i.sha}`);
    console.log('=== SUMMARY ===\nRESULT FAIL input sha256 mismatch: ' + i.name);
    process.exit(1);
  }
  shaOk++;
}
chmodSync(W + '/busybox', 0o755);
const sc = W + '/steamcmd';
rmSync(sc, { recursive: true, force: true });
sh('unzip', ['-oq', W + '/steamcmd_linux.zip', '-d', sc]);
sh('unzip', ['-oq', W + '/steamcmd_bins_linux.zip', '-d', sc]);
for (const d of ['linux32', 'linux64']) sh('chmod', ['-R', '+x', sc + '/' + d]);

// built rows: gcc/g++ flags as a distribution would use them
const B = W + '/bin';
mkdirSync(B, { recursive: true });
const BUILDS = [
  ['hello-static', 'gcc', 'hello.c', ['-static', '-no-pie']],
  ['hello-low', 'gcc', 'hello.c', ['-static', '-no-pie', '-Wl,-Ttext-segment=0x10000']],
  ['hello-dyn', 'gcc', 'hello.c', []],
  ['hello-lazy', 'gcc', 'hello.c', ['-Wl,-z,lazy']],
  ['ssecmp', 'gcc', 'ssecmp.c', ['-static', '-no-pie']],
  ['fxsave', 'gcc', 'fxsave.c', ['-static', '-no-pie']],
  ['cpp-dyn', 'g++', 'cpp.cc', []],
  ['x87', 'gcc', 'x87.c', ['-pthread'], ['-lm']],
  ['epoll', 'gcc', 'epoll.c', ['-pthread']],
  ['sys-misc', 'gcc', 'sys-misc.c', []],
  ['sys-fs', 'gcc', 'sys-fs.c', []],
];
for (const [name, cc, file, flags, libs = []] of BUILDS)
  sh(cc, ['-O2', ...flags, '-o', B + '/' + name, src + file, ...libs]);

const BBSH = 'x=; for i in 1 2 3 4 5; do x=$x$i; done; echo $x $((6*7)) ${#x}; set -- a b c; echo $# "$2"';
// X86-SWEEP: the runner's own python3 (Ubuntu's, dynamic glibc): start-up plus json, re, hashlib, sqlite3, zlib, floats
const PY =
  'import json,re,hashlib,sqlite3,zlib; c=sqlite3.connect(":memory:"); print(json.dumps({"re":re.findall(r"\\d+","a1b22"),' +
  '"sha":hashlib.sha256(b"abc").hexdigest()[:16],"sql":c.execute("select 6*7").fetchone()[0],"z":zlib.crc32(b"x"),' +
  '"f":round(2.675,2)}))';
const ROWS = [
  ['hello-static', 'static glibc, non-PIE at 0x400000', B + '/hello-static', ['a']],
  ['hello-low', 'static glibc linked at 0x10000 (below x86jit BASE)', B + '/hello-low', ['a']],
  ['hello-dyn', 'dynamic glibc, PIE, BIND_NOW (Ubuntu default)', B + '/hello-dyn', ['a']],
  ['hello-lazy', 'dynamic glibc, lazy binding (ld.so fxsave trampoline)', B + '/hello-lazy', ['a']],
  ['ssecmp', 'cmpss/cmpsd/cmpps/cmppd, all predicates, NaN/inf/-0', B + '/ssecmp', []],
  ['fxsave', 'fxsave/fxrstor + ldmxcsr/stmxcsr round-trip', B + '/fxsave', []],
  ['cpp-dyn', 'C++ dynamic: iostream, map, exceptions', B + '/cpp-dyn', []],
  ['x87-ld', 'long double: strtold, %Lf, libm *l, fenv, conversions (x87)', B + '/x87', ['ld']],
  ['x87-copy', 'fldt/fstpt copies and fldpi stay exact (80-bit)', B + '/x87', ['copy']],
  ['x87-threads', 'two threads, each its own x87 rounding mode', B + '/x87', ['threads']],
  [
    'epoll',
    'pipe/pipe2, eventfd2, epoll (level, ET, ONESHOT), a thread posting to a blocked epoll_wait',
    B + '/epoll',
    [],
  ],
  ['sys-misc', 'chdir/fchdir, faccessat2, time, flock, sigaltstack, prctl name', B + '/sys-misc', []],
  ['sys-fs', 'statfs, fstatfs, statvfs (free space)', B + '/sys-fs', []],
  ['python3', "Ubuntu's python3: json, re, hashlib, sqlite3, zlib", '/usr/bin/python3', ['-c', PY]],
  // builtins only: run-node has no fork/exec backend (pipes and spawn run through the Worker's, tested by x86-m3)
  ['busybox', 'busybox 1.35.0 static musl: sh builtins, loops, arithmetic', W + '/busybox', ['sh', '-c', BBSH]],
];
const env = { ...process.env, PATH: W + ':' + process.env.PATH };
const guest = { GUEST_PATH: W + ':/usr/bin:/bin', GUEST_HOME: W + '/home' };
mkdirSync(W + '/home', { recursive: true });
const emu = (prog, args, extra = {}, timeout = 300) => {
  const t0 = Date.now();
  const r = spawnSync('timeout', [String(timeout), 'node', repo + '/x86jit/run-node.mjs', prog, ...args], {
    env: { ...env, ...guest, MODE: 'jit', ...extra },
    maxBuffer: 1 << 28,
    encoding: 'utf8',
  });
  const err = r.stderr || '';
  let info = {};
  for (const l of err.split('\n')) if (l.startsWith('{"mode"')) info = JSON.parse(l);
  const why =
    r.status === 124
      ? `timeout ${timeout} s`
      : (err.match(/^ERROR (.*)$/m) || err.match(/^\w*Error: (.*)$/m) || [])[1] || '';
  return {
    out: r.stdout || '',
    err,
    code: r.status,
    sig: r.signal,
    why,
    s: ((Date.now() - t0) / 1000).toFixed(1),
    info,
  };
};
// A run that may run away (steamcmd past chdir killed the runner twice, 52012312557 and 52014297087; its start-up
// alone peaks near 2.5 GB on Node 24): stdout and stderr go to files, not memory; a watchdog reads the child's RSS
// from /proc every 250 ms and kills it past capMB, after limit seconds or when the stderr file passes logMB.
// Returns the stdout, the stderr tail and the peak RSS.
const tailOf = (f, max) => {
  const fd = openSync(f, 'r');
  const size = fstatSync(fd).size;
  const n = Math.min(size, max);
  const b = Buffer.alloc(n);
  readSync(fd, b, 0, n, size - n);
  closeSync(fd);
  return b.toString('utf8');
};
const countSys = (f) => {
  const fd = openSync(f, 'r');
  const b = Buffer.alloc(1 << 24);
  let n = 0,
    prev = 10,
    k;
  while ((k = readSync(fd, b, 0, b.length, null)) > 0) {
    for (let i = 0; i < k; i++) {
      if (prev === 10 && b[i] === 115 && b[i + 1] === 121 && b[i + 2] === 115 && b[i + 3] === 32) n++;
      prev = b[i];
    }
  }
  closeSync(fd);
  return n;
};
const rssMB = (pid) => {
  try {
    const m = readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m);
    return m ? Number(m[1]) >> 10 : 0;
  } catch {
    return 0;
  }
};
const emuGuarded = (prog, args, extra, { limit = 120, capMB = 5120, logMB = 1024 } = {}) =>
  new Promise((done) => {
    const t0 = Date.now();
    const fo = W + '/guard.out',
      fe = W + '/guard.err';
    const o = openSync(fo, 'w'),
      e = openSync(fe, 'w');
    const c = spawn('node', [repo + '/x86jit/run-node.mjs', prog, ...args], {
      env: { ...env, ...guest, MODE: 'jit', ...extra },
      stdio: ['ignore', o, e],
    });
    closeSync(o);
    closeSync(e);
    let peak = 0,
      killed = '';
    const dog = setInterval(() => {
      const r = rssMB(c.pid);
      if (r > peak) peak = r;
      const why =
        r > capMB
          ? `killed: memory (RSS ${r} MB > ${capMB} MB)`
          : (Date.now() - t0) / 1000 > limit
            ? `killed: timeout ${limit} s`
            : statSync(fe).size > logMB * 1048576
              ? `killed: stderr log over ${logMB} MB`
              : '';
      if (why && !killed) {
        killed = why;
        c.kill('SIGKILL');
      }
    }, 250);
    c.on('exit', (code, sig) => {
      clearInterval(dog);
      const err = tailOf(fe, 1 << 20);
      let info = {};
      for (const l of err.split('\n')) if (l.startsWith('{"mode"')) info = JSON.parse(l);
      const why = killed || (err.match(/^ERROR (.*)$/m) || err.match(/^\w*Error: (.*)$/m) || [])[1] || '';
      const r = { out: tailOf(fo, 1 << 20), err, nsys: countSys(fe), code, sig, why, peak, info };
      r.s = ((Date.now() - t0) / 1000).toFixed(1);
      rmSync(fo);
      rmSync(fe);
      done(r);
    });
  });
const short = (s) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim().slice(0, 110);
const res = [];
for (const [name, what, prog, args] of ROWS) {
  const n = spawnSync(prog, args, { env, encoding: 'utf8', timeout: 60000 });
  const e = emu(prog, args);
  const exit = e.info.exit !== undefined && e.info.exit !== null ? e.info.exit : e.code;
  const ok = !e.why && e.out === n.stdout && Number(exit) === n.status;
  const first = ok
    ? ''
    : e.why || (e.out !== n.stdout ? 'output differs: ' + JSON.stringify(e.out.slice(0, 60)) : `exit ${exit}`);
  res.push({ name, what, ok, s: e.s, first: short(first) });
}
// steamcmd linux64 (PIE, dynamic glibc, Valve's libs beside it): the last start-up line reached
const LADDER = [
  ['started', /setlocale|Redirecting stderr|Logging directory/],
  ['logging set up', /Logging directory/],
  ['update check', /Checking for available update/],
];
{
  // SYSLOG: every guest syscall on stderr ("sys nr(args) = ret"), so the row can say how the run ended
  const e = await emuGuarded(sc + '/linux64/steamcmd', ['+quit'], {
    GUEST_LD_LIBRARY_PATH: sc + '/linux64',
    SYSLOG: '1',
    STREAM: '1',
    MAXRSS: '4096', // X86-STEAM-RIP: run-node stops first and says where (rip, last 16 block starts)
  });
  let reached = 'none';
  for (const [k, re] of LADDER) if (re.test(e.out)) reached = k;
  const ok = reached === LADDER[LADDER.length - 1][0];
  const lines = e.err.split('\n');
  const sys = lines.filter((l) => l.startsWith('sys '));
  const gerr = lines.filter((l) => l && !l.startsWith('sys ') && !l.startsWith('{"mode"'));
  const end = [`exit ${e.info.exit ?? e.code}`, `peak RSS ${e.peak} MB`];
  if (e.sig) end.push(`signal ${e.sig}`);
  if (e.info.unknownSys) end.push('unknown sys ' + Object.keys(e.info.unknownSys).join(','));
  if (gerr.length) end.push('stderr: ' + gerr[gerr.length - 1]);
  console.log(`steamcmd tail: ${e.nsys} syscalls; last 40, then the last 10 guest stderr and stdout lines`);
  for (const l of [...sys.slice(-40), '--- stderr', ...gerr.slice(-10), '--- stdout', ...e.out.split('\n').slice(-10)])
    console.log('  ' + l.slice(0, 200));
  res.push({
    name: 'steamcmd',
    what: "Valve's linux64 steamcmd +quit (PIE, glibc, its own libs)",
    ok,
    s: e.s,
    first: short(`reached: ${reached}; ${end.join('; ')}` + (e.why ? `; ${e.why}` : '')),
  });
}
// linux32 steamcmd: x86jit is 64-bit only (owner 26/12: 32-bit comes later). Listed as 'later', outside the count, so
// the gap stays visible without counting against the 64-bit rows.
{
  const e = emu(sc + '/linux32/steamcmd', ['+quit'], {}, 60);
  res.push({
    name: 'steamcmd32',
    what: "Valve's linux32 steamcmd (i386)",
    ok: false,
    later: 'later (32-bit, owner 26/12)',
    s: e.s,
    first: short(e.why || 'ran?'),
  });
}
rmSync('/tmp/x86-matrix.txt', { force: true });
const glibc = (spawnSync('ldd', ['--version'], { encoding: 'utf8' }).stdout || '').split('\n')[0];
console.log('| program | what | x86jit (jit) | s | first failure |\n|---|---|---|---|---|');
const tag = (r) => (r.ok ? 'OK' : r.later ? 'LATER' : 'FAIL');
for (const r of res) console.log(`| ${r.name} | ${r.what} | ${tag(r)} | ${r.s} | ${r.later || r.first} |`);
const counted = res.filter((r) => !r.later),
  okN = counted.filter((r) => r.ok).length;
console.log('=== SUMMARY ===');
console.log(
  `X86-MATRIX at ${sh('git', ['-C', repo, 'rev-parse', '--short', 'HEAD']).toString().trim()}, host ${glibc}`,
);
console.log(`inputs: sha256 OK ${shaOk}/${INPUTS.length}`);
for (const r of res)
  console.log(`${tag(r).padEnd(5)} ${r.name}: ${r.ok ? r.s + ' s' : r.later ? r.later + '; ' + r.first : r.first}`);
const later = res.length - counted.length;
console.log(
  `RESULT INFO ${okN}/${counted.length} OK (64-bit rows${later ? `; ${later} later` : ''}; report-only: what x86jit runs, not a gate)`,
);
