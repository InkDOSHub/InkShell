import re
def hunks(f):
    L=open(f).read().split('\n'); out=[]; i=0; H=[]
    while i<len(L):
        if L[i].startswith('<<<<<<< '):
            a=[];b=[];j=i+1
            while not L[j].startswith('======='): a.append(L[j]); j+=1
            j+=1
            while not L[j].startswith('>>>>>>> '): b.append(L[j]); j+=1
            out.append(('H',a,b)); i=j+1
        else: out.append(L[i]); i+=1
    return out
def write(f,out,fn):
    res=[];k=0
    for x in out:
        if isinstance(x,tuple): k+=1; res+=fn(k,x[1],x[2])
        else: res.append(x)
    open(f,'w').write('\n'.join(res))
V=lambda s: re.sub(r'\?v=\d+','',s)
# core: ours + sigCheck line from theirs
f='x86jit/core.mjs'; write(f,hunks(f),lambda k,a,b: a[:7]+[l for l in b if 'sigCheck' in l]+a[7:])
for f in ['x86jit/cpu/elf.mjs','x86jit/cpu/sse.mjs','x86jit/jit/region.mjs']: write(f,hunks(f),lambda k,a,b:a)
f='x86jit/os/fork.mjs'; write(f,hunks(f),lambda k,a,b: b if k==1 else a+['    sig,'])
f='x86jit/os/signals.mjs'; write(f,hunks(f),lambda k,a,b: b)
f='x86jit/os/threads.mjs'; write(f,hunks(f),lambda k,a,b: b)
def sc(k,a,b):
    if k==1: return a
    if k==2: return [b[0], b[1], b[2], b[3]]
    if k==3: return b+a
    if k==4: return b
f='x86jit/os/syscalls.mjs'; write(f,hunks(f),sc)
def rm(k,a,b):
    if k==1: return b
    return b+['  };']+a[1:]
f='x86jit/remote.mjs'; write(f,hunks(f),rm)
