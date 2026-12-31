# usage: takeside.py ours|theirs|both FILE [hunk indexes (1-based), default all]
import sys
side=sys.argv[1]; f=sys.argv[2]; which=set(int(x) for x in sys.argv[3:])
L=open(f).read().split('\n'); out=[]; i=0; k=0
while i<len(L):
    if L[i].startswith('<<<<<<< '):
        k+=1; a=[];b=[]; j=i+1
        while not L[j].startswith('======='): a.append(L[j]); j+=1
        j+=1
        while not L[j].startswith('>>>>>>> '): b.append(L[j]); j+=1
        if which and k not in which: out+=L[i:j+1]
        else: out+= a if side=='ours' else b if side=='theirs' else a+b
        i=j+1
    else: out.append(L[i]); i+=1
open(f,'w').write('\n'.join(out))
