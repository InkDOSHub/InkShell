// Worker for 7zip.html: fetches 7zzs and the native texts from this branch and runs the suite off the main thread.
import { suite, table, NATIVE } from './sevenzip.mjs?v=3';
const base = new URL('.', import.meta.url);
const get = async (p) => { const r = await fetch(new URL(p, base)); if (!r.ok) throw new Error(`fetch ${p}: ${r.status}`); return r; };
onmessage = async (e) => {
  const log = (s) => postMessage({ log: s });
  try {
    log('fetching 7zzs ...');
    const bin = new Uint8Array(await (await get('third_party/7zip/7zzs')).arrayBuffer());
    log(`7zzs: ${bin.length} bytes`);
    const nativeI = await (await get('tests/7zip/native-i.txt')).text(), nativeA = await (await get('tests/7zip/native-a.txt')).text();
    const r = await suite({ bin, nativeI, nativeA, log, ...e.data });
    postMessage({ done: true, ok: r.ok, rows: r.rows, table: table(r.rows), native: NATIVE });
  } catch (err) { postMessage({ done: true, ok: false, error: String(err.stack || err) }); }
};
