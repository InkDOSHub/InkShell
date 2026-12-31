# X86-BRIDGE-COST: a Python start-up plus many small file and pipe operations (each one or more system calls through the
# x86run bridge). Deterministic output (counts and a checksum), so off/on runs can be compared. Run: python3 bridge-cost.py DIR
import hashlib
import json
import os
import sys

d = sys.argv[1] if len(sys.argv) > 1 else "/tmp/pyb"
os.makedirs(d, exist_ok=True)
h = hashlib.sha256()
for i in range(300):
    p = os.path.join(d, "f%03d.txt" % i)
    with open(p, "w") as f:
        f.write(json.dumps({"i": i, "s": "x" * (i % 50)}))
for name in sorted(os.listdir(d)):
    p = os.path.join(d, name)
    st = os.stat(p)
    with open(p) as f:
        h.update(f.read().encode())
    h.update(str(st.st_size).encode())
r, w = os.pipe()
for i in range(500):
    os.write(w, b"%d" % (i % 10))
    h.update(os.read(r, 1))
os.close(r)
os.close(w)
for name in os.listdir(d):
    os.unlink(os.path.join(d, name))
os.rmdir(d)
print("files 300 pipe 500", h.hexdigest()[:16])
