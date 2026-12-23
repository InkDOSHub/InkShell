// TIDY-2: the folders of this device under /mnt, without a browser and without Linux: the read-only file list, the folder
// handle, the writable overlay. Their sizes, times, bytes, error codes, what is read from and written to the real folder,
// and what "Save changes" gets.
//
// Every check goes through what the page and the kernel use (filesFs, handleFs, overlayFs, hostMount), so moving code does
// not turn it red. mnt-race covers several writers, mnt-open files deleted or moved while open, mnt-store IndexedDB.
// node tests/mnt-files.mjs   (no packages, no browser, takes about two seconds)
import { filesFs, handleFs, hostMount, overlayFs, stats } from '../mnt-fs.js';
import { contents, DAY, domError, folderWith, Model } from './mnt-fakes.mjs';

const KB = 1024;
const MB = 1024 * KB;
const BLOCK = 64 * KB; // what is kept and written back of a changed file
const WRITE = { write: true };

const results = [];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameBytes = (a, b) => Buffer.compare(a, b) === 0;

/** `run` gives [what came out, what should], compared as JSON. */
async function check(name, run) {
  let problem = '';
  try {
    const [got, want] = await run();
    if (!same(got, want)) problem = ` -> ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`;
  } catch (e) {
    problem = ` -> threw ${e.stack}`;
  }
  results.push(!problem);
  console.log(`${problem ? 'FAIL ' : 'OK   '}${name}${problem.slice(0, 1500)}`);
}

/** The error code of something that must fail. */
async function code(run) {
  try {
    await run();
    return 'no error';
  } catch (e) {
    return e.code;
  }
}

function randomFrom(seed) {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
const randomByte = randomFrom(1);
const NOISE = Uint8Array.from({ length: 4 * MB }, () => randomByte(256));
/** `length` bytes that look random; another seed gives others. */
function bytes(length, seed) {
  const from = (seed * 7919) % MB;
  return NOISE.slice(from, from + length);
}
/** A short name for bytes, for messages. */
const brief = (u8) => `${u8.length}:${u8.reduce((sum, b) => (Math.imul(sum, 31) + b) >>> 0, 7)}`;
const all = async (handle) => handle.read(0, handle.getattr().size);
async function readFile(fs, path) {
  const handle = await fs.open(path);
  const data = await all(handle);
  if (handle.close) await handle.close();
  return data;
}
async function names(fs, path) {
  return (await fs.readdir(path)).map((e) => `${e.name} ${e.type}`).sort();
}

/** handleFs as in a Worker, the only place where browsers have createSyncAccessHandle. */
function inWorker(make) {
  globalThis.self = { WorkerGlobalScope: class {} };
  try {
    return make();
  } finally {
    delete globalThis.self;
  }
}

const picked = (path, data, lastModified = DAY) => ({ path, file: new File([data], path, { lastModified }) });
/** A big file that notes which parts are read. Its bytes say in which MB they are. */
function bigFile(size) {
  const file = {
    size,
    lastModified: DAY,
    asked: [],
    broken: false,
    slice: (from, to) => ({
      async arrayBuffer() {
        file.asked.push(from % MB ? `${from}` : from / MB);
        if (file.broken) throw domError('NotReadableError');
        return new Uint8Array(to - from).fill(from / MB).buffer;
      },
    }),
  };
  return file;
}

// ---- The read-only list ----

async function readOnlyList() {
  const web = (path) => Object.defineProperty(new File([path], 'x'), 'webkitRelativePath', { value: path });
  const tree = async (list) => {
    const fs = filesFs(list);
    return [await names(fs, '/'), fs.statfs().files];
  };
  await check('list: one picked folder is the mount point itself', async () => [
    await tree([web('Photos/a'), web('Photos/sub/b')]),
    [['a file', 'sub dir'], 2],
  ]);
  await check('list: files of several folders keep their folders', async () => [
    await tree([web('One/a'), web('Two/b')]),
    [['One dir', 'Two dir'], 2],
  ]);
  await check('list: loose files, and a path given beside the file', async () => [
    await tree([new File(['1'], 'loose'), picked('d/e/f', '2')]),
    [['d dir', 'loose file'], 2],
  ]);
  await check('list: a file and a folder with one name, the first one stays', async () => [
    await tree([picked('a', '1'), picked('a/b', '2'), picked('c', '3')]),
    [['a file', 'c file'], 3],
  ]);

  const fs = filesFs([picked('a', 'hello'), picked('d/b', 'x'), picked('new', '', 0)]);
  await check('list: size, time and rights', async () => {
    const { mtimeMs, ...folder } = fs.getattr('/d');
    const now = Math.abs(mtimeMs - Date.now()) < 1e4;
    const noTime = Math.abs(fs.getattr('/new').mtimeMs - Date.now()) < 1e4;
    return [
      [fs.getattr('/a'), folder, now, noTime, (await fs.open('/a')).getattr(), fs.readOnly, fs.statfs()],
      [
        { type: 'file', mode: 0o444, size: 5, mtimeMs: DAY },
        { type: 'dir', mode: 0o555, nlink: 2 },
        true,
        true,
        { type: 'file', mode: 0o444, size: 5, mtimeMs: DAY },
        true,
        { bsize: 4096, blocks: 0, bfree: 0, files: 3, ffree: 0 },
      ],
    ];
  });
  await check('list: errors', async () => [
    [
      await code(() => fs.getattr('/no')),
      await code(() => fs.getattr('/a/b')),
      await code(() => fs.readdir('/a')),
      await code(() => fs.open('/d')),
      await code(() => fs.open('/a', WRITE)),
      await code(() => fs.open('/a', { truncate: true })),
    ],
    ['ENOENT', 'ENOTDIR', 'ENOTDIR', 'EISDIR', 'EROFS', 'EROFS'],
  ]);
  await check('list: reads inside, across and past the end', async () => {
    const a = await fs.open('/a');
    const text = async (off, len) => Buffer.from(await a.read(off, len)).toString();
    return [
      [await text(1, 3), await text(3, 99), await text(5, 1), await text(9, 1), await text(0, 0)],
      ['ell', 'lo', '', '', ''],
    ];
  });
}

async function pieces() {
  await check('pieces: 1 MB each, four ahead when read in order, none ahead otherwise', async () => {
    const file = bigFile(8 * MB + 5);
    const handle = filesFs([{ path: 'f', file }]).open('/f');
    const asked = [];
    for (const off of [0, 1, 4, 7.5]) {
      const got = await handle.read(off * MB, MB);
      asked.push([got.length, got[0], got.at(-1), ...file.asked.splice(0)]);
    }
    return [
      asked,
      [
        [MB, 0, 0, 0],
        [MB, 1, 1, 2, 3, 4, 5, 1],
        [MB, 4, 4],
        [MB / 2 + 5, 7, 8, 7, 8],
      ],
    ];
  });
  await check('pieces: 16 MB are kept for all files, the longest unused one goes first', async () => {
    const [one, two] = [bigFile(12 * MB), bigFile(12 * MB)];
    const fs = filesFs([
      { path: '1', file: one },
      { path: '2', file: two },
    ]);
    const [a, b] = [fs.open('/1'), fs.open('/2')];
    const touch = (handle, i) => handle.read(i * MB + 1, 1);
    for (let i = 0; i < 12; i++) await touch(a, i);
    for (let i = 0; i < 4; i++) await touch(b, i);
    await touch(a, 0); // used again: now piece 1 is the oldest
    await touch(b, 4);
    one.asked.length = 0;
    two.asked.length = 0;
    const before = { ...stats };
    for (const i of [0, 2, 11]) await touch(a, i);
    const hits = stats.hits - before.hits;
    await touch(a, 1);
    const full = stats.peakCache <= 17 * MB;
    return [
      [one.asked, two.asked, hits, stats.slices - before.slices, stats.sliced - before.sliced, full],
      [[1], [], 3, 1, MB, true],
    ];
  });
  await check('pieces: a read that failed is tried again', async () => {
    const file = bigFile(MB);
    const handle = filesFs([{ path: 'f', file }]).open('/f');
    file.broken = true;
    const failed = await code(() => handle.read(0, 1));
    file.broken = false;
    return [
      [failed, (await handle.read(0, 1)).length],
      ['EIO', 1],
    ];
  });
}

// ---- The folder handle ----

/** In a file of 100 bytes: cut old bytes and grow, then the same with bytes written just before. */
async function cutAndGrow(fs) {
  await fs.setattr('/a', { size: 80 });
  const handle = await fs.open('/a', WRITE);
  await handle.setattr({ size: 50 });
  await handle.setattr({ size: 60 });
  const grown = (await handle.read(50, 10)).every((b) => b === 0);
  await handle.write(20, bytes(30, 2));
  await handle.setattr({ size: 40 });
  await handle.setattr({ size: 100 });
  await handle.close();
  return grown;
}
const CUT = brief(Buffer.concat([bytes(20, 1), bytes(20, 2), new Uint8Array(60)]));

const KINDS = {
  'folder, move()': { move: true },
  'folder, no move()': {},
  'folder in a worker': { move: true, sync: true },
};
const open = (root) => (root.can.sync ? inWorker(() => handleFs(root)) : handleFs(root));

async function folderHandle(kind, abilities) {
  const make = (files) => {
    const root = folderWith(files, abilities);
    return { root, log: root.can.log, fs: open(root) };
  };
  await check(`${kind}: size, time, rights and names`, async () => {
    const { fs } = make({ a: bytes(5, 1), 'd/b': bytes(1, 1) });
    const { mtimeMs, ...folder } = await fs.getattr('/d');
    const handle = await fs.open('/a', WRITE);
    const time = [(await fs.getattr('/a')).mtimeMs]; // of the open file
    await handle.setattr({ mtimeMs: 5000 });
    time.push((await fs.getattr('/a')).mtimeMs);
    await handle.write(5, bytes(2, 1));
    return [
      [
        await fs.getattr('/d/b'),
        folder,
        mtimeMs > DAY,
        time,
        (await fs.getattr('/a')).size,
        await names(fs, '/'),
        fs.readOnly,
      ],
      [
        { type: 'file', mode: 0o644, size: 1, mtimeMs: DAY },
        { type: 'dir', mode: 0o755, nlink: 2 },
        true,
        [DAY, 5000],
        7,
        ['a file', 'd dir'],
        false,
      ],
    ];
  });
  await check(`${kind}: errors`, async () => {
    const { fs } = make({ a: bytes(5, 1), 'd/b': bytes(1, 1) });
    const calls = [
      () => fs.getattr('/no'),
      () => fs.readdir('/a'),
      () => fs.open('/d'),
      () => fs.create('/a'),
      () => fs.create('/no/x'),
      () => fs.mkdir('/d'),
      () => fs.mkdir('/a'),
      () => fs.remove('/a', true),
      () => fs.remove('/d', false),
      () => fs.remove('/d', true),
      () => fs.remove('/no', false),
      () => fs.rename('/no', '/x'),
      () => fs.setattr('/d', { size: 1 }),
      () => fs.setattr('/no', { size: 1 }),
    ];
    const codes = [];
    for (const call of calls) codes.push(await code(call));
    return [
      codes.join(' '),
      'ENOENT ENOTDIR EISDIR EEXIST ENOENT EEXIST EEXIST ENOTDIR EISDIR ENOTEMPTY ENOENT ENOENT EISDIR ENOENT',
    ];
  });
  await check(`${kind}: a file made empty and written further on has zeros before that, no old bytes`, async () => {
    const { fs, root } = make({ a: bytes(200000, 1) });
    const handle = await fs.open('/a', { write: true, truncate: true });
    await handle.write(2 * BLOCK, bytes(5, 2));
    const want = new Uint8Array(2 * BLOCK + 5);
    want.set(bytes(5, 2), 2 * BLOCK);
    const open = brief(await all(handle));
    await handle.close();
    return [
      [open, brief(contents(root).a)],
      [brief(want), brief(want)],
    ];
  });
  await check(`${kind}: a file cut and grown again has zeros after the cut`, async () => {
    const { fs, root } = make({ a: bytes(100, 1) });
    const grown = await cutAndGrow(fs);
    const now = brief(contents(root).a); // no file is open: a new size by name is saved at once
    return [
      [grown, now, brief(await readFile(fs, '/a'))],
      [true, CUT, CUT],
    ];
  });
  await check(`${kind}: close() of the whole folder saves what is still open`, async () => {
    const { fs, root } = make({ a: bytes(5, 1) });
    const [one] = [await fs.open('/a', WRITE), await fs.open('/a', WRITE)];
    await one.write(0, bytes(5, 2));
    await fs.close();
    return [brief(contents(root).a), brief(bytes(5, 2))];
  });
  await check(`${kind}: the last close of a file saves it, fsync saves it at once`, async () => {
    const { fs, root } = make({ a: bytes(5, 1) });
    const [one, two] = [await fs.open('/a', WRITE), await fs.open('/a', WRITE)];
    await one.write(0, bytes(5, 2));
    await one.fsync();
    const first = brief(contents(root).a);
    await two.write(0, bytes(5, 3));
    await one.close();
    await two.write(5, bytes(5, 4));
    await two.close();
    return [
      [first, brief(contents(root).a)],
      [brief(bytes(5, 2)), brief(Buffer.concat([bytes(5, 3), bytes(5, 4)]))],
    ];
  });
}

async function folderWrites() {
  const long = bytes(200000, 3);
  const written = async (abilities, run) => {
    const root = folderWith({ a: long }, abilities);
    const fs = open(root);
    const handle = await fs.open('/a', WRITE);
    await run(handle);
    await handle.close();
    return root.can.log;
  };
  await check('what is written: only the 64 KB blocks that changed, in order', async () => [
    await written({}, async (handle) => {
      await handle.write(199990, bytes(30, 1));
      await handle.write(70000, bytes(10, 1));
    }),
    ['open', 'size 200020', 'write 65536+65536', 'write 196608+3412', 'close'],
  ]);
  await check('what is written: a shorter file, and one that grew again', async () => [
    await written({}, async (handle) => {
      await handle.setattr({ size: 70000 });
      await handle.fsync();
      await handle.setattr({ size: 10 });
      await handle.setattr({ size: 90000 });
    }),
    ['open', 'size 70000', 'write 65536+4464', 'close', 'open', 'size 10', 'size 90000', 'write 0+65536', 'close'],
  ]);
  await check('what is written: nothing for a file that was only read', async () => [await written({}, all), []]);
  await check('what is written: nothing again when nothing changed since', async () => [
    await written({}, async (handle) => {
      await handle.write(0, bytes(5, 1));
      await handle.setattr({ size: BLOCK });
      await handle.fsync();
    }),
    ['open', 'size 65536', 'write 0+65536', 'close'],
  ]);
  await check('what is written: on the page itself never through createSyncAccessHandle', async () => {
    const root = folderWith({ a: long }, { sync: true });
    await readFile(handleFs(root), '/a');
    return [root.can.log, []];
  });
  await check('what is written: at 8 MB, without waiting for a close', async () => {
    const root = folderWith({ a: new Uint8Array(0) });
    const handle = await open(root).open('/a', WRITE);
    await handle.write(0, new Uint8Array(8 * MB - BLOCK));
    const before = root.can.log.length;
    await handle.write(8 * MB - BLOCK, new Uint8Array(1));
    return [
      [before, contents(root).a.length],
      [0, 8 * MB - BLOCK + 1],
    ];
  });
  await check('what is written: in a worker, straight to the file', async () => [
    await written({ sync: true }, async (handle) => {
      await handle.write(70000, bytes(10, 1));
      await handle.setattr({ size: 70005 });
    }),
    ['open sync', 'write 70000+10', 'size 70005', 'flush', 'close'],
  ]);
  await check('a full disk: the write fails, the data stays, and a later try saves it', async () => {
    const root = folderWith({ a: bytes(5, 1) }, { full: true });
    const handle = await open(root).open('/a', WRITE);
    await handle.write(0, bytes(5, 2));
    const failed = await code(() => handle.fsync());
    const kept = brief(await all(handle));
    const log = root.can.log.splice(0);
    root.can.full = false;
    await handle.fsync();
    return [
      [failed, kept, log, brief(contents(root).a)],
      ['ENOSPC', brief(bytes(5, 2)), ['open', 'abort'], brief(bytes(5, 2))],
    ];
  });
}

async function folderRest() {
  await check('a folder is renamed only where the browser can move it', async () => {
    const root = folderWith({ 'd/b': bytes(1, 1) });
    const without = await code(() => open(root).rename('/d', '/e'));
    root.children.get('d').move = async (to, name) => {
      to.children.set(name, root.children.get('d'));
      to.children.delete('d');
    };
    await open(root).rename('/d', '/e');
    return [
      [without, Object.keys(contents(root))],
      ['EXDEV', ['e/', 'e/b']],
    ];
  });
  await check('without move(), a file is copied in pieces of 1 MB', async () => {
    const root = folderWith({ a: bytes(2 * MB + 5, 1) });
    await open(root).rename('/a', '/b');
    return [
      [root.can.log, brief(contents(root).b)],
      [
        ['open empty', `write 0+${MB}`, `write ${MB}+${MB}`, `write ${2 * MB}+5`, 'close', 'remove a'],
        brief(bytes(2 * MB + 5, 1)),
      ],
    ];
  });
  await check('names of the browser errors become Linux codes', async () => {
    const want = {
      NotFoundError: 'ENOENT',
      InvalidModificationError: 'ENOTEMPTY',
      NoModificationAllowedError: 'EBUSY',
      NotAllowedError: 'EACCES',
      SecurityError: 'EACCES',
      QuotaExceededError: 'ENOSPC',
      InvalidStateError: 'EIO',
      TypeError: 'EINVAL',
      SomethingElse: 'EIO',
    };
    const got = {};
    for (const fail of Object.keys(want)) got[fail] = await code(() => open(folderWith({}, { fail })).getattr('/a'));
    return [got, want];
  });
  await check('a browser that has values() and no entries()', async () => {
    const root = folderWith({ a: bytes(1, 1), 'd/b': bytes(1, 1) });
    root.entries = undefined;
    root.values = async function* () {
      yield* this.children.values();
    };
    return [await names(open(root), '/'), ['a file', 'd dir']];
  });
  await check('free space: what the browser says, or a fixed answer', async () => {
    const fs = open(folderWith({}));
    const without = await fs.statfs();
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { estimate: async () => ({ quota: 4096 * 100, usage: 4096 * 30 + 1 }) },
    });
    const { blocks, bfree } = await fs.statfs();
    delete navigator.storage;
    return [
      [without, blocks, bfree],
      [{ bsize: 4096, blocks: 1 << 24, bfree: 1 << 23, files: 1 << 20, ffree: 1 << 19 }, 100, 69],
    ];
  });
}

// ---- The writable overlay on a list ----

const overlay = () => overlayFs([picked('a', bytes(5, 1)), picked('d/b', bytes(1, 1)), picked('d/c', bytes(2, 1))]);
async function put(fs, path, data) {
  const handle = await fs.create(path);
  await handle.write(0, data);
  await handle.close();
}

async function writableOverlay() {
  await check('overlay: size, time and rights', async () => {
    const fs = overlay();
    const before = [await fs.getattr('/a'), (await fs.getattr('/d')).mode, (await fs.getattr('/')).mode];
    const handle = await fs.open('/a', WRITE);
    await handle.write(5, bytes(2, 1));
    const { mtimeMs, ...changed } = handle.getattr();
    await handle.setattr({ mtimeMs: 5000 });
    const times = [mtimeMs > DAY, (await fs.getattr('/a')).mtimeMs];
    return [
      [before, changed, times, fs.readOnly, fs.overlay, fs.storage(), fs.statfs()],
      [
        [{ type: 'file', mode: 0o644, size: 5, mtimeMs: DAY }, 0o755, 0o755],
        { type: 'file', mode: 0o644, size: 7 },
        [true, 5000],
        false,
        true,
        'memory',
        { bsize: 4096, blocks: 1 << 22, bfree: 1 << 21, files: 1 << 20, ffree: 1 << 19 },
      ],
    ];
  });
  await check('overlay: errors', async () => {
    const fs = overlay();
    const calls = [
      () => fs.getattr('/no'),
      () => fs.readdir('/no'),
      () => fs.readdir('/a'),
      () => fs.open('/no'),
      () => fs.open('/d'),
      () => fs.create('/a'),
      () => fs.create('/no/x'),
      () => fs.create('/a/x'),
      () => fs.mkdir('/d'),
      () => fs.mkdir('/no/x'),
      () => fs.remove('/a', true),
      () => fs.remove('/d', false),
      () => fs.remove('/d', true),
      () => fs.remove('/no', false),
      () => fs.rename('/no', '/x'),
      () => fs.rename('/d', '/x'),
      () => fs.rename('/a', '/d'),
      () => fs.rename('/a', '/no/x'),
      () => fs.setattr('/d', { size: 1 }),
      () => fs.setattr('/no', { size: 1 }),
      () => fs.blobOf('/a'), // not changed
    ];
    const codes = [];
    for (const call of calls) codes.push(await code(call));
    return [
      [codes.join(' '), fs.changes()],
      [
        'ENOENT ENOENT ENOTDIR ENOENT EISDIR EEXIST ENOENT ENOTDIR EEXIST ENOENT ENOTDIR EISDIR ENOTEMPTY ENOENT ' +
          'ENOENT EXDEV EISDIR ENOENT EISDIR ENOENT ENOENT',
        [],
      ],
    ];
  });
  await check('overlay: a file cut and grown again has zeros after the cut', async () => {
    const fs = overlayFs([picked('a', bytes(100, 1))]);
    return [
      [await cutAndGrow(fs), brief(await readFile(fs, '/a'))],
      [true, CUT],
    ];
  });
  await check('overlay: a file opened to be emptied, and nothing else', async () => {
    const fs = overlay();
    await (await fs.open('/a', { truncate: true })).close();
    return [(await fs.getattr('/a')).size, 0];
  });
  await check('overlay: a file opened to write but not written is no change', async () => {
    const fs = overlay();
    await (await fs.open('/a', WRITE)).close();
    await fs.setattr('/a', { mtimeMs: 5 });
    await fs.rename('/a', '/a');
    return [
      [fs.changes(), (await fs.getattr('/a')).mtimeMs],
      [[], DAY],
    ];
  });
}

async function saveChanges() {
  const listed = async (run) => {
    const fs = overlay();
    await run(fs);
    return fs.changes().map((c) => `${c.kind} ${c.path} ${c.size}${c.dir ? ' folder' : ''}`);
  };
  await check('changes: changed, new and deleted files, sorted by name', async () => [
    await listed(async (fs) => {
      await put(fs, '/z', bytes(3, 1));
      await fs.remove('/d/b', false);
      await fs.setattr('/a', { size: 2 });
    }),
    ['modified /a 2', 'deleted /d/b 0', 'new /z 3'],
  ]);
  await check('changes: a file moved away, moved over another, and one that was new and is gone', async () => [
    await listed(async (fs) => {
      await fs.rename('/a', '/d/b');
      await put(fs, '/x', bytes(3, 1));
      await fs.rename('/x', '/y');
      await put(fs, '/gone', bytes(3, 1));
      await fs.remove('/gone', false);
    }),
    ['deleted /a 0', 'new /d/b 5', 'new /y 3'],
  ]);
  await check('changes: only new folders that are empty are listed', async () => [
    await listed(async (fs) => {
      await fs.mkdir('/empty');
      await fs.mkdir('/full');
      await put(fs, '/full/x', bytes(1, 1));
    }),
    ['new /empty 0 folder', 'new /full/x 1'],
  ]);
  await check('changes: a deleted folder, and a file with its name', async () => [
    await listed(async (fs) => {
      await fs.remove('/d/b', false);
      await fs.remove('/d/c', false);
      await fs.remove('/d', true);
      await put(fs, '/d', bytes(4, 1));
    }),
    ['new /d 4', 'deleted /d/b 0', 'deleted /d/c 0'],
  ]);
  await check('blobOf: old and new bytes together, also of a file that is still open', async () => {
    const old = bytes(3 * MB, 1);
    const fs = overlayFs([picked('big', old)]);
    const handle = await fs.open('/big', WRITE);
    await handle.write(MB - 3, bytes(10, 2));
    const blob = await fs.blobOf('/big');
    old.set(bytes(10, 2), MB - 3);
    return [
      [blob.size, blob.type, sameBytes(new Uint8Array(await blob.arrayBuffer()), old)],
      [3 * MB, 'application/octet-stream', true],
    ];
  });
}

async function mounts() {
  await check('hostMount: a folder handle, a list, a list with the overlay', async () => {
    const list = [picked('a', '1')];
    const made = [hostMount(folderWith({})), hostMount(list), hostMount(list, { overlay: true })];
    return [
      made.map((m) => [m.readOnly, m.fs.readOnly, !!m.fs.overlay]),
      [
        [false, false, false],
        [true, true, false],
        [false, false, true],
      ],
    ];
  });
}

// ---- Random work on a folder, beside a plain model of it ----

const START = { a: bytes(150000, 1), 'd/b': bytes(BLOCK, 2), 'd/c': bytes(10, 3) };
const PATHS = ['a', 'b', 'd/b', 'd/c', 'e/x', 'e/y', 'no/x'];
const EDGES = [0, 1, 9, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 149999, 170000];

/** One random step: [what it does, on the real thing, on the model]. */
function step(next, fs, model, handles) {
  const pick = (list) => list[next(list.length)];
  const path = pick(PATHS);
  const at = pick(EDGES);
  const data = bytes(pick([1, 7, 5000, BLOCK, BLOCK + 9]), next(1e6));
  const shut = async (name) => {
    await handles.get(name)?.close();
    handles.delete(name);
  };
  const steps = {
    async write() {
      if (!handles.has(path)) handles.set(path, await fs.open(`/${path}`, WRITE));
      await handles.get(path).write(at, data);
    },
    async read() {
      const got = await readFile(fs, `/${path}`);
      if (!sameBytes(got, model.need(path))) throw new Error(`${path}: ${brief(got)}, not ${brief(model.need(path))}`);
    },
    close: () => shut(path),
    async create() {
      const made = await fs.create(`/${path}`);
      await made.write(0, data);
      await made.close();
    },
    resize: () => fs.setattr(`/${path}`, { size: at }),
    empty: async () => (await fs.open(`/${path}`, { write: true, truncate: true })).close(),
    async remove() {
      await shut(path);
      await fs.remove(`/${path}`, false);
    },
    async rename() {
      await shut(path);
      await shut('b');
      await fs.rename(`/${path}`, '/b');
    },
    mkdir: () => fs.mkdir('/e'),
  };
  const inModel = {
    write: () => model.write(path, at, data),
    read: () => model.need(path),
    close: () => {},
    create: () => model.add(path, data),
    resize: () => model.resize(path, at),
    empty: () => model.resize(path, 0),
    remove: () => model.remove(path),
    rename: () => model.rename(path, 'b'),
    mkdir: () => model.add('e/', null),
  };
  const what = pick(['write', 'write', 'write', 'read', 'read', ...Object.keys(steps).slice(2)]);
  if (what === 'rename' && path === 'b') return step(next, fs, model, handles);
  return [`${what} ${path} ${at}`, steps[what], inModel[what]];
}

async function randomWork(seed, fs, result) {
  const next = randomFrom(seed);
  const model = new Model(START);
  const handles = new Map();
  const done = [];
  const differs = (why) => `${why} after ${done.slice(-6).join(', ')}`;
  for (let i = 0; i < 60; i++) {
    const [what, real, inModel] = step(next, fs, model, handles);
    done.push(what);
    const got = await code(async () => real());
    const want = await code(async () => inModel());
    if (got !== want) return differs(`${got}, not ${want}`);
  }
  for (const folder of ['', 'd/'].filter((f) => !f || model.files.has(f))) {
    const got = await names(fs, `/${folder}`);
    if (!same(got, model.list(folder))) return differs(`names of /${folder}: ${got}`);
  }
  await fs.close();
  const [got, want] = [await result(), Object.fromEntries(model.files)];
  const text = (files) =>
    Object.keys(files)
      .sort()
      .map((p) => `${p} ${files[p] && brief(files[p])}`);
  return same(text(got), text(want)) || differs(`in the end ${text(got)}, not ${text(want)}`);
}

/** The picked files with the listed changes made to them, as "Save changes" does. */
async function saved(fs) {
  const files = { ...START, 'd/': null };
  for (const { path, kind, dir } of fs.changes()) {
    const name = path.slice(1);
    if (kind === 'deleted') delete files[name];
    else if (dir) files[`${name}/`] = null;
    else files[name] = new Uint8Array(await (await fs.blobOf(path)).arrayBuffer());
    if (name.startsWith('e/')) files['e/'] = null;
  }
  return files;
}

async function randomFolders() {
  const RUNS = 40;
  for (const [kind, abilities] of [...Object.entries(KINDS), ['overlay', null]]) {
    await check(`${kind}: ${RUNS} times 60 random steps give the same files as a plain model`, async () => {
      const wrong = [];
      for (let seed = 1; seed <= RUNS; seed++) {
        const root = folderWith(START, abilities ?? {});
        const list = Object.entries(START).map(([path, data]) => picked(path, data));
        const fs = abilities ? open(root) : overlayFs(list);
        const outcome = await randomWork(seed, fs, () => (abilities ? contents(root) : saved(fs)));
        if (outcome !== true) wrong.push(`run ${seed}: ${outcome}`);
      }
      return [wrong.slice(0, 3), []];
    });
  }
}

await readOnlyList();
await pieces();
for (const [kind, abilities] of Object.entries(KINDS)) await folderHandle(kind, abilities);
await folderWrites();
await folderRest();
await writableOverlay();
await saveChanges();
await mounts();
await randomFolders();
const good = results.filter(Boolean).length;
console.log('=== SUMMARY ===');
console.log(`${good === results.length ? 'OK' : 'FAIL'} mnt-files: ${good}/${results.length} cases`);
process.exit(good === results.length ? 0 : 1);
