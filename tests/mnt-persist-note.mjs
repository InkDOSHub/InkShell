// SEC-PERSIST: when the browser's storage fails, the overlay of a mounted folder keeps its changes only in memory
// (mnt-store.js, storage() === 'memory'): they are lost when the tab closes. app/mount-changes.js must say so at once
// (one yellow terminal line + a mark on the Save changes button), keep the mark while it lasts (no repeated lines, the store
// is asked to try again), and clear it only when storage() is back to 'indexeddb' (a confirmed write took every change).
// Runs app/mount-changes.js in a Node vm with a stand-in page (no browser).   node tests/mnt-persist-note.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const lines = [];
const button = { hidden: true, textContent: 'Save changes of mounted folders', style: { color: '' }, title: '' };
const store = { kind: 'indexeddb', retries: 0 };
const overlay = {
  storage: () => store.kind,
  retry: async () => {
    store.retries++;
    return store.kind === 'indexeddb';
  },
  changes: () => [],
};
const page = { overlays: { '/mnt/pics': overlay } };
const ctx = vm.createContext({
  $: (id) => (id === 'msave' ? button : null),
  term: { write: (t) => lines.push(t), focus() {} },
  window: { __uk: page },
  navigator: {},
  document: {},
  setInterval: () => 0,
  console,
});
vm.runInContext(fs.readFileSync('app/mount-changes.js', 'utf8'), ctx, { filename: 'app/mount-changes.js' });
const poll = () => vm.runInContext('refreshSave()', ctx);
const res = [];
const check = (name, ok, got) => {
  res.push(!!ok);
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + got));
};
const warned = (s) => /\x1b\[33m/.test(s) && /pics/.test(s) && /LOST/.test(s);
const marked = () => /NOT kept/.test(button.textContent) && !!button.style.color;

poll();
check(
  'storage works: no warning, button as before',
  !lines.length && !marked() && !button.hidden,
  `${lines.length} lines, "${button.textContent}"`,
);

store.kind = 'memory';
poll();
check('storage fails: one yellow terminal line at once', lines.length === 1 && warned(lines[0]), JSON.stringify(lines));
check(
  'storage fails: the Save changes button is marked',
  marked(),
  `"${button.textContent}" color "${button.style.color}"`,
);

for (let i = 0; i < 5; i++) poll();
check(
  'while it lasts: no repeated lines, mark kept, the store is asked to try again',
  lines.length === 1 && marked() && store.retries >= 5,
  `${lines.length} lines, marked ${marked()}, ${store.retries} retries`,
);

store.kind = 'indexeddb';
poll();
check(
  'confirmed recovery: one line, mark cleared',
  lines.length === 2 &&
    /again/.test(lines[1]) &&
    !warned(lines[1]) &&
    !marked() &&
    button.textContent === 'Save changes of mounted folders',
  `${JSON.stringify(lines.slice(1))}, "${button.textContent}"`,
);

store.kind = 'memory';
poll();
delete page.overlays['/mnt/pics'];
poll();
check(
  'folder gone (Erase) while failing: no mark left behind',
  !marked() && button.hidden,
  `"${button.textContent}", hidden ${button.hidden}`,
);

const bad = res.filter((x) => !x).length;
console.log('=== SUMMARY ===');
console.log(`${bad ? 'FAIL' : 'OK'} mnt-persist-note: ${res.length - bad}/${res.length} cases`);
process.exit(bad ? 1 : 0);
