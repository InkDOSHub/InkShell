// What: X86-WINE-PROC step 2a (run-node, X86_MEM=wine only): the Worker threads behind os/proc2.mjs. role 'super' is
// the one Worker that starts every other process (made at the first fork, so a process outlives the one that made
// it, as on Linux); role 'proc' is one guest process: a forked copy or a program started by execve from a vfork child.
// Next: os/proc2.mjs (the calls), core.mjs run() (the CPU), os/nodehost.mjs (host files).
// MIT, clean room: written from the Node worker_threads documentation and the Linux man pages fork(2), execve(2).

import { writeSync } from 'node:fs';
import { MessageChannel, Worker, workerData } from 'node:worker_threads';
import { loadElf, makeMachine, run, resetCaches } from '../core.mjs';
import { WINE } from '../cpu/mem2.mjs?v=1';
import { host } from './nodehost.mjs?v=1';
import { attachChild, deserFds, procExit, procWatch, restoreSnap, runProc, useLinks } from './proc2.mjs?v=1';

const W = workerData;

if (W.role === 'super') {
  // start each process asked for; end once the first process is done and no process is left
  let live = 0,
    done = false;
  const maybeEnd = () => {
    if (done && !live) setTimeout(() => done && !live && process.exit(0), 50);
  };
  const start = (init) => {
    const ch = new MessageChannel();
    ch.port1.on('message', onMsg);
    ch.port1.unref();
    const tr = init.snap ? [init.snap.cpu.buffer, ...init.snap.parts.map((p) => p.bytes.buffer)] : [];
    const w = new Worker(new URL(import.meta.url), {
      workerData: { role: 'proc', T: W.T, init, port: ch.port2 },
      transferList: [ch.port2, ...tr],
      execArgv: [],
    });
    live++;
    w.on('error', (e) => writeSync(2, `x86run: process ${init.pid}: ${e && e.message}\n`));
    w.on('exit', () => {
      live--;
      ch.port1.close();
      maybeEnd();
    });
  };
  function onMsg(msg) {
    if (msg.type === 'start') start(msg.init);
    else if (msg.type === 'done') {
      done = true;
      maybeEnd();
    }
  }
  (await import('node:worker_threads')).parentPort.on('message', onMsg);
} else {
  const I = W.init,
    t0 = performance.now();
  W.port.unref();
  const m = makeMachine(host, WINE);
  Object.assign(m, {
    proc: { T: W.T, slot: I.slot, port: W.port },
    pid: I.pid,
    pgid: I.pgid,
    cwd: I.cwd,
    umask: I.umask,
    exe: I.exe,
    sigact: I.sigact,
    sigmask: I.sigmask,
    files: new Map(I.files),
    fds: deserFds(I.fds),
  });
  if (I.files.some(([, v]) => v && v.link)) useLinks(m);
  if (process.env.SYSLOG) m.syslog = (s) => writeSync(2, `[${m.pid}] ${s}\n`);
  attachChild(m); // the calls go to os/proc2.mjs first
  resetCaches();
  if (I.kind === 'fork') restoreSnap(m, I.snap, I.child);
  else {
    m.exe = I.exec.path;
    loadElf(m, I.exec.bytes, I.exec.argv, I.exec.envp, I.exec.interp);
  }
  let cur = m;
  const opts = {
    mode: process.env.MODE || 'jit',
    hot: +(process.env.HOT || 50),
    jitOps: process.env.JITOPS || 'all',
    log: (s) => process.env.LOG && writeSync(2, s + '\n'),
    watch: procWatch(() => cur, null),
  };
  const r = runProc(m, run, opts, (x) => (cur = x));
  if (r.err) writeSync(2, `ERROR ${r.err.message}\n`);
  const status = procExit(r.m, r.err);
  if (process.env.PROCLOG)
    writeSync(
      2,
      'PROC ' +
        JSON.stringify({
          pid: r.m.pid,
          kind: I.kind,
          exe: r.m.exe,
          status,
          ms: Math.round(performance.now() - t0),
          icount: r.m.icount,
          rssMB: Math.round(process.memoryUsage.rss() / 1048576),
          ...(r.m.forkStats ? { forks: r.m.forkStats } : {}),
        }) +
        '\n',
    );
}
