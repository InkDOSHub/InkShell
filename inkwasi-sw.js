// The way of inkwasi.js on a page that cannot share memory with Workers: the calls come through the service worker (sw.js).
import { pack, unpack } from './wasi.js?v=64';

/** Runs `prog` in wasi-worker.js, its calls through the service worker to this host's BroadcastChannel (pages that are not isolated). */
export function runViaServiceWorker(prog, start, srv) {
  const w = new Worker(srv.opts.wasiWorkerUrl || 'wasi-worker.js?v=138', { type: 'module' });
  prog.runner = w;
  w.onmessage = (e) => prog.onMessage(e.data);
  w.onerror = (e) => {
    if (e && e.preventDefault) e.preventDefault();
    prog.onMessage({ type: 'done', code: 134, dead: true, why: (e && (e.message || e.filename)) || 'error' });
  };
  w.postMessage({
    pid: prog.pid,
    sid: srv.opts.sid,
    info: prog.info,
    bytes: start.bytes || null,
    key: start.key,
    module: start.module,
    base: start.base,
    size: start.size,
    slots: [[start.key, start.slot]],
    spawn: 1,
  });
}

/** The service worker's requests ({op:"call"|"wait", pid, nr, a, outLen} + data) -> answers, as worker.js gives them. */
export function listenServiceWorker(srv) {
  const bc = new BroadcastChannel('inkshell-wasi-' + srv.opts.sid),
    inflight = new Map(),
    last = new Map();
  const reply = (id, h, data) => {
    const b = pack(h, data);
    bc.postMessage({ id, body: b.buffer }, [b.buffer]);
  };
  const answer = (id, res) => {
    if (res.gone) reply(id, { gone: 1 });
    else reply(id, { r: res.r }, res.out);
  };
  bc.onmessage = async (e) => {
    const { id, body } = e.data,
      { h, out } = unpack(new Uint8Array(body));
    // DASH-SPAWN: a call to a fork right after fork (chdir, dup2) can come before the fork's own connection: the program
    // that forked it (h.by) waits for it (Program.kid, as the SharedArrayBuffer path does), not an immediate "gone"
    const prog = srv.byPid.get(h.pid) || (h.by ? srv.byPid.get(h.by) : undefined);
    if (h.op === 'call') {
      if (!prog) {
        last.delete(h.pid);
        reply(id, { gone: 1 });
        return;
      }
      // item M19: the Worker sends a call again when its request failed; the same seq is the same call (not made twice)
      const l = last.get(h.pid),
        f0 = inflight.get(h.pid);
      if (h.seq && l && l.seq === h.seq) {
        answer(id, l.res);
        return;
      }
      if (!(h.seq && f0 && f0.seq === h.seq))
        inflight.set(h.pid, {
          seq: h.seq,
          p: prog.request(h.pid, h.nr, h.a || [], out.length ? out : null, h.outLen || 0),
        });
    }
    const f = inflight.get(h.pid);
    if (!f) {
      reply(id, { gone: 1 });
      return;
    }
    let timer;
    const res = await Promise.race([
      f.p,
      new Promise((r) => {
        timer = setTimeout(() => r(null), 12000);
      }),
    ]);
    clearTimeout(timer); // REPLY-MEM: a timer left running kept the answer (up to 2 MB) in memory for 12 s
    if (!res) {
      reply(id, { pending: 1 });
      return;
    }
    if (inflight.get(h.pid) === f) inflight.delete(h.pid);
    if (f.seq) {
      last.delete(h.pid);
      last.set(h.pid, { seq: f.seq, res });
      while (last.size > 64) last.delete(last.keys().next().value);
    }
    answer(id, res);
  };
  return bc;
}
