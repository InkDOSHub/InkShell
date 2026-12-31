#!/bin/bash
SP=/tmp/claude-0/s/811604267302/scratchpad
export GATE=socketpair_stream,socketpair_dgram,socketpair_seqpacket,unix_bind_connect,unix_abstract,scm_rights,unix_thread_wait,unix_names_opts,kill_handler,sigchld,kill_child,tgkill_thread,pid_real,default_action,sigmask_pending,async_compute,eintr_read,sa_restart_read,sigchld_siginfo,sigtimedwait
$SP/xe-run.sh /home/user/InkShell-xe chromium xe-after-chr.log
$SP/xe-run.sh $SP/xe-base chromium xe-before-chr.log
$SP/xe-run.sh /home/user/InkShell-xe webkit xe-after-wk.log
$SP/xe-run.sh $SP/xe-base webkit xe-before-wk.log
