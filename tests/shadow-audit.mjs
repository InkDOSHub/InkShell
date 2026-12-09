// SHADOW-AUDIT (measure only, no fix): after the WebAssembly catalog programs are installed, every command that resolves to a catalog program but is also a BusyBox applet is
// compared with `busybox <applet>` on a table of common calls: exit code, output (whitespace-normalised), time. Rule behind it: a catalog version must never be worse than BusyBox.
// node tests/shadow-audit.mjs DIR   (DIR from tests/m3-prep.sh with the packages listed in shadow-audit.yml; needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { writeFileSync } from 'node:fs';
import { createKernel, fetchDistro, nodeFs } from 'unkernel';
import { serveInkWasi } from '../inkwasi.js';

const DIR = process.argv[2];
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
const vm = await createKernel({ distro: await fetchDistro('alpine'), memoryMiB: 1536, mounts: { '/mnt/m3': { fs: nodeFs(DIR), readOnly: true } } });
const host = serveInkWasi(vm.vsock, { log: () => {} });
let stage = 'boot';
const sh = async (cmd, timeout = 300000) => {
  const t = performance.now(); let r; stage = cmd.slice(0, 90);
  try { r = await Promise.race([vm.exec('sh', ['-c', '. /etc/profile; export HOME=/root; ' + cmd], { user: 'root', cwd: '/root', timeout }), new Promise((ok) => setTimeout(() => ok({ stdout: '', stderr: 'host timeout', exitCode: -2 }), timeout + 5000))]); }
  catch (e) { r = { stdout: '', stderr: 'exec failed: ' + (e && e.message), exitCode: -1 }; }
  return { out: strip(r.stdout + r.stderr).trim(), stdout: strip(r.stdout), code: r.exitCode, ms: performance.now() - t };
};
const must = async (cmd, to) => { const r = await sh(cmd, to); console.log(`$ ${cmd.slice(0, 160)}\n${r.out.slice(-400)}\n(exit ${r.code}, ${r.ms.toFixed(0)} ms)`); return r; };
const res = [];
const wd0 = setTimeout(() => { writeFileSync('shadow-audit-summary.txt', `=== SUMMARY ===\nFAIL watchdog 780 s before the table, stuck in: ${stage}\n`); process.exit(4); }, 780000); // setup / fixtures stage

const setup = await must('sh /mnt/m3/overlay/usr/local/sbin/inksoc-uk-setup /mnt/m3/overlay && cp /mnt/m3/wasm-catalog.local /etc/inksoc/ && apk add ' + process.argv.slice(3).join(' ') + ' 2>&1 | grep -E "^(OK|ERROR)|rror"', 900000);
res.push([/OK/.test(setup.out), 'apk add of the catalog programs']);

// ---- which BusyBox applets does the user's PATH resolve to a catalog program?
const sc = await must('for n in $(busybox --list); do p=$(command -v $n 2>/dev/null); case "$p" in /usr/local/*) echo "SHADOW $n $p";; esac; done');
const shadow = sc.stdout.split('\n').filter((l) => l.startsWith('SHADOW ')).map((l) => l.split(' ')[1]);
console.log('shadowed applets:', shadow.join(' '));
res.push([shadow.length > 0, `${shadow.length} BusyBox applets resolve to a catalog program: ${shadow.join(' ')}`]);

// ---- fixtures (made with BusyBox only; the zip with the WebAssembly zip)
await must(String.raw`rm -rf /tmp/sa; mkdir -p /tmp/sa/tree/d1/d2 /tmp/sa/links /tmp/sa/x && cd /tmp/sa &&
printf 'banana\napple\ncherry\napple\n10\n9\n' > a.txt && printf 'apple\nbanana\nfig\n' > b.txt && printf '1\n2\n10\n3\n' > n.txt &&
printf 'héllo wörld\n日本語 テスト\nÜber ÄÖÜ ß\n' > uni.txt && printf 'a\tb\n\tc d\n' > tab.txt && printf 'one two\nthree four five\n\nsix\n' > words.txt &&
printf 'k1 apple\nk2 banana\nk3 fig\n' > j1.txt && printf 'k1 red\nk3 green\nk4 blue\n' > j2.txt &&
busybox seq 1 1200000 > big.txt && echo x > tree/d1/f1 && echo y > tree/d1/d2/f2 && echo z > tree/f0 && echo u > 'tree/héllo 日本.txt' &&
ln -s ../a.txt links/lnk && ln -s ../tree links/dirlnk && ln -s nonexist links/broken && cp -a tree tree2 && echo changed > tree2/d1/f1 &&
busybox sort a.txt > s1.txt && busybox sort b.txt > s2.txt && busybox tar cf t.tar tree links 2>/dev/null; busybox gzip -c t.tar > t.tgz; busybox gzip -c a.txt > a.txt.gz;
busybox bzip2 -c a.txt > a.txt.bz2; busybox xz -c a.txt > a.txt.xz 2>/dev/null; busybox diff -u -L a -L b a.txt b.txt > ab.patch; cp a.txt pa.txt;
(busybox timeout 30 zip -qr z.zip tree < /dev/null 2>&1 || true); ls -la /tmp/sa | busybox wc -l`, 120000);

// ---- the table: $C = the command as the user types it (WebAssembly, by PATH) or `busybox NAME`; cwd /tmp/sa; flag 'e' = an error is expected (exit code + "stderr not empty" compared, not the text)
const T = {
  sort: [['file', '$C a.txt'], ['stdin', 'printf "b\\na\\nc\\n" | $C'], ['-rn', '$C -rn n.txt'], ['-u', '$C -u a.txt'], ['unicode', '$C uni.txt'], ['missing file', '$C /nonexistent', 'e'],
    ['/proc file', '$C /proc/version | busybox wc -l'], ['8 MB lexical', '$C big.txt | busybox tail -n 1'], ['8 MB -n', '$C -n big.txt | busybox tail -n 1'], ['-k2 -t', '$C -t: -k3 -n /etc/passwd | busybox head -n 2']],
  wc: [['file', '$C a.txt'], ['stdin', 'printf "a b\\nc\\n" | $C'], ['-l', '$C -l a.txt'], ['-c unicode', '$C -c uni.txt'], ['-m unicode', '$C -m uni.txt'], ['-w', '$C -w words.txt'], ['missing', '$C /nonexistent', 'e'],
    ['/proc file (size 0)', '$C -c /proc/version'], ['8 MB -l', '$C -l big.txt'], ['8 MB -c', '$C -c big.txt'], ['two files', '$C a.txt b.txt'], ['directory', '$C /etc', 'e']],
  cut: [['-d -f', '$C -d: -f1 /etc/passwd'], ['stdin', 'printf "a,b,c\\n" | $C -d, -f2,3'], ['-c', '$C -c1-3 a.txt'], ['-c unicode', '$C -c1-3 uni.txt'], ['missing', '$C -f1 /nonexistent', 'e'], ['8 MB -c', '$C -c1-2 big.txt | busybox tail -n 1']],
  tr: [['stdin a-z', 'echo hello | $C a-z A-Z'], ['-d', 'echo hello | $C -d l'], ['-s', 'echo aabbcc | $C -s a-c'], ['unicode', '$C a-z A-Z < uni.txt'], ['8 MB', '$C 1 x < big.txt | busybox md5sum'], ['classes', 'echo "Ab 12" | $C "[:lower:]" "[:upper:]"']],
  uniq: [['file', '$C a.txt'], ['-c', '$C -c s1.txt'], ['-d', '$C -d s1.txt'], ['stdin', 'printf "a\\na\\nb\\n" | $C'], ['missing', '$C /nonexistent', 'e'], ['8 MB', '$C big.txt | busybox wc -l']],
  paste: [['two files', '$C a.txt b.txt'], ['-d', '$C -d, a.txt b.txt'], ['-s', '$C -s b.txt'], ['stdin', 'printf "1\\n2\\n" | $C - b.txt'], ['missing', '$C /nonexistent', 'e']],
  join: [['two files', '$C j1.txt j2.txt'], ['-1 -2', '$C -1 1 -2 1 j1.txt j2.txt'], ['missing', '$C j1.txt /nonexistent', 'e']],
  comm: [['sorted', '$C s1.txt s2.txt'], ['-12', '$C -12 s1.txt s2.txt'], ['missing', '$C s1.txt /nonexistent', 'e']],
  fold: [['-w', '$C -w 5 a.txt'], ['-s', '$C -s -w 8 words.txt'], ['unicode', '$C -w 4 uni.txt'], ['stdin', 'echo abcdefghij | $C -w 3']],
  nl: [['file', '$C a.txt'], ['-ba', '$C -ba words.txt'], ['stdin', 'printf "x\\ny\\n" | $C'], ['missing', '$C /nonexistent', 'e']],
  expand: [['file', '$C tab.txt'], ['-t4', '$C -t4 tab.txt'], ['stdin', 'printf "a\\tb\\n" | $C']],
  unexpand: [['-a', '$C -a words.txt'], ['stdin', 'printf "a       b\\n" | $C -a']],
  od: [['-c', '$C -c a.txt'], ['-An -tx1', '$C -An -tx1 uni.txt'], ['stdin', 'printf "abc" | $C -c'], ['missing', '$C /nonexistent', 'e'], ['8 MB -An -tx1 head', '$C -An -tx1 -N 32 big.txt']],
  seq: [['5', '$C 5'], ['2 2 10', '$C 2 2 10'], ['-s', '$C -s, 1 5'], ['float', '$C 1 0.5 3'], ['bad arg', '$C x', 'e'], ['1.2M piped', '$C 1 1200000 | busybox md5sum']],
  shuf: [['-n count', 'seq 1 20 | $C -n 5 | busybox wc -l'], ['sorted back', 'seq 1 20 | $C | busybox sort -n | busybox md5sum'], ['file', '$C a.txt | busybox sort'], ['missing', '$C /nonexistent', 'e']],
  split: [['-l', 'rm -rf sp; mkdir sp; cd sp; $C -l 2 ../a.txt p_; busybox cat p_* | busybox md5sum; ls | busybox wc -l'], ['-b', 'rm -rf sp; mkdir sp; cd sp; $C -b 10 ../a.txt p_; ls | busybox wc -l'], ['stdin', 'rm -rf sp; mkdir sp; cd sp; printf "1\\n2\\n3\\n" | $C -l 1 - q_; ls'], ['8 MB -b 1m', 'rm -rf sp; mkdir sp; cd sp; $C -b 1m ../big.txt p_; ls | busybox wc -l; busybox cat p_* | busybox md5sum']],
  tsort: [['file', 'printf "a b\\nb c\\n" | $C']],
  factor: [['numbers', '$C 12 97 1000000007'], ['stdin', 'echo 360 | $C']],
  base64: [['encode', '$C a.txt'], ['decode', '$C a.txt | $C -d'], ['stdin', 'printf hello | $C'], ['-w0', '$C -w0 a.txt'], ['-d bad', 'echo "!!!" | $C -d', 'e'], ['unicode', '$C uni.txt'], ['8 MB roundtrip', '$C big.txt | $C -d | busybox md5sum']],
  base32: [['encode', '$C a.txt'], ['roundtrip', '$C a.txt | $C -d'], ['stdin', 'printf hello | $C']],
  grep: [['file', '$C apple a.txt'], ['-c', '$C -c apple a.txt'], ['-n -i', '$C -ni APPLE a.txt'], ['-v', '$C -v apple a.txt'], ['-o -E', '$C -oE "[0-9]+" a.txt'], ['-w -x', '$C -wx apple a.txt'], ['-A1 -B1', '$C -A1 -B1 cherry a.txt'], ['stdin', 'printf "x\\napple\\n" | $C apple'],
    ['no match rc1', '$C zzz a.txt', 'e'], ['missing rc2', '$C x /nonexistent', 'e'], ['unicode -i', '$C -i "WÖRLD" uni.txt'], ['unicode -o .', '$C -o "日." uni.txt'], ['-r tree', '$C -rn . tree | busybox sort'], ['-r symlinks', '$C -r apple links | busybox sort'], ['-r /etc', '$C -rl "root:x" /etc | busybox sort'],
    ['-r / (excl dirs)', '$C -rsl --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev --exclude-dir=mnt --exclude-dir=run --exclude-dir=tmp --exclude-dir=root "root:x:0" / | busybox sort'], ['/proc', '$C -c MemTotal /proc/meminfo'], ['-r /proc/self', '$C -rs MemTotal /proc/meminfo'], ['8 MB -c', '$C -c 99999 big.txt'], ['8 MB -n last', '$C -n 1199999 big.txt'],
    ['--include', '$C -r --include="f*" y tree | busybox sort'], ['egrep', 'echo ab | egrep "a|z"'], ['fgrep', 'echo "a.b" | fgrep "."'], ['-f patterns', '$C -f b.txt a.txt'], ['directory arg', '$C apple tree', 'e']],
  sed: [['s///g', '$C "s/a/A/g" a.txt'], ['-n p', '$C -n 2p a.txt'], ['stdin', 'echo hello | $C "s/l/L/"'], ['-E groups', '$C -E "s/(a)(p)/\\2\\1/" a.txt'], ['missing', '$C p /nonexistent', 'e'], ['unicode s', '$C "s/./X/" uni.txt'], ['unicode y', '$C "y/ö/o/" uni.txt'],
    ['-i', 'cp a.txt si.txt; $C -i "s/apple/APPLE/" si.txt; busybox cat si.txt'], ['-i on symlink', 'cp a.txt si.txt; ln -sf si.txt silink; $C -i "s/apple/X/" silink; test -L silink && echo still-link; busybox cat si.txt | busybox head -n 2'], ['-i + backup', 'cp a.txt si.txt; $C -i.bak "s/a/b/" si.txt; ls si.txt*'],
    ['/proc', '$C -n 1p /proc/version | busybox wc -l'], ['8 MB last line', '$C -n "\\$p" big.txt'], ['8 MB s', '$C "s/9/x/" big.txt | busybox md5sum'], ['address range', '$C -n "2,4p" a.txt'], ['d', '$C "/apple/d" a.txt'], ['a\\ text', '$C "1a\\\\NEW" a.txt'], ['-s multi', '$C -s -n 1p a.txt b.txt']],
  awk: [['print $1', '$C "{print \\$1}" words.txt'], ['-F:', '$C -F: "{print \\$1}" /etc/passwd | busybox head -n 3'], ['stdin', 'printf "1 2\\n3 4\\n" | $C "{s+=\\$2} END{print s}"'], ['missing', '$C "{print}" /nonexistent', 'e'], ['unicode length', '$C "{print length(\\$0)}" uni.txt'],
    ['printf', '$C "BEGIN{printf \\"%d %s %.2f\\\\n\\", 3.7, \\"x\\", 2.5}"'], ['/proc', '$C "/MemTotal/{print \\$1}" /proc/meminfo'], ['system()', '$C "BEGIN{system(\\"echo hi\\")}"'], ['cmd | getline', '$C "BEGIN{\\"echo hi\\" | getline x; print x}"'], ['print | cmd', '$C "BEGIN{print \\"b\\\\na\\" | \\"busybox sort\\"}"'],
    ['8 MB sum', '$C "{s+=\\$1} END{print s}" big.txt'], ['8 MB NR', '$C "END{print NR}" big.txt'], ['-v var', '$C -v x=5 "BEGIN{print x*2}"'], ['regex', '$C "/an/" a.txt'], ['-f script', 'echo "{print NR}" > pr.awk; $C -f pr.awk a.txt'], ['getline file', '$C "BEGIN{while((getline l < \\"a.txt\\")>0) n++; print n}"'], ['syntax error', '$C "{"', 'e']],
  tar: [['create | list', '$C cf - tree links | busybox tar tf - | busybox sort'], ['create -z | list', '$C czf - tree | busybox tar tzf - | busybox sort'], ['list tar', '$C tf t.tar | busybox sort'], ['list tgz', '$C tzf t.tgz | busybox sort'], ['-t verbose names', '$C tvf t.tar | busybox awk "{print \\$NF}" | busybox sort'],
    ['extract', 'rm -rf x; mkdir x; $C xf t.tar -C x; busybox find x | busybox sort'], ['extract tgz -C', 'rm -rf x; mkdir x; $C xzf t.tgz -C x; busybox find x | busybox sort'], ['symlinks kept', 'rm -rf x; mkdir x; $C xf t.tar -C x; test -L x/links/lnk && echo link-ok; busybox readlink x/links/lnk'], ['unicode name', 'rm -rf x; mkdir x; $C xf t.tar -C x; busybox cat "x/tree/héllo 日本.txt"'],
    ['missing', '$C tf /nonexistent', 'e'], ['bad archive', '$C tf a.txt', 'e'], ['/etc create', '$C cf - /etc 2>/dev/null | busybox tar tf - 2>/dev/null | busybox wc -l'], ['/proc/version', '$C cf - /proc/version 2>/dev/null | busybox tar tf - 2>/dev/null'], ['8 MB roundtrip', 'rm -rf x; mkdir x; $C cf - big.txt | (cd x; busybox tar xf -; busybox md5sum big.txt)'], ['stdin extract', 'rm -rf x; mkdir x; busybox cat t.tar | $C xf - -C x; busybox ls x'], ['-C create', '$C cf - -C tree d1 | busybox tar tf - | busybox sort'], ['--exclude', '$C cf - --exclude="*.txt" tree | busybox tar tf - | busybox sort']],
  gzip: [['roundtrip', '$C -c a.txt | busybox gzip -dc'], ['stdin', 'printf hello | $C | busybox gzip -dc'], ['-d', '$C -dc a.txt.gz'], ['-t', '$C -t a.txt.gz; echo $?'], ['-t bad', '$C -t a.txt', 'e'], ['-k', 'cp a.txt g1; $C -k g1; ls g1*'], ['in place', 'cp a.txt g2; $C g2; ls g2*'], ['missing', '$C /nonexistent', 'e'], ['-9', '$C -9c a.txt | busybox gzip -dc'], ['unicode roundtrip', '$C -c uni.txt | busybox gzip -dc'], ['8 MB roundtrip', '$C -c big.txt | busybox gzip -dc | busybox md5sum'], ['8 MB -d', 'busybox gzip -c big.txt > bg.gz; $C -dc bg.gz | busybox md5sum']],
  gunzip: [['-c', '$C -c a.txt.gz'], ['stdin', 'busybox cat a.txt.gz | $C'], ['in place', 'cp a.txt.gz g3.gz; $C g3.gz; busybox cat g3'], ['bad', '$C -c a.txt', 'e'], ['missing', '$C /nonexistent', 'e'], ['8 MB', 'busybox gzip -c big.txt > bg.gz; $C -c bg.gz | busybox md5sum']],
  zcat: [['file', '$C a.txt.gz'], ['stdin', 'busybox cat a.txt.gz | $C'], ['missing', '$C /nonexistent', 'e'], ['8 MB', 'busybox gzip -c big.txt > bg.gz; $C bg.gz | busybox md5sum']],
  xz: [['roundtrip', '$C -c a.txt | busybox xz -dc'], ['-d', '$C -dc a.txt.xz'], ['stdin', 'printf hi | $C | busybox xz -dc'], ['missing', '$C /nonexistent', 'e'], ['8 MB roundtrip', '$C -c big.txt | busybox xz -dc | busybox md5sum']],
  unxz: [['-c', '$C -c a.txt.xz'], ['stdin', 'busybox cat a.txt.xz | $C'], ['missing', '$C /nonexistent', 'e']],
  xzcat: [['file', '$C a.txt.xz'], ['stdin', 'busybox cat a.txt.xz | $C'], ['missing', '$C /nonexistent', 'e']],
  lzma: [['roundtrip', '$C -c a.txt | busybox lzma -dc']], unlzma: [['-c', 'busybox lzma -c a.txt | $C -c']], lzcat: [['stdin', 'busybox lzma -c a.txt | $C']],
  bzip2: [['roundtrip', '$C -c a.txt | busybox bzip2 -dc'], ['-d', '$C -dc a.txt.bz2'], ['stdin', 'printf hi | $C | busybox bzip2 -dc'], ['missing', '$C /nonexistent', 'e'], ['8 MB roundtrip', '$C -c big.txt | busybox bzip2 -dc | busybox md5sum']],
  bunzip2: [['-c', '$C -c a.txt.bz2'], ['stdin', 'busybox cat a.txt.bz2 | $C'], ['bad', '$C -c a.txt', 'e'], ['missing', '$C /nonexistent', 'e']],
  bzcat: [['file', '$C a.txt.bz2'], ['stdin', 'busybox cat a.txt.bz2 | $C'], ['missing', '$C /nonexistent', 'e']],
  bc: [['2^10', 'echo "2^10" | $C'], ['scale', 'echo "scale=5; 1/3" | $C'], ['-l', 'echo "scale=5; s(1)" | $C -l'], ['file', 'echo "3*4" > bc.txt; $C bc.txt < /dev/null'], ['big', 'echo "2^200" | $C'], ['syntax error', 'echo "1 +" | $C', 'e'], ['vars', 'echo "x=5; x*x" | $C']],
  dc: [['basic', 'echo "2 3 + p" | $C'], ['big', 'echo "2 100 ^ p" | $C'], ['-e', '$C -e "5 6 * p"']],
  less: [['file', '$C a.txt'], ['stdin', 'cat a.txt | $C'], ['unicode', '$C uni.txt'], ['missing', '$C /nonexistent', 'e'], ['/proc', '$C /proc/version | busybox wc -l'], ['8 MB', '$C big.txt | busybox md5sum']],
  diff: [['differ rc1', '$C a.txt b.txt', 'e'], ['-u labels', '$C -u -L a -L b a.txt b.txt', 'e'], ['identical', '$C a.txt a.txt'], ['missing rc2', '$C a.txt /nonexistent', 'e'], ['-r dirs', '$C -r tree tree2', 'e'], ['-rq dirs', '$C -rq tree tree2', 'e'], ['stdin -', 'cat b.txt | $C a.txt -', 'e'], ['unicode', '$C uni.txt uni.txt'], ['-N', '$C -uN -L a -L b a.txt /nonexistent', 'e'],
    ['symlinked', '$C links/lnk a.txt'], ['8 MB same', 'cp big.txt big2.txt; $C big.txt big2.txt'], ['8 MB differs', 'cp big.txt big2.txt; echo x >> big2.txt; $C big.txt big2.txt | busybox wc -l', 'e'], ['/etc', '$C /etc/hostname /etc/hostname']],
  cmp: [['identical', '$C a.txt a.txt'], ['differ', '$C a.txt b.txt', 'e'], ['-s', '$C -s a.txt b.txt', 'e'], ['missing', '$C a.txt /nonexistent', 'e'], ['8 MB same', 'cp big.txt big2.txt; $C big.txt big2.txt'], ['8 MB differs', 'cp big.txt big2.txt; echo x >> big2.txt; $C big.txt big2.txt', 'e'], ['stdin', 'cat a.txt | $C a.txt -']],
  patch: [['-p0 stdin', 'cp a.txt pa.txt; $C -p0 pa.txt < ab.patch; busybox cat pa.txt'], ['-i', 'cp a.txt pa.txt; $C pa.txt -i ab.patch; busybox cat pa.txt'], ['--dry-run', 'cp a.txt pa.txt; $C --dry-run pa.txt < ab.patch; busybox cmp a.txt pa.txt && echo untouched'], ['-R', 'cp b.txt pa.txt; $C -R pa.txt < ab.patch; busybox cat pa.txt'], ['bad patch', 'echo junk | $C pa.txt', 'e'], ['missing', '$C -i /nonexistent', 'e']],
  unzip: [['-l', '$C -l z.zip | busybox tail -n 3'], ['-p', '$C -p z.zip tree/f0'], ['-o -d', 'rm -rf x; mkdir x; $C -o -d x z.zip > /dev/null; busybox find x | busybox sort'], ['-t', '$C -t z.zip | busybox tail -n 1'], ['missing', '$C /nonexistent.zip', 'e'], ['unicode name', 'rm -rf x; mkdir x; $C -o -d x z.zip > /dev/null; busybox cat "x/tree/héllo 日本.txt"']],
  md5sum: [['file', '$C a.txt'], ['stdin', 'printf hi | $C'], ['-c', 'busybox md5sum a.txt > m.sum; $C -c m.sum'], ['-c fail', 'echo "00000000000000000000000000000000  a.txt" > m.bad; $C -c m.bad', 'e'], ['missing', '$C /nonexistent', 'e'], ['unicode name', '$C "tree/héllo 日本.txt"'], ['/proc', '$C /proc/version | busybox wc -c'], ['8 MB', '$C big.txt'], ['two files', '$C a.txt b.txt'], ['directory', '$C /etc', 'e']],
  sha1sum: [['file', '$C a.txt'], ['stdin', 'printf hi | $C'], ['-c', 'busybox sha1sum a.txt > m.sum; $C -c m.sum'], ['missing', '$C /nonexistent', 'e'], ['8 MB', '$C big.txt']],
  sha256sum: [['file', '$C a.txt'], ['stdin', 'printf hi | $C'], ['-c', 'busybox sha256sum a.txt > m.sum; $C -c m.sum'], ['-c fail', 'echo "0000000000000000000000000000000000000000000000000000000000000000  a.txt" > m.bad; $C -c m.bad', 'e'], ['missing', '$C /nonexistent', 'e'], ['unicode name', '$C "tree/héllo 日本.txt"'], ['8 MB', '$C big.txt'], ['/proc', '$C /proc/version | busybox wc -c']],
  sha512sum: [['file', '$C a.txt'], ['stdin', 'printf hi | $C'], ['-c', 'busybox sha512sum a.txt > m.sum; $C -c m.sum'], ['missing', '$C /nonexistent', 'e'], ['8 MB', '$C big.txt']],
  vi: [['--help / version rc', '$C --version 2>&1 | busybox head -n 1 | busybox wc -l']], view: [['--version rc', '$C --version 2>&1 | busybox head -n 1 | busybox wc -l']],
};

const T0 = performance.now(), DEADLINE = 660000; // the whole table must end before the workflow's 900 s step limit: the summary is written from whatever finished
writeFileSync('shadow-audit-summary.txt', ['=== SUMMARY ===', `${res[0][0] ? 'OK  ' : 'FAIL'} apk add; shadowed applets (${shadow.length}): ${shadow.join(' ')}`, 'FAIL the table did not finish (partial file written before the cases)'].join('\n') + '\n');
const floor = (await sh('true')).ms;
// one command string -> {rc, out, err, ms}; the case itself runs in a subshell, stdout+stderr cut to 3000 / 300 bytes so a huge output cannot stall the bridge
const run = async (name, impl, cmd) => {
  const C = impl === 'wasm' ? name : 'busybox ' + name;
  const script = `cd /tmp/sa; ( ${cmd.split('$C').join(C)} ) > /tmp/o.txt 2> /tmp/e.txt < /dev/null; echo "@@rc=$?"; busybox head -c 3000 /tmp/o.txt; echo; echo "@@err"; busybox head -c 300 /tmp/e.txt`;
  const r = await sh('busybox timeout 40 sh -c \'' + script.replace(/'/g, `'\\''`) + '\' 2>&1', 60000);
  const m = /@@rc=(\d+)\n([\s\S]*?)\n?@@err\n([\s\S]*)$/.exec(r.stdout);
  return m ? { rc: +m[1], out: m[2], err: m[3].trim(), ms: Math.max(0.1, r.ms - floor) } : { rc: r.code === -1 ? -9 : 250, out: '', err: 'no result: ' + r.out.slice(0, 120), ms: r.ms - floor, broken: true };
};
const norm = (s) => s.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n+$/, '');
clearTimeout(wd0);
const wd = setTimeout(() => { try { finish(`watchdog 780 s, stuck in: ${stage}`); } catch (e) { console.log('finish failed', e); process.exit(3); } }, 780000);
const rows = []; // {name, label, ok, why, wms, bms}
const tested = Object.keys(T).filter((n) => shadow.includes(n));
const untested = shadow.filter((n) => !T[n]);
console.log('tested:', tested.join(' '), '| shadowed, no table:', untested.join(' '));
const notRun = [], hung = new Set();
for (const name of tested) {
  for (const [label, cmd, flag] of T[name]) {
    if (hung.has(name) || performance.now() - T0 > DEADLINE) { notRun.push(name + (rows.some((r) => r.name === name) ? ' (part)' : '')); break; }
    const w = await run(name, 'wasm', cmd), b = await run(name, 'bb', cmd);
    let w2 = w, b2 = b; // second run only for the time (min of 2), and only when the first was quick
    if (w.ms < 5000 && !w.broken) { w2 = await run(name, 'wasm', cmd); b2 = await run(name, 'bb', cmd); }
    if (w.broken && w.ms > 35000) hung.add(name); // a hang: skip the rest of this command's cases
    const wms = Math.min(w.ms, w2.ms), bms = Math.min(b.ms, b2.ms);
    let why = '';
    if (b.broken && !w.broken) why = ''; // BusyBox cannot do it: nothing to compare against
    else if (w.rc !== b.rc) why = `exit ${w.rc} vs BusyBox ${b.rc}${w.err ? ' (' + w.err.split('\n')[0].slice(0, 60) + ')' : ''}`;
    else if (flag === 'e') { if (!!w.err !== !!b.err) why = `stderr ${w.err ? 'only WASM' : 'only BusyBox'}`; }
    else if (norm(w.out) !== norm(b.out)) { const a = norm(w.out).split('\n'), c = norm(b.out).split('\n'); let i = 0; while (i < a.length && a[i] === c[i]) i++; why = `output differs at line ${i + 1}: WASM "${(a[i] || '<end>').slice(0, 40)}" vs BB "${(c[i] || '<end>').slice(0, 40)}"`; }
    const row = { name, label, ok: !why, why, wms, bms, werr: w.err.slice(0, 80) };
    rows.push(row);
    console.log(`${row.ok ? 'ok   ' : 'WORSE'} ${name} [${label}] wasm ${wms.toFixed(0)} ms, bb ${bms.toFixed(0)} ms${why ? ' | ' + why : ''}`);
  }
}

function finish(reason) {
// ---- per command verdict
const verdict = {};
const ran = tested.filter((n) => rows.some((r) => r.name === n));
for (const name of ran) {
  const rs = rows.filter((r) => r.name === name), bad = rs.filter((r) => !r.ok);
  const slow = rs.filter((r) => r.wms > 2 * r.bms && r.wms - r.bms > 150).sort((p, q) => (q.wms - q.bms) - (p.wms - p.bms));
  const tw = rs.reduce((s, r) => s + r.wms, 0), tb = rs.reduce((s, r) => s + r.bms, 0);
  verdict[name] = { v: bad.length ? 'WORSE' : slow.length ? 'SLOWER' : 'OK', bad, slow, n: rs.length, tw, tb };
}
const vs = (k) => ran.filter((n) => verdict[n].v === k);
const short = (r) => `${r.label}: ${r.why}`.slice(0, 110);
const out = ['=== SUMMARY ==='];
if (reason) out.push(`FAIL partial: ${reason}`);
out.push(`${res[0][0] ? 'OK  ' : 'FAIL'} apk add; ${shadow.length} BusyBox applets resolve to a catalog program (${shadow.join(' ')}); ${rows.length} cases on ${ran.length} commands [CI-Node]`);
out.push(`OK (${vs('OK').length}): ${vs('OK').join(' ') || '-'}`);
out.push(`SLOWER (${vs('SLOWER').length}; WASM > 2x and > 150 ms more): ${vs('SLOWER').map((n) => { const s = verdict[n].slow[0]; return `${n} (${s.label} ${(s.wms / s.bms).toFixed(1)}x, ${s.wms.toFixed(0)} vs ${s.bms.toFixed(0)} ms)`; }).join('; ') || '-'}`);
for (const n of vs('WORSE')) out.push(`WORSE ${n} (${verdict[n].bad.length}/${verdict[n].n} cases): ${short(verdict[n].bad[0])}${verdict[n].bad.length > 1 ? `; also: ${verdict[n].bad.slice(1, 3).map((r) => r.label).join(', ')}` : ''}`);
if (untested.length) out.push(`UNTESTED (no table): ${untested.join(' ')}`);
if (notRun.length) out.push(`NOT RUN (time budget or hang): ${notRun.join(' ')}`);
const tests = vs('WORSE').length + vs('SLOWER').length;
out.push(`RECOMMEND: ${tests ? `fall back to BusyBox or fix: ${[...vs('WORSE'), ...vs('SLOWER')].join(', ')}; per-command cases in shadow-audit-details.txt (artifact)` : 'no shadowed applet is worse than BusyBox on this table: nothing to fall back'}`);
const det = [...out.slice(0, 1), ...rows.map((r) => `${r.ok ? 'ok   ' : 'WORSE'} ${r.name} [${r.label}] wasm ${r.wms.toFixed(0)} ms bb ${r.bms.toFixed(0)} ms${r.why ? ' | ' + r.why : ''}`)];
const text = out.join('\n');
console.log(text);
writeFileSync('shadow-audit-summary.txt', text + '\n');
writeFileSync('shadow-audit-details.txt', det.join('\n') + '\n');
host.close();
process.exit(res.every((r) => r[0]) && !reason ? 0 : 1);
}
clearTimeout(wd);
finish('');
