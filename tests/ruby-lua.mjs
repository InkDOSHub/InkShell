// RUBY-LUA measure (Fila SPEED, 1 pt): catalog ruby.wasm (Ruby 3.2.2, VMware Labs) and lua.wasm (Lua 5.4.7, wasm-tools-20) in Node's WASI
// vs the runner's native ruby / lua5.4 (apt), same 5 workloads per language (loop, calls, string ops, hash/table ops, sort), timed inside
// the interpreter, plus start-up, plus the same .wasm after `wasm-opt -O3`. [CI-Node]: V8, not Safari. Same method as tests/py-fast.mjs (#399).
// node tests/ruby-lua.mjs RUBYWASM LUAWASM [RUBYWASM_O3 LUAWASM_O3]   (GitHub Actions only, .github/workflows/ruby-lua.yml)
import { WASI } from 'node:wasi';
import { readFileSync, writeFileSync, mkdtempSync, appendFileSync, existsSync, openSync, closeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'rubylua-'));
const LUA = `
local c = os.clock
local function t(name, fn) local t0 = c(); fn(); print(name .. " " .. string.format("%.0f", (c() - t0) * 1000)) io.stdout:flush() end
t("loop", function() local s = 0; for i = 1, 30000000 do s = s + i end end)
t("calls", function() local function f(x) return x + 1 end; local x = 0; for i = 1, 5000000 do x = f(x) end end)
t("string", function()
  local parts = {}
  for i = 1, 300000 do parts[#parts + 1] = string.format("item %d:%s", i, ("ab"):rep(3)) end
  local s = table.concat(parts, ",")
  local n = 0; for w in s:gmatch("item (%d+)") do n = n + 1 end
  local u = s:upper():sub(1, 1000000):gsub("ITEM", "x")
end)
t("table", function()
  local d = {}; for i = 1, 300000 do d["k" .. i] = i end
  local s = 0; for i = 1, 300000 do s = s + d["k" .. i] end
  local a = {}; for i = 1, 1000000 do a[i] = i * 2 end
end)
t("sort", function() math.randomseed(1); local a = {}; for i = 1, 400000 do a[i] = math.random() end; table.sort(a) end)
`;
const RUBY = `
def t(name); t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC); yield; puts "#{name} #{((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1000).round}"; $stdout.flush; end
t("loop") { s = 0; i = 0; while i < 10_000_000; s += i; i += 1; end }
def f(x) x + 1 end
t("calls") { x = 0; i = 0; while i < 3_000_000; x = f(x); i += 1; end }
t("string") {
  parts = []
  200_000.times { |i| parts << format("item %d:%s", i, "ab" * 3) }
  s = parts.join(",")
  n = s.scan(/item (\\d+)/).size
  u = s.upcase[0, 1_000_000].gsub("ITEM", "x")
}
t("hash") {
  d = {}; 200_000.times { |i| d["k#{i}"] = i }
  s = 0; 200_000.times { |i| s += d["k#{i}"] }
  a = Array.new(1_000_000) { |i| i * 2 }
}
t("sort") { r = Random.new(1); a = Array.new(400_000) { r.rand }; a.sort }
`;
writeFileSync(join(dir, 'bench.lua'), LUA);
writeFileSync(join(dir, 'bench.rb'), RUBY);
writeFileSync(join(dir, 'info.rb'), 'puts RUBY_DESCRIPTION; puts "CFLAGS " + RbConfig::CONFIG["CFLAGS"].to_s; puts "OPTFLAGS " + RbConfig::CONFIG["optflags"].to_s; puts "ARCH " + RbConfig::CONFIG["arch"].to_s; puts "YJIT " + (defined?(RubyVM::YJIT) ? RubyVM::YJIT.enabled?.to_s : "no"); puts "MJIT_SUPPORT " + RbConfig::CONFIG["MJIT_SUPPORT"].to_s\n');
const parse = (out) => Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).filter((p) => p.length === 2 && /^\d+$/.test(p[1])).map(([k, v]) => [k, +v]));
const ms = (f) => { const t0 = performance.now(); f(); return performance.now() - t0; };

const native = (lang) => {
  const [bin, file, idle] = lang === 'lua' ? ['lua5.4', 'bench.lua', ['-e', '']] : ['ruby', 'bench.rb', ['-e', '1']];
  const r = parse(execFileSync(bin, [join(dir, file)], { encoding: 'utf8' }));
  let s = 0; for (let i = 0; i < 5; i++) s += ms(() => execFileSync(bin, idle)); r.start = Math.round(s / 5);
  return r;
};
const mods = new Map();
const runWasm = async (file, argv0, args) => {
  if (!mods.has(file)) mods.set(file, await WebAssembly.compile(readFileSync(file)));
  const fd = join(dir, 'out.txt'); writeFileSync(fd, '');
  const o = openSync(fd, 'w');
  const w = new WASI({ version: 'preview1', args: [argv0, ...args], env: { HOME: '/w' }, preopens: { '/w': dir }, stdout: o, stderr: o, returnOnExit: true });
  const inst = await WebAssembly.instantiate(mods.get(file), w.getImportObject());
  const t0 = performance.now(); let rc; try { rc = w.start(inst); } catch (e) { rc = 'throw ' + e.message; } const t = performance.now() - t0;
  closeSync(o);
  return { rc, out: readFileSync(fd, 'utf8'), ms: t };
};
const wasm = async (lang, file) => {
  const [argv0, bench, idle] = lang === 'lua' ? ['lua', '/w/bench.lua', ['-e', '']] : ['ruby', '/w/bench.rb', ['-e', '1']];
  const t0 = performance.now();
  const b = await runWasm(file, argv0, [bench]);
  const wall = performance.now() - t0;
  const r = parse(b.out);
  if (b.rc !== 0 || Object.keys(r).length < 5) return { error: `rc=${b.rc} ${b.out.slice(-300)}` };
  r.wall_check = Math.round(wall) + ' wall vs ' + Object.entries(r).reduce((a, [, v]) => a + v, 0) + ' in-script';
  let s = 0; for (let i = 0; i < 5; i++) s += (await runWasm(file, argv0, idle)).ms; r.start = Math.round(s / 5);
  return r;
};

const files = { ruby: process.argv[2], lua: process.argv[3] };
const o3 = { ruby: process.argv[4], lua: process.argv[5] };
const res = {};
for (const lang of ['lua', 'ruby']) {
  res[lang] = { native: null, wasm: null, o3: null };
  try { res[lang].native = native(lang); } catch (e) { res[lang].native = { error: String(e.message).slice(0, 200) }; }
  res[lang].wasm = await wasm(lang, files[lang]);
  if (o3[lang] && existsSync(o3[lang])) res[lang].o3 = await wasm(lang, o3[lang]);
}
const info = await runWasm(files.ruby, 'ruby', ['/w/info.rb']);
console.log(JSON.stringify(res, null, 1));
console.log('ruby.wasm info:\n' + info.out);
const names = { lua: ['loop', 'calls', 'string', 'table', 'sort', 'start'], ruby: ['loop', 'calls', 'string', 'hash', 'sort', 'start'] };
const x = (a, b) => (a && b ? (a / b).toFixed(1) + 'x' : '?');
const sum = ['=== SUMMARY ===', 'RUBY-LUA measure [CI-Node, ubuntu runner]: ms native / .wasm / after wasm-opt -O3 (ratio to native)'];
for (const lang of ['lua', 'ruby']) {
  const { native: n, wasm: w, o3: p } = res[lang];
  if (!w || w.error) { sum.push(`FAIL ${lang}.wasm: ${w && w.error ? w.error.replace(/\s+/g, ' ') : 'none'}`); continue; }
  if (!n || n.error) { sum.push(`FAIL native ${lang}: ${n && n.error}`); continue; }
  let g = 0, g3 = 0, k = 0, k3 = 0;
  for (const nm of names[lang]) {
    sum.push(`${lang} ${nm}: ${n[nm]} / ${w[nm]} (${x(w[nm], n[nm])})` + (p && !p.error ? ` / ${p[nm]} (${x(p[nm], n[nm])}, o3 vs wasm ${((1 - p[nm] / w[nm]) * 100).toFixed(0)}%)` : ''));
    if (nm !== 'start') { g += Math.log(w[nm] / n[nm]); k++; if (p && !p.error) { g3 += Math.log(p[nm] / n[nm]); k3++; } }
  }
  sum.push(`${lang} geo mean (without start): wasm ${Math.exp(g / k).toFixed(1)}x` + (k3 ? `, wasm-opt -O3 ${Math.exp(g3 / k3).toFixed(1)}x` : ', wasm-opt n/a') + `; ${w.wall_check}`);
}
sum.push('ruby.wasm flags: ' + info.out.replace(/\s*\n\s*/g, ' | ').slice(0, 400));
const text = sum.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + text + '\n```\n');
