/* item F1: fewer JS copies on the Wisp receive path, in the kernel Worker, without editing vendor/ (tools/vendor-unkernel.sh --check
   keeps it byte-equal to the npm package).
   Where the garbage is (F2/F1 findings): the Wisp WebSocket, the TCP stack (NetStack) and the NIC queue all live in the SDK's inline
   Worker (source starts with unkernel-worker:web, a minified string inside vendor/unkernel/web.mjs that goes through `new Blob([code])`), so nothing on the
   page (window.WebSocket) ever sees them. Per byte received: the WebSocket's own ArrayBuffer (kept), plus one new Uint8Array + ArrayBuffer
   wrapper + DataView per ~1.5 KB frame (NetStack.ipFrame), plus a new view of the guest Memory in every driver call (Kernel.u8()).
   Here: before the SDK builds its Worker, `Blob` is wrapped; the one worker source string is edited in memory (exact-match replacements, all
   or nothing per group; an unmatched group leaves that part stock) so that:
     - frames are built in pooled 2 KB buffers (zeroed first, same bytes as a fresh array) and given back after wasm_driver_net_recv copied them
       into the guest memory;
     - Kernel.u8()/dv() reuse their view until the Memory buffer changes;
     - wasm_driver_net_recv copies the frame without a subarray view when it fits.
   ?wispcopy=0|1 (default WISPCOPY_DEFAULT). Only the Worker kernel (WebKit default: swap disk) is covered; the kernel in the page imports
   core.mjs as a module and cannot be edited this way. */
export const WISPCOPY_DEFAULT = false;

const SLAB = 2048;
// shared by the patches: pool of frame slabs (+ a counter pushed to the page every 8192 frames: BroadcastChannel in the Worker)
const PREFIX = `const __inkW={p:[],n:0,k:0,m:0,c:(()=>{try{return new BroadcastChannel('inksoc-wispcopy')}catch(e){return null}})(),
take(){let s=this.p.pop();if(s)this.k++;else{let b=new ArrayBuffer(${SLAB});s={b,d:new DataView(b),f:0};b.s=s;this.m++}s.f=1;if(!(++this.n&8191)&&this.c)this.c.postMessage({n:this.n,reused:this.k,made:this.m});return s},
free(a){let b=a.buffer,s=b.s;if(s&&s.f&&a.byteOffset===0){s.f=0;if(this.p.length<512)this.p.push(s)}}};
`;

// [name, group, find, replace]; each find must occur exactly once in the worker source
const PATCHES = [
  ['ipFrame pooled', 'pool',
    'ipFrame(e,t,n,r,i=this.guestMac){let a=new Uint8Array(34+r);a.set(i,0),a.set(this.gwMac,6),a[12]=8,a[13]=0;let o=new DataView(a.buffer);return',
    `ipFrame(e,t,n,r,i=this.guestMac){let a,o;if(34+r<=${SLAB}){let s=__inkW.take();a=new Uint8Array(s.b,0,34+r);a.fill(0);o=s.d}else{a=new Uint8Array(34+r);o=new DataView(a.buffer)}a.set(i,0),a.set(this.gwMac,6),a[12]=8,a[13]=0;return`],
  ['net_recv gives the slab back', 'pool',
    'wasm_driver_net_recv(t,n){let r=e.netRx.shift();return r?(t&&e.u8().set(r.subarray(0,Number(n)),Number(t)),BigInt(r.length)):0n}',
    'wasm_driver_net_recv(t,n){let r=e.netRx.shift();if(!r)return 0n;let l=r.length;t&&e.u8().set(l<=Number(n)?r:r.subarray(0,Number(n)),Number(t));__inkW.free(r);return BigInt(l)}'],
  ['u8/dv cached views', 'views',
    'u8(){return new Uint8Array(this.memory.buffer)}dv(){return new DataView(this.memory.buffer)}',
    'u8(){let b=this.memory.buffer,c=this._u8;return c&&c.buffer===b?c:this._u8=new Uint8Array(b)}dv(){let b=this.memory.buffer,c=this._dv;return c&&c.buffer===b?c:this._dv=new DataView(b)}'],
];

// returns { code, applied: [names], missed: [names] }; code is the source unchanged when nothing matched
export function patchWorker(src) {
  const groups = {};
  for (const p of PATCHES) (groups[p[1]] = groups[p[1]] || []).push(p);
  let code = src; const applied = [], missed = [];
  let usesPool = false;
  for (const g of Object.values(groups)) {
    const ok = g.every((p) => src.split(p[2]).length === 2);
    if (!ok) { missed.push(...g.map((p) => p[0])); continue; }
    for (const p of g) { code = code.replace(p[2], () => p[3]); applied.push(p[0]); }
    if (g[0][1] === 'pool') usesPool = true;
  }
  if (usesPool) code = code.replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + PREFIX);
  return { code, applied, missed };
}

// wraps Blob so the SDK's worker source is patched on its way into `new Blob([code])`; fills info (window.__uk.wispcopy)
export function install(info) {
  const B0 = window.Blob;
  info.on = true; info.patched = 0; info.applied = []; info.missed = []; info.stats = null;
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('/*unkernel-worker:web*/')) {
        try { const r = patchWorker(parts[0]); parts = [r.code]; info.patched++; info.applied = r.applied; info.missed = r.missed; } catch (e) { info.error = String(e && e.message || e); }
      }
      super(parts, opts);
    }
  };
  try { const bc = new BroadcastChannel('inksoc-wispcopy'); bc.onmessage = (e) => { info.stats = e.data; }; } catch (e) {}
}
