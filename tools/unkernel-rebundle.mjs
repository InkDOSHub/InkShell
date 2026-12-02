// Item S2: puts a rebuilt kernel (tools/unkernel-kernel.sh) into the npm bundle unkernel.wasm, keeping its base initramfs,
// command line and data disk template byte for byte (custom sections unkernel.initrd/.cmdline/.datadisk), and makes the
// SMP patch again against the rebuilt SMP kernel. Uses upstream's own bundle.mjs (pithings/unkernel, MIT).
// usage: node tools/unkernel-rebundle.mjs <unkernel checkout> <npm unkernel.wasm> <kernel-up.wasm> <kernel-smp.wasm> -o <out.wasm>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const a = process.argv.slice(2), o = a.indexOf('-o');
if (a.length !== 6 || o !== 4) { console.error('usage: unkernel-rebundle.mjs <uk> <old.wasm> <up.wasm> <smp.wasm> -o <out.wasm>'); process.exit(2); }
const [uk, oldPath, upPath, smpPath] = a, out = a[5];
const B = await import(pathToFileURL(path.resolve(uk, 'kernel/tools/bundle.mjs')).href);
const old = fs.readFileSync(oldPath), up = fs.readFileSync(upPath), smp = fs.readFileSync(smpPath);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// payload of each custom section unkernel.*
function payloads(w) {
  const r = {};
  for (const s of B.sections(w)) {
    if (s.id !== 0 || !s.name.startsWith('unkernel.')) continue;
    let p = s.start + 1;
    const leb = () => { let v = 0, m = 1, c; do { c = w[p++]; v += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return v; };
    leb(); const n = leb(); p += n;
    r[s.name] = w.subarray(p, s.end);
  }
  return r;
}
const was = payloads(old);
for (const k of Object.keys(was)) console.log(`old ${k}: ${was[k].length} bytes`);
const initrd = was[B.INITRD_SECTION], cmdline = was[B.CMDLINE_SECTION], datadisk = was[B.DATADISK_SECTION];
if (!initrd || !cmdline || !datadisk) throw new Error('the old bundle lacks initrd, cmdline or datadisk');
const oi = B.kernelInfo(old), ni = B.kernelInfo(up);
console.log('old kernel:', JSON.stringify(oi));
console.log('new kernel:', JSON.stringify(ni));
if (oi.abi !== ni.abi) throw new Error(`KW_ABI_VERSION differs: old ${oi.abi}, new ${ni.abi} (the npm SDK must match)`);
if (oi.memory64 !== ni.memory64) throw new Error('memory index type differs');
// the initrd is stored as it was (--no-gzip upstream; gzip false keeps it as is either way)
const r = B.bundle(up, initrd, { cmdline: new TextDecoder().decode(cmdline), datadisk, gzip: false, smp });
if (r.smpSkipped) throw new Error('no SMP patch: ' + r.smpSkipped);
const now = payloads(r.bytes);
for (const k of [B.INITRD_SECTION, B.CMDLINE_SECTION, B.DATADISK_SECTION])
  if (!Buffer.from(now[k]).equals(Buffer.from(was[k]))) throw new Error(k + ' changed');
fs.writeFileSync(out, r.bytes);
console.log(`new bundle ${out}: ${r.bytes.length} bytes (kernel ${r.kernelBytes}, SMP patch ${r.smpPatchBytes}); initrd, cmdline and data disk template identical`);
console.log(`sha256 old ${sha(old)}\nsha256 new ${sha(r.bytes)}`);
