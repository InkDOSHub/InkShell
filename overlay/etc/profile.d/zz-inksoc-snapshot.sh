# CWD-SNAP: sourced last by /etc/profile. Goes back to the folder the prompt saved in ~/.inkcwd (see inksoc.sh), only from the home
# folder and only if the folder still exists (a deleted one: stay in ~). The shell's own start file ($ENV) may run after the profile
# and move to $HOME, so $ENV is chained to a file of ours that repeats the restore (a no-op when already there).
case $- in *i*)
  if [ "$PWD" = "${HOME:-/root}" ] && [ -r "$HOME/.inkcwd" ]; then
    IFS= read -r INKSOC_D < "$HOME/.inkcwd" 2>/dev/null
    [ -n "$INKSOC_D" ] && [ -d "$INKSOC_D" ] && command cd "$INKSOC_D" 2>/dev/null
    unset INKSOC_D
  fi
  if [ "$ENV" != /etc/inksoc/snapshot-env ]; then INKSOC_ENV0=$ENV; ENV=/etc/inksoc/snapshot-env; export ENV INKSOC_ENV0; fi
esac
