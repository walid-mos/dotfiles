#!/usr/bin/env python3
"""Automatic discovery of Pots across Macs for the Herdr fleet mod.

Reads Tailscale peers (`tag:agents` and `tag:machines`) and local `hc machine ls`.
Adds missing online Pots that have both `pots` and `herdr-core` installed (never
passing `--install`), enrolling SSH credentials via a connected peer Mac when needed,
and removes Pots absent from Tailscale after two checks at least 60 seconds apart.
Prints one JSON object to stdout and diagnostic logs to stderr.
"""

from __future__ import annotations

import errno
import fcntl
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

STATE_VERSION = 1
REMOVAL_STRIKES = 2
REMOVAL_GRACE_SECS = 60

HOSTNAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
TAILNET_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{0,252}$")
PUBKEY_RE = re.compile(r"^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]+)?$")
HOSTKEY_RE = re.compile(
    r"^(ssh-ed25519|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|ssh-rsa)"
    r" [A-Za-z0-9+/=]+(?: [^\r\n]+)?$"
)

DIRECT_PROBE_SCRIPT = (
    'printf "POTS=%d\\nHC=%d\\n" '
    '"$(command -v pots >/dev/null 2>&1 && echo 1 || echo 0)" '
    '"$(command -v herdr-core >/dev/null 2>&1 && echo 1 || echo 0)"'
)

PEER_PROBE_SCRIPT = (
    'printf "POTS=%d\\nHC=%d\\n" '
    '"$(command -v pots >/dev/null 2>&1 && echo 1 || echo 0)" '
    '"$(command -v herdr-core >/dev/null 2>&1 && echo 1 || echo 0)"\n'
    'echo "HOSTKEYS_BEGIN"\n'
    'for f in /etc/ssh/ssh_host_*_key.pub; do [ -r "$f" ] && { cat "$f"; printf "\\n"; }; done\n'
    'echo "HOSTKEYS_END"'
)

AUTH_KEY_SCRIPT = """set -eu
umask 077
key=$(cat)
[ -n "$key" ] || { echo "empty key" >&2; exit 1; }
mkdir -p ~/.ssh && chmod 700 ~/.ssh
touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
if ! grep -qxF "$key" ~/.ssh/authorized_keys; then
  printf '%s\\n' "$key" >> ~/.ssh/authorized_keys
fi
"""


def log(msg: str) -> None:
    print(f"[discover-pots] {msg}", file=sys.stderr)


def first_line(text: str) -> str:
    for line in text.splitlines():
        s = line.strip()
        if s:
            return s
    return ""


def find_binary(name: str, extra_dirs: list[str], extra_paths: list[str] | None = None) -> str | None:
    search_parts = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    for d in extra_dirs:
        expanded = os.path.expanduser(d)
        if expanded not in search_parts:
            search_parts.append(expanded)
    found = shutil.which(name, path=os.pathsep.join(search_parts))
    if found:
        return found
    for candidate in extra_paths or []:
        p = Path(os.path.expanduser(candidate))
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return None


def run_cmd(
    argv: list[str],
    *,
    timeout: int,
    stdin_text: str | None = None,
) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            argv,
            input=stdin_text,
            stdin=subprocess.DEVNULL if stdin_text is None else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=timeout,
            check=False,
        )
        return proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired:
        return 124, "", f"command timed out after {timeout}s"
    except OSError as exc:
        return 127, "", str(exc)


def atomic_write(path: Path, content: str, mode: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def parse_dns_name(raw: Any) -> tuple[str, str, str] | None:
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip().rstrip(".").lower()
    if "." not in cleaned:
        return None
    label, domain = cleaned.split(".", 1)
    if not HOSTNAME_RE.fullmatch(label) or not TAILNET_RE.fullmatch(domain):
        return None
    if not TAILNET_RE.fullmatch(cleaned):
        return None
    return label, domain, cleaned


def load_state(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {"version": STATE_VERSION, "pots": {}}
    raw = path.read_text(encoding="utf-8")
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get("version") != STATE_VERSION or not isinstance(data.get("pots"), dict):
        raise ValueError("state.json has invalid schema")
    return data


def read_text_optional(path: Path) -> str:
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8")


def managed_markers(name: str) -> tuple[str, str]:
    return f"# BEGIN vm-factory:{name}", f"# END vm-factory:{name}"


def inspect_managed_block(config_text: str, name: str) -> tuple[bool, str]:
    """Returns (found, text_without_block). Raises ValueError on unclosed/stray markers."""
    begin, end = managed_markers(name)
    out: list[str] = []
    inside = False
    found = False
    for line in config_text.splitlines():
        stripped = line.strip()
        if stripped == begin:
            if inside:
                raise ValueError(f"nested {begin} marker in ~/.ssh/config")
            inside = True
            found = True
            continue
        if stripped == end:
            if not inside:
                raise ValueError(f"unexpected {end} marker in ~/.ssh/config")
            inside = False
            continue
        if not inside:
            out.append(line)
    if inside:
        raise ValueError(f"unclosed {begin} marker in ~/.ssh/config")
    cleaned = "\n".join(out)
    if cleaned and config_text.endswith("\n"):
        cleaned += "\n"
    return found, cleaned


def has_unmanaged_host(config_text: str, name: str, dns_name: str | None) -> bool:
    """True when ~/.ssh/config has a Host directive matching name or dns_name outside its managed block."""
    _, without_block = inspect_managed_block(config_text, name)
    targets = {name.lower()}
    if dns_name:
        targets.add(dns_name.lower())
    for line in without_block.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        match = re.match(r"^Host(?:\s+|=)(.+)$", stripped, flags=re.IGNORECASE)
        if not match:
            continue
        patterns = match.group(1).split()
        for pat in patterns:
            if pat.lower() in targets:
                return True
    return False


def build_ssh_block(name: str, dns_name: str, home: Path) -> str:
    begin, end = managed_markers(name)
    lines = [
        begin,
        f"Host {name} {dns_name}",
        f"  HostName {dns_name}",
        f"  HostKeyAlias proxmox-{name}",
        "  User pot",
        f"  IdentityFile {home}/.ssh/proxmox-{name}",
        "  IdentitiesOnly yes",
        "  AddKeysToAgent yes",
    ]
    if sys.platform == "darwin":
        lines.append("  UseKeychain yes")
    lines.append(end)
    return "\n".join(lines) + "\n"


def upsert_ssh_files(ssh_dir: Path, home: Path, name: str, dns_name: str, host_keys: list[str]) -> None:
    ssh_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(ssh_dir, 0o700)
    lock_path = ssh_dir / ".vmfactory-ssh.lock"
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        os.chmod(lock_path, 0o600)
        fcntl.flock(lock_fd, fcntl.LOCK_EX)

        config_path = ssh_dir / "config"
        config_text = read_text_optional(config_path)
        if has_unmanaged_host(config_text, name, dns_name):
            raise ValueError(f"unmanaged Host block for {name} exists in ~/.ssh/config")
        _, cleaned_config = inspect_managed_block(config_text, name)
        block = build_ssh_block(name, dns_name, home)
        base = cleaned_config.rstrip("\n")
        new_config = f"{base}\n\n{block}" if base else block

        known_hosts_path = ssh_dir / "known_hosts"
        kh_text = read_text_optional(known_hosts_path)
        alias_prefix = f"proxmox-{name} "
        kept_lines = [line for line in kh_text.splitlines() if not line.startswith(alias_prefix)]
        for hk in host_keys:
            kept_lines.append(f"{alias_prefix}{hk}")
        new_kh = "\n".join(kept_lines) + "\n"

        atomic_write(known_hosts_path, new_kh, 0o644)
        atomic_write(config_path, new_config, 0o600)
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def cleanup_ssh_files(ssh_dir: Path, name: str) -> None:
    if not ssh_dir.exists():
        return
    lock_path = ssh_dir / ".vmfactory-ssh.lock"
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        os.chmod(lock_path, 0o600)
        fcntl.flock(lock_fd, fcntl.LOCK_EX)

        config_path = ssh_dir / "config"
        config_text = read_text_optional(config_path)
        found, cleaned_config = inspect_managed_block(config_text, name)
        if not found:
            return

        new_config = cleaned_config.rstrip("\n") + "\n" if cleaned_config.strip() else ""
        atomic_write(config_path, new_config, 0o600)

        known_hosts_path = ssh_dir / "known_hosts"
        if known_hosts_path.exists():
            kh_text = read_text_optional(known_hosts_path)
            alias_prefix = f"proxmox-{name} "
            kept_lines = [line for line in kh_text.splitlines() if not line.startswith(alias_prefix)]
            new_kh = ("\n".join(kept_lines) + "\n") if kept_lines else ""
            atomic_write(known_hosts_path, new_kh, 0o644)

        for key_file in (ssh_dir / f"proxmox-{name}", ssh_dir / f"proxmox-{name}.pub"):
            if key_file.exists():
                key_file.unlink()
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


def ssh_config_matches_pot(ssh_bin: str, name: str, dns_name: str) -> bool:
    rc, stdout, _ = run_cmd([ssh_bin, "-G", "--", name], timeout=5)
    if rc != 0:
        return False
    cfg_host = None
    cfg_user = None
    for line in stdout.splitlines():
        parts = line.split(None, 1)
        if len(parts) != 2:
            continue
        k, v = parts[0].lower(), parts[1].strip()
        if k == "hostname":
            cfg_host = v.lower()
        elif k == "user":
            cfg_user = v
    return cfg_host == dns_name and cfg_user == "pot"


def parse_probe_output(stdout: str, *, expect_hostkeys: bool) -> tuple[int | None, int | None, list[str]]:
    pots_flag: int | None = None
    hc_flag: int | None = None
    host_keys: list[str] = []
    in_keys = False
    saw_begin = False
    saw_end = False
    for raw in stdout.splitlines():
        line = raw.strip()
        if line == "HOSTKEYS_BEGIN":
            in_keys = True
            saw_begin = True
            continue
        if line == "HOSTKEYS_END":
            in_keys = False
            saw_end = True
            continue
        if in_keys:
            if line:
                host_keys.append(line)
            continue
        if line in ("POTS=0", "POTS=1"):
            pots_flag = int(line.split("=", 1)[1])
        elif line in ("HC=0", "HC=1"):
            hc_flag = int(line.split("=", 1)[1])
    if expect_hostkeys and not (saw_begin and saw_end):
        return pots_flag, hc_flag, []
    return pots_flag, hc_flag, host_keys


def ensure_local_keypair(ssh_dir: Path, ssh_keygen_bin: str, name: str, self_name: str) -> str:
    """Ensures ~/.ssh/proxmox-<name>{,.pub} exist and returns the validated .pub line. Never reads private key."""
    ssh_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(ssh_dir, 0o700)
    priv_path = ssh_dir / f"proxmox-{name}"
    pub_path = ssh_dir / f"proxmox-{name}.pub"

    if not priv_path.exists() and not pub_path.exists():
        rc, stdout, stderr = run_cmd(
            [
                ssh_keygen_bin,
                "-q",
                "-t",
                "ed25519",
                "-N",
                "",
                "-C",
                f"proxmox-{name}@{self_name}",
                "-f",
                str(priv_path),
            ],
            timeout=10,
        )
        if rc != 0:
            raise RuntimeError(f"ssh-keygen failed (exit {rc}): {first_line(stderr or stdout)}")
    elif priv_path.exists() != pub_path.exists():
        raise RuntimeError(f"incomplete SSH keypair for proxmox-{name} in ~/.ssh")

    os.chmod(priv_path, 0o600)
    os.chmod(pub_path, 0o644)
    pubkey = pub_path.read_text(encoding="utf-8").strip()
    if not PUBKEY_RE.fullmatch(pubkey):
        raise ValueError(f"invalid ed25519 public key in {pub_path}")
    return pubkey


def record_pot(state_pots: dict[str, Any], name: str, managed_by: str, now: int) -> None:
    existing = state_pots.get(name)
    if isinstance(existing, dict):
        if managed_by == "fleet-discovery":
            existing["managedBy"] = "fleet-discovery"
        existing["lastSeenAt"] = now
        existing["absentSince"] = None
        existing["absentCount"] = 0
        return
    state_pots[name] = {
        "managedBy": managed_by,
        "firstSeenAt": now,
        "lastSeenAt": now,
        "absentSince": None,
        "absentCount": 0,
    }


def main() -> int:
    result: dict[str, Any] = {
        "busy": False,
        "added": [],
        "removed": [],
        "skipped": [],
        "errors": [],
    }

    home = Path.home()
    ssh_dir = home / ".ssh"
    state_dir = home / ".local" / "state" / "fleet-pots"
    state_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(state_dir, 0o700)

    lock_path = state_dir / "discover.lock"
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        os.chmod(lock_path, 0o600)
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EACCES):
                result["busy"] = True
                print(json.dumps(result))
                return 0
            raise

        state_path = state_dir / "state.json"
        try:
            state = load_state(state_path)
        except Exception as exc:
            msg = f"cannot read {state_path}: {exc}"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        state_pots: dict[str, Any] = state["pots"]

        tailscale_bin = find_binary(
            "tailscale",
            ["/usr/local/bin", "/opt/homebrew/bin", "/Applications/Tailscale.app/Contents/MacOS"],
            ["/Applications/Tailscale.app/Contents/MacOS/Tailscale"],
        )
        hc_bin = find_binary("hc", ["~/.local/bin", "/usr/local/bin", "/opt/homebrew/bin"])
        ssh_bin = find_binary("ssh", ["/usr/bin", "/usr/local/bin"])
        ssh_keygen_bin = find_binary("ssh-keygen", ["/usr/bin", "/usr/local/bin"])

        if not tailscale_bin:
            result["errors"].append("tailscale binary not found")
        if not hc_bin:
            result["errors"].append("hc binary not found")
        if not ssh_bin:
            result["errors"].append("ssh binary not found")
        if not ssh_keygen_bin:
            result["errors"].append("ssh-keygen binary not found")
        if result["errors"]:
            for err in result["errors"]:
                log(err)
            print(json.dumps(result))
            return 0

        assert tailscale_bin and hc_bin and ssh_bin and ssh_keygen_bin

        # 1. Read Tailscale status (fail closed if unavailable or incomplete).
        rc, ts_stdout, ts_stderr = run_cmd([tailscale_bin, "status", "--json"], timeout=10)
        if rc != 0:
            msg = f"tailscale status failed (exit {rc}): {first_line(ts_stderr or ts_stdout)}"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0
        try:
            ts_data = json.loads(ts_stdout)
        except Exception as exc:
            msg = f"tailscale status returned invalid JSON: {exc}"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        if not isinstance(ts_data, dict) or ts_data.get("BackendState") != "Running":
            msg = f"tailscale is not running (BackendState={ts_data.get('BackendState') if isinstance(ts_data, dict) else 'invalid'})"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        self_dns = parse_dns_name((ts_data.get("Self") or {}).get("DNSName"))
        if not self_dns:
            msg = "tailscale Self.DNSName is missing or invalid"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0
        self_name, _tailnet, _self_fqdn = self_dns

        peers_obj = ts_data.get("Peer")
        if not isinstance(peers_obj, dict) or not peers_obj:
            msg = "tailscale status returned no peers"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        all_ts_names: set[str] = {self_name}
        agent_peers: dict[str, dict[str, Any]] = {}
        machine_peers: set[str] = set()
        has_expected_tag = False

        for peer in peers_obj.values():
            if not isinstance(peer, dict):
                continue
            tags = peer.get("Tags") or []
            if not isinstance(tags, list):
                tags = []
            is_agent = "tag:agents" in tags
            is_machine = "tag:machines" in tags
            if is_agent or is_machine:
                has_expected_tag = True

            parsed = parse_dns_name(peer.get("DNSName"))
            if not parsed:
                if is_agent or is_machine:
                    msg = f"ignoring Tailscale peer with invalid DNSName: {peer.get('DNSName')!r}"
                    log(msg)
                    result["errors"].append(msg)
                continue

            p_name, _p_domain, p_fqdn = parsed
            all_ts_names.add(p_name)
            if p_name == self_name:
                continue
            if is_agent:
                agent_peers[p_name] = {
                    "name": p_name,
                    "dns_name": p_fqdn,
                    "online": bool(peer.get("Online")),
                }
            if is_machine:
                machine_peers.add(p_name)

        if not has_expected_tag:
            msg = "tailscale status has no peers tagged tag:machines or tag:agents"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        # 2. Read local hc machines.
        rc, hc_stdout, hc_stderr = run_cmd([hc_bin, "machine", "ls", "--json"], timeout=10)
        if rc != 0:
            msg = f"hc machine ls failed (exit {rc}): {first_line(hc_stderr or hc_stdout)}"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0
        try:
            hc_data = json.loads(hc_stdout)
        except Exception as exc:
            msg = f"hc machine ls returned invalid JSON: {exc}"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        raw_machines = hc_data.get("machines") if isinstance(hc_data, dict) else None
        if not isinstance(raw_machines, list):
            msg = "hc machine ls JSON missing machines list"
            log(msg)
            result["errors"].append(msg)
            print(json.dumps(result))
            return 0

        local_machines: dict[str, dict[str, Any]] = {}
        for m in raw_machines:
            if isinstance(m, dict) and isinstance(m.get("name"), str) and m["name"]:
                local_machines[m["name"]] = m

        now = int(time.time())

        # Record already-registered tag:agents Pots as observed (preserving managedBy if fleet-discovery).
        for name, m in local_machines.items():
            if name in agent_peers and not m.get("temporary"):
                record_pot(state_pots, name, "observed", now)

        # 3. Discover and add missing online Pots.
        peer_macs = sorted(
            m["name"]
            for m in local_machines.values()
            if m["name"] in machine_peers
            and m.get("state") == "connected"
            and not m.get("temporary")
            and HOSTNAME_RE.fullmatch(m["name"])
        )
        peer_mac_machines: dict[str, dict[str, dict[str, Any]]] | None = None

        def get_peer_mac_machines() -> dict[str, dict[str, dict[str, Any]]]:
            nonlocal peer_mac_machines
            if peer_mac_machines is not None:
                return peer_mac_machines
            peer_mac_machines = {}
            for mac in peer_macs:
                prc, pout, perr = run_cmd(
                    [hc_bin, "exec", "--timeout", "15", "--on", mac, "--", "hc", "machine", "ls", "--json"],
                    timeout=20,
                )
                if prc != 0:
                    msg = f"peer {mac}: hc machine ls failed (exit {prc}): {first_line(perr or pout)}"
                    log(msg)
                    result["errors"].append(msg)
                    continue
                try:
                    pdata = json.loads(pout)
                    pmachines = pdata.get("machines")
                    if not isinstance(pmachines, list):
                        raise ValueError("missing machines list")
                except Exception as exc:
                    msg = f"peer {mac}: invalid hc machine ls JSON: {exc}"
                    log(msg)
                    result["errors"].append(msg)
                    continue
                peer_mac_machines[mac] = {
                    pm["name"]: pm
                    for pm in pmachines
                    if isinstance(pm, dict) and isinstance(pm.get("name"), str) and pm["name"]
                }
            return peer_mac_machines

        for peer in sorted(agent_peers.values(), key=lambda p: p["name"]):
            name = peer["name"]
            dns_name = peer["dns_name"]
            if name in local_machines:
                continue
            if not peer["online"]:
                result["skipped"].append({"name": name, "reason": "offline on tailnet"})
                continue

            # Path 1: local SSH config already points to <name>.<tailnet> as user pot.
            direct_ssh_error: str | None = None
            if ssh_config_matches_pot(ssh_bin, name, dns_name):
                drc, dout, derr = run_cmd(
                    [
                        ssh_bin,
                        "-T",
                        "-o",
                        "BatchMode=yes",
                        "-o",
                        "ConnectTimeout=5",
                        "--",
                        name,
                        f"bash -lc {shlex.quote(DIRECT_PROBE_SCRIPT)}",
                    ],
                    timeout=12,
                )
                if drc == 0:
                    pots_flag, hc_flag, _ = parse_probe_output(dout, expect_hostkeys=False)
                    if pots_flag is None or hc_flag is None:
                        msg = f"{name}: unexpected direct SSH probe output"
                        log(msg)
                        result["errors"].append(msg)
                        continue
                    if pots_flag == 0:
                        result["skipped"].append({"name": name, "reason": "not a Pot (pots CLI not installed)"})
                        continue
                    if hc_flag == 0:
                        result["skipped"].append(
                            {
                                "name": name,
                                "reason": "herdr-core is not installed (installing requires user approval)",
                            }
                        )
                        continue
                    # Both pots and herdr-core exist: register in hc WITHOUT --install.
                    arc, aout, aerr = run_cmd([hc_bin, "machine", "add", "--name", name, name], timeout=30)
                    if arc == 0:
                        log(f"added {name} via existing SSH config")
                        result["added"].append(name)
                        record_pot(state_pots, name, "fleet-discovery", now)
                        local_machines[name] = {"name": name, "state": "connected", "temporary": False}
                    else:
                        msg = f"{name}: hc machine add failed (exit {arc}): {first_line(aerr or aout)}"
                        log(msg)
                        result["errors"].append(msg)
                    continue

                direct_ssh_error = f"direct SSH failed (exit {drc}): {first_line(derr or dout)}"
                config_text = read_text_optional(ssh_dir / "config")
                try:
                    has_managed, _ = inspect_managed_block(config_text, name)
                    unmanaged = has_unmanaged_host(config_text, name, dns_name)
                except ValueError as exc:
                    msg = f"{name}: {exc}"
                    log(msg)
                    result["errors"].append(msg)
                    continue
                if unmanaged or not has_managed:
                    msg = f"{name}: {direct_ssh_error} (unmanaged SSH config preserved)"
                    log(msg)
                    result["errors"].append(msg)
                    continue
                log(f"{name}: {direct_ssh_error}; retrying enrollment via peer Mac")

            # Path 2: enroll via a connected peer Mac that already reaches the Pot in hc.
            peer_maps = get_peer_mac_machines()
            provider_mac: str | None = None
            for mac in sorted(peer_maps.keys()):
                pm = peer_maps[mac].get(name)
                if pm and pm.get("state") == "connected" and not pm.get("temporary"):
                    provider_mac = mac
                    break

            if not provider_mac:
                if direct_ssh_error:
                    msg = f"{name}: {direct_ssh_error}; not connected on any peer Mac"
                    log(msg)
                    result["errors"].append(msg)
                else:
                    result["skipped"].append({"name": name, "reason": "not registered in hc on any connected peer Mac"})
                continue

            # Guard against clobbering an unmanaged SSH block before touching the Pot.
            config_text = read_text_optional(ssh_dir / "config")
            try:
                if has_unmanaged_host(config_text, name, dns_name):
                    msg = f"{name}: unmanaged Host block exists in ~/.ssh/config; refusing to overwrite"
                    log(msg)
                    result["errors"].append(msg)
                    continue
            except ValueError as exc:
                msg = f"{name}: {exc}"
                log(msg)
                result["errors"].append(msg)
                continue

            # Single round-trip probe through the peer Mac for pots, herdr-core, and host keys.
            prc, pout, perr = run_cmd(
                [
                    hc_bin,
                    "exec",
                    "--timeout",
                    "20",
                    "--on",
                    provider_mac,
                    "--",
                    "hc",
                    "exec",
                    "--timeout",
                    "15",
                    "--on",
                    name,
                    "--",
                    "bash",
                    "-lc",
                    PEER_PROBE_SCRIPT,
                ],
                timeout=25,
            )
            if prc != 0:
                msg = f"{name}: probe via {provider_mac} failed (exit {prc}): {first_line(perr or pout)}"
                log(msg)
                result["errors"].append(msg)
                continue

            pots_flag, hc_flag, host_keys = parse_probe_output(pout, expect_hostkeys=True)
            if pots_flag is None or hc_flag is None:
                msg = f"{name}: unexpected probe output via {provider_mac}"
                log(msg)
                result["errors"].append(msg)
                continue
            if pots_flag == 0:
                result["skipped"].append({"name": name, "reason": "not a Pot (pots CLI not installed)"})
                continue
            if hc_flag == 0:
                result["skipped"].append(
                    {
                        "name": name,
                        "reason": "herdr-core is not installed (installing requires user approval)",
                    }
                )
                continue

            if not host_keys or not all(HOSTKEY_RE.fullmatch(hk) for hk in host_keys):
                msg = f"{name}: missing or invalid SSH host keys returned via {provider_mac}"
                log(msg)
                result["errors"].append(msg)
                continue

            try:
                pubkey = ensure_local_keypair(ssh_dir, ssh_keygen_bin, name, self_name)
            except Exception as exc:
                msg = f"{name}: local SSH key setup failed: {exc}"
                log(msg)
                result["errors"].append(msg)
                continue

            # Authorize ONLY the local .pub key on the Pot via stdin.
            krc, kout, kerr = run_cmd(
                [
                    hc_bin,
                    "exec",
                    "-i",
                    "--timeout",
                    "20",
                    "--on",
                    provider_mac,
                    "--",
                    "hc",
                    "exec",
                    "-i",
                    "--timeout",
                    "15",
                    "--on",
                    name,
                    "--",
                    "sh",
                    "-c",
                    AUTH_KEY_SCRIPT,
                ],
                timeout=25,
                stdin_text=pubkey + "\n",
            )
            if krc != 0:
                msg = f"{name}: authorizing public key via {provider_mac} failed (exit {krc}): {first_line(kerr or kout)}"
                log(msg)
                result["errors"].append(msg)
                continue

            try:
                upsert_ssh_files(ssh_dir, home, name, dns_name, host_keys)
            except Exception as exc:
                msg = f"{name}: updating ~/.ssh/config or known_hosts failed: {exc}"
                log(msg)
                result["errors"].append(msg)
                continue

            # Register in local hc WITHOUT --install.
            arc, aout, aerr = run_cmd([hc_bin, "machine", "add", "--name", name, name], timeout=30)
            if arc == 0:
                log(f"enrolled and added {name} via {provider_mac}")
                result["added"].append(name)
                record_pot(state_pots, name, "fleet-discovery", now)
                local_machines[name] = {"name": name, "state": "connected", "temporary": False}
            else:
                msg = f"{name}: hc machine add failed (exit {arc}): {first_line(aerr or aout)}"
                log(msg)
                result["errors"].append(msg)

        # 4. Handle destroyed Pots (fail-closed two-strike removal).
        for name, m in sorted(local_machines.items()):
            if name in all_ts_names:
                tracked = state_pots.get(name)
                if isinstance(tracked, dict):
                    tracked["absentSince"] = None
                    tracked["absentCount"] = 0
                continue
            if m.get("state") == "connected" or m.get("temporary"):
                continue
            tracked = state_pots.get(name)
            if not isinstance(tracked, dict):
                continue
            if not HOSTNAME_RE.fullmatch(name):
                msg = f"refusing removal of invalid hostname {name!r}"
                log(msg)
                result["errors"].append(msg)
                continue

            absent_since = tracked.get("absentSince")
            if not isinstance(absent_since, (int, float)):
                absent_since = now
                tracked["absentSince"] = absent_since
            absent_count = int(tracked.get("absentCount") or 0) + 1
            tracked["absentCount"] = absent_count

            if absent_count >= REMOVAL_STRIKES and (now - absent_since) >= REMOVAL_GRACE_SECS:
                rrc, rout, rerr = run_cmd([hc_bin, "machine", "rm", name], timeout=15)
                if rrc != 0:
                    msg = f"{name}: hc machine rm failed (exit {rrc}): {first_line(rerr or rout)}"
                    log(msg)
                    result["errors"].append(msg)
                    continue
                try:
                    cleanup_ssh_files(ssh_dir, name)
                except Exception as exc:
                    msg = f"{name}: removed from hc, but SSH cleanup failed: {exc}"
                    log(msg)
                    result["errors"].append(msg)
                del state_pots[name]
                result["removed"].append(name)
                log(f"removed destroyed Pot {name}")
            else:
                log(f"{name}: absent from Tailscale (strike {absent_count}/{REMOVAL_STRIKES})")

        # Prune stale state entries no longer in hc or Tailscale.
        for name in list(state_pots.keys()):
            if name not in local_machines and name not in all_ts_names:
                del state_pots[name]

        try:
            atomic_write(state_path, json.dumps(state, indent=2, sort_keys=True) + "\n", 0o600)
        except Exception as exc:
            msg = f"cannot write {state_path}: {exc}"
            log(msg)
            result["errors"].append(msg)

        print(json.dumps(result))
        return 0
    finally:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
        finally:
            os.close(lock_fd)


if __name__ == "__main__":
    raise SystemExit(main())
