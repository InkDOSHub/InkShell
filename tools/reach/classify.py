import re,sys,collections
rows=[]
for f in sys.argv[1:]:
    for l in open(f):
        if not l.startswith('P '): continue
        parts=l.rstrip('\n').split(' | ')
        head=parts[0].split(); name=head[1]; tags=head[2:-1]
        bins=parts[1:]
        if 'INSTALL_FAIL' in head: rows.append((name,'INSTALL_FAIL',l)); continue
        if 'LIB_ONLY' in head: rows.append((name,'LIB_ONLY',l)); continue
        st=[]
        for b in bins:
            m=re.match(r'(\S+) rc=(\d+) ?(.*)',b); 
            if not m: continue
            rc=int(m.group(2)); out=m.group(3)
            if re.search(r'qt\.qpa|Gtk-WARNING|cannot open display|Unable to initialize GTK|could not connect to display|Failed to open display|no display',out,re.I): st.append('GUI')
            elif re.search(r'Illegal instruction|Segmentation fault|Bus error|core dumped',out,re.I) or (129<=rc<=165 and rc not in (137,143)): st.append('CRASH')
            elif re.search(r'Function not implemented|Bad system call',out): st.append('ENOSYS')
            elif rc in (124,137): st.append('TIMEOUT')
            elif rc in (126,127): st.append('NOEXEC')
            elif re.search(r'^Traceback',out): st.append('PYERR')
            else: st.append('OK')
        if not st: st=['OK']  # truncated details: guest said OK
        # guest-side tags for bins whose details were truncated
        if 'OK' in st: v='OK'
        elif 'GUI' in st: v='GUI'
        elif 'CRASH' in st: v='CRASH'
        else: v=st[0]
        rows.append((name,v,l))
c=collections.Counter(v for _,v,_ in rows)
n=len(rows); apps=n-c['LIB_ONLY']
print('packages',n,dict(c))
print('install OK: %d/%d = %.0f%%'%(n-c['INSTALL_FAIL'],n,100*(n-c['INSTALL_FAIL'])/n))
print('programs (packages with executables): %d; start OK %d = %.0f%%; needs screen %d = %.0f%%; other fail %d'%(apps,c['OK'],100*c['OK']/apps,c['GUI'],100*c['GUI']/apps,apps-c['OK']-c['GUI']))
for name,v,l in rows:
    if v not in ('OK','LIB_ONLY'): print(' ',v,l[:200].rstrip())
