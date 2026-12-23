// item TIDY-2, index.html: the page looks the same after its style moved to app/*.css.
// The page is opened without its scripts, so nothing depends on time. The parts that a script would add (a file in Files, a
// package in WASM programs, the bar of ?engine=unkernel, a menu) are put in as plain HTML below. In every view, screen and
// colour scheme the test reads the computed style and the place of every element, its ::before and its ::after.
//   always      every style sheet of the page arrives, holds the page back until it is there, and gives the views their shape
//   with BASE   the same views of another checkout: any difference in style or place fails, and so does a rule that is missing
// usage: [BASE=folder] [ASSETS=folder] BROWSER=webkit|chromium node tests/page-look.mjs   (repo root; PW = playwright path)
//   ASSETS = /assets of the Hub (inkdoshub.github.io), for the bar's own style; without it the bar has none
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const playwright = await import(process.env.PW || 'playwright');
const browsers = playwright.chromium ? playwright : playwright.default;
const WEBKIT = process.env.BROWSER === 'webkit';
const TAG = WEBKIT ? '[CI-WebKit]' : '[CI-Chromium]';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

const SCREENS = { phone: [390, 844], tablet: [820, 1180], computer: [1400, 900] };
const ICON = '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/></svg>';
const SAMPLES = {
  ukbar: `<span class="st">ready</span><button class="ind">${ICON}cpu</button><button class="mb has-upd"><i></i><i></i></button>`,
  ukpop: `<div class="hd">${ICON}<b>Memory</b></div><div class="bd"><div class="sc">part</div><p class="nota">note</p>
    <div class="gr"><svg viewBox="0 0 9 9"><path class="ln" d="M0 0h9"/><path class="pl" d="M0 9h9"/></svg></div>
    <div class="kv"><span>used</span><b>1 MB</b></div><div class="mn"><button>Open</button></div></div>`,
  'st-list': `<div class="pkg"><b>name</b><span class="d">what it does</span><progress value="1" max="2"></progress>
    <button>Install</button><button class="perigo" disabled>Remove</button></div>`,
  'dl-menu':
    '<div class="t">file.txt</div><button>Save</button><button class="perigo">Delete</button><button class="perigo sim">Sure?</button>',
  ask: '<span>Question?</span><button>Yes</button><button class="x">No</button>',
  grade: `<button class="item">${ICON}<span class="n">file.txt</span><span class="t">1 KB</span></button>
    <button class="item on">${ICON}<span class="n">folder</span><span class="t">2 files</span></button><p class="vazio">Empty</p>`,
};
// view -> the elements that are open in it
const VIEWS = {
  terminal: [],
  bars: ['ukbar', 'find', 'pad'],
  popup: ['ukbar', 'ukpop'],
  settings: ['panel', 'apply', 'start'],
  about: ['about'],
  files: ['dl'],
  'files menu': ['dl', 'dl-menu', 'ask'],
  programs: ['st'],
  'inside InkOS': ['settings'],
};

const checks = [];
const check = (pass, name, got = '') => {
  checks.push(!!pass);
  const more = got === '' ? '' : `: ${typeof got === 'string' ? got : JSON.stringify(got)}`;
  console.log(`${pass ? 'OK  ' : 'FAIL'} ${name}${more.slice(0, 500)}`);
};

/** The files of one checkout, on a free port. */
async function serve(root) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const assets = name.startsWith('/assets/');
    const home = path.resolve(assets ? process.env.ASSETS || '/nowhere' : root);
    const file = path.join(home, assets ? name.slice(8) : name);
    const found = file.startsWith(home + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile();
    res.writeHead(found ? 200 : 404, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream' });
    res.end(found ? fs.readFileSync(file) : '');
  });
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, url: `http://localhost:${server.address().port}/index.html` };
}

/** In the page: opens one view. */
function openView([open, embed, samples]) {
  for (const e of document.querySelectorAll('[data-was-hidden]')) e.hidden = true;
  for (const [id, html] of Object.entries(samples)) {
    let e = document.getElementById(id) || document.querySelector('#dl .' + id);
    if (!e) {
      e = document.body.appendChild(document.createElement('div'));
      e.id = id;
      e.hidden = true;
    }
    if (!e.dataset.filled) e.innerHTML = html;
    e.dataset.filled = 1;
  }
  for (const id of open) {
    const e = document.getElementById(id);
    if (!e) throw new Error('no element #' + id);
    if (e.hidden) e.dataset.wasHidden = 1;
    e.hidden = false;
  }
  for (const e of document.querySelectorAll('details')) e.open = true;
  document.body.classList.toggle('embed', embed);
}

/** In the page: every element with its place and its computed style, one text each. */
function readLook() {
  const look = [];
  const number = new Map();
  const styleOf = (e, part) => {
    const style = getComputedStyle(e, part);
    let text = '';
    for (const name of [...style].sort()) text += `${name}:${style.getPropertyValue(name)};`;
    return text.replaceAll(location.origin, '');
  };
  for (const e of document.querySelectorAll('html, body, body *')) {
    const tag = e.tagName.toLowerCase();
    number.set(tag, (number.get(tag) || 0) + 1);
    const box = e.getBoundingClientRect();
    const place = [box.x, box.y, box.width, box.height].map((n) => n.toFixed(2)).join(' ');
    const name = `${tag}${e.id ? '#' + e.id : ''} (${number.get(tag)})`;
    look.push([name, `place:${place};${styleOf(e)}`]);
    for (const part of ['::before', '::after'])
      if (getComputedStyle(e, part).content !== 'none') look.push([name + part, styleOf(e, part)]);
  }
  return look;
}

/** In the page: the page's own rules in their order, also those that no view shows (:hover, :active). */
function readRules() {
  const own = [...document.styleSheets].filter((s) => !/\/(vendor|assets)\//.test(s.href || ''));
  return own.flatMap((s) => [...s.cssRules].map((r) => r.cssText.replaceAll(location.origin, '')));
}

const engine = WEBKIT ? browsers.webkit : browsers.chromium;
const browser = await engine.launch();

/** One checkout: view name -> its look, and its rules. */
async function readPage(root) {
  const { server, url } = await serve(root);
  const looks = {};
  let rules, shapes;
  const setups = ['light', 'dark'].flatMap((scheme) => Object.entries(SCREENS).map((screen) => [scheme, ...screen]));
  await Promise.all(
    setups.map(async ([scheme, screen, [width, height]]) => {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: scheme,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      await page.route(/\.js(\?|$)/, (route) => route.abort());
      await page.goto(url);
      for (const [view, open] of Object.entries(VIEWS)) {
        await page.evaluate(openView, [open, view === 'inside InkOS', SAMPLES]);
        looks[`${view}, ${screen}, ${scheme}`] = await page.evaluate(readLook);
      }
      if (scheme === 'light' && screen === 'phone') {
        rules = await page.evaluate(readRules);
        shapes = await readShapes(page);
      }
      await context.close();
    }),
  );
  server.close();
  return { looks, rules, shapes };
}

/** What the page's style must do, whatever its details are. */
async function readShapes(page) {
  const style = async (view, selector, name) => {
    await page.evaluate(openView, [VIEWS[view], false, SAMPLES]);
    return page.evaluate(([s, n]) => getComputedStyle(document.querySelector(s))[n], [selector, name]);
  };
  return {
    'the terminal is dark': await style('terminal', '#box', 'backgroundColor'),
    'the arrows are a cross': await style('bars', '#pad', 'display'),
    'Settings covers the terminal': await style('settings', '#panel', 'position'),
    'Files is a grid': await style('files', '#dl .grade', 'display'),
    'a program is a row': await style('programs', '#st .pkg', 'display'),
  };
}

/** The style sheets come late: the page shows nothing before the last one, and all of them arrive. */
async function checkLoading() {
  const { server, url } = await serve(process.cwd());
  const page = await browser.newPage();
  await page.route(/\.js(\?|$)/, (route) => route.abort());
  const arrived = new Map();
  await page.route(/\/app\/[\w-]+\.css/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const response = await route.fetch();
    arrived.set(new URL(route.request().url()).pathname, response.status());
    await route.fulfill({ response });
  });
  const html = fs.readFileSync('index.html', 'utf8');
  const named = [...html.matchAll(/<link rel="stylesheet" href="(app\/[\w-]+\.css)\?v=\d+"/g)].map((m) => '/' + m[1]);
  await page.goto(url);
  const paint = await page.evaluate(async () => {
    for (let i = 0; i < 40 && !performance.getEntriesByType('paint').length; i++)
      await new Promise((r) => setTimeout(r, 50));
    return Math.round(performance.getEntriesByType('paint')[0]?.startTime ?? -1);
  });
  const good = named.filter((name) => arrived.get(name) === 200);
  check(named.length > 0 && good.length === named.length, 'every style sheet of the page arrives', [...arrived]);
  check(
    paint >= 700,
    'nothing is shown before the style is there',
    `first paint at ${paint} ms, the style came after 700 ms`,
  );
  await page.close();
  server.close();
}

const WANT = {
  'the terminal is dark': /^rgb\(11, 11, 13\)$/,
  'the arrows are a cross': /grid/,
  'Settings covers the terminal': /fixed|absolute/,
  'Files is a grid': /grid/,
  'a program is a row': /flex|grid/,
};
const now = await readPage(process.cwd());
if (!process.env.LOOK_ONLY) await checkLoading();
for (const [name, value] of Object.entries(now.shapes)) check(WANT[name].test(value), name, value);

if (process.env.BASE) {
  const before = await readPage(process.env.BASE);
  let elements = 0;
  const wrong = [];
  for (const [view, look] of Object.entries(before.looks)) {
    const other = now.looks[view];
    elements += look.length;
    if (other.length !== look.length) wrong.push(`${view}: ${look.length} elements, now ${other.length}`);
    look.forEach(([name, text], i) => {
      if (!other[i] || (other[i][0] === name && other[i][1] === text)) return;
      const [was, is] = [text.split(';'), other[i][1].split(';')];
      const at = was.findIndex((s, k) => s !== is[k]);
      wrong.push(`${view}, ${name}: ${was[at]} -> ${other[i][0] === name ? is[at] : other[i][0]}`);
    });
  }
  const views = Object.keys(before.looks).length;
  check(
    !wrong.length,
    `same look as BASE: ${views} views, ${elements} elements, ${wrong.length} different`,
    wrong.slice(0, 4).join(' | '),
  );
  const lost = before.rules.filter((rule) => !now.rules.includes(rule));
  const extra = now.rules.filter((rule) => !before.rules.includes(rule));
  check(
    !lost.length && !extra.length,
    `same rules as BASE: ${before.rules.length}`,
    [...lost, ...extra].slice(0, 3).join(' | '),
  );
  const moved = before.rules.filter((rule, i) => now.rules[i] !== rule).length;
  console.log(`INFO rules at another place in the order: ${moved}`);
}
await browser.close();
const good = checks.filter(Boolean).length;
const result = good === checks.length ? 'OK' : 'FAIL';
console.log(`=== SUMMARY ===\nRESULT ${result} page-look: ${good}/${checks.length} ${TAG}`);
process.exit(result === 'OK' ? 0 : 1);
