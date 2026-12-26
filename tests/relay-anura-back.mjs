// NET-REGRESS: after the anura link drops, new streams to Cloudflare-hosted hosts go back to anura (17-22 MB/s) instead of staying on
// mercurywork (0.5 MB/s, 40 s per 20 MB). Runs publicRelays() and within() taken from relay/worker.js with a fake clock and fake public
// relays (a link opens in 200 ms): no network, no browser. CI cannot make the real anura drop its link, so this checks the choice.
// Rows: 1. after each of 40 drops the next new stream is on anura; 2. never more than LINK_PER_MIN (16) anura opens in any 60 s,
// and new streams are back on anura after the window; 3. with anura refusing, a stream takes mercurywork only after waiting at most
// 8 s; 4. no relay WebSocket once the session has made 45 outgoing requests (the plan allows 50).
// usage: node tests/relay-anura-back.mjs [relay/worker.js]
import fs from 'node:fs';

const src = fs.readFileSync(process.argv[2] || 'relay/worker.js', 'utf8');
const grab = (re) => (re.exec(src) || [''])[0];
const consts = [...src.matchAll(/^const [A-Z_]+ = [^;]*;.*$/gm)]
  .map((m) => m[0])
  .filter((l) => !/^const (ORIGINS|BAD_PORTS|ALLOWED_PORTS|SITEVERIFY)\b/.test(l))
  .join('\n');
const code =
  grab(/function within\(ms, promise\) \{[\s\S]*?\n\}\n/) + grab(/function publicRelays\([^)]*\) \{[\s\S]*?\n\}\n/);
const ANURA = 'https://anura.pro/',
  MERCURY = 'https://wisp.mercurywork.shop/';
let ok = 0,
  fail = 0;
const t = (n, c) => {
  console.log((c ? 'OK   ' : 'FAIL ') + n);
  c ? ok++ : fail++;
};

// a fake clock: timers run in time order as the test moves time on
let now = 1.8e12; // a real clock value (a first try is not "just after time 0")
let timers = [];
const fakeSetTimeout = (f, ms) => {
  const x = { at: now + (ms || 0), f };
  timers.push(x);
  return x;
};
const fakeClearTimeout = (x) => (timers = timers.filter((y) => y !== x));
const flush = async () => {
  for (let i = 0; i < 200; i++) await null;
};
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    await flush();
    timers.sort((a, b) => a.at - b.at);
    const x = timers[0];
    if (!x || x.at > end) break;
    timers.shift();
    now = x.at;
    x.f();
  }
  now = end;
  await flush();
}

// one world: fake public relays that count their opens; anura can refuse
function world() {
  const w = { opens: { [ANURA]: [], [MERCURY]: [] }, live: {}, anuraUp: true, budget: { spent: 0 } };
  const openLink = (url, gone) => {
    w.opens[url].push(now);
    return new Promise((res, no) =>
      fakeSetTimeout(() => {
        if (url === ANURA && !w.anuraUp) return no(new Error('refused'));
        const link = { url, close() {}, kill: gone };
        w.live[url] = link;
        res(link);
      }, 200),
    );
  };
  const make = new Function(
    'openLink',
    'setTimeout',
    'clearTimeout',
    'Date',
    `${consts}\n${code}\nreturn publicRelays;`,
  )(openLink, fakeSetTimeout, fakeClearTimeout, { now: () => now });
  w.rel = make(w.budget);
  w.drop = () => {
    w.live[ANURA]?.kill();
    delete w.live[ANURA];
  };
  // a new stream: which relay it gets, and after how long
  w.stream = async (give = 9000) => {
    let got = null,
      at = 0;
    const t0 = now;
    w.rel.pick().then((l) => ((got = l), (at = now - t0)));
    await advance(give);
    return { leg: got?.url === ANURA ? 'A' : got?.url === MERCURY ? 'M' : '-', ms: at };
  };
  return w;
}
const maxIn60 = (list) => Math.max(0, ...list.map((a) => list.filter((b) => b >= a && b < a + 60000).length));

if (!code.includes('function publicRelays')) t('publicRelays found in relay/worker.js', false);
else {
  // 1. the iPad case: the anura link drops, a new stream comes 1 s later (each stream gets 9 s to start)
  const w1 = world();
  let legs = '';
  for (let i = 0; i < 40; i++) {
    legs += (await w1.stream()).leg;
    w1.drop();
    await advance(1000);
  }
  const onA = legs.split('').filter((c) => c === 'A').length;
  t(`after each of 40 anura link drops, the next new stream is on anura: ${onA} of 40 (${legs})`, onA === 40);

  // 2. drops every second for 3 minutes: the per-minute cap holds, and anura is asked again after the window
  const w2 = world();
  let legs2 = '';
  for (let i = 0; i < 180; i++) {
    legs2 += (await w2.stream(800)).leg;
    w2.drop();
    await advance(200);
  }
  const peak = maxIn60(w2.opens[ANURA]);
  t(`anura opens never over 16 in any 60 s: at most ${peak} (${w2.opens[ANURA].length} in 180 s)`, peak <= 16);
  const lastMin = legs2.slice(-60);
  t(
    `new streams are back on anura after a full window: ${lastMin.split('').filter((c) => c === 'A').length} of the last 60 s's streams on anura`,
    /A/.test(lastMin) && w2.opens[ANURA].some((x) => x >= now - 60000),
  );

  // 3. anura refuses: a new stream waits for it at most ANURA_WAIT_MS (8 s), then mercurywork
  const w3 = world();
  w3.anuraUp = false;
  const r3 = [];
  for (let i = 0; i < 6; i++) r3.push(await w3.stream(10000));
  t(
    `with anura refusing, streams take mercurywork after at most 8 s: ${r3.map((r) => r.leg + Math.round(r.ms / 100) / 10 + 's').join(' ')}`,
    r3.every((r) => r.leg === 'M' && r.ms <= 8000),
  );

  // 4. the session budget: 44 requests made, so one more anura WebSocket and then none
  const w4 = world();
  w4.budget.spent = 44;
  for (let i = 0; i < 5; i++) {
    await w4.stream();
    w4.drop();
    await advance(5000);
  }
  const opened4 = w4.opens[ANURA].length + w4.opens[MERCURY].length;
  t(
    `no relay WebSocket past the session's 45 outgoing requests: ${w4.budget.spent} counted, ${opened4} opened from 44`,
    w4.budget.spent <= 45 && opened4 <= 1,
  );
}
console.log('=== SUMMARY ===');
console.log(`RESULT ${fail ? 'FAIL' : 'OK'} ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
