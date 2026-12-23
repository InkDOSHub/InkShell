// For mnt-files.mjs: a folder handle of the browser kept in memory, and a plain model of a folder to compare with.

export const DAY = 1.7e12; // the time of every file

// ---- The folder handle; `log` keeps what was asked of it ----

export const domError = (name) => Object.assign(new Error(name), { name });

class FakeFile {
  constructor(folder, name, data) {
    this.kind = 'file';
    this.folder = folder;
    this.name = name;
    this.data = data;
    if (folder.can.move) this.move = (to, name) => this.moveTo(to, name);
    if (folder.can.sync) this.createSyncAccessHandle = () => this.openSync();
  }
  get log() {
    return this.folder.can.log;
  }
  async moveTo(folder, name) {
    this.folder.children.delete(this.name);
    folder.children.set(name, this);
    this.folder = folder;
    this.name = name;
  }
  async getFile() {
    return new File([this.data], this.name, { lastModified: DAY });
  }
  resize(size) {
    const next = new Uint8Array(size);
    next.set(this.data.subarray(0, size));
    return next;
  }
  async createWritable({ keepExistingData = false } = {}) {
    this.log.push(keepExistingData ? 'open' : 'open empty');
    const copy = new FakeFile({ can: {} }, this.name, keepExistingData ? this.data.slice() : new Uint8Array(0));
    let end = 0;
    return {
      write: async (what) => {
        if (this.folder.can.full) throw domError('QuotaExceededError');
        if (what.type === 'truncate') {
          this.log.push(`size ${what.size}`);
          copy.data = copy.resize(what.size);
          return;
        }
        const { position = end, data = what } = what;
        this.log.push(`write ${position}+${data.length}`);
        end = position + data.length;
        if (end > copy.data.length) copy.data = copy.resize(end);
        copy.data.set(data, position);
      },
      close: async () => {
        this.log.push('close');
        this.data = copy.data;
      },
      abort: async () => this.log.push('abort'),
    };
  }
  async openSync() {
    const { log } = this;
    log.push('open sync');
    return {
      read: (into, { at }) => into.set(this.data.subarray(at, at + into.length)),
      write: (data, { at }) => {
        log.push(`write ${at}+${data.length}`);
        if (at + data.length > this.data.length) this.data = this.resize(at + data.length);
        this.data.set(data, at);
        return data.length;
      },
      truncate: (size) => {
        log.push(`size ${size}`);
        this.data = this.resize(size);
      },
      flush: () => log.push('flush'),
      close: () => log.push('close'),
    };
  }
}

class FakeFolder {
  /** `can`: { log, move, sync, full, fail } is shared by every folder and file of one tree. */
  constructor(name, can) {
    this.kind = 'directory';
    this.name = name;
    this.can = can;
    this.children = new Map();
  }
  find(name, kind, create) {
    if (this.can.fail) throw domError(this.can.fail);
    const child = this.children.get(name);
    if (child && child.kind !== kind) throw domError('TypeMismatchError');
    if (!child && !create) throw domError('NotFoundError');
    return child;
  }
  async getFileHandle(name, { create = false } = {}) {
    if (!this.find(name, 'file', create)) this.children.set(name, new FakeFile(this, name, new Uint8Array(0)));
    return this.children.get(name);
  }
  async getDirectoryHandle(name, { create = false } = {}) {
    if (!this.find(name, 'directory', create)) this.children.set(name, new FakeFolder(name, this.can));
    return this.children.get(name);
  }
  async removeEntry(name) {
    if (!this.children.has(name)) throw domError('NotFoundError');
    this.can.log.push(`remove ${name}`);
    this.children.delete(name);
  }
  async *entries() {
    yield* this.children;
  }
}

export function folderWith(files, abilities = {}) {
  const root = new FakeFolder('picked', { log: [], ...abilities });
  for (const [path, data] of Object.entries(files)) {
    const parts = path.split('/');
    let folder = root;
    for (const name of parts.slice(0, -1)) {
      if (!folder.children.has(name)) folder.children.set(name, new FakeFolder(name, root.can));
      folder = folder.children.get(name);
    }
    const name = parts.at(-1);
    folder.children.set(name, new FakeFile(folder, name, data.slice()));
  }
  return root;
}
/** What the folder holds: { path: bytes, 'path/': null for a folder }. */
export function contents(folder, at = '') {
  const found = {};
  for (const [name, child] of folder.children) {
    if (child.kind === 'file') found[at + name] = child.data;
    else Object.assign(found, { [`${at + name}/`]: null }, contents(child, `${at + name}/`));
  }
  return found;
}
// ---- The model ----

/** The same calls as an `Fs`, on a plain Map: { path: bytes, 'path/': null }. Throws the code that is expected. */
export class Model {
  constructor(files) {
    this.files = new Map(Object.entries(files));
    this.files.set('d/', null);
  }
  need(path) {
    if (!this.files.has(path)) throw Object.assign(new Error(), { code: 'ENOENT' });
    return this.files.get(path);
  }
  parent(path) {
    const slash = path.slice(0, -1).lastIndexOf('/'); // a folder's own name ends with one
    if (slash > 0) this.need(path.slice(0, slash + 1));
  }
  resize(path, size) {
    const next = new Uint8Array(size);
    next.set(this.need(path).subarray(0, size));
    this.files.set(path, next);
    return next;
  }
  write(path, off, data) {
    this.resize(path, Math.max(this.need(path).length, off + data.length)).set(data, off);
  }
  add(path, data) {
    if (this.files.has(path)) throw Object.assign(new Error(), { code: 'EEXIST' });
    this.parent(path);
    this.files.set(path, data);
  }
  remove(path) {
    this.need(path);
    this.files.delete(path);
  }
  rename(from, to) {
    const data = this.need(from);
    this.parent(to);
    this.files.delete(from);
    this.files.set(to, data);
  }
  list(folder) {
    const inside = [...this.files.keys()].filter((p) => p.startsWith(folder) && p !== folder);
    const names = inside.map((p) => p.slice(folder.length)).filter((p) => !p.slice(0, -1).includes('/'));
    return names.map((p) => (p.endsWith('/') ? `${p.slice(0, -1)} dir` : `${p} file`)).sort();
  }
}
