// SEC-PERSIST2: when /data runs in memory its changes are NOT saved. Every way into that state must set
// window.__uk.diskMode = 'memory' with a short reason (uk-disk.js dataInMemory), and the page must keep a small mark on the
// Disk indicator and on Save files now for as long as it lasts (app/notices.js diskMark), not only a terminal line that
// scrolls away. Node only: uk-disk.js with a stand-in Web Lock, diskMark taken out of app/notices.js.
// usage: node tests/disk-memory-mark.mjs
import fs from 'node:fs';

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: 'node', platform: 'Linux', maxTouchPoints: 0, locks: null },
});
globalThis.location = { href: 'http://localhost/', search: '' };
const res = [];
const check = (name, ok, got) => {
  res.push(!!ok);
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + got));
};

const disk = await import('../uk-disk.js');
// another tab holds the lock: a request that waits is given up (abort), one that asks ifAvailable gets null
const lockHeld = (held) => ({
  request(name, opts, cb) {
    if (!held) return Promise.resolve(cb({ name }));
    if (opts.signal) return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    return Promise.resolve(cb(null));
  },
});
const boot = async (query, held) => {
  navigator.locks = lockHeld(held);
  const host = { query: new URLSearchParams(query), info: {}, memData: false, lines: [] };
  host.out = (t) => host.lines.push(t);
  await disk.openDisks(host, { settings: {}, opfsData: false });
  return host;
};
let h = await boot('', false);
check('this tab owns the saved disk: no memory mark', h.info.diskMode !== 'memory', `diskMode ${h.info.diskMode}`);
h = await boot('', true);
check(
  'another tab has the saved disk: diskMode memory with a reason (and the yellow line)',
  h.info.diskMode === 'memory' && /another tab/.test(h.info.diskWhy || '') && /\x1b\[33m/.test(h.lines.join('')),
  `diskMode ${h.info.diskMode}, why ${h.info.diskWhy}, ${h.lines.length} lines`,
);
h = await boot('data=0', false);
check(
  '?data=0: diskMode memory with a reason',
  h.info.diskMode === 'memory' && /data=0/.test(h.info.diskWhy || ''),
  `${h.info.diskMode} ${h.info.diskWhy}`,
);
const k = fs.readFileSync('uk-kernel.js', 'utf8'),
  u = fs.readFileSync('unkernel.js', 'utf8');
const bf1 = u.slice(u.indexOf('function restartInMemory'), u.indexOf('const old = host.vm;'));
check(
  'disk not attached (uk-kernel.js) and BF1 (unkernel.js) set the same mark; BF1 lines are yellow, not dim',
  /dataInMemory\(host, '[^']+'\)/.test(k.slice(k.indexOf('not attached persistently/'))) &&
    /dataInMemory\(host, '[^']+'\)/.test(bf1) &&
    !/host\.dim\(/.test(bf1) &&
    /x1b\[33m/.test(bf1),
  'a call or the colour is missing',
);

// the page: diskMark from app/notices.js with a stand-in bar
const src = fs.readFileSync('app/notices.js', 'utf8');
const a = src.indexOf('let diskMemShown');
const el = (text) => ({
  textContent: text,
  title: '',
  cls: new Set(),
  classList: {
    toggle(c, on) {
      on ? this.owner.cls.add(c) : this.owner.cls.delete(c);
    },
  },
});
const ind = el(''),
  save = el('Save files now');
ind.classList.owner = ind;
save.classList.owner = save;
const win = { __uk: {} };
const docu = { querySelector: (q) => (q === '#ukbar [data-k=disk]' ? ind : null) };
const $ = (id) => (id === 'save' ? save : null);
const diskMark =
  a < 0 ? () => {} : new Function('window', 'document', '$', src.slice(a) + '; return diskMark;')(win, docu, $);
const marked = () =>
  ind.cls.has('disk-mem') && save.cls.has('disk-mem') && /NOT saved/.test(ind.title) && /⚠/.test(save.textContent);
diskMark();
check(
  'saved disk: no mark',
  !marked() && save.textContent === 'Save files now',
  `"${save.textContent}" ${[...ind.cls]}`,
);
win.__uk = { diskMode: 'memory', diskWhy: 'another tab has the saved disk' };
diskMark();
check(
  '/data in memory: Disk indicator and Save files now are marked, with the reason',
  marked() && /another tab/.test(ind.title),
  `${[...ind.cls]} "${ind.title}" "${save.textContent}"`,
);
save.textContent = 'x';
diskMark();
check(
  'the mark stays and the page is not written again while nothing changes',
  save.textContent === 'x',
  `"${save.textContent}"`,
);
const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} disk-memory-mark: ${res.length - bad}/${res.length} cases`);
process.exit(bad ? 1 : 0);
