/* The network of the guest: which Wisp relays to use and in which order, the short token our own relay asks for (Cloudflare
   Turnstile), and what the page says about it. relaymux.js keeps the connection itself, inside the engine. */

const HUB_WISP = 'wss://hub.inkdos.workers.dev/net/wisp/'; // the old InkDOS Hub relay: still a known value, not a default
export const PUBLIC_WISP = 'wss://wisp.mercurywork.shop/v86/';
export const ANURA_WISP = 'wss://anura.pro/';
const OWN_WISP = 'wss://wisp.feitores-varanda-0a.workers.dev/'; // item R1: our relay (relay/worker.js, Cloudflare Worker, own account)
// item R1: default relays in order of preference; the page tries them one by one (the SDK would race them instead)
const DEFAULT_RELAYS = [OWN_WISP, ANURA_WISP, PUBLIC_WISP];
const RELAY_PROBE_MS = 4000;
// item R4: our relay wants a short token (POST /token after an invisible Turnstile check). Any failure: that relay is skipped
// and the next one (anura, mercurywork) is used exactly as before, so the terminal never depends on Turnstile.
export const OWN_RELAY_HOST = /(^|\.)feitores-varanda-0a\.workers\.dev$/; // wisp (production) and wisp-ci (CI test Worker)
const TS_SITEKEY = '0x4AAAAAAGeWfmyO-G3-w2yV'; // public Turnstile sitekey, widget inkshell-wisp (invisible)
const TS_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TOKEN_WAIT_MS = 12000;
export const NET_WAIT_MS = 1200; // item BOOT-4G: how long the boot waits for the relay pick before starting with the public relays

// item SEC3: ?wisp= in the address is a relay chosen by whoever made the link, so only wss:// is accepted; a relay
// that is not one of ours gets a visible (non-blocking) banner and a note in the terminal. Invalid values are ignored.
export function relayFromQuery(raw) {
  if (!raw) return { url: DEFAULT_RELAYS[0], list: DEFAULT_RELAYS, custom: false, rejected: false };
  let u = null;
  try {
    u = new URL(raw);
  } catch (e) {}
  if (!u || u.protocol !== 'wss:' || !u.hostname)
    return { url: DEFAULT_RELAYS[0], list: DEFAULT_RELAYS, custom: false, rejected: true };
  const href = u.href;
  if (DEFAULT_RELAYS.includes(href) || href === HUB_WISP)
    return { url: href, list: [href], custom: false, rejected: false };
  return { url: href, list: [href], custom: true, rejected: false, host: u.host };
}
// item R1: the first relay of the list whose WebSocket opens and sends the Wisp CONTINUE packet within RELAY_PROBE_MS.
// None answers: the first one (the SDK then reports "unavailable" as before). Returns { url, skipped: [urls that failed] }.
export async function pickRelay(list) {
  const skipped = [];
  if (list.length < 2) return { url: list[0], skipped };
  for (const url of list) {
    const ok = await new Promise((res) => {
      let ws, t;
      const fin = (v) => {
        clearTimeout(t);
        try {
          ws.close();
        } catch (e) {}
        res(v);
      };
      try {
        ws = new WebSocket(url);
      } catch (e) {
        res(false);
        return;
      }
      ws.binaryType = 'arraybuffer';
      t = setTimeout(() => fin(false), RELAY_PROBE_MS);
      ws.onerror = () => fin(false);
      ws.onclose = () => fin(false);
      ws.onmessage = (e) => {
        const b = new Uint8Array(e.data);
        fin(b.length >= 9 && b[0] === 3);
      };
    });
    if (ok) return { url, skipped };
    skipped.push(url);
  }
  return { url: list[0], skipped };
}
let tsLoad = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return (
    tsLoad ||
    (tsLoad = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = TS_SCRIPT;
      s.async = true;
      s.onload = () => (window.turnstile ? res(window.turnstile) : rej(new Error('Turnstile did not load')));
      s.onerror = () => {
        tsLoad = null;
        s.remove();
        rej(new Error('Turnstile script blocked'));
      };
      document.head.appendChild(s);
    }))
  );
}
function turnstileResponse(sitekey) {
  return loadTurnstile().then(
    (ts) =>
      new Promise((res, rej) => {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:0;overflow:hidden';
        document.body.appendChild(box);
        let id = null,
          done = false;
        const end = (f, v) => {
          if (done) return;
          done = true;
          try {
            if (id != null) ts.remove(id);
          } catch (e) {}
          box.remove();
          f(v);
        };
        try {
          id = ts.render(box, {
            sitekey,
            retry: 'never',
            'refresh-expired': 'never',
            callback: (r) => end(res, r),
            'error-callback': (c) => {
              end(rej, new Error('Turnstile error ' + c));
              return true;
            },
            'timeout-callback': () => end(rej, new Error('Turnstile timeout')),
            'unsupported-callback': () => end(rej, new Error('Turnstile unsupported')),
          });
        } catch (e) {
          end(rej, e);
        }
      }),
  );
}
// ?tsk= (tests only): one of Cloudflare's documented dummy sitekeys; their responses pass only the CI Worker (test secret)
function sitekey() {
  const k = new URLSearchParams(location.search).get('tsk');
  return k && /^[123]x0{20}[AB]{2}$/.test(k) ? k : TS_SITEKEY;
}
export const relayTokens = new Map(); // relay url -> { url (with ?t=), exp (s) }; reused until 60 s before it expires
export const relayFails = new Map(); // relay url -> { at, err } of the last failed try
const relayAsks = new Map(); // relay url -> the token request in flight (started early in begin(), awaited at the relay pick)
export function relayWithToken(url, left = 60) {
  // left: how many seconds the saved token must still be good for
  const c = relayTokens.get(url);
  if (c && c.exp - Date.now() / 1000 > left) return Promise.resolve(c.url);
  const f = relayFails.get(url);
  if (f && Date.now() - f.at < 30000) return Promise.reject(f.err); // the early try failed moments ago: no second wait
  if (!relayAsks.has(url))
    relayAsks.set(
      url,
      askToken(url)
        .catch((err) => {
          relayFails.set(url, { at: Date.now(), err });
          throw err;
        })
        .finally(() => relayAsks.delete(url)),
    );
  return relayAsks.get(url);
}
async function askToken(url) {
  let timer;
  const work = (async () => {
    const response = await turnstileResponse(sitekey());
    const t = new URL(url);
    t.protocol = 'https:';
    t.pathname = '/token';
    t.search = '';
    const r = await fetch(t.href, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ response }),
    });
    if (!r.ok) throw new Error('/token HTTP ' + r.status);
    const j = await r.json();
    if (!j || typeof j.token !== 'string') throw new Error('/token gave no token');
    const u = new URL(url);
    u.searchParams.set('t', j.token);
    relayTokens.set(url, { url: u.href, exp: +j.exp || 0 });
    return u.href;
  })();
  try {
    return await Promise.race([
      work,
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error('no token within ' + TOKEN_WAIT_MS / 1000 + ' s')), TOKEN_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export const ownRelay = (url) => {
  try {
    return OWN_RELAY_HOST.test(new URL(url).hostname);
  } catch (e) {
    return false;
  }
};
// our relays get their token; one that cannot (Turnstile blocked, /token refused, timeout) is dropped from the list
export async function tokenizeRelays(list, note) {
  const out = [];
  for (const url of list) {
    if (!ownRelay(url)) {
      out.push(url);
      continue;
    }
    try {
      out.push(await relayWithToken(url));
      note(null);
    } catch (e) {
      note(String((e && e.message) || e));
    }
  }
  return out.length ? out : [ANURA_WISP, PUBLIC_WISP];
}
export const bare = (u) => {
  try {
    const x = new URL(u);
    x.search = '';
    return x.href;
  } catch (e) {
    return u;
  }
};
// item B1: text for the network label from the relay actually in use (own / public fallback / custom)
export function relayLabel(url) {
  let h = '';
  try {
    h = new URL(url).host;
  } catch (e) {}
  if (url === OWN_WISP) return 'through our own relay (wisp)';
  if (url === ANURA_WISP || url === PUBLIC_WISP) return 'through a public relay (' + h + ')';
  return 'through a custom relay (' + h + ')';
}
export function relayBanner(host) {
  const d = document.createElement('div');
  d.id = 'uk-relay-banner';
  d.setAttribute('role', 'status');
  d.style.cssText =
    'position:fixed;left:12px;right:12px;top:48px;z-index:50;padding:8px ' +
    '12px;border-radius:10px;background:#2a1d00;color:#ffd27a;font:13px/1.4 system-ui,sans-serif;display:flex;gap:10px;align-items:center';
  const t = document.createElement('span');
  t.style.flex = '1';
  t.textContent = 'Network goes through a custom relay: ' + host;
  const b = document.createElement('button');
  b.textContent = 'OK';
  b.style.cssText = 'background:none;border:1px solid #ffd27a;color:#ffd27a;border-radius:6px;padding:2px 10px';
  b.onclick = () => d.remove();
  d.append(t, b);
  document.body.appendChild(d);
}
