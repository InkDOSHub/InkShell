// Item UK-UPDATE: the SDK's own module files import each other by bare relative paths ("./_chunks/core.mjs"). The service
// worker (sw.js, BOOT-INSTALLED) keeps an unversioned file from its cache until Settings > UPDATE, so a new web.mjs?v=N
// could run with an old core.mjs. This adds ?v=<tag> to every relative .mjs import of the vendored files, so each
// unkernel version has its own URLs (a versioned file is cached by its exact URL and replaced by the next version).
// usage: node tools/patch-unkernel-version.mjs <tag> <file.mjs>...   (called by tools/vendor-unkernel.sh)
import fs from 'node:fs';
const [tag, ...files] = process.argv.slice(2);
if (!tag || !/^[\w.-]+$/.test(tag) || !files.length) { console.error('usage: patch-unkernel-version.mjs <tag> <file.mjs>...'); process.exit(1); }
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  let n = 0;
  const t = s.replace(/((?:\bfrom|\bimport)\s*\(?\s*)(["'`])(\.\/[\w./-]+\.mjs)\2/g, (m, a, q, p) => { n++; return a + q + p + '?v=' + tag + q; });
  // item WL-OFFLINE: also the wasm files the SDK fetches by new URL("./x.wasm", import.meta.url) (kwvk-naga.wasm, the Vulkan
  // shader translator, loaded on the first Vulkan program): unversioned and not .mjs, sw.js did not keep them, so Vulkan
  // failed without the network (owner 20/12, airplane mode)
  let w = 0;
  const u = t.replace(/(new URL\(\s*)(["'`])(\.\/[\w./-]+\.wasm)\2(\s*,\s*import\.meta\.url\s*\))/g, (m, a, q, p, b) => { w++; return a + q + p + '?v=' + tag + q + b; });
  fs.writeFileSync(f, u);
  console.log(`${f}: ${n} relative imports, ${w} wasm URLs now ?v=${tag}`);
}
