#!/bin/bash
SP=/tmp/claude-0/s/811604267302/scratchpad
export TESTS=pid_real
$SP/xe-run.sh /home/user/InkShell-xe chromium xe-s-after-chr1.log
$SP/xe-run.sh $SP/xe-base chromium xe-s-before-chr1.log
$SP/xe-run.sh $SP/xe-base chromium xe-s-before-chr2.log
$SP/xe-run.sh /home/user/InkShell-xe chromium xe-s-after-chr2.log
$SP/xe-run.sh $SP/xe-base webkit xe-s-before-wk1.log
$SP/xe-run.sh /home/user/InkShell-xe webkit xe-s-after-wk1.log
