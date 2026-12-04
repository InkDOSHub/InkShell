/* items H1 (measure) and H2 (default on in WebKit): make WebKit collect the Wisp garbage early with a short allocation burst.
   ?ukgc=off|worker|page (WebKit default: worker; elsewhere off). H1 [CI-WebKit 27.2], 60 MB wget stage peak PSS: off 1295/1162 MB,
   worker 834/911 (anon -350 MB), page mixed. The Wisp WebSocket lives in the SDK's inline kernel Worker (F1 finding), so
   the page never sees it (F2 hooked window.WebSocket: 0 bursts). Here `Blob` is wrapped before the SDK builds its Worker and a small
   prefix is put in front of the worker source: it wraps the Worker's WebSocket to count received bytes; every 16 MB received it runs
   a burst IN THE WORKER (mode worker) or asks the page to run the same burst (mode page). Burst = 48 x 1 MB ArrayBuffers (counted as
   extra memory by the JS heap, the trigger of a full collection) + 200k small objects, all dropped at once.
   H2 round 2: the peak moved to apk installs (disk writes, not only network), so a second trigger: a 1 s timer in the Worker that
   fires late (>= 60 ms: the kernel kept the Worker busy) 4 times runs the same burst (worker mode); an idle guest costs nothing.
   H3 (test): mode both = worker as above + the same busy timer on the page (its own JS heap: WASM programs, file channel, terminal).
   H3 round 2: ?ukgcmb=N = burst every N MB received (default 4, was 16; nodejs install = 25 MB in 6 s outran it).
   Counters go to the page over BroadcastChannel (window.__uk.gc).
   NET-AFTER (owner's iPhone 4/12: the self-test's 64 MB download stopped after 4-6 s in 4 of 5 runs): the last 8 WebSocket closes
   (code, reason) and Wisp CLOSE packets (reason byte: 0x02 voluntary, 0x03 network error, 0x43 timeout, 0x49 throttled) go in stats.closes. */
const EVERY = 2 << 20; // GC-RATE (#319, 320 MB, 4 runs each): whole-sequence peak 1 MB 1076, 2 MB 1085, 4 MB 1159 avg; 2 MB = same gain as 1 MB with half the bursts. H3 round 2: 4 MB (nodejs install 25 MB in 6 s): peak 1059 vs 1168 MB at 16 MB, ~4 ms per burst
const BURST = `(()=>{let a=[];for(let i=0;i<48;i++){let b=new Uint8Array(1<<20);b[0]=i;a.push(b)}let o=[];for(let i=0;i<200000;i++)o.push({i});return a.length+o.length})()`;
const prefix = (mode, every) => `const __inkGC=(()=>{const c=(()=>{try{return new BroadcastChannel('inksoc-gc')}catch(e){return null}})();
const s={mode:${JSON.stringify(mode)},rx:0,next:${every},bursts:0,ms:0,sockets:0,closes:[]};
const P=()=>{if(c)c.postMessage({stats:{mode:s.mode,rxMB:Math.round(s.rx/1048576),bursts:s.bursts,busyBursts:s.busyBursts||0,ms:Math.round(s.ms),sockets:s.sockets,closes:s.closes}})};
const K=(o)=>{o.t=Math.round(performance.now()/1000);o.rxKB=Math.round(s.rx/1024);s.closes.push(o);if(s.closes.length>8)s.closes.shift();P()};
const W=self.WebSocket;if(W){self.WebSocket=class extends W{constructor(...a){super(...a);s.sockets++;this.addEventListener('close',(e)=>K({ws:e.code,why:String(e.reason||'').slice(0,40),clean:e.wasClean}));this.addEventListener('message',(e)=>{
const d=e.data;s.rx+=d&&(d.byteLength||d.size||d.length)||0;if(d instanceof ArrayBuffer&&d.byteLength>=6&&d.byteLength<16){const u=new Uint8Array(d);if(u[0]===4)K({wisp:'0x'+u[5].toString(16),sid:u[1]|u[2]<<8|u[3]<<16})}if(s.rx<s.next)return;s.next=s.rx+${every};
if(s.mode!=='page'){const t=performance.now();${BURST};s.ms+=performance.now()-t;s.bursts++}else if(c)c.postMessage({burst:1});
if(c)c.postMessage({stats:{mode:s.mode,rxMB:Math.round(s.rx/1048576),bursts:s.bursts,busyBursts:s.busyBursts||0,ms:Math.round(s.ms),sockets:s.sockets}})})}}}
let last=performance.now(),busy=0;setInterval(()=>{const n=performance.now(),late=n-last-1000;last=n;if(late<60)return;
if(++busy<4)return;busy=0;if(s.mode!=='page'){const t=performance.now();${BURST};s.ms+=performance.now()-t;s.busyBursts=(s.busyBursts||0)+1}
if(c)c.postMessage({stats:{mode:s.mode,rxMB:Math.round(s.rx/1048576),bursts:s.bursts,busyBursts:s.busyBursts||0,ms:Math.round(s.ms),sockets:s.sockets}})},1000);
return s})();
`;

export function install(mode, info, every = EVERY) {
  const B0 = window.Blob;
  Object.assign(info, { mode, everyMB: every >> 20, patched: 0, pageBursts: 0, pageMs: 0, stats: null });
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('/*unkernel-worker:web*/')) {
        parts = [parts[0].replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + prefix(mode, every))]; info.patched++;
      }
      super(parts, opts);
    }
  };
  if (mode === 'both') {
    let last = performance.now(), busy = 0;
    setInterval(() => { const n = performance.now(), late = n - last - 1000; last = n; if (late < 60 || ++busy < 4) return; busy = 0; const t = performance.now(); (0, eval)(BURST); info.pageMs += performance.now() - t; info.pageBursts++; }, 1000);
  }
  try {
    const bc = new BroadcastChannel('inksoc-gc');
    bc.onmessage = (e) => {
      if (e.data && e.data.stats) info.stats = e.data.stats;
      if (e.data && e.data.burst && mode === 'page') { const t = performance.now(); (0, eval)(BURST); info.pageMs += performance.now() - t; info.pageBursts++; }
    };
  } catch (e) {}
}
