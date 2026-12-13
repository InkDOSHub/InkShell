#!/bin/sh
# seccheck: a read-only security check of the Linux inside InkShell (it changes nothing; it works in other Alpine/Linux shells too).
#   InkShell:  curl -sLo seccheck https://raw.githubusercontent.com/InkDOSHub/InkShell/main/bench/seccheck.sh; sh seccheck
# Each line: OK (as expected), WARN (look at it), INFO (for the record). The last block (=== SUMMARY ===) is the one to paste.
# What it can and cannot prove: it checks this Linux for open doors (servers, extra accounts, startup hooks, changed programs).
# It cannot check the web page itself: that is docs/SECURITY.md (code review) and the page's open source.
ok=0; warn=0
OK() { ok=$((ok + 1)); printf 'OK    %s\n' "$*"; }
WARN() { warn=$((warn + 1)); printf 'WARN  %s\n' "$*"; }
INFO() { printf 'INFO  %s\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }
echo "seccheck v1 on $(uname -sm 2>/dev/null), user $(id -un 2>/dev/null)"

# 1. programs listening for connections. In InkShell nothing outside the tab can reach them (no incoming connections), but an
#    unexpected listener means something was started that you did not start.
if have netstat; then
  l=$(netstat -tln 2>/dev/null | awk 'NR > 2 { print $4 }' | sort -u)
  known=; [ -d /usr/lib/inksoc ] && printf '%s\n' "$l" | grep -qx '127.0.0.1:9417' && known=1 # InkShell's own network helper (inksoc-net) for WebAssembly programs, local only
  l=$(printf '%s\n' "$l" | grep -vx '127.0.0.1:9417' | grep . | tr '\n' ' ')
  [ -n "$known" ] && OK "InkShell's network helper for WebAssembly programs listens on 127.0.0.1:9417 only (expected)"
  if [ -z "$l" ]; then OK "no other program is listening for TCP connections"; else WARN "programs listening on: $l(did you start them? netstat -tlnp shows which)"; fi
else INFO "netstat missing: listeners not checked"; fi

# 2. open outgoing connections right now
if have netstat; then
  c=$(netstat -tn 2>/dev/null | awk '$6 == "ESTABLISHED" { print $5 }' | sort -u | tr '\n' ' ')
  if [ -z "$c" ]; then OK "no open outgoing TCP connection"; else INFO "open connections to: $c(an apk, curl or git you ran?)"; fi
fi

# 3. accounts: who can log in, and with which password
if [ -r /etc/shadow ]; then
  e=$(awk -F: '$2 == "" { print $1 }' /etc/shadow | tr '\n' ' ')
  s=$(awk -F: '$2 !~ /^[!*]/ && $2 != "" { print $1 }' /etc/shadow | tr '\n' ' ')
  [ -z "$e" ] && OK "no account with an empty password" || WARN "accounts with an EMPTY password: $e"
  INFO "accounts with a password set: ${s:-none} (InkShell: root has no password on purpose; the browser tab is the boundary)"
fi
u0=$(awk -F: '$3 == 0 && $1 != "root" { print $1 }' /etc/passwd 2>/dev/null | tr '\n' ' ')
[ -z "$u0" ] && OK "root is the only account with id 0" || WARN "other accounts with root's id 0: $u0"

# 4. remote login keys and startup hooks (where a backdoor would hide)
k=$(ls /root/.ssh/authorized_keys /home/*/.ssh/authorized_keys 2>/dev/null | tr '\n' ' ')
[ -z "$k" ] && OK "no SSH authorized_keys file" || WARN "SSH keys allowed to log in: $k"
cr=$(ls /etc/crontabs/* /var/spool/cron/crontabs/* 2>/dev/null | while read -r f; do grep -qv '^[[:space:]]*\(#\|$\)' "$f" 2>/dev/null && echo "$f"; done | tr '\n' ' ')
[ -z "$cr" ] && OK "no cron jobs" || INFO "cron files with jobs: $cr(Alpine's default root crontab only runs /etc/periodic)"
[ -s /etc/ld.so.preload ] && WARN "/etc/ld.so.preload is not empty: $(head -c 120 /etc/ld.so.preload)" || OK "no /etc/ld.so.preload (no library forced into every program)"
[ -n "$LD_PRELOAD" ] && WARN "LD_PRELOAD is set: $LD_PRELOAD" || OK "LD_PRELOAD not set"

# 5. setuid programs (they run as root for any user)
if have find; then
  sx=$(find / -xdev -perm -4000 -type f 2>/dev/null | tr '\n' ' ')
  INFO "setuid programs: ${sx:-none} (Alpine: none by default; InkShell adds sudo's helper only if you install it)"
fi

# 6. PATH: a folder anyone can write to in PATH lets one user plant programs for another
for d in $(echo "$PATH" | tr ':' ' '); do
  [ -d "$d" ] || continue
  if [ -n "$(find "$d" -maxdepth 0 -perm -0002 2>/dev/null)" ]; then WARN "PATH folder writable by everyone: $d"; fi
done
OK "PATH checked: $PATH"

# 7. the WebAssembly programs installed with apk add: each file against the checksum the catalog gave at install time
DB=/var/lib/inksoc-wasm
if [ -d "$DB" ]; then
  n=0; bad=""; stale=""
  for e in "$DB"/*; do
    [ -f "$e" ] || continue
    name=${e##*/}; case $name in .*|*.made) continue ;; esac
    sum=$(sed -n 1p "$e"); f=$(sed -n 2p "$e")
    [ -n "$sum" ] && [ -f "$f" ] || continue
    n=$((n + 1))
    if grep -q 'inksoc.mirror' "$f" 2>/dev/null && [ "$(wc -c < "$f")" -lt 400 ]; then
      got=$(LC_ALL=C sed -n 's/.*inksoc\.mirror\([0-9a-f]\{64\}\).*/\1/p' "$f" | head -n 1) # a small stub: the page checks the real module against this sum
    else got=$(sha256sum "$f" 2>/dev/null | cut -d' ' -f1); fi
    [ "$got" = "$sum" ] || bad="$bad $name"
    cat_sum=$(awk -F '\t' -v n="$name" '$1 == n { print $3; exit }' /etc/inksoc/wasm-catalog /etc/inksoc/wasm-catalog.local 2>/dev/null)
    [ -n "$cat_sum" ] && [ "$cat_sum" != "$sum" ] && stale="$stale $name"
  done
  [ -z "$bad" ] && OK "$n WebAssembly programs match the checksum they were installed with" || WARN "changed after install (not the catalog's file):$bad"
  [ -n "$stale" ] && INFO "older builds than today's catalog (normal until the background refresh):$stale"
else INFO "no WebAssembly catalog here (not InkShell)"; fi

# 8. Alpine packages: files changed since install (apk audit)
if [ -x /sbin/apk ]; then
  a=$(/sbin/apk audit --system 2>/dev/null | grep -v '^[AU] ' | head -n 20)
  [ -z "$a" ] && OK "apk audit: no system file of an Alpine package changed" || INFO "apk audit (changed package files; InkShell's own setup changes a few, listed here):
$(printf '%s\n' "$a" | sed 's/^/        /')"
fi

# 9. processes: everything running now
if have ps; then INFO "processes running: $(ps -o comm 2>/dev/null | awk 'NR > 1' | sort | uniq -c | awk '{ printf "%s%s ", $2, ($1 > 1 ? "x" $1 : "") }')"; fi

# 10. the network path (InkShell): which relay carries this Linux's internet
[ -r /etc/resolv.conf ] && INFO "DNS: $(grep -m 2 nameserver /etc/resolv.conf | awk '{ print $2 }' | tr '\n' ' ')"
[ -d /usr/lib/inksoc ] && INFO "InkShell: internet goes through a Wisp relay (see the page's Settings); HTTPS stays encrypted end to end, the relay sees only host names and amounts"

echo "=== SUMMARY ==="
echo "SECCHECK v1 $(uname -m 2>/dev/null): ${warn} WARN, ${ok} OK$([ "$warn" = 0 ] && echo ' (nothing to look at)')"
