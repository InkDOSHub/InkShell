import os, sys, time, hashlib, subprocess
try:
    import re, json, random
    from collections import Counter
except ImportError as e:
    sys.exit("Falta modulo (%s). No Debian/unkernel: apt-get install -y python3" % e)

SCALES = [float(x) for x in os.environ.get("SCALES", "0.05,0.25,1,2,4").split(",")]
BUDGET = float(os.environ.get("BUDGET", "240"))
TMO = int(os.environ.get("TMO", "900"))
W = os.path.join(os.path.expanduser("~"), "inkbench")
LOG = W + "/access.log"
D = W + "/files"
ENV = dict(os.environ, LC_ALL="C")
N = NF = NP = 0
LBL = ""
cur = []
res = {}
order = []

def setscale(s):
    global N, NF, NP
    N = int(400000 * s)
    NF = max(50, int(1500 * s))
    NP = max(30, int(300 * s))

def fill(cmd):
    for k, v in (("@LOG", LOG), ("@NF", str(NF)), ("@NP", str(NP)), ("@D", D), ("@W", W)):
        cmd = cmd.replace(k, v)
    return cmd

def done(group, name, dt, h):
    if name not in res:
        res[name] = {}
        order.append(name)
    res[name][LBL] = (dt, h)
    cur.append((group, dt))
    print("  %-22s %8.2fs" % (name, dt), flush=True)

def run(name, cmd):
    t0 = time.perf_counter()
    h = "FALHOU"
    try:
        r = subprocess.run(["sh", "-c", fill(cmd)], stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, env=ENV, timeout=TMO)
        if r.returncode == 0:
            h = hashlib.sha256(r.stdout).hexdigest()[:8]
        else:
            print("  erro:", r.stderr[-200:])
    except subprocess.TimeoutExpired:
        h = "TIMEOUT"
    done("sh", name, time.perf_counter() - t0, h)

def py(name, fn):
    t0 = time.perf_counter()
    out = fn()
    done("py", name, time.perf_counter() - t0, hashlib.sha256(out.encode()).hexdigest()[:8])

def b_loop():
    x = 0
    for i in range(1000000):
        x += i * i
    return str(x)

def b_sha():
    return hashlib.sha256(b"a" * 4000000).hexdigest()

def gen():
    r = random.Random(42)
    ips = ["10.%d.%d.%d" % (i % 7, (i // 7) % 250, i % 250) for i in range(5000)]
    paths = ["/api/item/%d" % i for i in range(60)]
    meth = ["GET"] * 7 + ["POST"] * 2 + ["PUT"]
    st = [200] * 14 + [404] * 3 + [500, 301]
    with open(LOG, "w") as f:
        buf = []
        for i in range(N):
            buf.append("%s %s %s %d %d %d\n" % (
                ips[int(r.random() * 5000)], meth[int(r.random() * 10)],
                paths[int(r.random() * 60)], st[int(r.random() * 19)],
                100 + int(r.random() * 800), int(r.random() * r.random() * 900)))
            if len(buf) >= 20000:
                f.write("".join(buf)); buf = []
        f.write("".join(buf))
    return str(N)

def parse():
    c = Counter(); bp = {}; lat = []
    with open(LOG) as f:
        for line in f:
            ip, m, p, s, b, l = line.split()
            c[(m, s)] += 1
            bp[p] = bp.get(p, 0) + int(b)
            lat.append(int(l))
    lat.sort()
    n = len(lat)
    out = {"c": sorted((k[0] + k[1], v) for k, v in c.items()),
           "top": sorted(bp.items(), key=lambda kv: (-kv[1], kv[0]))[:5],
           "p": [lat[n // 2], lat[int(n * .95)], lat[int(n * .99)]]}
    return json.dumps(out, sort_keys=True)

def rx():
    pat = re.compile(r"^(\d+\.\d+\.\d+\.\d+) (GET|POST|PUT) (/\S+) (\d{3}) (\d+) (\d+)$")
    n = tot = slow = 0
    with open(LOG) as f:
        for line in f:
            m = pat.match(line.rstrip("\n"))
            if m:
                n += 1
                tot += int(m.group(5))
                if int(m.group(6)) > 400:
                    slow += 1
    return "%d %d %d" % (n, tot, slow)

def basico():
    py("base: laco py", b_loop)
    py("base: sha256 py", b_sha)
    run("base: 100x /bin/true", r"""i=0; while [ $i -lt 100 ]; do /bin/true; i=$((i+1)); done""")

def suite():
    py("gerar log (py)", gen)
    run("wc + grep", r"""wc -l < @LOG; grep -c ' 500 ' @LOG; grep -c POST @LOG""")
    run("awk histograma", r"""awk 'BEGIN{s=0;m=0} {c[$4]++; s+=$5; if($6>m)m=$6} END{for(k in c) print k, c[k]; printf "%d %d\n", s, m}' @LOG | sort""")
    run("top IPs (pipeline)", r"""awk '{print $1}' @LOG | sort | uniq -c | awk '{print $1,$2}' | sort -k1,1nr -k2,2 | head -5""")
    run("sed + sha256", r"""sed 's/GET/get/;s/ 200 / OK /' @LOG | sha256sum""")
    run("sort completo", r"""sort @LOG | sha256sum""")
    run("gzip ida e volta", r"""gzip -c @LOG | gzip -dc | sha256sum""")
    run("criar arquivos", r"""rm -rf @D; mkdir -p @D; cd @D; i=0; while [ $i -lt @NF ]; do echo "file $i" > f$i.txt; echo data >> f$i.txt; i=$((i+1)); done; ls | wc -l""")
    run("tar criar+extrair", r"""cd @W && tar cf T.tar -C files . && rm -rf X && mkdir X && tar xf T.tar -C X && find X -type f | wc -l""")
    run("find -exec (spawns)", r"""find @D -type f -exec wc -c {} \; | awk '{s+=$1} END{printf "%d\n", s}'""")
    run("find|sort|xargs cat", r"""find @D -type f | sort | xargs cat | sha256sum""")
    run("laco com pipes", r"""i=0; while [ $i -lt @NP ]; do echo $i | sed 's/1/x/' | tr x y; i=$((i+1)); done | sha256sum""")
    py("parse log (py)", parse)
    py("regex log (py)", rx)

def level(label, fn):
    global LBL, cur
    LBL = label
    cur = []
    fn()
    sh_t = sum(t for g, t in cur if g == "sh")
    py_t = sum(t for g, t in cur if g == "py")
    print("%s => shell %.1fs | python %.1fs | total %.1fs" % (label, sh_t, py_t, sh_t + py_t), flush=True)
    return sh_t + py_t

def matrix():
    labels = ["L0"] + ["L%d" % i for i in range(1, len(SCALES) + 1)]
    used = [l for l in labels if any(l in v for v in res.values())]
    print()
    print("%-22s" % "etapa (segundos)" + "".join("%9s" % l for l in used) + "  hash")
    for n in order:
        v = res[n]
        cells = "".join("%9s" % ("%.2f" % v[l][0] if l in v else "-") for l in used)
        last = [l for l in used if l in v][-1]
        print("%-22s%s  %s" % (n, cells, v[last][1]))

print("motor:", os.uname().machine, "| niveis:", SCALES, "| BUDGET", BUDGET, flush=True)
try:
    subprocess.run(["rm", "-rf", W])
    os.makedirs(W)
    print("--- L0: basico", flush=True)
    level("L0", basico)
    prev_s = prev_t = None
    for i, s in enumerate(SCALES, 1):
        est = prev_t * s / prev_s if prev_t else 0
        if est > BUDGET:
            print("parei antes de L%d: estimativa %.0fs > BUDGET %.0fs" % (i, est, BUDGET))
            break
        setscale(s)
        print("--- L%d: SCALE %g (%d linhas, %d arquivos, %d ciclos)" % (i, s, N, NF, NP), flush=True)
        prev_t = level("L%d" % i, suite)
        prev_s = s
    matrix()
finally:
    subprocess.run(["rm", "-rf", W])
