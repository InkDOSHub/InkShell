// SPDX-License-Identifier: GPL-2.0-or-later
// JIT-FUZZ: one summary per build from the --json files of driver.mjs. Exit 1 if any run found something.
//   node merge.mjs a.json b.json ...
import { readFileSync } from "node:fs";
// Files of jsc.mjs are summed up apart, and the machines among them are compared with each other.
const files = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f)));
const runs = files.filter((r) => !r.digests), jsc = files.filter((r) => r.digests);
let bad = files.length ? 0 : 1;
const lines = [];
for (const name of [...new Set(runs.map((r) => r.name))].sort()) {
  const rs = runs.filter((r) => r.name === name), sum = (k) => rs.reduce((a, r) => a + r.total[k], 0);
  const forms = rs[0].forms.map((f, i) => ({
    name: f.name, impl: rs.some((r) => r.forms[i].impl),
    ...Object.fromEntries(["reached", "inlined", "faulted"].map((k) => [k, rs.reduce((a, r) => a + r.forms[i][k], 0)])),
  })).filter((f) => f.impl);
  const found = new Map();
  for (const r of rs) for (const f of r.found) { const g = found.get(f.key); if (g) g.count += f.count; else found.set(f.key, { ...f }); }
  const host = rs.reduce((a, r) => a + r.hostErrors.length, 0), count = (o) => [...found.values()].filter((f) => !!f.open === o).reduce((a, f) => a + f.count, 0), n = count(false);
  if (n || host) bad = 1;
  const low = [...forms].sort((a, b) => a.reached - b.reached)[0];
  lines.push(`${n || host ? "FAIL" : "OK"} ${name}: ${rs.length} seeds (${rs.map((r) => r.seed).join(" ")}), ${sum("cases")} programs, ${sum("runs")} runs, ${sum("insns")} instructions, ${Math.round(rs.reduce((a, r) => a + r.seconds, 0) / 60)} min`,
    `  forms: ${forms.length} implemented, ${forms.filter((f) => f.reached).length} tested, ${forms.filter((f) => f.inlined).length} with JIT code of their own, ${forms.filter((f) => f.faulted).length} seen faulting; least tested ${low.name} (${low.reached} programs)`,
    `  JIT: ${sum("compiles")} modules, ${sum("entries")} entries, ${sum("handbacks")} hand-backs, ${sum("fails")} compile failures; ${sum("faults")} faults`,
    `  mismatches: ${n}, on UNPREDICTABLE words ${count(true)}, host errors ${host}`);
  for (const f of [...found.values()].sort((a, b) => b.count - a.count).slice(0, 40)) lines.push(`  ${f.count} x ${f.open ? "UNPREDICTABLE " : ""}${f.key}  [seed ${rs.find((r) => r.found.some((g) => g.key === f.key)).seed}, ${f.where}]`);
}
for (const r of jsc) {
  const n = r.found.filter((f) => !f.open).reduce((a, f) => a + f.count, 0);
  if (n) bad = 1;
  lines.push(`${n ? "FAIL" : "OK"} JavaScriptCore ${r.arch} ${r.name} ${r.mode}: ${r.version}, seed ${r.seed}, ${r.sums.a.cases} programs, ${r.sums.a.insns} instructions, ${r.sums.a.compiled} JIT modules; ${n} finds; ${r.compared} programs compared with V8, ${r.differ} differ` +
    (r.tiers ? `; sample of ${r.tiers.modules} modules: ${r.tiers.bbq} in BBQ, ${r.tiers.omg} in OMG` : ""));
}
const archs = [...new Set(jsc.map((r) => r.arch))].sort();
if (archs.length > 1) {
  const all = archs.map((a) => new Map(jsc.filter((r) => r.arch === a).flatMap((r) => Object.entries(r.digests).map(([k, v]) => [`${r.name} seed ${r.seed} ${k}`, v]))));
  const both = [...all[0]].filter(([k]) => all[1].has(k)), other = both.filter(([k, v]) => all[1].get(k) !== v);
  if (other.length || !both.length) bad = 1;
  lines.push(`${other.length || !both.length ? "FAIL" : "OK"} JavaScriptCore on ${archs.join(" against ")}: ${both.length} batches of the same programs, ${other.length} differ`, ...other.slice(0, 20).map(([k]) => `  ${k}`));
}
console.log("=== SUMMARY ===");
console.log(lines.join("\n"));
process.exit(bad);
