/* dash on WASI, item SH-WASM2b: fork emulation. A WebAssembly program cannot copy itself, so where dash forks a
   sub-shell ($(...), ( ... ), a builtin or compound pipeline element, &) it starts a new dash instead:
     dash -c TEXT ARG0   with   INK_DASH_STATE = this shell's functions, variables, options and $@ as shell text
                                INK_DASH_SUB   = "$$ $?"
   TEXT is the command written back from dash's parse tree (unparse below: every node type, words with their quoting,
   ${...}, $(...), $((...)), here-documents). The new dash reads both variables before it runs TEXT (ink_dash_subinit).
   Included at the end of jobs.c (dash/wasi.patch), so it sees dash's headers. MIT, InkShell. */

#include "alias.h"
extern struct alias *atab[39]; /* alias.c (ATABSIZE 39): the aliases go to the sub-shell too (COMPAT-FIX: `alias | cat`) */
void ink_eachvar(void (*)(struct var *));
void ink_eachfunc(void (*)(const char *, union node *));

typedef struct { char *b; size_t n, cap; } ibuf;
static void ib_put(ibuf *o, const char *s, size_t n)
{
	if (o->n + n + 1 > o->cap) {
		size_t c = o->cap ? o->cap * 2 : 1024;
		char *b;
		while (c < o->n + n + 1)
			c *= 2;
		b = realloc(o->b, c);
		if (!b)
			sh_error("Out of space");
		o->b = b;
		o->cap = c;
	}
	memcpy(o->b + o->n, s, n);
	o->n += n;
	o->b[o->n] = 0;
}
static void ib_s(ibuf *o, const char *s) { ib_put(o, s, strlen(s)); }
static void ib_c(ibuf *o, int c) { char ch = (char)c; ib_put(o, &ch, 1); }
static void ib_q(ibuf *o, const char *s) /* 'single quoted' */
{
	ib_c(o, '\'');
	for (; *s; s++)
		if (*s == '\'')
			ib_s(o, "'\\''");
		else
			ib_c(o, *s);
	ib_c(o, '\'');
}

/* ---- parse tree -> shell text ---- */
static ibuf *U;
static struct { union node *doc; int type, id; } here[32]; /* here-documents waiting for the next newline */
static int nhere, herebase, hereid;
static void unp(union node *);
static void word(union node *, int);

static void nl(void)
{
	char t[40];
	int i;

	ib_c(U, '\n');
	for (i = herebase; i < nhere; i++) {
		if (here[i].type == NHERE)
			ib_s(U, here[i].doc->narg.text);
		else
			word(here[i].doc, 2);
		if (U->b[U->n - 1] != '\n')
			ib_c(U, '\n');
		snprintf(t, sizeof t, "__INK_EOF_%d\n", here[i].id);
		ib_s(U, t);
	}
	nhere = herebase;
}

/* one character of a word. mode 2 = here-document body; dq = inside "..."; ari = inside $((...)) */
static void wchar(int c, int esc, int dq, int ari, int mode)
{
	if (ari || (mode == 2 && !strchr("$`\\", c)) || (!esc && !dq)) {
		ib_c(U, c);
		return;
	}
	if (mode == 2 || dq) {
		if (strchr("$`\"\\", c))
			ib_c(U, '\\');
		ib_c(U, c);
		return;
	}
	if (c == '\n') /* an escaped character outside quotes */
		ib_s(U, "'\n'");
	else {
		ib_c(U, '\\');
		ib_c(U, c);
	}
}

static void backq(union node *n)
{
	int ob = herebase;

	ib_s(U, "$( ");
	herebase = nhere;
	if (n)
		unp(n);
	else
		ib_c(U, ':');
	nl();
	herebase = ob;
	ib_c(U, ')');
}

static void word(union node *a, int mode)
{
	static const char *const ops[] = { "", "", "-", "+", "?", "=", "%", "%%", "#", "##" };
	struct nodelist *bq = a->narg.backquote;
	const char *p = a->narg.text;
	int dq = 0, ari = 0;

	for (; *p; p++) {
		signed char c = *p;
		int sub, vs;

		switch (c) {
		case CTLESC:
			if (!p[1])
				return;
			p++;
			wchar((unsigned char)*p, 1, dq, ari, mode);
			break;
		case CTLQUOTEMARK:
			if (mode != 2) {
				ib_c(U, '"');
				dq = !dq;
			}
			break;
		case CTLVAR:
			vs = *++p;
			sub = vs & VSTYPE;
			p++;
			ib_s(U, "${");
			if (sub == VSLENGTH)
				ib_c(U, '#');
			while (*p && *p != '=')
				ib_c(U, *p++);
			if (sub == VSLENGTH) /* ${#name}: '=' then CTLENDVAR */
				while (p[1] && (signed char)p[1] != CTLENDVAR)
					p++;
			if (sub == VSNORMAL || sub == VSLENGTH) {
				if (sub == VSNORMAL)
					ib_c(U, '}');
				break;
			}
			if (vs & VSNUL)
				ib_c(U, ':');
			ib_s(U, sub < 10 ? ops[sub] : "");
			break;
		case CTLENDVAR:
			ib_c(U, '}');
			break;
		case CTLBACKQ:
			backq(bq ? bq->n : NULL);
			if (bq)
				bq = bq->next;
			break;
		case CTLARI:
			ib_s(U, "$((");
			ari++;
			break;
		case CTLENDARI:
			ib_s(U, "))");
			if (ari)
				ari--;
			break;
		default:
			wchar((unsigned char)c, 0, dq, ari, mode);
		}
	}
}

static void redir(union node *r)
{
	char t[48];

	for (; r; r = r->nfile.next) {
		snprintf(t, sizeof t, " %d", r->nfile.fd);
		ib_s(U, t);
		switch (r->type) {
		case NTO: ib_c(U, '>'); break;
		case NCLOBBER: ib_s(U, ">|"); break;
		case NAPPEND: ib_s(U, ">>"); break;
		case NFROM: ib_c(U, '<'); break;
		case NFROMTO: ib_s(U, "<>"); break;
		case NTOFD:
		case NFROMFD:
			ib_s(U, r->type == NTOFD ? ">&" : "<&");
			if (r->ndup.vname)
				word(r->ndup.vname, 0);
			else if (r->ndup.dupfd < 0)
				ib_c(U, '-');
			else {
				snprintf(t, sizeof t, "%d", r->ndup.dupfd);
				ib_s(U, t);
			}
			continue;
		case NHERE:
		case NXHERE:
			if (nhere >= 32)
				sh_error("too many here-documents for a sub-shell");
			here[nhere].doc = r->nhere.doc;
			here[nhere].type = r->type;
			here[nhere].id = ++hereid;
			snprintf(t, sizeof t, r->type == NHERE ? "<<'__INK_EOF_%d'" : "<<__INK_EOF_%d", hereid);
			ib_s(U, t);
			nhere++;
			continue;
		}
		word(r->nfile.fname, 0);
	}
}

/* does n need { } when it is part of a bigger command? level 0: a list; 1: also && ||; 2: also ! and pipelines */
static int islist(union node *n, int level)
{
	if (!n)
		return 0;
	switch (n->type) {
	case NSEMI:
	case NBACKGND:
		return 1;
	case NAND:
	case NOR:
		return level >= 1;
	case NNOT:
		return level >= 2;
	case NPIPE:
		return level >= 2 || n->npipe.backgnd;
	}
	return 0;
}
static void part(union node *n, int wrap)
{
	if (!wrap) {
		unp(n);
		return;
	}
	ib_s(U, "{ ");
	unp(n);
	nl();
	ib_c(U, '}');
}

static void unp(union node *n)
{
	struct nodelist *lp;
	union node *a, *p;
	int k = 0;

	if (!n) {
		ib_c(U, ':');
		return;
	}
	switch (n->type) {
	case NCMD:
		for (a = n->ncmd.assign; a; a = a->narg.next) {
			if (k++)
				ib_c(U, ' ');
			word(a, 0);
		}
		for (a = n->ncmd.args; a; a = a->narg.next) {
			if (k++)
				ib_c(U, ' ');
			word(a, 0);
		}
		if (!k && !n->ncmd.redirect)
			ib_c(U, ':');
		redir(n->ncmd.redirect);
		break;
	case NPIPE:
		for (lp = n->npipe.cmdlist; lp; lp = lp->next) {
			if (lp != n->npipe.cmdlist)
				ib_s(U, " | ");
			part(lp->n, islist(lp->n, 2));
		}
		if (n->npipe.backgnd)
			ib_s(U, " &");
		break;
	case NREDIR:
	case NSUBSHELL:
	case NBACKGND:
		ib_s(U, n->type == NSUBSHELL ? "( " : "{ ");
		unp(n->nredir.n);
		nl();
		ib_c(U, n->type == NSUBSHELL ? ')' : '}');
		redir(n->nredir.redirect);
		if (n->type == NBACKGND)
			ib_s(U, " &");
		break;
	case NAND:
	case NOR:
		part(n->nbinary.ch1, islist(n->nbinary.ch1, 0));
		ib_s(U, n->type == NAND ? " && " : " || ");
		part(n->nbinary.ch2, islist(n->nbinary.ch2, 1));
		break;
	case NSEMI:
		unp(n->nbinary.ch1);
		nl();
		unp(n->nbinary.ch2);
		break;
	case NIF:
		ib_s(U, "if ");
		unp(n->nif.test);
		nl();
		ib_s(U, "then ");
		unp(n->nif.ifpart);
		nl();
		if (n->nif.elsepart) {
			ib_s(U, "else ");
			unp(n->nif.elsepart);
			nl();
		}
		ib_s(U, "fi");
		break;
	case NWHILE:
	case NUNTIL:
		ib_s(U, n->type == NWHILE ? "while " : "until ");
		unp(n->nbinary.ch1);
		nl();
		ib_s(U, "do ");
		unp(n->nbinary.ch2);
		nl();
		ib_s(U, "done");
		break;
	case NFOR:
		ib_s(U, "for ");
		ib_s(U, n->nfor.var);
		ib_s(U, " in");
		for (a = n->nfor.args; a; a = a->narg.next) {
			ib_c(U, ' ');
			word(a, 0);
		}
		nl();
		ib_s(U, "do ");
		unp(n->nfor.body);
		nl();
		ib_s(U, "done");
		break;
	case NCASE:
		ib_s(U, "case ");
		word(n->ncase.expr, 0);
		ib_s(U, " in");
		nl();
		for (a = n->ncase.cases; a; a = a->nclist.next) {
			for (p = a->nclist.pattern; p; p = p->narg.next) {
				if (p != a->nclist.pattern)
					ib_c(U, '|');
				word(p, 0);
			}
			ib_s(U, ") ");
			if (a->nclist.body)
				unp(a->nclist.body);
			nl();
			ib_s(U, ";;");
			nl();
		}
		ib_s(U, "esac");
		break;
	case NDEFUN:
		ib_s(U, n->ndefun.text);
		ib_s(U, "() {");
		nl();
		unp(n->ndefun.body);
		nl();
		ib_c(U, '}');
		break;
	case NNOT:
		ib_s(U, "! ");
		part(n->nnot.com, islist(n->nnot.com, 2));
		break;
	default:
		ib_c(U, ':');
	}
}

/* the sub-shell's own command: ( ), & and | ... & lose their wrapper (the new dash is the sub-shell) */
static void unp_top(union node *n)
{
	if (n && (n->type == NSUBSHELL || n->type == NBACKGND)) {
		ib_s(U, "{ ");
		unp(n->nredir.n);
		nl();
		ib_c(U, '}');
		redir(n->nredir.redirect);
	} else if (n && n->type == NPIPE && n->npipe.backgnd) {
		n->npipe.backgnd = 0;
		unp(n);
		n->npipe.backgnd = 1;
	} else
		unp(n);
	nl();
}

/* ---- the state ---- */
static ibuf *S;
static void st_var(struct var *vp)
{
	const char *t = vp->text, *eq;

	if (vp->flags & VUNSET || !t || !(eq = strchr(t, '=')) || !strncmp(t, "INK_DASH_", 9))
		return;
	ib_put(S, t, eq - t + 1);
	ib_q(S, eq + 1);
	ib_c(S, '\n');
	if (vp->flags & (VEXPORT | VREADONLY)) {
		ib_s(S, vp->flags & VEXPORT ? "export " : "readonly ");
		ib_put(S, t, eq - t);
		ib_c(S, '\n');
		if ((vp->flags & (VEXPORT | VREADONLY)) == (VEXPORT | VREADONLY)) {
			ib_s(S, "readonly ");
			ib_put(S, t, eq - t);
			ib_c(S, '\n');
		}
	}
}
static void st_func(const char *name, union node *n)
{
	ibuf *o = U;

	(void)name;
	U = S;
	nhere = herebase = 0;
	unp(n);
	nl();
	U = o;
}

/* start a new dash for n (a sub-shell); with outfd >= 0 its stdout goes there. Never returns 0 (there is no child side) */
int ink_forkshell(struct job *jp, union node *n, int mode, int outfd)
{
	ibuf text = { 0 }, st = { 0 };
	char sub[48], *argv[5], **env, **ne, *sv;
	int i, k, s1 = -1, e;
	pid_t pid;

	U = &text;
	nhere = herebase = 0;
	unp_top(n);
	S = &st;
	ib_s(S, "");
	ink_eachfunc(st_func);
	ink_eachvar(st_var);
	ib_s(S, "set");
	for (i = 0, k = 0; i < NOPTS; i++)
		if (optlist[i] && optletters[i] && strchr("efnxvCabu", optletters[i])) {
			ib_s(S, k++ ? "" : " -");
			ib_c(S, optletters[i]);
		}
	ib_s(S, " --");
	for (i = 0; i < shellparam.nparam; i++) {
		ib_c(S, ' ');
		ib_q(S, shellparam.p[i]);
	}
	ib_c(S, '\n');
	for (i = 0; i < 39; i++) { /* last, so nothing in the state is parsed with them */
		struct alias *ap;

		for (ap = atab[i]; ap; ap = ap->next)
			if (!(ap->flag & ALIASDEAD)) {
				ib_s(S, "alias ");
				ib_s(S, ap->name);
				ib_c(S, '=');
				ib_q(S, ap->val);
				ib_c(S, '\n');
			}
	}

	env = environment();
	for (k = 0; env[k]; k++)
		;
	ne = malloc((k + 3) * sizeof *ne);
	sv = malloc(st.n + 16);
	if (!ne || !sv)
		sh_error("Out of space");
	memcpy(ne, env, k * sizeof *ne);
	strcpy(sv, "INK_DASH_STATE=");
	strcat(sv, st.b);
	snprintf(sub, sizeof sub, "INK_DASH_SUB=%d %d", rootpid, exitstatus);
	ne[k] = sv;
	ne[k + 1] = sub;
	ne[k + 2] = NULL;
	argv[0] = "dash";
	argv[1] = "-c";
	argv[2] = text.b;
	argv[3] = arg0;
	argv[4] = NULL;

	if (getenv("INK_DASH_SHOWSUB")) { /* debugging: show what the new dash gets */
		xwrite(2, "--- sub-shell text\n", 19);
		xwrite(2, text.b, text.n);
		xwrite(2, "--- state\n", 10);
		xwrite(2, st.b, st.n);
	}
	flushall();
	if (outfd >= 0) {
		s1 = fcntl(1, F_DUPFD, 10);
		dup2(outfd, 1);
	}
	pid = ink_dash_spawn(argv, ne);
	e = errno;
	if (s1 >= 0) {
		dup2(s1, 1);
		close(s1);
	}
	free(text.b);
	free(st.b);
	free(sv);
	free(ne);
	if (pid <= 0) {
		if (jp)
			freejob(jp);
		sh_error("cannot start a sub-shell (a new dash): %s", ink_dash_msg[0] ? ink_dash_msg : strerror(e));
	}
	forkparent(jp, n, mode, pid);
	return pid;
}

/* in a new dash started by ink_forkshell: take the parent's state before running the command */
void ink_dash_subinit(void)
{
	const char *s = lookupvar("INK_DASH_SUB"), *st;
	char *copy = NULL;
	int rp = 0, es = 0;

	if (!s)
		return;
	sscanf(s, "%d %d", &rp, &es);
	st = lookupvar("INK_DASH_STATE");
	if (st)
		copy = savestr(st);
	unsetvar("INK_DASH_SUB");
	unsetvar("INK_DASH_STATE");
	if (rp > 0)
		rootpid = rp;
	if (copy) {
		int i;
		struct alias *ap;

		evalstring(copy, 0);
		ckfree(copy);
		/* the command text was written after the parent's aliases were expanded: kept for `alias`, never expanded again */
		for (i = 0; i < 39; i++)
			for (ap = atab[i]; ap; ap = ap->next)
				ap->flag |= ALIASINUSE;
	}
	exitstatus = es;
}

/* a here-document bigger than a pipe write: a deleted temp file instead of a writer child */
int ink_heretmp(const char *p, size_t len)
{
	static unsigned k;
	char path[256];
	const char *d = lookupvar("TMPDIR");
	int fd = -1, i;

	if (!d || !*d)
		d = "/tmp";
	for (i = 0; i < 100; i++) {
		snprintf(path, sizeof path, "%s/.dash-here-%d-%u", d, rootpid, ++k);
		fd = open(path, O_RDWR | O_CREAT | O_EXCL, 0600);
		if (fd >= 0 || errno != EEXIST)
			break;
	}
	if (fd < 0)
		sh_error("cannot make a here-document file in %s: %s", d, strerror(errno));
	xwrite(fd, p, len);
	close(fd);
	fd = open(path, O_RDONLY);
	unlink(path);
	if (fd < 0)
		sh_error("cannot read the here-document file: %s", strerror(errno));
	return fd;
}

/* SH-WASM2c: Alpine's PS1 (and InkShell's) uses bash/ash escapes that dash does not know: \w \W \u \h \$ \n \\ \e \033 and
   the \[ \] markers. Written out here; the rest goes to dash's own $VAR expansion (expandstr). */
const char *ink_prompt(const char *p)
{
	static char out[2048];
	const char *home = lookupvar("HOME"), *pwd = lookupvar("PWD"), *v;
	size_t n = 0, hl = home ? strlen(home) : 0;
	char tmp[8];

	if (!strchr(p, '\\'))
		return p;
#define PUT(s) do { const char *s_ = (s); size_t l_ = strlen(s_); if (n + l_ < sizeof out) { memcpy(out + n, s_, l_); n += l_; } } while (0)
	for (; *p; p++) {
		if (*p != '\\' || !p[1]) {
			tmp[0] = *p; tmp[1] = 0; PUT(tmp);
			continue;
		}
		switch (*++p) {
		case '[': case ']': break;
		case 'e': PUT("\033"); break;
		case '0':
			if (p[1] == '3' && p[2] == '3') { PUT("\033"); p += 2; } else PUT("\\0");
			break;
		case 'n': PUT("\n"); break;
		case '\\': PUT("\\\\"); break;
		case 'w':
			if (!pwd) pwd = "";
			if (hl > 1 && !strncmp(pwd, home, hl) && (pwd[hl] == '/' || !pwd[hl])) { PUT("~"); PUT(pwd + hl); }
			else PUT(pwd);
			break;
		case 'W':
			if (!pwd) pwd = "";
			if (hl > 1 && !strcmp(pwd, home)) PUT("~");
			else { v = strrchr(pwd, '/'); PUT(v && v[1] ? v + 1 : pwd); }
			break;
		case 'u':
			v = lookupvar("USER");
			if (!v || !*v) v = lookupvar("LOGNAME");
			PUT(v && *v ? v : (home && !strcmp(home, "/root") ? "root" : "user"));
			break;
		case 'h':
		case 'H':
			v = lookupvar("HOSTNAME");
			PUT(v && *v ? v : "localhost");
			break;
		case '$':
			v = lookupvar("USER");
			PUT((v && !strcmp(v, "root")) || (home && !strcmp(home, "/root")) ? "#" : "$");
			break;
		default:
			tmp[0] = '\\'; tmp[1] = *p; tmp[2] = 0; PUT(tmp);
		}
	}
#undef PUT
	out[n] = 0;
	return out;
}

/* DASH-SUB (eval.c evalbackcmd): the job of a $(...) whose command started directly; pid <= 0 = none (the job is freed) */
/* COMPAT-FIX: a background command started directly (ink_bgdirect in eval.c): its job, $! = its pid */
int ink_bgjob(struct job *jp, union node *n, pid_t pid)
{
	if (pid <= 0)
		return 0;
	forkparent(jp, n, FORK_BG, pid);
	return 1;
}

int ink_backjob(struct job *jp, union node *n, pid_t pid)
{
	if (pid > 0) {
		forkparent(jp, n, FORK_NOJOB, pid);
		return 1;
	}
	if (jp)
		freejob(jp);
	return 0;
}
