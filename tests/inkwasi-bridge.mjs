// TIDY-2: the bridge between Linux and the WebAssembly programs (inkwasi.js), without Linux and without a browser: which
// module is sent and when, Linux calls and their answers, forks, Workers used again, started again or stopped, the
// catalog's mirror, the way through the service worker, and what is measured.
//
// Every check goes through serveInkWasi, as the page does, so moving code does not turn it red. inkwasi-fail covers a page
// without memory, reply-mem the memory of answers, and the catalog's tests run real programs in a real Linux.
// node tests/inkwasi-bridge.mjs   (no packages, no browser, takes about a second)
import { createHash } from 'node:crypto';
import { mock } from 'node:test';
import { ascii, EXIT, FakeWorker, Guest, settle, text, TYPE, until, Vsock, wasmFile } from './inkwasi-fakes.mjs';

mock.timers.enable({ apis: ['setTimeout'] }); // waiting costs nothing: later(ms)
globalThis.window = {}; // a page, not Node: the Workers are made with `new Worker`
globalThis.Worker = FakeWorker;
const { serveInkWasi, WORKER_URL } = await import('../inkwasi.js');
const { pack, unpack } = await import('../wasi.js');

const MB = 1 << 20;
const results = [];

/** `run` gives [what came out, what should], compared as JSON. */
async function check(name, run) {
  FakeWorker.made = [];
  FakeWorker.refuse = 0;
  FakeWorker.alone = false;
  globalThis.crossOriginIsolated = true;
  let problem = '';
  try {
    const [got, want] = (await run()).map((value) => JSON.stringify(value));
    if (got !== want) problem = ` -> ${got}\n     want ${want}`;
  } catch (e) {
    problem = ` -> threw ${e.stack}`;
  }
  results.push(!problem);
  console.log(`${problem ? 'FAIL ' : 'OK   '}${name}${problem.slice(0, 1500)}`);
}

async function later(ms) {
  await settle();
  mock.timers.tick(ms);
  await settle();
}

const FILE = { ino: 1, bytes: wasmFile() };
const file = (ino, sections) => ({ ino, bytes: wasmFile(sections) });
let lastPid = 100;

/** A bridge and its guest. start() runs a program up to the moment its Worker has it. */
class Bridge {
  constructor(options = {}) {
    this.vsock = new Vsock();
    this.log = [];
    this.server = serveInkWasi(this.vsock, { log: (line) => this.log.push(line), ...options });
    this.stats = this.server.stats;
  }
  guest(options = {}) {
    return new Guest(this.vsock, { pid: ++lastPid, ...options });
  }
  async start(program = FILE, options = {}) {
    const guest = this.guest(options);
    guest.hello(program);
    const worker = await until(() => this.workerOf(guest), `a Worker for ${guest.pid}`);
    return { guest, worker };
  }
  workerOf(guest) {
    return FakeWorker.made.find((w) => w.start?.pid === guest.pid && !w.ended);
  }
  async run(program = FILE, code = 0, options = {}) {
    const { guest, worker } = await this.start(program, options);
    await worker.exit(code);
    await settle();
    return { guest, worker };
  }
  /** A program that must end without a Worker: what it said and its exit code. */
  async refused(program) {
    const guest = this.guest();
    guest.hello(program);
    await until(() => guest.exit !== null || guest.hungUp, 'the end of the program');
    return [guest.exit, guest.said];
  }
}

// ---- The module ----

async function modules() {
  await check('a program: what its Worker gets', async () => {
    const bridge = new Bridge();
    const { guest, worker } = await bridge.start({ ...FILE, name: 'cat' });
    const { sab, module, info, slot, ...start } = worker.start;
    return [
      [bridge.vsock.port, worker.url, worker.options, text(info), start, sab.byteLength],
      [
        1031,
        String(WORKER_URL),
        { type: 'module' },
        '/bin/cat\0cat\0-x\0\0A=1\0',
        { prof: false, pid: guest.pid, key: 'uk:0:1:8:0:0', bytes: null, base: 4096, size: MB },
        2 * MB + 128,
      ],
    ];
  });
  await check('a module is sent once, and again when the file is another one', async () => {
    const bridge = new Bridge();
    const asked = [];
    for (const program of [FILE, FILE, file(2), { ...FILE, bytes: wasmFile({ a: 'b' }) }, FILE])
      asked.push(...(await bridge.run(program)).guest.asked);
    return [
      [asked, bridge.stats.received, bridge.stats.cached, bridge.stats.programs, bridge.stats.running],
      [[1, 0, 1, 1, 0], 3, 3, 5, 0],
    ];
  });
  await check('two starts of one file at once: it is sent once', async () => {
    const bridge = new Bridge();
    const [a, b] = await Promise.all([bridge.start(), bridge.start()]);
    return [
      [a.guest.asked, b.guest.asked, a.worker.start.module === b.worker.start.module],
      [[1], [0], true],
    ];
  });
  await check('only so many modules are kept, the one not used for longest goes', async () => {
    const bridge = new Bridge({ modules: 2 });
    const asked = [];
    for (const ino of [1, 2, 1, 3, 1, 2]) asked.push(...(await bridge.run(file(ino))).guest.asked);
    return [
      [asked, bridge.stats.cached],
      [[1, 1, 0, 1, 0, 1], 2],
    ];
  });
  await check('frames in any pieces: one byte at a time, or many at once', async () => {
    const bridge = new Bridge();
    const [slow, fast] = [bridge.guest(), bridge.guest()];
    const push = (guest, cut) => {
      const frames = [];
      const { up } = guest;
      guest.up = { enqueue: (bytes) => frames.push(...bytes) };
      guest.hello(FILE);
      guest.sendModule();
      guest.module = null; // it is on its way already
      guest.up = up;
      for (let i = 0; i < frames.length; i += cut) up.enqueue(Uint8Array.from(frames.slice(i, i + cut)));
    };
    push(slow, 1);
    await until(() => bridge.workerOf(slow));
    bridge.server.trim(true); // so the second one is asked too
    push(fast, 1e6);
    await until(() => bridge.workerOf(fast));
    return [
      [slow.asked, fast.asked],
      [[1], [1]],
    ];
  });
  await check(
    'a module that stops half way, or is longer than was said: the program ends, the next start asks again',
    async () => {
      const bridge = new Bridge();
      const ends = [];
      for (const [size, sent] of [
        [8, 5],
        [8, 12],
      ]) {
        const guest = bridge.guest();
        guest.hello({ ino: 1, size, bytes: null });
        await until(() => guest.asked.length);
        guest.send(TYPE.data, new Uint8Array(sent));
        if (sent < size) guest.send(TYPE.end);
        await until(() => guest.hungUp);
        ends.push(bridge.stats.running);
      }
      return [
        [ends, (await bridge.run()).guest.asked, bridge.stats.received],
        [[0, 0], [1], 1],
      ];
    },
  );
  await check('a program written in JS gets its bytes', async () => {
    const program = file(5, { 'inkshell.js': 'inkvideo' });
    const { worker } = await new Bridge().start(program);
    return [worker.start.bytes && [...worker.start.bytes], [...program.bytes]];
  });
  await check('something that is not a program connects: hung up', async () => {
    const bridge = new Bridge();
    const [wrong, orphan, silent] = [bridge.guest(), bridge.guest(), bridge.guest()];
    wrong.send(9, new Uint8Array(8));
    orphan.child(99999);
    silent.hangUp();
    await until(() => wrong.hungUp && orphan.hungUp && silent.hungUp);
    return [bridge.stats.programs, 0];
  });
  await check('16 modules are kept when nothing else is said; port and Worker can be named', async () => {
    const bridge = new Bridge({ port: 7, workerUrl: 'other.js' });
    for (let ino = 1; ino <= 17; ino++) await bridge.run(file(ino));
    const asked = [(await bridge.run(file(17))).guest.asked, (await bridge.run(file(1))).guest.asked];
    return [
      [asked, bridge.stats.cached, bridge.vsock.port, FakeWorker.made[0].url],
      [[[0], [1]], 16, 7, 'other.js'],
    ];
  });
  await check('a program killed while its module is sent does not start', async () => {
    const bridge = new Bridge();
    const guest = bridge.guest();
    guest.hello({ ...FILE, bytes: null, size: 8 });
    await until(() => guest.asked.length);
    guest.module = FILE.bytes;
    guest.sendModule();
    guest.hangUp();
    await until(() => !bridge.stats.running);
    await later(3000);
    return [
      [bridge.workerOf(guest)?.number, guest.exit, (await bridge.run()).guest.exit],
      [undefined, null, 0],
    ];
  });
  await check('a page that can do neither way says so', async () => {
    globalThis.crossOriginIsolated = false;
    return [
      await new Bridge().refused(FILE),
      [
        126,
        'inkwasi: this page cannot run WebAssembly programs (no SharedArrayBuffer and no service worker session)\n',
      ],
    ];
  });
}

// ---- Linux calls ----

async function calls() {
  await check('a call: its numbers and bytes arrive, and the answer comes back', async () => {
    const bridge = new Bridge();
    const { guest, worker } = await bridge.start(FILE, { answer: () => ({ r: -5, out: ascii('answer') }) });
    const answer = await worker.call(17, [3, 4096, 2 ** 40, -1, 1.7], ascii('sent'), 100);
    const [call] = guest.calls;
    return [
      [call.nr, call.a, call.outLen, text(call.data), answer.r, text(answer.out)],
      [17, [3, 4096, 2 ** 40, -1, 1, 0], 100, 'sent', -5, 'answer'],
    ];
  });
  await check('a call without bytes, and one that asks for more than the buffer holds', async () => {
    const { guest, worker } = await new Bridge().start();
    const answers = [await worker.call(39), await worker.call(0, [0], null, 5 * MB)];
    return [
      [answers.map(({ r, out }) => [r, out.length]), guest.calls.map((c) => c.outLen)],
      [
        [
          [0, 0],
          [0, 0],
        ],
        [0, 2 * MB],
      ],
    ];
  });
  await check('closes without an answer go to Linux in order, before the call after them', async () => {
    const { guest, worker } = await new Bridge().start(FILE, { answer: (call) => ({ r: call.nr === 3 ? -9 : 7 }) });
    worker.close(5);
    worker.close(6);
    const { r } = await worker.call(39);
    return [
      [r, guest.calls.map((c) => [c.nr, c.a[0]])],
      [
        7,
        [
          [3, 5],
          [3, 6],
          [39, 0],
        ],
      ],
    ];
  });
  await check('the program is killed in the middle of a call: its Worker stops', async () => {
    const bridge = new Bridge();
    const { guest, worker } = await bridge.start(FILE, { answer: () => null });
    const answer = worker.call(0, [0], null, 10);
    await until(() => guest.calls.length);
    guest.hangUp();
    await answer;
    return [
      [worker.ended, bridge.stats.running, guest.hungUp],
      [true, 0, true],
    ];
  });
}

async function forks() {
  const fork = async (options) => {
    const bridge = new Bridge();
    const { guest, worker } = await bridge.start();
    const child = bridge.guest(options);
    return { bridge, guest, worker, child };
  };
  await check('fork: calls go to the process they are for', async () => {
    const { bridge, guest, worker, child } = await fork({ answer: () => ({ r: 7 }) });
    child.child(guest.pid);
    await settle();
    const answers = [await worker.call(80, [], ascii('/'), 0, child.pid), await worker.call(33)];
    return [
      [answers.map((x) => x.r), child.calls.map((c) => c.nr), guest.calls.map((c) => c.nr), bridge.stats.children],
      [[7, 0], [80], [33], 1],
    ];
  });
  await check('fork: a child of a child, until the child ends', async () => {
    const { bridge, guest, worker, child } = await fork();
    child.child(guest.pid);
    await settle();
    const [early, late] = [bridge.guest({ answer: () => ({ r: 9 }) }), bridge.guest()];
    early.child(child.pid);
    await settle();
    const { r } = await worker.call(39, [], null, 0, early.pid);
    child.hangUp();
    await settle();
    late.child(child.pid);
    await settle();
    return [
      [r, early.hungUp, late.hungUp],
      [9, false, true],
    ];
  });
  await check('a new program with the number of one that is ending stays known', async () => {
    const bridge = new Bridge();
    const old = await bridge.start();
    const next = bridge.guest({ pid: old.guest.pid });
    next.hello(FILE);
    await settle();
    old.guest.hangUp();
    await settle();
    const child = bridge.guest();
    child.child(old.guest.pid);
    await settle();
    return [
      [next.asked, child.hungUp],
      [[0], false],
    ];
  });
  await check('a child of a program that ended is hung up', async () => {
    const bridge = new Bridge();
    const { guest } = await bridge.run();
    const child = bridge.guest();
    child.child(guest.pid);
    await settle();
    return [child.hungUp, true];
  });
  await check('fork: a call that comes before the child waits for it, 15 s at most', async () => {
    const { guest, worker, child } = await fork({ answer: () => ({ r: 7 }) });
    const first = worker.call(80, [], null, 0, child.pid);
    await later(14000);
    child.child(guest.pid);
    const arrived = (await first).r;
    const never = worker.call(80, [], null, 0, 88888);
    await later(15000);
    return [
      [arrived, await never],
      [7, { gone: true }],
    ];
  });
  await check('fork: execve that worked, and a child that ended', async () => {
    const { guest, worker, child } = await fork({ answer: () => null });
    child.child(guest.pid);
    await settle();
    const became = worker.call(59, [], null, 0, child.pid);
    await until(() => child.calls.length);
    child.hangUp(); // the new program closed the connection
    const { r } = await became;
    const after = worker.call(39, [], null, 0, child.pid);
    await later(15000);
    return [
      [r, await after, (await worker.call(39)).r],
      [0, { gone: true }, 0],
    ];
  });
  await check('fork: a child that became a program of its own keeps its number when the fork closes', async () => {
    const { bridge, guest, worker, child } = await fork({ answer: () => null });
    child.child(guest.pid);
    await settle();
    const became = worker.call(59, [], null, 0, child.pid);
    const program = await bridge.start(FILE, { pid: child.pid });
    child.hangUp();
    await became;
    const grandchild = bridge.guest({ answer: () => ({ r: 9 }) });
    grandchild.child(child.pid); // known only if the number still means the new program
    await settle();
    return [(await program.worker.call(80, [], null, 0, grandchild.pid)).r, 9];
  });
}

// ---- Workers ----

async function workers() {
  await check('the Worker of a program that ended runs the next one', async () => {
    const bridge = new Bridge();
    const first = await bridge.run();
    const { exit } = first.guest;
    const second = await bridge.run(FILE, 3);
    const used = FakeWorker.made.filter((w) => w.started.length);
    return [
      [exit, second.guest.exit, used.length <= 2, FakeWorker.made.some((w) => w.ended)],
      [0, 3, true, false],
    ];
  });
  for (const slow of [false, true])
    await check(`at most two Workers wait, the others stop${slow ? ' (connection closed late)' : ''}`, async () => {
      const bridge = new Bridge();
      const programs = [];
      for (let i = 0; i < 5; i++) programs.push(await bridge.start(FILE, { slow }));
      for (const { worker } of programs) await worker.exit();
      await settle();
      const waiting = FakeWorker.made.filter((w) => !w.ended).length;
      return [
        [waiting, bridge.server.trim(), FakeWorker.made.filter((w) => !w.ended).length],
        [2, { workers: 2, mods: 0 }, 0],
      ];
    });
  for (const [when, slow] of [
    ['', false],
    [', also when Linux closes the connection late', true],
  ])
    await check(`a Worker runs 8 programs, not more${when}`, async () => {
      const bridge = new Bridge();
      for (let i = 0; i < 40; i++) await bridge.run(FILE, 0, { slow });
      const runs = FakeWorker.made.map((w) => w.started.length);
      const full = FakeWorker.made.filter((w) => w.started.length === 8);
      const { running, lost } = bridge.stats;
      return [
        [Math.max(...runs), full.length > 1, full.every((w) => w.ended), FakeWorker.made.length < 10, running, lost],
        [8, true, true, true, 0, undefined],
      ];
    });
  await check('a Worker that never says it is done is stopped after 5 s', async () => {
    const bridge = new Bridge();
    const { worker } = await bridge.start();
    await worker.call(EXIT, [0]);
    await later(4000);
    const before = worker.ended;
    await later(1000);
    return [
      [before, worker.ended],
      [false, true],
    ];
  });
  await check('a spare Worker that failed is not given a program', async () => {
    const bridge = new Bridge();
    await bridge.start();
    const spare = await until(() => FakeWorker.made[1]);
    spare.crash('refused');
    await settle();
    const { worker } = await bridge.start();
    return [
      [worker === spare, spare.ended, spare.started.length],
      [false, true, 0],
    ];
  });
  await check(
    'WORKER-START: Workers that cannot load together load one after the other after the first error',
    async () => {
      const bridge = new Bridge();
      FakeWorker.alone = true;
      const lost = [];
      const guests = [];
      for (let round = 0; round < 3; round++) {
        const four = Array.from({ length: 4 }, () => bridge.guest());
        for (const guest of four) guest.hello(FILE);
        guests.push(...four);
        for (let n = 0; n < 20 && four.some((guest) => guest.exit === null); n++) {
          await later(n ? 200 : 0);
          for (const guest of four) {
            const worker = guest.exit === null && bridge.workerOf(guest);
            if (worker?.up) await worker.exit(4);
          }
        }
        lost.push(bridge.stats.lost || 0);
      }
      // lost: only programs of the first four, whose Workers were already loading together
      return [
        [guests.map((guest) => guest.exit).join(), lost],
        [Array(12).fill(4).join(), [3, 3, 3]],
      ];
    },
  );
  await check('close(): the programs, the Workers and the listener end', async () => {
    const bridge = new Bridge();
    const { worker } = await bridge.start();
    await settle();
    bridge.server.close();
    await settle();
    return [
      [worker.ended, FakeWorker.made.every((w) => w.ended), bridge.vsock.closed, bridge.stats.running],
      [true, true, true, 0],
    ];
  });
  await check('close() right after a start: the Worker made for the next program ends too', async () => {
    const bridge = new Bridge();
    await bridge.start();
    bridge.server.close();
    await settle();
    return [FakeWorker.made.map((w) => w.ended).includes(false), false];
  });
  await check('trim(true) also forgets the modules', async () => {
    const bridge = new Bridge();
    await bridge.run();
    const { mods } = bridge.server.trim(true);
    return [
      [mods, bridge.stats.cached, (await bridge.run()).guest.asked],
      [1, 0, [1]],
    ];
  });
}

async function failures() {
  await check(
    'a Worker that did not start is tried again after 0, 200, 800 and 2000 ms, then the program ends and says so',
    async () => {
      const bridge = new Bridge();
      FakeWorker.refuse = 100;
      const guest = bridge.guest();
      guest.hello(FILE);
      const tries = () => FakeWorker.made.filter((w) => w.started.length).length;
      await until(tries);
      const seen = [];
      for (const wait of [0, 199, 1, 799, 1, 1999, 1]) {
        await later(wait);
        seen.push(tries());
      }
      return [
        [seen, guest.exit, guest.said, bridge.stats.restarts, bridge.stats.lost, bridge.stats.running],
        [[2, 2, 3, 3, 4, 4, 5], 134, 'inkwasi: the browser did not start this program (refused)\n', 4, 5, 0],
      ];
    },
  );
  await check('a Worker whose file never comes is replaced after 5 s, the spare one with it', async () => {
    const bridge = new Bridge();
    FakeWorker.silent = 2;
    const { guest, worker } = await bridge.start();
    const spare = FakeWorker.made.at(-1);
    await later(4999);
    const before = worker.ended;
    await later(1);
    await later(200);
    const again = await until(() => bridge.workerOf(guest));
    await again.exit(4);
    return [
      [before, worker.ended, spare.ended, again !== worker && again !== spare, guest.exit, bridge.stats.restarts],
      [false, true, true, true, 4, 1],
    ];
  });
  await check("a program that makes calls is left alone, also when 'up' was not read", async () => {
    const bridge = new Bridge();
    FakeWorker.silent = 2;
    const { guest, worker } = await bridge.start();
    await worker.call(39);
    await later(5000);
    const ended = worker.ended;
    await worker.exit(3);
    return [
      [ended, guest.exit, bridge.stats.restarts || 0],
      [false, 3, 0],
    ];
  });
  await check('a program that starts at the second try runs as always', async () => {
    const bridge = new Bridge();
    const ends = [];
    for (const end of [(w) => w.crash('refused'), (w) => w.done({ code: -1 })]) {
      const { guest, worker } = await bridge.start();
      end(worker);
      await later(200);
      const again = await until(() => bridge.workerOf(guest));
      await again.exit(4);
      ends.push([guest.exit, again === worker, worker.ended].join());
    }
    return [ends, ['4,false,true', '4,false,true']];
  });
  await check('a Worker that ends in the middle is not started again: the program ends with its code', async () => {
    const bridge = new Bridge();
    const ends = [];
    for (const end of [(w) => w.crash('trap'), (w) => w.done({ code: 7 }), (w) => w.done({ code: -1 })]) {
      const { guest, worker } = await bridge.start();
      await worker.call(39);
      end(worker);
      await settle();
      ends.push([guest.exit, worker.ended]);
    }
    return [
      [ends, bridge.stats.restarts, bridge.log.at(0)],
      [
        [
          [134, true],
          [7, true],
          [-1, true],
        ],
        undefined,
        't.wasm: Worker ended without exit (error: trap) after 1 calls, try 1',
      ],
    ];
  });
  await check('a program that said it was done with a code and never ran is not started again', async () => {
    const { guest, worker } = await new Bridge().start();
    worker.done({ code: 9 });
    await later(3000);
    return [
      [guest.exit, FakeWorker.made.filter((w) => w.started.length).length],
      [9, 1],
    ];
  });
}

// ---- The catalog's mirror ----

const shaOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const OLD = wasmFile({ build: 'old' });
const NEW = wasmFile({ build: 'new' });
const stub = (bytes, size = bytes.length) => ({ 'inksoc.mirror': `${shaOf(bytes)} ${size} tool` });
const LATER = 'run: apk del tool && apk add --no-mirror tool';

/** A bridge whose page has `files` in its mirror; `asked` is what it was asked for. */
function withMirror(files, options = {}) {
  const asked = [];
  const bridge = new Bridge({
    fetchModule: async (sha) => {
      asked.push(files.findIndex((bytes) => shaOf(bytes) === sha));
      return files.find((bytes) => shaOf(bytes) === sha) ?? null;
    },
    refreshStub: async (name, mirror) => {
      asked.push(`refresh ${name} ${mirror}`);
      return { ok: true };
    },
    ...options,
  });
  return { bridge, asked };
}

async function mirror() {
  await check('mirror: a stub runs the real module, fetched once for every stub of it', async () => {
    const { bridge, asked } = withMirror([OLD]);
    const [a, b] = await Promise.all([bridge.start(file(1, stub(OLD))), bridge.start(file(2, stub(OLD)))]);
    await bridge.run(file(3, stub(OLD)));
    return [
      [
        a.worker.start.key,
        b.worker.start.module === a.worker.start.module,
        asked,
        bridge.stats.mirror,
        bridge.stats.cached,
      ],
      [`uk:sha:${shaOf(OLD)}`, true, [0], 1, 1],
    ];
  });
  await check('mirror: what goes wrong is said, with the way out', async () => {
    const fails = async () => {
      throw new Error('offline');
    };
    const said = [];
    for (const [program, options] of [
      [stub(OLD, 5), {}],
      [stub(NEW), { refreshStub: null }],
      [stub(OLD), { fetchModule: fails }],
      [stub(OLD), { fetchModule: async () => NEW }],
    ])
      said.push(await withMirror([OLD], options).bridge.refused(file(1, program)));
    return [
      said,
      [
        [127, `inkwasi: tool: checksum mismatch from this page's mirror (${shaOf(OLD)}); ${LATER}\n`],
        [
          127,
          `inkwasi: tool: installed from this page's mirror, which does not have it now (sha256 ${shaOf(NEW).slice(0, 12)}); ${LATER}\n`,
        ],
        [127, `inkwasi: tool: this page's mirror failed (offline); ${LATER}\n`],
        [127, `inkwasi: tool: checksum mismatch from this page's mirror (${shaOf(NEW)}); ${LATER}\n`],
      ],
    ];
  });
  await check('mirror: a build that is gone is downloaded in the background, once', async () => {
    const { bridge, asked } = withMirror([]);
    const said = [await bridge.refused(file(1, stub(OLD))), await bridge.refused(file(1, stub(OLD)))];
    return [
      [
        said[0][0],
        said[0][1].includes('run the command again in a minute'),
        said[1][1].includes('does not have it now'),
        asked,
      ],
      [127, true, true, [-1, 'refresh tool false', -1]],
    ];
  });
  for (const [name, files, options] of [
    ['has a newer build', [OLD, NEW], { catalogNow: () => shaOf(NEW) }],
    ['no longer has the old build', [NEW], { catalogSha: async () => shaOf(NEW) }],
  ])
    await check(
      `mirror: the catalog ${name}: that one runs, with one line about it, and the stub is written again`,
      async () => {
        const { bridge, asked } = withMirror(files, options);
        const { guest, worker } = await bridge.start(file(1, stub(OLD)));
        await worker.exit();
        const second = await bridge.run(file(1, stub(OLD)));
        const other = await bridge.run(file(2, stub(OLD)));
        bridge.server.trim(true);
        await bridge.run(file(1, stub(OLD))); // looked up again, but the stub is not written a second time
        const times = (what) => asked.filter((x) => x === what).length;
        return [
          [
            worker.start.key,
            guest.said,
            second.guest.said,
            other.guest.said,
            times('refresh tool true'),
            times(files.indexOf(NEW)),
          ],
          [`uk:sha:${shaOf(NEW)}`, '\x1b[2mtool: updated to the new catalog version\x1b[0m\n', '', '', 1, 2],
        ];
      },
    );
  await check('mirror: a page that cannot write stubs still runs the newer build', async () => {
    const { bridge } = withMirror([NEW], { catalogSha: async () => shaOf(NEW), refreshStub: null });
    return [(await bridge.run(file(1, stub(OLD)))).guest.exit, 0];
  });
  await check('mirror: the catalog still names the missing build, or cannot be read: the download', async () => {
    const fails = async () => {
      throw new Error('no catalog');
    };
    const asks = [];
    for (const catalogSha of [async () => shaOf(OLD), fails]) {
      const { bridge, asked } = withMirror([], { catalogSha });
      await bridge.refused(file(1, stub(OLD)));
      asks.push(asked.join());
    }
    return [asks, ['-1,refresh tool false', '-1,refresh tool false']];
  });
  await check('mirror: each step is in the page console', async () => {
    const { bridge } = withMirror([NEW], { catalogSha: async () => shaOf(NEW) });
    await bridge.run(file(1, stub(OLD)));
    const [old, now] = [shaOf(OLD).slice(0, 8), shaOf(NEW).slice(0, 8)];
    return [
      bridge.log,
      [
        `catup tool: mirror ${old}`,
        'catup tool: mirror bytes none',
        `catup tool: catalog says ${now}`,
        `catup tool: got ${NEW.length} bytes, checking`,
        'catup tool: compiled',
        'catup: note line, then start',
      ],
    ];
  });
  await check(
    'mirror: the line about a new build is no call of the program: it may still be started again',
    async () => {
      const { bridge } = withMirror([OLD, NEW], { catalogNow: () => shaOf(NEW) });
      const { guest, worker } = await bridge.start(file(1, stub(OLD)));
      worker.crash('refused');
      await later(200);
      await (await until(() => bridge.workerOf(guest))).exit();
      return [
        [guest.exit, bridge.stats.restarts],
        [0, 1],
      ];
    },
  );
  await check('mirror: a program that only looks like a stub is a program', async () => {
    const { bridge, asked } = withMirror([OLD]);
    const almost = [
      { 'inksoc.mirrors': 'x' },
      { 'inksoc.mirror': 'no sum' },
      { first: 'x', ...stub(OLD) },
      { ...stub(OLD), big: 'x'.repeat(4096) },
    ];
    const keys = [];
    for (const [i, sections] of almost.entries()) keys.push((await bridge.start(file(i, sections))).worker.start.key);
    return [
      [keys.every((key) => key.startsWith('uk:0:')), asked],
      [true, []],
    ];
  });
}

// ---- The way through the service worker ----

/** The page's side of sw.js: ask(head) sends a request of the program's Worker and gives its answer. */
class ServiceWorkerPage {
  constructor(options) {
    globalThis.crossOriginIsolated = false;
    const page = this;
    this.waiting = new Map();
    this.nextId = 1;
    globalThis.BroadcastChannel = class {
      constructor(name) {
        page.name = name;
        page.channel = this;
      }
      postMessage({ id, body }) {
        const { h, out } = unpack(new Uint8Array(body));
        page.waiting.get(id)({ ...h, ...(out.length && { out: text(out) }) });
      }
      close() {
        page.closed = true;
      }
    };
    this.bridge = new Bridge({ sid: 'S1', ...options });
  }
  ask(head, data) {
    const id = this.nextId++;
    const body = pack(head, data).buffer;
    const answer = new Promise((resolve) => this.waiting.set(id, resolve));
    this.channel.onmessage({ data: { id, body } });
    return answer;
  }
}

async function serviceWorker() {
  await check('service worker: what the Worker gets, and one call', async () => {
    const page = new ServiceWorkerPage();
    const { guest, worker } = await page.bridge.start(FILE, { answer: () => ({ r: 5, out: ascii('hello') }) });
    const { module, info, slots, bytes, ...start } = worker.start;
    const answer = await page.ask({ op: 'call', pid: guest.pid, nr: 0, a: [3], outLen: 5, seq: 1 }, ascii('in'));
    const [call] = guest.calls;
    return [
      [
        page.name,
        worker.url.split('?')[0],
        start,
        slots[0][0],
        answer,
        call.nr,
        call.a[0],
        call.outLen,
        text(call.data),
      ],
      [
        'inkshell-wasi-S1',
        'wasi-worker.js',
        { pid: guest.pid, sid: 'S1', key: 'uk:0:1:8:0:0', base: 4096, size: MB, spawn: 1 },
        'uk:0:1:8:0:0',
        { r: 5, out: 'hello' },
        0,
        3,
        5,
        'in',
      ],
    ];
  });
  await check('service worker: a program written in JS gets its bytes; the Worker can be named', async () => {
    const program = file(5, { 'inkshell.js': 'inkvideo' });
    const { worker } = await new ServiceWorkerPage({ wasiWorkerUrl: 'mine.js' }).bridge.start(program);
    return [
      [worker.url, [...worker.start.bytes]],
      ['mine.js', [...program.bytes]],
    ];
  });
  await check('service worker: a call sent again is not made again, before or after its answer', async () => {
    const page = new ServiceWorkerPage();
    const { guest } = await page.bridge.start(FILE, { answer: () => null });
    const call = { op: 'call', pid: guest.pid, nr: 1, a: [], seq: 1 };
    const both = [page.ask(call), page.ask(call)];
    await until(() => guest.calls.length);
    await settle();
    guest.reply(6);
    const answers = [...(await Promise.all(both)), await page.ask(call)];
    const next = page.ask({ ...call, seq: 2 });
    await until(() => guest.calls.length === 2);
    guest.reply(7);
    answers.push(await next);
    return [
      [answers.map((x) => x.r), guest.calls.length],
      [[6, 6, 6, 7], 2],
    ];
  });
  await check('service worker: a Worker that did not start is tried again, one that ended is not', async () => {
    const page = new ServiceWorkerPage();
    const { guest, worker } = await page.bridge.start();
    worker.crash('refused');
    await later(200);
    const again = await until(() => page.bridge.workerOf(guest));
    await page.ask({ op: 'call', pid: guest.pid, nr: EXIT, a: [6], seq: 1 });
    again.done({ code: 6 });
    await settle();
    return [
      [guest.exit, worker.ended, page.bridge.stats.running, page.bridge.stats.lost],
      [6, true, 0, 1],
    ];
  });
  await check('service worker: the program is killed in the middle of a call', async () => {
    const page = new ServiceWorkerPage();
    const { guest, worker } = await page.bridge.start(FILE, { answer: () => null });
    const call = page.ask({ op: 'call', pid: guest.pid, nr: 0, seq: 1 });
    await until(() => guest.calls.length);
    guest.hangUp();
    return [
      [await call, worker.ended],
      [{ gone: 1 }, true],
    ];
  });
  await check('service worker: a long call answers "pending" after 12 s, and can be waited for', async () => {
    const page = new ServiceWorkerPage();
    const { guest } = await page.bridge.start(FILE, { answer: () => null });
    const first = page.ask({ op: 'call', pid: guest.pid, nr: 0, seq: 1 });
    await later(12000);
    const pending = await first;
    const wait = page.ask({ op: 'wait', pid: guest.pid });
    await settle();
    guest.reply(8);
    const answers = [pending, await wait, await page.ask({ op: 'wait', pid: guest.pid })];
    return [answers, [{ pending: 1 }, { r: 8 }, { gone: 1 }]];
  });
  await check('service worker: a call for a child waits for it, an unknown process is gone', async () => {
    const page = new ServiceWorkerPage();
    const { guest } = await page.bridge.start();
    const child = page.bridge.guest({ answer: () => ({ r: 7 }) });
    const early = page.ask({ op: 'call', pid: child.pid, by: guest.pid, nr: 80, seq: 1 });
    await settle();
    child.child(guest.pid);
    const answers = [await early, await page.ask({ op: 'call', pid: 77777, nr: 80, seq: 1 })];
    page.bridge.server.close();
    return [
      [answers, page.closed],
      [[{ r: 7 }, { gone: 1 }], true],
    ];
  });
}

// ---- What is measured ----

async function measures() {
  await check('stats: the running programs, and how far each got', async () => {
    const bridge = new Bridge();
    const { worker } = await bridge.start({ ...FILE, name: 'cat' }, { answer: ({ nr }) => nr === 39 && { r: 0 } });
    await worker.call(39);
    worker.onmessage({ data: { type: 'prof', marks: '' } });
    const state = () => JSON.parse(JSON.stringify(bridge.stats)).now[0];
    const { pid, s, idle, ...now } = state();
    worker.call(0); // not answered
    const step = await until(() => state().step !== now.step && state().step);
    return [
      [now, step, pid === lastPid, bridge.stats.shared],
      [
        { name: 'cat', step: 'answered 39', calls: 1, msgs: 1, last: 'prof', tries: 0, worker: true },
        'call 0',
        true,
        true,
      ],
    ];
  });
  await check('?wasiprof=1: two lines after 20 programs', async () => {
    const lines = [];
    const bridge = new Bridge({ prof: true, profOut: (line) => lines.push(line) });
    for (let i = 0; i < 20; i++) {
      const { guest, worker } = await bridge.start();
      await worker.call(39);
      worker.onmessage({ data: { type: 'prof', marks: 'm', io: { hw: 4, hwn: 2 } } });
      await worker.exit();
      await until(() => guest.hungUp);
      await settle();
    }
    // times vary, counts do not
    const plain = lines.map((line) => line.replace(/(?<!x)-?\d+\.\d+(?! calls)|\?/g, '#'));
    return [
      [plain, bridge.log.filter((line) => line === 't.wasm: m').length],
      [
        [
          'wasiprof SharedArrayBuffer path (isolated yes), wake per call: Worker->page # ms, ' +
            'page->Worker # ms | calls per program (x86 nr x count): 39x1.0 231x1.0',
          'wasiprof 20 programs, average ms: before # (Linux: shell, fork, exec, connect) | hello # | start # (Worker, instantiate) ' +
            '| run # (2.0 calls, # ms each over the bridge) | end #',
        ],
        20,
      ],
    ];
  });
  await check('?wasiprof=2: one record per program, none for one that was killed', async () => {
    const profLog = [];
    const bridge = new Bridge({ profLog });
    const killed = await bridge.start();
    killed.guest.hangUp();
    const { worker } = await bridge.start({ ...FILE, name: 'cat' });
    await worker.call(39);
    await worker.call(39);
    await worker.exit();
    await until(() => profLog.length);
    const [{ name, calls, cn, nr, t0, first, exit, end }] = profLog;
    return [
      [profLog.length, name, calls, cn, nr[39][0], t0 <= first && first <= exit && exit <= end],
      [1, 'cat', 3, 2, 2, true],
    ];
  });
}

await modules();
await calls();
await forks();
await workers();
await failures();
await mirror();
await serviceWorker();
await measures();
const good = results.filter(Boolean).length;
console.log('=== SUMMARY ===');
console.log(`${good === results.length ? 'OK' : 'FAIL'} inkwasi-bridge: ${good}/${results.length} cases`);
process.exit(good === results.length ? 0 : 1);
