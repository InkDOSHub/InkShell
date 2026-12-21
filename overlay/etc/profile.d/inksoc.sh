# CWD-SNAP: the prompt itself saves the folder (ash expands $(...) in PS1 at every prompt, builtins only, writes only when it changed;
# a cd wrapper function was not active in the interactive shell, S1-snap #280). It prints nothing. Restore: zz-inksoc-snapshot.sh.
# InkSoC terminal: the guide replaces the shell's built-in help; colors in ls and the prompt
alias help=inksoc-help
alias ls='ls --color=auto'
if [ "$(id -u)" -eq 0 ]; then PS1='$({ read -r _d < "$HOME/.inkcwd"; [ "$_d" = "$PWD" ] || echo "$PWD" > "$HOME/.inkcwd"; } 2>/dev/null)\[\033[1;31m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]# '
else PS1='$({ read -r _d < "$HOME/.inkcwd"; [ "$_d" = "$PWD" ] || echo "$PWD" > "$HOME/.inkcwd"; } 2>/dev/null)\[\033[1;32m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]$ '; fi
# WebAssembly python3: urllib http/https through the network helper (/etc/inksoc/python)
case ":$PYTHONPATH:" in *:/etc/inksoc/python:*) ;; *) export PYTHONPATH="/etc/inksoc/python${PYTHONPATH:+:$PYTHONPATH}" ;; esac
# FILES-UI: inkmenu (Hub inkmedia.py) saves its results in ~/Output, the folder the "files" key opens
export INK_OUT="$HOME/Output"
export COLORTERM=truecolor # REACH F5: the terminal (xterm.js) draws 24-bit colors; tools that check it (bat, delta, vim termguicolors...) use them
export PIP_ROOT_USER_ACTION=ignore # the console is root: no pip warning about it
# VK-MEMCMP (21/12): musl's memcmp is a byte loop (~8 guest instructions per byte under the engine's JIT); the Vulkan
# driver compares whole mapped buffers with it at every flush (GZDoom: 72 MB per frame, 0.6-0.9 s). libkwfast.so
# (tools/kwfast) compares 8 bytes per step: that flush went to 0.03-0.2 s in CI. It only replaces memcmp/bcmp.
case ":$LD_PRELOAD:" in *:/usr/lib/inksoc/libkwfast.so:*) ;; *) [ -r /usr/lib/inksoc/libkwfast.so ] && export LD_PRELOAD="/usr/lib/inksoc/libkwfast.so${LD_PRELOAD:+:$LD_PRELOAD}" ;; esac
# Session snapshot: command history survives a reload
case $- in *i*) HISTFILE="${HOME:-/root}/.ash_history"; HISTSIZE=500; export HISTFILE HISTSIZE ;; esac
# TZ (owner 10/12): local time from the browser (kw.tzname / kw.tz on the kernel command line, set by unkernel.js)
if [ -z "$TZ" ] && [ -r /proc/cmdline ]; then
  for _a in $(cat /proc/cmdline); do case $_a in kw.tz=*) _tz=${_a#kw.tz=} ;; kw.tzname=*) _tzn=${_a#kw.tzname=} ;; esac; done
  if [ -n "$_tzn" ] && [ -f "/usr/share/zoneinfo/$_tzn" ]; then export TZ="$_tzn"; elif [ -n "$_tz" ]; then export TZ="$_tz"; fi
  unset _a _tz _tzn
fi
# ROOM-AUTO: the next step of "roomtest --auto" after a reload or a closed tab (nothing happens without ~/.roomauto)
case $- in *i*) [ -f "${HOME:-/root}/.roomauto" ] && [ -x /usr/local/bin/roomtest ] && /usr/local/bin/roomtest --next ;; esac
# COMPAT-FIX (macOS habits, 19/12): the BSD forms a Mac user types, in the interactive shell only (scripts keep the Linux tools as they are)
sed() { # sed -i '' ... / sed -i .bak ... (BSD: the suffix is its own word)
  if [ "$1" = -i ] && [ $# -ge 3 ]; then case $2 in '') shift 2; command sed -i "$@"; return ;; .[A-Za-z0-9_~]*) _s=$2; shift 2; command sed "-i$_s" "$@"; return ;; esac; fi
  command sed "$@"
}
stat() { # stat -f FORMAT (BSD) -> stat -c FORMAT; stat -x -> stat
  if [ "$1" = -x ]; then shift; command stat "$@"; return; fi
  if [ "$1" = -f ] && [ $# -ge 3 ]; then case $2 in *%*)
    _f=$(printf %s "$2" | command sed 's/%z/%s/g; s/%N/%n/g; s/%Sp/%A/g; s/%Lp/%a/g; s/%p/%f/g; s/%Su/%U/g; s/%Sg/%G/g; s/%l/%h/g; s/%m/%Y/g; s/%c/%Z/g; s/%a/%X/g; s/%HT/%F/g')
    shift 2; command stat -c "$_f" "$@"; return ;; esac; fi
  command stat "$@"
}
date() { # date -v+1d -v-2H ... (BSD adjust): y, m, w, d, H, M, S
  case $1 in -v*) ;; *) command date "$@"; return ;; esac
  _e=$(command date +%s)
  while case $1 in -v) [ $# -ge 2 ] && { _v=$2; shift 2; } ;; -v*) _v=${1#-v}; shift ;; *) false ;; esac; do
    case $_v in [+-][0-9]*[ymwdHMS]) ;; *) echo "date -v$_v: only +N or -N with y m w d H M S here" >&2; return 1 ;; esac
    _n=${_v%?}; _u=${_v#"$_n"}; _n=${_n#+}
    case $_u in
      S) _e=$((_e + _n)) ;; M) _e=$((_e + _n * 60)) ;; H) _e=$((_e + _n * 3600)) ;; d) _e=$((_e + _n * 86400)) ;; w) _e=$((_e + _n * 604800)) ;;
      m|y) _t=$(command date -d "@$_e" '+%Y %m %d %H:%M:%S')
        _Y=${_t%% *}; _t=${_t#* }; _m=${_t%% *}; _t=${_t#* }; _d=${_t%% *}; _h=${_t#* }; _m=${_m#0}
        if [ $_u = y ]; then _Y=$((_Y + _n)); else _m=$((_m - 1 + _n)); _Y=$((_Y + (_m < 0 ? (_m - 11) / 12 : _m / 12))); _m=$((_m % 12)); [ $_m -lt 0 ] && _m=$((_m + 12)); _m=$((_m + 1)); fi; _m=$(printf %02d "$_m")
        _e=$(command date -d "$_Y-$_m-$_d $_h" +%s 2>/dev/null) || { echo "date: no such day ($_Y-$_m-$_d)" >&2; return 1; } ;;
    esac
  done
  command date -d "@$_e" "$@"
}
top() { # top -l N (BSD samples) -> top -b -n N; -o KEY (BSD sort) ignored
  case $1 in -l) [ $# -ge 2 ] && { _n=$2; shift 2; while [ "$1" = -o ]; do shift 2; done; command top -b -n "$_n" "$@"; return; } ;; esac
  command top "$@"
}
