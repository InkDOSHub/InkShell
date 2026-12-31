import re,sys
manual=[]
for f in sys.argv[1:]:
    s=open(f).read()
    out=[];i=0;L=s.split('\n');ok=True
    while i<len(L):
        if L[i].startswith('<<<<<<< '):
            a=[];b=[];i+=1
            while not L[i].startswith('======='): a.append(L[i]);i+=1
            i+=1
            while not L[i].startswith('>>>>>>> '): b.append(L[i]);i+=1
            i+=1
            na=[re.sub(r'\?v=\d+','?v=#',x) for x in a]; nb=[re.sub(r'\?v=\d+','?v=#',x) for x in b]
            if na==nb:
                for x,y in zip(a,b):
                    va=re.findall(r'\?v=(\d+)',x); vb=re.findall(r'\?v=(\d+)',y)
                    it=iter([max(int(p),int(q)) for p,q in zip(va,vb)])
                    out.append(re.sub(r'\?v=\d+',lambda m:'?v=%d'%next(it),x))
            else:
                ok=False
                out+= ['<<<<<<< HEAD']+a+['=======']+b+['>>>>>>> theirs']
        else: out.append(L[i]); i+=1
    open(f,'w').write('\n'.join(out))
    if not ok: manual.append(f)
print('MANUAL', ' '.join(manual))
