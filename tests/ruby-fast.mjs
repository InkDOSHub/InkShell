// RUBY-FAST (Fila SPEED): ruby.wasm candidates vs the runner's native ruby (apt), same 5 workloads as RUBY-LUA (#436), timed inside Ruby,
// plus start-up, plus a small correctness set (json, string/regex, exceptions, fibers/Enumerator, File I/O, gem list). [CI-Node]: V8, not Safari.
// node tests/ruby-fast.mjs LABEL=WASMFILE[@USRDIR] ...    (GitHub Actions only, .github/workflows/ruby-fast.yml)
// USRDIR (optional) is preopened as /usr (official ruby.wasm builds keep the stdlib in usr/local/lib/ruby, the VMware build embeds it).
import { WASI } from 'node:wasi';
import { readFileSync, writeFileSync, mkdtempSync, appendFileSync, openSync, closeSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'rubyfast-'));
const REPS = +(process.env.REPS || 2);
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
const CHECK = `
def chk(n); r = yield; puts "#{n} #{r ? 'OK' : 'FAIL'}"; rescue Exception => e; puts "#{n} FAIL #{e.class}"; end
chk("json") { require "json"; JSON.parse(JSON.generate({"a" => [1, 2, {"b" => nil}]})) == {"a" => [1, 2, {"b" => nil}]} }
chk("regex") { "hello world 42" =~ /(\\w+) (\\w+) (\\d+)/ && $3 == "42" && "a-b_c".tr("-_", "  ") == "a b c" && "abc".gsub(/b/) { |m| m.upcase } == "aBc" }
chk("exc") { begin; raise ArgumentError, "x"; rescue => e; e.message == "x"; end && (Integer("z") rescue :bad) == :bad && catch(:k) { throw :k, 5 } == 5 }
chk("fiber") { f = Fiber.new { Fiber.yield 1; 2 }; [f.resume, f.resume] == [1, 2] }
chk("enum") { e = [1, 2, 3].each; [e.next, e.next, e.next] == [1, 2, 3] && (1..Float::INFINITY).lazy.map { |x| x * 2 }.first(3) == [2, 4, 6] }
chk("file") { File.write("/w/t.txt", "a\\nb\\n"); File.read("/w/t.txt") == "a\\nb\\n" && File.readlines("/w/t.txt").size == 2 && File.exist?("/w/t.txt") }
chk("gem") { Gem::Specification.to_a.is_a?(Array) && Gem.respond_to?(:loaded_specs) }
chk("gc") { a = []; 300_000.times { |i| a << "s#{i}" }; GC.start; a.size == 300_000 }
chk("thread") { Thread.new { 7 }.value == 7 }
puts RUBY_DESCRIPTION
`;
writeFileSync(join(dir, 'bench.rb'), RUBY);
writeFileSync(join(dir, 'check.rb'), CHECK);
const parse = (out) => Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).filter((p) => p.length === 2 && /^\d+$/.test(p[1])).map(([k, v]) => [k, +v]));
const ms = (f) => { const t0 = performance.now(); f(); return performance.now() - t0; };
const names = ['loop', 'calls', 'string', 'hash', 'sort'];
const min = (a, b) => { const r = {}; for (const k of [...names, 'start']) r[k] = Math.min(a[k] ?? Infinity, b[k]); return r; };

const native = () => {
  const bin = 'ruby';
  let r = null;
  for (let i = 0; i < REPS; i++) { const x = parse(execFileSync(bin, [join(dir, 'bench.rb')], { encoding: 'utf8' })); r = r ? min(r, { ...x, start: Infinity }) : { ...x, start: Infinity }; }
  let s = 0; for (let i = 0; i < 5; i++) s += ms(() => execFileSync(bin, ['-e', '1'])); r.start = Math.round(s / 5);
  return r;
};
const mods = new Map();
const runWasm = async (c, args) => {
  if (!mods.has(c.file)) mods.set(c.file, await WebAssembly.compile(readFileSync(c.file)));
  const of = join(dir, 'out.txt'); writeFileSync(of, '');
  const o = openSync(of, 'w');
  const preopens = { '/w': dir }; if (c.usr) preopens['/usr'] = c.usr;
  const w = new WASI({ version: 'preview1', args: ['ruby', ...args], env: { HOME: '/w' }, preopens, stdout: o, stderr: o, returnOnExit: true });
  const inst = await WebAssembly.instantiate(mods.get(c.file), w.getImportObject());
  const t0 = performance.now(); let rc; try { rc = w.start(inst); } catch (e) { rc = 'throw ' + e.message; } const t = performance.now() - t0;
  closeSync(o);
  return { rc, out: readFileSync(of, 'utf8'), ms: t };
};
const wasm = async (c) => {
  let r = null;
  for (let i = 0; i < REPS; i++) {
    const b = await runWasm(c, ['/w/bench.rb']);
    const x = parse(b.out);
    if (b.rc !== 0 || Object.keys(x).length < 5) return { error: `rc=${b.rc} ${b.out.slice(-300)}` };
    r = r ? min(r, { ...x, start: Infinity }) : { ...x, start: Infinity };
  }
  let s = 0; for (let i = 0; i < 5; i++) s += (await runWasm(c, ['-e', '1'])).ms; r.start = Math.round(s / 5);
  const ck = await runWasm(c, ['/w/check.rb']);
  r.check = ck.out.trim().split('\n').filter((l) => /^(\w+) (OK|FAIL)/.test(l) || /ruby \d/.test(l)).join('; ') + (ck.rc !== 0 ? ` rc=${ck.rc} ${ck.out.slice(-150).replace(/\s+/g, ' ')}` : '');
  r.size = readFileSync(c.file).length;
  const m = mods.get(c.file);
  const ex = WebAssembly.Module.exports(m).map((e) => e.name), im = WebAssembly.Module.imports(m).map((e) => e.module + '.' + e.name);
  r.asyncify = ex.filter((n) => /asyncify/.test(n)).length + ' exports';
  r.imports = im.filter((n) => !/^wasi_snapshot_preview1/.test(n)).slice(0, 8).join(',');
  return r;
};

const cands = process.argv.slice(2).map((a) => { const [label, rest] = a.split('='); const [file, usr] = rest.split('@'); return { label, file, usr }; });
const res = { native: null }, order = [];
try { res.native = native(); } catch (e) { res.native = { error: String(e.message).slice(0, 200) }; }
for (const c of cands) { try { res[c.label] = await wasm(c); } catch (e) { res[c.label] = { error: String(e.message).slice(0, 300) }; } order.push(c.label); }
console.log(JSON.stringify(res, null, 1));
const x = (a, b) => (a && b ? (a / b).toFixed(1) + 'x' : '?');
const sum = ['=== SUMMARY ===', 'RUBY-FAST [CI-Node, ubuntu runner]: ms native / candidate (ratio), best of ' + REPS, 'native: ' + names.concat('start').map((k) => `${k} ${res.native[k]}`).join(', ')];
for (const l of order) {
  const w = res[l], n = res.native;
  if (!w || w.error) { sum.push(`FAIL ${l}: ${w && w.error ? w.error.replace(/\s+/g, ' ') : 'none'}`); continue; }
  let g = 0;
  for (const nm of names) g += Math.log(w[nm] / n[nm]);
  sum.push(`${l}: geo ${Math.exp(g / names.length).toFixed(2)}x | ` + names.concat('start').map((k) => `${k} ${w[k]} (${x(w[k], n[k])})`).join(', ') + ` | ${(w.size / 1e6).toFixed(1)} MB, asyncify ${w.asyncify}`);
  const bad = (w.check.match(/\w+ FAIL[^;]*/g) || []);
  sum.push(`  check ${bad.length ? 'FAIL ' + bad.join(' ') : 'OK'} | ${w.check.split(';').pop().trim()}`);
}
const text = sum.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '```\n' + text + '\n```\n');
