def t(name); t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC); yield; puts "#{name} #{((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1000).round}"; $stdout.flush; end
t("loop") { s = 0; i = 0; while i < 10_000_000; s += i; i += 1; end }
def f(x) x + 1 end
t("calls") { x = 0; i = 0; while i < 3_000_000; x = f(x); i += 1; end }
t("string") {
  parts = []
  200_000.times { |i| parts << format("item %d:%s", i, "ab" * 3) }
  s = parts.join(",")
  n = s.scan(/item (\d+)/).size
  u = s.upcase[0, 1_000_000].gsub("ITEM", "x")
}
t("hash") {
  d = {}; 200_000.times { |i| d["k#{i}"] = i }
  s = 0; 200_000.times { |i| s += d["k#{i}"] }
  a = Array.new(1_000_000) { |i| i * 2 }
}
t("sort") { r = Random.new(1); a = Array.new(400_000) { r.rand }; a.sort }
