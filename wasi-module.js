// What: what can be told from a WebAssembly file alone: its keys, the compiled modules kept.
// Never: need a running program.
// What is known of a WebAssembly file itself (for wasi.js and inkwasi.js): keys, the compiled modules kept, and where a
// module keeps wasi-libc's current folder. Nothing here needs a running program.
let exnrefOk;
/** Does this engine accept exnref (the exceptions the setjmp/longjmp builds of awk, bc, python3 use)? Checked once. */
export function hasExnref() {
  if (globalThis.INKSHELL_NO_EXNREF) return false; // test hook (tests/exnref-fallback.mjs)
  if (exnrefOk === undefined) {
    try {
      exnrefOk = WebAssembly.validate(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 5, 1, 0x60, 0, 1, 0x69]));
    } catch {
      exnrefOk = false;
    }
  }
  return exnrefOk;
}

/** wasi-libc's working-directory pointer (__wasilibc_cwd, initially the address of a "/" string):
 *  { ptr, lit } when exactly one word of the active data segments points at a "/\0" string and that
 * address is an i32.const in the code (or, when none is, the offset of an "i32.const 0; i32.load"); null otherwise
 * (then the module keeps the fallback folders). */
export function cwdSlot(b) {
  let p = 8,
    code = null;
  const segs = [];
  const leb = () => {
    let r = 0,
      s = 0,
      c;
    do {
      c = b[p++];
      r += (c & 127) * 2 ** s;
      s += 7;
    } while (c & 128);
    return r;
  };
  try {
    while (p < b.length) {
      const id = b[p++],
        len = leb(),
        end = p + len;
      if (id === 10) code = [p, end];
      if (id === 11)
        for (let n = leb(); n > 0; n--) {
          const fl = leb();
          if (fl === 1) {
            p += leb();
            continue;
          }
          if (fl === 2) leb();
          if (b[p++] !== 0x41) return null;
          const off = leb();
          p++;
          const l = leb(); // i32.const (a positive value reads the same as unsigned), end
          segs.push([off, p, l]);
          p += l;
        }
      p = end;
    }
  } catch {
    return null;
  }
  const top = segs.reduce((t, [o, , l]) => Math.max(t, o + l), 0);
  if (!code || top > 1 << 28) return null;
  const m = new Uint8Array(top + 1); // the data as it is in memory at start
  for (const [o, q, l] of segs) m.set(b.subarray(q, q + l), o);
  const at = (a) => (a < top ? m[a] : 0);
  const found = [];
  for (const [o, q, l] of segs) {
    for (let i = (4 - (o % 4)) % 4; i + 4 <= l; i += 4) {
      const v = b[q + i] | (b[q + i + 1] << 8) | (b[q + i + 2] << 16) | (b[q + i + 3] << 24);
      if (v > 0 && at(v) === 47 && at(v + 1) === 0) found.push({ ptr: o + i, lit: v });
      if (found.length > 64) return null;
    }
  }
  const want = new Map(found.map((f) => [f.ptr, f])),
    used = new Set();
  for (let i = code[0]; i < code[1] - 5; i++) {
    // every i32.const that names one of them
    if (b[i] !== 0x41) continue;
    let v = 0,
      k = 0,
      c;
    do {
      c = b[i + 1 + k];
      v += (c & 127) * 2 ** (7 * k);
      k++;
    } while (c & 128 && k < 5);
    if (!(c & 64) && want.has(v)) used.add(want.get(v));
  }
  if (!used.size)
    for (let i = code[0]; i < code[1] - 8; i++) {
      // newer clang: "i32.const 0; i32.load offset=ptr"
      if (b[i] !== 0x41 || b[i + 1] !== 0 || b[i + 2] !== 0x28) continue;
      let j = i + 3,
        v = 0,
        k = 0,
        c;
      while (b[j++] & 128); // alignment
      do {
        c = b[j++];
        v += (c & 127) * 2 ** (7 * k);
        k++;
      } while (c & 128 && k < 5);
      if (want.has(v)) used.add(want.get(v));
    }
  return used.size === 1 ? [...used][0] : null;
}

/** A key for the module's content (length + two 32-bit hashes of all of it; a few ms for python's 26 MB). */
export function moduleKey(b) {
  let h1 = 0x811c9dc5,
    h2 = 0x9e3779b9,
    i = 0;
  if (b.byteOffset % 4 === 0) {
    const w = new Uint32Array(b.buffer, b.byteOffset, b.length >>> 2);
    for (; i < w.length; i++) {
      const v = w[i];
      h1 = Math.imul(h1 ^ v, 0x01000193);
      h1 = (h1 << 13) | (h1 >>> 19);
      h2 = Math.imul((h2 + v) | 0, 0x85ebca6b);
      h2 ^= h2 >>> 15;
    }
    i *= 4;
  }
  for (; i < b.length; i++) {
    h1 = Math.imul(h1 ^ b[i], 0x01000193);
    h2 = Math.imul((h2 + b[i]) | 0, 0x85ebca6b) ^ (h2 >>> 15);
  }
  return b.length + ':' + (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16);
}
/** A cheap key for the module file of process `pid`: the kernel's version of the file (wasi_module_gen,
 *  new at each change of it) with this engine's id, path and length; null when the file has none (a
 *  small file kept in memory, or an engine without the export): then moduleKey (a hash) is used. */
const engIds = new WeakMap();
export function genKey(x, pid, path, len, id) {
  const g = typeof x.wasi_module_gen === 'function' ? x.wasi_module_gen(pid) : 0;
  if (!g) return null;
  if (id == null) {
    if (!engIds.has(x)) engIds.set(x, Math.random().toString(36).slice(2));
    id = engIds.get(x);
  }
  return id + ':' + g + ':' + len + ':' + path;
}
/** Compiled modules by key (genKey): a program run again is not compiled again (V8/JSC also keep the
 *  functions compiled lazily by the earlier runs). A few only: each holds the module's machine code. */
export const modCache = new Map();
const MODS = 4;
export function cacheModule(cache, key, mod) {
  cache.delete(key);
  cache.set(key, mod);
  while (cache.size > MODS) cache.delete(cache.keys().next().value);
}
/** A cheap key (length + FNV of the first and last 4 KB: ~0 ms) for the catalog modules whose cwdSlot is
 *  shipped in KNOWN (tools/wasm-tools/known-slots.mjs computes them from the catalog files). */
export function fastKey(b) {
  let h = 0x811c9dc5;
  for (const [a, e] of [
    [0, Math.min(4096, b.length)],
    [Math.max(0, b.length - 4096), b.length],
  ])
    for (let i = a; i < e; i++) h = Math.imul(h ^ b[i], 0x01000193);
  return b.length + ':' + (h >>> 0).toString(16);
}
/** Shipped cwdSlot of the catalog modules, by fastKey (no search, no hash on the first run). */
export const KNOWN = {};
// null = the module has no wasi-libc cwd (older libc: relative paths follow the preopens); cwdSlot's search
// finds a false "/" pointer in these (item AS3a: bat, sd, numbat of the a-Shell builds), so it is skipped
KNOWN['5691307:85c895cb'] = null; // bat.wasm (a-Shell build, wasm-tools-45)
KNOWN['1550890:93678730'] = null; // sd.wasm (a-Shell build, wasm-tools-45)
KNOWN['1987642:ef01b8fa'] = null; // numbat.wasm (a-Shell build, wasm-tools-45)
KNOWN['21502835:ea656b2f'] = { ptr: 4080004, lit: 816539 }; // python3.wasm (wasm-tools-72; the search gives up on it: over 64 candidates)
KNOWN['9197504:ceffc3e6'] = { ptr: 4816104, lit: 1093318 }; // coreutils.wasm
KNOWN['4092733:7ff5665e'] = { ptr: 8910576, lit: 8672741 }; // git.wasm (wasm-tools-70)
KNOWN['4206287:7d244fd1'] = { ptr: 9260932, lit: 8649978 }; // openssl.wasm
KNOWN['3693317:d45a0170'] = { ptr: 8823604, lit: 8454802 }; // vim.wasm
KNOWN['2067195:8aebb12f'] = { ptr: 1463652, lit: 1068779 }; // sed.wasm
KNOWN['6400185:61f60f34'] = null; // age.wasm
KNOWN['3311925:90110007'] = null; // age-keygen.wasm
KNOWN['4538207:b50a3687'] = null; // dot.wasm
KNOWN['24470606:a4a50657'] = { ptr: 20570696, lit: 16866701 }; // ruby.wasm
KNOWN['2115894:7d0408b4'] = { ptr: 8487468, lit: 8416887 }; // 7zip.wasm
KNOWN['6583149:19625083'] = { ptr: 8667268, lit: 8443918 }; // qpdf.wasm
KNOWN['5469573:e8cd6eaa'] = { ptr: 9171104, lit: 8562254 }; // imagemagick.wasm
KNOWN['17376451:e7f4e40a'] = { ptr: 12030692, lit: 8676883 }; // ffmpeg.wasm
KNOWN['17281341:329057e6'] = { ptr: 12010836, lit: 8674218 }; // ffprobe.wasm
KNOWN['2073786:fbfb418b'] = { ptr: 8533592, lit: 8436761 }; // sqlite.wasm
KNOWN['1013105:144787f'] = { ptr: 8464392, lit: 8403573 }; // jq.wasm
KNOWN['719943:9afa8bef'] = { ptr: 8420180, lit: 8395242 }; // lua5.4.wasm
KNOWN['574467:8f66d51c'] = { ptr: 8436172, lit: 8412357 }; // zip.wasm
KNOWN['503577:8ecea3b'] = { ptr: 8426140, lit: 8395007 }; // unzip.wasm
KNOWN['3403081:6d06aeea'] = { ptr: 2222148, lit: 1072918 }; // ripgrep.wasm
KNOWN['321558:454cc1c1'] = { ptr: 72444, lit: 65857 }; // hashtools.wasm
KNOWN['74467624:c4f20cc9'] = { ptr: 17848568, lit: 10422194 }; // clang llvm.wasm (YoWASP 22.1.6, item 77: ~0.8 s search otherwise)
/** cwdSlot results by moduleKey: the search (~135 ms for python3) runs once per module in this thread.
 *  On the page each program has a new Worker, so app.js keeps the results and hands them over (slots, onSlot). */
export const slotCache = new Map();
/** Each lookup: { hit, ms } (ms = key + search), for tests and benches. */
export const cwdStats = [];
export function slotOf(bytes, slots, onSlot, k) {
  const t = performance.now();
  let s,
    hit = !!k && slots.has(k); // item 93: a known file version needs no look at the bytes (the page may not send them)
  if (hit) s = slots.get(k);
  else {
    const fk = fastKey(bytes),
      known = KNOWN[fk],
      key = k || (known !== undefined ? fk : moduleKey(bytes));
    hit = slots.has(key);
    s = hit ? slots.get(key) : known !== undefined ? known : cwdSlot(bytes);
    if (!hit) {
      slots.set(key, s);
      if (onSlot) onSlot(key, s);
    }
  }
  cwdStats.push({ hit, ms: performance.now() - t });
  if (cwdStats.length > 64) cwdStats.shift();
  return s && { ptr: s.ptr, lit: s.lit };
}
