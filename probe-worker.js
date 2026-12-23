// What: fills memory step by step, to find how much this tab may take.
// Never: run without the person asking (it can close the tab), or on the page's thread.
/* Memory room probe (Settings > Test memory, "up to the limit"): grows a WebAssembly memory 128 MB at a time, filled
   with random data (iOS compresses empty pages), and posts each step; if the tab is closed, the last step the page
   saved is this device's limit. Moved out of worker.js (the old x86 engine) by item X86-OUT. MIT, part of InkShell. */
'use strict';
self.onmessage = (e) => {
  if (e.data && e.data.type === 'calibrate') (e.data.mode === 'chunks' ? chunks : calibrate)(e.data.maxMb);
};
/* ROOM-LAB2 (owner 16/12): the same room in separate 128 MB blocks instead of one growing WebAssembly memory. The lab gave
   768 MB or 1792-1920 MB on the same iPhone, on a blank page too: if one Memory has no room to grow in place, the browser
   may copy it (old + new at once), so the tab dies near half the real room. Blocks never move: the room without that copy. */
async function chunks(maxMb) {
  const step = 128,
    cap = Math.max(256, Math.min(4096, +maxMb || 4096)),
    keep = [];
  let mb = 1,
    seed = 2463534242;
  while (mb + step <= (cap < 4096 ? cap + 1 : 4096)) {
    let u32;
    try {
      u32 = new Uint32Array(step * 262144);
    } catch (e) {
      postMessage({ type: 'calib', mb, done: true });
      return;
    }
    for (let i = 0; i < u32.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      u32[i] = seed;
    }
    keep.push(u32);
    mb += step;
    postMessage({ type: 'calib', mb });
    await new Promise((r) => setTimeout(r, 50));
  }
  postMessage({ type: 'calib', mb, done: true, capped: cap < 4096 });
}
async function calibrate(maxMb) {
  const step = 128,
    pagesPerStep = step * 16,
    cap = Math.max(256, Math.min(4096, +maxMb || 4096)); // item B2-cal: WebKit sends 512 (no tab kill)
  const m = new WebAssembly.Memory({ initial: 16, maximum: 65536 });
  let mb = 1,
    seed = 2463534242;
  const touch = (fromMb, toMb) => {
    const u32 = new Uint32Array(m.buffer, fromMb * 1048576, (toMb - fromMb) * 262144);
    for (let i = 0; i < u32.length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      u32[i] = seed;
    }
  };
  while (mb + step <= (cap < 4096 ? cap + 1 : 4096)) {
    try {
      m.grow(pagesPerStep);
    } catch (e) {
      postMessage({ type: 'calib', mb, done: true });
      return;
    }
    touch(mb, mb + step);
    mb += step;
    postMessage({ type: 'calib', mb });
    await new Promise((r) => setTimeout(r, 50));
  }
  postMessage({ type: 'calib', mb, done: true, capped: cap < 4096 });
}
