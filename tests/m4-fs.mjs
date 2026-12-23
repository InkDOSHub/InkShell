// M4: mnt-fs.js on the unkernel SDK (Node 24). Host folder read in slices; 4.5 GiB virtual file costs no RAM.
// node tests/m4-fs.mjs   (needs `npm i unkernel@<pinned>`; GitHub Actions only)
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createKernel, fetchDistro } from 'unkernel';
import { filesFs, handleFs, stats } from '../mnt-fs.js';

const MB = 1 << 20;
const strip = (s) => String(s).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
let fails = 0;
const ok = (c, msg) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const sha = (b) => createHash('sha256').update(b).digest('hex');
const summary = (l) => { console.log(l); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, l + '\n'); };

// ---- a lazily generated Blob-like: bytes are a function of the offset, nothing is stored ----
function gen(a, b) {
  const w0 = Math.floor(a / 4), w1 = Math.ceil(b / 4);
  const u = new Uint32Array(w1 - w0);
  for (let i = 0; i < u.length; i++) { const x = w0 + i; u[i] = Math.imul(x, 2654435761) ^ (x >>> 13) ^ Math.floor(x / 4294967296); }
  return new Uint8Array(u.buffer, a - w0 * 4, b - a);
}
const lazy = (size, a0 = 0) => ({
  size, type: '', lastModified: 1700000000000,
  slice(a = 0, b = size) { a = Math.max(0, Math.min(a, size)); b = Math.max(a, Math.min(b, size));
    return { size: b - a, arrayBuffer: async () => { const u = gen(a0 + a, a0 + b); return u.slice().buffer; } }; },
});

// ---- an in-memory FileSystemDirectoryHandle (the parts mnt-fs.js uses) ----
const dom = (name, msg) => Object.assign(new Error(msg || name), { name });
let shimWritten = 0;
class FH {
  constructor(name, data = new Uint8Array(0)) { this.kind = 'file'; this.name = name; this.data = data; this.mtime = Date.now(); }
  async getFile() { return new File([this.data.slice()], this.name, { lastModified: this.mtime }); }
  async createWritable({ keepExistingData = false } = {}) {
    let buf = keepExistingData ? this.data.slice() : new Uint8Array(0), pos = 0;
    const grow = (n) => { if (n > buf.length) { const b = new Uint8Array(n); b.set(buf); buf = b; } };
    return {
      write: async (c) => {
        if (c && c.type === 'truncate') { const b = new Uint8Array(c.size); b.set(buf.subarray(0, c.size)); buf = b; return; }
        if (c && c.type === 'seek') { pos = c.position; return; }
        let data = c && c.type === 'write' ? c.data : c, at = c && c.type === 'write' && c.position !== undefined ? c.position : pos;
        data = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data);
        grow(at + data.length); buf.set(data, at); pos = at + data.length; shimWritten += data.length;
      },
      close: async () => { this.data = buf; this.mtime = Date.now(); },
      abort: async () => {},
    };
  }
}
class DH {
  constructor(name) { this.kind = 'directory'; this.name = name; this.kids = new Map(); }
  async getFileHandle(n, o = {}) { const k = this.kids.get(n); if (k) { if (k.kind !== 'file') throw dom('TypeMismatchError'); return k; }
    if (!o.create) throw dom('NotFoundError'); const f = new FH(n); this.kids.set(n, f); return f; }
  async getDirectoryHandle(n, o = {}) { const k = this.kids.get(n); if (k) { if (k.kind !== 'directory') throw dom('TypeMismatchError'); return k; }
    if (!o.create) throw dom('NotFoundError'); const d = new DH(n); this.kids.set(n, d); return d; }
  async removeEntry(n) { const k = this.kids.get(n); if (!k) throw dom('NotFoundError'); if (k.kind === 'directory' && k.kids.size) throw dom('InvalidModificationError'); this.kids.delete(n); }
  async *entries() { for (const e of [...this.kids]) yield e; }
}

// ---- host side ----
const f64 = randomBytes(64 * MB);
const BIG = 4608 * MB; // 4.5 GiB: offsets past 4 GiB too
const mk = (blob, path, name) => Object.defineProperty(blob instanceof Blob ? blob : Object.assign(blob, { name }), 'webkitRelativePath', { value: path });
const files = [
  mk(new File([f64], 'f64', { lastModified: 1700000000000 }), 'Pasta/f64'),
  mk(lazy(BIG), 'Pasta/big', 'big'),
  mk(new File(['ola\n'], 'a.txt'), 'Pasta/sub/a.txt'),
];
const rwRoot = new DH('rw');
const orig = randomBytes(MB);
(await rwRoot.getFileHandle('data.bin', { create: true })).data = new Uint8Array(orig);

const t0 = performance.now();
const vm = await createKernel({
  distro: await fetchDistro('alpine'),
  mounts: { '/mnt/host': { fs: filesFs(files), readOnly: true }, '/mnt/rw': handleFs(rwRoot) },
});
console.log(`boot ${((performance.now() - t0) / 1000).toFixed(1)} s`);
const sh = async (cmd) => {
  const r = await vm.exec('sh', ['-c', cmd], { user: 'root' });
  const out = strip(r.stdout + r.stderr).trim();
  console.log(`$ ${cmd}\n${out}\n(exit ${r.exitCode})`);
  return { out, code: r.exitCode };
};

let rss0 = process.memoryUsage.rss(), rssMax = rss0;
const tick = setInterval(() => { rssMax = Math.max(rssMax, process.memoryUsage.rss()); }, 100);

const ls = await sh('ls -l /mnt/host /mnt/host/sub');
ok(/67108864\s.*f64/.test(ls.out) && new RegExp(BIG + '\\s.*big').test(ls.out) && /a\.txt/.test(ls.out), 'ls -l shows f64 64 MB, big 4.5 GiB, sub/a.txt');
ok((await sh('cat /mnt/host/sub/a.txt')).out === 'ola', 'small file content');

// sequential read of 64 MB (cold), timed on the host
let t = performance.now();
const dd = await sh('dd if=/mnt/host/f64 of=/dev/null bs=1M 2>&1');
const mbs = 64 / ((performance.now() - t) / 1000);
ok(dd.code === 0 && /67108864 bytes/.test(dd.out), 'dd reads all 64 MB');
const h64 = await sh('sha256sum /mnt/host/f64');
ok(h64.out.startsWith(sha(f64)), 'sha256sum of 64 MB file = host hash');

for (const skip of [4000, 4500]) {
  const before = stats.sliced;
  const r = await sh(`dd if=/mnt/host/big bs=1M skip=${skip} count=1 2>/dev/null | sha256sum`);
  const want = sha(gen(skip * MB, (skip + 1) * MB));
  ok(r.out.startsWith(want), `dd skip=${skip} 1 MiB of the 4.5 GiB virtual file = host hash`);
  ok(stats.sliced - before <= 8 * MB, `skip=${skip} sliced only ${((stats.sliced - before) / MB).toFixed(1)} MB from the host file`);
}
const tail = await sh(`tail -c 100 /mnt/host/big | sha256sum`);
ok(tail.out.startsWith(sha(gen(BIG - 100, BIG))), 'last 100 bytes of the big file');
const rssGrow = (rssMax - rss0) / MB;
ok(rssGrow < 300, `Node RSS +${rssGrow.toFixed(0)} MB during the reads (< 300)`);
ok(stats.peakCache <= 16 * MB + MB, `piece cache peak ${(stats.peakCache / MB).toFixed(0)} MB (<= 16)`);

// read-only
const ro = await sh('echo x > /mnt/host/f64; echo rc=$?');
ok(/rc=[1-9]/.test(ro.out) && /read-only|Read-only/i.test(ro.out), 'write on the folder-input mount fails with EROFS');

// handleFs: write back only dirty ranges
shimWritten = 0;
await sh('echo hello > /mnt/rw/new.txt && mkdir /mnt/rw/d && echo deep > /mnt/rw/d/x && '
  + 'dd if=/dev/zero of=/mnt/rw/data.bin bs=1024 count=1 seek=100 conv=notrunc 2>/dev/null && sync && ls -l /mnt/rw /mnt/rw/d');
await sh('mv /mnt/rw/new.txt /mnt/rw/moved.txt && cat /mnt/rw/moved.txt && rm /mnt/rw/d/x && rmdir /mnt/rw/d && sync');
const mv = rwRoot.kids.get('moved.txt');
ok(mv && new TextDecoder().decode(mv.data) === 'hello\n' && !rwRoot.kids.has('new.txt'), 'create + write + rename reach the handle');
ok(!rwRoot.kids.has('d'), 'mkdir + rm + rmdir reach the handle');
const data = rwRoot.kids.get('data.bin').data;
const want = new Uint8Array(orig); want.fill(0, 100 * 1024, 101 * 1024);
ok(data.length === MB && sha(data) === sha(want), 'dd conv=notrunc changed only 1 KB of data.bin (1 MB)');
ok(shimWritten <= 256 * 1024, `bytes written to the handle ${shimWritten} (<= 256 KB, only dirty extents)`);
const back = await sh('sha256sum /mnt/rw/data.bin');
ok(back.out.startsWith(sha(want)), 'guest reads the written file back');

// a file emptied when it was opened, then written further on (the hole must be zeros, not the old bytes)
(await rwRoot.getFileHandle('old.bin', { create: true })).data = new Uint8Array(300000).fill(7);
const hole = await sh('( exec 3>/mnt/rw/old.bin; printf x | dd bs=65536 seek=2 conv=notrunc >&3 2>/dev/null ); sync; ls -l /mnt/rw/old.bin');
const holed = rwRoot.kids.get('old.bin').data;
const old = holed.subarray(0, 131072).filter((b) => b !== 0).length;
ok(holed.length === 131073 && holed[131072] === 120 && !old, `a hole in an emptied file is zeros: ${old} old bytes (${hole.out})`);

clearInterval(tick);
summary(`### M4 mnt-fs (unkernel 9p)\n\n| measure | value |\n|---|---|\n| sequential read 64 MB (dd bs=1M, cold) | **${mbs.toFixed(0)} MB/s** |\n| Node RSS growth during reads | ${rssGrow.toFixed(0)} MB |\n| piece cache peak | ${(stats.peakCache / MB).toFixed(0)} MB |\n| slices / MB sliced | ${stats.slices} / ${(stats.sliced / MB).toFixed(0)} |\n| bytes to handle for 1 KB dd | ${shimWritten} |\n| failures | ${fails} |\n`);
await vm.stop();
process.exit(fails ? 1 : 0);
