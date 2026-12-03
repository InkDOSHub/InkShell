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
export const UKGC_DEFAULT = '0'; // item F2 retake: forced GC bursts inside the Worker, ?ukgc=0|eden|clone|both (&ukgcmb=16 = MB received between bursts)

const SLAB = 2048;
// shared by the patches: pool of frame slabs (+ a counter pushed to the page every 8192 frames: BroadcastChannel in the Worker)
const PREFIX = `const __inkW={p:[],n:0,k:0,m:0,c:(()=>{try{return new BroadcastChannel('inksoc-wispcopy')}catch(e){return null}})(),
take(){let s=this.p.pop();if(s)this.k++;else{let b=new ArrayBuffer(${SLAB});s={b,d:new DataView(b),f:0};b.s=s;this.m++}s.f=1;if(!(++this.n&8191)&&this.c)this.c.postMessage({n:this.n,reused:this.k,made:this.m});return s},
free(a){let b=a.buffer,s=b.s;if(s&&s.f&&a.byteOffset===0){s.f=0;if(this.p.length<512)this.p.push(s)}}};
`;

// item F2 retake: rx byte counter on the Wisp socket (inside the Worker) + a GC burst every LIMIT bytes. Bursts run from setTimeout so they never
// sit inside a message handler; each one posts {bursts, rxMB} to the page (BroadcastChannel 'inksoc-ukgc') so the test can prove they fired.
const gcPrefix = (mode, mb) => `const __inkG={a:0,t:0,b:0,busy:0,err:'',c:(()=>{try{return new BroadcastChannel('inksoc-ukgc')}catch(e){return null}})(),
eden(){let x;for(let i=0;i<2e6;i++)x={a:i,b:[i]};return x},
clone(){let b=new ArrayBuffer(16<<20);new Uint8Array(b).fill(1);let c=structuredClone(b);new Uint8Array(c)[0]=2;let m=new MessageChannel();m.port1.onmessage=()=>m.port1.close();m.port2.postMessage(b.slice(0,1<<20));m.port2.close()},
rx(n){this.t+=n;this.a+=n;if(this.a>=${mb}*1048576&&!this.busy){this.a=0;this.busy=1;setTimeout(()=>{try{if('${mode}'!=='clone')this.eden();if('${mode}'!=='eden')this.clone()}catch(e){this.err=String(e&&e.message||e)}this.busy=0;this.b++;if(this.c)this.c.postMessage({bursts:this.b,rxMB:this.t>>20,err:this.err})},0)}}};
`;
const GCPATCH = ['wisp rx counter', 'gc',
  'n.onmessage=i=>{let o=new Uint8Array(i.data);if(a===n)return y(o);',
  'n.onmessage=i=>{__inkG.rx(i.data.byteLength|0);let o=new Uint8Array(i.data);if(a===n)return y(o);'];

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
export function patchWorker(src, opt = {}) {
  const groups = {};
  const list = [...(opt.copy === false ? [] : PATCHES), ...(opt.gc && opt.gc !== '0' ? [GCPATCH] : [])];
  for (const p of list) (groups[p[1]] = groups[p[1]] || []).push(p);
  let code = src; const applied = [], missed = [];
  let usesPool = false, usesGc = false;
  for (const g of Object.values(groups)) {
    const ok = g.every((p) => src.split(p[2]).length === 2);
    if (!ok) { missed.push(...g.map((p) => p[0])); continue; }
    for (const p of g) { code = code.replace(p[2], () => p[3]); applied.push(p[0]); }
    if (g[0][1] === 'pool') usesPool = true;
    if (g[0][1] === 'gc') usesGc = true;
  }
  if (usesPool) code = code.replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + PREFIX);
  if (usesGc) code = code.replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + gcPrefix(opt.gc, opt.mb || 16));
  return { code, applied, missed };
}

// wraps Blob so the SDK's worker source is patched on its way into `new Blob([code])`; fills info (window.__uk.wispcopy)
export function install(info, opt = {}) {
  const B0 = window.Blob;
  info.on = true; info.patched = 0; info.applied = []; info.missed = []; info.stats = null;
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('/*unkernel-worker:web*/')) {
        try { const r = patchWorker(parts[0], opt); parts = [r.code]; info.patched++; info.applied = r.applied; info.missed = r.missed; } catch (e) { info.error = String(e && e.message || e); }
      }
      super(parts, opts);
    }
  };
  try { const bc = new BroadcastChannel('inksoc-wispcopy'); bc.onmessage = (e) => { info.stats = e.data; }; } catch (e) {}
  try { const bg = new BroadcastChannel('inksoc-ukgc'); bg.onmessage = (e) => { info.gc = e.data; }; } catch (e) {}
}
