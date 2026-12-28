// WEBCODECS-VIDEO step 2: overlay/usr/local/sbin/ffmpeg, the front door that sends ffmpeg's simple H.264/HEVC jobs to inkvideo.
// The script itself runs under sh; inkvideo-webcodecs and the real ffmpeg are small stand-ins that note how they were called.
// The Hub lines are the exact ones inkmedia.py / inkfinder.py build (read from hub.inkdos.workers.dev, V=10, 26/12).
// node tests/ffmpeg-door.mjs   (no packages, no browser, about a second)
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const DOOR = resolve('overlay/usr/local/sbin/ffmpeg');
// the guest runs it under busybox ash: the same here when busybox exists, else sh (DOOR_SH overrides)
const SH = process.env.DOOR_SH || (spawnSync('busybox', ['true']).status === 0 ? 'busybox sh' : 'sh');
console.log(`shell: ${SH}`);
const dir = mkdtempSync(join(tmpdir(), 'door-'));
const LOG = join(dir, 'log');
writeFileSync(
  join(dir, 'iv'),
  `#!/bin/sh
echo "IV $*" >> "$LOG"
case $1 in
  info) [ -n "$NOWC" ] && exit 69
    a=", audio mp4a 44100 Hz 431 samples"; [ "$AUDIO" = none ] && a=; [ -n "$AUDIO" ] && [ "$AUDIO" != none ] && a=", audio $AUDIO 48000 Hz 9 samples"
    video=\${VIDEO:-avc1.640028}
    echo "$2: MP4, video $video 1920x1080, 300 frames, 30.00 fps$a" ;;
  decode) [ -n "$FAIL_DECODE" ] && { echo "VideoDecoder: unsupported" >&2; exit 69; }
    echo "decoded 300 frames 1920x1080 avc1.640028 (any) in 1.2 s: 250.0 fps" ;;
  transcode) [ -n "$NOWC" ] && exit 69
    if [ -n "$FAIL" ]; then echo half > "$3"; echo "VideoEncoder: closed" >&2; exit 1; fi
    echo whole > "$3"; echo "transcoded 300 frames 1920x1080 -> 1280x720 avc1.64001f (hw) in 1.2 s" ;;
esac
`,
);
writeFileSync(
  join(dir, 'real'),
  `#!/bin/sh
echo "REAL $*" >> "$LOG"
if [ -n "$REAL_IO" ]; then
  for a do printf 'ARG<%s>\\n' "$a" >> "$LOG"; done
  printf 'real-stdout\\n'
  printf 'real-stderr\\n' >&2
  exit "\${REAL_RC:-0}"
fi
`,
);
chmodSync(join(dir, 'iv'), 0o755);
chmodSync(join(dir, 'real'), 0o755);
writeFileSync(join(dir, 'v.mp4'), 'x');
writeFileSync(join(dir, 'a.wav'), 'x');

const checks = [];
const check = (ok, what) => {
  checks.push(ok);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
};
function door(line, env = {}) {
  rmSync(LOG, { force: true });
  for (const f of ['o.mp4', 'o.mov', 's.mp4']) if (!env.keep) rmSync(join(dir, f), { force: true });
  const r = spawnSync('sh', ['-c', `${SH} "${DOOR}" ${line}`], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, LOG, INKVIDEO_WEBCODECS: join(dir, 'iv'), FFMPEG_REAL: join(dir, 'real'), ...env },
  });
  const log = existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n') : [];
  return { code: r.status, out: r.stdout, err: r.stderr.trim(), log, last: log.at(-1) || '' };
}
const H = '-nostdin -y -hide_banner -loglevel error'; // inkmedia.py run()
const SCALE = '-vf scale=w=1280:h=1280:force_original_aspect_ratio=decrease:force_divisible_by=2';

// [what, line, env, wanted last call]
const table = [
  [
    'Hub Make smaller 720p (2M)',
    `${H} -i v.mp4 -c:v libx264 -preset veryfast -b:v 2M ${SCALE} -c:a aac -b:a 128k s.mp4`,
    {},
    'IV transcode v.mp4 s.mp4 --codec h264 --bitrate 2000000 --fit 1280x1280',
  ],
  [
    'Hub Make smaller same size (4M)',
    `${H} -i v.mp4 -c:v libx264 -preset veryfast -b:v 4M -c:a aac -b:a 128k s.mp4`,
    {},
    'IV transcode v.mp4 s.mp4 --codec h264 --bitrate 4000000',
  ],
  [
    'plain scale, -2 keeps the aspect',
    '-i v.mp4 -vf scale=1280:-2 o.mp4',
    {},
    'IV transcode v.mp4 o.mp4 --codec h264 -s 1280x-1',
  ],
  [
    'HEVC into .mov, 2.5M',
    '-y -i v.mp4 -c:v libx265 -b:v 2.5M o.mov',
    {},
    'IV transcode v.mp4 o.mov --codec hevc --bitrate 2500000',
  ],
  [
    '-an: no sound, no audio check',
    '-i v.mp4 -c:v h264 -an o.mp4',
    {},
    'IV transcode v.mp4 o.mp4 --codec h264 --no-audio',
  ],
  [
    'input audio Opus, -c:a copy: copied',
    '-i v.mp4 -c:v libx264 -c:a copy o.mp4',
    { AUDIO: 'Opus' },
    'IV transcode v.mp4 o.mp4 --codec h264',
  ],
  ['no audio track at all', '-i v.mp4 -c:v libx264 o.mp4', { AUDIO: 'none' }, 'IV transcode v.mp4 o.mp4 --codec h264'],
  // the real ffmpeg, unchanged
  [
    'Hub rotate (transpose filter)',
    `${H} -i v.mp4 -vf transpose=1 -c:v libx264 -preset veryfast -b:v 6M -c:a copy o.mp4`,
    {},
    'REAL',
  ],
  ['Hub GIF (-t, fps filter)', `${H} -i v.mp4 -t 15 -vf fps=10,scale=480:-1 o.gif`, {}, 'REAL'],
  ['Hub no sound (-c:v copy)', `${H} -i v.mp4 -an -c:v copy o.mp4`, {}, 'REAL'],
  ['inkfinder wav -> mp3', '-nostdin -hide_banner -loglevel error -i a.wav a.mp3', {}, 'REAL'],
  ['output to a pipe (-)', '-i v.mp4 -c:v libx264 -f mp4 -', {}, 'REAL'],
  ['decode only stays ffmpeg by default', '-v error -i v.mp4 -an -f null -', {}, 'REAL'],
  [
    'opt-in H.264 decode-only null output',
    '-nostdin -hide_banner -v error -i v.mp4 -an -stats -f null -',
    { INKVIDEO_DECODE: '1' },
    'IV decode v.mp4',
  ],
  [
    'non-H.264/HEVC decode is rejected',
    '-v error -i v.mp4 -an -f null -',
    { INKVIDEO_DECODE: '1', VIDEO: 'vp09.00.10.08' },
    'REAL',
  ],
  ['decode with -ss is rejected', '-ss 2 -i v.mp4 -an -f null -', { INKVIDEO_DECODE: '1' }, 'REAL'],
  ['decode without -an is rejected', '-i v.mp4 -f null -', { INKVIDEO_DECODE: '1' }, 'REAL'],
  ['decode with a second input is rejected', '-i v.mp4 -i a.wav -an -f null -', { INKVIDEO_DECODE: '1' }, 'REAL'],
  [
    'decode with a video filter is rejected',
    '-i v.mp4 -an -vf scale=320:240 -f null -',
    { INKVIDEO_DECODE: '1' },
    'REAL',
  ],
  ['Y4M output is rejected', '-i v.mp4 -an -f yuv4mpegpipe -', { INKVIDEO_DECODE: '1' }, 'REAL'],
  [
    'INKVIDEO=0 disables opt-in decode',
    '-i v.mp4 -an -f null -',
    { INKVIDEO: '0', INKVIDEO_DECODE: '1' },
    'REAL',
  ],
  ['output pipe:1', '-i v.mp4 -c:v libx264 pipe:1', {}, 'REAL'],
  ['-ss', '-ss 5 -i v.mp4 -c:v libx264 o.mp4', {}, 'REAL'],
  ['two inputs', '-i v.mp4 -i a.wav -c:v libx264 o.mp4', {}, 'REAL'],
  ['-crf', '-i v.mp4 -c:v libx264 -crf 23 o.mp4', {}, 'REAL'],
  ['scale with an expression', '-i v.mp4 -vf scale=iw/2:-2 o.mp4', {}, 'REAL'],
  ['input audio Opus asked as AAC', '-i v.mp4 -c:v libx264 -c:a aac o.mp4', { AUDIO: 'Opus' }, 'REAL'],
  ['input not a file', '-i nothing.mp4 -c:v libx264 o.mp4', {}, 'REAL'],
  ['INKVIDEO=0', `${H} -i v.mp4 -c:v libx264 -b:v 2M s.mp4`, { INKVIDEO: '0' }, 'REAL'],
  ['no WebCodecs here (exit 69)', `${H} -i v.mp4 -c:v libx264 -b:v 2M s.mp4`, { NOWC: '1' }, 'REAL'],
];
for (const [what, line, env, want] of table) {
  const r = door(line, env);
  const okCall = want === 'REAL' ? r.last === `REAL ${line}`.replace(/\s+/g, ' ') : r.last === want;
  check(
    okCall && r.out === '' && r.code === 0,
    `${what}: ${r.last || 'nothing called'}${r.out ? ' (stdout: ' + r.out.trim() + ')' : ''}`,
  );
}

// the output: whole on success, never half on failure; one line on stderr
let r = door(`${H} -i v.mp4 -c:v libx264 -b:v 2M ${SCALE} s.mp4`);
check(
  readFileSync(join(dir, 's.mp4'), 'utf8') === 'whole\n' &&
    r.err.split('\n').length === 1 &&
    !/hardware/.test(r.err),
  `success: the file is inkvideo's, stderr one line (${r.err})`,
);
r = door(`-loglevel quiet -i v.mp4 -c:v libx264 o.mp4`);
check(r.err === '' && r.last.startsWith('IV transcode'), '-loglevel quiet: nothing on stderr');
r = door(`${H} -i v.mp4 -c:v libx264 -b:v 2M s.mp4`, { FAIL: '1' });
check(
  !existsSync(join(dir, 's.mp4')) &&
    r.last.startsWith('REAL ') &&
    /inkvideo failed \(VideoEncoder: closed\)/.test(r.err),
  `inkvideo fails after writing: half file removed, then the real ffmpeg (${r.log.length} calls; ${r.err.split('\n').at(-1)})`,
);
writeFileSync(join(dir, 'o.mp4'), 'old');
r = door('-i v.mp4 -c:v libx264 o.mp4', { keep: 1 });
check(
  r.last.startsWith('REAL ') && readFileSync(join(dir, 'o.mp4'), 'utf8') === 'old',
  'output exists, no -y: the real ffmpeg decides (file kept)',
);
r = door('-y -i v.mp4 -c:v libx264 o.mp4', { keep: 1 });
check(
  r.last.startsWith('IV transcode') && readFileSync(join(dir, 'o.mp4'), 'utf8') === 'whole\n',
  'output exists, -y: overwritten by inkvideo',
);
r = door('-i v.mp4 -c:v libx264 o.mp4', { FFMPEG_REAL: join(dir, 'none'), NOWC: '1' });
check(r.code === 127 && /not installed/.test(r.err), `no WebCodecs and no ffmpeg: exit ${r.code}, "${r.err}"`);
r = door('-i v.mp4 -c:v libx264 o.mp4', { FFMPEG_REAL: join(dir, 'none') });
check(r.code === 0 && r.last.startsWith('IV transcode'), 'ffmpeg not installed: the simple job still runs (inkvideo)');

writeFileSync(join(dir, 'v space.mp4'), 'x');
const fallback = "-nostdin -hide_banner -v error -i 'v space.mp4' -an -f null -";
r = door(fallback, { INKVIDEO_DECODE: '1', FAIL_DECODE: '1', REAL_IO: '1', REAL_RC: '23' });
check(
  r.code === 23 &&
    r.out === 'real-stdout\n' &&
    r.err === 'real-stderr' &&
    r.log.filter((line) => line.startsWith('REAL ')).length === 1 &&
    r.log.slice(3).join('\n') === [
      'ARG<-nostdin>',
      'ARG<-hide_banner>',
      'ARG<-v>',
      'ARG<error>',
      'ARG<-i>',
      'ARG<v space.mp4>',
      'ARG<-an>',
      'ARG<-f>',
      'ARG<null>',
      'ARG<->',
    ].join('\n'),
  `WebCodecs failure falls back once with original args, stdout, stderr and status (${r.code})`,
);

rmSync(dir, { recursive: true, force: true });
const ok = checks.filter(Boolean).length;
console.log('=== SUMMARY ===');
console.log(`${ok === checks.length ? 'OK' : 'FAIL'} ffmpeg-door: ${ok}/${checks.length} checks`);
process.exit(ok === checks.length ? 0 : 1);
