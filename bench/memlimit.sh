#!/bin/sh
# memlimit: pushes the terminal's memory close to its limit and checks that no data is lost.
#   curl -sLo memlimit https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/memlimit.sh; sh memlimit
# Run as root (the default user). It mounts a memory disk (tmpfs) at /run/memlimit sized to free RAM + free swap
# - 400 MB, fills 85% of it with 4 writers in parallel while a SQLite job builds a 100k-row table and queries it,
# shows RAM / zram / swap disk / /data bars live with their peaks, reads every byte back, deletes everything and
# unmounts (also on Ctrl+C). It stops early if free swap falls under 300 MB. Ends with "=== SUMMARY ===".
# Your files are not touched (the data lives in memory and swap). It may take several minutes; keep the
# browser in front, or the system may close the tab.
# Written with Claude Code running inside InkShell on an iPhone (owner, 14/12); reviewed for the repository.
# python3 here is WebAssembly (WASI): no fork, threads or os.geteuid, so workers are separate python3 processes.
MNT=/run/memlimit
[ "$(id -u)" = 0 ] || { echo "memlimit: run it as root (it mounts a memory disk)" >&2; exit 1; }
SCRIPT=$(mktemp /tmp/memlimit.XXXXXX) || exit 1
trap 'rm -f "$SCRIPT"' EXIT
cat > "$SCRIPT" <<'PYEOF'
#!/usr/bin/env python3
"""MEMORY LIMIT TEST - fills a tmpfs to 85% with 4 writer workers + 1 sqlite worker.

Usage: python3 memlimit.py [MOUNTPOINT] [TMPFS_SIZE_MB]
Designed for a WASI python3: no fork/threads; workers are separate python3
processes started with subprocess.Popen.
"""
import os
import sys
import time
import shutil
import subprocess

MNT = sys.argv[1] if len(sys.argv) > 1 else "/mnt/ram"
MB = 1024 * 1024
WIDTH = 44
BAR_W = 24
N_WRITERS = 4
FILE_SIZE = 50 * MB
SAFE_SWAP_MB = 300
SQL_ROWS = int(os.environ.get("MEMLIMIT_SQL_ROWS", "100000"))
SQL_BUILD_TIMEOUT = 300   # seconds to wait for the table build before writers start
SQL_MIN_QUERIES = 20      # keep the run going until SQL did at least this many
STOP_FILE = os.path.join(MNT, ".stop")

# --------------------------------------------------------------------------
# Shared code: data generator used by writer workers and by the verifier.
# --------------------------------------------------------------------------
COMMON = r'''
import random
CH = 1 << 20
_WORDS = ("alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima "
          "mike november oscar papa quebec romeo sierra tango uniform victor whiskey "
          "xray yankee zulu memory limit swap zram tmpfs page cache data block test").split()
def make_block(w):
    r = random.Random(w * 7919 + 17)
    parts, n, line = [], 0, 0
    while n < CH:
        s = r.choice(_WORDS) + str(r.randrange(1000))
        line += len(s) + 1
        if line > 70:
            s += "\n"; line = 0
        else:
            s += " "
        parts.append(s); n += len(s)
    return "".join(parts).encode()[:CH]
def chunk(block, w, n, k):
    return ("#w%d:f%d:c%d#" % (w, n, k)).ljust(32, "-").encode() + block[32:]
'''

WRITER = COMMON + r'''
import os, sys
# memlimit-worker
w = int(sys.argv[1]); d = sys.argv[2]; share = int(sys.argv[3])
fsize = int(sys.argv[4]); stop = sys.argv[5]
block = make_block(w)
os.makedirs(d, exist_ok=True)
written = 0; n = 0
while written < share and not os.path.exists(stop):
    size = min(fsize, share - written)
    with open(os.path.join(d, "f%04d.dat" % n), "wb") as f:
        k = 0; left = size
        while left > 0:
            if os.path.exists(stop):
                sys.exit(3)
            c = chunk(block, w, n, k)[:left]
            f.write(c); left -= len(c); written += len(c); k += 1
    n += 1
sys.exit(3 if written < share else 0)
'''

SQLITE_PY = r'''
import sqlite3, sys, os, random
# memlimit-worker
import time, traceback
db, status, stop = sys.argv[1], sys.argv[2], sys.argv[3]
def _excepthook(t, v, tb):
    try:
        with open(os.path.join(os.path.dirname(status), "stderr.log"), "w") as f:
            f.write("".join(traceback.format_exception(t, v, tb)))
    except OSError:
        pass
    sys.__excepthook__(t, v, tb)
sys.excepthook = _excepthook
rows = int(sys.argv[4]) if len(sys.argv) > 4 else 100000
def st(s):
    with open(status + ".tmp", "w") as f: f.write(s)
    os.replace(status + ".tmp", status)
st("building")
for ext in ("", "-journal", "-wal"):
    try: os.remove(db + ext)
    except OSError: pass
c = sqlite3.connect(db)
c.execute("DROP TABLE IF EXISTS t")
c.execute("CREATE TABLE t(id INTEGER PRIMARY KEY, k INTEGER, v TEXT)")
r = random.Random(42)
c.executemany("INSERT INTO t(k, v) VALUES (?, ?)",
              ((r.randrange(1000), "row%d-" % i + "x" * r.randrange(20, 120)) for i in range(rows)))
c.commit()
c.execute("CREATE INDEX ik ON t(k)"); c.commit()
assert c.execute("SELECT count(*) FROM t").fetchone()[0] == rows
n = 0
st("q0")
last = time.monotonic()
while not os.path.exists(stop):
    a = n % 950
    c.execute("SELECT k, count(*), sum(length(v)) FROM t WHERE k BETWEEN ? AND ? GROUP BY k",
              (a, a + 50)).fetchall()
    n += 1
    now = time.monotonic()
    if now - last >= 0.25:
        st("q%d" % n); last = now
st("q%d" % n)
'''

SQLITE_SH = r'''
# memlimit-worker
DB="$1"; ST="$2"; STOP="$3"; ROWS="${4:-100000}"
echo building > "$ST"
rm -f "$DB" "$DB-journal" "$DB-wal"
exec 2>"$(dirname "$ST")/stderr.log"
sqlite3 "$DB" "DROP TABLE IF EXISTS t; CREATE TABLE t(id INTEGER PRIMARY KEY, k INTEGER, v TEXT);
WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<$ROWS)
INSERT INTO t(k,v) SELECT abs(random())%1000, 'row'||i||'-'||hex(randomblob(32)) FROM c;
CREATE INDEX ik ON t(k);" || exit 1
[ "$(sqlite3 "$DB" "SELECT count(*) FROM t;")" = "$ROWS" ] || exit 1
n=0
echo q0 > "$ST"
while [ ! -e "$STOP" ]; do
  a=$((n % 950))
  sqlite3 "$DB" "SELECT k,count(*),sum(length(v)) FROM t WHERE k BETWEEN $a AND $((a+50)) GROUP BY k;" >/dev/null || exit 1
  n=$((n+1))
  echo "q$n" > "$ST.tmp" && mv -f "$ST.tmp" "$ST"
done
'''

exec(COMMON)  # defines CH, make_block, chunk

# --------------------------------------------------------------------------
# System readings
# --------------------------------------------------------------------------
def meminfo():
    d = {}
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                p = line.split()
                if len(p) >= 2:
                    d[p[0].rstrip(":")] = int(p[1]) * 1024
    except OSError:
        pass
    return d


def read_int_file(path, field=0):
    try:
        with open(path) as f:
            return int(f.read().split()[field])
    except (OSError, ValueError, IndexError):
        return 0


def zram():
    used = read_int_file("/sys/block/zram0/mm_stat", 0)
    size = read_int_file("/sys/block/zram0/disksize", 0)
    return used, size


def df(path):
    try:
        p = subprocess.Popen(["df", "-k", path], stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL)
        out = p.communicate()[0].decode(errors="replace").split("\n")
        fields = " ".join(l for l in out[1:] if l.strip()).split()
        # Filesystem 1K-blocks Used Available Use% Mounted
        nums = [x for x in fields if x.isdigit()]
        if len(nums) >= 3:
            return int(nums[1]) * 1024, int(nums[0]) * 1024
    except Exception:
        pass
    return 0, 0


def tmpfs_size_bytes():
    if len(sys.argv) > 2:
        try:
            return int(float(sys.argv[2]) * MB)
        except ValueError:
            pass
    try:
        st = os.statvfs(MNT)
        return st.f_blocks * st.f_frsize
    except Exception:
        pass
    used, size = df(MNT)
    return size


def dir_bytes(d):
    total = 0
    try:
        for name in os.listdir(d):
            try:
                total += os.stat(os.path.join(d, name)).st_size
            except OSError:
                pass
    except OSError:
        pass
    return total


# --------------------------------------------------------------------------
# Drawing
# --------------------------------------------------------------------------
RST = "\033[0m"
BOLD = "\033[1m"
GREEN = "\033[32m"
YELLOW = "\033[33m"
RED = "\033[31m"
CYAN = "\033[36m"
DIM = "\033[2m"


def color_for(pct):
    return GREEN if pct < 60 else (YELLOW if pct < 85 else RED)


PEAK = {}


def bar_lines(label, used, limit):
    used = max(used, 0)
    if limit > 0:
        PEAK[label] = max(PEAK.get(label, 0), used)
    pct = (100.0 * used / limit) if limit > 0 else 0.0
    pct = max(0.0, min(pct, 100.0))
    fill = int(round(BAR_W * pct / 100.0))
    c = color_for(pct)
    bar = c + "█" * fill + DIM + "░" * (BAR_W - fill) + RST
    l1 = "%s%-9s%s %s %s%3.0f%%%s" % (BOLD, label, RST, bar, c, pct, RST)
    if limit > 0:
        l2 = "%10s%.0f / %.0f MB  %speak %.0f MB%s" % ("", used / MB, limit / MB,
                                                     CYAN, PEAK.get(label, 0) / MB, RST)
    else:
        l2 = "%10sn/a" % ""
    return [l1, l2]


BIG = {
    "A": ["███", "█ █", "███", "█ █", "█ █"],
    "L": ["█  ", "█  ", "█  ", "█  ", "███"],
    "D": ["██ ", "█ █", "█ █", "█ █", "██ "],
    "T": ["███", " █ ", " █ ", " █ ", " █ "],
    "O": ["███", "█ █", "█ █", "█ █", "███"],
    "K": ["█ █", "██ ", "█  ", "██ ", "█ █"],
    "F": ["███", "█  ", "██ ", "█  ", "█  "],
    "I": ["███", " █ ", " █ ", " █ ", "███"],
    " ": ["  ", "  ", "  ", "  ", "  "],
}


def big_text(text, color):
    rows = []
    for r in range(5):
        row = " ".join(BIG[ch][r] for ch in text)
        pad = max(0, (WIDTH - len(row)) // 2)
        rows.append(color + BOLD + " " * pad + row + RST)
    return rows


def center(s, w=WIDTH):
    return s.center(w)


first_draw = True


def draw(lines):
    global first_draw
    out = []
    if first_draw:
        out.append("\033[2J\033[?25l")
        first_draw = False
    out.append("\033[H")
    for l in lines:
        out.append(l + "\033[K\n")
    out.append("\033[J")
    sys.stdout.write("".join(out))
    sys.stdout.flush()


def fmt_time(s):
    s = int(s)
    return "%02d:%02d:%02d" % (s // 3600, (s // 60) % 60, s % 60)


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------
def main():
    if not os.path.isdir(MNT):
        print("mount point %s not found" % MNT)
        return 2
    size = tmpfs_size_bytes()
    if size <= 0:
        print("cannot determine tmpfs size")
        return 2
    target = int(size * 0.85)
    share = target // N_WRITERS

    try:
        os.remove(STOP_FILE)
    except OSError:
        pass

    dirs = [os.path.join(MNT, "w%d" % i) for i in range(N_WRITERS)]
    for d in dirs:
        shutil.rmtree(d, ignore_errors=True)
        os.makedirs(d, exist_ok=True)

    # ---- start sqlite worker FIRST: it must build its table before the
    # writers start, otherwise the (fast) writers finish and the worker is
    # stopped while still importing/building ("starting" -> exit -15).
    sq_dir = os.path.join(MNT, "sqlite")
    shutil.rmtree(sq_dir, ignore_errors=True)
    os.makedirs(sq_dir, exist_ok=True)
    sq_db = os.path.join(sq_dir, "test.db")
    sq_status = os.path.join(sq_dir, "status")
    sq_errlog = os.path.join(sq_dir, "stderr.log")
    sq_kind = None
    sq = None
    try:
        import sqlite3  # noqa: F401
        sq_kind = "py"
    except Exception:
        if shutil.which("sqlite3"):
            sq_kind = "cli"
    # (WASI python cannot hand a file to Popen's stderr: the workers write
    #  their own error log instead)
    sq_err = subprocess.DEVNULL
    try:
        if sq_kind == "py":
            sq = subprocess.Popen(["python3", "-c", SQLITE_PY, sq_db, sq_status, STOP_FILE,
                                   str(SQL_ROWS)],
                                  stdout=subprocess.DEVNULL, stderr=sq_err)
        elif sq_kind == "cli":
            sq = subprocess.Popen(["sh", "-c", SQLITE_SH, "memlimit-worker",
                                   sq_db, sq_status, STOP_FILE, str(SQL_ROWS)],
                                  stdout=subprocess.DEVNULL, stderr=sq_err)
    except Exception:
        sq = None

    sq_last = [""]

    def sq_raw():  # last known status (kept after cleanup deletes the file)
        try:
            with open(sq_status) as f:
                v = f.read().strip()
            if v:
                sq_last[0] = v
        except OSError:
            pass
        return sq_last[0]

    def sq_queries():
        s_ = sq_raw()
        return int(s_[1:]) if s_.startswith("q") and s_[1:].isdigit() else -1

    def sq_err_text():
        try:
            with open(sq_errlog, "rb") as f:
                t = f.read().decode(errors="replace").strip().splitlines()
            return t[-1][:WIDTH - 6] if t else ""
        except OSError:
            return ""

    # ---- wait until the table is built (worker reports q0)
    t0 = time.monotonic()
    try:
        while sq is not None and sq.poll() is None and sq_queries() < 0 \
                and time.monotonic() - t0 < SQL_BUILD_TIMEOUT:
            draw([CYAN + BOLD + center("MEMORY LIMIT TEST") + RST,
                  DIM + "─" * WIDTH + RST,
                  " SQL  %s%s%s  (%d rows)" % (YELLOW, sq_raw() or "starting", RST, SQL_ROWS),
                  "      %.0f s - writers start when table is ready"
                  % (time.monotonic() - t0)])
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass

    # ---- start writers
    writers = []
    for i, d in enumerate(dirs):
        p = subprocess.Popen(["python3", "-c", WRITER, str(i), d, str(share),
                              str(FILE_SIZE), STOP_FILE],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        writers.append(p)

    start = time.monotonic()
    last_t, last_total = start, 0
    rate = 0.0
    stopped = False
    w_bytes = [0] * N_WRITERS
    phase = "WRITING"
    verify_msg = ""
    result = None  # True ok / False fail
    w_err = [False] * N_WRITERS

    def stop_all():
        try:
            with open(STOP_FILE, "w") as f:
                f.write("stop")
        except OSError:
            pass
        for p in writers:  # sqlite worker exits by itself on the stop file
            if p.poll() is None:
                try:
                    p.terminate()
                except Exception:
                    pass

    def worker_status(i):
        p = writers[i]
        rc = p.poll()
        if rc is None:
            return YELLOW + "writing" + RST
        if rc == 0:
            return GREEN + "done" + RST
        if stopped:
            return RED + "stopped" + RST
        w_err[i] = True
        return RED + "error rc=%s" % rc + RST

    def sqlite_status():
        if sq is None:
            return RED + "unavailable" + RST
        s = sq_raw() or "starting"
        rc = sq.poll()
        if s.startswith("q"):
            s = s[1:] + " queries"
        if rc is None:
            return YELLOW + s + RST
        if rc == 0 and sq_queries() > 0:
            return GREEN + s + " (stopped)" + RST
        return RED + s + " (exit %s)" % rc + RST

    def screen(mi):
        lines = []
        lines.append(CYAN + BOLD + center("MEMORY LIMIT TEST") + RST)
        lines.append(DIM + "─" * WIDTH + RST)
        mt = mi.get("MemTotal", 0)
        ma = mi.get("MemAvailable", 0)
        lines += bar_lines("RAM", mt - ma, mt)
        zu, zs = zram()
        lines += bar_lines("ZRAM", zu, zs)
        st_ = mi.get("SwapTotal", 0)
        sf = mi.get("SwapFree", 0)
        lines += bar_lines("SWAP DISK", (st_ - sf) - zu, st_ - zs)
        hu, hs = df("/data")
        lines += bar_lines("HD", hu, hs)
        lines.append(DIM + "─" * WIDTH + RST)
        lines.append("tmpfs %.0f MB  target %.0f MB (85%%)" % (size / MB, target / MB))
        for i in range(N_WRITERS):
            lines.append(" W%d %7.0f / %.0f MB  %s" % (i, w_bytes[i] / MB, share / MB,
                                                     worker_status(i)))
        lines.append(" SQL  %s" % sqlite_status())
        if sq is not None and sq.poll() not in (None, 0):
            e = sq_err_text()
            if e:
                lines.append(RED + "      " + e + RST)
        total = sum(w_bytes)
        lines.append("total written: %.0f MB  (%.0f%%)" % (total / MB,
                                                       100.0 * total / target if target else 0))
        lines.append("speed: %.1f MB/s   elapsed: %s" % (rate, fmt_time(time.monotonic() - start)))
        if st_ > 0:
            head = ma + sf - SAFE_SWAP_MB * MB
        else:
            head = ma - SAFE_SWAP_MB * MB
        hc = GREEN if head > 1024 * MB else (YELLOW if head > 0 else RED)
        lines.append("free headroom: %s%.0f MB%s" % (hc, head / MB, RST))
        lines.append(DIM + "─" * WIDTH + RST)
        if stopped:
            lines.append(RED + BOLD + center("STOPPED AT SAFE LIMIT") + RST)
        lines.append(center(phase) if not verify_msg else verify_msg)
        if result is True:
            lines.append("")
            lines += big_text("ALL DATA OK", GREEN)
        elif result is False:
            lines.append("")
            lines += big_text("FAIL", RED)
        return lines

    def tick_rate():
        nonlocal last_t, last_total, rate
        now = time.monotonic()
        total = sum(w_bytes)
        if now - last_t > 0:
            rate = (total - last_total) / MB / (now - last_t)
        last_t, last_total = now, total

    # ---- write phase
    try:
        while True:
            for i, d in enumerate(dirs):
                w_bytes[i] = dir_bytes(d)
            tick_rate()
            mi = meminfo()
            low = (mi.get("SwapFree", 0) < SAFE_SWAP_MB * MB) if mi.get("SwapTotal", 0) > 0 \
                else (mi.get("MemAvailable", 1 << 62) < SAFE_SWAP_MB * MB)
            if low and not stopped:
                stopped = True
                stop_all()
            draw(screen(mi))
            if all(p.poll() is not None for p in writers) and (
                    stopped or sq is None or sq.poll() is not None
                    or sq_queries() >= SQL_MIN_QUERIES
                    or time.monotonic() - start > 600):
                break
            time.sleep(1)
    except KeyboardInterrupt:
        stopped = True
        stop_all()

    # stop sqlite worker
    stop_all()
    for p in writers + ([sq] if sq else []):
        try:
            p.wait(timeout=10)
        except Exception:
            try:
                p.kill()
            except Exception:
                pass
    for i, d in enumerate(dirs):
        w_bytes[i] = dir_bytes(d)
    rate = 0.0

    # ---- verify phase
    phase = "VERIFYING"
    ok = True
    checked = 0
    total_to_check = sum(w_bytes)
    last_draw = 0.0
    try:
        for i in range(N_WRITERS):
            worker_status(i)  # sets w_err for failed writers
        if any(w_err):
            ok = False
        if sq is not None and (sq.returncode != 0 or sq_queries() <= 0):
            ok = False
        if not stopped:
            for i in range(N_WRITERS):
                if w_bytes[i] != share:
                    ok = False
        for w, d in enumerate(dirs):
            block = make_block(w)
            files = sorted(f for f in os.listdir(d) if f.endswith(".dat"))
            for idx, name in enumerate(files):
                if name != "f%04d.dat" % idx:
                    ok = False
                    continue
                path = os.path.join(d, name)
                k = 0
                with open(path, "rb") as f:
                    while True:
                        data = f.read(CH)
                        if not data:
                            break
                        exp = chunk(block, w, idx, k)
                        if data != exp[:len(data)]:
                            ok = False
                        if len(data) < CH and f.read(1):
                            ok = False
                        checked += len(data)
                        k += 1
                        now = time.monotonic()
                        if now - last_draw >= 1.0:
                            last_draw = now
                            verify_msg = center("VERIFYING %.0f / %.0f MB" % (
                                checked / MB, total_to_check / MB))
                            draw(screen(meminfo()))
                # non-final files must be full size
                if idx < len(files) - 1 and os.path.getsize(path) != FILE_SIZE:
                    ok = False
    except KeyboardInterrupt:
        ok = False
    except Exception:
        ok = False
    if checked == 0:
        ok = False

    result = ok
    verify_msg = center("verified %.0f MB" % (checked / MB))

    # ---- cleanup
    phase = "CLEANUP"
    for d in dirs + [sq_dir]:
        shutil.rmtree(d, ignore_errors=True)
    try:
        os.remove(STOP_FILE)
    except OSError:
        pass
    verify_msg = center("verified %.0f MB, files deleted" % (checked / MB))
    draw(screen(meminfo()))
    sys.stdout.write("\033[?25h")
    sys.stdout.flush()
    print("=== SUMMARY ===")
    print("MEMLIMIT v1 %s: written %.0f MB, verified %.0f MB, peak RAM %.0f MB, peak zram %.0f MB, "
          "peak swap disk %.0f MB, SQL queries %d, %ds%s" % (
              "OK" if ok else "FAIL", sum(w_bytes) / MB, checked / MB, PEAK.get("RAM", 0) / MB,
              PEAK.get("ZRAM", 0) / MB, PEAK.get("SWAP DISK", 0) / MB, max(sq_queries(), 0),
              int(time.monotonic() - start), ", stopped at safe limit" if stopped else ""))
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        rc = main()
    except KeyboardInterrupt:
        rc = 130
    finally:
        sys.stdout.write("\033[?25h")
        sys.stdout.flush()
    sys.exit(rc)
PYEOF
kb() { awk -v k="$1:" '$1==k{print $2; exit}' /proc/meminfo; }

AVAIL_KB=$(kb MemAvailable)
SWAPFREE_KB=$(kb SwapFree)
: "${AVAIL_KB:=0}" "${SWAPFREE_KB:=0}"
SIZE_MB=$(( (AVAIL_KB + SWAPFREE_KB) / 1024 - 400 ))

if [ "$SIZE_MB" -lt 64 ]; then
    echo "Not enough free memory for the test (computed tmpfs size: ${SIZE_MB} MB)." >&2
    exit 1
fi

MOUNTED=0
cleanup() {
    trap - EXIT INT TERM HUP
    pkill -f memlimit-worker 2>/dev/null
    cd /
    if [ "$MOUNTED" = 1 ]; then
        sync
        umount "$MNT" 2>/dev/null || { sleep 1; umount "$MNT" 2>/dev/null; } || umount -l "$MNT" 2>/dev/null
        if grep -q " $MNT " /proc/mounts; then
            echo "WARNING: could not unmount $MNT" >&2
        else
            echo "tmpfs $MNT unmounted."
        fi
    fi
    printf '\033[?25h'
    rm -f "$SCRIPT"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

mkdir -p "$MNT" || exit 1
if grep -q " $MNT " /proc/mounts; then
    umount "$MNT" 2>/dev/null || umount -l "$MNT" || exit 1
fi
mount -t tmpfs -o size=${SIZE_MB}m,mode=0755 tmpfs "$MNT" || { echo "mount failed" >&2; exit 1; }
MOUNTED=1

python3 "$SCRIPT" "$MNT" "$SIZE_MB"
RC=$?
exit $RC
