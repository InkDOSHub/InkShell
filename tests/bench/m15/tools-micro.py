# Item M15: per-tool micro-benchmark, WebAssembly catalog program vs the emulated busybox applet, same guest, same machine.
# Needs the catalog tools installed (apk add gzip grep sed coreutils hashtools onetrue-awk findutils tar).
# Output lines: M15MB|tool|case|impl(bb/wasm)|best ms of REPS|sha256[:8] of the output
# bb = /bin/busybox TOOL (aarch64, emulated); wasm = /usr/local/bin/TOOL (catalog, runs through inkwasi). Big cases: 100k-line log.
import os, sys, time, hashlib, subprocess, random
N = int(os.environ.get("N", "100000")); REPS = int(os.environ.get("REPS", "3"))
W = os.path.join(os.path.expanduser("~"), "m15mb"); os.makedirs(W + "/files", exist_ok=True)
L = W + "/access.log"; OUT = W + "/out.bin"
r = random.Random(42)
ips = ["10.%d.%d.%d" % (i % 7, (i // 7) % 250, i % 250) for i in range(5000)]
paths = ["/api/item/%d" % i for i in range(60)]
meth = ["GET"] * 7 + ["POST"] * 2 + ["PUT"]; st = [200] * 14 + [404] * 3 + [500, 301]
with open(L, "w") as f:
    for i in range(N):
        f.write("%s %s %s %d %d %d\n" % (ips[int(r.random() * 5000)], meth[int(r.random() * 10)], paths[int(r.random() * 60)], st[int(r.random() * 19)], 100 + int(r.random() * 800), int(r.random() * r.random() * 900)))
for i in range(300):
    open("%s/files/f%d.txt" % (W, i), "w").write("file %d\ndata\n" % i)
def sh(c):
    subprocess.run(["sh", "-c", c], check=True)
BB = "/bin/busybox "
sh("%sgzip -c %s > %s/l.gz; %sawk '{print $1}' %s | %ssort > %s/ips.sorted; %suniq -c %s/ips.sorted | %sawk '{print $1,$2}' > %s/cnt.txt" % (BB, L, W, BB, L, BB, W, BB, W, BB, W))
IPS = W + "/ips.sorted"; CNT = W + "/cnt.txt"; GZ = W + "/l.gz"
# (tool, case, command with {T} = the program; the shell redirects to OUT)
CASES = [
  ("gzip", "compress 100k lines", "{T} -c " + L),
  ("gzip", "decompress", "{T} -dc " + GZ),
  ("grep", "-c ' 500 '", "{T} -c ' 500 ' " + L),
  ("grep", "POST (print)", "{T} POST " + L),
  ("wc", "-l < file", "{T} -l < " + L),
  ("sed", "2 substitutions", "{T} 's/GET/get/;s/ 200 / OK /' " + L),
  ("sha256sum", "100k-line file", "{T} " + L),
  ("sort", "100k lines", "{T} " + L),
  ("sort", "-k1,1nr -k2,2 (5k lines)", "{T} -k1,1nr -k2,2 " + CNT),
  ("uniq", "-c (100k sorted)", "{T} -c " + IPS),
  ("awk", "print $1", "{T} '{print $1}' " + L),
  ("awk", "histogram", "{T} 'BEGIN{s=0;m=0} {c[$4]++; s+=$5; if($6>m)m=$6} END{for(k in c) print k, c[k]; printf \"%d %d\\n\", s, m}' " + L),
  ("tr", "x->y 100k lines", "{T} x y < " + L),
  ("cut", "-d' ' -f1", "{T} -d' ' -f1 " + L),
  ("head", "-n 5", "{T} -n 5 " + L),
  ("find", "300 files -type f", "{T} " + W + "/files -type f"),
  ("tar", "create 300 files", "{T} cf - -C " + W + "/files ."),
  # tiny input, 30 spawns: the cost of starting the program (WebAssembly floor vs emulated exec)
  ("sed", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T} 's/1/x/'; i=$((i+1)); done"),
  ("tr", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T} 1 x; i=$((i+1)); done"),
  ("grep", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T} 1; i=$((i+1)); done"),
  ("awk", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T} '{print $1}'; i=$((i+1)); done"),
  ("wc", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T} -l; i=$((i+1)); done"),
  ("sort", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T}; i=$((i+1)); done"),
  ("sha256sum", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T}; i=$((i+1)); done"),
  ("gzip", "tiny x30", "i=0; while [ $i -lt 30 ]; do echo $i | {T} -c; i=$((i+1)); done"),
]
for tool, case, cmd in CASES:
    for impl, T in (("bb", BB + tool), ("wasm", "/usr/local/bin/" + tool)):
        if impl == "wasm" and not os.path.exists("/usr/local/bin/" + tool):
            print("M15MB|%s|%s|%s|-1|missing" % (tool, case, impl), flush=True); continue
        best = None
        for _ in range(REPS):
            t0 = time.perf_counter()
            rc = subprocess.run(["sh", "-c", cmd.replace("{T}", T) + " > " + OUT], stderr=subprocess.DEVNULL).returncode
            dt = (time.perf_counter() - t0) * 1000
            best = dt if best is None or dt < best else best
        h = hashlib.sha256(open(OUT, "rb").read()).hexdigest()[:8] + ("" if rc == 0 else "-rc%d" % rc)
        print("M15MB|%s|%s|%s|%.0f|%s" % (tool, case, impl, best, h), flush=True)
subprocess.run(["rm", "-rf", W])
print("M15-micro-done", flush=True)
# round 1
