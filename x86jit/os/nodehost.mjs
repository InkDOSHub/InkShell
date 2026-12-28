// What: the Node host of run-node.mjs: read-only host files for the in-memory file system (os/files.mjs lookup), readlink.
// Next: run-node.mjs (the first process) and os/proc2-worker.mjs (the child processes of X86_MEM=wine) both use it.
// MIT, clean room: written from the Node fs documentation and the Linux man pages stat(2), readlink(2).
import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';

const toStat = (st) => ({
  mode: Number(st.mode),
  size: Number(st.size),
  ino: st.ino,
  uid: Number(st.uid),
  gid: Number(st.gid),
  mtimeNs: st.mtimeNs,
  atimeNs: st.atimeNs,
  ctimeNs: st.ctimeNs,
});
const DEVS = { '1:3': 'null', '1:5': 'zero', '1:8': 'random', '1:9': 'urandom' }; // Linux mem-device numbers
export const host = {
  // PROTON-P1: the real link, or a negative errno (EINVAL: not a link, ENOENT: missing), as Linux's readlink
  readlink(path) {
    try {
      return readlinkSync(path);
    } catch (e) {
      return e.code === 'EINVAL'
        ? -22
        : e.code === 'ENOENT'
          ? -2
          : e.code === 'ENOTDIR'
            ? -20
            : e.code === 'EACCES'
              ? -13
              : -5;
    }
  },
  // X86-WINE-PROC (X86_MEM=wine only, os/proc2.mjs): lstat does not follow a final link
  lstat(path) {
    try {
      return toStat(lstatSync(path));
    } catch {
      return null;
    }
  },
  stat(path) {
    try {
      return toStat(statSync(path));
    } catch {
      return null;
    }
  },
  open(path) {
    try {
      const st = statSync(path, { bigint: true });
      if (st.isDirectory()) {
        const entries = [
          ['.', 4],
          ['..', 4],
          ...readdirSync(path, { withFileTypes: true }).map((d) => [
            d.name,
            d.isDirectory() ? 4 : d.isSymbolicLink() ? 10 : 8,
          ]),
        ];
        return { dir: true, entries, stat: toStat(st) };
      }
      // X86-DEVFILES: a character device is never read whole (/dev/urandom never ends); os/files.mjs serves the four
      // below on each read, any other one fails to open (ENXIO)
      if (st.isCharacterDevice())
        return { dev: DEVS[`${st.rdev >> 8n}:${st.rdev & 0xffn}`] || 'other', stat: toStat(st) };
      return { data: new Uint8Array(readFileSync(path)), stat: toStat(st) };
    } catch {
      return null;
    }
  },
};
