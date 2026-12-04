/* item H4: the Turnstile check (and its ~164 MB of page memory in WebKit, TS-FIX) only at the guest's FIRST network use.
   The SDK opens its Wisp WebSocket lazily (first connect of the guest), but our relay needs a token in its address (?t=, R4),
   and getting one runs Turnstile. So the SDK is given our relay's bare address; this shim wraps WebSocket (in the SDK's inline
   kernel Worker, via the Blob source marker, and in the page for a kernel that runs there) and, for a bare address of our relay,
   returns a stand-in socket at once. The stand-in asks the page (BroadcastChannel 'inksoc-net') for the real address: the page
   runs Turnstile + /token then, or picks the public fallback relay when that fails; the real WebSocket is then opened and its
   events are passed through. The SDK gives a relay 10 s to answer and its timer starts before the socket: until the first answer,
   a 10 s timer becomes `extend` ms (CI: the boot set-up's apk is the first use and Turnstile + fallback can pass 10 s). A guest that never uses the network never loads Turnstile. ?lazynet=0: the old boot-time check. */
const shim = (hostRe, wait, extend) => `(()=>{const H=new RegExp(${JSON.stringify(hostRe)}),P=self.WebSocket;if(!P||P.__inkLazy)return;
const bare=(u)=>{try{const x=new URL(u);return H.test(x.hostname)&&!x.searchParams.has('t')}catch(e){return false}};
let c=null,n=0,done=false;const T=self.setTimeout;self.setTimeout=function(f,d,...a){if(d===10000&&!done)d=${extend};return T.call(self,f,d,...a)};
let c=null,n=0;const asks=new Map();const ch=()=>{if(c)return c;try{c=new BroadcastChannel('inksoc-net');c.onmessage=(e)=>{const d=e.data;if(d&&d.answer&&asks.has(d.id)){asks.get(d.id)(d.url);asks.delete(d.id)}}}catch(e){}return c};
const ask=(u)=>new Promise((res)=>{const id=Date.now()+'-'+(++n)+'-'+Math.random();asks.set(id,res);const b=ch();if(b)b.postMessage({ask:1,id,url:u});setTimeout(()=>{if(asks.has(id)){asks.delete(id);res(null)}},${wait})});
function L(u,p){if(!bare(u))return p===undefined?new P(u):new P(u,p);
const s={url:u,binaryType:'blob',readyState:0,bufferedAmount:0,protocol:'',extensions:'',onopen:null,onerror:null,onclose:null,onmessage:null,_q:[],_w:null,_x:false,
send(d){if(this._w&&this._w.readyState===1)this._w.send(d);else this._q.push(d)},
close(a,b){this._x=true;if(this._w){try{this._w.close(a,b)}catch(e){}}else if(this.readyState!==3){this.readyState=3;setTimeout(()=>this.onclose&&this.onclose({code:1000,reason:'',wasClean:true}))}},
addEventListener(t,f){const k='_l'+t;(this[k]=this[k]||[]).push(f)},removeEventListener(t,f){const k='_l'+t;if(this[k])this[k]=this[k].filter((g)=>g!==f)},
_e(t,e){const h=this['on'+t];if(h)h.call(this,e);for(const f of this['_l'+t]||[])f.call(this,e)}};
ask(u).then((r)=>{done=true;if(s._x)return;if(!r){s.readyState=3;s._e('error',{});s._e('close',{code:1006,reason:'no relay address',wasClean:false});return}
let w;try{w=p===undefined?new P(r):new P(r,p)}catch(e){s.readyState=3;s._e('error',{});s._e('close',{code:1006,reason:String(e),wasClean:false});return}
s._w=w;s.url=r;w.binaryType=s.binaryType;
w.onopen=(e)=>{s.readyState=1;s.protocol=w.protocol;for(const d of s._q)w.send(d);s._q=[];s._e('open',e)};
w.onerror=(e)=>s._e('error',e);w.onclose=(e)=>{s.readyState=3;s._e('close',e)};w.onmessage=(e)=>s._e('message',e)});
Object.defineProperty(s,'binaryType',{get(){return this._bt||'blob'},set(v){this._bt=v;if(this._w)this._w.binaryType=v}});
return s}
L.CONNECTING=0;L.OPEN=1;L.CLOSING=2;L.CLOSED=3;L.prototype=P.prototype;L.__inkLazy=1;self.WebSocket=L})();
`;

// hostRe: our relay hosts (regex source); wait: ms the stand-in waits for the page's answer; resolve(url) -> Promise<real url|null>
export function install(info, hostRe, wait, resolve, extend = wait + 6000) {
  const src = shim(hostRe, wait, extend);
  const B0 = window.Blob;
  Object.assign(info, { on: true, patched: 0, asks: 0, at: null, url: null, err: null });
  window.Blob = class extends B0 {
    constructor(parts, opts) {
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === 'string' && parts[0].startsWith('/*unkernel-worker:web*/')) {
        parts = [parts[0].replace('/*unkernel-worker:web*/', () => '/*unkernel-worker:web*/' + src)]; info.patched++;
      }
      super(parts, opts);
    }
  };
  (0, eval)(src); // a kernel that runs in the page opens its socket here
  try {
    const bc = new BroadcastChannel('inksoc-net');
    let busy = null; // one answer for all asks in flight (a reconnect reuses the token while it is valid)
    bc.onmessage = (e) => {
      const d = e.data;
      if (!d || !d.ask) return;
      info.asks++;
      if (info.at === null) info.at = Math.round(performance.now());
      if (!busy) busy = Promise.resolve().then(() => resolve(d.url)).catch((err) => { info.err = String(err && err.message || err); return null; }).finally(() => { busy = null; });
      busy.then((url) => { info.url = url; bc.postMessage({ answer: 1, id: d.id, url }); });
    };
  } catch (e) { info.err = 'no BroadcastChannel'; }
}
