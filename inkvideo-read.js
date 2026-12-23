// What: reads video files for `inkvideo`: finds the video and the sound, and gives them piece by piece, still compressed.
// Never: decode, write, show messages, or hold a whole file in memory.
// The files inkvideo reads (inkvideo.js, the only one that calls this): finds the video and the sound in an MP4/MOV, or the
// pictures in a raw H.264/HEVC stream (Annex B), and gives them one by one, still compressed. openSource() is the way in.
//
// It must not decode, write, or show messages, and never hold a whole file: `io` (inkvideo.js) reads it in pieces. An MP4's
// index (moov) is the exception, up to 256 MB. No browser needed: tests/video-files.mjs runs it in Node.
const hex2 = (n) => n.toString(16).padStart(2, '0');
const dec2 = (n) => String(n).padStart(2, '0');

/** The video in the open file `fd`, or null when it is not one we know. next() gives { data, key, ts (µs) }, null at the end. */
export function openSource(io, fd) {
  const size = io.size(fd),
    head = io.pread(fd, 0, 16);
  const t = String.fromCharCode(...head.subarray(4, 8));
  if (['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip'].includes(t)) return mp4(io, fd, size);
  if (head[0] === 0 && head[1] === 0 && (head[2] === 1 || (head[2] === 0 && head[3] === 1)))
    return rawStream(io, fd, size);
  return null;
}

function codecString(kind, c) {
  // from avcC / hvcC bytes
  if (kind === 'avc') return 'avc1.' + hex2(c[1]) + hex2(c[2]) + hex2(c[3]);
  const space = c[1] >> 6,
    tier = (c[1] >> 5) & 1,
    prof = c[1] & 31;
  let flags = 0;
  for (let i = 0; i < 4; i++) flags |= c[2 + i] << (8 * (3 - i));
  let rev = 0;
  for (let i = 0; i < 32; i++) if (flags & (1 << i)) rev |= 1 << (31 - i);
  const cons = Array.from(c.subarray(6, 12));
  while (cons.length && !cons[cons.length - 1]) cons.pop();
  return (
    'hvc1.' +
    ['', 'A', 'B', 'C'][space] +
    prof +
    '.' +
    (rev >>> 0).toString(16) +
    '.' +
    (tier ? 'H' : 'L') +
    c[12] +
    cons.map((b) => '.' + b.toString(16)).join('')
  );
}

const u32 = (b, o) => new DataView(b.buffer, b.byteOffset).getUint32(o);

/** Sample walker of one track (stbl boxes): next() -> { data, key, ts (µs, presentation), dur (track units) } */
function walker(io, fd, st, scale) {
  const one = (ty) => st[ty] && st[ty][0];
  const stsz = one('stsz'),
    uni = u32(stsz, 4),
    count = u32(stsz, 8);
  const sz = (i) => uni || u32(stsz, 12 + 4 * i);
  const stco = one('stco'),
    co64 = one('co64');
  const nch = u32(stco || co64, 4),
    chunk = (i) =>
      stco ? u32(stco, 8 + 4 * i) : Number(new DataView(co64.buffer, co64.byteOffset).getBigUint64(8 + 8 * i));
  const stsc = one('stsc'),
    nsc = u32(stsc, 4);
  const stts = one('stts'),
    nts = u32(stts, 4),
    ctts = one('ctts'),
    stss = one('stss');
  const keys = stss ? new Set(Array.from({ length: u32(stss, 4) }, (_, i) => u32(stss, 8 + 4 * i) - 1)) : null;
  // walk: chunk c, its sample k of `per`, sample index i; time runs (stts) and offsets (ctts)
  let i = 0,
    c = 0,
    sc = 0,
    per = 0,
    k = 0,
    off = 0,
    dts = 0,
    ti = 0,
    tleft = 0,
    tdelta = 0,
    ci = 0,
    cleft = 0,
    coff = 0;
  const first = nts ? u32(stts, 12) : 0;
  const next = () => {
    if (i >= count) return null;
    if (k === 0) {
      if (c >= nch) return null;
      while (sc + 1 < nsc && u32(stsc, 8 + 12 * (sc + 1)) - 1 <= c) sc++;
      per = u32(stsc, 8 + 12 * sc + 4);
      off = chunk(c);
    }
    while (!tleft && ti < nts) {
      tleft = u32(stts, 8 + 8 * ti);
      tdelta = u32(stts, 12 + 8 * ti);
      ti++;
    }
    if (ctts) {
      while (!cleft && ci < u32(ctts, 4)) {
        cleft = u32(ctts, 8 + 8 * ci);
        coff = new DataView(ctts.buffer, ctts.byteOffset).getInt32(12 + 8 * ci);
        ci++;
      }
      cleft--;
    }
    const n = sz(i),
      s = {
        data: io.pread(fd, off, n),
        key: keys ? keys.has(i) : true,
        ts: Math.round(((dts + coff) * 1e6) / scale),
        dur: tdelta,
      };
    off += n;
    dts += tdelta;
    tleft--;
    i++;
    if (++k >= per) {
      k = 0;
      c++;
    }
    return s;
  };
  return { count, first, next };
}

// ---- MP4/MOV ----

/** The head of the box at `off`: its size `n`, type `ty` and head size `hd`. A size of 0 means up to the end of the file. */
function boxHead(io, fd, off, size) {
  const b = io.pread(fd, off, 16);
  if (b.length < 8) return null;
  const d = new DataView(b.buffer);
  let n = d.getUint32(0);
  const ty = String.fromCharCode(...b.subarray(4, 8));
  let hd = 8;
  if (n === 1) {
    n = Number(d.getBigUint64(8));
    hd = 16;
  } else if (n === 0) n = size - off;
  return { n, ty, hd };
}

/** The content of the file's index (moov), wherever it is, or null. */
function readIndex(io, fd, size) {
  for (let off = 0, b; off < size && (b = boxHead(io, fd, off, size)); off += b.n) {
    if (b.n < 8) return null;
    if (b.ty === 'moov') {
      if (b.n > 256 << 20) return null;
      return io.pread(fd, off + b.hd, b.n - b.hd);
    }
  }
  return null;
}

/** The boxes in `u8`, by type: { trak: [content, content], mvhd: [content] }. */
function kids(u8) {
  const out = {},
    d = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  for (let o = 0; o + 8 <= u8.length; ) {
    let n = d.getUint32(o),
      hd = 8;
    const ty = String.fromCharCode(...u8.subarray(o + 4, o + 8));
    if (n === 1) {
      n = Number(d.getBigUint64(o + 8));
      hd = 16;
    } else if (n === 0) n = u8.length - o;
    if (n < hd) break;
    (out[ty] = out[ty] || []).push(u8.subarray(o + hd, o + n));
    o += n;
  }
  return out;
}

const one = (m, ty) => m[ty] && m[ty][0];

const KIND = { avc1: 'avc', avc3: 'avc', hvc1: 'hevc', hev1: 'hevc', vp09: 'vp9', vp08: 'vp8', av01: 'av1' };
const SETUP_BOX = { avc: 'avcC', hevc: 'hvcC', vp9: 'vpcC', vp8: 'vpcC', av1: 'av1C' };

/** The browser's name for a codec, from its setup box `cfg` (undefined: the plainest profile). */
function codecName(kind, cfg) {
  if (kind === 'avc' || kind === 'hevc') return codecString(kind, cfg);
  if (kind === 'vp8') return 'vp8';
  if (kind === 'vp9')
    return cfg ? 'vp09.' + dec2(cfg[4]) + '.' + dec2(cfg[5]) + '.' + dec2(cfg[6] >> 4) : 'vp09.00.10.08';
  if (!cfg) return 'av01.0.04M.08';
  const tier = cfg[2] & 0x80 ? 'H' : 'M';
  const bits = cfg[2] & 0x40 ? (cfg[2] & 0x20 ? '12' : '10') : '08';
  return 'av01.' + (cfg[1] >> 5) + '.' + dec2(cfg[1] & 31) + tier + '.' + bits;
}

/** The video track of the sample table `st`, or null for a codec we do not know. */
function videoTrack(io, fd, st, scale) {
  const entry = one(st, 'stsd').subarray(8);
  const kind = KIND[String.fromCharCode(...entry.subarray(4, 8))];
  if (!kind) return null;
  const cfg = one(kids(entry.subarray(8 + 78, u32(entry, 0))), SETUP_BOX[kind]);
  const needsSetup = kind === 'avc' || kind === 'hevc';
  if (needsSetup && !cfg) return null;
  const wk = walker(io, fd, st, scale),
    ed = new DataView(entry.buffer, entry.byteOffset);
  return {
    codec: codecName(kind, cfg),
    description: needsSetup ? cfg.slice() : null,
    fps: wk.first ? scale / wk.first : 30,
    next: wk.next,
    count: wk.count,
    width: ed.getUint16(32),
    height: ed.getUint16(34),
  };
}

/** The sound track, only to be copied: its sample entry goes to the new file as it is. */
function soundTrack(io, fd, st, scale) {
  const stsd = one(st, 'stsd'),
    wk = walker(io, fd, st, scale);
  const etype = String.fromCharCode(...stsd.subarray(12, 16));
  return { etype, scale, stsd: stsd.slice(), count: wk.count, next: wk.next };
}

/** An MP4/MOV: its first video we know, with its first sound in `audio`. */
function mp4(io, fd, size) {
  const moov = readIndex(io, fd, size);
  if (!moov) return null;
  let video = null,
    audio = null;
  for (const trak of kids(moov).trak || []) {
    const mdia = one(kids(trak), 'mdia');
    if (!mdia) continue;
    const md = kids(mdia),
      hdlr = one(md, 'hdlr'),
      ht = hdlr && String.fromCharCode(...hdlr.subarray(8, 12));
    if (ht !== 'vide' && ht !== 'soun') continue;
    const mdhd = one(md, 'mdhd'),
      mv = new DataView(mdhd.buffer, mdhd.byteOffset);
    const scale = mdhd[0] === 1 ? mv.getUint32(20) : mv.getUint32(12);
    const st = kids(one(kids(one(md, 'minf')), 'stbl'));
    if (ht === 'soun') audio = audio || soundTrack(io, fd, st, scale);
    else video = video || videoTrack(io, fd, st, scale);
  }
  return video ? { ...video, mp4: true, audio } : null;
}

// ---- raw H.264/HEVC (Annex B): NAL units with a start code (00 00 01) before each ----

const PIECE = 1 << 20;

/** Cuts a raw stream into its NAL units, reading a piece of the file when it needs more. */
class NalReader {
  constructor(io, fd, size) {
    Object.assign(this, { io, fd, size });
    this.buf = new Uint8Array(0);
    this.at = 0; // where in the file the next piece starts
    this.pos = 0; // where in `buf` the next NAL starts
    this.eof = false;
  }

  fill() {
    if (this.eof) return false;
    const b = this.io.pread(this.fd, this.at, PIECE);
    this.at += b.length;
    if (b.length < PIECE || this.at >= this.size) this.eof = true;
    const nb = new Uint8Array(this.buf.length + b.length);
    nb.set(this.buf);
    nb.set(b, this.buf.length);
    this.buf = nb;
    return b.length > 0;
  }

  /** Forgets what was already given, once it is more than a piece. */
  dropUsed() {
    if (this.pos <= PIECE) return;
    this.buf = this.buf.slice(this.pos);
    this.pos = 0;
  }

  /** The place of the next start code from `i` on, or -1 when `buf` has none. */
  startCode(i) {
    const { buf } = this;
    for (; i + 3 <= buf.length; i++) if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) return i;
    return -1;
  }

  /** The next NAL without its start code, a view that lasts until the next call; null at the end. */
  next() {
    for (;;) {
      const s = this.startCode(this.pos);
      if (s < 0) {
        if (!this.fill()) return null;
        continue;
      }
      let e = this.startCode(s + 3);
      if (e < 0 && !this.eof) {
        this.dropUsed();
        this.fill();
        continue;
      }
      if (e < 0) e = this.buf.length;
      let end = e;
      while (end > s + 3 && this.buf[end - 1] === 0 && e < this.buf.length) end--;
      this.pos = e;
      return this.buf.subarray(s + 3, end);
    }
  }

  /** What `look` returns, with the reader back where it was afterwards. */
  peek(look) {
    const { buf, at, eof, pos } = this;
    const found = look();
    Object.assign(this, { buf, at, eof, pos });
    return found;
  }
}

/** What a NAL is, in either codec: its picture data (`picture`; `first`: the picture starts here), or something before one. */
function nalFacts(u, hevc) {
  const t = hevc ? (u[0] >> 1) & 63 : u[0] & 31;
  const picture = hevc ? t < 32 : t >= 1 && t <= 5;
  return {
    picture,
    first: picture && (hevc ? u[2] & 0x80 : u[1] & 0x80),
    before: hevc ? (t >= 32 && t <= 35) || t === 39 : t === 9 || t === 7 || t === 8 || t === 6,
    key: hevc ? t >= 16 && t <= 21 : t === 5,
    sps: hevc ? t === 33 : t === 7,
  };
}

/** The browser's name for the codec, from the SPS. */
function spsCodec(sps, hevc) {
  if (!hevc) return 'avc1.' + hex2(sps[1]) + hex2(sps[2]) + hex2(sps[3]);
  // profile_tier_level after the 2-byte header and 1 byte (vps id, sub layers): the hvcC layout from byte 1
  const r = [];
  for (let i = 2, z = 0; i < sps.length && r.length < 13; i++) {
    if (z >= 2 && sps[i] === 3) {
      z = 0;
      continue;
    }
    z = sps[i] === 0 ? z + 1 : 0;
    r.push(sps[i]);
  }
  const c = new Uint8Array(13);
  c.set(r.slice(0, 13));
  return codecString('hevc', new Uint8Array([0, ...c.subarray(1, 13)]));
}

/** All `parts` as one, a start code before each. */
function withStartCodes(parts) {
  const data = new Uint8Array(parts.reduce((n, p) => n + 4 + p.length, 0));
  let o = 0;
  for (const p of parts) {
    data[o + 3] = 1;
    data.set(p, o + 4);
    o += 4 + p.length;
  }
  return data;
}

/** A raw stream. It says nothing about time: 30 pictures a second. */
function rawStream(io, fd, size) {
  const nals = new NalReader(io, fd, size);
  nals.fill();
  // which codec: the first NAL header
  const p = nals.buf[2] === 1 ? 3 : 4;
  const hevc = [0x40, 0x42, 0x44, 0x46, 0x4e, 0x26, 0x28, 0x2a].includes(nals.buf[p]) && nals.buf[p + 1] === 1;
  // the codec string comes from the SPS: look ahead to it
  const sps = nals.peek(() => {
    for (let u, k = 0; k < 64 && (u = nals.next()); k++) if (nalFacts(u, hevc).sps) return u.slice();
    return null;
  });
  if (!sps) return null;

  let n = 0,
    pend = null; // the NAL that starts the next picture
  const next = () => {
    const parts = [];
    let started = false,
      key = false;
    for (;;) {
      const u = pend || nals.next();
      pend = null;
      if (!u) break;
      const is = nalFacts(u, hevc);
      if (started && (is.first || is.before)) {
        pend = u.slice();
        break;
      }
      if (is.picture) {
        started = true;
        if (is.key) key = true;
      }
      parts.push(u.slice());
    }
    if (!parts.length) return null;
    nals.dropUsed();
    return { data: withStartCodes(parts), key, ts: Math.round((n++ * 1e6) / 30) };
  };
  return { codec: spsCodec(sps, hevc), description: null, fps: 0, next };
}
