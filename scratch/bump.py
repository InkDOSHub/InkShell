import re,subprocess,os,sys
for it in range(30):
    env=dict(os.environ)
    if len(sys.argv)>1: env['BASE']=sys.argv[1]
    out=subprocess.run(['node','tools/check-versions.mjs'],capture_output=True,text=True,env=env).stdout
    fixes=[]
    for m in re.finditer(r"FAIL (\S+) changed since \S+ but its \?v= did not \((\d+)\)",out):
        fixes.append((m.group(1),int(m.group(2)),int(m.group(2))+1))
    for m in re.finditer(r"FAIL (\S+) is referenced with \d+ versions: (.*)",out):
        vs=[int(x) for x in re.findall(r"\?v=(\d+)",m.group(2))]
        for v in vs:
            if v!=max(vs): fixes.append((m.group(1),v,max(vs)))
    if not fixes:
        print(out[-600:]); break
    files=subprocess.run(['git','ls-files','*.js','*.mjs','*.html','*.json','sw.js'],capture_output=True,text=True).stdout.split()
    for f,a,b in fixes:
        base=os.path.basename(f)
        pat=re.compile(re.escape(base)+r"\?v="+str(a)+r"\b")
        for g in files:
            if g.startswith('vendor/') or not os.path.isfile(g): continue
            s=open(g).read()
            # match path ending with that file name
            n=pat.sub(base+"?v="+str(b),s)
            if n!=s: open(g,'w').write(n)
        print('bump',f,a,'->',b)
