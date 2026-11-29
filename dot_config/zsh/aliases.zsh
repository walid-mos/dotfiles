# Alias — aucun ne remplace une commande existante (ls, cat, cd restent intacts).
# Navigation : `z <dossier>` et `zi` viennent de zoxide (40-tools.zsh).

# --- Fichiers (eza, icônes Nerd Font + statut git)
alias ll='eza -l --icons=always --git --group-directories-first --time-style=relative'
alias la='ll -a'
alias lt='eza --tree --level=2 --icons=always --git-ignore'

# --- Outils
alias lg='lazygit'
alias ff='fastfetch'
alias magpie-web='_open_magpie_web'

_open_magpie_web() {
  setopt localoptions pipefail
  command -v osascript >/dev/null || { print -u2 'magpie-web requires macOS.'; return 1; }

  local browser_script
  browser_script=$(ssh magpie 'runuser -u magpie -- env XDG_RUNTIME_DIR=/run/user/1000 /home/magpie/.local/bin/magpie daemon status' |
    sed -nE 's|.*http://127\.0\.0\.1:3430/(\?k=[[:alnum:]_%+=.-]+)[[:space:]]*$|open location "https://magpie.tail4df91e.ts.net:8443/\1"|p') || return
  [[ -n $browser_script ]] || { print -u2 'Magpie did not return a dashboard sign-in link.'; return 1; }
  print -r -- "$browser_script" | osascript
}

# --- Shell
# szsh : efface l'écran et relance un zsh de login tout neuf (config rechargée, fastfetch compris)
szsh() { clear; exec zsh -l }
