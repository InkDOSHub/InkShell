// Item WDB-RETRY: small patch of the vendored SDK (vendor/unkernel/web.mjs, the OPFS disk inside the inline worker).
// The SDK re-opens a closed 8 MiB extent file (sync access handle) on a read; when that open rejects (Safari under
// memory/handle pressure) the guest got "I/O error, dev wdb" and the terminal froze. Patch: retry the open 3 times (50/200/800 ms),
// closing the least-recently-used open handles of ALL OPFS disks (wdb data + wdc swap) before each retry, and log the real cause
// once per error class (disk, DOMException name+message, extent, open handles per disk) with console.warn "[host] <disk>: open retry ...".
// Test hook: a BroadcastChannel "uk-opfs-fail" message N makes the next N extent opens throw (tests/wdb-read.mjs).
// usage: node tools/patch-unkernel-opfs.mjs <web.mjs>   (called by tools/vendor-unkernel.sh; each anchor must match exactly once)
import fs from 'node:fs';
const f = process.argv[2];
let s = fs.readFileSync(f, 'utf8');
// the minifier renames the SDK's small helpers between versions: find them by their bodies
const name = (re, what) => { const m = s.match(re); if (!m) { console.error(`patch-unkernel-opfs: helper not found: ${what}`); process.exit(1); } return m[1]; };
const N = name(/[,; ]([A-Za-z_$][\w$]*)=e=>`e\$\{e\}`/, 'extent file name'); // e => `e${e}`
const P = name(/[,; ]([A-Za-z_$][\w$]*)=e=>e\?\.name===`DiskInUseError`/, 'DiskInUseError test');
const once = (from, to) => {
  const n = s.split(from).length - 1;
  if (n !== 1) { console.error(`patch-unkernel-opfs: anchor matched ${n} times: ${from.slice(0, 60)}`); process.exit(1); }
  s = s.replace(from, () => to);
};
once('this.maxOpen=Math.max(1,s),',
  'this.maxOpen=Math.max(1,s),(globalThis.__ukOpfsReg??=new Set).add(this),globalThis.__ukOpfsBc||(globalThis.__ukOpfsBc=(()=>{try{let c=new BroadcastChannel(`uk-opfs-fail`);c.onmessage=e=>{globalThis.__ukOpfsFail=+e.data||0};return c}catch{return 1}})()),');
once(`r=await this.dir.open(${N}(e),t)}catch(n){if(!t&&n?.name===\`NotFoundError\`)`,
  'r=await this.#retryOpen(e,t)}catch(n){if(!t&&n?.name===`NotFoundError`)');
once('#h(){if(!(this.#n.size<this.maxOpen))',
  `async#retryOpen(e,t){for(let r=0;;r++)try{let n=globalThis.__ukOpfsFail;if(n>0)throw globalThis.__ukOpfsFail=n-1,new DOMException(\`injected open failure (test)\`,\`NoModificationAllowedError\`);return await this.dir.open(${N}(e),t)}catch(n){if(!t&&n?.name===\`NotFoundError\`||${P}(n))throw n;let i=[...globalThis.__ukOpfsReg].map(e=>e.name+\`=\`+e.#n.size).join(\`,\`),a=(globalThis.__ukOpfsSeen??=new Set),o=this.name+\`:\`+(n?.name??\`error\`);a.has(o)||(a.add(o),this.log(\`[host] \${this.name}: open retry: extent \${e} open failed (\${n?.name}: \${n?.message}); open handles \${i}\`));if(r>=3)throw this.log(\`[host] \${this.name}: open retry: giving up on extent \${e} (\${n?.name}: \${n?.message}); open handles \${i}\`),n;this.stats.openRetries=(this.stats.openRetries??0)+1;for(let e of globalThis.__ukOpfsReg)e.#e?e.#shedLru(16):globalThis.__ukOpfsReg.delete(e);await new Promise(e=>setTimeout(e,[50,200,800][r]))}}#shedLru(e){let t=0;for(let[n,r]of this.#n){if(t>=e)break;if(this.#a.has(n))continue;this.#i.has(n)&&(r.flush(),this.stats.extentFlushes++,this.#i.delete(n));try{r.close()}catch{}this.#n.delete(n),this.stats.evictions++,t++}return t}#h(){if(!(this.#n.size<this.maxOpen))`);
// DISK-WK: the disk's meta open (static open) retried only "in use"; Safari on the owner's iPhone threw InvalidStateError
// after reloads (the old page's handles not yet gone) and the boot fell back to a temporary disk at once. Retry it too,
// for the same wait (waitMs, 5 s), and say so once in the log.
once('let r=Date.now()+(n.waitMs??5e3),i;for(;;)', 'let w0=Date.now(),r=w0+(n.waitMs??5e3),i,w=0;for(;;)');
// DISK-WK2: after a retry, say how long the open took, so a device boot shows whether waiting longer helps
once('i=await t.open(D,!0);break}', 'i=await t.open(D,!0);if(w)n.log?.(`[host] ${n.name}: opened after ${Date.now()-w0} ms`);break}');
once(`catch(e){if(!${P}(e)||Date.now()>=r)throw ${P}(e)?`,
  `catch(e){let v=${P}(e)||e?.name===\`InvalidStateError\`;if(v&&!${P}(e)&&!w++)n.log?.(\`[host] \${n.name}: \${e.name} on open (\${e.message}); retrying for up to \${Math.max(0,Math.round((r-Date.now())/1e3))} s\`);if(!v||Date.now()>=r)throw ${P}(e)?`);
// DISK-WK2: the owner's iPhone (21/12) still threw InvalidStateError after the 5 s wait; the data spec's waitMs now reaches
// the OPFS open, so the page can wait longer for Safari to let go of the old page's handles.
once('version: spec.version,\n\t\t\tsize: spec.size,\n\t\t\tlog: ctx.log\n\t\t};', 'version: spec.version,\n\t\t\tsize: spec.size,\n\t\t\tlog: ctx.log,\n\t\t\twaitMs: spec.waitMs\n\t\t};');
// DISK-SAFE (22/12): the SDK keeps its web code twice in web.mjs: readable (kernel in the page) and minified, inside the text of
// the kernel Worker. DISK-WK2 above reached only the first, so Safari (kernel in a Worker) still gave up after 5 s.
once('version:e.version,size:e.size,log:t.log}', 'version:e.version,size:e.size,log:t.log,waitMs:e.waitMs}');
// DISK-SAFE: a disk without a valid header was made again from the template, also when its data files were there: everything
// saved was deleted, with one line in the browser's console. Now that start is refused, no file is touched, and the SDK's own
// way out follows (/data in memory, with a notice). Made again only when nothing can be lost: no data file, or a first start
// that was cut off (its header says origin "template"). An unfinished copy from IndexedDB ("migrated") may be the only complete
// one, so it is kept too. Files that cannot be listed or read already end the open with an error.
const LOST = (disk, fail, id) => `if(${disk}.extents>0&&${disk}.header?.origin!=="template")throw ${fail}(\`\${${disk}.header?\`the saved data disk is an unfinished copy (\${${disk}.header.origin??"no origin"})\`:"the header of the saved data disk cannot be read"}; its \${${disk}.extents} data files (OPFS kwdisk/${id}) were left untouched\`);`;
once('\t\tif (!disk.complete) {\n\t\t\tif (disk.header) log(', `\t\tif (!disk.complete) {\n\t\t\t${LOST('disk', 'formatError', '${name}-${version}')}\n\t\t\tif (disk.header) log(`);
// the Worker's copy: the same check, with the minifier's names (disk, name, version, format error) read from the code
const W = s.match(/else\{([\w$]+)\.header&&[\w$]+\(`\[host\] data disk: OPFS kwdisk\/\$\{([\w$]+)\}-\$\{([\w$]+)\} was cut off/);
const F = name(/throw ([\w$]+)\(`the saved data disk is \\"/, 'data disk format error');
if (!W) { console.error('patch-unkernel-opfs: the Worker copy of openOpfsDataDisk was not found'); process.exit(1); }
once(W[0], W[0].replace('else{', () => 'else{' + LOST(W[1], F, `\${${W[2]}}-\${${W[3]}}`).replace(/"/g, '\\"')));
// DISK-SAFE: the move from IndexedDB never replaces a disk that is already in OPFS (complete, or with files and no header)
once('\t\tif (checkSpace) {\n', '\t\tif (disk.complete || disk.extents > 0 && !disk.header) throw formatError(`OPFS kwdisk/${name}-${version} already holds a data disk; nothing was moved`);\n\t\tif (checkSpace) {\n');
fs.writeFileSync(f, s);
