#!/usr/bin/env bats
# Tests de `fbx-autoclean` (nettoyage des hôtes fantômes de la box, plan freebox-autoclean §7).
# Sélection : fixtures construites ici, une par branche de la règle, sans recopier le filtre testé.
# Garde-fous : faux `fbx` (FBX_BIN) qui journalise ses appels : on vérifie qu'aucun DELETE n'est parti.
# E2E : la vraie box, en lecture seule (dry-run), comparée aux baux lus à part.
#
# Lancer : bats ~/.config/zsh/tests/fbx-autoclean.bats (sur le LXC ops : sous `infisical run`, voir fbx.bats)

load helpers
AC="${BATS_TEST_DIRNAME}/../bin/fbx-autoclean"
DAY=86400

setup() {
  NOW=$(date +%s); OLD=$(( NOW - 31 * DAY )); RECENT=$(( NOW - 12 * 3600 ))
  T="$BATS_TEST_TMPDIR"
  echo '[{"mac":"AA:AA:AA:AA:AA:01","ip":"192.0.2.10"}]' > "$T/leases.json"
}

host() { # MAC and optional JSON overrides on a never-reachable ghost record
  local changes='{}'
  [ -n "${2-}" ] && changes="$2"
  jq -nc --arg mac "$1" --argjson first "$OLD" --argjson changes "$changes" \
    '{id:("ether-" + ($mac|ascii_downcase)), active:false, reachable:false, persistent:false,
      primary_name:"", first_activity:$first, last_activity:0, last_time_reachable:0,
      l3connectivities:[], l2ident:{id:$mac, type:"mac_address"}} + $changes'
}
sel() { "$AC" --select "$T/hosts.json" "$T/leases.json" "$NOW" ${1:+"$1"}; }
macs() { jq -r '[.[].mac] | sort | join(" ")'; }

@test "selection keeps active, previously reachable, persistent, active-L3 and brand-new hosts" {
  jq -n --argjson active "$(host 00:00:00:00:00:01 '{"active":true}')" \
        --argjson seen_old "$(host 00:00:00:00:00:02 "{\"last_time_reachable\":$OLD}")" \
        --argjson last_act "$(host 00:00:00:00:00:03 "{\"last_activity\":$OLD}")" \
        --argjson persistent "$(host 00:00:00:00:00:04 '{"persistent":true}')" \
        --argjson has_l3 "$(host 00:00:00:00:00:05 '{"l3connectivities":[{"addr":"192.0.2.5","active":false}]}')" \
        --argjson brand_new "$(host 00:00:00:00:00:06 "{\"first_activity\":$RECENT}")" \
        --argjson ghost_zero "$(host 00:00:00:00:00:07)" \
        --argjson ghost_absent "$(host 00:00:00:00:00:08 | jq 'del(.last_time_reachable, .last_activity, .l3connectivities, .first_activity)')" \
        '{pub: [$active,$seen_old,$last_act,$persistent,$has_l3,$brand_new,$ghost_zero,$ghost_absent], wifiguest: []}' > "$T/hosts.json"
  [ "$(sel | macs)" = "00:00:00:00:00:07 00:00:00:00:00:08" ]
}

@test "static leases protect MAC addresses regardless of case" {
  jq -n --argjson leased "$(host aa:aa:aa:aa:aa:01)" --argjson ghost "$(host 00:00:00:00:00:02)" \
    '{pub: [$leased,$ghost], wifiguest: []}' > "$T/hosts.json"
  [ "$(sel | macs)" = "00:00:00:00:00:02" ]
  echo '[{"mac":"aa:aa:aa:aa:aa:01"}]' > "$T/leases.json"
  jq -n --argjson leased "$(host AA:AA:AA:AA:AA:01)" '{pub: [$leased], wifiguest: []}' > "$T/hosts.json"
  [ "$(sel | jq length)" = 0 ]
}

@test "guest Wi-Fi participates in selection" {
  jq -n --argjson ghost "$(host 00:00:00:00:00:07)" '{pub: [], wifiguest: [$ghost]}' > "$T/hosts.json"
  [ "$(sel | jq -r '.[0].iface + " " + .[0].id')" = "wifiguest ether-00:00:00:00:00:07" ]
}

@test "24h grace period keeps newly created entries and selects older ghosts" {
  jq -n --argjson within "$(host 00:00:00:00:00:08 "{\"first_activity\":$(( NOW - 23 * 3600 ))}")" \
        --argjson beyond "$(host 00:00:00:00:00:09 "{\"first_activity\":$(( NOW - 25 * 3600 ))}")" \
        '{pub: [$within,$beyond], wifiguest: []}' > "$T/hosts.json"
  [ "$(sel | macs)" = "00:00:00:00:00:09" ]
}

@test "local MAC addresses are protected" {
  jq -n --argjson local "$(host 00:00:00:00:00:0A)" '{pub: [$local], wifiguest: []}' > "$T/hosts.json"
  echo '["00:00:00:00:00:0a"]' > "$T/self.json"
  [ "$(sel "$T/self.json" | jq length)" = 0 ]
}

# --- guards with a fake fbx binary

fake_fbx() { # $1 = number of ghost hosts, $2 = static lease API response JSON
  cat > "$T/fbx" <<EOF
#!/usr/bin/env bash
echo "\$*" >> "$T/calls"
case "\$1 \$2" in
  "get dhcp/static_lease/") echo '$2' ;;
  "get lan/browser/pub/") jq -nc --argjson n $1 --argjson f $OLD '{success:true, result:[range(\$n) | (if . < 16 then "0" else "" end) + (. | tostring) | {id:("ether-00:00:00:00:01:" + .), active:false, persistent:false, last_time_reachable:0, last_activity:0, first_activity:\$f, primary_name:"", l2ident:{id:("00:00:00:00:01:" + .)}}]}' ;;
  "get lan/browser/wifiguest/") echo '{"success":true,"result":[]}' ;;
  delete*) echo '{"success":true}' ;;
esac
EOF
  chmod +x "$T/fbx"; export FBX_BIN="$T/fbx"
}
LEASES='{"success":true,"result":[{"mac":"AA:AA:AA:AA:AA:01"}]}'

@test "apply deletes large ghost batches without an arbitrary cap" {
  fake_fbx 30 "$LEASES"
  run "$AC" --apply
  [ "$status" -eq 0 ]
  [ "$(grep -c '^delete lan/browser/pub/ether-' "$T/calls")" = 30 ]
  [ "$(jq -s '.[-1] | select(.event=="summary" and .mode=="apply") | .deleted' <<<"$output")" = 30 ]
}

@test "dry-run by default and with --dry-run sends no DELETE" {
  fake_fbx 3 "$LEASES"
  for flag in "" "--dry-run"; do
    rm -f "$T/calls"
    if [ -n "$flag" ]; then run "$AC" "$flag"; else run "$AC"; fi
    [ "$status" -eq 0 ]
    ! grep -q '^delete' "$T/calls"
    [ "$(jq -s '[.[] | select(.event=="would_delete")] | length' <<<"$output")" = 3 ]
    [ "$(jq -s '.[-1].mode' <<<"$output")" = '"dry-run"' ]
  done
}

@test "baux vides ou en erreur → rien supprimé, sortie en erreur" {
  for l in '{"success":true,"result":[]}' '{"success":false,"error_code":"auth_required"}' 'pas du json'; do
    rm -f "$T/calls"; fake_fbx 3 "$l"
    run "$AC" --apply
    [ "$status" -ne 0 ]
    ! grep -q '^delete' "$T/calls"
    ! grep -q 'lan/browser' "$T/calls"     # arrêt avant même de lire les hôtes
  done
}

# --- E2E sur la vraie box, lecture seule

@test "E2E dry-run : JSON valide, aucun hôte à bail statique, ni cette machine, parmi les candidats" {
  unset FBX_BIN
  run --separate-stderr "$AC"
  [ "$status" -eq 0 ]
  jq -se 'length > 0 and (.[-1].event == "summary") and (.[-1].mode == "dry-run")' <<<"$output" >/dev/null
  leases=$("$FBX" get dhcp/static_lease/ | jq -c '[.result[].mac | ascii_upcase]')
  [ "$(jq -s --argjson l "$leases" '[.[] | select(.event=="would_delete") | select(.mac as $m | $l | index($m))] | length' <<<"$output")" = 0 ]
  [ "$(jq -s --arg m "$(my_mac)" '[.[] | select(.event=="would_delete" and .mac == $m)] | length' <<<"$output")" = 0 ]
}
