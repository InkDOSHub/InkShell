// SPDX-License-Identifier: GPL-2.0-or-later
// JIT-FUZZ: one summary per build from the --json files of driver.mjs. Exit 1 if any run found something.
//   node merge.mjs a.json b.json ...
import { readFileSync } from "node:fs";
const runs = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f)));
let bad = runs.length ? 0 : 1;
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
console.log("=== SUMMARY ===");
console.log(lines.join("\n"));
process.exit(bad);
