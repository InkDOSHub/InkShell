// What: hashes every wasm module the x86jit JIT compiles while another script runs, to prove a refactor emits the same code.
// Next: tests/run-insn.mjs and run-node.mjs are the scripts it wraps; core.mjs (jit/region.mjs) is where the modules come from.
//
// usage: node tests/region-hash.mjs SCRIPT [ARGS...]   (from x86jit/; e.g. tests/run-insn.mjs, or run-node.mjs ./7zzs i)
// Prints the number of modules and one SHA-256 over all their hashes in compile order. Run it on two versions of the
// code: the same line means the JIT built byte-identical modules. Test-only: the product code is not touched.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const [script, ...args] = process.argv.slice(2);
if (!script) {
  console.log('usage: node tests/region-hash.mjs SCRIPT [ARGS...]');
  process.exit(2);
}
const all = createHash('sha256');
let count = 0,
  bytes = 0;
const Real = WebAssembly.Module;
WebAssembly.Module = function Module(b) {
  const u8 = b instanceof Uint8Array ? b : new Uint8Array(b.buffer || b);
  all.update(createHash('sha256').update(u8).digest());
  count++;
  bytes += u8.length;
  return new Real(b);
};
process.on('exit', (code) => {
  console.log('=== SUMMARY ===');
  console.log(
    `${count > 0 ? 'OK  ' : 'FAIL'} REGION-HASH ${script} ${args.join(' ')}: ${count} modules, ${bytes} bytes, sha256 ${all.digest('hex')}, exit ${code}`,
  );
});
process.argv = [process.argv[0], resolve(script), ...args];
await import(pathToFileURL(resolve(script)).href);
