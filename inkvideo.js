// What: the command `inkvideo`: decodes and encodes video with the browser's WebCodecs.
// Never: hold a whole media file in memory, or touch the page: it runs in the program's Worker.
// inkvideo: video decode/transcode with the page's WebCodecs (VideoDecoder/VideoEncoder: H.264/HEVC by
// the device's hardware when it has it). It is a "JS program" of the terminal: /usr/local/libexec/
// inkvideo-webcodecs is a tiny WebAssembly module with only a custom section "inkshell.js" = "inkvideo",
// so the kernel starts it like any WASI program (stub process, wasi.js) and wasi.js runs main() below
// instead of instantiating it. Files go through the same Linux calls (open, pread, write) in pieces:
// never a whole file in memory. Without WebCodecs (node, CI, an old browser, or the engine's own thread)
// it exits 69 and /usr/local/bin/inkvideo falls back to ffmpeg (software) where it can.
// Input: MP4/MOV (H.264 avc1/avc3, HEVC hvc1/hev1, VP9 vp09, VP8 vp08, AV1 av01) or a raw Annex B stream.
// Output: decode -> YUV4MPEG2 (.y4m, I420) or only a count + fps; transcode -> MP4 (.mp4/.mov/.m4v: the
// small ISO BMFF muxer of inkvideo-write.js, own code: mdat written sample by sample, its size patched
// with pwrite, moov at the end; the audio track of an MP4 input is copied as is, no re-encode) or a raw
// Annex B H.264/HEVC stream (.h264/.265). --scale WxH resizes each frame (OffscreenCanvas drawImage of the
// VideoFrame, then a VideoFrame of the canvas: works in Safari 16.4+ Workers and Chrome).
//
// This file has the command: options, messages, WebCodecs. inkvideo-read.js reads the files, inkvideo-write.js makes
// what is written.
import { openSource } from './inkvideo-read.js?v=2';
import { i420, mp4Mux, sampleEntry } from './inkvideo-write.js?v=2';

export const NO_WEBCODECS = 69;
const USAGE = `usage: inkvideo info [FILE]                WebCodecs and codecs here (hw = hardware); FILE: its tracks
       inkvideo decode IN [OUT.y4m] [-s WxH]  decode (no OUT: count frames, show fps)
       inkvideo transcode IN OUT [--codec h264|hevc|vp9|av1] [-s WxH | --fit WxH] [--bitrate BPS] [--sw] [--no-audio]
       inkvideo selftest [OUT]             encode + decode 30 frames here (OUT: .mp4 or the raw stream)
IN: .mp4/.mov (H.264/HEVC/VP9/AV1) or raw .h264/.265
OUT of transcode: .mp4/.mov (audio of an MP4 IN copied) or raw .h264/.265
-s, --scale WxH: resize (1280x720; 1280x-1 keeps the aspect)
--fit WxH: only smaller, inside WxH, same aspect (ffmpeg's force_original_aspect_ratio=decrease)\n`;
const enc = new TextEncoder();
const hex2 = (n) => n.toString(16).padStart(2, '0');
const isMp4 = (p) => /\.(mp4|mov|m4v)$/i.test(p);

/** The files, through the Linux calls of the process, in pieces of `SIZE` bytes. */
function linuxFiles({ sys, base: BASE, size: SIZE }) {
  const cstr = (s) => {
    const b = enc.encode(s),
      o = new Uint8Array(b.length + 1);
    o.set(b);
    return o;
  };
  const write = (fd, data) => {
    for (let o = 0; o < data.length; ) {
      const c = data.subarray(o, o + Math.min(SIZE, data.length - o));
      const { r } = sys(1, [fd, BASE, c.length], c);
      if (r <= 0) return false;
      o += r;
    }
    return true;
  };
  return {
    open: (p, fl, mode = 0o644) => sys(257, [-100, BASE, fl | 0x80000, mode], cstr(p)).r,
    size: (fd) => {
      const { r, out } = sys(5, [fd, BASE], null, 144);
      return r < 0 ? -1 : Number(new DataView(out.buffer, out.byteOffset).getBigUint64(48, true));
    },
    pread: (fd, off, n) => {
      const b = new Uint8Array(n);
      let got = 0;
      while (got < n) {
        const want = Math.min(SIZE, n - got);
        const { r, out } = sys(17, [fd, BASE, want, off + got], null, want);
        if (r <= 0) break;
        b.set(out.subarray(0, r), got);
        got += r;
      }
      return got === n ? b : b.subarray(0, got);
    },
    pwrite: (fd, data, off) => {
      // by lseek + write (the kernel here has no pwrite64), then back where it was
      const cur = sys(8, [fd, 0, 1]).r;
      if (cur < 0 || sys(8, [fd, off, 0]).r !== off) return false;
      const ok = write(fd, data);
      return sys(8, [fd, cur, 0]).r === cur && ok;
    },
    write,
    close: (fd) => sys(3, [fd]),
  };
}

/** Runs inkvideo; returns its exit code, or a Promise of it when WebCodecs works here. */
export function main({ args, sys, base, size, inline }) {
  const io = linuxFiles({ sys, base, size });
  const say = (s) => io.write(1, enc.encode(s)),
    err = (s) => io.write(2, enc.encode('inkvideo: ' + s + '\n'));
  const term = { args, io, say, err };
  const cmd = args[1] || '';
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    say(USAGE);
    return cmd ? 0 : 2;
  }
  if (!['info', 'decode', 'transcode', 'selftest'].includes(cmd)) {
    err('unknown command: ' + cmd);
    io.write(2, enc.encode(USAGE));
    return 2;
  }
  if (!has()) {
    err('no WebCodecs here (VideoDecoder/VideoEncoder: Safari 16.4+, Chrome 94+)');
    return NO_WEBCODECS;
  }
  if (inline) {
    err('WebCodecs needs the service worker (reload the page)');
    return NO_WEBCODECS;
  }
  const run = {
    info: () => (args[2] ? probe(term, args[2]) : info(term)),
    decode: () => decode(term, false),
    transcode: () => decode(term, true),
    selftest: () => selftest(term),
  }[cmd];
  return run().catch((e) => {
    err((e && e.message) || String(e));
    return 1;
  });
}

export const has = () =>
  typeof VideoDecoder === 'function' && typeof VideoEncoder === 'function' && typeof EncodedVideoChunk === 'function';

async function support(C, cfg) {
  for (const hw of ['prefer-hardware', 'no-preference']) {
    try {
      if ((await C.isConfigSupported({ ...cfg, hardwareAcceleration: hw })).supported)
        return hw === 'prefer-hardware' ? 'hw' : 'sw';
    } catch {}
  }
  return 'no';
}

async function info({ say }) {
  say('WebCodecs: yes\n');
  for (const [name, codec] of [
    ['H.264', 'avc1.640028'],
    ['HEVC', 'hvc1.1.6.L120.90'],
    ['VP9', 'vp09.00.40.08'],
    ['AV1', 'av01.0.08M.08'],
  ]) {
    const d = await support(VideoDecoder, { codec, codedWidth: 1920, codedHeight: 1080 });
    const e = await support(VideoEncoder, { codec, width: 1920, height: 1080, bitrate: 8e6, framerate: 30 });
    say(`${name} 1080p: decode ${d}, encode ${e}\n`);
  }
  return 0;
}

async function probe({ io, say, err }, path) {
  // the tracks of a file, from its boxes (no decoding)
  const fd = io.open(path, 0);
  if (fd < 0) {
    err(`${path}: cannot open (${fd})`);
    return 1;
  }
  const src = openSource(io, fd);
  io.close(fd);
  if (!src) {
    err(`${path}: not MP4/MOV with H.264/HEVC/VP9/AV1 nor a raw H.264/HEVC stream`);
    return 1;
  }
  let s = `${path}: ${src.mp4 ? 'MP4' : 'raw stream'}, video ${src.codec}`;
  if (src.width) s += ` ${src.width}x${src.height}`;
  if (src.count != null) s += `, ${src.count} frames, ${src.fps.toFixed(2)} fps`;
  if (src.audio) s += `, audio ${src.audio.etype} ${src.audio.scale} Hz ${src.audio.count} samples`;
  say(s + '\n');
  return 0;
}

// ---- selftest ----
const SELF = { width: 320, height: 240, bitrate: 5e5, framerate: 30 };
const SELF_FRAMES = 30;

/** How the encoder writes: `annexb` (a raw stream) or as MP4 wants it. Only H.264 and HEVC have two ways. */
function streamFormat(codec, inMp4) {
  if (codec === 'h264') return { avc: { format: inMp4 ? 'avc' : 'annexb' } };
  if (codec === 'hevc') return { hevc: { format: inMp4 ? 'hevc' : 'annexb' } };
  return {};
}

/** Encodes a moving gradient. Gives the pieces, and the setup for a decoder when the encoder told one. */
async function selfEncode(codec, inMp4) {
  const { width: W, height: H } = SELF;
  const chunks = [];
  let config = null,
    fail = null;
  const e = new VideoEncoder({
    output: (c, m) => {
      chunks.push(c);
      if (m && m.decoderConfig) config = config || m.decoderConfig;
    },
    error: (x) => {
      fail = x;
    },
  });
  const kind = codec.startsWith('avc1') ? 'h264' : codec.startsWith('hvc1') ? 'hevc' : '';
  e.configure({ codec, ...SELF, ...streamFormat(kind, inMp4) });
  const y = new Uint8Array((W * H * 3) / 2);
  for (let i = 0; i < SELF_FRAMES; i++) {
    for (let p = 0; p < W * H; p++) y[p] = ((p % W) + i * 4) & 255;
    y.fill(128, W * H);
    const f = new VideoFrame(y, { format: 'I420', codedWidth: W, codedHeight: H, timestamp: i * 33333 });
    e.encode(f, { keyFrame: i === 0 });
    f.close();
  }
  await e.flush();
  e.close();
  if (fail) throw fail;
  return { chunks, config };
}

/** Decodes the pieces; returns how many pictures came out. */
async function selfDecode(config, chunks) {
  let n = 0,
    fail = null;
  const d = new VideoDecoder({
    output: (f) => {
      n++;
      f.close();
    },
    error: (x) => {
      fail = x;
    },
  });
  d.configure(config);
  for (const c of chunks) d.decode(c);
  await d.flush();
  d.close();
  if (fail) throw fail;
  return n;
}

/** Writes the pieces to the open file `o`, as MP4 or as they are. */
function selfWrite(io, o, inMp4, chunks, config) {
  const { width: W, height: H } = SELF;
  const mux = inMp4 ? mp4Mux(io, o) : null,
    t = mux && mux.track('vide', 90000, W, H);
  if (t) t.entry = sampleEntry(config, W, H);
  for (const c of chunks) {
    const b = new Uint8Array(c.byteLength);
    c.copyTo(b);
    if (mux) mux.sample(t, b, Math.round(c.timestamp * 0.09), c.type === 'key');
    else io.write(o, b);
  }
  if (mux) mux.finish();
  io.close(o);
}

async function selftest({ args, io, say, err }) {
  const out = args[2],
    inMp4 = out && isMp4(out);
  let codec = null;
  for (const c of ['avc1.42001f', 'avc1.42e01f', 'hvc1.1.6.L93.90', 'vp09.00.10.08', 'vp8'])
    if ((await support(VideoEncoder, { codec: c, ...SELF })) !== 'no') {
      codec = c;
      break;
    }
  if (!codec) {
    err('selftest: no encoder here');
    return 1;
  }
  const { chunks, config } = await selfEncode(codec, inMp4);
  const n = await selfDecode(config || { codec }, chunks);
  if (out && (inMp4 || !codec.startsWith('vp'))) {
    const o = io.open(out, 0x41 | 0x200);
    if (o < 0) {
      err(`${out}: cannot create (${o})`);
      return 1;
    }
    selfWrite(io, o, inMp4, chunks, { codec, ...(config || {}) });
  }
  say(`selftest ${codec}: encoded ${chunks.length}, decoded ${n}/${SELF_FRAMES}\n`);
  return n === SELF_FRAMES ? 0 : 1;
}

// ---- decode and transcode ----

/** The options of decode and transcode, or the exit code after a complaint. `sc` is the size asked with -s: [w, h]. */
function readOptions({ args, io, err }, trans) {
  const opt = {
      codec: 'h264',
      bitrate: 0,
      hw: 'prefer-hardware',
      scale: null,
      fit: null,
      audio: true,
      sc: null,
      fc: null,
    },
    pos = [];
  for (let i = 2; i < args.length; i++) {
    const a = args[i];
    if (a === '--codec') opt.codec = args[++i];
    else if (a === '--bitrate') opt.bitrate = +args[++i];
    else if (a === '--sw') opt.hw = 'prefer-software';
    else if (a === '--scale' || a === '-s') opt.scale = args[++i] || '';
    else if (a === '--fit') opt.fit = args[++i] || '';
    else if (a === '--no-audio' || a === '-an') opt.audio = false;
    else pos.push(a);
  }
  if (!pos[0] || (trans && !pos[1])) {
    io.write(2, enc.encode(USAGE));
    return 2;
  }
  if (opt.scale != null) {
    const m = /^(-?\d+)[x:](-?\d+)$/.exec(opt.scale);
    if (!m || (+m[1] <= 0 && +m[2] <= 0)) {
      err('--scale WxH (e.g. 1280x720 or 1280x-1)');
      return 2;
    }
    opt.sc = [+m[1], +m[2]];
  }
  if (opt.fit != null) {
    const m = /^(\d+)[x:](\d+)$/.exec(opt.fit);
    if (!m || +m[1] < 2 || +m[2] < 2) {
      err('--fit WxH (e.g. 1280x1280)');
      return 2;
    }
    opt.fc = [+m[1], +m[2]];
  }
  if (trans && !['h264', 'hevc', 'vp9', 'av1'].includes(opt.codec)) {
    err('--codec h264, hevc, vp9 or av1');
    return 2;
  }
  const mp4out = trans && isMp4(pos[1]);
  if (trans && !mp4out && (opt.codec === 'vp9' || opt.codec === 'av1')) {
    err(`--codec ${opt.codec} goes only in MP4 (OUT.mp4)`);
    return 2;
  }
  return { ...opt, trans, mp4out, input: pos[0], output: pos[1] };
}

/** Opens the input and creates the output (`ofd` is -1 without one), or gives the exit code after a complaint. */
function openFiles({ io, err }, { input, output }) {
  const fd = io.open(input, 0);
  if (fd < 0) {
    err(`${input}: cannot open (${fd})`);
    return 1;
  }
  const src = openSource(io, fd);
  if (!src) {
    err(`${input}: not MP4/MOV with H.264/HEVC/VP9/AV1 nor a raw H.264/HEVC stream`);
    return 1;
  }
  let ofd = -1;
  if (output) {
    ofd = io.open(output, 0x41 | 0x200);
    if (ofd < 0) {
      err(`${output}: cannot create (${ofd})`);
      return 1;
    }
  }
  return { fd, src, ofd };
}

const supported = async (C, cfg) => (await C.isConfigSupported(cfg).catch(() => ({}))).supported;

/** The decoder's settings for `src`, in hardware when it can; null when this browser cannot decode it. */
async function decoderSettings(src, hw) {
  const cfg = {
    codec: src.codec,
    hardwareAcceleration: hw,
    optimizeForLatency: false,
    ...(src.description ? { description: src.description } : {}),
  };
  if (!(await supported(VideoDecoder, cfg))) cfg.hardwareAcceleration = 'no-preference';
  return (await supported(VideoDecoder, cfg)) ? cfg : null;
}

/** The names to ask an encoder for, best first: the level follows the picture size `px`. */
function encoderCodecs(codec, px) {
  const lv = hex2(px > 2228224 ? 0x33 : px > 983040 ? 0x28 : 0x1f);
  return {
    hevc: ['hvc1.1.6.L' + (px > 2073600 ? 153 : px > 983040 ? 123 : 93) + '.90'],
    h264: ['avc1.6400' + lv, 'avc1.4d00' + lv, 'avc1.42e0' + lv],
    vp9: [
      'vp09.00.' + (px > 2228224 ? '50' : px > 983040 ? '40' : px > 552960 ? '31' : px > 245760 ? '30' : '21') + '.08',
      'vp09.00.10.08',
    ],
    av1: ['av01.0.' + (px > 2228224 ? '12' : px > 983040 ? '08' : '04') + 'M.08', 'av01.0.08M.08'],
  }[codec];
}

/** The first encoder settings this browser takes for pictures of w x h, or null. */
async function encoderSettings(opt, w, h, fps) {
  const ways = [opt.hw === 'prefer-software' ? opt.hw : 'prefer-hardware', 'no-preference'];
  for (const hw of ways)
    for (const codec of encoderCodecs(opt.codec, w * h)) {
      const cfg = {
        codec,
        width: w,
        height: h,
        bitrate: opt.bitrate || Math.round(w * h * fps * 0.12),
        framerate: fps,
        hardwareAcceleration: hw,
        ...streamFormat(opt.codec, opt.mp4out),
      };
      // 3e: WebKit's default (variable) mode gave half the asked bitrate (CI 27/12: 1004 of 2000 kbit/s for the Hub line);
      // ffmpeg's -b:v means "about this many bits": ask for a constant rate where the browser takes it
      if (await supported(VideoEncoder, { ...cfg, bitrateMode: 'constant' }))
        return { ...cfg, bitrateMode: 'constant' };
      if (await supported(VideoEncoder, cfg)) return cfg;
    }
  return null;
}

/** The output size for pictures of sw x sh. Even sizes (4:2:0); <= 0 keeps the aspect. */
function outputSize(sc, sw, sh, fc) {
  if (fc) {
    // WEBCODECS-VIDEO: ffmpeg's scale=w=W:h=H:force_original_aspect_ratio=decrease:force_divisible_by=2 (the Hub's Make smaller)
    const k = Math.min(1, fc[0] / sw, fc[1] / sh),
      w = Math.floor(sw * k),
      h = Math.floor(sh * k);
    return [Math.max(2, w - (w & 1)), Math.max(2, h - (h & 1))];
  }
  if (!sc) return [sw, sh];
  const w = sc[0] > 0 ? sc[0] : Math.round((sw * sc[1]) / sh);
  const h = sc[1] > 0 ? sc[1] : Math.round((sh * sc[0]) / sw);
  return [Math.max(2, w + (w & 1)), Math.max(2, h + (h & 1))];
}

/**
 * One decode or transcode under way. The browser puts pictures in `ready` and new pieces in `encoded` when it likes; drain()
 * takes them from there, so only a few pictures are open at a time.
 */
class Conversion {
  constructor(io, opt, { src, ofd }) {
    Object.assign(this, { io, opt, src, ofd });
    this.mux = opt.mp4out ? mp4Mux(io, ofd) : null;
    this.fps = src.fps || 30;
    this.fail = null;
    this.ready = [];
    this.encoded = [];
    this.wake = null;
    this.kick = this.kick.bind(this);
    this.sw = this.sh = this.w = this.h = 0; // picture size: of the input, of the output
    this.frames = this.wrote = this.outBytes = this.acount = 0;
    this.encoder = this.ecfg = this.vt = this.cv = this.cx = this.yuv = this.direct = undefined;
    this.probing = false;
    this.ecodec = '';
    this.asked = 0; // the bitrate the encoder was configured with
    // the bitrate check: the first 4 s are held in memory until the browser's rate is known (null = no check).
    // at = where the interval being measured starts, bytes = its bytes so far, first = the rate of the first interval
    this.check = opt.trans && opt.check ? { at: null, bytes: 0, first: 0, held: [] } : null;
    this.raised = ''; // the report's note on a raised bitrate
    this.redo = 0; // > 0: start again with the bitrate raised by this factor
    this.made = 0; // bit/s made in the measured 2 s, when checked
    this.checkSeconds = 0; // how long the check took
    this.t0 = performance.now();
    this.firstTs = this.lastTs = null;
  }

  kick() {
    if (this.wake) {
      const r = this.wake;
      this.wake = null;
      r();
    }
  }

  idle() {
    return new Promise((r) => {
      this.wake = r;
      setTimeout(this.kick, 4);
    });
  }

  stop(error) {
    this.fail = this.fail || error;
    this.kick();
  }

  startDecoder(cfg) {
    this.dec = new VideoDecoder({
      output: (f) => {
        this.ready.push(f);
        this.kick();
      },
      error: (x) => this.stop(x),
    });
    this.dec.configure(cfg);
    if (this.dec.ondequeue !== undefined) this.dec.ondequeue = this.kick;
  }

  async startEncoder() {
    const { opt, w, h } = this;
    // a raised bitrate this browser refuses: the asked one, as before
    const cfg =
      (await encoderSettings(opt, w, h, this.fps)) ||
      (opt.raisedFrom ? await encoderSettings({ ...opt, bitrate: opt.raisedFrom }, w, h, this.fps) : null);
    if (!cfg) throw new Error(`${opt.codec} ${w}x${h}: this browser cannot encode it`);
    this.ecodec = cfg.codec;
    this.asked = cfg.bitrate;
    this.encoder = new VideoEncoder({
      output: (ch, m) => {
        this.encoded.push(ch);
        if (m && m.decoderConfig && !this.ecfg) this.ecfg = m.decoderConfig;
      },
      error: (x) => (this.probing ? (this.probeFail = x) : this.stop(x)),
    });
    this.encoder.configure(cfg);
    if (this.encoder.ondequeue !== undefined) this.encoder.ondequeue = this.kick;
    if (this.mux && !this.vt) this.vt = this.mux.track('vide', 90000, w, h);
  }

  /** The first picture tells the size: what waited for it starts here. */
  async begin(f) {
    this.sw = f.visibleRect ? f.visibleRect.width : f.displayWidth;
    this.sh = f.visibleRect ? f.visibleRect.height : f.displayHeight;
    [this.w, this.h] = outputSize(this.opt.sc, this.sw, this.sh, this.opt.fc);
    if (this.opt.trans) await this.startEncoder();
    else if (this.ofd >= 0) {
      const rate = Math.round(this.fps * 1000);
      this.io.write(this.ofd, enc.encode(`YUV4MPEG2 W${this.w} H${this.h} F${rate}:1000 Ip A1:1 C420jpeg\n`));
    }
  }

  /** The frame at w x h: drawn on an OffscreenCanvas (GPU scaling), a VideoFrame of it. */
  scaled(f) {
    if (!this.cv) {
      this.cv = new OffscreenCanvas(this.w, this.h);
      this.cx = this.cv.getContext('2d', { alpha: false });
    }
    this.cx.drawImage(f, 0, 0, this.w, this.h);
    const init = { timestamp: f.timestamp };
    if (f.duration != null) init.duration = f.duration;
    return new VideoFrame(this.cv, init);
  }

  /**
   * WEBCODECS-ROUTE 3e: a resize for the encoder is done by the encoder itself (WebCodecs: it scales a frame whose size
   * differs from its configured one), in YUV, keeping the source's colour. The canvas path (YUV -> RGB -> YUV) changed the
   * colour (CI 27/12: WebKit darker Y -2.7 / redder V +1.5; Chromium tagged the file full range). Tried on the first
   * picture; a browser that refuses it gets a new encoder and the canvas, as before.
   */
  async encoderScales(f, key) {
    this.probing = true;
    this.probeFail = null;
    try {
      this.encoder.encode(f, key);
      await this.encoder.flush();
    } catch (x) {
      this.probeFail = this.probeFail || x;
    }
    this.probing = false;
    if (!this.probeFail && this.encoded.length) return true;
    this.encoded.length = 0;
    this.ecfg = null;
    if (this.encoder.state !== 'closed') this.encoder.close();
    await this.startEncoder();
    return false;
  }

  async takePicture(f) {
    if (!this.w) await this.begin(f);
    this.frames++;
    const key = { keyFrame: this.frames % Math.max(1, Math.round(this.fps * 2)) === 1 };
    const resize = this.w !== this.sw || this.h !== this.sh;
    if (this.opt.trans && resize && this.direct === undefined) this.direct = await this.encoderScales(f, key);
    else if (this.opt.trans && resize && this.direct) this.encoder.encode(f, key);
    if (this.opt.trans && resize && this.direct) return f.close();
    const g = resize ? this.scaled(f) : f;
    if (this.opt.trans) this.encoder.encode(g, key);
    else if (this.ofd >= 0) {
      this.yuv = await i420(g, this.w, this.h, this.yuv);
      this.io.write(this.ofd, enc.encode('FRAME\n'));
      this.io.write(this.ofd, this.yuv);
      this.wrote += this.yuv.length;
    }
    if (g !== f) g.close();
    f.close();
  }

  takeEncoded(ch) {
    const b = new Uint8Array(ch.byteLength),
      key = ch.type === 'key',
      c = this.check;
    ch.copyTo(b);
    if (this.firstTs === null) this.firstTs = ch.timestamp;
    this.lastTs = Math.max(this.lastTs ?? ch.timestamp, ch.timestamp);
    // an interval ends at the asked key frame (2 s); an early one the encoder chose itself does not end it, and an encoder
    // that makes no key frame does not keep the pieces in memory for more than 3 s an interval
    const after = c && c.at !== null ? ch.timestamp - c.at : 0;
    if ((key && after >= 1.5e6) || after >= 3e6) {
      const rate = (c.bytes * 8) / (after / 1e6);
      if (c.first) this.decideRate(rate);
      else Object.assign(c, { first: rate, at: ch.timestamp, bytes: 0 });
    }
    if (this.redo) return;
    if (this.check) {
      if (c.at === null) c.at = ch.timestamp;
      c.bytes += b.length;
      c.held.push([b, ch.timestamp, key]);
    } else this.write(b, ch.timestamp, key);
  }

  write(b, ts, key) {
    const { mux, vt } = this;
    if (mux) {
      if (!vt.entry) vt.entry = sampleEntry({ codec: this.ecodec, ...(this.ecfg || {}) }, this.w, this.h);
      mux.sample(vt, b, Math.round(ts * 0.09), key);
    } else if (!this.io.write(this.ofd, b)) throw new Error(`${this.opt.output}: write failed (disk full?)`);
    this.outBytes += b.length;
  }

  /**
   * WEBCODECS-ROUTE bitrate (owner 27/12): WebKit's encoder makes about half the asked bitrate, even in constant mode
   * ([CI-WebKit] 1004 of 2000 kbit/s; iPhone 1.13 of 2 Mbit/s). The first two key-frame intervals (4 s) are held, not
   * written; the bytes of the second one say what this browser makes. The first one is not used when there is a second:
   * the encoder is still settling there ([CI-WebKit] 27/12: 57% of the asked rate in 0-2 s, 50% over the whole file, so a
   * raise from the first interval gave 1752 of 2000). Under 85% of the asked rate: this run stops and the conversion
   * starts again from the start with the rate raised by asked / made (at most 2x), so the file has one encoder setup (one
   * avcC/hvcC) from the first sample. On target: the held pieces are written and the run goes on (no extra time).
   */
  decideRate(made) {
    const c = this.check;
    this.check = null;
    this.made = made;
    this.checkSeconds = (performance.now() - this.t0) / 1000;
    if (made > 0 && made < 0.85 * this.asked) this.redo = Math.min(2, this.asked / made);
    else for (const [b, ts, key] of c.held) this.write(b, ts, key);
  }

  async drain() {
    while (this.ready.length && !this.redo) await this.takePicture(this.ready.shift());
    while (this.encoded.length && !this.redo) this.takeEncoded(this.encoded.shift());
  }

  /** Stops a run that starts again: what the browser still has open is closed, nothing more is written. */
  abort() {
    for (const f of this.ready) f.close();
    this.ready.length = this.encoded.length = 0;
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close();
    if (this.dec.state !== 'closed') this.dec.close();
  }

  /** Whether the browser has enough waiting: more would only fill the memory. */
  isFull() {
    return this.dec.decodeQueueSize > 6 || (this.encoder && this.encoder.encodeQueueSize > 6);
  }

  async convertVideo() {
    for (let s; (s = this.src.next()); ) {
      if (this.fail) throw this.fail;
      this.dec.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.ts, data: s.data }));
      await this.drain();
      while (!this.fail && !this.redo && this.isFull()) {
        await this.idle();
        await this.drain();
      }
      if (this.redo) return this.abort();
    }
    await this.dec.flush();
    await this.drain();
    if (this.encoder && !this.redo) {
      await this.encoder.flush();
      await this.drain();
    }
    // a clip of 2 to 4 s: judged by its first interval; shorter: too little to judge (the key frame is most of it), kept
    if (this.check) this.decideRate(this.check.first);
    if (this.redo) return this.abort();
    if (this.encoder) this.encoder.close();
    this.dec.close();
    if (this.fail) throw this.fail;
  }

  /** The end of a new MP4: the audio track as it is (AAC, Opus...: sample entry, sizes, durations), then the index. */
  finishMp4() {
    const { mux, vt, src } = this;
    if (!mux || !vt || !vt.n) return;
    if (src.audio && this.opt.audio) {
      const at = mux.track('soun', src.audio.scale, 0, 0, src.audio.stsd);
      for (let s; (s = src.audio.next()); ) {
        mux.sample(at, s.data, s.dur, true);
        this.acount++;
      }
    }
    mux.finish();
  }

  report(hwUsed, seconds) {
    const { frames, sw, sh, w, h, src, acount } = this;
    const resized = w !== sw || h !== sh ? ` -> ${w}x${h}` : '';
    const speed = (frames / Math.max(seconds, 1e-3)).toFixed(1);
    let result = '';
    if (this.opt.trans) {
      result = `, ${this.ecodec} ${this.outBytes} bytes${this.mux ? ' in MP4' : ''}`;
      if (this.raised) result += this.raised;
      if (acount) result += `, audio ${src.audio.etype} copied (${acount} samples)`;
    } else if (this.ofd >= 0) result = `, ${this.wrote} bytes of I420`;
    const done = `${this.opt.trans ? 'transcoded' : 'decoded'} ${frames} frames ${sw}x${sh}${resized}`;
    return `${done} ${src.codec} (${hwUsed}) in ${seconds.toFixed(2)} s: ${speed} fps${result}\n`;
  }
}

async function decode(term, trans) {
  const { io, say, err } = term;
  const opt = readOptions(term, trans);
  if (typeof opt === 'number') return opt;
  const files = openFiles(term, opt);
  if (typeof files === 'number') return files;
  let job = new Conversion(io, { ...opt, check: true }, files);
  const t0 = performance.now();
  const cfg = await decoderSettings(files.src, opt.hw);
  if (!cfg) {
    err(`${files.src.codec}: this browser cannot decode it`);
    return 1;
  }
  job.startDecoder(cfg);
  await job.convertVideo();
  if (job.redo) {
    // the bitrate check asked for a new start: the output again from nothing, the input again from its start
    const first = job,
      kb = (x) => Math.round(x / 1000);
    io.close(files.ofd);
    files.ofd = io.open(opt.output, 0x41 | 0x200);
    if (files.ofd < 0) {
      err(`${opt.output}: cannot create (${files.ofd})`);
      return 1;
    }
    files.src = openSource(io, files.fd);
    const bitrate = Math.round(first.asked * first.redo);
    job = new Conversion(io, { ...opt, bitrate, raisedFrom: first.asked }, files);
    job.startDecoder(cfg);
    await job.convertVideo();
    const span = (job.lastTs - job.firstTs) / 1e6 + 1 / job.fps;
    job.raised =
      `, bitrate: this browser made ${kb(first.made)} of ${kb(first.asked)} kbit/s in 2 s of video` +
      ` (check ${first.checkSeconds.toFixed(2)} s), asked ${kb(job.asked)}: made ${kb((job.outBytes * 8) / span)}`;
  }
  job.finishMp4();
  io.close(files.fd);
  if (files.ofd >= 0) io.close(files.ofd);
  say(job.report(cfg.hardwareAcceleration === 'prefer-hardware' ? 'hw' : 'any', (performance.now() - t0) / 1000));
  return job.frames ? 0 : 1;
}
