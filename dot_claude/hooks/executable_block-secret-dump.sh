#!/bin/sh
# PreToolUse hook (Bash): blocks commands that commonly dump secrets into transcripts
# (bare env/printenv, docker compose config, reading .env files directly, or unredacted
# cat/systemctl cat of systemd .service units that may carry inline Environment= keys).
# Exit 2 blocks the call; stderr is shown to the model.
cmd=$(jq -r '.tool_input.command // empty')
[ -n "$cmd" ] || exit 0

# 1. Bare env / printenv / docker compose config
if printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])(printenv|docker[[:space:]]+compose[[:space:]]+config)([[:space:]|;&]|$)|(^|[;&|])[[:space:]]*env([[:space:]]*$|[[:space:]]*[|;&])'; then
	echo "Blocked: do not dump process environment or docker compose config into transcripts (infisical skill rule 6)." >&2
	exit 2
fi

# 2. Direct read of .env / *.env files (cat/head/tail/less/more/sed/awk printing them)
if printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])(cat|head|tail|less|more|bat|nl)([[:space:]]+-[^[:space:]]+)*[[:space:]]+[^|;&]*(\.env(\.[[:alnum:]_-]+)?|/[[:alnum:]_.-]+\.env)([[:space:]"\x27|;&]|$)'; then
	echo "Blocked: never read a .env file directly into stdout (infisical skill rule 6). Use infisical run or list-secret-names.sh instead." >&2
	exit 2
fi

# 3. Direct unredacted read of systemd .service unit files (cat / systemctl cat)
if printf '%s' "$cmd" | grep -Eq '(^|[;&|[:space:]])(systemctl[[:space:]]+([^|;&]*[[:space:]])?cat[[:space:]]+|(cat|head|tail|less|more|nl)([[:space:]]+-[^[:space:]]+)*[[:space:]]+[^|;&]*\.service([[:space:]"\x27|;&]|$))'; then
	# Allow only if explicitly redacting/excluding secret env lines in the pipeline
	if ! printf '%s' "$cmd" | grep -Eiq 'grep[[:space:]]+-[a-z]*v[^|;&]*(KEY|SECRET|TOKEN|PASS|Environment)|sed[[:space:]]+[^|;&]*(KEY|SECRET|TOKEN|PASS|REDACTED)'; then
		echo "Blocked: systemd .service units can contain inline Environment= secrets (e.g. MAGPIE_WEB_KEY). Filter them out (e.g. | grep -Ev \"KEY|SECRET|TOKEN|PASS\") before printing." >&2
		exit 2
	fi
fi

exit 0
