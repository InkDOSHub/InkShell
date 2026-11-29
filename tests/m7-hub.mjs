// M7: the Hub terminal-commands page (apps/comandos) on the unkernel guest (Node 24, GitHub Actions only).
// Boots Alpine aarch64 with a data disk + host sockets, installs the tools with inkdos-setup, then runs the
// exact `python3 -c "...exec(urlopen(.../seguranca/native/SCRIPT.py))"` lines the page builds.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledBoot, createImageFromKwsparse, createKernel, directBackend, fetchDistro, nodeFs, openDisk } from 'unkernel';

const here = dirname(fileURLToPath(import.meta.url));
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const soft = (c, msg) => console.log((c ? 'PASS ' : 'WARN (not required) ') + msg);
const summary = (l) => { console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n'); };

// ---- the line the page builds (comandos/app.js montar(), same quoting) ----
const BASE = 'https://hub.inkdos.workers.dev/apps/seguranca/native/';
let V = '10';
try {
  const js = await (await fetch('https://hub.inkdos.workers.dev/apps/comandos/app.js', { headers: { 'User-Agent': 'curl/8' } })).text();
  const m = /var V = "(\d+)"/.exec(js); if (m) V = m[1];
} catch (e) { console.log('could not read the live page script: ' + e.message); }
console.log('Hub script version V=' + V);
const limpa = (v) => String(v).replace(/["'`$]/g, '').replace(/\\+$/, '').trim();
const q = (v) => "r'" + limpa(v) + "'";
function line(script, args, folder) {
  args = args.slice();
  let ch = '';
  if (folder) { ch = 'import os;os.chdir(' + q(folder) + ');'; args.push('--in'); }
  return 'python3 -c "' + ch + "import sys,urllib.request as u;sys.argv=['x'" + args.map((a) => ',' + q(a)).join('') + '];exec(u.urlopen(u.Request(\'' + BASE + script + '?v=' + V + "',headers={'User-Agent':'curl/8'})).read())\"";
}

// ---- boot: Alpine aarch64, 4 GiB sparse data disk, host sockets, 3 GiB ----
const work = mkdtempSync(join(tmpdir(), 'm7-'));
const hostDir = join(work, 'host'); mkdirSync(hostDir);
const mod = await WebAssembly.compile(readFileSync(join(dirname(fileURLToPath(import.meta.resolve('unkernel'))), 'unkernel.wasm')));
const dataImg = join(work, 'data.img');
await createImageFromKwsparse(dataImg, bundledBoot(mod).datadisk);
const t0 = performance.now();
const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  memoryMiB: 3072,
  net: directBackend(),
  disks: [await openDisk(dataImg)],
  mounts: { '/mnt/work': { fs: nodeFs(hostDir) } },
});
console.log(`boot ${((performance.now() - t0) / 1000).toFixed(1)} s`);

async function sh(cmd, { input, t = 300, quiet = false } = {}) {
  const s0 = performance.now();
  const r = await vm.exec('timeout', [String(t), 'sh', '-c', cmd], { user: 'root', input });
  const out = strip(r.stdout + r.stderr).trim();
  const sec = (performance.now() - s0) / 1000;
  const shown = out.length > 6000 ? out.slice(0, 1500) + '\n[...]\n' + out.slice(-4000) : out;
  console.log(`$ ${cmd.length > 300 ? cmd.slice(0, 300) + '...' : cmd}\n${quiet ? out.split('\n').slice(-5).join('\n') : shown}\n(exit ${r.exitCode}, ${sec.toFixed(1)} s)`);
  return { out, code: r.exitCode, sec };
}

// ---- 0. discovery ----
await sh('cat /etc/apk/repositories; ls /etc/profile.d; df -m / /root | cat; free -m; command -v python3 apk; id', { t: 60 });

// ---- 1. setup helper (what unkernel.js drops at /usr/local/bin/inkdos-setup) ----
const setupSh = readFileSync(join(here, '..', 'inkdos-setup.sh'), 'utf8');
await sh('cat > /usr/local/bin/inkdos-setup && chmod +x /usr/local/bin/inkdos-setup', { input: setupSh, t: 30 });
const setup = await sh('/usr/local/bin/inkdos-setup', { t: 900, quiet: false });
ok(setup.code === 0 && /ok\s+ffmpeg/.test(setup.out) && /ok\s+magick/.test(setup.out) && /ok\s+qpdf/.test(setup.out) && /ok\s+7z/.test(setup.out) && /ok\s+Pillow/.test(setup.out),
  `inkdos-setup installs python3, pip, Pillow, ffmpeg, imagemagick, qpdf, 7zip (${setup.sec.toFixed(0)} s)`);
const heicFmt = await sh('magick -list format | grep -i heic', { t: 60 });
soft(/HEIC/i.test(heicFmt.out), 'ImageMagick lists HEIC');
const df = await sh('df -m /root | tail -1; pip --version; ffmpeg -version | head -1; magick -version | head -1; qpdf --version | head -1; 7z | head -2', { t: 120 });

// ---- 2. test data ----
const R = '/root/m7';
await sh('cat > /root/m7-gen.py', { input: readFileSync(join(here, 'm7-gen.py'), 'utf8'), t: 30 });
const gen = await sh(`python3 /root/m7-gen.py ${R}`, { t: 300 });
ok(gen.code === 0 && /generated under/.test(gen.out), 'test folders generated in the guest');
soft(/7z a exit 0/.test(gen.out), '7z can create a .7z');

// ---- 3. page command lines ----
let r;
r = await sh(line('inkfinder.py', ['sizes'], R + '/fin'));
ok(r.code === 0 && /sub/.test(r.out) && /Done in/.test(r.out), 'inkfinder sizes');
r = await sh(line('inkfinder.py', ['dupes'], R + '/fin'));
ok(r.code === 0 && /1 group\(s\) of duplicates/.test(r.out), 'inkfinder dupes finds the duplicate pair');
r = await sh(line('inkfinder.py', ['zip', 'arch'], R + '/fin'));
ok(r.code === 0 && /file\(s\) -> /.test(r.out), 'inkfinder zip arch');
await sh(`cp ${R}/arch.zip ${R}/uz/ && ls -l ${R}/uz`, { t: 30 });
r = await sh(line('inkfinder.py', ['unzip'], R + '/uz'));
const un = await sh(`ls -R ${R}/uz/arch | head -20`, { t: 30 });
ok(r.code === 0 && /a\.txt/.test(un.out), 'inkfinder unzip extracts arch.zip');
r = await sh(line('inkfinder.py', ['images', 'png', 'jpg'], R + '/fin'), { input: '0\n' });
const jp = await sh(`python3 -c "from PIL import Image;print(Image.open('${R}/fin/a.jpg').format, Image.open('${R}/fin/b.jpg').format)"`, { t: 60 });
ok(r.code === 0 && /JPEG JPEG/.test(jp.out), 'inkfinder images png -> jpg (Pillow)');
r = await sh(line('inkfinder.py', ['video', 'mp3'], R + '/fin'));
const mp3 = await sh(`ls -l ${R}/fin/tone.mp3`, { t: 30 });
ok(r.code === 0 && mp3.code === 0 && /tone\.mp3 \(/.test(r.out), 'inkfinder video wav -> mp3 (ffmpeg)');
// HEIC through magick (soft: depends on the libheif encoder in Alpine)
const mk = await sh(`cd ${R}/fin && magick a.png a.heic`, { t: 120 });
if (mk.code === 0) {
  r = await sh(line('inkfinder.py', ['images', 'heic', 'jpg'], R + '/fin'));
  soft(r.code === 0 && /a\.heic -> /.test(r.out), 'inkfinder images heic -> jpg via magick');
} else soft(false, 'magick could not write HEIC (decode untested)');

r = await sh(line('inkclean.py', [], R + '/clean'));
const cl = await sh(`grep -c JavaScript ${R}/clean/js1.pdf; echo`, { t: 30 });
ok(r.code === 0 && /CLEANED\s+.*js1\.pdf/.test(r.out) && /1 cleaned/.test(r.out) && /^0/.test(cl.out), 'inkclean neutralises JavaScript in a PDF');

r = await sh(line('inksec.py', ['all', '--here'], R + '/sec'));
const names = await sh(`python3 -c "import zipfile;print(zipfile.ZipFile('${R}/sec/doc.docx').namelist())"`, { t: 30 });
ok(r.code === 0 && /CLEANED\s+.*doc\.docx.*macros\(1\)/.test(r.out) && !/vbaProject/.test(names.out), 'inksec all --here removes the macro from the docx');
ok(/FLAGGED\s+.*risky\.zip/.test(r.out), 'inksec all --here flags the risky .zip');
ok(/FLAGGED\s+.*risky\.7z/.test(r.out), 'inksec all --here lists the .7z with 7z and flags it');
r = await sh(line('inksec.py', ['pdf', '--here'], R + '/secpdf'));
soft(/CLEANED\s+.*js2\.pdf/.test(r.out), 'inksec pdf --here (qpdf) cleans a PDF');

// inkmenu -> PDF -> Merge; inkmedia installs pypdf with pip at run time
r = await sh(line('inkmenu.py', [], R + '/pdf'), { input: '1\n1\n\n0\n0\n0\n', t: 300 });
const pg = await sh(`python3 -c "import sys;sys.path.append(__import__('site').getusersitepackages());import pypdf;print('PAGES', len(pypdf.PdfReader('${R}/pdf/merged.pdf').pages))"`, { t: 60 });
ok(/PAGES 3/.test(pg.out), `inkmenu -> inkmedia pdf merge makes a 3-page merged.pdf (pypdf via pip: ${/First time only/.test(r.out) ? 'installed at run time' : 'already there'})`);

// ---- 4. the self-test (default 300 MB file; ~1.5 GB of disk) ----
const st = await sh(line('inkfinder.py', ['test']), { t: 900 });
const mm = /Done: (\d+)\/(\d+) passed\. Peak memory (\d+) MB/.exec(st.out);
ok(st.code === 0 && mm && mm[1] === mm[2], `inkfinder test: ${mm ? mm[1] + '/' + mm[2] : 'no Done line'}`);
const doneLine = (st.out.match(/Done: .*/) || ['(none)'])[0];
summary(`### M7 Hub commands on unkernel\n\n| measure | value |\n|---|---|\n| inkfinder self-test total | **${st.sec.toFixed(0)} s** |\n| its peak memory line | ${doneLine} |\n| inkdos-setup (apk add) | ${setup.sec.toFixed(0)} s |\n| failures | ${fails} |\n`);
await vm.stop();
process.exit(fails ? 1 : 0);
