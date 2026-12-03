# InkSoC terminal: the guide replaces the shell's built-in help; colors in ls and the prompt
alias help=inksoc-help
alias ls='ls --color=auto'
if [ "$(id -u)" -eq 0 ]; then PS1='\[\033[1;31m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]# '
else PS1='\[\033[1;32m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]$ '; fi
# WebAssembly python3: urllib http/https through the network helper (/etc/inksoc/python)
case ":$PYTHONPATH:" in *:/etc/inksoc/python:*) ;; *) export PYTHONPATH="/etc/inksoc/python${PYTHONPATH:+:$PYTHONPATH}" ;; esac
# Session snapshot (S1): the shell comes back in the directory it was in before a reload, and keeps its history.
# The directory is written by cd (not at every prompt: no disk write for ordinary commands) to ~/.inksoc-cwd on the saved disk.
case $- in *i*)
  HISTFILE="${HOME:-/root}/.ash_history"; HISTSIZE=500; export HISTFILE HISTSIZE
  if [ "$PWD" = "${HOME:-/root}" ] && [ -r "$HISTFILE.cwd" ]; then
    IFS= read -r INKSOC_D < "$HISTFILE.cwd" 2>/dev/null
    [ -n "$INKSOC_D" ] && [ -d "$INKSOC_D" ] && command cd "$INKSOC_D" 2>/dev/null
    unset INKSOC_D
  fi
  cd() { command cd "$@" && { printf '%s\n' "$PWD" > "${HISTFILE}.cwd"; } 2>/dev/null; }
esac
