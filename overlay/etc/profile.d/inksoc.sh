# InkSoC terminal: the guide replaces the shell's built-in help; colors in ls and the prompt
alias help=inksoc-help
alias ls='ls --color=auto'
if [ "$(id -u)" -eq 0 ]; then PS1='\[\033[1;31m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]# '
else PS1='\[\033[1;32m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]$ '; fi
# WebAssembly python3: urllib http/https through the network helper (/etc/inksoc/python)
case ":$PYTHONPATH:" in *:/etc/inksoc/python:*) ;; *) export PYTHONPATH="/etc/inksoc/python${PYTHONPATH:+:$PYTHONPATH}" ;; esac
# FILES-UI: inkmenu (Hub inkmedia.py) saves its results in ~/Output, the folder the "files" key opens
export INK_OUT="$HOME/Output"
export PIP_ROOT_USER_ACTION=ignore # the console is root: no pip warning about it
