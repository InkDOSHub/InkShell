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
