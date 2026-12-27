// item WEBCODECS-ROUTE 3b (owner 27/12): how good is a converted video, not only "does it decode". Runs on the host
// with the system ffmpeg (the runner's apt ffmpeg; nothing of it is served). For one output vs its source:
//   PSNR per plane (Y = brightness, U/V = colour) mean and worst frame, SSIM, mean colour shift (signalstats),
//   frame count, colour tags (range/matrix), and a clean decode (no error from ffmpeg's decoder).
// The reference is the source scaled to the output size (bicubic, yuv420p), the same for every output.
//   Also: PSNR after both are turned to RGB by their own colour tags (what a player shows), and a WARN when the output's
//   colour tags differ from the source's.
// usage: node tests/video-quality.mjs SOURCE OUTPUT...   (prints one JSON per output, then === SUMMARY ===)
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// objective bar (owner 27/12: "critério objetivo"); bigger is better except the shift and the count difference
export const BAR = { psnrY: 35, psnrWorstY: 30, ssim: 0.95, shiftY: 2, shiftUV: 1, frames: 2 };

const probe = (f) =>
  JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_streams', '-show_format', '-of', 'json', f],
      { encoding: 'utf8' },
    ),
  );
const ff = (args) =>
  spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);

function averages(file, vf) {
  // mean Y/U/V levels over all frames
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vq-')), 's.txt');
  ff(['-v', 'error', '-i', file, '-vf', `${vf}signalstats,metadata=mode=print:file=${tmp}`, '-f', 'null', '-']);
  const t = fs.readFileSync(tmp, 'utf8'),
    get = (k) => [...t.matchAll(new RegExp(`signalstats\\.${k}=([\\d.]+)`, 'g'))].map((m) => +m[1]);
  return { Y: mean(get('YAVG')), U: mean(get('UAVG')), V: mean(get('VAVG')) };
}

export function quality(src, out) {
  const p = probe(out),
    s = p.streams[0],
    w = s.width,
    h = s.height,
    ref = probe(src).streams[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vq-')),
    log = path.join(dir, 'psnr.log');
  const scale = `scale=${w}:${h}:flags=bicubic,format=yuv420p,setpts=PTS-STARTPTS,`;
  const cmp = ff([
    '-i',
    out,
    '-i',
    src,
    '-lavfi',
    `[0:v]format=yuv420p,setpts=PTS-STARTPTS,split[o1][o2];[1:v]${scale}split[r1][r2];` +
      `[o1][r1]psnr=stats_file=${log};[o2][r2]ssim`,
    '-f',
    'null',
    '-',
  ]);
  const rows = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => Object.fromEntries(l.split(' ').map((kv) => kv.split(':'))));
  const num = (k) => rows.map((r) => Math.min(+r[k], 100)); // identical frames say "inf"
  const ssim = +(/SSIM .*All:([\d.]+)/.exec(cmp.stderr) || [])[1];
  const a = averages(out, 'format=yuv420p,'),
    b = averages(src, scale);
  // what a player shows: both turned to RGB by ffmpeg, each by its own colour tags (green carries most of the brightness)
  const rgb = ff([
    '-i',
    out,
    '-i',
    src,
    '-lavfi',
    `[0:v]scale=${w}:${h},format=gbrp[o];[1:v]scale=${w}:${h}:flags=bicubic,format=gbrp[r];[o][r]psnr`,
    '-f',
    'null',
    '-',
  ]);
  const g = /PSNR r:([\d.]+) g:([\d.]+) b:([\d.]+)/.exec(rgb.stderr) || [];
  const dec = ff(['-v', 'error', '-i', out, '-f', 'null', '-']);
  const r = {
    file: path.basename(out),
    size: `${w}x${h}`,
    codec: `${s.codec_name} ${s.profile || ''}`.trim(),
    pix_fmt: s.pix_fmt,
    kbps: Math.round((+s.bit_rate || +p.format.bit_rate) / 1000),
    frames: +s.nb_read_frames,
    src_frames: +ref.nb_read_frames,
    tags: `range=${s.color_range || '-'} matrix=${s.color_space || '-'} primaries=${s.color_primaries || '-'}`,
    psnrY: +mean(num('psnr_y')).toFixed(2),
    psnrU: +mean(num('psnr_u')).toFixed(2),
    psnrV: +mean(num('psnr_v')).toFixed(2),
    psnrWorstY: +Math.min(...num('psnr_y')).toFixed(2),
    below30: num('psnr_y').filter((x) => x < 30).length,
    ssim,
    shiftY: +(a.Y - b.Y).toFixed(2),
    shiftU: +(a.U - b.U).toFixed(2),
    shiftV: +(a.V - b.V).toFixed(2),
    shownRGB: g
      .slice(1)
      .map((x) => +(+x).toFixed(1))
      .join('/'),
    srcTags: `range=${ref.color_range || '-'} matrix=${ref.color_space || '-'}`,
    decodeErrors: dec.stderr.trim().split('\n').filter(Boolean).length,
  };
  // warning, not a failure: the output declares a colour range or matrix the source did not (players may show it differently)
  r.tagWarn =
    (s.color_range || 'unknown') !== (ref.color_range || 'unknown') ||
    (s.color_space || 'unknown') !== (ref.color_space || 'unknown');
  r.ok =
    r.psnrY >= BAR.psnrY &&
    r.psnrWorstY >= BAR.psnrWorstY &&
    r.ssim >= BAR.ssim &&
    Math.abs(r.shiftY) <= BAR.shiftY &&
    Math.abs(r.shiftU) <= BAR.shiftUV &&
    Math.abs(r.shiftV) <= BAR.shiftUV &&
    Math.abs(r.frames - r.src_frames) <= BAR.frames &&
    r.decodeErrors === 0 &&
    dec.status === 0;
  return r;
}

const asked = (r) => (r.asked ? ` of ${r.asked} asked (${Math.round((100 * r.kbps) / r.asked)}%)` : '');
export const line = (r) =>
  `${r.file}: ${r.size} ${r.codec} ${r.kbps} kbit/s${asked(r)}, PSNR Y/U/V ${r.psnrY}/${r.psnrU}/${r.psnrV} dB ` +
  `(worst Y ${r.psnrWorstY}, ${r.below30} frames < 30), SSIM ${r.ssim}, colour shift Y/U/V ${r.shiftY}/${r.shiftU}/${r.shiftV}, ` +
  `as shown R/G/B ${r.shownRGB} dB, ${r.frames}/${r.src_frames} frames, ${r.tags}${r.tagWarn ? ` (WARN: source ${r.srcTags})` : ''}, ` +
  `decode errors ${r.decodeErrors}`;

if (import.meta.url === `file://${process.argv[1]}`) {
  const [src, ...outs] = process.argv.slice(2),
    res = outs.map((o) => quality(src, o));
  res.forEach((r) => console.log(JSON.stringify(r)));
  console.log(['=== SUMMARY ===', ...res.map((r) => `${r.ok ? 'OK  ' : 'FAIL'} ${line(r)}`)].join('\n'));
  process.exit(res.every((r) => r.ok) ? 0 : 1);
}
