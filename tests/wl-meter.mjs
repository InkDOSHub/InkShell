// DEMO-FIX: the numbers under the windows of Linux programs (wl.js) count each window frame once.
//   node tests/wl-meter.mjs
import fs from 'node:fs';
import { meterRow, meterText } from '../wl.js';

const checks = [];
const ok = (name, pass, info) => {
  checks.push(!!pass);
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}: ${info}`);
};

// How the engine counts: a present to a window raises both counters. If an engine update changes this, the meter must change too
const engine = fs.readFileSync('vendor/unkernel/_chunks/core.mjs', 'utf8');
const total = engine.indexOf('c.stats.presents++'),
  external = engine.indexOf('c.stats.externalPresents++');
const between = engine.slice(total, external);
const together = total > 0 && external > total && !/^\t(async )?function /m.test(between);
ok('the engine counts a window frame in both counters', together, `${between.length} characters apart`);

const zero = {
  presents: 0,
  externalPresents: 0,
  draws: 0,
  messages: 0,
  submits: 0,
  bytesWritten: 0,
  encodeMs: 0,
  parseMs: 0,
};
const windows = {
  presents: 60,
  externalPresents: 60,
  draws: 7320,
  messages: 600,
  submits: 60,
  bytesWritten: 60 * 74 * 1024,
  encodeMs: 180,
  parseMs: 60,
};
const m = meterRow(windows, zero, 2);
ok('60 window frames in 2 s are 30 fps', m.fps === 30, `${m.fps} fps`);
const perFrame = [m.drawsPerFrame, m.msgsPerFrame, m.kbPerFrame].join();
ok('per frame: 122 draws, 10 messages, 74 KB', perFrame === '122,10,74', perFrame);
ok('page work per second', m.encodeMsPerS === 90 && m.parseMsPerS === 30, `${m.encodeMsPerS} + ${m.parseMsPerS} ms`);
const text = 'vk 30 fps · 10 msgs/frame · 1 submits · 122 draws\n74 KB in, 0 KB out /frame · page work 120 ms/s';
ok('the text', meterText(m) === text, JSON.stringify(meterText(m)));
ok('nothing drawn, no text', meterText(meterRow(windows, windows, 1)) === '', 'empty');

const good = checks.filter(Boolean).length;
console.log(
  `=== SUMMARY ===\nwl-meter: ${good}/${checks.length} checks\nRESULT ${good === checks.length ? 'OK' : 'FAIL'}`,
);
process.exit(good === checks.length ? 0 : 1);
