// ?wasiprof=1 and =2, measuring only: how long the parts of a program's run take (Linux, start, calls, end).

/** The times of a program whose connection came at t0. */
export const profStart = (srv, t0) => ({
  nr: srv.opts.profLog ? {} : null,
  t0,
  gap: srv.pfLast ? t0 - srv.pfLast : 0,
  hello: performance.now() - t0,
  launch: 0,
  first: 0,
  exit: 0,
  cn: 0,
  cms: 0,
  comp: 0,
});

/** What a program's Worker measured itself (a "prof" message). */
export function profOfWorker(srv, prog, m) {
  if (m.io && srv.opts.profOut) {
    const W = srv.pfW || (srv.pfW = { hw: 0, hwn: 0 });
    W.hw += m.io.hw || 0;
    W.hwn += m.io.hwn || 0;
  }
  if (!srv.log) return;
  srv.log(`${prog.argv0()}: ${m.marks}`);
  if (m.io) srv.log(`${prog.argv0()}: IO ${JSON.stringify({ ...m.io, host: prog.hio || null })}`);
}

/** WASI-PROF: adds one program's phases; every 20 programs prints the averages (ms) on the terminal. */
export function profEnd(srv, pf, calls, hio, prog) {
  const now = performance.now(),
    a = srv.pfAcc || (srv.pfAcc = { n: 0, gap: 0, hello: 0, start: 0, run: 0, end: 0, calls: 0, cn: 0, cms: 0 });
  if (!pf.launch || !pf.first || !pf.exit) {
    srv.pfLast = now;
    return;
  } // killed or failed: not a normal run
  // STEPPROF (?wasiprof=2): one record per program for unkernel.js, which sums them per realbench step
  if (srv.opts.profLog) {
    srv.opts.profLog.push({
      name: prog ? prog.argv0().split('/').pop() : '?',
      t0: pf.t0,
      first: pf.first,
      exit: pf.exit,
      end: now,
      calls,
      cn: pf.cn,
      cms: pf.cms,
      comp: pf.comp || 0,
      nr: pf.nr || null,
    });
    if (srv.opts.profLog.length > 20000) srv.opts.profLog.splice(0, 10000);
  }
  if (!srv.opts.profOut) return;
  a.n++;
  a.gap += pf.gap;
  a.hello += pf.hello;
  a.start += pf.first - pf.launch;
  a.run += pf.exit - pf.first;
  a.end += now - pf.exit;
  a.calls += calls;
  a.cn += pf.cn;
  a.cms += pf.cms;
  srv.pfLast = now;
  if (hio)
    for (const nr in hio.ops) {
      const o = hio.ops[nr];
      a.wk = (a.wk || 0) + o.wake;
      a.wkn = (a.wkn || 0) + o.n;
      (a.nr || (a.nr = {}))[nr] = ((a.nr || {})[nr] || 0) + o.n;
    }
  if (a.n < 20) return;
  const f = (x) => (x / a.n).toFixed(1);
  const W = srv.pfW || {},
    top = Object.entries(a.nr || {})
      .sort((x, y) => y[1] - x[1])
      .slice(0, 8)
      .map(([k, v]) => k + 'x' + (v / a.n).toFixed(1))
      .join(' ');
  srv.opts.profOut(
    `wasiprof ${srv.shared ? 'SharedArrayBuffer' : 'service-worker'} path (isolated ` +
      `${typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated ? 'yes' : 'no'}), wake per call: ` +
      `Worker->page ${a.wkn ? (a.wk / a.wkn).toFixed(2) : '?'} ms, page->Worker ` +
      `${W.hwn ? (W.hw / W.hwn).toFixed(2) : '?'} ms | calls per program (x86 nr x count): ${top}`,
  );
  srv.pfW = null;
  srv.opts.profOut(
    `wasiprof ${a.n} programs, average ms: before ${f(a.gap)} (Linux: shell, fork, exec, connect) | hello ` +
      `${f(a.hello)} | start ${f(a.start)} (Worker, instantiate) | run ${f(a.run)} ` +
      `(${(a.calls / a.n).toFixed(1)} calls, ${(a.cn ? a.cms / a.cn : 0).toFixed(2)} ms each over the bridge) | end ${f(a.end)}`,
  );
  srv.pfAcc = null;
}
