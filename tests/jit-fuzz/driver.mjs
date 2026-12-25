// SPDX-License-Identifier: GPL-2.0-or-later
// JIT-FUZZ driver: runs a64-fuzz.wasm (fuzz.zig) for a time, in rounds with a fresh instance and the next engine
// configuration (what the page's engines offer: SIMD, fused multiply-add, chaining, regions v2), and sums up.
//   node driver.mjs a64-fuzz.wasm[,more.wasm] --host test/kwemu-jit-host.mjs --forms forms.txt
//     [--seed N] [--seconds N] [--name TEXT] [--json out.json] [--config NAME]
//   --until REGEX   stop at the first mismatch whose kind matches (the mutants of run.sh)
//   --case K        one case of --seed (with --config, from a report)
//   --words a,b,..  this program instead of random ones, from random states
// Exit status: 0 no mismatch, 1 mismatches (or a trap, or a module the engine refuses), 2 usage.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args.splice(i, 2)[1]; };
const flag = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 && !!args.splice(i, 1); };
const host = opt("host"), formsFile = opt("forms"), seed = BigInt(opt("seed", 1)), seconds = Number(opt("seconds", 60));
const name = opt("name", "fuzz"), json = opt("json"), only = opt("config"), one = opt("case"), words = opt("words"), until = opt("until");
const wasms = (args[0] ?? "").split(",").filter(Boolean);
if (!host || !formsFile || !wasms.length) { console.error("usage: see the head of driver.mjs"); process.exit(2); }
const { createJitHost, fusedFma } = await import(pathToFileURL(resolve(host)));
const forms = readFileSync(formsFile, "utf8").split("\n").filter((l) => l && l[0] !== "#").map((l) => {
  const [n, v, m] = l.split(" ");
  return { name: n, value: parseInt(v, 16), mask: parseInt(m, 16), impl: false, reached: 0, inlined: 0, faulted: 0 };
});
const configs = {
  chain: { chain: true }, // as js/core/jit.ts by default
  nofma: { fma: false, chain: true }, // Safari
  nosimd: { simd: false },
  v2: { v2: true, chain: true },
  notail: { tail: false },
  loop: { tail: false, chain: true }, // patch 0010: chaining through enter's loop (kwemu.chain=loop on iPhone/iPad)
};
if (only && !configs[only]) { console.error(`no config ${only}: ${Object.keys(configs).join(" ")}`); process.exit(2); }
const modules = wasms.map((f) => ({ name: basename(f, ".wasm"), mod: new WebAssembly.Module(readFileSync(f)) }));
const T = ["cases", "runs", "insns", "events", "faults", "compiles", "entries", "handbacks", "fails", "mismatches"];
const total = Object.fromEntries(T.map((k) => [k, 0])), hostErrors = new Map(), found = new Map();
let raw = 0, loose = 0, traps = 0, round = 0, stop = false;

function note(text, where) {
  // One kind of mismatch: the last form of the reduced program and what differs.
  const ids = /\n {2}forms([ \d]*)/.exec(text)?.[1].trim().split(" ").map((i) => forms[+i]?.name ?? "?") ?? [];
  const kinds = [...new Set([...text.matchAll(/\n {2}(x|v|sp|nzcv|fpcr|fpsr|tpidr_el0|memory|monitor)\d* ?[\da-f]*: JIT/g)].map((m) => m[1]))];
  const ev = /JIT event (\d+) .*interpreter event (\d+)/.exec(text);
  if (ev && ev[1] !== ev[2]) kinds.push(`event ${ev[1]}/${ev[2]}`);
  const key = `${text.startsWith("TRAP") ? "TRAP " : ""}${ids.join(" ")}: ${kinds.join(" ")}`;
  // Arm leaves the result open: shown, not a failure.
  const open = text.includes("\n  UNPREDICTABLE ");
  if (open) { raw--; loose++; }
  const f = found.get(key);
  raw++;
  if (until && new RegExp(until).test(key)) stop = true;
  if (f) { f.count++; return; }
  found.set(key, { key, open, count: 1, forms: ids, where, text });
  if (found.size <= 200) console.log(`[${where}] ${key}\n${text}`);
}

const t0 = Date.now(), left = () => seconds * 1000 - (Date.now() - t0);
const names = only ? [only] : Object.keys(configs);
while (round === 0 || (left() > 0 && one === undefined && !stop)) {
  const cname = names[round % names.length], m = modules[Math.floor(round / names.length) % modules.length];
  const where = `${name} ${m.name} --config ${cname}`;
  const jit = createJitHost({ eager: true, strict: true, simd: true, fma: true, tail: true, v2: false, chain: false, ...configs[cname] });
  let mem, out = "";
  const { exports: x } = new WebAssembly.Instance(m.mod, {
    env: { host_write: (fd, p, n) => { out += new TextDecoder().decode(new Uint8Array(mem.buffer, Number(p), Number(n))); } },
    unkernel: jit.imports,
  });
  mem = x.memory;
  jit.attach(x);
  const fp = Number(x.fz_forms(forms.length)), dv = new DataView(mem.buffer);
  forms.forEach((f, i) => { dv.setUint32(fp + 8 * i, f.value, true); dv.setUint32(fp + 8 * i + 4, f.mask, true); });
  x.fz_init();
  if (words) for (const w of words.split(",")) x.fz_word(parseInt(w, 16));
  // Every round has cases of its own; a report names seed and case.
  let k = one === undefined ? BigInt(round) << 32n : BigInt(one);
  const slice = Math.min(Math.max(seconds * 100, 5000), 20000), end = Date.now() + Math.min(slice, left());
  while (Date.now() < end || one !== undefined) {
    try {
      k = x.fz_run(seed, k, k + (one === undefined ? 200n : 1n));
    } catch (e) {
      traps++;
      x.fz_trapped();
      out += `  ${e.message}\n`;
      note(out, where);
      break;
    }
    if (out) note(out, where);
    out = "";
    if (one !== undefined || stop) break;
  }
  const at = (n) => Number(x.fz_counts(n)), d2 = new DataView(mem.buffer);
  forms.forEach((f, i) => {
    f.impl ||= d2.getUint8(at(0) + i) === 1;
    f.reached += d2.getUint32(at(1) + 4 * i, true);
    f.inlined += d2.getUint32(at(2) + 4 * i, true);
    f.faulted += d2.getUint32(at(3) + 4 * i, true);
  });
  T.forEach((t, i) => { total[t] += Number(d2.getBigUint64(at(4) + 8 * i, true)); });
  for (const e of jit.stats.errors) { const g = e.replace(/\d+/g, "N"); hostErrors.set(g, (hostErrors.get(g) ?? 0) + 1); if (hostErrors.get(g) === 1) console.log(`JIT HOST ERROR [${where}]: ${e}`); }
  round++;
}
const impl = forms.filter((f) => f.impl), hit = impl.filter((f) => f.reached), own = impl.filter((f) => f.inlined);
const list = [...found.values()].sort((a, b) => b.count - a.count);
const secs = Math.round((Date.now() - t0) / 1000), ok = !raw && !traps && !hostErrors.size;
console.log("=== SUMMARY ===");
console.log(`${ok ? "OK" : "FAIL"} ${name} seed ${seed}: ${total.cases} programs, ${total.runs} runs, ${total.insns} instructions in ${secs} s, ${round} rounds (${names.join(", ")}${fusedFma() ? "" : "; this CPU has no fused multiply-add"})`);
console.log(`forms: ${forms.length} in the table, ${impl.length} implemented, ${hit.length} tested, ${own.length} with JIT code of their own, ${impl.filter((f) => f.faulted).length} seen faulting; least tested ${Math.min(...impl.map((f) => f.reached))} programs`);
console.log(`JIT: ${total.compiles} modules, ${total.entries} entries, ${total.handbacks} hand-backs, ${total.fails} compile failures; ${total.faults} faults`);
console.log(`mismatches: ${raw} (${list.filter((f) => !f.open).length} kinds), on UNPREDICTABLE words ${loose} (${list.filter((f) => f.open).length} kinds), traps ${traps}, host errors ${[...hostErrors.values()].reduce((a, b) => a + b, 0)}`);
for (const f of list.slice(0, 40)) console.log(`  ${f.count} x ${f.open ? "UNPREDICTABLE " : ""}${f.key}`);
if (hit.length < impl.length) console.log(`not tested: ${impl.filter((f) => !f.reached).slice(0, 20).map((f) => f.name).join(" ")}`);
if (json) writeFileSync(json, JSON.stringify({ name, seed: String(seed), seconds: secs, total, forms, found: list, hostErrors: [...hostErrors] }));
process.exit(ok ? 0 : 1);
