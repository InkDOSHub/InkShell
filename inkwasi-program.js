// A running program of inkwasi.js: its Linux processes, its calls, its Worker and how it ends.
import { profEnd, profOfWorker } from './inkwasi-prof.js?v=1';
import { parkSpare, reusable, runKid, runShared, unpark } from './inkwasi-run.js?v=17';
import { runViaServiceWorker } from './inkwasi-sw.js?v=6';

/** A program: its main process and the forks it drives. */
export class Program {
  constructor(srv, { pid, base, info }, link) {
    this.srv = srv;
    this.pid = pid;
    this.links = new Map([[pid, link]]);
    this.kidWait = new Map();
    this.base = base;
    this.info = info;
    this.ended = false;
    this.runner = null;
    this.wake = null; // ends the wait for the next call (inkwasi-run.js)
    this.calls = 0;
    this.closes = 0; // CALL-LESS: closes that came as messages
    this.exited = false;
    this.tries = 0;
    this.t0 = performance.now();
    this.msgs = 0;
    this.step = 'hello';
  }
  kid(pid) {
    const l = this.links.get(pid);
    if (l) return Promise.resolve(l);
    return new Promise((res) => {
      const t = setTimeout(() => {
        this.kidWait.delete(pid);
        res(null);
      }, 15000);
      this.kidWait.set(pid, (l2) => {
        clearTimeout(t);
        res(l2);
      });
    });
  }
  addKid(pid, link) {
    this.links.set(pid, link);
    this.srv.byPid.set(pid, this);
    const w = this.kidWait.get(pid);
    if (w) {
      this.kidWait.delete(pid);
      w(link);
    }
  }
  /** One call of process `to` (this program or a fork of it) -> { r, out } or { gone: true }. */
  async request(to, nr, a, data, outLen) {
    if (to === this.pid) this.calls++;
    const pf = this.pf,
      c0 = pf ? performance.now() : 0;
    if (pf && to === this.pid && this.calls === 1) pf.first = c0;
    if (pf && nr === 231) pf.exit = c0;
    if (nr === 231) {
      if (to === this.pid) this.exited = true;
      const l = this.links.get(to);
      if (l) l.call(231, a, null, 0);
      return { r: 0, out: null };
    } // exit_group: no answer comes
    const link = to === this.pid ? this.links.get(to) : await this.kid(to);
    if (!link) return { gone: true };
    const rep = await link.call(nr, a, data, outLen);
    if (pf) {
      const ms = performance.now() - c0;
      pf.cn++;
      pf.cms += ms;
      if (pf.nr) {
        const o = pf.nr[nr] || (pf.nr[nr] = [0, 0, 0]);
        o[0]++;
        o[1] += ms;
        if (ms > 1) o[2] += ms;
      }
    } // STEPPROF-SPLIT: per call kind: count, ms, ms of the calls over 1 ms
    if (rep.closed) return nr === 59 && to !== this.pid ? { r: 0, out: null } : { gone: true }; // execve worked: the stub became the program
    return rep;
  }
  /** CALL-LESS: closes a Linux fd of the program; no answer goes back. */
  closeFd(fd) {
    this.closes++;
    this.links.get(this.pid)?.call(3, [fd], null, 0);
  }
  argv0() {
    return new TextDecoder().decode(this.info).split('\0')[1] || '?';
  }
  name() {
    return this.argv0().split('/').pop();
  }
  end() {
    if (this.ended) return;
    this.ended = true;
    this.wake?.();
    if (this.pf) profEnd(this.srv, this.pf, this.calls, this.hio, this);
    // DASH-SPAWN: a pid may already be a new program's (a fork that ran execve)
    for (const p of this.links.keys()) if (this.srv.byPid.get(p) === this) this.srv.byPid.delete(p);
    this.srv.programs.delete(this);
    this.srv.stats.running = this.srv.programs.size;
    const w = this.runner;
    this.runner = null;
    if (!w) return;
    // WORKER-REUSE: a program that called exit_group ends here (its stub's connection closed) just BEFORE its Worker posts
    // "done"; that Worker goes back to srv.idle when "done" comes (onMessage), not killed: the next program skips a Worker start
    if (this.exited && w.prog === this && !this.srv.closed) {
      this.last = w;
      setTimeout(() => {
        if (w.prog === this) {
          w.prog = null;
          try {
            w.terminate();
          } catch {}
        }
      }, 5000);
      return;
    }
    try {
      w.terminate();
    } catch {} // killed (Ctrl-C) or its machine went away: mid computation too
  }
  /** A line on the program's stderr, through the buffer of its stub. */
  print(line) {
    const b = new TextEncoder().encode(line + '\n');
    return this.request(this.pid, 1, [2, this.base, b.length], b, 0);
  }
  /** Ends a program that cannot run: a message, then its exit code. */
  async fail(msg, code) {
    await this.print(msg);
    await this.request(this.pid, 231, [code]);
    this.end();
  }
  /** Starts the program in a Worker; again when a Worker did not start (see lost). */
  async launch() {
    if (this.ended) return;
    this.step = 'launch';
    if (this.pf && !this.pf.launch) this.pf.launch = performance.now();
    // INKWASI-FAIL: a Worker or its call buffer refused (no memory): the stub still waits for a call, so tell it and end it
    try {
      if (this.srv.shared) await runShared(this, this.start, this.srv);
      else if (this.start.x86)
        await this.fail('x86run: this page has no SharedArrayBuffer (cross-origin isolation)', 126);
      else runViaServiceWorker(this, this.start, this.srv);
    } catch (err) {
      this.srv.log && this.srv.log('launch: ' + err);
      if (!this.ended) await this.fail('inkwasi: could not start this program: ' + ((err && err.message) || err), 126);
    }
  }
  /** A message of the program's Worker. */
  onMessage(m) {
    this.msgs++;
    this.lastMsg = m && m.type;
    if (!m) return;
    if (m.type === 'prof') profOfWorker(this.srv, this, m);
    if (m.type === 'fork') return void runKid(this, m, this.srv); // X86-M5: a fork of an x86 program
    if (m.type !== 'done') return;
    if (this.ended) this.doneLate(m);
    else if (this.exited) this.done(m);
    else this.lost(m);
  }
  /** The program ended by itself: its Worker can run the next one. */
  done(m) {
    const w = this.runner;
    if (w) {
      this.runner = null;
      this.freeWorker(w, m);
    }
    this.end();
  }
  /** WORKER-REUSE: the same, when Linux closed the connection first (see end). */
  doneLate(m) {
    const w = this.last;
    this.last = null;
    if (w && w.prog === this) this.freeWorker(w, m);
  }
  /** WORKER-END: a Worker that is not used again stops now, not in the 5 s of end(): short programs in a row left up to 30 such
   *  Workers waiting, with 8 memories each, and in Chromium the next program found no room (14 of 20 times 300 programs). */
  freeWorker(w, m) {
    w.prog = null;
    if (reusable(this.srv, w, m.dead)) {
      this.srv.idle.push(w);
      parkSpare(this.srv, w, this.start); // WASM-SPARE (inkwasi-run.js)
    } else
      try {
        w.terminate();
      } catch {}
  }
  /** Item M19: the Worker died (or ended) without exit_group: the stub would wait for a call forever. */
  lost(m) {
    const { srv, runner: w } = this;
    srv.stats.lost = (srv.stats.lost || 0) + 1;
    unpark(srv, srv.spareW); // WASM-SPARE: a program that did not start (no room?) gets the spare's memory back
    srv.log &&
      srv.log(
        `${this.argv0()}: Worker ended without exit ` +
          `(${m.dead ? 'error: ' : 'code ' + m.code + ' '}${m.why || ''}) after ${this.calls} calls, try ${this.tries + 1}`,
      );
    if (w) {
      try {
        w.terminate();
      } catch {}
      w.prog = null;
      this.runner = null;
    }
    // never ran: start it again. CATUP-RETRY (catup-page [CI-WebKit], 3 of 30 red): right after a catalog upgrade (a 9 MB fetch +
    // compile) WebKit refuses module Workers for a moment ("Importing a module script failed"); 50/100 ms retries all fell in that
    // moment, so the waits grow: 200 ms, 800 ms, 2 s (3 retries)
    const never = (m.dead || m.code === -1) && !this.calls && !srv.closed;
    if (never && this.tries < 3) {
      this.tries++;
      srv.stats.restarts = (srv.stats.restarts || 0) + 1;
      srv.opts.onLost?.();
      setTimeout(() => this.launch(), [200, 800, 2000][this.tries - 1]);
      return;
    }
    // said aloud: in a pipeline nobody sees the exit code, and an empty answer looks like a right one
    if (never) {
      srv.stats.gaveUp = (srv.stats.gaveUp || 0) + 1;
      srv.opts.onLost?.();
      this.fail(`inkwasi: the browser did not start this program (${m.why || 'no reason given'})`, 134);
      return;
    }
    this.request(this.pid, 231, [m.code || 134]);
    this.end();
  }
}
