// Tiny static server for the M1 page. Serves this folder on 127.0.0.1 and prints
// what the page POSTs to /result. usage: node serve.mjs [port]  -> open http://127.0.0.1:PORT/page.html
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
const root = new URL('.', import.meta.url).pathname,
  port = +(process.argv[2] || 8150);
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript' };
createServer(async (req, res) => {
  if (req.method === 'POST' && req.url === '/result') {
    let body = '';
    for await (const c of req) body += c;
    console.log('RESULT ' + body);
    printTable(body);
    res.end('ok');
    return;
  }
  const path = normalize(join(root, decodeURIComponent(req.url.split('?')[0])));
  if (!path.startsWith(root)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = await readFile(path);
    res
      .writeHead(200, {
        'content-type': types[extname(path)] || 'application/octet-stream',
        'cache-control': 'no-store',
      })
      .end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/page.html`));

function printTable(body) {
  try {
    const r = JSON.parse(body);
    if (!r.rows) return;
    console.log('| test | ok | interp MIPS | JIT flat MIPS | JIT TLB MIPS |');
    for (const x of r.rows)
      console.log(
        `| ${x.test} | ${x.ok} | ${x.interp.mips.toFixed(1)} | ${(x.flat || x.flat7).mips.toFixed(0)} | ${(x.tlb || x.tlb7).mips.toFixed(0)} |`,
      );
  } catch {}
}
