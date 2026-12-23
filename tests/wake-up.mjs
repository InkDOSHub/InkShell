// What: the wake-ups of one question and its answer between a program's Worker and whoever answers it, with no Linux behind them.
// Never: start the terminal or write anything to the disk. Used by tests/call-cost.mjs and by the page tests/wake-up.html.

export const WAYS = {
  page: 'the page answers, woken by Atomics (as today)',
  message: 'the page answers, woken by a message',
  worker: 'a Worker answers, woken by Atomics',
};

const worker = (code) => {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const w = new Worker(url);
  w.ready = new Promise((f) => w.addEventListener('message', f, { once: true }));
  return w;
};

// word 0: 1 = question, 2 = answer; word 1: 1 = over
const ASKER = `let c; postMessage('up');
onmessage = (e) => {
  if (!c) { c = new Int32Array(e.data.sab); }
  const { n, message } = e.data, t = performance.now();
  for (let i = 0; i < n; i++) {
    Atomics.store(c, 0, 1);
    if (message) postMessage('?'); else Atomics.notify(c, 0);
    while (Atomics.load(c, 0) !== 2) Atomics.wait(c, 0, 1, 1000);
    Atomics.store(c, 0, 0);
  }
  const ms = performance.now() - t;
  Atomics.store(c, 1, 1); Atomics.store(c, 0, 1); Atomics.notify(c, 0);
  postMessage(ms / n);
};`;

const ANSWERER = `postMessage('up');
onmessage = (e) => {
  const c = new Int32Array(e.data);
  for (;;) {
    const s = Atomics.load(c, 0);
    if (Atomics.load(c, 1)) return;
    if (s !== 1) { Atomics.wait(c, 0, s, 1000); continue; }
    Atomics.store(c, 0, 2); Atomics.notify(c, 0);
  }
};`;

/* ms of one question and its answer, the mean of n */
export async function wakeUp(way, n = 3000) {
  const sab = new SharedArrayBuffer(8),
    ctl = new Int32Array(sab);
  const reply = () => {
    Atomics.store(ctl, 0, 2);
    Atomics.notify(ctl, 0);
  };
  const asker = worker(ASKER),
    other = way === 'worker' ? worker(ANSWERER) : null;
  await asker.ready;
  if (other) {
    await other.ready;
    other.postMessage(sab);
  }
  const mean = new Promise((f) => {
    asker.onmessage = (e) => (e.data === '?' ? reply() : f(e.data));
  });
  asker.postMessage({ sab, n, message: way === 'message' });
  while (way === 'page' && !Atomics.load(ctl, 1)) {
    const s = Atomics.load(ctl, 0);
    if (s === 1) {
      reply();
      continue;
    }
    const r = Atomics.waitAsync(ctl, 0, s, 1000);
    if (r.async) await r.value;
  }
  const ms = await mean;
  asker.terminate();
  other?.terminate();
  return ms;
}
