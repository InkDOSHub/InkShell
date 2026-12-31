import re,json,statistics as st,sys
rows=[json.loads(m.group(1)) for m in re.finditer(r'\] r\d+ \w+: (\{.*\})', open(sys.argv[1]).read())]
by={}
for r in rows: by.setdefault(r['cfg'],[]).append(r)
for c,rs in by.items():
    f=lambda k: st.median([r[k] for r in rs if r.get(k) is not None]) if any(r.get(k) is not None for r in rs) else None
    print(c,len(rs),{k:(round(f(k),2) if f(k) is not None else None) for k in ['awk','gzip','shloop','z1','busyAwk','idleCpu','irqIdlePerS','irqAwkPerS']}, [r['load'] for r in rs])
