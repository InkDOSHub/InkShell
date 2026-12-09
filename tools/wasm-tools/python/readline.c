/* InkShell python3 (item PY-EDIT): the `readline` module for the interactive REPL, InkShell's own code (MIT), no libedit / GNU readline.
   WASI has no termios: the host (wasi.js, import module "inksoc") does TCGETS / TCSETS / TIOCGWINSZ on the Linux terminal, the same
   bridge nano and less use. This module puts the terminal in raw mode for the length of one input line and edits the line itself:
   arrows, Home/End, Delete, Ctrl-A/E/B/F/K/U/W/L/D/C/P/N, Alt-B/F, history (Up/Down), Tab completion through the Python completer
   (rlcompleter), long lines that wrap. It replaces PyOS_ReadlineFunctionPointer, so the REPL (>>> and ...) and input() use it.
   Not a terminal (a pipe, a file) or no host support: the plain line reader of CPython is used. */
#include <Python.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#ifdef __wasm__
#define IMP(n) __attribute__((__import_module__("inksoc"), __import_name__(n)))
#else
#define IMP(n)
static int ink_tty_get(int fd, void *t) { (void)fd; (void)t; return 1; }
static int ink_tty_set(int fd, const void *t) { (void)fd; (void)t; return 1; }
static int ink_tty_size(int fd, unsigned short *rc) { (void)fd; (void)rc; return 1; }
#endif
#ifdef __wasm__
IMP("tty_get") int ink_tty_get(int fd, void *termios36);
IMP("tty_set") int ink_tty_set(int fd, const void *termios36);
IMP("tty_size") int ink_tty_size(int fd, unsigned short *rows_cols);
#endif
extern char *PyOS_StdioReadline(FILE *, FILE *, const char *);

/* Linux struct termios, 36 bytes: c_iflag c_oflag c_cflag c_lflag (u32), c_line (u8), c_cc[19] */
#define T_IFLAG 0
#define T_LFLAG 12
#define T_CC 17
#define VTIME 5
#define VMIN 6

static char **hist; static int nhist, histcap, histmax = -1;
static int auto_history = 1;
static PyObject *completer, *display_hook;
static char *delims;
/* the line being edited (visible to insert_text / get_line_buffer / get_begidx while the completer runs) */
static char *lb; static size_t llen, lcap, lpos; static int lbeg, lend;
static const char *prompt_s; static int prompt_w, ocol, orow;
static unsigned char inb[512]; static int inp, inn;

static void put(const char *s, size_t n) { while (n) { ssize_t w = write(1, s, n); if (w <= 0) return; s += w; n -= (size_t)w; } }
static void puts_(const char *s) { put(s, strlen(s)); }
static void putf(const char *fmt, int n) { char b[40]; snprintf(b, sizeof b, fmt, n); puts_(b); }
static int cpcount(const char *s, size_t n) { int c = 0; for (size_t i = 0; i < n; i++) if (((unsigned char)s[i] & 0xC0) != 0x80) c++; return c; }
static size_t prev_cp(size_t p) { while (p > 0) { p--; if (((unsigned char)lb[p] & 0xC0) != 0x80) break; } return p; }
static size_t next_cp(size_t p) { if (p < llen) { p++; while (p < llen && ((unsigned char)lb[p] & 0xC0) == 0x80) p++; } return p; }

static void lb_set(const char *s, size_t n) {
  if (n + 1 > lcap) { lcap = n + 64; lb = realloc(lb, lcap); }
  memcpy(lb, s, n); lb[n] = 0; llen = n; lpos = n;
}
static void lb_insert(const char *s, size_t n) {
  if (llen + n + 1 > lcap) { lcap = llen + n + 64; lb = realloc(lb, lcap); }
  memmove(lb + lpos + n, lb + lpos, llen - lpos); memcpy(lb + lpos, s, n); llen += n; lpos += n; lb[llen] = 0;
}
static void lb_del(size_t a, size_t b) { /* delete [a, b) */
  if (b > llen) b = llen; if (a >= b) return;
  memmove(lb + a, lb + b, llen - b); llen -= b - a; lb[llen] = 0; if (lpos > a) lpos = lpos >= b ? lpos - (b - a) : a;
}

static int cols_now(void) { unsigned short rc[4] = { 0, 0, 0, 0 }; if (ink_tty_size(0, rc) || rc[1] < 8) return 80; return rc[1]; }

/* redraw the whole line (prompt + text), handling lines that wrap: the cursor goes back to the row where the prompt starts */
static void redraw(void) {
  int cols = cols_now(), total = prompt_w + cpcount(lb, llen), cur = prompt_w + cpcount(lb, lpos);
  if (orow) putf("\x1b[%dA", orow);
  puts_("\r"); puts_(prompt_s); put(lb, llen); puts_("\x1b[J");
  if (total > 0 && total % cols == 0) puts_("\n\r"); /* a line that ends exactly at the margin: force the wrap */
  int endrow = total / cols, row = cur / cols, col = cur % cols;
  if (endrow > row) putf("\x1b[%dA", endrow - row);
  puts_("\r"); if (col) putf("\x1b[%dC", col);
  orow = row; ocol = col;
}

static void hist_add(const char *s) {
  if (!*s) return;
  if (nhist && !strcmp(hist[nhist - 1], s)) return;
  if (nhist == histcap) { histcap = histcap ? histcap * 2 : 128; hist = realloc(hist, histcap * sizeof *hist); }
  hist[nhist++] = strdup(s);
  while (histmax >= 0 && nhist > histmax) { free(hist[0]); memmove(hist, hist + 1, (--nhist) * sizeof *hist); }
}

static int is_delim(char c) { return c && strchr(delims, c) != NULL; }

/* Tab: the Python completer (rlcompleter): text before the cursor -> matches */
static void complete(void) {
  size_t s = lpos; while (s > 0 && !is_delim(lb[s - 1])) s--;
  lbeg = (int)s; lend = (int)lpos;
  if (!completer) { lb_insert("    ", 4); return; }
  char *text = strndup(lb + s, lpos - s);
  PyGILState_STATE g = PyGILState_Ensure();
  PyObject *list = PyList_New(0);
  for (int st = 0; st < 200; st++) {
    PyObject *r = PyObject_CallFunction(completer, "si", text, st);
    if (!r) { PyErr_Clear(); break; }
    if (!PyUnicode_Check(r)) { Py_DECREF(r); break; }
    PyList_Append(list, r); Py_DECREF(r);
  }
  Py_ssize_t n = PyList_GET_SIZE(list);
  if (n == 1) {
    const char *m = PyUnicode_AsUTF8(PyList_GET_ITEM(list, 0));
    if (m && !strcmp(m, "\t")) lb_insert("    ", 4);
    else if (m && *m) { lb_del(s, lpos); lb_insert(m, strlen(m)); } /* "" = rlcompleter inserted the tab itself (insert_text) */
  } else if (n > 1) {
    size_t cp = 0; char *pre = NULL;
    for (Py_ssize_t i = 0; i < n; i++) {
      const char *m = PyUnicode_AsUTF8(PyList_GET_ITEM(list, i)); if (!m) { PyErr_Clear(); continue; }
      if (!pre) { pre = strdup(m); cp = strlen(m); }
      else { size_t k = 0; while (k < cp && m[k] == pre[k]) k++; cp = k; }
    }
    if (pre && cp > strlen(text)) { lb_del(s, lpos); lb_insert(pre, cp); }
    else if (pre) { /* a list of the choices under the line, then the prompt again */
      puts_("\r\n");
      for (Py_ssize_t i = 0; i < n && i < 100; i++) { const char *m = PyUnicode_AsUTF8(PyList_GET_ITEM(list, i)); if (m) { puts_(m); puts_("  "); } }
      puts_("\r\n"); orow = 0;
    }
    free(pre);
  }
  Py_DECREF(list); PyGILState_Release(g); free(text);
}

static int getb(void) { /* one input byte, buffered (a paste arrives in one piece) */
  if (inp >= inn) { ssize_t r = read(0, inb, sizeof inb); if (r <= 0) return -1; inp = 0; inn = (int)r; }
  return inb[inp++];
}
static int more_input(void *saved) { /* after ESC: is a key sequence coming? wait 0.2 s (VTIME) for it */
  if (inp < inn) return 1;
  unsigned char t[36]; memcpy(t, saved, 36);
  t[T_CC + VMIN] = 0; t[T_CC + VTIME] = 2; ink_tty_set(0, t);
  ssize_t r = read(0, inb, sizeof inb);
  if (r > 0) { inp = 0; inn = (int)r; }
  return r > 0;
}

static size_t word_left(size_t p) { while (p > 0 && lb[p - 1] == ' ') p--; while (p > 0 && lb[p - 1] != ' ') p--; return p; }
static size_t word_right(size_t p) { while (p < llen && lb[p] == ' ') p++; while (p < llen && lb[p] != ' ') p++; return p; }

static char *ink_readline(FILE *in, FILE *out, const char *prompt) {
  unsigned char orig[36], raw[36];
  if (in != stdin || ink_tty_get(0, orig)) return PyOS_StdioReadline(in, out, prompt);
  memcpy(raw, orig, 36);
  unsigned int v;
  memcpy(&v, raw + T_LFLAG, 4); v &= ~(0x1u | 0x2u | 0x8u | 0x8000u); memcpy(raw + T_LFLAG, &v, 4); /* ISIG ICANON ECHO IEXTEN off */
  memcpy(&v, raw + T_IFLAG, 4); v &= ~(0x100u | 0x40u | 0x400u); memcpy(raw + T_IFLAG, &v, 4);    /* ICRNL INLCR IXON off */
  raw[T_CC + VMIN] = 1; raw[T_CC + VTIME] = 0;
  if (ink_tty_set(0, raw)) return PyOS_StdioReadline(in, out, prompt);
  fflush(out); fflush(stderr);
  prompt_s = prompt ? prompt : ""; prompt_w = cpcount(prompt_s, strlen(prompt_s)); orow = ocol = 0;
  lb_set("", 0);
  int hi = nhist; char *saved = NULL; int result = 0; /* 1 = line, 2 = EOF, 3 = interrupt */
  puts_(prompt_s);
  for (;;) {
    int c = getb();
    if (c < 0) { result = 2; break; }
    if (c == '\r' || c == '\n') { result = 1; break; }
    if (c == 4) { if (llen == 0) { result = 2; break; } lb_del(lpos, next_cp(lpos)); redraw(); continue; }
    if (c == 3) { result = 3; break; }
    if (c == 1) { lpos = 0; redraw(); continue; }
    if (c == 5) { lpos = llen; redraw(); continue; }
    if (c == 2) { lpos = prev_cp(lpos); redraw(); continue; }
    if (c == 6) { lpos = next_cp(lpos); redraw(); continue; }
    if (c == 11) { lb_del(lpos, llen); redraw(); continue; }
    if (c == 21) { lb_del(0, lpos); lpos = 0; redraw(); continue; }
    if (c == 23) { size_t a = word_left(lpos); lb_del(a, lpos); lpos = a; redraw(); continue; }
    if (c == 12) { puts_("\x1b[H\x1b[2J"); orow = 0; redraw(); continue; }
    if (c == 127 || c == 8) { if (lpos) { size_t a = prev_cp(lpos); lb_del(a, lpos); lpos = a; redraw(); } continue; }
    if (c == 9) { complete(); redraw(); continue; }
    if (c == 16 || c == 14 || c == 27) {
      int key = 0; /* 'U' up, 'D' down, 'L' left, 'R' right, 'H' home, 'E' end, 'X' delete, 'l' word left, 'r' word right */
      if (c == 16) key = 'U'; else if (c == 14) key = 'D';
      else {
        if (!more_input(raw)) { ink_tty_set(0, raw); continue; }
        ink_tty_set(0, raw);
        int b = getb();
        if (b == '[' || b == 'O') {
          int prm[4] = { 0, 0, 0, 0 }, np = 0, f;
          for (;;) { f = getb(); if (f >= '0' && f <= '9') prm[np < 4 ? np : 3] = prm[np < 4 ? np : 3] * 10 + (f - '0'); else if (f == ';') np++; else break; }
          int mod = np ? prm[1] : 0;
          switch (f) {
            case 'A': key = 'U'; break; case 'B': key = 'D'; break;
            case 'C': key = mod >= 5 ? 'r' : 'R'; break; case 'D': key = mod >= 5 ? 'l' : 'L'; break;
            case 'H': key = 'H'; break; case 'F': key = 'E'; break;
            case '~': key = prm[0] == 3 ? 'X' : (prm[0] == 1 || prm[0] == 7) ? 'H' : (prm[0] == 4 || prm[0] == 8) ? 'E' : 0; break;
          }
        } else if (b == 'b') key = 'l'; else if (b == 'f') key = 'r';
      }
      if (key == 'U' || key == 'D') {
        if (key == 'U' && hi > 0) { if (hi == nhist) { free(saved); saved = strdup(lb); } hi--; lb_set(hist[hi], strlen(hist[hi])); }
        else if (key == 'D' && hi < nhist) { hi++; if (hi == nhist) lb_set(saved ? saved : "", saved ? strlen(saved) : 0); else lb_set(hist[hi], strlen(hist[hi])); }
        redraw();
      } else if (key == 'L') { lpos = prev_cp(lpos); redraw(); }
      else if (key == 'R') { lpos = next_cp(lpos); redraw(); }
      else if (key == 'H') { lpos = 0; redraw(); }
      else if (key == 'E') { lpos = llen; redraw(); }
      else if (key == 'X') { lb_del(lpos, next_cp(lpos)); redraw(); }
      else if (key == 'l') { lpos = word_left(lpos); redraw(); }
      else if (key == 'r') { lpos = word_right(lpos); redraw(); }
      continue;
    }
    if (c < 32) continue; /* other control keys: ignored */
    char ch = (char)c;
    int cols = cols_now(), total = prompt_w + cpcount(lb, llen);
    lb_insert(&ch, 1);
    if (lpos == llen && (c < 0x80) && (total + 1) % cols != 0) put(&ch, 1); /* typing at the end: no redraw */
    else redraw();
  }
  ink_tty_set(0, orig);
  free(saved);
  if (result == 3) { puts_("^C\r\n"); PyGILState_STATE g = PyGILState_Ensure(); PyErr_SetNone(PyExc_KeyboardInterrupt); PyGILState_Release(g); return NULL; }
  puts_("\r\n");
  char *line = PyMem_RawMalloc(llen + 2);
  if (!line) return NULL;
  if (result == 2 && llen == 0) { line[0] = 0; return line; } /* EOF */
  memcpy(line, lb, llen); line[llen] = '\n'; line[llen + 1] = 0;
  if (auto_history && llen) hist_add(lb);
  return line;
}

/* ---- the Python module ---- */
static PyObject *m_nop(PyObject *s, PyObject *a) { (void)s; (void)a; Py_RETURN_NONE; }
static PyObject *m_add_history(PyObject *s, PyObject *a) { const char *l; (void)s; if (!PyArg_ParseTuple(a, "s", &l)) return NULL; hist_add(l); Py_RETURN_NONE; }
static PyObject *m_clear_history(PyObject *s, PyObject *a) { (void)s; (void)a; for (int i = 0; i < nhist; i++) free(hist[i]); nhist = 0; Py_RETURN_NONE; }
static PyObject *m_cur_len(PyObject *s, PyObject *a) { (void)s; (void)a; return PyLong_FromLong(nhist); }
static PyObject *m_get_hist_len(PyObject *s, PyObject *a) { (void)s; (void)a; return PyLong_FromLong(histmax); }
static PyObject *m_set_hist_len(PyObject *s, PyObject *a) { int n; (void)s; if (!PyArg_ParseTuple(a, "i", &n)) return NULL; histmax = n; Py_RETURN_NONE; }
static PyObject *m_get_item(PyObject *s, PyObject *a) { int i; (void)s; if (!PyArg_ParseTuple(a, "i", &i)) return NULL; if (i < 1 || i > nhist) Py_RETURN_NONE; return PyUnicode_FromString(hist[i - 1]); }
static PyObject *m_remove_item(PyObject *s, PyObject *a) {
  int i; (void)s; if (!PyArg_ParseTuple(a, "i", &i)) return NULL;
  if (i < 0 || i >= nhist) { PyErr_Format(PyExc_ValueError, "No history item at position %d", i); return NULL; }
  free(hist[i]); memmove(hist + i, hist + i + 1, (nhist - i - 1) * sizeof *hist); nhist--; Py_RETURN_NONE;
}
static PyObject *m_replace_item(PyObject *s, PyObject *a) {
  int i; const char *l; (void)s; if (!PyArg_ParseTuple(a, "is", &i, &l)) return NULL;
  if (i < 0 || i >= nhist) { PyErr_Format(PyExc_ValueError, "No history item at position %d", i); return NULL; }
  free(hist[i]); hist[i] = strdup(l); Py_RETURN_NONE;
}
static PyObject *m_read_hist(PyObject *s, PyObject *a) {
  PyObject *fn = Py_None; (void)s; if (!PyArg_ParseTuple(a, "|O", &fn)) return NULL;
  PyObject *path = fn == Py_None ? PyUnicode_FromString(".history") : PyOS_FSPath(fn); if (!path) return NULL;
  FILE *f = fopen(PyUnicode_AsUTF8(path), "r");
  if (!f) { PyErr_SetFromErrnoWithFilenameObject(PyExc_OSError, path); Py_DECREF(path); return NULL; }
  Py_DECREF(path);
  char *ln = NULL; size_t cap = 0; ssize_t n;
  while ((n = getline(&ln, &cap, f)) >= 0) { while (n && (ln[n - 1] == '\n' || ln[n - 1] == '\r')) ln[--n] = 0; hist_add(ln); }
  free(ln); fclose(f); Py_RETURN_NONE;
}
static PyObject *write_hist(PyObject *fn, int from, const char *mode) {
  PyObject *path = fn == Py_None ? PyUnicode_FromString(".history") : PyOS_FSPath(fn); if (!path) return NULL;
  FILE *f = fopen(PyUnicode_AsUTF8(path), mode);
  if (!f) { PyErr_SetFromErrnoWithFilenameObject(PyExc_OSError, path); Py_DECREF(path); return NULL; }
  Py_DECREF(path);
  int a = from; if (histmax >= 0 && nhist - a > histmax) a = nhist - histmax; if (a < 0) a = 0;
  for (int i = a; i < nhist; i++) fprintf(f, "%s\n", hist[i]);
  fclose(f); Py_RETURN_NONE;
}
static PyObject *m_write_hist(PyObject *s, PyObject *a) { PyObject *fn = Py_None; (void)s; if (!PyArg_ParseTuple(a, "|O", &fn)) return NULL; return write_hist(fn, 0, "w"); }
static PyObject *m_append_hist(PyObject *s, PyObject *a) { int n; PyObject *fn = Py_None; (void)s; if (!PyArg_ParseTuple(a, "i|O", &n, &fn)) return NULL; return write_hist(fn, nhist > n ? nhist - n : 0, "a"); }
static PyObject *m_set_completer(PyObject *s, PyObject *a) {
  PyObject *f = Py_None; (void)s; if (!PyArg_ParseTuple(a, "|O", &f)) return NULL;
  Py_XDECREF(completer); completer = NULL; if (f != Py_None) { Py_INCREF(f); completer = f; } Py_RETURN_NONE;
}
static PyObject *m_get_completer(PyObject *s, PyObject *a) { (void)s; (void)a; if (!completer) Py_RETURN_NONE; Py_INCREF(completer); return completer; }
static PyObject *m_set_delims(PyObject *s, PyObject *a) { const char *d; (void)s; if (!PyArg_ParseTuple(a, "s", &d)) return NULL; free(delims); delims = strdup(d); Py_RETURN_NONE; }
static PyObject *m_get_delims(PyObject *s, PyObject *a) { (void)s; (void)a; return PyUnicode_FromString(delims); }
static PyObject *m_get_buf(PyObject *s, PyObject *a) { (void)s; (void)a; return PyUnicode_FromStringAndSize(lb ? lb : "", llen); }
static PyObject *m_insert(PyObject *s, PyObject *a) { const char *t; (void)s; if (!PyArg_ParseTuple(a, "s", &t)) return NULL; if (!lb) lb_set("", 0); lb_insert(t, strlen(t)); Py_RETURN_NONE; }
static PyObject *m_begidx(PyObject *s, PyObject *a) { (void)s; (void)a; return PyLong_FromLong(lbeg); }
static PyObject *m_endidx(PyObject *s, PyObject *a) { (void)s; (void)a; return PyLong_FromLong(lend); }
static PyObject *m_set_auto(PyObject *s, PyObject *a) { int v; (void)s; if (!PyArg_ParseTuple(a, "p", &v)) return NULL; auto_history = v; Py_RETURN_NONE; }
static PyObject *m_ctype(PyObject *s, PyObject *a) { (void)s; (void)a; return PyLong_FromLong(9); }

static PyMethodDef methods[] = {
  { "parse_and_bind", m_nop, METH_VARARGS, "No-op: the keys are fixed." },
  { "read_init_file", m_nop, METH_VARARGS, "No-op." },
  { "set_startup_hook", m_nop, METH_VARARGS, "No-op." },
  { "set_pre_input_hook", m_nop, METH_VARARGS, "No-op." },
  { "set_completion_display_matches_hook", m_nop, METH_VARARGS, "No-op." },
  { "redisplay", m_nop, METH_NOARGS, "No-op: the line is redrawn after a completion." },
  { "add_history", m_add_history, METH_VARARGS, "Add a line to the history." },
  { "clear_history", m_clear_history, METH_NOARGS, "Clear the history." },
  { "get_current_history_length", m_cur_len, METH_NOARGS, "Number of history items." },
  { "get_history_length", m_get_hist_len, METH_NOARGS, "Maximum history length (-1: unlimited)." },
  { "set_history_length", m_set_hist_len, METH_VARARGS, "Set the maximum history length." },
  { "get_history_item", m_get_item, METH_VARARGS, "History item by number (1-based)." },
  { "remove_history_item", m_remove_item, METH_VARARGS, "Remove a history item (0-based)." },
  { "replace_history_item", m_replace_item, METH_VARARGS, "Replace a history item (0-based)." },
  { "read_history_file", m_read_hist, METH_VARARGS, "Load the history from a file." },
  { "write_history_file", m_write_hist, METH_VARARGS, "Save the history to a file." },
  { "append_history_file", m_append_hist, METH_VARARGS, "Append the last N items to a file." },
  { "set_completer", m_set_completer, METH_VARARGS, "Set the completion function." },
  { "get_completer", m_get_completer, METH_NOARGS, "The completion function." },
  { "set_completer_delims", m_set_delims, METH_VARARGS, "Set the word delimiters." },
  { "get_completer_delims", m_get_delims, METH_NOARGS, "The word delimiters." },
  { "get_line_buffer", m_get_buf, METH_NOARGS, "The line being edited." },
  { "insert_text", m_insert, METH_VARARGS, "Insert text at the cursor." },
  { "get_begidx", m_begidx, METH_NOARGS, "Start of the word being completed." },
  { "get_endidx", m_endidx, METH_NOARGS, "End of the word being completed." },
  { "set_auto_history", m_set_auto, METH_VARARGS, "Add lines to the history automatically (default) or not." },
  { "get_completion_type", m_ctype, METH_NOARGS, "Completion type." },
  { NULL, NULL, 0, NULL }
};
static struct PyModuleDef moddef = { PyModuleDef_HEAD_INIT, "readline",
  "Line editing and history for the interactive prompt (InkShell's own module: raw terminal through the host channel, no GNU readline or libedit).",
  -1, methods, NULL, NULL, NULL, NULL };

PyMODINIT_FUNC PyInit_readline(void) {
  if (!delims) delims = strdup(" \t\n`~!@#$%^&*()-=+[{]}\\|;:'\",<>/?");
  PyObject *m = PyModule_Create(&moddef);
  if (!m) return NULL;
  PyModule_AddStringConstant(m, "_READLINE_LIBRARY_VERSION", "InkShell 1");
  PyModule_AddIntConstant(m, "_READLINE_VERSION", 0x0100);
  PyOS_ReadlineFunctionPointer = ink_readline;
  return m;
}
