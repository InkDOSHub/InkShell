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
// item APK-RESUME (owner 7/12): the relay refuses CONNECTs past 60 per minute per session (Wisp CLOSE 0x49, the session stays) and
// the guest's retries then reset until the window ends. A session that threw 0x49 is closed the same way once idle (at most once
// per 3 s) so the SDK opens a new one with a fresh window; a socket closed (1006/1008) before it received anything (token refused)
// asks the page for a fresh token URL (needFresh).
// item NET-A1 (12/12, net2 red 23 of 30): a session that dies while a stream is open (the relay's CPU cap cuts a single long download,
// net2 A1: 1000 then 1006 at 146 MB) left the guest's TCP stream open: wget waited for its 300 s timeout. The SDK only learns that a
// stream ended from a Wisp CLOSE, so on a close with streams still open each one gets a CLOSE 0x03 (network error) first, as the relay
// would send: the guest's socket fails at once and wget -c / apk's resume (APK-RESUME2) continue on a new session.
// Round 2 (net2, 3 runs each, rotation on vs ?ukrot=0): the free CI relay also STALLS a fast download (~146 MB, no close, no data) in
// both modes (on: 3 of 3 runs, off: 1 of 3), so wget still hung 300 s. Stall watchdog: a session that was receiving fast (> 1 MB/s
// over its last 5 s window) and then gets no DATA for 20 s while streams are open is treated as dead the same way (round 3: the
// stalled relay keeps sending small packets, CONTINUE 9 bytes, so only messages > 16 bytes count; the Worker's timers were on time) (CLOSE 0x03 per
// stream, then closed): an interactive stream never receives that fast, a paused reader does not stop the WebSocket (Wisp has no
// download flow control), so only a dead relay path matches.
// item NET-FIX (owner 5/12): our relay's WebSocket session dies (1006) after ~180-240 MB (NET-AFTER2 [CI-WebKit]: 242 MB; owner's
// iPhone: 184 MB; fits the free plan's CPU cap per request). So a session that carried ROTATE bytes is closed by us when no stream is
// open (CONNECT/CLOSE seen in both directions) and it was quiet 1.5 s; the SDK opens a new one for the next stream. Round 2:
// the SDK forgot the socket only on its close event, which comes late (the relay does not answer the close), so the next stream went
// to the closing socket ("Connection reset"); now the SDK's onclose is called at once and taken off the socket. The relay token in
// the URL lives 10 min, so the page sends a fresh relay URL (relayUrl over the same channel) and a new socket to the same relay uses it.
const ROTATE = 96 << 20;
const BURST = `(()=>{let a=[];for(let i=0;i<48;i++){let b=new Uint8Array(1<<20);b[0]=i;a.push(b)}let o=[];for(let i=0;i<200000;i++)o.push({i});return a.length+o.length})()`;
const prefix = (mode, every, rot) => `const __inkGC=(()=>{const c=(()=>{try{return new BroadcastChannel('inksoc-gc')}catch(e){return null}})();
const s={mode:${JSON.stringify(mode)},rx:0,next:${every},bursts:0,ms:0,sockets:0,closes:[],rotations:0,fresh:0};
const P=()=>{if(c)c.postMessage({stats:{mode:s.mode,rxMB:Math.round(s.rx/1048576),bursts:s.bursts,busyBursts:s.busyBursts||0,ms:Math.round(s.ms),sockets:s.sockets,closes:s.closes,rotations:s.rotations,fresh:s.fresh,stalls:s.stalls||0,maxLate:s.maxLate||0,socks:s.socks||[]}})};
const K=(o)=>{o.t=Math.round(performance.now()/1000);o.rxKB=Math.round(s.rx/1024);s.closes.push(o);if(s.closes.length>16)s.closes.shift();P()};
let tok=null,thrAt=-1e9;const live=new Set();const R=(w,x)=>{live.delete(w);s.rotations++;K(x);const f=w.onclose;w.onclose=null;try{w.close(1000,'rotate')}catch(e){}if(f)try{f.call(w,new Event('close'))}catch(e){}};if(c)c.addEventListener('message',(e)=>{if(e.data&&e.data.relayUrl)tok=e.data.relayUrl});
const sid=(u)=>(u[1]|u[2]<<8|u[3]<<16|u[4]<<24)>>>0;
const Z=(w)=>{const m=w.__ink;if(!m.open.size)return;const ids=[...m.open];m.open.clear();for(const i of ids){const b=new Uint8Array([4,i&255,i>>>8&255,i>>>16&255,i>>>24&255,3]);try{w.dispatchEvent(new MessageEvent('message',{data:b.buffer}))}catch(x){}}};
const W=self.WebSocket;if(W){self.WebSocket=class extends W{constructor(u,...a){if(tok&&typeof u==='string'){try{const x=new URL(u),y=new URL(tok);if(x.host===y.host&&x.pathname===y.pathname&&u!==tok){u=tok;s.fresh++}}catch(e){}}
super(u,...a);s.sockets++;const m=this.__ink={rx:0,open:new Set(),last:performance.now(),data:performance.now(),win:0,winAt:performance.now(),rate:0};live.add(this);
this.addEventListener('close',(e)=>{live.delete(this);K({ws:e.code,why:String(e.reason||'').slice(0,40),clean:e.wasClean,open:m.open.size});Z(this);if(c&&m.rx===0&&(e.code===1006||e.code===1008))c.postMessage({needFresh:1})});this.addEventListener('message',(e)=>{
const d=e.data,n=d&&(d.byteLength||d.size||d.length)||0;s.rx+=n;m.rx+=n;m.last=performance.now();if(n>16){m.data=m.last;m.win+=n;if(m.last-m.winAt>=5000){m.rate=m.win/(m.last-m.winAt);m.win=0;m.winAt=m.last}}if(d instanceof ArrayBuffer&&d.byteLength>=6&&d.byteLength<16){const u=new Uint8Array(d);if(u[0]===4){m.open.delete(sid(u));K({wisp:'0x'+u[5].toString(16),sid:sid(u)});if(u[5]===0x49&&sid(u)!==0){m.thr=1;const q=performance.now();if(m.open.size===0&&q-thrAt>3000){thrAt=q;R(this,{rotate:Math.round(m.rx/1048576),thr:1})}}}}if(s.rx<s.next)return;s.next=s.rx+${every};
if(s.mode!=='page'){const t=performance.now();${BURST};s.ms+=performance.now()-t;s.bursts++}else if(c)c.postMessage({burst:1});
P()})}
send(d){try{const u=d instanceof ArrayBuffer?new Uint8Array(d):ArrayBuffer.isView(d)?new Uint8Array(d.buffer,d.byteOffset,d.byteLength):null;if(u&&u.length>=5){if(u[0]===1){this.__ink.open.add(sid(u));this.__ink.conn=performance.now()}else if(u[0]===4)this.__ink.open.delete(sid(u))}}catch(e){}return super.send(d)}}}
let last=performance.now(),busy=0,tick=0;setInterval(()=>{const n=performance.now(),late=n-last-1000;last=n;try{s.socks=[...live].map((w)=>{const m=w.__ink;return{rxMB:Math.round(m.rx/1048576),open:m.open.size,dataS:Math.round((n-m.data)/1000),msgS:Math.round((n-m.last)/1000),rate:Math.round(m.rate),rs:w.readyState}});if(++tick%5===0)P()}catch(e){s.socks=[{err:String(e).slice(0,80)}];P()}if(late>(s.maxLate||0)){s.maxLate=Math.round(late);if(late>5000)K({late:Math.round(late/1000)})}for(const w of live){const m=w.__ink;if(n-m.data>10000&&m.rx>0&&!m.q10){m.q10=1;K({quiet:10,open:m.open.size,rate:Math.round(m.rate),small:n-m.last<10000?1:0,rs:w.readyState})}if(n-m.data<1000)m.q10=0}
for(const w of live){const m=w.__ink;if(w.readyState<=2&&m.open.size&&m.rate>1048&&n-m.data>20000&&!(m.conn>m.data)){K({stall:Math.round(m.rx/1048576),open:m.open.size,rs:w.readyState});s.stalls=(s.stalls||0)+1;Z(w);R(w,{rotate:Math.round(m.rx/1048576),stall:1});continue}if(w.readyState===1&&(m.rx>=${rot}||(m.thr&&n-thrAt>3000))&&m.open.size===0&&n-m.last>1500){if(m.thr)thrAt=n;R(w,{rotate:Math.round(m.rx/1048576),thr:m.thr||0})}}
if(late<60)return;
if(++busy<4)return;busy=0;if(s.mode!=='page'){const t=performance.now();${BURST};s.ms+=performance.now()-t;s.busyBursts=(s.busyBursts||0)+1}
P()},1000);
return s})();
`;

export function install(mode, info, every = EVERY, rot = ROTATE) { // rot: NET-A1 ?ukrot=0 (debug) = never rotate
  const B0 = window.Blob;
  Object.assign(info, { mode, everyMB: every >> 20, patched: 0, pageBursts: 0, pageMs: 0, stats: null });
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('/*unkernel-worker:web*/')) {
        parts = [parts[0].replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + prefix(mode, every, rot))]; info.patched++;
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
