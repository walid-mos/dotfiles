# At a prompt, pi runs locally by default. Use `pi --vm` or `pi --vm=<domain>` for a pool worker.
# Programs starting pi through `zsh -lic` and machines without vmfactory get the Pi executable directly.
if [[ -z $ZSH_EXECUTION_STRING ]] && (( $+commands[vmfactory] )); then
  pi() { vmfactory pi "$@" }
fi
