// TIDY-2: inkvideo.js without a browser: its readers (MP4/MOV, raw H.264 and HEVC), its MP4 writer, its options, messages and
// exit codes. The browser's WebCodecs are small fakes that note what they are given, so nothing is really decoded; the real
// ones are tested by term-video. What each sample holds comes from ffprobe (tests/video-samples/expected.json).
//
// Every check goes through main(), as a command typed in the terminal does, so moving code does not turn it red.
// node tests/video-files.mjs   (no packages, no browser, takes about a second)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { main } from '../inkvideo.js';

const BASE = 65536; // where the call buffer lies in the fake process
const SIZE = 8192; // small on purpose: a file needs many calls
const SAMPLES = new URL('./video-samples/', import.meta.url);
const EXPECTED = JSON.parse(readFileSync(new URL('expected.json', SAMPLES)));
const sample = (name) => new Uint8Array(readFileSync(new URL(name, SAMPLES)));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const text = (bytes) => new TextDecoder().decode(bytes);
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** The seven Linux calls inkvideo makes, on files kept in memory. `room` is how many bytes the disk still takes. */
class Linux {
  constructor(files, room = Infinity) {
    this.files = new Map(Object.entries(files));
    this.room = room;
    this.open = new Map();
    this.nextFd = 3;
    this.said = '';
    this.complained = '';
  }

  call(number, a, sent) {
    const file = this.open.get(a[0]);
    if (number === 1) return { r: this.write(a[0], file, sent.slice(0, a[2])) };
    if (number === 257) return { r: this.openFile(text(sent).replace(/\0$/, ''), a[2]) };
    if (number === 3) return { r: this.open.delete(a[0]) ? 0 : -9 };
    if (number === 5) {
      const out = new Uint8Array(144);
      new DataView(out.buffer).setBigUint64(48, BigInt(this.files.get(file.path).length), true);
      return { r: 0, out };
    }
    if (number === 17) {
      const out = this.files.get(file.path).slice(a[3], a[3] + a[2]);
      return { r: out.length, out };
    }
    if (number === 8) return { r: (file.at = a[2] === 1 ? file.at + a[1] : a[1]) };
    throw new Error(`a call this test does not know: ${number}`);
  }

  openFile(path, flags) {
    if (flags & 0x40) this.files.set(path, new Uint8Array(0));
    if (path.startsWith('/no-folder/') || !this.files.has(path)) return -2;
    this.open.set(this.nextFd, { path, at: 0 });
    return this.nextFd++;
  }

  write(fd, file, bytes) {
    if (fd === 1) this.said += text(bytes);
    else if (fd === 2) this.complained += text(bytes);
    else {
      if (bytes.length > this.room) return -28;
      this.room -= bytes.length;
      const old = this.files.get(file.path);
      const now = new Uint8Array(Math.max(old.length, file.at + bytes.length));
      now.set(old);
      now.set(bytes, file.at);
      this.files.set(file.path, now);
      file.at += bytes.length;
    }
    return bytes.length;
  }
}

/** A picture of the fake decoder: every byte of it is its number. */
class Picture {
  constructor(number, timestamp, { width, height, format }) {
    Object.assign(this, { number, timestamp, format, displayWidth: width, displayHeight: height });
    Picture.open++;
  }

  allocationSize() {
    return (this.displayWidth * this.displayHeight * 3) / 2;
  }

  async copyTo(bytes, wanted) {
    const luma = this.displayWidth * this.displayHeight;
    if (wanted && this.format !== 'I420') throw new Error('this browser converts nothing');
    bytes.fill(this.number, 0, luma);
    if (this.format === 'I420') bytes.fill(100, luma, luma * 1.25).fill(200, luma * 1.25);
    else for (let i = luma; i < luma * 1.5; i++) bytes[i] = i % 2 ? 200 : 100;
    const stride = this.displayWidth;
    return [
      { offset: 0, stride },
      { offset: luma, stride },
    ];
  }

  close() {
    Picture.open--;
  }
}

/** Puts fakes of WebCodecs on the page. Returns what the program did with them. */
function fakeBrowser({
  width = 64,
  height = 64,
  format = 'I420',
  refuses = () => false,
  breaksAt = -1,
  swaps = false,
  noScale = false, // WEBCODECS-ROUTE 3e: an encoder that refuses a picture of another size than configured
  rate = 0, // the bitrate check: pieces of `rate` x the configured bits a picture (0.5 = WebKit's half), 0 = tiny pieces;
  settles = 0, // the first 60 pieces are this much bigger (an encoder still settling in its first 2 s)
}) {
  const seen = { chunks: [], decoder: null, encoder: null, encoded: [], drawn: [], rates: [] };
  Picture.open = 0;
  const supported = async (config) => ({ supported: !refuses(config) });
  globalThis.EncodedVideoChunk = class {
    constructor(chunk) {
      Object.assign(this, chunk, { data: chunk.data.slice() });
    }
  };
  globalThis.VideoDecoder = class {
    static isConfigSupported = supported;
    decodeQueueSize = 0;
    waiting = [];
    constructor(calls) {
      this.calls = calls;
    }
    configure(config) {
      seen.decoder = config;
    }
    decode(chunk) {
      if (seen.chunks.length === breaksAt) this.calls.error(new Error('the decoder broke'));
      this.waiting.push(chunk.timestamp);
      seen.chunks.push(chunk);
      if (this.waiting.length > 3) this.giveOne();
    }
    giveOne() {
      // as real decoders do: in the order the pictures are shown, not the order they came
      this.waiting.sort((a, b) => a - b);
      this.calls.output(new Picture(seen.shown++, this.waiting.shift(), { width, height, format }));
    }
    async flush() {
      while (this.waiting.length) this.giveOne();
    }
    close() {}
  };
  seen.shown = 0;
  globalThis.VideoEncoder = class {
    static isConfigSupported = supported;
    encodeQueueSize = 0;
    late = null;
    constructor(calls) {
      this.calls = calls;
    }
    configure(config) {
      seen.encoder = config;
      seen.rates.push(config.bitrate);
    }
    encode(picture, { keyFrame }) {
      if (noScale && (picture.displayWidth !== seen.encoder.width || picture.displayHeight !== seen.encoder.height)) {
        seen.refusedScale = (seen.refusedScale || 0) + 1;
        return this.calls.error(new Error('the encoder does not scale'));
      }
      const number = seen.encoded.length;
      const { bitrate, framerate } = seen.encoder;
      const k = rate * (number < 60 ? 1 + settles : 1);
      const data = new Uint8Array(rate ? Math.round((k * bitrate) / 8 / framerate) : 10 + number).fill(number + 1);
      const chunk = { timestamp: picture.timestamp, type: keyFrame ? 'key' : 'delta', byteLength: data.length };
      chunk.copyTo = (to) => to.set(data);
      seen.encoded.push({ width: picture.displayWidth, height: picture.displayHeight, keyFrame });
      // `swaps`: every second picture leaves after the next one, as with B-frames
      if (swaps && number % 3 === 1) this.late = chunk;
      else this.give(chunk);
    }
    give(chunk) {
      const { codec } = seen.encoder;
      this.calls.output(chunk, { decoderConfig: { codec, description: Uint8Array.of(1, 100, 0, 10, 255, 225, 0, 0) } });
      if (this.late) [chunk, this.late] = [this.late, null];
      else return;
      this.calls.output(chunk, {});
    }
    async flush() {
      if (this.late) this.give(this.late);
    }
    close() {}
  };
  globalThis.VideoFrame = class extends Picture {
    constructor(source, init) {
      super(source.number ?? 0, init.timestamp, source);
    }
  };
  globalThis.OffscreenCanvas = class {
    constructor(w, h) {
      Object.assign(this, { width: w, height: h, format: 'I420' });
    }
    getContext() {
      return { drawImage: (picture, x, y, w, h) => ((this.number = picture.number), seen.drawn.push(`${w}x${h}`)) };
    }
  };
  return seen;
}

/** Types `inkvideo LINE`: gives the exit code, what it wrote, its files and what the browser was asked. */
async function inkvideo(line, { files = {}, room, inline = false, browser = {} } = {}) {
  const linux = new Linux(files, room);
  const seen = fakeBrowser(browser ?? {});
  if (!browser) delete globalThis.VideoDecoder;
  const args = ['inkvideo', ...line.split(' ').filter(Boolean)];
  const sys = (number, a, sent, wanted) => linux.call(number, a, sent, wanted);
  const code = await main({ args, sys, base: BASE, size: SIZE, inline });
  return { code, said: linux.said, complained: linux.complained, files: linux.files, open: linux.open.size, ...seen };
}

// ---- the checks ----
let checks = 0;
const failed = [];
function check(name, facts) {
  checks++;
  const wrong = Object.entries(facts).filter(([, [is, should]]) => JSON.stringify(is) !== JSON.stringify(should));
  if (!wrong.length) return console.log('OK   ' + name);
  failed.push(name);
  const show = (value) => String(JSON.stringify(value)).slice(0, 300);
  for (const [fact, [is, should]] of wrong)
    console.log(`FAIL ${name}: ${fact} is ${show(is)}, should be ${show(should)}`);
}

const BROWSER_NAME = { h264: 'avc1.64000a', hevc: 'hvc1.1.6.L30.90', vp9: 'vp09.00.10.08', av1: 'av01.0.00M.08' };

/** The chunks a decoder got, in the form expected.json has them. Times count from the first one: inkvideo reads no edit list. */
const got = (chunks) => chunks.map((c) => [c.type === 'key', c.timestamp - chunks[0].timestamp, sha(c.data)]);
const wanted = (packets, timeScale) =>
  packets.map((p) => [p.key, Math.round(((p.pts - packets[0].pts) * 1e6) / timeScale), p.sha]);

async function readsMp4() {
  for (const name of ['h264-aac.mp4', 'h264-aac.mov', 'hevc.mp4', 'vp9.mp4', 'av1.mp4']) {
    const { codec, packets, timeScale, audio } = EXPECTED[name];
    const files = { v: sample(name) };
    const track = `v: MP4, video ${BROWSER_NAME[codec]} 64x64, 12 frames, 10.00 fps`;
    const sound = audio ? `, audio mp4a ${audio.rate} Hz ${audio.packets.length} samples` : '';
    const info = await inkvideo('info v', { files });
    check(`info: ${name}`, { said: [info.said, `${track}${sound}\n`], code: [info.code, 0], open: [info.open, 0] });
    const run = await inkvideo('decode v', { files });
    check(`decode: every sample of ${name}, with its time`, {
      chunks: [got(run.chunks), wanted(packets, timeScale)],
      setup: [!!run.decoder.description, codec === 'h264' || codec === 'hevc'],
      codec: [run.decoder.codec, BROWSER_NAME[codec]],
      code: [run.code, 0],
      pictures: [Picture.open, 0],
    });
  }
}

async function readsRawStreams() {
  for (const name of ['raw.h264', 'raw.h265']) {
    const { codec, packets } = EXPECTED[name];
    const files = { v: sample(name) };
    const info = await inkvideo('info v', { files });
    check(`info: ${name}`, {
      said: [info.said, `v: raw stream, video ${BROWSER_NAME[codec]}\n`],
      code: [info.code, 0],
    });
    const { chunks, decoder, code } = await inkvideo('decode v', { files });
    check(`decode: every picture of ${name}, 30 a second`, {
      chunks: [chunks.map((c) => [c.type === 'key', sha(c.data)]), packets.map((p) => [p.key, p.sha])],
      times: [chunks.map((c) => c.timestamp), packets.map((_, i) => Math.round((i * 1e6) / 30))],
      setup: [decoder.description, undefined],
      code: [code, 0],
    });
  }
}

/** A raw stream made from a real one: its pictures become `sizes` bytes long, to cross the 1 MiB the reader reads at a time. */
function longStream(name, sizes) {
  const hevc = name === 'raw.h265';
  const units = Buffer.from(sample(name))
    .toString('latin1')
    .split(/\0*\0\0\x01/)
    .slice(1);
  const kind = (unit) => (hevc ? (unit.charCodeAt(0) >> 1) & 63 : unit.charCodeAt(0) & 31);
  const isPicture = (unit) => (hevc ? kind(unit) < 32 : kind(unit) <= 5);
  const note = new Uint8Array(1.3 * (1 << 20)).fill(7); // a comment so long that the setup comes after the first MiB
  note.set(hevc ? [39 << 1, 1] : [6]);
  const setup = [note, ...units.slice(0, units.findIndex(isPicture)).map(ascii)];
  const picture = ascii(units.find(isPicture)).slice(0, 8);
  const pictures = sizes.map((size, n) => {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = 1 + ((i * 31 + n) % 255); // no zeros: no start code inside
    bytes.set(picture);
    return bytes;
  });
  const long = Uint8Array.of(0, 0, 0, 1);
  const short = Uint8Array.of(0, 0, 1);
  const zeros = new Uint8Array(5); // some encoders pad with them; they are not part of the picture
  return {
    file: join([
      ...setup.flatMap((u) => [long, u]),
      ...pictures.flatMap((p, i) => [i % 2 ? short : long, p, i % 3 ? zeros : []]),
    ]),
    pictures: pictures.map((p, i) => sha(join([...(i ? [] : setup.flatMap((u) => [long, u])), long, p]))),
  };
}
const join = (parts) => new Uint8Array(Buffer.concat(parts.map((p) => Uint8Array.from(p))));

async function readsLongRawStreams() {
  const MiB = 1 << 20;
  const sizes = [300000, MiB - 400000, 90000, 2.4 * MiB, 20, 21, 700000, 700000, 700000, 30].map(Math.floor);
  for (const name of ['raw.h264', 'raw.h265']) {
    const { file, pictures } = longStream(name, sizes);
    const run = await inkvideo('decode v', { files: { v: file } });
    check(`decode: ${name} of 5 MB, pictures over the 1 MiB pieces, both start codes`, {
      pictures: [run.chunks.map((c) => sha(c.data)), pictures],
    });
  }
}

/** Rewrites an MP4 file. `change(type, content)` gives a box's new [type, content], null to drop it, undefined to keep it. */
function changeMp4(bytes, change) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [];
  for (let at = 0; at < bytes.length; at += view.getUint32(at)) {
    let type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    let content = bytes.slice(at + 8, at + view.getUint32(at));
    const changed = change(type, content);
    if (changed === null) continue;
    if (changed) [type, content] = changed;
    else if (['moov', 'trak', 'mdia', 'minf', 'stbl'].includes(type)) content = changeMp4(content, change);
    parts.push(box(type, content));
  }
  return join(parts);
}
function box(type, content) {
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, 8 + content.length);
  head.set(ascii(type), 4);
  return join([head, content]);
}
/** stco (32-bit places in the file) as co64 (64-bit), each place `moved` bytes later. */
function longPlaces(content, moved) {
  const from = new DataView(content.buffer);
  const count = from.getUint32(4);
  const out = new DataView(new ArrayBuffer(8 + 8 * count));
  out.setUint32(4, count);
  for (let i = 0; i < count; i++) out.setBigUint64(8 + 8 * i, BigInt(from.getUint32(8 + 4 * i) + moved));
  return new Uint8Array(out.buffer);
}

async function readsRareMp4() {
  const original = sample('h264-aac.mp4'); // its moov is at the end, so the media stays where it is
  const { packets, timeScale } = EXPECTED['h264-aac.mp4'];
  const all = wanted(packets, timeScale);
  const mp4 = (change) => changeMp4(original, change);
  const at = Buffer.from(original).indexOf('mdat') - 4;
  const size = new DataView(original.buffer).getUint32(at);

  const longHead = new Uint8Array(16);
  new DataView(longHead.buffer).setUint32(0, 1);
  longHead.set(ascii('mdat'), 4);
  new DataView(longHead.buffer).setBigUint64(8, BigInt(size + 8));
  const moved = mp4((type, content) => (type === 'stco' ? ['co64', longPlaces(content, 8)] : undefined));
  const index = moved.slice(at + size);
  const indexHead = longHead.slice();
  indexHead.set(ascii('moov'), 4);
  new DataView(indexHead.buffer).setBigUint64(8, BigInt(index.length + 8));
  const over4G = join([moved.slice(0, at), longHead, moved.slice(at + 8, at + size), indexHead, index.slice(8)]);
  const big = await inkvideo('decode v', { files: { v: over4G } });
  check('an MP4 with 64-bit sizes and places', { chunks: [got(big.chunks), all], code: [big.code, 0] });

  const noKeys = await inkvideo('decode v', { files: { v: mp4((type) => (type === 'stss' ? null : undefined)) } });
  check('an MP4 without a list of key frames: all are', { keys: [noKeys.chunks.every((c) => c.type === 'key'), true] });

  const noOffsets = await inkvideo('decode v', { files: { v: mp4((type) => (type === 'ctts' ? null : undefined)) } });
  check('an MP4 without picture reordering', {
    times: [noOffsets.chunks.map((c) => c.timestamp), all.map((_, i) => i * 1e5)],
  });

  const sameSize = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 12);
  const equal = await inkvideo('decode v', {
    files: { v: mp4((type) => (type === 'stsz' ? ['stsz', sameSize] : undefined)) },
  });
  check('an MP4 whose samples all have one size', {
    sizes: [equal.chunks.map((c) => c.data.length), all.map(() => 9)],
  });

  const cut = await inkvideo('info v', { files: { v: original.slice(0, at + size) } });
  const words = await inkvideo('info v', { files: { v: ascii('not a video, just words') } });
  const unknown = Buffer.from(original.slice()).toString('latin1').replaceAll('avc1', 'xyz1');
  const strange = await inkvideo('info v', { files: { v: ascii(unknown) } });
  const refused = 'inkvideo: v: not MP4/MOV with H.264/HEVC/VP9/AV1 nor a raw H.264/HEVC stream\n';
  for (const [name, run] of Object.entries({
    'an MP4 cut before its index': cut,
    'a text': words,
    'an unknown codec': strange,
  }))
    check(`refused: ${name}`, { complained: [run.complained, refused], code: [run.code, 1] });
}

/** Transcodes `file` and reads the new MP4 again: the times and the key frames of its pictures. */
async function thereAndBack(file) {
  const run = await inkvideo('transcode v o.mp4', { files: { v: file } });
  const { chunks } = await inkvideo('decode v', { files: { v: run.files.get('o.mp4') } });
  return { times: chunks.map((c) => c.timestamp), keys: chunks.flatMap((c, i) => (c.type === 'key' ? [i] : [])) };
}

async function keepsTimes() {
  // twelve pictures, each shown 50 ms longer than the one before
  const uneven = new DataView(new ArrayBuffer(8 + 8 * 12));
  uneven.setUint32(4, 12);
  const times = [0];
  for (let i = 0; i < 12; i++) {
    uneven.setUint32(8 + 8 * i, 1);
    uneven.setUint32(12 + 8 * i, 512 * (i + 1));
    times.push(times[i] + 50000 * (i + 1));
  }
  const file = changeMp4(sample('h264-aac.mp4'), (type) => {
    if (type === 'stts') return ['stts', new Uint8Array(uneven.buffer)];
    return type === 'ctts' ? null : undefined;
  });
  check('transcode: pictures of uneven length keep their times', {
    times: [(await thereAndBack(file)).times, times.slice(0, 12)],
  });

  const { file: long } = longStream('raw.h264', Array(1500).fill(20));
  const back = await thereAndBack(long);
  check('transcode: 1500 pictures, a key frame every 2 s', {
    last: [
      [back.times.length, back.times.at(-1)],
      [1500, 49966667],
    ],
    keys: [back.keys, Array.from({ length: 25 }, (_, i) => i * 60)],
  });
}

async function writesMp4() {
  // Sums of whole files, first as the encoder gives the pictures in order, then not. ffprobe read these files with the
  // right size, times and order, and with the sound of the sample, byte for byte.
  const cases = {
    'transcode v out.mp4': 'ae82ea3d3328632c e2e078f0a07f4eea',
    'transcode v out.mp4 --codec hevc --no-audio': '0d92a290f32992f0 6ef07b123b26be81',
    'transcode v out.mp4 --codec vp9 -an': '4c3a40b807ce4507 053f478c26236364',
    'transcode v out.mov --codec av1': 'c8d5dc144025c655 a1e071af1decb507',
  };
  for (const [line, sum] of Object.entries(cases)) {
    for (const swaps of [false, true]) {
      const run = await inkvideo(line, { files: { v: sample('h264-aac.mp4') }, browser: { swaps } });
      const file = run.files.get(line.split(' ')[2]);
      check(`${line}${swaps ? ', the encoder reorders' : ''}`, {
        sum: [sha(file), sum.split(' ')[+swaps]],
        code: [run.code, 0],
        open: [run.open, 0],
        pictures: [Picture.open, 0],
      });
      const back = await inkvideo('info v', { files: { v: file } });
      const sound = /-an|no-audio/.test(line) ? '' : ', audio mp4a 22050 Hz 27 samples';
      check(`${line}: read again`, {
        said: [back.said.replace(/video \S+/, 'video'), `v: MP4, video 64x64, 12 frames, 10.00 fps${sound}\n`],
      });
    }
  }
  const raw = await inkvideo('transcode v out.h264', { files: { v: sample('raw.h264') } });
  const chunks = raw.encoded.map((_, i) => new Uint8Array(10 + i).fill(i + 1));
  check('transcode to a raw stream', {
    bytes: [sha(raw.files.get('out.h264')), sha(join(chunks))],
    format: [raw.encoder.avc, { format: 'annexb' }],
  });
}

const without = (said) => said.replace(/in \d+\.\d\d s: [\d.]+ fps/, 'in T');

async function options() {
  const files = { v: sample('h264-aac.mp4') };
  const plain = await inkvideo('transcode v o.mp4', { files });
  check('transcode: what the encoder is asked, and the report', {
    encoder: [
      plain.encoder,
      {
        codec: 'avc1.64001f',
        width: 64,
        height: 64,
        bitrate: 4915,
        framerate: 10,
        hardwareAcceleration: 'prefer-hardware',
        avc: { format: 'avc' },
        bitrateMode: 'constant',
      },
    ],
    decoder: [
      [plain.decoder.hardwareAcceleration, plain.decoder.optimizeForLatency],
      ['prefer-hardware', false],
    ],
    keys: [plain.encoded.map((e) => e.keyFrame).indexOf(true), 0],
    said: [
      without(plain.said),
      'transcoded 12 frames 64x64 avc1.64000a (hw) in T, avc1.64001f 186 bytes in MP4, audio mp4a copied (27 samples)\n',
    ],
  });
  // 3e: a browser without the constant mode gets the variable one (the default)
  const vbr = await inkvideo('transcode v o.mp4', { files, browser: { refuses: (c) => c.bitrateMode === 'constant' } });
  check('transcode: no constant bitrate mode here: the default one', {
    mode: [vbr.encoder.bitrateMode, undefined],
    code: [vbr.code, 0],
  });
  const soft = await inkvideo('transcode v o.mp4 --sw --bitrate 5000', { files });
  check('--sw and --bitrate', {
    encoder: [
      [soft.encoder.hardwareAcceleration, soft.encoder.bitrate],
      ['prefer-software', 5000],
    ],
    said: [/ \(any\) /.test(soft.said), true],
  });
  for (const [asked, size] of Object.entries({ '32x16': '32x16', '30x-1': '30x30', '-1x33': '34x34', '1:1': '2x2' })) {
    // 3e: the encoder scales (it gets the 64x64 pictures, nothing drawn); one that refuses: the canvas draws all 12
    const run = await inkvideo(`transcode v o.mp4 -s ${asked}`, { files });
    check(`-s ${asked}`, {
      size: [`${run.encoder.width}x${run.encoder.height}`, size],
      drawn: [run.drawn, []],
      given: [run.encoded.map((e) => `${e.width}x${e.height}`), Array(12).fill('64x64')],
      said: [run.said.includes(`64x64 -> ${size} `), true],
      pictures: [Picture.open, 0],
    });
    const old = await inkvideo(`transcode v o.mp4 -s ${asked}`, { files, browser: { noScale: true } });
    check(`-s ${asked}, encoder that does not scale: canvas`, {
      size: [`${old.encoder.width}x${old.encoder.height}`, size],
      drawn: [old.drawn, Array(12).fill(size)],
      given: [old.encoded.map((e) => `${e.width}x${e.height}`), Array(12).fill(size)],
      code: [old.code, 0],
      pictures: [Picture.open, 0],
    });
  }
  // WEBCODECS-VIDEO: --fit = ffmpeg's force_original_aspect_ratio=decrease:force_divisible_by=2 (only smaller, even sizes)
  for (const [asked, size] of Object.entries({ '32x20': '20x20', '33x99': '32x32' })) {
    const run = await inkvideo(`transcode v o.mp4 --fit ${asked}`, { files });
    check(`--fit ${asked}`, {
      size: [`${run.encoder.width}x${run.encoder.height}`, size],
      drawn: [run.drawn, []],
      said: [run.said.includes(`64x64 -> ${size} `), true],
    });
  }
  const big = await inkvideo('transcode v o.mp4 --fit 1280x1280', { files });
  check('--fit larger than the picture: kept', {
    size: [`${big.encoder.width}x${big.encoder.height}`, '64x64'],
    drawn: [big.drawn.length, 0],
  });
}

async function encoderNames() {
  const files = { v: sample('h264-aac.mp4') };
  const names = {
    h264: ['avc1.64001f', 'avc1.640028', 'avc1.640033'],
    hevc: ['hvc1.1.6.L93.90', 'hvc1.1.6.L123.90', 'hvc1.1.6.L153.90'],
    vp9: ['vp09.00.31.08', 'vp09.00.40.08', 'vp09.00.50.08'],
    av1: ['av01.0.04M.08', 'av01.0.08M.08', 'av01.0.12M.08'],
  };
  for (const [codec, wantedNames] of Object.entries(names)) {
    const asked = [];
    for (const [width, height] of [
      [1280, 720],
      [1920, 1080],
      [3840, 2160],
    ])
      asked.push(
        (await inkvideo(`transcode v o.mp4 --codec ${codec}`, { files, browser: { width, height } })).encoder.codec,
      );
    check(`${codec}: the level for 720p, 1080p and 2160p`, { names: [asked, wantedNames] });
  }
  const onlyBaseline = (config) => /^avc1\.(64001f|4d001f)/.test(config.codec) && !!config.bitrate;
  const next = await inkvideo('transcode v o.mp4', { files, browser: { refuses: onlyBaseline } });
  check('an encoder that takes only the simplest H.264', { codec: [next.encoder.codec, 'avc1.42e01f'] });
  const noChip = (config) => config.hardwareAcceleration === 'prefer-hardware';
  const soft = await inkvideo('transcode v o.mp4', { files, browser: { refuses: noChip } });
  check('no hardware: the browser chooses', {
    asked: [
      [soft.decoder.hardwareAcceleration, soft.encoder.hardwareAcceleration],
      ['no-preference', 'no-preference'],
    ],
  });
}

async function writesPictures() {
  const files = { v: sample('h264-aac.mp4') };
  const luma = 64 * 64;
  const frame = (n) => [ascii('FRAME\n'), Array(luma).fill(n), Array(luma / 4).fill(100), Array(luma / 4).fill(200)];
  const should = join([
    ascii('YUV4MPEG2 W64 H64 F10000:1000 Ip A1:1 C420jpeg\n'),
    ...Array.from({ length: 12 }, (_, n) => frame(n)).flat(),
  ]);
  for (const format of ['I420', 'NV12']) {
    const run = await inkvideo('decode v o.y4m', { files, browser: { format } });
    check(`decode to .y4m, pictures in ${format}`, {
      bytes: [sha(run.files.get('o.y4m')), sha(should)],
      said: [without(run.said), `decoded 12 frames 64x64 avc1.64000a (hw) in T, ${12 * luma * 1.5} bytes of I420\n`],
    });
  }
  const odd = await inkvideo('decode v o.y4m', { files, browser: { format: 'RGBA' } });
  check('decode to .y4m, pictures in RGBA: an error', {
    complained: [odd.complained, 'inkvideo: frame format RGBA: cannot write it as I420 here\n'],
    code: [odd.code, 1],
  });
}

async function mistakes() {
  const files = { v: sample('h264-aac.mp4') };
  const cases = [
    ['', {}, 2, ''],
    ['--help', {}, 0, ''],
    ['play v', {}, 2, 'unknown command: play\nusage'],
    ['info', { browser: null }, 69, 'no WebCodecs here (VideoDecoder/VideoEncoder: Safari 16.4+, Chrome 94+)\n'],
    ['info', { inline: true }, 69, 'WebCodecs needs the service worker (reload the page)\n'],
    ['decode', {}, 2, 'usage'],
    ['transcode v', {}, 2, 'usage'],
    ['info w', {}, 1, 'w: cannot open (-2)\n'],
    ['decode w', {}, 1, 'w: cannot open (-2)\n'],
    ['decode v -s 12', {}, 2, '--scale WxH (e.g. 1280x720 or 1280x-1)\n'],
    ['decode v -s 0x0', {}, 2, '--scale WxH (e.g. 1280x720 or 1280x-1)\n'],
    ['transcode v o.mp4 --fit 1x9', {}, 2, '--fit WxH (e.g. 1280x1280)\n'],
    ['transcode v o.mp4 --fit 640x-1', {}, 2, '--fit WxH (e.g. 1280x1280)\n'],
    ['transcode v o.mp4 --codec mpeg2', {}, 2, '--codec h264, hevc, vp9 or av1\n'],
    ['transcode v o.265 --codec vp9', {}, 2, '--codec vp9 goes only in MP4 (OUT.mp4)\n'],
    ['decode v /no-folder/o.y4m', {}, 1, '/no-folder/o.y4m: cannot create (-2)\n'],
    ['decode v', { browser: { refuses: () => true } }, 1, 'avc1.64000a: this browser cannot decode it\n'],
    [
      'transcode v o.mp4',
      { browser: { refuses: (c) => !!c.bitrate } },
      1,
      'h264 64x64: this browser cannot encode it\n',
    ],
    ['decode v', { browser: { breaksAt: 3 } }, 1, 'the decoder broke\n'],
    ['transcode v o.mp4', { room: 60 }, 1, 'write failed (disk full?)\n'],
    ['transcode v o.264', { room: 30 }, 1, 'o.264: write failed (disk full?)\n'],
  ];
  for (const [line, how, code, complaint] of cases) {
    const run = await inkvideo(line, { files, ...how });
    const said = run.complained.replace(/^inkvideo: (?!info)/, '');
    const name = `inkvideo ${line}${Object.keys(how).length ? ' ' + JSON.stringify(how) : ''}`;
    check(`${name}: exit ${code}`, {
      code: [run.code, code],
      complained: [said.slice(0, complaint.length || 1), complaint],
    });
  }
  const help = await inkvideo('--help');
  check('--help goes to the output', { said: [help.said.startsWith('usage: inkvideo info'), true] });
}

/** WEBCODECS-ROUTE bitrate: a browser that makes less than asked gets the conversion again with a raised rate; one on target not. */
async function checksBitrate() {
  const { file } = longStream('raw.h264', Array(150).fill(20)); // 5 s at 30 a second: key frames at 0, 2 and 4 s
  const line = 'transcode v o.mp4 --bitrate 240000';
  const back = async (run) => {
    const again = await inkvideo('decode v', { files: { v: run.files.get('o.mp4') } });
    return [again.chunks.length, again.chunks.flatMap((c, i) => (c.type === 'key' ? [i] : []))];
  };
  const half = await inkvideo(line, { files: { v: file }, browser: { rate: 0.5 } });
  check('bitrate: a browser that makes half: the whole conversion again at 2x, one encoder setup in the file', {
    rates: [half.rates, [240000, 480000]],
    note: [
      / bitrate: .*/.exec(half.said.replace(/check \d+\.\d\d s/, 'check T'))?.[0],
      ' bitrate: this browser made 120 of 240 kbit/s in 2 s of video (check T), asked 480: made 240',
    ],
    file: [await back(half), [150, [0, 60, 120]]],
    code: [half.code, 0],
    open: [half.open, 0],
    pictures: [Picture.open, 0],
  });
  const low = await inkvideo(line, { files: { v: file }, browser: { rate: 0.7 } });
  check('bitrate: 70% of the asked: raised by 1/0.7', { rates: [low.rates, [240000, 342857]], code: [low.code, 0] });
  const tiny = await inkvideo(line, { files: { v: file }, browser: { rate: 0.1 } });
  check('bitrate: at most 2x (10% made)', { rates: [tiny.rates, [240000, 480000]], code: [tiny.code, 0] });
  for (const rate of [1, 0.9]) {
    const ok = await inkvideo(line, { files: { v: file }, browser: { rate } });
    check(`bitrate: a browser at ${rate * 100}% of the asked rate is left alone`, {
      rates: [ok.rates, [240000]],
      said: [/bitrate:/.test(ok.said), false],
      file: [await back(ok), [150, [0, 60, 120]]],
      bytes: [ok.files.get('o.mp4').length > 150 * Math.round((rate * 240000) / 8 / 30), true],
      code: [ok.code, 0],
    });
  }
  // a raised rate this browser refuses: the asked one, as before
  const capped = await inkvideo(line, {
    files: { v: file },
    browser: { rate: 0.5, refuses: (c) => c.bitrate > 240000 },
  });
  check('bitrate: a raised rate the browser refuses: the asked one', {
    rates: [capped.rates, [240000, 240000]],
    code: [capped.code, 0],
  });
  // WebKit in CI: 57% in the first 2 s, 50% after: judged by the second interval (2-4 s)
  const settling = await inkvideo(line, { files: { v: file }, browser: { rate: 0.5, settles: 0.14 } });
  check('bitrate: judged by the second 2 s, not the first (the encoder settles)', {
    rates: [settling.rates, [240000, 480000]],
    code: [settling.code, 0],
  });
  // 3 s: one interval only, judged by it
  const { file: three } = longStream('raw.h264', Array(90).fill(20));
  const mid = await inkvideo(line, { files: { v: three }, browser: { rate: 0.5 } });
  check('bitrate: a 3 s clip is judged by its first 2 s', {
    rates: [mid.rates, [240000, 480000]],
    file: [await back(mid), [90, [0, 60]]],
    code: [mid.code, 0],
    open: [mid.open, 0],
    pictures: [Picture.open, 0],
  });
  // shorter than one key-frame interval (1.2 s): too little to judge, kept as made
  const short = await inkvideo('transcode v o.mp4', { files: { v: sample('h264-aac.mp4') }, browser: { rate: 0.5 } });
  check('bitrate: a clip shorter than 2 s is not checked', { rates: [short.rates, [4915]], code: [short.code, 0] });
  // to a raw stream: the same check, and the file starts again from nothing
  const raw = await inkvideo('transcode v o.h264 --bitrate 240000', { files: { v: file }, browser: { rate: 0.5 } });
  check('bitrate: raw stream output, raised, the file only of the second run', {
    rates: [raw.rates, [240000, 480000]],
    bytes: [raw.files.get('o.h264').length, 150 * Math.round((0.5 * 480000) / 8 / 30)],
  });
}

async function selftest() {
  const ofDecoder = await inkvideo('selftest');
  check('selftest', {
    said: [ofDecoder.said, 'selftest avc1.42001f: encoded 30, decoded 30/30\n'],
    keys: [ofDecoder.encoded.filter((e) => e.keyFrame).length, 1],
    pictures: [Picture.open, 0],
    code: [ofDecoder.code, 0],
  });
  const run = await inkvideo('selftest o.mp4');
  const back = await inkvideo('info v', { files: { v: run.files.get('o.mp4') } });
  check('selftest o.mp4', {
    said: [back.said, 'v: MP4, video avc1.64000a 320x240, 30 frames, 30.00 fps\n'],
    open: [run.open, 0],
  });
  const none = await inkvideo('selftest', { browser: { refuses: () => true } });
  check('selftest without an encoder', {
    complained: [none.complained, 'inkvideo: selftest: no encoder here\n'],
    code: [none.code, 1],
  });
}

async function browserReport() {
  const refuses = (config) =>
    /^av01/.test(config.codec) || (/^vp09/.test(config.codec) && config.hardwareAcceleration === 'prefer-hardware');
  const info = await inkvideo('info', { browser: { refuses } });
  const line = (name, how) => `${name} 1080p: decode ${how}, encode ${how}\n`;
  check('info: what this browser can do', {
    said: [
      info.said,
      'WebCodecs: yes\n' + line('H.264', 'hw') + line('HEVC', 'hw') + line('VP9', 'sw') + line('AV1', 'no'),
    ],
  });
}

for (const part of [
  readsMp4,
  readsRawStreams,
  readsLongRawStreams,
  readsRareMp4,
  writesMp4,
  keepsTimes,
  options,
  checksBitrate,
  encoderNames,
  writesPictures,
  mistakes,
  selftest,
  browserReport,
])
  await part();

console.log('\n=== SUMMARY ===');
console.log(`${failed.length ? 'FAIL' : 'OK'} video-files: ${checks - failed.length}/${checks} checks`);
if (failed.length) console.log('failed: ' + failed.join('; '));
process.exit(failed.length ? 1 : 0);
