# Session snapshot (S1): sourced last by /etc/profile. The shell's own start file ($ENV, run after the profile) may move to $HOME,
# so the restore runs from an $ENV file of ours that runs the original one first, then goes back to the directory saved by cd.
case $- in *i*)
  if [ "$ENV" != /etc/inksoc/snapshot-env ]; then INKSOC_ENV0=$ENV; ENV=/etc/inksoc/snapshot-env; export ENV INKSOC_ENV0; fi
esac
