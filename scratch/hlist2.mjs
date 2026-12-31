import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const [out, script, ...rest] = process.argv.slice(2);
const L = [];
const Real = WebAssembly.Module;
WebAssembly.Module = function Module(b) {
  const u8 = b instanceof Uint8Array ? b : new Uint8Array(b.buffer || b);
  L.push(createHash('sha256').update(u8).digest('hex'));
  return new Real(b);
};
process.on('exit', () => writeFileSync(out, L.join('\n') + '\n'));
process.argv = [process.argv[0], resolve(script), ...rest];
await import(pathToFileURL(resolve(script)).href);
