# pi typed at a prompt runs on this machine or on a pool worker, as `vmfactory pi` decides (`vmfactory help pi`);
# `pi -l` keeps it here. A program starting pi through a shell (`zsh -lic`, as Herdr does) and a machine without
# vmfactory get plain pi.
if [[ -z $ZSH_EXECUTION_STRING ]] && (( $+commands[vmfactory] )); then
  pi() { vmfactory pi "$@" }
fi
