// The "?v=" references of the served files, as check-versions.mjs checks them and resolve-v.mjs resolves them.
import path from 'node:path';

const SKIP = /^(vendor|tests|tools|docs|\.github|catalog|overlay)\//; // not page code (vendor files are scanned as targets only)
const CODE = /\.(js|mjs|html|css|json|webmanifest)$/;
export const REF = /([A-Za-z0-9_./-]+\.(?:js|mjs|css|tar|wasm|json|html|png|svg|webmanifest))\?v=(\d+)/g;

export const isPageCode = (f) => CODE.test(f) && !SKIP.test(f);

// The served file that the reference `name` in the file `from` points to; null: not a file of this repository.
export function targetOf(from, name) {
  if (name.startsWith('/')) return null; // /assets/...: files of the Hub site
  // app/*.js are plain scripts: the browser reads the paths in them from the page, not from their folder
  const folder = from.startsWith('app/') ? '.' : path.posix.dirname(from);
  return path.posix.normalize(path.posix.join(folder, name));
}
