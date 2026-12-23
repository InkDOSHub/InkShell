// What: a second tab's copy of the saved disk, read from the browser's private files while the first tab keeps them open.
// Never: writes to the saved disk or takes its lock; the copy lives in this tab's memory and ends with it.

/* The engine keeps the disk in OPFS as kwdisk/kwdata-v1/: `meta` (two header slots of 4 KiB; the newer whole one counts) and
   `e<N>`, the N-th piece of `extent` bytes. A piece that is missing or short is zeros. The copy is handed to the engine as the
   template of a disk in memory, in the engine's own sparse format (KWSPARS1: header, block numbers, blocks). */
const BLOCK = 4096;
const SPARSE_HEADER = 24;
const PASSES = 3; // at least, and until
const WAIT_MS = 5000; // the first tab had this long to stop writing for a moment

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

const isZero = (words, at) => {
  for (let i = at; i < at + BLOCK / 4; i++) if (words[i]) return false;
  return true;
};

/** One piece of the disk without its blocks of zeros: { numbers, data }. */
function packPiece(piece, raw, extent) {
  const data = new Uint8Array(Math.ceil(raw.length / BLOCK) * BLOCK),
    numbers = [];
  data.set(raw);
  const words = new Uint32Array(data.buffer);
  let kept = 0; // the blocks that stay are moved to the front of `data`
  for (let at = 0; at < data.length; at += BLOCK) {
    if (isZero(words, at / 4)) continue;
    data.copyWithin(kept, at, at + BLOCK);
    kept += BLOCK;
    numbers.push((piece * extent + at) / BLOCK);
  }
  return { numbers, data: data.slice(0, kept) };
}

const bytesOf = async (handle) => new Uint8Array(await (await handle.getFile()).arrayBuffer());
const readHead = async (dir) => readHeader(await bytesOf(await dir.getFileHandle('meta')));

/** One pass over the disk's files: what changed since the last one is read into `known` (name -> { sum, numbers, data }). */
async function readChanged(dir, extent, known, limit) {
  const seen = new Set();
  let changed = false,
    bytes = 0;
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'file' || !/^(meta|e\d+)$/.test(name)) continue;
    seen.add(name);
    const raw = await bytesOf(handle),
      sum = new Uint8Array(await crypto.subtle.digest('SHA-256', raw)).join();
    if (known.get(name)?.sum !== sum) {
      changed = true;
      known.set(name, { sum, ...(name === 'meta' ? {} : packPiece(+name.slice(1), raw, extent)) });
    }
    bytes += known.get(name).data?.length || 0;
    if (bytes > limit) return { bytes, changed };
  }
  for (const name of [...known.keys()])
    if (!seen.has(name)) {
      changed = true;
      known.delete(name);
    }
  return { bytes, changed };
}

/** The disk as the engine's sparse image, blocks in order. */
function encodeSparse(size, known, bytes) {
  const pieces = [...known.values()].filter((p) => p.data?.length).sort((a, b) => a.numbers[0] - b.numbers[0]),
    count = bytes / BLOCK,
    out = new Uint8Array(SPARSE_HEADER + 8 * count + bytes),
    view = new DataView(out.buffer);
  out.set(new TextEncoder().encode('KWSPARS1'));
  view.setBigUint64(8, BigInt(size), true);
  view.setUint32(16, BLOCK, true);
  view.setUint32(20, count, true);
  let i = 0,
    at = SPARSE_HEADER + 8 * count;
  for (const { numbers, data } of pieces) {
    for (const n of numbers) view.setBigUint64(SPARSE_HEADER + 8 * i++, BigInt(n), true);
    out.set(data, at);
    at += data.length;
  }
  return out;
}

/**
 * A copy of the saved disk for this tab. The files are read again until a whole pass finds what the pass before it found: then
 * all of it was on the disk at one moment, as after a power cut, and ext4 repairs that by itself. The time of a file is no
 * proof: the first tab writes in place, times are coarse, and Windows may set them late.
 * @param {number} limit the most bytes of data to copy
 * @returns {Promise<{image?: Uint8Array, bytes?: number, why?: 'none' | 'big' | 'busy'}>} the image, or why there is none
 */
export async function copySavedDisk(limit) {
  let dir;
  try {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('kwdisk');
    dir = await root.getDirectoryHandle('kwdata-v1');
    await dir.getFileHandle('meta');
  } catch (e) {
    return { why: 'none' };
  }
  const known = new Map(),
    end = performance.now() + WAIT_MS;
  for (let pass = 0; pass < PASSES || performance.now() < end; pass++) {
    try {
      const header = await readHead(dir);
      if (!header || !header.complete) return { why: 'none' };
      const { bytes, changed } = await readChanged(dir, header.extent, known, limit);
      if (bytes > limit) return { why: 'big' };
      if (!changed) return { image: encodeSparse(header.size, known, bytes), bytes };
    } catch (e) {
      console.log('[disk copy] ' + ((e && e.message) || e)); // a file that changed or went away while it was read
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  return { why: 'busy' };
}
