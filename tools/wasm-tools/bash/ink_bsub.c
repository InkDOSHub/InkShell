/* bash on WASI (item BASH-WASM): fork emulation. Included at the end of execute_cmd.c (bash/wasi.patch), so it is part of
   bash and under bash's license (GPL-3.0-or-later). A WebAssembly program cannot copy itself, so:
   - an external command starts through the host channel (ink_dash_spawn_io) with this shell's descriptors: redirections are
     done here and undone after the start, the pipe ends go straight to the child's stdin/stdout;
   - a sub-shell (( ), &, a builtin, function or compound command in a pipeline, $(...), <(...)) is a new bash started with
     the command's text and this shell's state (INK_BASH_STATE: options, variables, functions, aliases, $@ as shell text;
     INK_BASH_SUB: $$, $?, the sub-shell level), read back by ink_bash_restore before the -c text runs. */

#include "alias.h"

extern pid_t ink_dash_spawn_io (const char *, char **, char **, const int[3]);
extern void ink_made_child (pid_t, int, int);
extern char ink_dash_msg[];

/* ---- a growing text buffer ---- */
typedef struct { char *b; size_t n, cap; } ink_tb;
static void
tb_put (ink_tb *t, const char *s)
{
  size_t k = strlen (s);
  if (t->n + k + 1 > t->cap)
    {
      t->cap = (t->n + k + 1) * 2 + 256;
      t->b = xrealloc (t->b, t->cap);
    }
  memcpy (t->b + t->n, s, k + 1);
  t->n += k;
}
static void
tb_q (ink_tb *t, const char *s)		/* a single-quoted word */
{
  char *q = sh_single_quote (s ? (char *)s : "");
  tb_put (t, q);
  free (q);
}

/* variables a new bash makes itself (readonly or computed): not copied */
static int
ink_skip_var (SHELL_VAR *v)
{
  static const char *const own[] = { "BASHOPTS", "SHELLOPTS", "UID", "EUID", "PPID", "BASH_VERSINFO", "BASH_VERSION",
    "BASH", "BASHPID", "BASH_SUBSHELL", "SHLVL", "LINENO", "RANDOM", "SRANDOM", "SECONDS", "EPOCHSECONDS",
    "EPOCHREALTIME", "FUNCNAME", "BASH_SOURCE", "BASH_LINENO", "BASH_ARGC", "BASH_ARGV", "BASH_ARGV0",
    "BASH_COMMAND", "BASH_EXECUTION_STRING", "GROUPS", "DIRSTACK", "PIPESTATUS", "HISTCMD", "COMP_WORDBREAKS",
    "_", "INK_BASH_STATE", "INK_BASH_SUB", "OPTIND", 0 };
  int i;
  if (v->dynamic_value || function_p (v))
    return 1;
  for (i = 0; own[i]; i++)
    if (STREQ (v->name, own[i]))
      return 1;
  return 0;
}

static const char *const ink_setopts[] = { "allexport", "braceexpand", "errexit", "errtrace", "functrace", "hashall",
  "interactive-comments", "keyword", "noclobber", "noexec", "noglob", "nounset", "physical",
  "pipefail", "posix", "verbose", "xtrace", 0 };
static const char *const ink_shopts_on[] = { "extquote", "force_fignore", "globasciiranges", "globskipdots",
  "hostcomplete", "interactive_comments", "patsub_replacement", "progcomp", "promptvars", "sourcepath", "cmdhist",
  "complete_fullquote", 0 };

static int
ink_in_list (const char *list, const char *w)	/* w in a colon list */
{
  size_t k = strlen (w);
  const char *p = list;
  while (p && *p)
    {
      if (strncmp (p, w, k) == 0 && (p[k] == ':' || p[k] == 0))
	return 1;
      p = strchr (p, ':');
      if (p)
	p++;
    }
  return 0;
}

/* this shell's state as shell text */
static char *
ink_state (void)
{
  ink_tb t = { 0 };
  char *so, *bo, fl[MAX_ATTRIBUTES + 2], *val;
  SHELL_VAR **vars, *v;
  WORD_LIST *args, *a;
  alias_t **al;
  int i, j, k;

  /* one redirection for each group: a 2>/dev/null of its own on every line cost 26 ms each, 0.65 s for a sub-shell (EXEC-SELF).
     Two groups: extglob must be on before the functions below are read */
  tb_put (&t, "{\n");
  so = get_string_value ("SHELLOPTS");
  bo = get_string_value ("BASHOPTS");
  for (i = 0; ink_setopts[i]; i++)
    {
      tb_put (&t, ink_in_list (so, ink_setopts[i]) ? "set -o " : "set +o ");
      tb_put (&t, ink_setopts[i]);
      tb_put (&t, "\n");
    }
  if (bo && *bo)
    {
      char *c = savestring (bo), *p;
      for (p = c; *p; p++)
	if (*p == ':')
	  *p = ' ';
      tb_put (&t, "shopt -s ");
      tb_put (&t, c);
      tb_put (&t, "\n");
      free (c);
    }
  for (i = 0; ink_shopts_on[i]; i++)
    if (ink_in_list (bo, ink_shopts_on[i]) == 0)
      {
	tb_put (&t, "shopt -u ");
	tb_put (&t, ink_shopts_on[i]);
	tb_put (&t, "\n");
      }
  tb_put (&t, "} 2>/dev/null\n{ :\n");

  vars = all_shell_variables ();
  for (i = 0; vars && vars[i]; i++)
    {
      v = find_variable (vars[i]->name);	/* the visible one (a function's local hides the global) */
      if (v == 0 || v != vars[i] || ink_skip_var (v))
	continue;
      k = var_attribute_string (v, 0, fl);
      fl[k] = 0;
      tb_put (&t, "declare ");
      if (k)
	{
	  tb_put (&t, "-");
	  tb_put (&t, fl);
	  tb_put (&t, " ");
	}
      else
	tb_put (&t, "-- ");
      tb_put (&t, v->name);
      if (invisible_p (v) == 0)
	{
	  if (array_p (v))
	    val = array_to_assign (array_cell (v), 1);
	  else if (assoc_p (v))
	    val = assoc_to_assign (assoc_cell (v), 1);
	  else
	    val = 0;
	  tb_put (&t, "=");
	  if (val)
	    {
	      tb_put (&t, val);
	      free (val);
	    }
	  else
	    tb_q (&t, value_cell (v));
	}
      tb_put (&t, "\n");
    }
  tb_put (&t, "} 2>/dev/null\n");
  FREE (vars);

  vars = all_shell_functions ();
  for (i = 0; vars && vars[i]; i++)
    {
      v = vars[i];
      tb_put (&t, named_function_string (v->name, function_cell (v), FUNC_MULTILINE | FUNC_EXTERNAL));
      tb_put (&t, "\n");
      if (exported_p (v))
	{
	  tb_put (&t, "declare -fx ");
	  tb_put (&t, v->name);
	  tb_put (&t, "\n");
	}
    }
  FREE (vars);

#if defined (ALIAS)
  al = all_aliases ();
  for (i = 0; al && al[i]; i++)
    {
      tb_put (&t, "alias ");
      tb_put (&t, al[i]->name);
      tb_put (&t, "=");
      tb_q (&t, al[i]->value);
      tb_put (&t, "\n");
    }
  FREE (al);
#endif

  tb_put (&t, "set --");
  args = list_rest_of_args ();
  for (a = args; a; a = a->next)
    {
      tb_put (&t, " ");
      tb_q (&t, a->word->word);
    }
  dispose_words (args);
  tb_put (&t, "\n");
  (void)j;
  return t.b;
}

/* starts a new bash running TEXT with this shell's state; IN/OUT: the child's stdin/stdout (-1 = this shell's,
   -2 = /dev/null). Returns the pid (registered as make_child would), or -1. */
static pid_t
ink_subshell (const char *text, int in, int out, int async)
{
  char *st, sub[96], *self, **env, *argv[5];
  int n, i, io[3];
  pid_t pid;

  maybe_make_export_env ();
  st = ink_state ();
  for (n = 0; export_env && export_env[n]; n++)
    ;
  env = xmalloc ((n + 3) * sizeof (char *));
  for (i = 0; i < n; i++)
    env[i] = export_env[i];
  env[n] = xmalloc (strlen (st) + 16);
  strcpy (env[n], "INK_BASH_STATE=");
  strcat (env[n], st);
  snprintf (sub, sizeof sub, "INK_BASH_SUB=%ld %d %d", (long)dollar_dollar_pid, last_command_exit_value, subshell_level + 1);
  env[n + 1] = sub;
  env[n + 2] = 0;
  self = get_string_value ("BASH");
  argv[0] = "bash";
  argv[1] = "-c";
  argv[2] = (char *)text;
  argv[3] = dollar_vars[0] ? dollar_vars[0] : "bash";
  argv[4] = 0;
  io[0] = in;
  io[1] = out;
  io[2] = -1;
  if (async && in == -1)
    io[0] = -2;			/* an async command's stdin is /dev/null, as in bash */
  fflush (stdout);
  fflush (stderr);
  pid = ink_dash_spawn_io (self && *self == '/' ? self : 0, argv, env, io);
  free (env[n]);
  free (env);
  free (st);
  if (pid <= 0)
    {
      internal_error ("cannot start a sub-shell: %s", ink_dash_msg[0] ? ink_dash_msg : strerror (errno));
      ink_made_child (0, async, 126);
      return -1;
    }
  ink_made_child (pid, async, -1);
  return pid;
}

/* a disk command: redirections here (undone after), the child gets the pipe ends. Returns the command's status
   when it ended here (not found, a failed redirection), else 0 with the child registered. */
static int
ink_disk (char *command, char *pathname, WORD_LIST *words, REDIRECT *redirects, int pipe_in, int pipe_out, int async,
	  int cmdflags)
{
  REDIRECT *saved = redirection_undo_list, *undo;
  char **args;
  int io[3], st = 0;
  pid_t pid;

  redirection_undo_list = 0;
  if (redirects && do_redirections (redirects, RX_ACTIVE | RX_UNDOABLE) != 0)
    {
      undo = redirection_undo_list;
      redirection_undo_list = saved;
      if (undo)
	{
	  do_redirections (undo, RX_ACTIVE);
	  dispose_redirects (undo);
	}
      ink_made_child (0, async, EXECUTION_FAILURE);
      return EXECUTION_FAILURE;
    }
  undo = redirection_undo_list;
  redirection_undo_list = saved;

  if (command == 0)
    {
      internal_error ("%s: %s", printable_filename (pathname, 0), notfound_str);
      st = EX_NOTFOUND;
      ink_made_child (0, async, st);
    }
  else
    {
      io[0] = pipe_in != NO_PIPE ? pipe_in : -1;
      io[1] = pipe_out != NO_PIPE ? pipe_out : -1;
      io[2] = -1;
      if (async && pipe_in == NO_PIPE && (cmdflags & CMD_STDIN_REDIR) == 0 && stdin_redirects (redirects) == 0)
	io[0] = -2;
      args = strvec_from_word_list (words, 0, 0, (int *)NULL);
      fflush (stdout);
      fflush (stderr);
      pid = ink_dash_spawn_io (command, args, export_env, io);
      free (args);		/* the strings are the words' own (strvec_from_word_list without copies) */
      if (pid <= 0)
	{
	  internal_error ("%s: %s", printable_filename (pathname, 0), ink_dash_msg[0] ? ink_dash_msg : strerror (errno));
	  st = errno == ENOENT ? EX_NOTFOUND : EX_NOEXEC;
	  ink_made_child (0, async, st);
	}
      else
	ink_made_child (pid, async, -1);
    }
  if (undo)
    {
      do_redirections (undo, RX_ACTIVE);
      dispose_redirects (undo);
    }
  return st;
}

/* a word that expanding in this shell cannot change this shell: no $( ), ` `, ${ } (could assign), $(( )) */
static int
ink_pure_word (const char *w)
{
  for (; *w; w++)
    {
      if (*w == '`')
	return 0;
      if (*w == '$' && (w[1] == '(' || w[1] == '{'))
	return 0;
      if ((*w == '<' || *w == '>') && w[1] == '(')
	return 0;
    }
  return 1;
}

/* a simple command in a pipeline or run with & that will be an external command whose words can be expanded here
   (then no new bash: execute_disk_command starts it with the pipe ends) */
static int
ink_direct_simple (SIMPLE_COM *s)
{
  WORD_LIST *w;
  REDIRECT *r;
  char *n, *p;

  if (s->words == 0 || s->words->word == 0)
    return 0;
  n = s->words->word->word;
  if (n == 0 || *n == 0 || (s->words->word->flags & (W_ASSIGNMENT | W_HASDOLLAR | W_QUOTED)))
    return 0;
  for (p = n; *p; p++)
    if (strchr ("$`'\"\\*?[]{}~=", *p))
      return 0;
  if (find_reserved_word (n) >= 0 || find_function (n) || find_alias (n))
    return 0;
  if (find_shell_builtin (n))
    return 0;
  for (w = s->words; w; w = w->next)
    if (ink_pure_word (w->word->word) == 0)
      return 0;
  for (r = s->redirects; r; r = r->next)
    {
      if (r->instruction == r_reading_until || r->instruction == r_deblank_reading_until ||
	  r->instruction == r_reading_string || (r->rflags & REDIR_VARASSIGN))
	return 0;
      if (r->redirectee.filename && (r->instruction != r_duplicating_input && r->instruction != r_duplicating_output &&
	  r->instruction != r_close_this) && ink_pure_word (r->redirectee.filename->word) == 0)
	return 0;
    }
  return 1;
}

/* echo or printf (the builtins: no function, alias or enable -n hides them) with pure words, no assignment */
static int
ink_echo_words (SIMPLE_COM *s)
{
  WORD_LIST *w;
  char *n;

  if (s->words == 0 || s->redirects || (s->words->word->flags & (W_ASSIGNMENT | W_HASDOLLAR | W_QUOTED)))
    return 0;
  n = s->words->word->word;
  if ((STREQ (n, "echo") == 0 && STREQ (n, "printf") == 0) || find_function (n) || find_alias (n))
    return 0;
  for (w = s->words; w; w = w->next)
    if ((w->word->flags & W_ASSIGNMENT) || ink_pure_word (w->word->word) == 0 || (w != s->words && strncmp (w->word->word, "-v", 2) == 0))
      return 0;		/* printf -v would set a variable of this shell */
  return find_shell_builtin (n) != 0;
}

/* a call of a function whose body is { one external command with pure words; } (no redirections), the call's words pure
   too: that body command, else 0 */
static SIMPLE_COM *
ink_fn_body (SIMPLE_COM *s)
{
  WORD_LIST *w;
  SHELL_VAR *f;
  COMMAND *b;
  char *n, *p;

  if (s->words == 0 || s->redirects || (s->words->word->flags & (W_ASSIGNMENT | W_HASDOLLAR | W_QUOTED)))
    return 0;
  n = s->words->word->word;
  for (p = n; *p; p++)
    if (strchr ("$`'\"\\*?[]{}~=", *p))
      return 0;
  for (w = s->words; w; w = w->next)
    if ((w->word->flags & W_ASSIGNMENT) || ink_pure_word (w->word->word) == 0)
      return 0;
  if (find_alias (n) || find_reserved_word (n) >= 0 || (f = find_function (n)) == 0 || (b = function_cell (f)) == 0)
    return 0;
  if (b->type != cm_group || b->redirects || b->value.Group->command == 0)
    return 0;
  b = b->value.Group->command;
  if (b->type != cm_simple || b->redirects || (b->flags & CMD_INVERT_RETURN) || ink_direct_simple (b->value.Simple) == 0)
    return 0;
  return b->value.Simple;
}

/* the new bash's side: state and $$ from the environment, before the -c text */
void
ink_bash_restore (void)
{
  char *st = getenv ("INK_BASH_STATE"), *sub = getenv ("INK_BASH_SUB"), *s;
  long root;
  int status = 0, level = 0;

  if (sub && sscanf (sub, "%ld %d %d", &root, &status, &level) == 3)
    {
      dollar_dollar_pid = (pid_t)root;
      subshell_level = level;
    }
  if (st)
    {
      s = savestring (st);
      unbind_variable ("INK_BASH_STATE");
      unbind_variable ("INK_BASH_SUB");
      parse_and_execute (s, "bash-state", SEVAL_NONINT | SEVAL_NOHIST | SEVAL_NOOPTIMIZE);
    }
  else if (sub)
    unbind_variable ("INK_BASH_SUB");
  last_command_exit_value = status;
}

/* the text a new bash runs for COMMAND: ( list ) becomes { list; } with the same redirections (the new bash is the
   sub-shell already); !, time and the sub-shell flags stay with this shell */
static char *
ink_command_text (COMMAND *command)
{
  COMMAND c = *command;
  GROUP_COM g;
  char *t;

  if (command->type == cm_subshell)
    {
      g.ignore = 0;
      g.command = command->value.Subshell->command;
      c.type = cm_group;
      c.value.Group = &g;
    }
  c.flags &= ~(CMD_INVERT_RETURN | CMD_TIME_PIPELINE | CMD_TIME_POSIX | CMD_WANT_SUBSHELL | CMD_FORCE_SUBSHELL | CMD_NO_FORK);
  t = make_command_string (&c);
  return savestring (t && *t ? t : ":");
}

/* $(...): one external command with pure words starts directly with its stdout on the pipe, anything else in a new bash.
   Returns the pid (registered); *consumed = 1 when the write end was closed here. */
pid_t
ink_comsub (char *string, int wfd, int *consumed)
{
  COMMAND *cmd;
  char *t;
  pid_t pid;
  int saved_line = line_number;

  *consumed = 0;
  cmd = parse_string_to_command (string, 0);
  line_number = saved_line;
  if (cmd && cmd->type == cm_simple && cmd->redirects == 0 && (cmd->flags & CMD_INVERT_RETURN) == 0 &&
      (ink_direct_simple (cmd->value.Simple) || ink_fn_body (cmd->value.Simple)))
    {
      SIMPLE_COM *body = ink_fn_body (cmd->value.Simple);
      WORD_LIST *words, *call;
      char *path;

      if (body)
	{
	  /* $(f args): f's body is one external command; its words are expanded with $1... = args, as the call would */
	  call = expand_words (cmd->value.Simple->words);
	  push_dollar_vars ();
	  remember_args (call ? call->next : 0, 1);
	  words = expand_words (body->words);
	  pop_dollar_vars ();
	  dispose_words (call);
	}
      else
	words = expand_words (cmd->value.Simple->words);	/* pure words: no side effects here */
      dispose_command (cmd);
      if (words == 0)
	return -1;
      path = search_for_command (words->word->word, CMDSRCH_HASH);
      maybe_make_export_env ();
      ink_disk (path, words->word->word, words, (REDIRECT *)NULL, NO_PIPE, wfd, 0, 0);
      close (wfd);
      *consumed = 1;
      FREE (path);
      dispose_words (words);
      return last_made_pid;
    }
  if (cmd && cmd->type == cm_simple && cmd->redirects == 0 && (cmd->flags & CMD_INVERT_RETURN) == 0 && ink_echo_words (cmd->value.Simple))
    {
      /* $(echo ...) / $(printf ...): the builtin writes into the pipe here (a short output fits in the pipe before it is read) */
      WORD_LIST *words = expand_words (cmd->value.Simple->words);
      sh_builtin_func_t *bi;
      size_t len = 0;
      WORD_LIST *w;
      int s1, st = EXECUTION_FAILURE;

      dispose_command (cmd);
      for (w = words; w; w = w->next)
	len += strlen (w->word->word) + 1;
      bi = words ? find_shell_builtin (words->word->word) : 0;
      if (bi && len < 16384 && (s1 = fcntl (1, F_DUPFD, 10)) >= 0)
	{
	  fflush (stdout);
	  dup2 (wfd, 1);
	  this_command_name = words->word->word;
	  st = (*bi) (words->next);
	  fflush (stdout);
	  dup2 (s1, 1);
	  close (s1);
	  close (wfd);
	  *consumed = 1;
	  dispose_words (words);
	  ink_made_child (0, 0, st);
	  return last_made_pid;
	}
      cmd = 0;
      dispose_words (words);
    }
  if (cmd)
    dispose_command (cmd);
  if (exit_immediately_on_error && inherit_errexit == 0)
    {
      t = xmalloc (strlen (string) + 16);
      strcpy (t, "set +e\n");
      strcat (t, string);
    }
  else
    t = savestring (string);
  pid = ink_subshell (t, -1, wfd, 0);
  free (t);
  return pid > 0 ? pid : last_made_pid;
}
