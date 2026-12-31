import re,sys
f=sys.argv[1]
ents=[];cur=None
for l in open(f):
    m=re.match(r'^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \d+\s*(.*)$',l)
    if m:
        cur=dict(s=int(m[1],16),e=int(m[2],16),p=m[3],name=m[4].strip(),vf='',rss=0);ents.append(cur)
    elif cur is not None:
        k,_,v=l.partition(':');v=v.strip()
        if k=='VmFlags': cur['vf']=v
        elif k=='Rss': cur['rss']=int(v.split()[0])
runs=[]
for e in ents:
    if runs and runs[-1]['e']==e['s'] and not e['name']: runs[-1]['e']=e['e'];runs[-1]['n']+=1;runs[-1]['rss']+=e['rss'];runs[-1]['dd']+= 'dd' in e['vf'].split()
    else: runs.append(dict(s=e['s'],e=e['e'],n=1,rss=e['rss'],dd=int('dd' in e['vf'].split()),name=e['name'],p=e['p']))
runs.sort(key=lambda r:-r['n'])
print('entries',len(ents),'runs',len(runs))
for r in runs[:25]: print(hex(r['s']),hex(r['e']),'%dMB'%((r['e']-r['s'])>>20),'n=',r['n'],'dd=',r['dd'],'rssMB=',r['rss']>>10,r['p'],r['name'])
