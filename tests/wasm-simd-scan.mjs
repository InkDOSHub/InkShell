// MEDIA-SIMD: decode the code section of a .wasm and count SIMD (0xFD prefix) instructions per function.
// Used by tests/media-simd.mjs. Returns { funcs, simdFuncs, simdOps, ops, err }.
export function scan(buf) {
  let p = 8;
  const u = () => { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 127) * 2 ** s; s += 7; } while (b & 128); return r; };
  const sleb = () => { let b; do { b = buf[p++]; } while (b & 128); };
  const skipBlockType = () => { const b = buf[p]; if (b === 0x40 || (b >= 0x6f && b <= 0x7f)) p++; else sleb(); };
  const res = { funcs: 0, simdFuncs: 0, simdOps: 0, ops: 0, err: '' };
  while (p < buf.length) {
    const id = buf[p++], size = u(), end = p + size;
    if (id !== 10) { p = end; continue; }
    const n = u(); res.funcs = n;
    for (let f = 0; f < n; f++) {
      const sz = u(), fend = p + sz; let simd = 0;
      const ng = u(); for (let i = 0; i < ng; i++) { u(); p++; if (buf[p - 1] >= 0x70 && buf[p - 1] <= 0x7f) { /* valtype */ } }
      while (p < fend) {
        const op = buf[p++]; res.ops++;
        if (op === 0x02 || op === 0x03 || op === 0x04) skipBlockType();
        else if (op === 0x1f) { skipBlockType(); const c = u(); for (let i = 0; i < c; i++) { const k = buf[p++]; if (k < 2) u(); u(); } } // try_table
        else if (op === 0x06) skipBlockType(); // legacy try
        else if (op === 0x0c || op === 0x0d || op === 0x07 || op === 0x08 || op === 0x18 || op === 0x10 || op === 0x12 || op === 0xd2 || op === 0xd5 || op === 0xd6 || op === 0x20 || op === 0x21 || op === 0x22 || op === 0x23 || op === 0x24 || op === 0x25 || op === 0x26 || op === 0x1c && false) u();
        else if (op === 0x0e) { const c = u(); for (let i = 0; i <= c; i++) u(); }
        else if (op === 0x11 || op === 0x13) { u(); u(); }
        else if (op === 0x1c) { const c = u(); p += c; }
        else if (op === 0x41 || op === 0x42) sleb();
        else if (op === 0x43) p += 4;
        else if (op === 0x44) p += 8;
        else if (op === 0xd0) p++;
        else if (op >= 0x28 && op <= 0x3e) { u(); u(); }
        else if (op === 0x3f || op === 0x40) p++;
        else if (op === 0xfc) { const s = u(); if (s === 8) { u(); p++; } else if (s === 9 || s === 13 || s === 15 || s === 16 || s === 17) u(); else if (s === 10) p += 2; else if (s === 11) p++; else if (s === 12 || s === 14) { u(); u(); } }
        else if (op === 0xfd) {
          simd++; const s = u();
          if (s <= 11 || s === 92 || s === 93) { u(); u(); }
          else if (s === 12) p += 16;
          else if (s === 13) p += 16;
          else if (s >= 21 && s <= 34) p++;
          else if (s >= 84 && s <= 91) { u(); u(); if (s >= 84 && s <= 91 && s >= 88) p++; }
        } else if (op === 0xfe) { const s = u(); if (s !== 3) { u(); u(); } else p++; }
        else if (op > 0xc4 && op < 0xd0 || op > 0xd6 && op < 0xfc) { res.err = 'bad op ' + op.toString(16) + ' in func ' + f; return res; }
      }
      if (p !== fend) { res.err = 'misaligned func ' + f; return res; }
      if (simd) { res.simdFuncs++; res.simdOps += simd; }
    }
    return res;
  }
  return res;
}
