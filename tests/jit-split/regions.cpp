// Item JIT2-JUMPS: which 16 blocks share a module? Replays a QEMU trace through a model of kwemu's block and region rules
// (tools/jit2 tree: tier.zig decode, jitcore.zig gatherRegion, noteHot) and counts jumps between modules for other choices.
//   g++ -O2 -o regions regions.cpp; qemu-aarch64 -L ROOT -d in_asm,exec,nochain -D FIFO PROGRAM ... & ./regions NAME [PASSES] < FIFO
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <vector>
#include <unordered_map>
#include <map>
#include <set>
#include <algorithm>
#include <functional>
#include <string>
using namespace std; typedef uint64_t u64; typedef uint32_t u32;
unordered_map<u64,u32> code; vector<u64> tb; unordered_map<u64,u32> tblen;
static int64_t sx(u64 v,int b){return (int64_t)(v<<(64-b))>>(64-b);}
enum K{N,COND,B,BL,BLR,BR,RET,SVC};
static K kind(u32 w,u64 pc,u64&t){t=0;
 if((w&0xff000010)==0x54000000||(w&0x7e000000)==0x34000000){t=pc+(sx(w>>5&0x7ffff,19)<<2);return COND;}
 if((w&0x7e000000)==0x36000000){t=pc+(sx(w>>5&0x3fff,14)<<2);return COND;}
 if((w&0xfc000000)==0x14000000){t=pc+(sx(w&0x3ffffff,26)<<2);return B;}
 if((w&0xfc000000)==0x94000000){t=pc+(sx(w&0x3ffffff,26)<<2);return BL;}
 u32 x=w&0xfffffc1f;if(x==0xd63f0000)return BLR;if(x==0xd61f0000)return BR;if(x==0xd65f0000)return RET;if((w&0xffe0001f)==0xd4000001)return SVC;return N;}
struct Blk{u64 pc;vector<u64>pcs;vector<u64>tg;K term=N;bool self=false;int n=0;};
vector<Blk> bl;unordered_map<u64,int> id;
static int block(u64 pc){auto it=id.find(pc);if(it!=id.end())return it->second;Blk b;b.pc=pc;u64 cur=pc,pg=pc>>12;bool end=false;
 while(b.pcs.size()<64){auto c=code.find(cur);if(c==code.end()){b.tg.push_back(cur);break;}u64 t;K k=kind(c->second,cur,t);b.pcs.push_back(cur);u64 nx=cur+4;end=k!=N;
  if(k==COND){if(t!=pc&&b.pcs.size()<64){b.tg.push_back(t);end=false;}else{b.tg.push_back(t);b.tg.push_back(nx);b.term=k;if(t==pc)b.self=true;}cur=nx;}
  else if(k==B||k==BL){if(t>>12==pg&&t!=pc&&b.pcs.size()<64){if(k==BL)b.tg.push_back(nx);cur=t;end=false;}else{b.tg.push_back(t);if(k==BL)b.tg.push_back(nx);b.term=k;if(t==pc)b.self=true;cur=nx;}}
  else{if(k==BLR||k==SVC)b.tg.push_back(nx);if(k!=N)b.term=k;cur=nx;}
  if(end)break;if((cur&4095)==0||cur>>12!=pg){b.tg.push_back(cur);break;}}
 if(!end&&b.pcs.size()==64)b.tg.push_back(cur);
 b.n=b.pcs.size()?b.pcs.size():1;id[pc]=bl.size();bl.push_back(b);return bl.size()-1;}
struct Ev{int b;u32 ins;};vector<Ev> ev; // block entered, instructions run in it (self-loop passes folded in)
struct Pol{string name;int first=16;int order=0;/*3: edges the engine sees while interpreting; 4: the same, two counters a block*//*0 address 1 heat 2 affinity*/bool swap=false;bool selfin=false;};
double BPI=60,BASE=500;
map<pair<int,int>,u64> W;vector<vector<pair<int,u64>>> adj;vector<u64> heatI;
struct Res{double ch,in,self,full,open,xpg,ins;int comp;long emitted,live;};
struct Reg{vector<int> m;bool closed=false,selfm=false;double kib=1;bool live=true;int swaps=0;vector<u64> runs;};
static size_t OFF=0; // where the first pass starts: which block gets hot first
static Res sim(const Pol&P,int passes){const long TH=131072;const double G=32768;int nb=bl.size();vector<long> cnt(nb,TH);vector<int> home(nb,-1);vector<u64> hits(nb,0);vector<Reg> R;vector<char> seen(nb,0);
 unordered_map<u64,u64> L;vector<unordered_map<int,u64>> la(P.order==3?nb:0);struct S2{int t[2]={-1,-1};u32 c[2]={0,0};};vector<S2> s2(P.order==4?nb:0);vector<vector<int>> page;unordered_map<u64,vector<int>> pg;for(int i=0;i<nb;i++)pg[bl[i].pc>>12].push_back(i);for(auto&p:pg)sort(p.second.begin(),p.second.end(),[](int a,int b){return bl[a].pc<bl[b].pc;});
 long emitted=0;int comp=0;Res r{};
 auto isin=[&](int s,int b){for(int x:R[s].m)if(x==b)return true;return false;};
 auto install=[&](vector<int> m,int cap)->int{Reg g;g.m=m;long n=0;for(int x:m)n+=bl[x].n;g.kib=(BASE+BPI*n)/1024;if(g.kib<1)g.kib=1;g.closed=(int)m.size()>=cap;g.runs.assign(m.size(),0);R.push_back(g);emitted+=n;comp++;int s=R.size()-1;for(int x:m)if(home[x]<0)home[x]=s;return s;};
 auto uncompiled=[&](int x){return seen[x]&&home[x]<0&&!bl[x].self;};
 auto compile=[&](int b){vector<int> m{b};if(bl[b].self){int s=install(m,16);R[s].closed=true;R[s].selfm=true;return;}
  int lim=P.first;auto has=[&](int x){return find(m.begin(),m.end(),x)!=m.end();};
  for(size_t s=0;s<R.size();s++)if(R[s].live&&!R[s].selfm&&R[s].m.size()==1&&bl[R[s].m[0]].pc>>12==bl[b].pc>>12&&home[R[s].m[0]]==(int)s){int x=R[s].m[0];m.push_back(x);home[x]=-1;R[s].live=false;break;}
  vector<int> c;for(int x:pg[bl[b].pc>>12])if(uncompiled(x)&&!has(x)&&TH-cnt[x]>=TH/4)c.push_back(x);
  if(P.order==1)stable_sort(c.begin(),c.end(),[&](int a,int d){return cnt[a]<cnt[d];});
  if(P.order<2){for(int x:c)if((int)m.size()<lim)m.push_back(x);
   for(size_t q=0;q<m.size()&&(int)m.size()<lim;q++)for(u64 t:bl[m[q]].tg){if((int)m.size()>=lim)break;auto it=id.find(t);if(it!=id.end()&&uncompiled(it->second)&&!has(it->second))m.push_back(it->second);}}
  else while((int)m.size()<lim){map<int,u64> w;if(P.order==2){for(int y:m)for(auto&e:adj[y])if(uncompiled(e.first)&&!has(e.first))w[e.first]+=e.second;}else if(P.order==3){for(int y:m)for(auto&e:la[y])if(uncompiled(e.first)&&!has(e.first))w[e.first]+=e.second;}else{for(int y:m)for(int i=0;i<2;i++){int z=s2[y].t[i];if(z>=0&&uncompiled(z)&&!has(z))w[z]+=s2[y].c[i];}for(int z:pg[bl[b].pc>>12])if(uncompiled(z)&&!has(z))for(int i=0;i<2;i++)if(s2[z].t[i]>=0&&has(s2[z].t[i]))w[z]+=s2[z].c[i];}int best=-1;u64 bw=0;for(auto&e:w)if(e.second>bw){bw=e.second;best=e.first;}if(best<0)break;m.push_back(best);}
  install(m,16);};
 int cur=-1,prev=-1;u64 insn=0;
 for(int p=0;p<passes;p++){bool last=p==passes-1;if(last){r=Res{};insn=0;}
  for(size_t ei=p?0:OFF;ei<ev.size();ei++){auto&e=ev[ei];int b=e.b;insn+=e.ins;seen[b]=1;
   if(cur>=0&&prev>=0){if(isin(cur,b)){if(last)r.in++;}
    else if(home[b]>=0){Reg&g=R[cur];if(last){r.ch++;if(g.selfm)r.self++;else if(g.closed)r.full++;else r.open++;if((bl[prev].pc^bl[b].pc)>>12)r.xpg++;}
     bool count=!g.closed||(P.swap&&!g.selfm&&g.swaps<4);
     if(count&&++hits[b]>=G*g.kib){hits[b]=0;vector<int> m=g.m;int s=cur;
      if((int)m.size()<16){m.push_back(b);if(!P.swap||1){for(size_t q=0;q<g.m.size()&&m.size()<16&&m.size()<g.m.size()+5;q++)for(u64 t:bl[g.m[q]].tg){auto it=id.find(t);if(it==id.end())continue;int c=it->second;if(home[c]>=0&&!bl[c].self&&find(m.begin(),m.end(),c)==m.end()&&hits[c]>=G*g.kib/4&&m.size()<16&&m.size()<g.m.size()+5){hits[c]=0;m.push_back(c);}}}}
      else{int w=0;for(size_t i=1;i<m.size();i++)if(g.runs[i]<g.runs[w])w=i;int out=m[w];m[w]=b;if(home[out]==s){home[out]=-1;cnt[out]=1;}}
      int sw=g.swaps+(g.m.size()>=16);for(int x:g.m)if(home[x]==s)home[x]=-1;R[s].live=false;bool hb=home[b]<0;(void)hb;vector<int> hm=home;int ns=install(m,16);R[ns].swaps=sw;cur=ns;
      if(isin(ns,b)){if(P.swap){auto it=find(R[ns].m.begin(),R[ns].m.end(),b);R[ns].runs[it-R[ns].m.begin()]++;}prev=b;continue;}}
     cur=home[b];}
    else cur=-1;}
   else cur=home[b];
   if(P.order==3&&prev>=0&&prev!=b&&(home[prev]<0||home[b]<0)){la[prev][b]++;la[b][prev]++;}
   if(P.order==4&&prev>=0&&prev!=b&&home[prev]<0){S2&z=s2[prev];if(z.t[0]==b)z.c[0]++;else if(z.t[1]==b)z.c[1]++;else{int i=z.c[1]<=z.c[0];if(z.t[1]<0)i=1;if(z.t[0]<0)i=0;if(z.c[i]>0&&z.t[i]>=0)z.c[i]--;else{z.t[i]=b;z.c[i]=1;}}}
   if(home[b]<0){cnt[b]-=max<long>(e.ins,bl[b].n);if(cnt[b]<=0){compile(b);cur=home[b];}else cur=-1;}
   if(P.swap&&cur>=0){Reg&g=R[cur];for(size_t i=0;i<g.m.size();i++)if(g.m[i]==b){g.runs[i]++;break;}}
   prev=b;}}
 double k=insn/1000.0;r.ch/=k;r.in/=k;r.self/=k;r.full/=k;r.open/=k;r.xpg/=k;r.comp=comp;r.emitted=emitted;long lv=0;for(auto&g:R)if(g.live)for(int x:g.m)lv+=bl[x].n;r.live=lv;return r;}
// best split without copies: merge the pair of groups with the most jumps between them while it stays within 16 blocks
static double split(bool samepage,bool selfok,double k,double*in,long maxins){int nb=bl.size();vector<int> g(nb);vector<int> sz(nb,1);vector<long> ins(nb);for(int i=0;i<nb;i++){g[i]=i;ins[i]=bl[i].n;}
 function<int(int)> f=[&](int x){while(g[x]!=x)x=g[x]=g[g[x]];return x;};
 for(;;){map<pair<int,int>,u64> w;for(auto&e:W){int a=e.first.first,b=e.first.second;if(!selfok&&(bl[a].self||bl[b].self))continue;if(samepage&&(bl[a].pc^bl[b].pc)>>12)continue;a=f(a);b=f(b);if(a==b)continue;if(a>b)swap(a,b);w[{a,b}]+=e.second;}
  u64 bw=0;pair<int,int> bp;for(auto&e:w)if(e.second>bw&&sz[e.first.first]+sz[e.first.second]<=16&&ins[e.first.first]+ins[e.first.second]<=maxins){bw=e.second;bp=e.first;}
  if(!bw)break;g[bp.second]=bp.first;sz[bp.first]+=sz[bp.second];ins[bp.first]+=ins[bp.second];}
 double out=0;*in=0;for(auto&e:W)(f(e.first.first)==f(e.first.second)?*in:out)+=e.second;*in/=k;return out/k;}
int main(int c,char**v){static char l[1<<16];u64 a=0;bool objd=false;
 while(fgets(l,sizeof l,stdin)){if(l[0]=='T'){char*s=strchr(l,'[');if(!s)continue;s=strchr(s,'/')+1;tb.push_back(strtoull(s,0,16));continue;}
  if(l[0]=='0'&&l[1]=='x'){a=strtoull(l,0,16);objd=false;continue;}
  char*h=0;if(!strncmp(l,"OBJD-T:",7)){h=l+7;objd=true;}else if(objd&&l[0]==' ')h=l;else{objd=false;continue;}
  while(*h==' ')h++;u32 n=0;static u64 start;if(!strncmp(l,"OBJD-T:",7))start=a;while(isxdigit(h[0])&&isxdigit(h[7])){char t[9]={h[6],h[7],h[4],h[5],h[2],h[3],h[0],h[1],0};code[a]=strtoul(t,0,16);a+=4;h+=8;n++;}tblen[start]=(a-start)/4;}
 int cur=-1;size_t k=0;u32 ran=0;u64 tot=0;size_t skip=0;
 for(size_t i=skip;i<tb.size();i++){u64 p=tb[i];u32 n=tblen[p];for(u32 j=0;j<n;j++,p+=4){tot++;
   if(cur>=0&&k<bl[cur].pcs.size()&&bl[cur].pcs[k]==p){k++;ran++;continue;}
   if(cur>=0&&bl[cur].self&&p==bl[cur].pc&&k==bl[cur].pcs.size()){k=1;ran++;continue;}
   if(cur>=0)ev.push_back({cur,ran});cur=block(p);k=1;ran=1;}}
 if(cur>=0)ev.push_back({cur,ran});
 int nb=bl.size();adj.resize(nb);for(size_t i=1;i<ev.size();i++)W[{ev[i-1].b,ev[i].b}]++;for(auto&e:W)if(e.first.first!=e.first.second){adj[e.first.first].push_back({e.first.second,e.second});adj[e.first.second].push_back({e.first.first,e.second});}
 int passes=c>2?atoi(v[2]):0;passes=max(3,(int)(6e8/tot));if(c>2)passes=atoi(v[2]);
 u64 xp=0;for(auto&e:W)if((bl[e.first.first].pc^bl[e.first.second].pc)>>12)xp+=e.second;
 printf("== %s: %.1fM insns x %d passes, %d blocks, %.1f block changes per 1000 (%.1f to another page)\n",v[1],tot/1e6,passes,nb,ev.size()*1000.0/tot,xp*1000.0/tot);
 vector<Pol> ps;auto add=[&](string n,int f,int o,bool s){Pol p;p.name=n;p.first=f;p.order=o;p.swap=s;ps.push_back(p);};
 add("today",16,0,false);add("14 seats",14,0,false);add("12 seats",12,0,false);add("8 seats",8,0,false);add("4 seats",4,0,false);add("learned",16,3,false);add("learned 2c",16,4,false);add("learned 2c, 12 seats",12,4,false);add("learned 2c, 8 seats",8,4,false);add("today + swap",16,0,true);add("12 seats + swap",12,0,true);add("perfect weights",16,2,false);add("perfect, 12 seats",12,2,false);
 printf("%-24s| to other module: median (range over 5 starts) | other page | left: loop / full / open | compiles | insns emitted | insns live\n","choice");
 for(auto&p:ps){vector<Res> R;for(int i=0;i<5;i++){OFF=i?ev.size()/6*i:0;R.push_back(sim(p,passes));}Res z=R[0];(void)z;sort(R.begin(),R.end(),[](const Res&a,const Res&b){return a.ch<b.ch;});Res r=R[2];vector<long> em;vector<int> co;for(auto&x:R){em.push_back(x.emitted);co.push_back(x.comp);}sort(em.begin(),em.end());sort(co.begin(),co.end());
  printf("%-24s| %6.1f (%.1f-%.1f) | %6.1f | %5.1f / %5.1f / %5.1f | %4d | %6ld | %6ld\n",p.name.c_str(),r.ch,R[0].ch,R[4].ch,r.xpg,r.self,r.full,r.open,co[2],em[2],r.live);fflush(stdout);}
 double kk=tot/1000.0,in;struct{const char*n;bool s,f;}q[]={{"best split, one page, loops apart",true,false},{"best split, one page, loops in",true,true},{"best split, any page, loops apart",false,false},{"best split, any page, loops in",false,true}};
 for(auto&x:q){double o=split(x.s,x.f,kk,&in,500);printf("%-34s| %6.1f | inside %6.1f\n",x.n,o,in);fflush(stdout);}
}
