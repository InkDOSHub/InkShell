# Item M12 (measure only): runs b.py unchanged but, at the end of every step, prints one short line with the guest's own view:
#   M12|step|level|wall s|cpu s (self+children user+sys)|wait s (wall-cpu: I/O, pipes, scheduler, host latency)|subprocess.run calls|forks (/proc/stat)|idle s|iowait s
# usage: python3 b-instr.py /path/to/b.py   (env SCALES/BUDGET as for b.py)
import os, sys, subprocess
path = sys.argv[1]
src = open(path).read().replace("def done(group, name, dt, h):\n", "def done(group, name, dt, h):\n    _hook(name, dt)\n", 1)
T = {"runs": 0}
_run = subprocess.run
def _counting_run(*a, **k):
    T["runs"] += 1
    return _run(*a, **k)
subprocess.run = _counting_run
def pstat():
    d = {}
    try:
        for l in open("/proc/stat"):
            p = l.split()
            if p[0] == "cpu":
                d["cpu"] = [int(x) for x in p[1:]]
            elif p[0] == "processes":
                d["proc"] = int(p[1])
    except Exception:
        pass
    return d
last = {"t": os.times(), "s": pstat(), "runs": 0}
ns = {"__name__": "__main__", "__file__": path}
def _hook(name, dt):
    t = os.times(); s = pstat()
    cpu = sum(t[:4]) - sum(last["t"][:4])
    runs = T["runs"] - last["runs"]
    forks = idle = iow = -1
    if "proc" in s and "proc" in last["s"]:
        forks = s["proc"] - last["s"]["proc"]
    if "cpu" in s and "cpu" in last["s"] and len(s["cpu"]) > 4 and len(last["s"]["cpu"]) > 4:
        idle = (s["cpu"][3] - last["s"]["cpu"][3]) / 100.0
        iow = (s["cpu"][4] - last["s"]["cpu"][4]) / 100.0
    print("M12|%s|%s|%.2f|%.2f|%.2f|%d|%d|%.1f|%.1f" % (name, ns.get("LBL", "?"), dt, cpu, dt - cpu, runs, forks, idle, iow), flush=True)
    last["t"] = t; last["s"] = s; last["runs"] = T["runs"]
ns["_hook"] = _hook
exec(compile(src, path, "exec"), ns)
