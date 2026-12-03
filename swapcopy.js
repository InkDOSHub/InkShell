/* item F3 (measure only): what the swap disk path allocates in the SDK's kernel Worker, and a minimal reuse patch.
   The SDK's block driver (class `s`, `submit()`) and its OPFS disk (class `F`: read()/write()) live in the same inline Worker string
   as the Wisp stack (the string that starts with the unkernel-worker:web marker in vendor/unkernel/web.mjs). Per block request (one swap page-out or
   page-in batch) the stock code allocates:
     submit(): k.dv() (new DataView) + k.u8() (new Uint8Array over the guest Memory), 2 BigInts + 1 subarray per segment, the segment array;
     F.write()/F.read(): #g() (an array plus a 4-array per extent chunk), a subarray per chunk, closures, the {at} option object of every
     sync-handle read/write, a second subarray in M() (read loop). With the swap disk's first GiB pre-opened (S3) there is NO slice() copy of the data.
   Here, before the SDK builds its Worker, `Blob` is wrapped and the worker source is edited in memory (exact match, all or nothing; vendor/ untouched):
     ?swapcopy=stat : counters only (ops, segments, bytes, async waits) pushed to the page over a BroadcastChannel (window.__uk.swapcopy.stats);
     ?swapcopy=1    : counters + reuse: cached Kernel.u8()/dv() views, no subarray when a chunk is the whole buffer (F.write, F.read, M).
   Default off; nothing changes without the toggle. */
export const SWAPCOPY_DEFAULT = '';

const PREFIX = `const __inkS={ops:0,rd:0,wr:0,segs:0,wait0:0,c:(()=>{try{return new BroadcastChannel('inksoc-swapcopy')}catch(e){return null}})(),
o(d,i,s,c){this.ops++;i===0?this.rd++:i===1&&this.wr++;this.segs+=s;if(!(this.ops&63)&&this.c){let t=d.stats,u=c&&c.stats||{};this.c.postMessage({ops:this.ops,rd:this.rd,wr:this.wr,segs:this.segs,bytesRead:t.bytesRead,bytesWritten:t.bytesWritten,async:t.async,waits:u.waits,opens:u.opens,evictions:u.evictions})}}};
`;

// [name, group, find, replace]; each find must occur exactly once in the worker source
const PATCHES = [
  ['count ops', 'stat',
    's=t.getUint32(n+24,!0),c=this.disks[r];',
    's=t.getUint32(n+24,!0),c=this.disks[r];__inkS.o(this,i,s,c);'],
  ['u8/dv cached views', 'copy',
    'u8(){return new Uint8Array(this.memory.buffer)}dv(){return new DataView(this.memory.buffer)}',
    'u8(){let b=this.memory.buffer,c=this._u8;return c&&c.buffer===b?c:this._u8=new Uint8Array(b)}dv(){let b=this.memory.buffer,c=this._dv;return c&&c.buffer===b?c:this._dv=new DataView(b)}'],
  ['F.write no subarray for a whole chunk', 'copy',
    'let r=this.#f(t,!0)?e.subarray(a,o):e.slice(a,o)',
    'let r=this.#f(t,!0)?(a===0&&o===e.length?e:e.subarray(a,o)):e.slice(a,o)'],
  ['F.read no subarray for a whole chunk', 'copy',
    'let r=e.subarray(a,o),s=e=>{let t=e?M(e,r,i):0;',
    'let r=a===0&&o===e.length?e:e.subarray(a,o),s=e=>{let t=e?M(e,r,i):0;'],
  ['M no subarray on the first read', 'copy',
    'let i=e.read(t.subarray(r),{at:n+r})',
    'let i=e.read(r===0?t:t.subarray(r),{at:n+r})'],
];

// mode: 'stat' = counters only; anything else true = counters + reuse. Returns { code, applied, missed }
export function patchWorker(src, mode) {
  const want = mode === 'stat' ? ['stat'] : ['stat', 'copy'];
  const groups = {};
  for (const p of PATCHES) if (want.includes(p[1])) (groups[p[1]] = groups[p[1]] || []).push(p);
  let code = src; const applied = [], missed = [];
  for (const g of Object.values(groups)) {
    const ok = g.every((p) => src.split(p[2]).length === 2);
    if (!ok) { missed.push(...g.map((p) => p[0])); continue; }
    for (const p of g) { code = code.replace(p[2], () => p[3]); applied.push(p[0]); }
  }
  if (applied.length) code = code.replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + PREFIX);
  return { code, applied, missed };
}

// wraps Blob so the SDK's worker source is patched on its way into `new Blob([code])`; fills info (window.__uk.swapcopy)
export function install(info, mode) {
  const B0 = window.Blob;
  info.on = true; info.mode = mode; info.patched = 0; info.applied = []; info.missed = []; info.stats = null;
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('/*unkernel-worker:web*/')) {
        try { const r = patchWorker(parts[0], mode); parts = [r.code]; info.patched++; info.applied = r.applied; info.missed = r.missed; } catch (e) { info.error = String(e && e.message || e); }
      }
      super(parts, opts);
    }
  };
  try { const bc = new BroadcastChannel('inksoc-swapcopy'); bc.onmessage = (e) => { info.stats = e.data; }; } catch (e) {}
}
