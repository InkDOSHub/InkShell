# Item JIT-SPLIT: writes shape.c and shape.S here. Build: clang --target=aarch64-linux-musl -O2 -ffreestanding -fno-builtin
# -nostdlib -static -fuse-ld=lld shape.c shape.S -o shape. Run it in the guest: lines "SH <shape> <ps per instruction>".
# shape bench: blocks of 5 instructions, left by a jump that is never / always taken, 8 to 512 blocks, with or without a load
import random
random.seed(7); out=['.text']; tab=[]
for nb in (8,64,512):
    for jump in ('fall','jump'):
        for mem in ('alu','load'):
            f=f'k_{jump}_{mem}_{nb}'; tab.append((f,nb)); order=list(range(nb))
            if jump=='jump':
                mid=order[1:]; random.shuffle(mid); order=[0]+mid
            nxt={b:(b+1) for b in range(nb)}
            out+=[f'.balign 4096\n.globl {f}\n{f}: mov x13,#-1\n mov x9,#0\n mov x10,#0']
            for b in order:
                out.append(f'{f}_{b}: add x10,x10,#40')
                out+=[' and x9,x10,#0x7ff8',' ldr x11,[x1,x9]'] if mem=='load' else [' eor x9,x10,x9',' add x11,x9,x10']
                out.append(' cmp x11,x13')
                t=f'{f}_{b+1}' if b+1<nb else f'{f}_end'
                if jump=='jump' or b+1==nb: out.append(f' b.ne {t}')
                else: out.append(f' b.eq {f}_end')
            out.append(f'{f}_end: subs x0,x0,#1\n b.ne {f}_0\n mov x0,x9\n ret')
# JIT2-RET: the same never-taken blocks with one more store to a fixed place (k_fall_st), the price of a store in compiled
# code (a SoftTLB check and the store); after the loops above, so their shapes and order stay as they were
for nb in (8,64,512):
    f=f'k_fall_st_{nb}'; tab.append((f,nb))
    out+=[f'.balign 4096\n.globl {f}\n{f}: mov x13,#-1\n mov x9,#0\n mov x10,#0']
    for b in range(nb):
        out+=[f'{f}_{b}: add x10,x10,#40',' eor x9,x10,x9',' add x11,x9,x10',' str x10,[x1,#64]',' cmp x11,x13']
        out.append(f' b.eq {f}_end' if b+1<nb else f' b.ne {f}_end')
    out.append(f'{f}_end: subs x0,x0,#1\n b.ne {f}_0\n mov x0,x9\n ret')
open('shape.S','w').write('\n'.join(out)+'\n')
c='''typedef unsigned long u64; extern long write_(int,const char*,u64);
struct ts{long s,n;}; static long sys(long n,long a,long b,long c){register long x8 asm("x8")=n,x0 asm("x0")=a,x1 asm("x1")=b,x2 asm("x2")=c;asm volatile("svc 0":"+r"(x0):"r"(x8),"r"(x1),"r"(x2):"memory");return x0;}
static u64 now(void){struct ts t;sys(113,1,(long)&t,0);return t.s*1000000000ul+t.n;}
static char o[4096];static int p;static void s(const char*a){while(*a)o[p++]=*a++;}static void d(u64 v){char b[24];int i=0;do b[i++]=48+v%10;while(v/=10);while(i)o[p++]=b[--i];}
static u64 m[8192];
'''+''.join(f'extern u64 {f}(u64,void*);' for f,_ in tab)+'''
void _start(void){'''+''.join(f'''{{u64 it={400000000//(5*nb+2)}u/8,b=0;{f}(it,m);{f}(it,m);b=~0ul;for(int r=0;r<3;r++){{u64 t={f and ''}now();{f}(it,m);t=now()-t;if(t<b)b=t;}}s("SH {f} ");d(b*1000/(it*{5*nb+2}));s(" ps/insn\\n");sys(64,1,(long)o,p);p=0;}}''' for f,nb in tab)+'sys(93,0,0,0);}\n'
open('shape.c','w').write(c)
