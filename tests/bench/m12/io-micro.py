# Item M12 (measure only): guest micro-benchmarks, same script on both engines.
# Lines: M12IO|dir|fstype|write MB/s|fsync s|read MB/s|small files/s  and  M12SH|name|seconds (busybox: shell loop, awk loop, sha256sum, gzip, exec floor).
import os, time, subprocess
def fstype(d):
    best = ("", "?")
    try:
        d = os.path.realpath(d)
        for l in open("/proc/mounts"):
            p = l.split()
            if (d == p[1] or d.startswith(p[1].rstrip("/") + "/")) and len(p[1]) >= len(best[0]):
                best = (p[1], p[2])
    except Exception:
        pass
    return best[1]
def drop():
    try:
        os.sync()
        open("/proc/sys/vm/drop_caches", "w").write("3\n")
    except Exception:
        pass
def io(d):
    if not os.path.isdir(d) or not os.access(d, os.W_OK):
        return
    w = os.path.join(d, "m12io")
    os.makedirs(w, exist_ok=True)
    f = os.path.join(w, "big.bin")
    chunk = b"x" * 1048576
    n = 16
    t0 = time.perf_counter()
    with open(f, "wb") as fh:
        for _ in range(n):
            fh.write(chunk)
        fh.flush()
        t1 = time.perf_counter()
        os.fsync(fh.fileno())
    t2 = time.perf_counter()
    drop()
    t3 = time.perf_counter()
    with open(f, "rb") as fh:
        while fh.read(1048576):
            pass
    t4 = time.perf_counter()
    k = 300
    t5 = time.perf_counter()
    for i in range(k):
        with open(os.path.join(w, "s%d" % i), "w") as fh:
            fh.write("file %d\n" % i)
    for i in range(k):
        open(os.path.join(w, "s%d" % i)).read()
    t6 = time.perf_counter()
    print("M12IO|%s|%s|%.1f|%.2f|%.1f|%.0f" % (d, fstype(d), n / max(t1 - t0, 1e-6), t2 - t1, n / max(t4 - t3, 1e-6), 2 * k / max(t6 - t5, 1e-6)), flush=True)
    subprocess.run(["rm", "-rf", w])
for d in (os.path.expanduser("~"), "/tmp", "/dev/shm"):
    io(d)
def sh(name, cmd):
    t0 = time.perf_counter()
    subprocess.run(["sh", "-c", cmd], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("M12SH|%s|%.2f" % (name, time.perf_counter() - t0), flush=True)
sh("sh loop 30000", "i=0; while [ $i -lt 30000 ]; do i=$((i+1)); done")
sh("awk loop 3M", "awk 'BEGIN{for(i=0;i<3000000;i++)s+=i; print s}'")
sh("sha256sum 16MB", "head -c 16777216 /dev/zero | sha256sum")
sh("gzip 8MB", "head -c 8388608 /dev/zero | gzip -c | wc -c")
sh("200x /bin/true", "i=0; while [ $i -lt 200 ]; do /bin/true; i=$((i+1)); done")
sh("100x sh -c true", "i=0; while [ $i -lt 100 ]; do sh -c true; i=$((i+1)); done")
print("M12-io-done", flush=True)
