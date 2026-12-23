// What: the test lab (?lab=): runs a list of tests on a real device.
// Never: be loaded without ?lab=, or use the person's saved Linux.
/* item WEBKIT-LAB: a list of tests on a real device with one tap. app.js loads this file only with ?lab= in the address.
     ?lab=1             the lab's page (no Linux is started): Start, Continue, the results, Copy, Clear
     ?lab=run&...       one test: Linux starts with that test's page query, the test runs, the page moves on to the next one
   - The whole page moves from test to test: it is the page people really use, and the browser gets the memory back each time.
   - The state lives in one localStorage key (KEY) and says "test N started" before N starts. A tab that dies is counted at the next
     load: that test is tried once more, then recorded as "tab ended" and not run again with that setting; the 4th death stops the list.
   - The tests are the ones written in this file. The address only picks a list by name, and a ?lab=run address that is not
     exactly the next test of a list started here by a tap goes back to the lab's page.
   - The saved Linux is not used (data=0) and app.js keeps every other localStorage key away from the page while the lab is open.
     Programs the lab put in the browser's cache are deleted at the end. */
const KEY = 'inkshell-lab',
  CACHE = 'inkshell-files-1',
  PAUSED_MS = 15 * 60000,
  MAX_DEATHS = 4,
  MAX_RELOADS = 3;
const COMMON = 'data=0&ukworker=1'; // ukworker=1: the engine in a Worker, as Safari has it with the saved disk
const JIT1 = '&jit2=0', // the address wins over Settings
  JIT2 = '&jit2=1',
  TAIL = '&jit2=0&jittail=auto',
  GFX = '&jit2=0&vk=1&vkwin=4';

// ---- the tests: guest scripts for `sh`, run as root; `limit` in seconds, for the test alone (BOOT_S for the start)
const BOOT_S = 180;
// n runs each; the shell more, and every one is in the report: with tail calls it once took nine runs to get to its speed (iPad 22/12)
const CPU = (n, k, sh = n) => `B=/bin/busybox T=/tmp/lab; $B mkdir -p $T
up() { $B cut -d' ' -f1 /proc/uptime | $B tr -d .; }
$B awk 'BEGIN { for (i = 0; i < ${k * 6000}; i++) print "line " i " foo" i % 7 "bar" i % 13 " x" i * 31 % 97 "yz" }' > $T/text
for i in 1 2 3 4 5 6; do $B cat $T/text; done > $T/big
cpu() {
  n=$1; shift; c=${n}; [ $n = shell ] && c=${sh}; r=; i=0
  while [ $i -lt $c ]; do s=$(up); "$@" > /dev/null; e=$(up); r="$r $(((e - s) * 10))"; i=$((i + 1)); done
  echo "LAB $n$r"
}
cpu shell $B sh -c 'i=0; while [ $i -lt ${k * 8000} ]; do i=$((i + 1)); case $i in *7) x=$i ;; esac; done'
cpu awk $B awk 'BEGIN { for (i = 0; i < ${k * 20000}; i++) { s = s + (i % 7) * 3; if (i % 100 == 0) a[i] = s } }'
cpu grep $B grep -cE 'foo[0-3]bar(1|5|9)+ x.*[47]y' $T/big
cpu sort $B sort -k3 $T/text`;
// Alpine's own programs (aarch64, run by the engine's JIT), not the WebAssembly ones the catalog has for the same names
const NATIVE = `
i=0; while :; do apk add --native gzip python3 sqlite 7zip tcc > $T/apk.log 2>&1 && break; i=$((i + 1)); [ $i -ge 3 ] && break; sleep 5; done
for p in /bin/gzip /usr/bin/python3 /usr/bin/sqlite3 /usr/bin/7zz /usr/bin/tcc; do
  [ "$($B head -c 4 $($B readlink -f $p) 2>/dev/null | $B od -An -tx1 | $B tr -d ' ')" = 7f454c46 ] ||
    echo "LAB-MISSING $p: $($B tail -n 2 $T/apk.log | $B tr '\\n' ' ')"
done
$B awk 'BEGIN { for (i = 0; i < 1500; i++)
  print "int f" i "(int a, int *b) { int k, s = a; for (k = 0; k < 9; k++) { s += b[k] * " i "; if (s > 99) s ^= a << 3; } return s; }" }' > $T/c.c
cpu gzip /bin/gzip -c $T/big
cpu python3 /usr/bin/python3 -c 'd = {}
for i in range(60000): d[i % 997] = d.get(i % 991, 0) + i * 3
print(sum(d.values()))'
cpu sqlite3 /usr/bin/sqlite3 :memory: 'create table t(a, b);
with recursive c(i) as (select 1 union all select i + 1 from c where i < 30000)
insert into t select i, i * 7919 % 10007 from c;
create index x on t(b); select sum(a), count(distinct b) from t where b > 500;'
z7() { $B rm -f $T/o.7z; /usr/bin/7zz a -mx3 -mmt1 $T/o.7z $T/big; }; cpu 7zz z7
cpu compile /usr/bin/tcc -c -o $T/c.o $T/c.c`;
const END = '\necho LAB-END';
const TESTS = {
  programs: { limit: 420, sh: CPU(5, 1, 24) + NATIVE + END, ends: /^LAB-END$/m },
  realbench: {
    limit: 600,
    files: { '/tmp/lua.tgz': 'bench/lab/lua-5.4.6.tar.gz?v=1' },
    ends: /^LAB-END$/m,
    sh:
      'export REALBENCH_TGZ=/tmp/lua.tgz; for r in 1 2; do echo "LAB-ROUND $r"; sh /usr/local/bin/realbench 2>&1; export REALBENCH_INSTALL=0; done; ' +
      '[ -x /usr/local/bin/clang ] || echo "LAB-ROOM $(($(df -k /usr/local | tail -n 1 | awk "{ print \\$4 }") / 1024))"; echo LAB-END',
  },
  graphics: {
    limit: 300,
    sh: 'i=0; while [ ! -x /run/gfxtest ] && [ $i -lt 30 ]; do sleep 1; i=$((i + 1)); done; sh /run/gfxtest 2>&1',
    ends: /^=== END ===$/m,
  },
  // only in the CI list
  quick: { limit: 60, sh: CPU(3, 1) + END, ends: /^LAB-END$/m },
  hang: { limit: 8, sh: 'sleep 600', ends: /^LAB-END$/m },
};
// [test, name of the setting, page query]. The same setting never runs twice in a row: the device gets warmer with time
const PROG = [
    ['programs', 'default', JIT1],
    ['programs', 'jit2', JIT2],
    ['programs', 'jittail', TAIL],
  ],
  RB = [
    ['realbench', 'default', JIT1],
    ['realbench', 'jit2', JIT2],
  ];
const LISTS = {
  1: {
    name: 'full',
    min: 15,
    mb: 350,
    runs: [...PROG, ...RB, ...PROG, ...RB, ...PROG, ['graphics', 'vkwin 4', GFX], ['graphics', 'vkwin 4', GFX]],
  },
  short: { name: 'short', min: 6, mb: 150, runs: [...PROG, ...RB, ['graphics', 'vkwin 4', GFX]] },
  tiny: {
    name: 'tiny',
    min: 1,
    runs: [
      ['quick', 'default', JIT1],
      ['quick', 'jit2', JIT2],
      ['hang', 'default', JIT1],
      ['quick', 'default', JIT1],
      ['quick', 'jit2', JIT2],
    ],
  },
};

// ---- state
const read = () => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    return s && s.v === 1 && Object.hasOwn(LISTS, s.list) ? s : null;
  } catch (e) {
    return null;
  }
};
const write = (s) => {
  s.at = Date.now();
  localStorage.setItem(KEY, JSON.stringify(s));
};
const runsOf = (s) => LISTS[s.list].runs;
const query = (s) => {
  const [, , q] = runsOf(s)[s.i];
  return '?lab=run&' + COMMON + q;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const go = (q) => {
  // replace: the page that is left does not stay in memory for "back"
  const move = () => location.replace(location.pathname + q);
  move();
  setInterval(move, 10000); // still here: something else (a reload under way) took the place of the first try
};
const menuQ = (s) => '?lab=' + (s ? s.list : '1');
const record = (s, r) => {
  s.res.push({ i: s.i, ...r });
  s.i++;
  s.cur = null;
  const runs = runsOf(s),
    bad = new Set(s.res.filter((x) => /^tab ended twice/.test(x.why || '')).map((x) => runs[x.i][0] + runs[x.i][2]));
  while (s.i < runs.length && bad.has(runs[s.i][0] + runs[s.i][2]))
    s.res.push({ i: s.i++, why: 'not run: the tab ended twice with this setting' });
  if (s.i >= runs.length) s.end = 'finished';
};

// the page before this one did not finish test s.i: count why. Returns true when the test may run (again)
function lost(s) {
  const c = s.cur,
    reload = c.left || c.hid;
  if (reload) c.reloads = (c.reloads || 0) + 1;
  else {
    c.deaths = (c.deaths || 0) + 1;
    s.deaths = (s.deaths || 0) + 1;
  }
  const where = c.step || 'start';
  c.where = where;
  c.step = 'start';
  c.left = c.hid = false;
  if (!reload && s.deaths >= MAX_DEATHS) {
    record(s, { why: 'tab ended (' + where + ')', deaths: c.deaths });
    s.end = 'stopped: the browser closed the tab ' + s.deaths + ' times';
  } else if (!reload && c.deaths >= 2) record(s, { why: 'tab ended twice (' + where + ')', deaths: c.deaths });
  else if (reload && c.reloads > MAX_RELOADS)
    record(s, { why: 'page left or reloaded ' + c.reloads + ' times (' + where + ')', deaths: c.deaths });
  else {
    write(s);
    return true;
  }
  write(s);
  return false;
}

// ---- the browser's cache: programs and engines only the lab needed go away again
const LABONLY = /[?&]sha=|\/unkernel-jit2\/|\/bench\/|kwvk/;
const cached = async () => {
  try {
    const c = await caches.open(CACHE);
    return (await c.keys()).map((r) => r.url).filter((u) => LABONLY.test(u));
  } catch (e) {
    return [];
  }
};
async function tidy(s) {
  if (!s || !s.had) return;
  try {
    const c = await caches.open(CACHE),
      had = new Set(s.had);
    for (const u of await cached()) if (!had.has(u.slice(-60))) await c.delete(u);
  } catch (e) {}
}
// The list stopped or ended: clean up once, so a program the owner installs later stays. After a long time it is not known who loaded
// what: nothing is deleted (the next normal start drops the programs that Linux does not have, unkernel.js keepFiles).
async function settle(s) {
  if (!s || !s.had) return;
  if (!s.end) {
    try {
      if ((await navigator.locks.query()).held.some((l) => l.name === KEY)) return;
    } catch (e) {} // it runs in another tab
    s.paused = true;
  }
  if (Date.now() - s.at < PAUSED_MS) await tidy(s);
  delete s.had;
  try {
    write(s);
  } catch (e) {}
}

// ---- report
const med = (a) => {
  a = [...a].sort((x, y) => x - y);
  const n = a.length;
  return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : NaN;
};
const span = (a) => `${med(a)} (${Math.min(...a)}-${Math.max(...a)}, n=${a.length})`;
export function report(s) {
  const L = [],
    runs = runsOf(s),
    by = new Map(),
    engines = {};
  L.push(
    '=== INKSHELL LAB ===',
    `list ${LISTS[s.list].name}, ${s.res.length} of ${runs.length} tests, ${s.end || 'not finished'}; ms, smaller is better`,
    'median (lowest-highest, number of runs), % against default; "first" = the first run after each start, not in the median',
    `build ${s.build}; ${s.env}`,
    s.ua,
  );
  for (const r of s.res) {
    const [t, set] = runs[r.i],
      k = t + '|' + set;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
    if (r.engine) (engines[set] = engines[set] || new Set()).add(r.engine);
  }
  // the proof that another kernel really ran: ?jit2=1 in the address alone proves nothing
  for (const [set, e] of Object.entries(engines)) L.push(`engine ${set}: ${[...e].join(' + ')}`);
  if (engines.jit2 && engines.default)
    L.push(
      [...engines.jit2].some((x) => engines.default.has(x))
        ? 'ENGINE NOT PROVEN: jit2 and default ran the same kernel'
        : 'engine proven: jit2 is another kernel',
    );
  const base = {};
  for (const [k, rs] of by) {
    const [t, set] = k.split('|'),
      all = {},
      rounds = [];
    for (const r of rs)
      if (!r.why) {
        for (const [n, v] of Object.entries(r.ms || {})) {
          const a = (all[n] = all[n] || { v: [], first: [] });
          a.first.push(v[0]);
          a.v.push(...v.slice(1));
        }
        for (const x of r.rounds || []) rounds.push(x);
      }
    L.push('', `[${t}] ${set}`);
    if (rounds.length)
      L.push(
        '  totals per round: ' +
          rounds.map((x) => x.total + (x.ok ? '' : '!')).join(' ') +
          (rounds.some((x) => !x.ok) ? ' (! = not every step was OK)' : ''),
      );
    for (const [n, v] of Object.entries(all)) {
      const b = base[t + n],
        m = med(v.v);
      if (set === 'default') base[t + n] = m;
      if (n === 'shell')
        for (const r of rs)
          if (!r.why && r.ms.shell.length > 9)
            L.push(`  shell, start ${r.i + 1}, every run in order: ${r.ms.shell.join(' ')}`);
      L.push(
        `  ${n}: ${v.v.length ? span(v.v) : '-'}${b ? ` ${m >= b ? '+' : ''}${Math.round((m / b - 1) * 100)}%` : ''}; first ${v.first.join(' ')}`,
      );
    }
    for (const r of rs) {
      const n = [
        r.why,
        r.note,
        r.hidden && 'the page was hidden: do not trust',
        r.deaths && !/^tab ended/.test(r.why || '') && 'the tab ended once before (' + r.where + ')',
        r.build && r.build !== s.build && 'build ' + r.build,
      ].filter(Boolean);
      if (n.length) L.push(`  test ${r.i + 1}: ${n.join('; ')}`);
      if (r.tail) L.push('  test ' + (r.i + 1) + ' tail calls: ' + r.tail);
      if (r.text) L.push(...r.text.split('\n').map((x) => '  | ' + x));
    }
  }
  L.push('=== END ===');
  return L.join('\n');
}

// what a test printed -> numbers
export function parse(t, out) {
  const r = {};
  for (const m of out.matchAll(/^LAB (\w+)((?: -?\d+)+)$/gm))
    (r.ms = r.ms || {})[m[1]] = m[2].trim().split(' ').map(Number);
  const miss = [...out.matchAll(/^LAB-MISSING (.*)$/gm)].map((m) => m[1]);
  if (miss.length) {
    r.note = "not Alpine's program or not installed: " + miss.join('; ').slice(0, 300);
    for (const m of miss)
      delete r.ms[
        { gzip: 'gzip', python3: 'python3', sqlite3: 'sqlite3', '7zz': '7zz', tcc: 'compile' }[/([^/:]+):/.exec(m)[1]]
      ];
  }
  if (t === 'realbench') {
    r.rounds = [];
    r.ms = {};
    for (const m of out.matchAll(/^REALBENCH v\d+ \S+ (.*?) total=(\d+) ok=(\d+)\/(\d+)$/gm)) {
      // "build=-": the program is not there (clang needs about 155 MB of room, more than a small Linux has here).
      const missing = [...m[1].matchAll(/(\w+)=-/g)].map((x) => x[1]);
      if (missing.length) {
        const room = /^LAB-ROOM (\d+)$/m.exec(out);
        r.note =
          'without the step ' +
          missing.join(', ') +
          (room ? ` (clang is not installed: ${room[1]} MB free, it needs about 155)` : '');
      }
      r.rounds.push({
        total: +m[2],
        ok: m[3] === m[4] && +m[4] + missing.length === 10 && missing.every((x) => x === 'build'),
      });
      for (const x of m[1].split(' ')) {
        const [n, v] = x.split('=');
        if (/^\d+$/.test(v)) (r.ms[n] = r.ms[n] || []).push(+v);
      }
    }
    // the program's own words for a step that failed: without them nobody can tell why
    const failed = [...out.matchAll(/^(\w+) +\d+ +FAIL *(.*)$/gm)].map((m) => `${m[1]}: ${m[2]}`);
    if (failed.length) r.note = [r.note, 'failed: ' + failed.join('; ').slice(0, 600)].filter(Boolean).join('; ');
    if (r.rounds.length !== 2)
      r.why =
        'realbench gave ' +
        r.rounds.length +
        ' of 2 results: ' +
        out.trim().split('\n').slice(-3).join(' / ').slice(0, 300);
  }
  if (t === 'graphics') {
    const i = out.indexOf('=== SUMMARY ===');
    r.text = out
      .slice(i < 0 ? -600 : i + 16)
      .replace(/=== END ===[\s\S]*/, '')
      .trim()
      .slice(0, 2500);
    if (!/^RESULT /m.test(r.text)) r.why = 'no result';
  }
  return r;
}

// ---- pages
const el = (tag, props, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const CSS = `#lab{position:fixed;inset:0;z-index:3000;overflow:auto;background:#0b0b0d;color:#e4e4ea;
  font:16px/1.45 -apple-system,system-ui,sans-serif;padding:max(16px,env(safe-area-inset-top)) 16px 40px}
#lab .in{max-width:680px;margin:0 auto}#lab h1{font-size:22px;margin:8px 0}#lab p{margin:8px 0}#lab .en{color:#9a9aa3;font-size:14px}
#lab button{font:inherit;font-weight:600;padding:12px 18px;margin:8px 8px 8px 0;border:0;border-radius:10px;
  background:#26262b;color:#fff}
#lab button.go{background:#7c3aed}
#lab pre{white-space:pre-wrap;word-break:break-word;font:12px/1.4 ui-monospace,Menlo,monospace;
  background:#16161a;padding:10px;border-radius:8px;-webkit-user-select:text;user-select:text}
#lab .warn{color:#e0a030}`;
function box() {
  const old = document.getElementById('lab');
  if (old) old.remove();
  const inn = el('div', { className: 'in' }),
    b = el('div', { id: 'lab' }, el('style', { textContent: CSS }), inn);
  document.body.append(b);
  return inn;
}
const two = (pt, en, cls = '') =>
  el('p', { className: cls }, pt, el('br'), el('span', { className: 'en', textContent: en }));

async function menu(env, name) {
  const b = box(),
    s = read(),
    list = s ? s.list : name,
    D = LISTS[list];
  b.append(el('h1', { textContent: 'InkShell Lab' }));
  const pausedAt = s && !s.end ? s.i : -1;
  await settle(s);
  if (!s) {
    b.append(
      two(
        `Roda ${D.runs.length} testes sozinho, em uns ${D.min} minutos. A página recarrega entre um teste e outro: é normal.`,
        `Runs ${D.runs.length} tests by itself, about ${D.min} minutes. The page reloads between tests: that is normal.`,
      ),
      two(
        'Deixe esta página na tela e o aparelho na tomada. Feche as outras abas do InkShell.',
        'Keep this page on the screen and the device plugged in. Close other InkShell tabs.',
      ),
      ...(D.mb ? [two(`Baixa uns ${D.mb} MB: use Wi-Fi.`, `Downloads about ${D.mb} MB: use Wi-Fi.`)] : []),
      two(
        'Seu Linux salvo não é usado nem mudado. Nada é enviado: no fim você copia o resultado.',
        'Your saved Linux is not used and not changed. Nothing is sent: at the end you copy the result.',
      ),
    );
  } else if (pausedAt >= 0)
    b.append(
      two(
        `Parado no teste ${pausedAt + 1} de ${D.runs.length}.`,
        `Paused at test ${pausedAt + 1} of ${D.runs.length}.`,
      ),
    );
  else
    b.append(
      two(
        s.end === 'finished'
          ? 'Terminou. Toque em Copiar e cole a resposta.'
          : 'Parou antes do fim: ' + s.end + '. Copie o que há.',
        s.end === 'finished'
          ? 'Finished. Tap Copy and paste the answer.'
          : 'It stopped before the end. Copy what there is.',
      ),
    );
  const err = el('p', { className: 'warn' });
  const start = async (fresh) => {
    let st = fresh ? null : read();
    err.textContent = '';
    try {
      if (!st)
        st = {
          v: 1,
          list,
          i: 0,
          res: [],
          cur: null,
          build: env.build,
          ua: navigator.userAgent,
          env: [
            `${navigator.hardwareConcurrency || '?'} cores`,
            `isolated ${self.crossOriginIsolated ? 'yes' : 'no'}`,
            `WebGPU ${navigator.gpu ? 'yes' : 'no'}`,
            `Linux memory ${env.mem} MB`,
          ].join(', '),
        };
      delete st.paused;
      st.had = (await cached()).map((u) => u.slice(-60));
      write(st); // the browser may refuse to store: then nothing starts
    } catch (e) {
      err.textContent =
        'Este navegador não guarda dados (janela privada?). / This browser keeps no data (private window?): ' +
        e.message;
      return;
    }
    // the first visit: the service worker must control the page, or Linux reloads it in the middle of the first test
    const sw = navigator.serviceWorker;
    if (sw) for (let i = 0; i < 50 && !sw.controller; i++) await wait(200);
    go(query(st));
  };
  if (!s)
    b.append(
      el('button', { id: 'lab-start', className: 'go', textContent: 'Começar / Start', onclick: () => start(true) }),
    );
  if (pausedAt >= 0)
    b.append(
      el('button', {
        id: 'lab-continue',
        className: 'go',
        textContent: 'Continuar / Continue',
        onclick: () => start(false),
      }),
    );
  if (s && s.res.length) {
    const txt = report(s),
      pre = el('pre', { id: 'lab-out', textContent: txt });
    const copy = el('button', {
      id: 'lab-copy',
      className: s.end ? 'go' : '',
      textContent: 'Copiar / Copy',
      onclick: async () => {
        let ok = true;
        try {
          await navigator.clipboard.writeText(txt);
        } catch (e) {
          const r = document.createRange();
          r.selectNodeContents(pre);
          const g = getSelection();
          g.removeAllRanges();
          g.addRange(r);
          try {
            ok = document.execCommand('copy');
          } catch (x) {
            ok = false;
          }
        }
        copy.textContent = ok ? 'Copiado / Copied' : 'Selecione o texto e copie / Select the text and copy';
      },
    });
    b.append(copy, pre);
  }
  if (s)
    b.append(
      el('button', {
        id: 'lab-clear',
        textContent: 'Limpar / Clear',
        onclick: async () => {
          await tidy(s);
          try {
            localStorage.removeItem(KEY);
          } catch (e) {}
          go(menuQ(s));
        },
      }),
      two(
        'Limpar apaga tudo o que o laboratório guardou neste navegador.',
        'Clear deletes everything the lab stored in this browser.',
      ),
    );
  b.append(
    err,
    el(
      'p',
      {},
      el('a', { href: location.pathname, textContent: 'InkShell normal / Normal InkShell', style: 'color:#9b8cff' }),
    ),
  );
  try {
    if ((await navigator.locks.query()).held.some((l) => l.name === 'inkshell-unkernel-data'))
      b.append(
        two(
          'O InkShell está aberto em outra aba: feche antes de começar.',
          'InkShell is open in another tab: close it before you start.',
          'warn',
        ),
      );
  } catch (e) {}
}

async function run(env, s) {
  const [t, set] = runsOf(s)[s.i],
    T = TESTS[t],
    c = s.cur,
    b = box();
  const step = (x) => {
    c.step = x;
    write(s);
    line.textContent = x;
  };
  const line = el('p', { className: 'en' }),
    awake = el('p', { className: 'en' });
  b.append(
    el('h1', { textContent: `InkShell Lab: ${s.i + 1} / ${runsOf(s).length}` }),
    el('p', { textContent: t + ', ' + set }),
    two('Deixe na tela. A página muda sozinha.', 'Keep it on the screen. The page moves on by itself.'),
    line,
    el('button', {
      id: 'lab-stop',
      textContent: 'Parar / Stop',
      onclick: () => {
        over = true;
        s.cur = null;
        s.paused = true;
        write(s);
        go(menuQ(s));
      },
    }),
    awake,
  ); // below Stop: a tap takes this warning away, and a button that moves under the finger gets no click
  let over = false,
    hidden = document.hidden,
    lockN = 0;
  addEventListener('pagehide', () => {
    if (!over) {
      c.left = true;
      try {
        write(s);
      } catch (e) {}
    }
  });
  const wake = async () => {
    try {
      const l = await navigator.wakeLock.request('screen');
      lockN++;
      l.onrelease = () => {
        lockN--;
      };
      awake.textContent = '';
    } catch (e) {
      awake.textContent =
        'A tela pode apagar: toque nela de vez em quando. / The screen may turn off: touch it now and then.';
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (over) return;
    hidden = hidden || document.hidden;
    c.hid = document.hidden;
    try {
      write(s);
    } catch (e) {}
    if (!document.hidden && !lockN) wake();
  });
  b.parentNode.addEventListener('pointerdown', () => {
    if (!lockN) wake();
  });
  wake();
  const t0 = performance.now(),
    res = {};
  const limit = (p, sec, what) =>
    Promise.race([
      p,
      wait(sec * 1000).then(() => {
        throw new Error(`no answer in ${sec} s (${what})`);
      }),
    ]);
  try {
    step('starting Linux');
    env.start();
    await limit(
      (async () => {
        for (; ; await wait(250)) {
          const u = window.__uk;
          if (over) return;
          if (u && u.vm && u.wasi && u.wasi !== 'starting' && env.booted()) break;
        }
      })(),
      BOOT_S,
      'starting Linux',
    );
    if (over) return;
    const u = window.__uk,
      B = '/bin/busybox',
      sh = (cmd, o = {}) =>
        u.vm.exec(
          B,
          [
            'sh',
            '-c',
            'export HOME=/root PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin; cd /root; ' + cmd,
          ],
          { user: 'root', ...o },
        );
    if (self.crossOriginIsolated || navigator.serviceWorker?.controller)
      for (let i = 0; i < 120 && !u.sh; i++) await wait(250); // the start's last step (inksh) also costs CPU
    res.boot = Math.round(performance.now() - t0);
    res.engine = (/#[0-9a-f]{12}/.exec((await limit(sh('uname -v'), 30, 'uname')).stdout) || ['?'])[0];
    if (!/^(ready|no service worker)$/.test(u.wasi) && t === 'realbench')
      throw new Error('programs not ready: ' + u.wasi);
    for (const [f, url] of Object.entries(T.files || {})) {
      const r = await fetch(url);
      if (!r.ok) throw new Error(url + ': ' + r.status);
      const w = await limit(sh('cat > ' + f, { input: new Uint8Array(await r.arrayBuffer()) }), 60, 'copying ' + f);
      if (w.exitCode) throw new Error('copying ' + f + ': ' + w.stderr);
    }
    await wait(2000);
    step('test running');
    const o = await limit(sh(T.sh, { timeout: T.limit * 1000 + 5000 }), T.limit, 'the test');
    const out = String(o.stdout || '').replace(/\r/g, '');
    if (!T.ends.test(out)) throw new Error('the test ended early: ' + (o.stderr || out).trim().slice(-300));
    Object.assign(res, parse(t, out));
    if (/jittail/.test(location.search)) {
      const p = u.jitTailProof;
      res.tail =
        (u.jitTail || '?') +
        (p
          ? `; ${p.tail || 0} of the first ${p.mods || 0} compiled modules use them`
          : '; not an iPhone/iPad: the same engine as default');
    } else if (T === TESTS.programs) res.tail = u.jitTail || '?'; // default on an iPhone/iPad: off
  } catch (e) {
    res.why = String((e && e.message) || e).slice(0, 400);
  }
  if (over) return;
  over = true;
  record(s, {
    ...res,
    hidden: hidden || undefined,
    deaths: c.deaths,
    where: c.deaths ? c.where : undefined,
    build: env.build,
  });
  write(s);
  line.textContent = 'ok';
  await wait(1500);
  go(s.end ? menuQ(s) : query(s));
}

export async function lab(env) {
  const v = new URLSearchParams(location.search).get('lab'),
    s = read();
  if (v !== 'run') return menu(env, Object.hasOwn(LISTS, v) ? v : '1');
  if (!s || s.end || s.paused || location.search !== query(s) || Date.now() - s.at > PAUSED_MS) return go(menuQ(s));
  // two tabs must not run the same list
  if (navigator.locks) {
    const mine = await Promise.race([
      new Promise((r) => {
        navigator.locks
          .request(KEY, () => {
            r(true);
            return new Promise(() => {});
          })
          .catch(() => r(true));
      }),
      wait(10000),
    ]);
    if (!mine) return go(menuQ(s));
  }
  if (s.cur) {
    if (!lost(s)) return go(s.end ? menuQ(s) : query(s));
  } else {
    s.cur = {};
    write(s);
  }
  return run(env, s);
}
