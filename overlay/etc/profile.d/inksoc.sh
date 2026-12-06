# InkSoC terminal: the guide replaces the shell's built-in help; colors in ls and the prompt
alias help=inksoc-help
# item ROOT (owner 6/12): the console runs as root; home stays the image user's folder, where the files of
# earlier versions live (the page's Files window and /data use it too)
if [ "$(id -u)" -eq 0 ] && [ -d /home/user ] && [ "$HOME" = /root ]; then export HOME=/home/user; case "$PWD" in /root|/) cd "$HOME" ;; esac; fi
alias ls='ls --color=auto'
if [ "$(id -u)" -eq 0 ]; then PS1='\[\033[1;31m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]# '
else PS1='\[\033[1;32m\]\u@\h\[\033[0m\]:\[\033[1;34m\]\w\[\033[0m\]$ '; fi
# WebAssembly python3: urllib http/https through the network helper (/etc/inksoc/python)
case ":$PYTHONPATH:" in *:/etc/inksoc/python:*) ;; *) export PYTHONPATH="/etc/inksoc/python${PYTHONPATH:+:$PYTHONPATH}" ;; esac
