// MNT-OPEN: rm and mv of a file that a guest program still has open, on a folder handle of /mnt (mnt-fs.js handleFs).
// The fake folder follows the browsers: a handle is a NAME in a folder (two handles of one file are two objects), so after
// a delete or a move the old handle finds nothing. Run with and without FileSystemHandle.move().
// node tests/mnt-open.mjs   (no packages)
import { handleFs } from '../mnt-fs.js';

const fill = (n, c) => new Uint8Array(n).fill(c);
const dom = (name) => Object.assign(new Error(name), { name });
const res = [];
const check = async (name, f) => {
  let r; try { r = await f(); } catch (e) { r = 'threw ' + (e.code || e.name) + ': ' + e.message; }
  res.push(r === true); console.log((r === true ? 'OK   ' : 'FAIL ') + name + (r === true ? '' : ' -> ' + r));
};
let withMove = false;
class FH {
  constructor(dir, name) { this.kind = 'file'; this.dir = dir; this.name = name; if (withMove) this.move = async (d, n) => { const b = this.get(); this.dir.data.delete(this.name); d.data.set(n, b); this.dir = d; this.name = n; }; }
  get() { const b = this.dir.data.get(this.name); if (!b) throw dom('NotFoundError'); return b; }
  async getFile() { return new File([this.get()], this.name, { lastModified: 1.7e12 }); }
  async createWritable(o = {}) {
    let b = o.keepExistingData ? this.get().slice() : (this.get(), new Uint8Array(0)), pos = 0;
    const size = (n) => { const c = new Uint8Array(n); c.set(b.subarray(0, n)); b = c; };
    const put = (at, u) => { if (at + u.length > b.length) size(at + u.length); b.set(u, at); pos = at + u.length; };
    return { write: async (x) => (x instanceof Uint8Array ? put(pos, x) : x.type === 'truncate' ? size(x.size) : put(x.position, x.data)), close: async () => { this.dir.data.set(this.name, b); }, abort: async () => {} };
  }
}
class DH {
  constructor() { this.kind = 'directory'; this.data = new Map(); }
  async getFileHandle(n, o = {}) { if (!this.data.has(n)) { if (!o.create) throw dom('NotFoundError'); this.data.set(n, new Uint8Array(0)); } return new FH(this, n); }
  async getDirectoryHandle() { throw dom('NotFoundError'); }
  async removeEntry(n) { if (!this.data.delete(n)) throw dom('NotFoundError'); }
  async *entries() { for (const n of [...this.data.keys()]) yield [n, new FH(this, n)]; }
}
const W = { write: true };
for (withMove of [false, true]) {
  const t = withMove ? 'move(): ' : 'no move(): ';
  const mk = (files) => { const d = new DH(); for (const [n, b] of Object.entries(files)) d.data.set(n, b); return [d, handleFs(d)]; };
  await check(t + 'rm while open, then a new file with the same name', async () => {
    const [d, fs] = mk({ a: fill(10, 1) }), h = await fs.open('/a', W);
    await h.write(0, fill(10, 3)); await fs.remove('/a', false);
    const g = await fs.create('/a'), s = g.getattr().size;
    await g.write(0, fill(3, 2)); await g.close(); await h.close();
    const b = d.data.get('a'); return (s === 0 && b.length === 3 && b[0] === 2) || `new file ${s} bytes, on disk ${b.length} x ${b[0]} (want 0, 3 x 2)`;
  });
  await check(t + 'rm while open: the close is quiet and the name stays gone', async () => {
    const [d, fs] = mk({ a: fill(10, 1) }), h = await fs.open('/a', W);
    await h.write(0, fill(10, 3)); await fs.remove('/a', false); await h.close();
    return !d.data.has('a') || 'the file came back';
  });
  await check(t + 'mv over a file that is open (editors save this way)', async () => {
    const [d, fs] = mk({ new: fill(7, 1), old: fill(100, 2) }), h = await fs.open('/old', W);
    await h.write(0, fill(5, 9)); await fs.rename('/new', '/old');
    const s = (await fs.getattr('/old')).size; await h.close();
    const g = await fs.open('/old'), b = await g.read(0, 100); await g.close();
    return (s === 7 && b.length === 7 && b[0] === 1 && d.data.get('old')[0] === 1) || `size ${s}, read ${b.length} x ${b[0]} (want 7, 7 x 1)`;
  });
  await check(t + 'writes after mv of an open file (a log being rotated)', async () => {
    const [d, fs] = mk({ a: fill(5, 1) }), h = await fs.open('/a', W);
    await h.write(5, fill(5, 2)); await fs.rename('/a', '/b'); await h.write(10, fill(5, 3));
    const r = await h.read(0, 15); await h.close();
    const b = d.data.get('b'); return (!d.data.has('a') && r.length === 15 && b.length === 15 && b[0] === 1 && b[5] === 2 && b[10] === 3) || `b has ${b.length} bytes (want 15)`;
  });
  await check(t + 'after that close, the new name opens clean and the old name is free', async () => {
    const [d, fs] = mk({ a: fill(5, 1) }), h = await fs.open('/a', W);
    await fs.rename('/a', '/b'); await h.close();
    const g = await fs.create('/a'); await g.write(0, fill(2, 4)); await g.close();
    const s = (await fs.getattr('/b')).size; return (s === 5 && d.data.get('a').length === 2) || `b ${s}, a ${d.data.get('a').length} (want 5, 2)`;
  });
}
const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} mnt-open: ${res.length - bad}/${res.length} cases`);
process.exit(bad ? 1 : 0);
