// Makes the small videos of tests/video-files.mjs and expected.json, which says what ffprobe reads in each of them: the
// test compares inkvideo.js with that, not with itself. Only needed to change the samples.
// node tests/video-samples/make.mjs   (needs ffmpeg with libx264, libx265, libvpx-vp9 and libaom-av1)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
const run = (tool, line) => execFileSync(tool, line.split(' '), { encoding: 'utf8', maxBuffer: 1 << 26 });
const ffmpeg = (line) => run('ffmpeg', `-v error -y ${line}`);
const picture = '-f lavfi -i testsrc2=size=64x64:rate=10:duration=1.2';
const sound = '-f lavfi -i sine=frequency=440:duration=1.2:sample_rate=22050';
const plain = '-pix_fmt yuv420p -flags:v +bitexact -fflags +bitexact';

ffmpeg(
  `${picture} ${sound} -c:v libx264 -g 6 -bf 2 -crf 40 -c:a aac -b:a 16k -flags:a +bitexact ${plain} h264-aac.mp4`,
);
ffmpeg('-i h264-aac.mp4 -c copy -movflags +faststart -fflags +bitexact h264-aac.mov');
ffmpeg(`${picture} -c:v libx265 -x265-params log-level=error:keyint=6:info=0 -crf 40 -tag:v hvc1 ${plain} hevc.mp4`);
ffmpeg(`${picture} -c:v libvpx-vp9 -g 6 -crf 50 -b:v 0 ${plain} vp9.mp4`);
ffmpeg(`${picture} -c:v libaom-av1 -cpu-used 8 -g 6 -crf 55 -b:v 0 ${plain} av1.mp4`);
ffmpeg('-i h264-aac.mp4 -an -c copy raw.h264');
ffmpeg('-i hevc.mp4 -c copy raw.h265');

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
/** A packet of a raw stream as inkvideo.js gives it to the decoder: every start code is 00 00 00 01, no zeros at the end. */
const longStartCodes = (bytes) => {
  const text = bytes.toString('latin1').replace(/\0+$/, '');
  return Buffer.from(text.replace(/\0*\0\0\x01/g, '\0\0\0\x01'), 'latin1');
};

function packets(file, stream) {
  const raw = file.startsWith('raw.');
  const answer = run('ffprobe', `-v error -select_streams ${stream} -show_packets -of json ${file}`);
  const content = readFileSync(file);
  return JSON.parse(answer).packets.map((packet) => {
    const bytes = content.subarray(+packet.pos, +packet.pos + +packet.size);
    return { key: packet.flags[0] === 'K', pts: packet.pts, sha: sha(raw ? longStartCodes(bytes) : bytes) };
  });
}

const expected = {};
for (const file of ['h264-aac.mp4', 'h264-aac.mov', 'hevc.mp4', 'vp9.mp4', 'av1.mp4', 'raw.h264', 'raw.h265']) {
  const { streams } = JSON.parse(run('ffprobe', `-v error -show_streams -of json ${file}`));
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  expected[file] = {
    codec: video.codec_name,
    profile: video.profile,
    level: video.level,
    width: video.width,
    height: video.height,
    timeScale: +video.time_base.split('/')[1],
    packets: packets(file, 'v'),
    ...(audio ? { audio: { rate: +audio.sample_rate, packets: packets(file, 'a') } } : {}),
  };
}
writeFileSync(
  'expected.json',
  JSON.stringify(expected, null, 1).replace(
    /\{\s+"key": (.*),\s+"pts": (.*),\s+"sha": (.*)\s+\}/g,
    '{ "key": $1, "pts": $2, "sha": $3 }',
  ) + '\n',
);
