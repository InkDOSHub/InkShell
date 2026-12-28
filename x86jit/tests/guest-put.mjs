// X86-SYSROOT-COPY: how the test harness copies a host file into the guest (test code only; the page's own copy is
// uk-files.js putBigFile: a File goes through a pipe in 1 MiB slices). Three ways, same guest result:
//   b64   the old way of the tests: the whole file as one base64 string in one page.evaluate, decoded with
//         Uint8Array.from(atob(..), fn) into one File. Many times the file's size in short-lived page garbage.
//   fetch the page fetches the file from the test's own server (url) and puts the Blob (wine-page.mjs's Wine tarball).
//   chunk CHUNK MB per page.evaluate: each piece is decoded with a plain loop, put as NAME.part and appended in the guest
//         (cat >>), so the page never holds more than one piece.
//   pieces as chunk, but the page fetches each piece from the test's server (url?o=OFFSET&n=BYTES; servePiece below),
//         so no base64 goes through Playwright.
// guest(cmd, ms) runs a shell command in the guest and resolves to its output (or null when it does not answer).
import fs from 'node:fs';

export const PUT_WAYS = ['b64', 'fetch', 'chunk', 'pieces'];

// for a test's http server: the byte range ?o=&n= of a file (way pieces), else the whole file
export function servePiece(q, file) {
  const u = new URL(q.url, 'http://x'),
    o = u.searchParams.get('o'),
    n = u.searchParams.get('n');
  return o === null || n === null
    ? fs.createReadStream(file)
    : fs.createReadStream(file, { start: +o, end: +o + +n - 1 });
}

const waitSize = (name, n) => `while [ "$(wc -c < ${name} 2>/dev/null)" != ${n} ]; do sleep 0.2; done`;

export async function guestPut(p, name, file, { way = 'chunk', chunkMB = 4, url = '', guest, ms = 900000 } = {}) {
  const size = fs.statSync(file).size;
  if (way === 'b64') {
    await p.evaluate(
      ([name, b64]) => {
        // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
        w.postMessage({ type: 'put', name, file: new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'x') });
      },
      [name, fs.readFileSync(file).toString('base64')],
    );
    return (await guest(waitSize(name, size), ms)) !== null;
  }
  if (way === 'fetch') {
    if (!url) throw new Error('guestPut fetch: the test server must serve the file (url)');
    await p.evaluate(
      async ([name, url]) => {
        const f = await (await fetch(url)).blob();
        // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
        w.postMessage({ type: 'put', name, file: new File([f], 'x') });
      },
      [name, url],
    );
    return (await guest(waitSize(name, size), ms)) !== null;
  }
  if (way !== 'chunk' && way !== 'pieces') throw new Error(`guestPut: unknown way ${way}`);
  if (way === 'pieces' && !url) throw new Error('guestPut pieces: the test server must serve the file (url)');
  const step = Math.max(1, Math.round(chunkMB * 1048576)),
    fd = fs.openSync(file, 'r'),
    part = `${name}.part`;
  try {
    if ((await guest(`rm -f ${name} ${part}; : > ${name}`, 60000)) === null) return false;
    for (let off = 0; off < size; off += step) {
      const n = Math.min(step, size - off);
      if (way === 'pieces')
        await p.evaluate(
          async ([part, u]) => {
            const f = await (await fetch(u)).blob();
            // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
            w.postMessage({ type: 'put', name: part, file: new File([f], 'x') });
          },
          [part, `${url}?o=${off}&n=${n}`],
        );
      else {
        const buf = Buffer.alloc(n);
        fs.readSync(fd, buf, 0, n, off);
        await p.evaluate(
          ([part, b64]) => {
            const s = atob(b64),
              u = new Uint8Array(s.length);
            for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
            // biome-ignore lint/correctness/noUndeclaredVariables: w is the page's unkernel worker
            w.postMessage({ type: 'put', name: part, file: new File([u], 'x') });
          },
          [part, buf.toString('base64')],
        );
      }
      if ((await guest(`${waitSize(part, n)}; cat ${part} >> ${name} && rm -f ${part}`, ms)) === null) return false;
    }
  } finally {
    fs.closeSync(fd);
  }
  return (await guest(waitSize(name, size), 60000)) !== null;
}
