// CATUP-LOOP (owner 10/12, iPhone): after LS-LR changed coreutils' sha256 in catalog/mirror.txt, apk upgrade / bench / inkdos-setup hung.
// Reproduces the owner's state in the real guest: coreutils installed as page-mirror stubs that name the OLD build (0d009bcc…),
// then the page's mirror and catalog move to the new build (as after the LS-LR deploy). The page hooks (fetchModule, catalogSha,
// refreshStub) are the ones of unkernel.js (CODE=main: the main branch's version, CODE=pr: this branch's).
// The owner's iPhone has onetrue-awk (WebAssembly, a real file) as /usr/local/bin/awk: installed here too.
// Each command runs with a host timeout: "hung" = no answer in time.
// node tests/catup-loop.mjs DIR CODE   (DIR from tests/m3-prep.sh with coreutils; DIR/code/{inkwasi.js,apk}; GitHub Actions only)
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';

const [DIR, CODE] = process.argv.slice(2);
const { serveInkWasi } = await import(pathToFileURL(`${DIR}/code/inkwasi.js`).href);
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const OLD = { sha: '0d009bcc14807606d26e5c6516147620edd5122dfd81eab25f47dfc3f226def4', size: 9197139 }; // coreutils.wasm?v=9 (mirror.txt v4)
const NEWB = readFileSync(`${DIR}/cat/coreutils`), NEW = { sha: createHash('sha256').update(NEWB).digest('hex'), size: NEWB.length };
let mirror = new Map([[OLD.sha, null]]); // before the deploy: the old build (its bytes are never needed to install a stub)
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1024, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const PATH = 'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; ';
const root = (cmd, args = [], o = {}) => vm.exec('/bin/busybox', ['sh', '-c', PATH + cmd, ...args], { user: 'root', timeout: 120000, ...o });
const log = [];
const fetchModule = async (sha) => { log.push('fetch ' + sha.slice(0, 8)); return mirror.has(sha) ? mirror.get(sha) : null; };
// unkernel.js catalogSha, as in each branch
const LOOKUP = (name) => CODE === 'main' ? "awk -F '\\t' -v n=" + name + " '!/^#/ && $1 == n { print $3; exit }' /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null" : "busybox cat /etc/inksoc/wasm-catalog.local /etc/inksoc/wasm-catalog 2>/dev/null | busybox awk -F '\\t' -v n=" + name + " '!/^#/ && $1 == n { print $3; exit }'";
const catalogSha = async (name) => {
  log.push('catalogSha ' + name);
  const r = await root(LOOKUP(name), [], { timeout: 20000 });
  const sh = CODE === 'main' ? (r && r.exitCode === 0 ? (r.stdout || '').trim() : '') : (r ? (r.stdout || '').trim().split('\n')[0] : '');
  return /^[0-9a-f]{64}$/.test(sh) ? sh : null;
};
const refreshStub = async (name, mirrorOnly) => {
  log.push(`refreshStub ${name} ${mirrorOnly}`);
  const env = mirrorOnly ? 'INKSOC_MIRROR_ONLY=1 ' : 'INKSOC_LIMIT_WAIT=5 INKSOC_RETRY_WAIT=1 INKSOC_APK_TRIES=2 ';
  const r = await root('f=/tmp/.catup.$$; ' + env + 'apk add ' + (mirrorOnly ? '' : '--no-mirror ') + name + ' > $f 2>&1 < /dev/null; rc=$?; tail -n 2 $f; rm -f $f; exit $rc', [], { timeout: mirrorOnly ? 60000 : 240000 }).catch((e) => ({ exitCode: 1, stdout: String(e && e.message || e) }));
  const out = (r.stdout || '').trim().split('\n').pop();
  log.push(`refreshStub ${name} -> ${r.exitCode} ${out}`);
  return r.exitCode === 0 ? { ok: true } : { ok: false, msg: out.replace(/^ERROR: /, '').slice(0, 120) || 'offline?' };
};
const host = serveInkWasi(vm.vsock, { fetchModule, catalogSha, refreshStub, log: () => {} });
const sh = async (cmd, ms = 90000) => {
  const t = Date.now();
  const r = await Promise.race([
    vm.exec('sh', ['-c', '. /etc/profile; export HOME=/root LC_ALL=C; ' + cmd], { user: 'root', cwd: '/root' }).catch((e) => ({ stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 })),
    new Promise((ok) => setTimeout(() => ok(null), ms)),
  ]);
  const s = ((Date.now() - t) / 1000).toFixed(1);
  if (!r) { console.log(`$ ${cmd}\nHUNG (no answer in ${ms / 1000} s)`); return { hung: true, s, out: '' }; }
  const out = strip(r.stdout + r.stderr).trim();
  console.log(`$ ${cmd}\n${out.slice(-700)}\n(exit ${r.exitCode}, ${s} s)`);
  return { hung: false, s, out, code: r.exitCode };
};
const res = [];
const ok = (c, m) => { res.push([!!c, m]); };

// 1. the owner's disk before the deploy: coreutils from the page mirror = stubs naming the old build
const entry = readFileSync(`${DIR}/wasm-catalog.local`, 'utf8').split('\n').find((l) => l.startsWith('coreutils\t')).split('\t');
const oldEntry = [...entry]; oldEntry[2] = OLD.sha; oldEntry[3] = String(OLD.size);
writeFileSync(`${DIR}/cat-old.local`, oldEntry.join('\t') + '\n');
writeFileSync(`${DIR}/cat-new.local`, entry.join('\t') + '\n');
const setup = await sh(`sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/code/apk /usr/local/bin/apk && chmod 755 /usr/local/bin/apk && cp /mnt/m3/wasm-catalog.local /etc/inksoc/wasm-catalog.local && apk add onetrue-awk 2>&1 | tail -n 1 && ls -l /usr/local/bin/awk && cp /mnt/m3/cat-old.local /etc/inksoc/wasm-catalog.local && mkdir -p /run/inksoc-mirror && printf '%s\\t%s\\tcoreutils.wasm\\n' ${OLD.sha} ${OLD.size} > /run/inksoc-mirror/list && apk add coreutils 2>&1 | tail -n 3; busybox grep -ao '[0-9a-f]\\{64\\}' /usr/local/bin/cut | busybox head -n 1`, 300000);
ok(!setup.hung && setup.out.includes(OLD.sha), 'state: coreutils stubs name the old build');

// 2. the deploy: mirror.txt and the guest catalog name the new build only
mirror = new Map([[NEW.sha, new Uint8Array(NEWB)]]);
await sh(`rm -f /etc/inksoc/wasm-catalog.local && printf '%s\\t%s\\tcoreutils.wasm\\n' ${NEW.sha} ${NEW.size} > /run/inksoc-mirror/list && echo deployed`);

// 3. the owner's commands
const cut = await sh('echo a,b | cut -d, -f2; echo "saiu: $?"');
ok(!cut.hung && /^b$/m.test(cut.out), `cut (stale stub) answers (${cut.hung ? 'hung' : cut.s + ' s'})`);
const add = await sh('apk add coreutils; echo "saiu: $?"', 150000);
ok(!add.hung && /saiu: 0/.test(add.out), `apk add coreutils ends (${add.hung ? 'hung' : add.s + ' s'})`);
const up = await sh('INKSOC_APK=/bin/true apk upgrade; echo "saiu: $?"', 150000);
ok(!up.hung && /saiu: 0/.test(up.out), `apk upgrade (WebAssembly part) ends (${up.hung ? 'hung' : up.s + ' s'})`);
const stub = await sh(`busybox grep -ao '[0-9a-f]\\{64\\}' /usr/local/bin/cut | busybox head -n 1`);
ok(!stub.hung && stub.out.includes(NEW.sha), 'stubs now name the new build');
console.log('page hooks:\n' + log.slice(0, 40).join('\n'));

const fails = res.filter((r) => !r[0]).length;
const out = ['=== SUMMARY ===', `code: ${CODE}`, ...res.map(([p, m]) => `${p ? 'OK  ' : 'FAIL'} ${m} [CI-Node]`), `page hooks: ${log.filter((l) => l.startsWith('refreshStub') && !l.includes('->')).length} refreshes, ${log.filter((l) => l.startsWith('catalogSha')).length} catalog lookups`, fails ? `RESULT: ${fails} FAIL` : 'RESULT: all OK'];
console.log(out.join('\n'));
writeFileSync(`catup-${CODE}-summary.txt`, out.join('\n') + '\n');
process.exit(fails ? 1 : 0);
