// What: a second tab's copy of the saved disk, read from the browser's private files while the first tab keeps them open.
// Never: writes to the saved disk or takes its lock; the copy lives in this tab's memory and ends with it.

/* The engine keeps the disk in OPFS as kwdisk/kwdata-v1/: `meta` (two header slots of 4 KiB; the newer whole one counts) and
   `e<N>`, the N-th piece of `extent` bytes. A piece that is missing or short is zeros. The copy is handed to the engine as the
   template of a disk in memory, in the engine's own sparse format (KWSPARS1: header, block numbers, blocks). */
const BLOCK = 4096;
const SPARSE_HEADER = 24;
const TRIES = 3;

/** One header slot: its JSON, or null when it is not whole. */
function readSlot(bytes) {
  if (bytes.length < 16 || new TextDecoder().decode(bytes.subarray(0, 8)) !== 'KWOPFSH1') return null;
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(8, true);
  try {
    return JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + length)));
  } catch (e) {
    return null;
  }
}

function readHeader(meta) {
  const slots = [readSlot(meta.subarray(0, BLOCK)), readSlot(meta.subarray(BLOCK, 2 * BLOCK))].filter(Boolean);
  return slots.sort((a, b) => b.seq - a.seq)[0] || null;
}

/** The disk's files as they are now: Map of file name to File. */
async function listFiles(dir) {
  const files = new Map();
  for await (const [name, handle] of dir.entries()) if (handle.kind === 'file') files.set(name, await handle.getFile());
  return files;
}

/** Did the first tab write while we read? A name, a size or a time that changed says so. */
const sameFiles = (a, b) =>
  a.size === b.size &&
  [...a].every(
    ([name, f]) => b.has(name) && b.get(name).size === f.size && b.get(name).lastModified === f.lastModified,
  );

const isZero = (words, at) => {
  for (let i = at; i < at + BLOCK / 4; i++) if (words[i]) return false;
  return true;
};

/** The blocks that are not all zeros: { numbers, parts, bytes }, or null when they are more than `limit` bytes. */
async function readBlocks(files, extent, limit) {
  const numbers = [],
    parts = [];
  const pieces = [...files.keys()].filter((n) => /^e\d+$/.test(n)).map((n) => +n.slice(1));
  for (const piece of pieces.sort((a, b) => a - b)) {
    const raw = new Uint8Array(await files.get('e' + piece).arrayBuffer());
    const data = new Uint8Array(Math.ceil(raw.length / BLOCK) * BLOCK);
    data.set(raw);
    const words = new Uint32Array(data.buffer);
    let kept = 0; // the blocks that stay are moved to the front of `data`
    for (let at = 0; at < data.length; at += BLOCK) {
      if (isZero(words, at / 4)) continue;
      data.copyWithin(kept, at, at + BLOCK);
      kept += BLOCK;
      numbers.push((piece * extent + at) / BLOCK);
    }
    if (numbers.length * BLOCK > limit) return null;
    parts.push(data.slice(0, kept));
  }
  return { numbers, parts, bytes: numbers.length * BLOCK };
}

function encodeSparse(size, blocks) {
  const out = new Uint8Array(SPARSE_HEADER + 8 * blocks.numbers.length + blocks.bytes),
    view = new DataView(out.buffer);
  out.set(new TextEncoder().encode('KWSPARS1'));
  view.setBigUint64(8, BigInt(size), true);
  view.setUint32(16, BLOCK, true);
  view.setUint32(20, blocks.numbers.length, true);
  blocks.numbers.forEach((n, i) => view.setBigUint64(SPARSE_HEADER + 8 * i, BigInt(n), true));
  let at = SPARSE_HEADER + 8 * blocks.numbers.length;
  for (const part of blocks.parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * A copy of the saved disk for this tab.
 * @param {number} limit the most bytes of data to copy
 * @returns {Promise<{image?: Uint8Array, bytes?: number, why?: 'none' | 'big' | 'busy'}>} the image, or why there is none
 */
export async function copySavedDisk(limit) {
  let dir;
  try {
    dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk')).getDirectoryHandle(
      'kwdata-v1',
    );
  } catch (e) {
    return { why: 'none' };
  }
  for (let i = 0; i < TRIES; i++) {
    try {
      const files = await listFiles(dir),
        header = files.has('meta') && readHeader(new Uint8Array(await files.get('meta').arrayBuffer()));
      if (!header || !header.complete) return { why: 'none' };
      const blocks = await readBlocks(files, header.extent, limit);
      if (!blocks) return { why: 'big' };
      if (sameFiles(files, await listFiles(dir)))
        return { image: encodeSparse(header.size, blocks), bytes: blocks.bytes };
    } catch (e) {
      console.log('[disk copy] ' + ((e && e.message) || e)); // a file that changed or went away while it was read
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { why: 'busy' };
}
