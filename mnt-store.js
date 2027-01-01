// What: keeps the changed parts of a picked folder in IndexedDB, or in memory (with a warning, retried) when that is missing or full.
// Never: give zeros or old bytes for a part that was stored: it reads back, or the read fails.
// mnt-store.js — where the overlay of a /mnt folder (mnt-overlay.js) keeps its 64 KB extents: IndexedDB, or RAM when
// IndexedDB is missing or full.
// MIT (InkShell). An extent that was stored must read back or the read must fail: never zeros or old bytes in its place.
import { err } from './mnt-common.js?v=3';

const LOCK = 'inkshell-mnt-'; // + session: a Web Lock held while its tab is open
const STORE = 'ext';
const DAY = 864e5;
const RETRY_MS = 15000; // SEC-PERSIST: while changes are only in RAM, IndexedDB is tried again at most this often
const sessionTime = (ms) => String(ms).padStart(13, '0');
const request = (r) =>
  new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

/** Sessions older than a day go away, unless their tab is still open (it holds the session's lock). */
async function removeOldSessions(db) {
  const { locks } = navigator;
  if (!locks || !locks.query) return; // cannot tell an open tab from a closed one: keep
  const { held } = await locks.query();
  const live = new Set((held || []).map((l) => l.name));
  const store = () => db.transaction(STORE, 'readwrite').objectStore(STORE);
  const old = await request(store().getAllKeys(IDBKeyRange.upperBound(sessionTime(Date.now() - DAY) + '~')));
  for (const s of new Set(old.map((key) => key.split(':').slice(0, 2).join(':'))))
    if (!live.has(LOCK + s)) await request(store().delete(IDBKeyRange.bound(s + ':', s + ':~')));
}

export class ExtentStore {
  constructor() {
    this.session = sessionTime(Date.now()) + ':' + Math.random().toString(36).slice(2, 8);
    this.mem = new Map();
    this.connection = null; // Promise of the database, or of null when there is none
    this.first = true;
    this.gone = false; // Erase (app.js): this page writes nothing more, not even a flush that is still running
    this.dead = false; // a write to IndexedDB failed: new writes stay in RAM (what it already holds is still read from it)
    this.lastTry = 0; // SEC-PERSIST: when retry() last tried IndexedDB
    this.trying = null; // the retry() that is running
  }
  key(id, x) {
    return this.session + ':' + id + ':' + x;
  }
  db() {
    return this.connection || (this.connection = new Promise((res) => this.connect(res)));
  }
  connect(res) {
    try {
      if (typeof indexedDB === 'undefined') return res(null);
      if (this.first && typeof navigator !== 'undefined' && navigator.locks)
        navigator.locks.request(LOCK + this.session, () => new Promise(() => {})).catch(() => {}); // held until the tab ends
      const rq = indexedDB.open('inkshell-mnt-overlay', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
      rq.onsuccess = () => {
        if (this.first) removeOldSessions(rq.result).catch(() => {}); // old sessions only: tried again next time
        this.first = false;
        res(rq.result);
      };
      rq.onerror = () => res(null);
      rq.onblocked = () => res(null);
    } catch (e) {
      res(null);
    }
  }
  /** One step; a lost connection (iOS drops it in the background) is opened again once. */
  async run(mode, fn) {
    for (let again = false; ; again = true) {
      const p = this.db(),
        d = await p;
      if (!d || this.gone) throw err('EIO', 'no IndexedDB');
      let t = null;
      try {
        t = d.transaction(STORE, mode);
        const end =
          mode === 'readwrite' &&
          new Promise((res, rej) => {
            t.oncomplete = res;
            t.onabort = () => rej(t.error || err('EIO'));
          });
        if (end) end.catch(() => {}); // awaited below; this only avoids an unhandled rejection meanwhile
        const v = await request(fn(t.objectStore(STORE)));
        if (end) await end; // a full storage can fail only here, at the commit
        return v;
      } catch (e) {
        if (again || [e, t && t.error].some((x) => x && x.name === 'QuotaExceededError')) throw e; // full: some browsers say so only on the transaction
        if (this.connection === p) this.connection = null;
      }
    }
  }
  /** 'memory' while any change lives only in RAM (it is lost when the tab closes): the page warns (app/mount-changes.js). */
  kind() {
    return this.dead || this.mem.size || typeof indexedDB === 'undefined' ? 'memory' : 'indexeddb';
  }
  /** SEC-PERSIST: tries IndexedDB again (at most once per RETRY_MS unless forced) and moves the RAM-only changes there,
   *  each one leaving RAM only after its write committed. True when nothing is left only in RAM. */
  async retry(force) {
    while (this.trying) await this.trying; // one try at a time; a forced one runs after it
    if (!this.dead && !this.mem.size) return true;
    if (this.gone || typeof indexedDB === 'undefined') return false;
    if (!force && Date.now() - this.lastTry < RETRY_MS) return false;
    this.lastTry = Date.now();
    this.trying = this.moveToDb().finally(() => (this.trying = null));
    return this.trying;
  }
  async moveToDb() {
    try {
      const c = this.connection;
      if (c && !(await c)) this.connection = null; // the open failed before: open again
      if (!(await this.db())) return false;
      for (let n = 0; this.mem.size && n < 1e6; n++) {
        const [key, u8] = this.mem.entries().next().value;
        await this.run('readwrite', (s) => s.put(u8, key));
        if (this.mem.get(key) === u8) this.mem.delete(key); // a newer write of the same block stays for the next turn
      }
      this.dead = false;
      return !this.mem.size;
    } catch (er) {
      this.dead = true;
      return false;
    }
  }
  async get(id, x) {
    return this.mem.get(this.key(id, x)) || this.run('readonly', (s) => s.get(this.key(id, x))); // RAM first: it is newer
  }
  async put(id, x, u8) {
    const key = this.key(id, x);
    if (!this.dead && (await this.db())) {
      try {
        await this.run('readwrite', (s) => s.put(u8, key));
        this.mem.delete(key);
        return;
      } catch (er) {
        this.dead = true;
        this.lastTry = Date.now(); // it just failed: the next try waits RETRY_MS
      }
    }
    if (this.gone) return;
    this.mem.set(key, u8);
    this.retry().catch(() => {}); // the change stays in RAM and the page warns (kind()); not awaited: the guest's write does not wait for the move
  }
  forget() {
    this.gone = true;
    this.mem.clear();
  }
  /** Every extent of one file. */
  async drop(id) {
    const from = this.key(id, '');
    for (const key of [...this.mem.keys()]) if (key.startsWith(from)) this.mem.delete(key);
    if (await this.db()) {
      try {
        await this.run('readwrite', (s) => s.delete(IDBKeyRange.bound(from, from + '~')));
      } catch (er) {} // a deleted file's leftovers: never read again (ids are not reused), gone with the session after a day
    }
  }
}
