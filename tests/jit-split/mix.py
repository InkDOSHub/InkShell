# Instruction mix of an aarch64 program and how its blocks are left, from a QEMU trace (item JIT-SPLIT):
#   qemu-aarch64 -L ROOT -d in_asm,exec,nochain -D FIFO PROGRAM ... & python3 mix.py NAME < FIFO
import sys,re
hop={};selfh=0;S={}
def kindof(w):
    if w&0xff000010==0x54000000 or w&0x7e000000 in(0x34000000,0x36000000): return 'cond'
    if w&0xfc000000==0x14000000: return 'b'
    if w&0xfc000000==0x94000000: return 'bl'
    return {0xd63f0000:'blr',0xd61f0000:'br',0xd65f0000:'ret'}.get(w&0xfffffc1f,'other')
hx=re.compile(r'Trace \d+: \S+ \[([0-9a-f]+)/([0-9a-f]+)/')
last=None
blk=None
for l in sys.stdin:
    if l.startswith('0x'):
        blk=[int(l.split(':')[0],16),0,0,0,'',0]; continue
    if l.startswith('OBJD-T') or (blk and re.match(r'^        +[0-9a-f]+$',l)):
        h=bytes.fromhex(l.split()[-1])
        for q in range(0,len(h),4):
            w=int.from_bytes(h[q:q+4],'little'); blk[1]+=1; blk[4]=kindof(w); blk[5]=blk[0]+4*blk[1]
            if w&0x0a000000==0x08000000:
                pair=w&0x3a000000==0x28000000; lit=w&0x3b000000==0x18000000
                ld=(w>>22&1) if pair or w&0x3f000000==0x08000000 else 1 if lit else (w>>22&3)!=0 and not((w>>26&1) and (w>>22&3)==2)
                blk[2 if ld else 3]+=1
        continue
    if l.startswith('Trace'):
        m=hx.match(l); pc=int(m[2],16)
        s=S.get(pc)
        if s is None: continue
        s[6]+=1
        if last is not None:
            if pc!=last[5]:
                k=last[4]; hop[k]=hop.get(k,0)+1
                if pc==last[0]: selfh+=1
        last=s; continue
    if l.startswith('IN:') or l.startswith('----') or l.strip()=='':
        if blk: blk.append(0); S[blk[0]]=blk; blk=None
n=sum(s[1]*s[6] for s in S.values()); k=n/1000
hot=sorted(S.values(),key=lambda s:-s[1]*s[6]); acc=0;c90=0;b90=0
for s in hot:
    acc+=s[1]*s[6]; c90+=1; b90+=4*s[1]
    if acc>.9*n: break
print(sys.argv[1],'insns %.1fM | per 1000: loads %.0f stores %.0f | taken jumps %.0f (to itself %.0f):'%(n/1e6,sum(s[2]*s[6] for s in S.values())/k,sum(s[3]*s[6] for s in S.values())/k,sum(hop.values())/k,selfh/k),' '.join('%s %.1f'%(a,b/k) for a,b in sorted(hop.items(),key=lambda x:-x[1])),'| insns per block %.1f | 90%% of insns in %d blocks, %.0f KiB of arm64'%(n/sum(s[6] for s in S.values()),c90,b90/1024))
