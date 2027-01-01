// DATA-WRITE-ERRORS: the folder's close() (mnt-folder.js handleFs) when the last write of an open file fails.
// The kernel calls fs.close() when the mount ends and only logs a rejection, so the folder itself must: warn the user,
// keep the changes that did not reach the folder (a later close() or open of the same file writes them), and still
// close the other files.
// node tests/mnt-close-fail.mjs   (no packages)
import { handleFs, hostMount } from '../mnt-fs.js';

const fill = (n, c) => new Uint8Array(n).fill(c);
const dom = (name) => Object.assign(new Error(name), { name });
const res = [];
const check = async (name, f) => {
  let r;
  try {
    r = await f();
  } catch (e) {
    r = 'threw ' + (e.code || e.name) + ': ' + e.message;
  }
  res.push(r === true);
  console.log((r === true ? 'OK   ' : 'FAIL ') + name + (r === true ? '' : ' -> ' + r));
};

// A folder in memory; `fail` names the files whose writable cannot be closed (the bytes never reach the file), as a full
// disk or a folder permission taken back does in browsers.
class FH {
  constructor(dir, name) {
    this.kind = 'file';
    this.dir = dir;
    this.name = name;
  }
  async getFile() {
    return new File([this.dir.data.get(this.name)], this.name, { lastModified: 1.7e12 });
  }
  async createWritable(o = {}) {
    let b = o.keepExistingData ? this.dir.data.get(this.name).slice() : new Uint8Array(0);
    const size = (n) => {
      const c = new Uint8Array(n);
      c.set(b.subarray(0, n));
      b = c;
    };
    return {
      write: async (x) => {
        if (x.type === 'truncate') return size(x.size);
        if (x.position + x.data.length > b.length) size(x.position + x.data.length);
        b.set(x.data, x.position);
      },
      close: async () => {
        if (this.dir.fail.has(this.name)) throw dom('QuotaExceededError');
        this.dir.data.set(this.name, b);
      },
      abort: async () => {
        this.dir.aborts++;
      },
    };
  }
}
class DH {
  constructor(files) {
    this.kind = 'directory';
    this.data = new Map(Object.entries(files));
    this.fail = new Set();
    this.aborts = 0;
  }
  async getFileHandle(n, o = {}) {
    if (!this.data.has(n)) {
      if (!o.create) throw dom('NotFoundError');
      this.data.set(n, new Uint8Array(0));
    }
    return new FH(this, n);
  }
  async getDirectoryHandle() {
    throw dom('NotFoundError');
  }
  async removeEntry(n) {
    this.data.delete(n);
  }
  async *entries() {
    for (const n of this.data.keys()) yield [n, new FH(this, n)];
  }
}
const W = { write: true };
// two files still open when the mount ends: a.bin's last write fails, b.bin's works
async function setup(mk = handleFs) {
  const d = new DH({ 'a.bin': fill(100, 1), 'b.bin': fill(100, 1) }),
    said = [];
  const fs = mk(d, { warn: (t) => said.push(t) });
  const a = await fs.open('/a.bin', W),
    b = await fs.open('/b.bin', W);
  await a.write(0, fill(10, 7));
  await b.write(0, fill(10, 8));
  d.fail.add('a.bin');
  return { d, fs, said, a, b };
}

await check('close() ends without an error when one last write fails', async () => {
  const { fs } = await setup();
  const r = await Promise.race([
    fs.close().then(
      () => 'done',
      (e) => 'threw ' + e.message,
    ),
    new Promise((ok) => setTimeout(() => ok('hung'), 2000)),
  ]);
  return r === 'done' || r;
});
await check('the other open file still reaches the folder', async () => {
  const { d, fs } = await setup();
  await fs.close();
  return d.data.get('b.bin')[0] === 8 || `b.bin[0] = ${d.data.get('b.bin')[0]} (want 8)`;
});
await check('the user is warned, with the file name and the reason', async () => {
  const { fs, said } = await setup();
  await fs.close();
  return (
    (said.length === 1 && /a\.bin/.test(said[0]) && /ENOSPC|QuotaExceeded/.test(said[0]) && !/b\.bin/.test(said[0])) ||
    `warnings: ${JSON.stringify(said)}`
  );
});
await check('the folder keeps its old bytes (the failed write is cancelled, not half done)', async () => {
  const { d, fs } = await setup();
  await fs.close();
  return (
    (d.data.get('a.bin')[0] === 1 && d.aborts === 1) ||
    `a.bin[0] = ${d.data.get('a.bin')[0]}, aborts ${d.aborts} (want 1, 1)`
  );
});
await check('the changes stay pending: a second close() writes them once the folder accepts writes', async () => {
  const { d, fs, said } = await setup();
  await fs.close();
  d.fail.clear();
  await fs.close();
  const x = d.data.get('a.bin');
  return (
    (x[0] === 7 && x[10] === 1 && x.length === 100 && said.length === 1) ||
    `a.bin ${x[0]}, ${x[10]}, ${x.length} bytes, ${said.length} warnings (want 7, 1, 100, 1)`
  );
});
await check('the changes stay pending: opening the file again reads them, and its close writes them', async () => {
  const { d, fs } = await setup();
  await fs.close();
  const h = await fs.open('/a.bin', W);
  const seen = (await h.read(0, 1))[0];
  d.fail.clear();
  await h.close();
  return (seen === 7 && d.data.get('a.bin')[0] === 7) || `read ${seen}, folder ${d.data.get('a.bin')[0]} (want 7, 7)`;
});
await check('still failing on the second close(): warned again, still pending', async () => {
  const { d, fs, said } = await setup();
  await fs.close();
  await fs.close();
  d.fail.clear();
  await fs.close();
  return (
    (said.length === 2 && d.data.get('a.bin')[0] === 7) ||
    `${said.length} warnings, a.bin[0] = ${d.data.get('a.bin')[0]} (want 2, 7)`
  );
});
await check('no warning when every write works', async () => {
  const d = new DH({ 'a.bin': fill(100, 1) }),
    said = [];
  const fs = handleFs(d, { warn: (t) => said.push(t) });
  const a = await fs.open('/a.bin', W);
  await a.write(0, fill(10, 7));
  await fs.close();
  return (
    (said.length === 0 && d.data.get('a.bin')[0] === 7) ||
    `warnings ${JSON.stringify(said)}, a.bin[0] = ${d.data.get('a.bin')[0]}`
  );
});
await check('hostMount (the path uk-files.js uses) passes the warning on', async () => {
  const { fs, said } = await setup((d, o) => hostMount(d, o).fs);
  await fs.close();
  return said.length === 1 || `warnings: ${JSON.stringify(said)}`;
});

const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} mnt-close-fail: ${res.length - bad}/${res.length} cases`);
process.exit(bad ? 1 : 0);
