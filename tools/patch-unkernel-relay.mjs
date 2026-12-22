// Item APK-SLOW: small patch of the vendored SDK's Wisp connect in both copies: vendor/unkernel/web.mjs (the inline
// kernel worker, minified) and vendor/unkernel/_chunks/core.mjs (the kernel in the page).
// The SDK opened every relay of its list at once and kept the first to answer. When the page's own relay is late (BOOT-4G) the
// list is [anura, mercurywork]; the second serves about 0.5 MB/s against 36 (N3), and won about half the races: the same
// "apk add" took 350 s instead of 30. Patch: the list is an order. The next relay is opened only when the one before it failed
// or did not answer in 3 s; the one before it stays open and still wins if it answers first. One relay = as before.
// usage: node tools/patch-unkernel-relay.mjs <web.mjs> <core.mjs>   (called by tools/vendor-unkernel.sh; each anchor must match exactly once)
import fs from 'node:fs';
const [web, core] = process.argv.slice(2);
let s = fs.readFileSync(web, 'utf8');
const once = (from, to) => {
  const n = s.split(from).length - 1;
  if (n !== 1) { console.error(`patch-unkernel-relay: anchor matched ${n} times: ${from.slice(0, 60)}`); process.exit(1); }
  s = s.replace(from, () => to);
};
// p = settled, m = relays not failed yet, h = give up, f = the sockets opened so far; k = the next relay, S = open it, w = its timer
once('if(!p){p=!0,clearTimeout(g);for(let e of f)', 'if(!p){p=!0,clearTimeout(g),clearTimeout(w);for(let e of f)');
once('g=setTimeout(h,1e4);for(let t of n){let n;try{n=new WebSocket(t,i)}catch{--m===0&&h();continue}f.push(n)',
  'g=setTimeout(h,1e4),k=0,w,S=()=>{if(clearTimeout(w),f.z)return h();if(p||k>=n.length)return;let t=n[k++];k<n.length&&(w=setTimeout(S,3e3));{let n;try{n=new WebSocket(t,i)}catch{--m===0?h():S();return}f.push(n)');
once('Error(`wisp connection closed`))}else--m===0&&h()}', 'Error(`wisp connection closed`))}else--m===0?h():S()}');
once('p=!0,clearTimeout(g),l=new DataView(', 'p=!0,clearTimeout(g),clearTimeout(w),l=new DataView(');
once('buffer ${l} packets)`),e(n)}}}}),o.catch(', 'buffer ${l} packets)`),e(n)}}}};S()}),o.catch(');
// the network is closed while no relay answered yet: end there, do not open the next one
once('close(){if(a?.close(),!a)for(let e of _)e.close()}', 'close(){if(a?.close(),!a){_.z=1;for(let e of _)e.close()}}');
fs.writeFileSync(web, s);

// the same in the page's copy
s = fs.readFileSync(core, 'utf8');
once('\t\t\t\tsettled = true;\n\t\t\t\tclearTimeout(timer);\n\t\t\t\tfor (const s of sockets) s.close();',
  '\t\t\t\tsettled = true;\n\t\t\t\tclearTimeout(timer);\n\t\t\t\tclearTimeout(nextTimer);\n\t\t\t\tfor (const s of sockets) s.close();');
once('\t\t\tfor (const u of urls) {\n\t\t\t\tlet s;\n\t\t\t\ttry {\n\t\t\t\t\ts = new WebSocket(u, wsInit);\n\t\t\t\t} catch {\n\t\t\t\t\tif (--pending === 0) fail();\n\t\t\t\t\tcontinue;\n\t\t\t\t}\n',
  '\t\t\tlet next = 0, nextTimer;\n\t\t\tconst openNext = () => {\n\t\t\t\tclearTimeout(nextTimer);\n\t\t\t\tif (sockets.closed) return fail();\n\t\t\t\tif (settled || next >= urls.length) return;\n\t\t\t\tconst u = urls[next++];\n\t\t\t\tif (next < urls.length) nextTimer = setTimeout(openNext, 3e3);\n\t\t\t\tlet s;\n\t\t\t\ttry {\n\t\t\t\t\ts = new WebSocket(u, wsInit);\n\t\t\t\t} catch {\n\t\t\t\t\tif (--pending === 0) fail();\n\t\t\t\t\telse openNext();\n\t\t\t\t\treturn;\n\t\t\t\t}\n');
once('\t\t\t\t\t} else if (--pending === 0) fail();\n', '\t\t\t\t\t} else if (--pending === 0) fail();\n\t\t\t\t\telse openNext();\n');
once('\t\t\t\t\tclearTimeout(timer);\n\t\t\t\t\tinitialCredit =', '\t\t\t\t\tclearTimeout(timer);\n\t\t\t\t\tclearTimeout(nextTimer);\n\t\t\t\t\tinitialCredit =');
once('\t\t\t\t\tresolve(s);\n\t\t\t\t};\n\t\t\t}\n', '\t\t\t\t\tresolve(s);\n\t\t\t\t};\n\t\t\t};\n\t\t\topenNext();\n');
once('\t\t\tif (!ws) for (const s of connecting) s.close();', '\t\t\tif (!ws) {\n\t\t\t\tconnecting.closed = true;\n\t\t\t\tfor (const s of connecting) s.close();\n\t\t\t}');
fs.writeFileSync(core, s);
