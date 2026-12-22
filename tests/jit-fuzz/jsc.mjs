// SPDX-License-Identifier: GPL-2.0-or-later
// JIT-FUZZ-JSC: the fuzzer in a browser's WebAssembly engine (WebKit: JavaScriptCore), as the page runs the JIT, and the
// same cases again in Node (V8). Two checks: the JIT against the interpreter inside each engine, and the hash of every
// case's states in one engine against the other's.
//   node jsc.mjs page-base.wasm[,page-base-smp.wasm] --web vendor/unkernel --playwright DIR/node_modules/playwright/index.mjs
//     [--browser webkit|chromium] [--mode cold|hot|omg] [--seed N] [--seconds N] [--name TEXT] [--json FILE]
//     [--config NAME] [--words a,b,..] [--peer WASM] [--until REGEX]
// Modes: cold  short programs, the engine's own thresholds
//        hot   every program is a loop that first runs 150,000 passes (from a state in which the loop does not fault, for 4 of 5), then 32
//              ordinary states; the engine's own thresholds, but WebKit compiles at once and not in another thread (a loop
//              is over in 1-2 ms, before a compile in the background is ready)
//        omg   (WebKit) cold programs with JavaScriptCore's thresholds at 1 and synchronous compiles: OMG from the 2nd call
// --peer: another wasm for the V8 side (a planted difference between the engines; of the same kind, one CPU or
// SMP: the two treat a store between LDXR and STXR differently). Exit 0 nothing found, 1 found, 2 usage.
import { createReadStream, readFileSync, writeFileSync, rmSync, mkdtempSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { basename, join, resolve, extname } from "node:path";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { configs, instance } from "./page.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));

if (!isMainThread) { // the V8 side: each round again
  const { JitHost } = await import(pathToFileURL(workerData.web));
  parentPort.on("message", async (m) => {
    try {
      const f = await instance({ JitHost, ...m.opts, bytes: readFileSync(m.file) });
      const parts = [];
      for (const [a, b] of m.parts) { parts.push(f.run(a, b)); await new Promise((ok) => setTimeout(ok)); } // a turn for finalizers
      parentPort.postMessage({ id: m.id, parts, done: f.done() });
    } catch (e) { parentPort.postMessage({ id: m.id, error: String(e.stack ?? e) }); }
  });
} else {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args.splice(i, 2)[1]; };
  const web = opt("web"), pw = opt("playwright"), browserName = opt("browser", "webkit"), mode = opt("mode", "cold"), seed = Number(opt("seed", 1));
  const seconds = Number(opt("seconds", 60)), name = opt("name", "jsc"), json = opt("json"), only = opt("config"), words = opt("words"), peer = opt("peer"), until = opt("until");
  const wasms = (args[0] ?? "").split(",").filter(Boolean).map((f) => resolve(f));
  if (!web || !pw || !wasms.length || !["cold", "hot", "omg"].includes(mode) || (only && !configs[only])) { console.error("usage: see the head of jsc.mjs"); process.exit(2); }
  const formsText = readFileSync(join(here, "forms.txt"), "utf8"), names = formsText.split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split(" ")[0]);
  const hot = mode === "hot" ? 150000 : 0;

  // The files over http with the headers of an isolated page (shared memory for the SMP build).
  const root = { "/web/": resolve(web) + "/", "/fuzz/": here };
  const mime = { ".mjs": "text/javascript", ".wasm": "application/wasm", ".txt": "text/plain" };
  const server = createServer((q, r) => {
    const u = q.url.split("?")[0], dir = Object.keys(root).find((d) => u.startsWith(d));
    const file = u.startsWith("/wasm/") ? wasms[Number(u.slice(6))] : dir && !u.includes("..") ? root[dir] + u.slice(dir.length) : null;
    const head = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
    if (u === "/") { r.writeHead(200, { ...head, "Content-Type": "text/html" }); r.end("<!doctype html><title>fuzz</title>"); return; }
    if (!file || !existsSync(file)) { r.writeHead(404, head); r.end(); return; }
    r.writeHead(200, { ...head, "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    r.end(readFileSync(file));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const { [browserName]: engine } = await import(pathToFileURL(resolve(pw)));
  const omg = { JSC_thresholdForBBQOptimizeAfterWarmUp: "1", JSC_thresholdForBBQOptimizeSoon: "1", JSC_thresholdForOMGOptimizeAfterWarmUp: "1", JSC_thresholdForOMGOptimizeSoon: "1", JSC_wasmOMGEntryIncrementSizeReference: "0", JSC_useConcurrentJIT: "0" };
  const env = () => (browserName !== "webkit" ? {} : { omg, hot: { JSC_useConcurrentJIT: "0" } }[mode] ?? {});
  let browser, page;
  async function open() {
    await browser?.close().catch(() => {});
    browser = await engine.launch({ env: { ...process.env, ...env() } });
    page = await browser.newPage();
    await load();
  }
  async function load() {
    await page.goto(origin + "/");
    await page.evaluate(async () => {
      globalThis.fz = { ...(await import("/fuzz/page.mjs")), ...(await import("/web/web.mjs")) };
      fz.forms = await (await fetch("/fuzz/forms.txt")).text();
    });
  }
  await open();
  // Without a fused relaxed multiply-add iosfma is ios again.
  const fused = await page.evaluate(() => fz.jitFma()), list = only ? [only] : Object.keys(configs);
  const isolated = await page.evaluate(() => crossOriginIsolated), version = `${browserName} ${browser.version()}`;

  // One digest per 32 or 256 cases of the browser's hashes: merge.mjs compares two machines (the case numbers depend on
  // seed and round only).
  const digests = {};
  const found = new Map(), rounds = [], sums = { a: {}, b: {} }, reached = names.map(() => 0), inlined = names.map(() => 0), impl = names.map(() => 0), capsSeen = {};
  let loose = 0, bad = 0, compared = 0, crashes = 0, stop = false, refused = 0;
  function note(kind, text, where) {
    const ids = /\n {2}forms([ \d]*)/.exec(text)?.[1].trim().split(" ").map((i) => names[+i] ?? "?") ?? [];
    const what = [...new Set([...text.matchAll(/\n {2}(x|v|sp|nzcv|fpcr|fpsr|tpidr_el0|memory|monitor)\d* ?[\da-f]*: JIT/g)].map((m) => m[1]))].join(" ");
    const key = `${kind} ${ids.join(" ")}${what ? `: ${what}` : ""}`, open = kind === "JIT" && text.includes("\n  UNPREDICTABLE ");
    if (open) loose++; else bad++;
    if (until && !open && new RegExp(until).test(key)) stop = true;
    const f = found.get(key);
    if (f) { f.count++; return; }
    found.set(key, { key, open, count: 1, where, text });
    if (found.size <= 60) console.log(`[${where}] ${key}\n${text.slice(0, 6000)}`);
  }
  /** Every block of a mismatch report. */
  function blocks(text, side, where) { for (const t of text.split(/(?=^(?:MISMATCH|TRAP) )/m)) if (/^(MISMATCH|TRAP)/.test(t)) note(t.startsWith("TRAP") ? "TRAP" : "JIT", t, `${side} ${where}`); }
  const add = (s, d) => { for (const [k, v] of Object.entries({ ...d.total, ...d.jit })) s[k] = (s[k] ?? 0) + v; refused += d.jit.refused; };

  // V8 works on a round while the browser runs the next.
  const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { web: join(resolve(web), "web.mjs") } });
  const wait = new Map();
  worker.on("message", (m) => { wait.get(m.id)(m); wait.delete(m.id); });
  worker.on("error", (e) => { console.error(e); process.exit(3); });
  let ids = 0;
  const v8 = (opts, w, parts) => new Promise((ok) => { const id = ids++; wait.set(id, ok); worker.postMessage({ id, opts, parts, file: peer ? resolve(peer) : wasms[w] }); });
  const inPage = (opts, w, parts) => page.evaluate(async ([opts, w, parts]) => {
    const f = await fz.instance({ JitHost: fz.JitHost, ...opts, forms: fz.forms, bytes: await (await fetch(`/wasm/${w}`)).arrayBuffer() });
    const out = [];
    for (const [a, b] of parts) { out.push(f.run(a, b)); await new Promise((ok) => setTimeout(ok)); }
    return { parts: out, done: f.done() };
  }, [opts, w, parts]);

  /** The two engines differ on case k: run it alone in both and show the first stop that differs. */
  async function explain(opts, w, k, where) {
    const o = { ...opts, verbose: true }, [a, b] = await Promise.all([inPage(o, w, [[k, k + 1]]), v8({ ...o, forms: formsText }, w, [[k, k + 1]])]);
    const la = a.parts[0].text.split("\n"), lb = b.parts[0].text.split("\n"), i = la.findIndex((l, n) => l !== lb[n]);
    // Only NaNs with other payloads or signs in V registers at the first stop that differs?
    const lanes = (v) => [16, 8, 4].map((n) => v.match(new RegExp(`.{${n}}`, "g")));
    const isNaNs = (l) => { const v = BigInt(`0x${l}`), [e, m] = { 16: [0x7ffn << 52n, 52n], 8: [0xffn << 23n, 23n], 4: [0x1fn << 10n, 10n] }[l.length]; return (v & e) === e && (v & ((1n << m) - 1n)) !== 0n; };
    const next = la.findIndex((l, n) => n > i && l.startsWith("stop ")), one = la.slice(i, next < 0 ? undefined : next).map((l, n) => [l, lb[i + n] ?? ""]).filter(([l, m]) => l !== m);
    const nan = i >= 0 && one.slice(1).length > 0 && one.every(([l, m]) => {
      if (l.startsWith("stop ")) return l.replace(/hash.*/, "") === m.replace(/hash.*/, "");
      const [p, q] = [l, m].map((s) => /^ v\d+=([\da-f]{32})$/.exec(s)?.[1]);
      return p && q && lanes(p).some((ls, n) => ls.every((x, k) => x === lanes(q)[n][k] || (isNaNs(x) && isNaNs(lanes(q)[n][k]))));
    });
    let t = `ENGINES seed ${opts.seed} case ${k}\n`;
    if (i < 0) t += "  (the same when run alone)\n";
    else for (let n = i, shown = 0; n < Math.max(la.length, lb.length) && shown < 12; n++) if (la[n] !== lb[n]) { t += `  ${browserName}: ${la[n]?.slice(0, 900)}\n  V8:     ${lb[n]?.slice(0, 900)}\n`; shown++; }
    const c = await page.evaluate(async ([opts, w, k]) => { // the program
      const f = await fz.instance({ JitHost: fz.JitHost, ...opts, forms: fz.forms, bytes: await (await fetch(`/wasm/${w}`)).arrayBuffer() });
      return f.program(k);
    }, [opts, w, k]);
    note(nan ? "NAN" : "ENGINES", t + c, where);
  }

  const t0 = Date.now(), left = () => seconds * 1000 - (Date.now() - t0), jobs = [];
  let round = 0, size = hot ? 1 : 4;
  while ((round === 0 || left() > 0) && !stop) {
    const config = list[round % list.length], w = Math.floor(round / list.length) % wasms.length;
    if (config === "iosfma" && !fused && !only) { round++; continue; }
    const base = round * 2 ** 32, opts = { config, seed, hot, words }, where = `${name} ${basename(wasms[w], ".wasm")} ${mode} --config ${config}`;
    const parts = Array.from({ length: size }, (_, i) => [base + i * 256, base + i * 256 + 256]);
    if (hot) parts.splice(0, parts.length, ...Array.from({ length: size }, (_, i) => [base + i * 32, base + i * 32 + 32]));
    const t1 = Date.now();
    let a;
    try { a = await inPage(opts, w, parts); } catch (e) {
      crashes++;
      note("CRASH", `CRASH seed ${seed} from case ${base}: ${e.message}\n`, where);
      await open();
      round++;
      if (crashes > 5) break;
      continue;
    }
    // Rounds of about 8 s in the browser.
    size = Math.max(1, Math.min(hot ? 200 : 60, Math.round(size * Math.min(4, 8000 / Math.max(200, Date.now() - t1)))));
    for (const p of a.parts) blocks(p.text, browserName, where);
    add(sums.a, a.done);
    a.done.reached.forEach((n, i) => { reached[i] += n; inlined[i] += a.done.inlined[i]; impl[i] |= a.done.impl[i]; });
    capsSeen[config] = a.done.caps;
    jobs.push(v8({ ...opts, forms: formsText }, w, parts).then(async (b) => {
      if (b.error) { note("CRASH", `CRASH in V8: ${b.error}\n`, where); return; }
      add(sums.b, b.done);
      for (const [i, p] of b.parts.entries()) {
        blocks(p.text, "V8", where);
        if (!p.trap && !a.parts[i].trap) digests[`${mode} ${basename(wasms[w])} ${config} ${parts[i][0]}`] = createHash("sha256").update(a.parts[i].hashes.join()).digest("hex").slice(0, 16);
        for (const [n, h] of p.hashes.entries()) { compared++; if (h !== a.parts[i].hashes[n]) rounds.push([opts, w, parts[i][0] + n, where]); }
      }
      if (until && rounds.length && new RegExp(until).test("ENGINES")) stop = true;
    }));
    // The V8 side may lag by two rounds, not more.
    if (jobs.length > 2) await jobs[jobs.length - 3];
    round++;
  }
  await Promise.all(jobs);
  const differ = rounds.length;
  for (const r of rounds.slice(0, 20)) await explain(...r);
  bad += Math.max(0, differ - 20);

  // Which tiers of JavaScriptCore compiled the JIT's modules. Its disassembly dumps name every function they compile, so the
  // first programs of this run go once more through a browser with the dumps on. A module of the JIT has one function, number 0,
  // f(x, cpu, irqp, jl); the fuzzer's own functions have other numbers.
  let tiers = null;
  if (browserName === "webkit") {
    const dir = mkdtempSync(join(tmpdir(), "jsc-tier-")), log = join(dir, "log"), sh = join(dir, "browser.sh");
    writeFileSync(sh, `#!/bin/sh\nexec "${engine.executablePath()}" "$@" 2>"${log}"\n`, { mode: 0o755 });
    const b = await engine.launch({ executablePath: sh, env: { ...process.env, ...env(), JSC_dumpBBQDisassembly: "1", JSC_dumpOMGDisassembly: "1" } });
    page = await b.newPage();
    await load();
    const n = hot ? 128 : 256, d = await inPage({ config: list[0], seed, hot, words }, 0, [[0, n]]);
    await page.waitForTimeout(1000); // compiles in other threads
    await b.close();
    const by = { BBQ: new Set(), OMG: new Set() };
    for await (const l of createInterface({ input: createReadStream(log) })) {
      const m = /^Generated (BBQ|OMG)(?:forOSREntry)? functionIndexSpace:\(0\),sig:\(\(I64, I64, I64, I64\) -> \[I64\]\).*#(\w+)\)/.exec(l);
      if (m) by[m[1]].add(m[2]);
    }
    rmSync(dir, { recursive: true });
    tiers = { programs: n, modules: d.done.jit.compiled, bbq: by.BBQ.size, omg: by.OMG.size };
  }
  await browser.close();
  server.close();
  await worker.terminate();

  const n = impl.filter(Boolean).length, all = [...found.values()].sort((p, q) => q.count - p.count), ok = !bad;
  console.log("=== SUMMARY ===");
  console.log(`${ok ? "OK" : "FAIL"} ${name} ${mode}, ${version}${isolated ? "" : " (page not isolated)"} and V8 ${process.versions.v8}, seed ${seed}: ${round} rounds, ${Math.round((Date.now() - t0) / 1000)} s`);
  for (const [who, s] of [[browserName, sums.a], ["V8", sums.b]]) console.log(`  ${who}: ${s.cases} programs, ${s.runs} runs, ${s.insns} instructions, ${s.compiled} JIT modules, ${s.failed} compile failures, ${s.refused} refused, ${s.faults} faults`);
  console.log(`  forms: ${n} implemented, ${reached.filter((r, i) => r && impl[i]).length} tested, ${inlined.filter(Boolean).length} with JIT code of their own`);
  console.log(`  JIT capabilities (${browserName}): ${Object.entries(capsSeen).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  if (tiers) console.log(`  tiers (the first ${tiers.programs} programs again, with JavaScriptCore's dumps on): ${tiers.modules} JIT modules, ${tiers.bbq} compiled by BBQ, ${tiers.omg} by OMG`);
  console.log(`  JIT against interpreter: ${[...found.values()].filter((f) => /^(JIT|TRAP)/.test(f.key) && !f.open).reduce((a, f) => a + f.count, 0)} mismatches, ${loose} on UNPREDICTABLE words; crashes ${crashes}`);
  console.log(`  ${browserName} against V8: ${compared} cases compared, ${differ} differ${[...found.values()].filter((f) => f.key.startsWith("NAN")).length ? ", some only in NaN payloads (NAN below)" : ""}`);
  for (const f of all.slice(0, 30)) console.log(`  ${f.count} x ${f.open ? "UNPREDICTABLE " : ""}${f.key} [${f.where}]`);
  if (json) writeFileSync(json, JSON.stringify({ name, mode, version, seed, sums, compared, differ, found: all, names, reached, inlined, impl, capsSeen, tiers, arch: process.arch, crashes, digests }));
  process.exit(ok ? 0 : 1);
}
