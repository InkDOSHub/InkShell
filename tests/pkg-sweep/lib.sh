# Item PKG-SWEEP: helpers for the commands of packages.txt (sourced by sweep.sh, runs in /tmp/t)
up() { u=0; while ! busybox nc -z 127.0.0.1 "$1" 2>/dev/null; do u=$((u + 1)); [ $u -gt 90 ] && { echo "port $1 did not open"; return 1; }; sleep 1; done; }
web() { mkdir -p /tmp/www; echo 'hello web' > /tmp/www/index.html; busybox-extras httpd -p 127.0.0.1:8099 -h /tmp/www; up 8099; }
tty() { script -qec "stty rows 24 cols 80; $1" /dev/null; }
