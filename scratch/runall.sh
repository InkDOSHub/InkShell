#!/bin/sh
# $1 = repo dir, $2 = browser, $3 = log
cd $1
[ "$2" = webkit ] && export PLAYWRIGHT_BROWSERS_PATH=/tmp/claude-0/s/811604267302/scratchpad/pwwk/b
GATE=socketpair_stream,socketpair_dgram,socketpair_seqpacket,unix_bind_connect,unix_abstract,scm_rights,unix_thread_wait,unix_names_opts,kill_handler,sigchld,kill_child,tgkill_thread,pid_real,default_action,sigmask_pending,async_compute,eintr_read,sa_restart_read,sigchld_siginfo,sigtimedwait \
PW=/opt/node22/lib/node_modules/playwright BROWSER=$2 ONLY=x86run MEM4G=0 X86_BB=/tmp/claude-0/s/811604267302/scratchpad/bb/busybox \
timeout 2400 node x86jit/tests/procipc-page.mjs > $3 2>&1
echo rc=$? >> $3
