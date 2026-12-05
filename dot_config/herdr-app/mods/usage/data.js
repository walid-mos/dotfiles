// What magpie says about the subscriptions and about this machine's gateway key.
//
// A reading is in one of these states, never a mix:
//   { state: "ready", ... }            the source answered
//   { state: "failed", cause: string } it did not, and `cause` is what it (or the machine) said
//   { state: "signed-out" }            Inco only: no console session is kept, a sign-in is needed
//   { state: "no-vault-session", login } Inco only: the Infisical CLI holds no session on this Mac, and `login`
//                                      is the command (argv) that logs it in
// A snapshot holds one reading per source and the time it was taken. No snapshot yet means loading.
// magpie serves Antigravity but refuses to read its usage (asking Google every few minutes puts the account at
// risk), so agy itself is asked, rarely, on the magpie host where the account is signed in.
// magpie knows nothing of the Inco account but what its key spent, so Inco's own figures come from its console,
// read by inco.mjs (its header says how).
// TypeSafe publishes no balance and its console turns away any client but a browser, so Jev's card shows what magpie
// counted of the calls it sent there, from every gateway key, read on the magpie host like agy.
import { exec, readTextFile, home, appHome, shared, setShared } from "herdr";

// Shared state outlives the mod's code: the name changes with the shape of a reading, so an older one is never drawn.
export const SNAPSHOT = "usage.snapshot.daily";
export const POLL_MS = 60_000;
// The console is two requests through its sign-in: read it less often than magpie, which answers from memory.
const INCO_MS = 5 * 60_000;
// Antigravity's reading is kept this long between a person's refreshes: each one is a question to Google.
const AGY_MS = 60 * 60_000;
// What a person typing /usage at agy's prompt gets, in the home magpie's agy-tui plugin gave the account.
const AGY_REMOTE = `runuser -u magpie -- sh -c 'set -- /home/magpie/.local/state/magpie-agy-tui/accounts/*; [ -d "$1" ] && [ $# -eq 1 ] || { echo "magpie holds $# Antigravity accounts where one is expected" >&2; exit 2; }; cd /tmp && HOME=$1 exec /home/magpie/.local/bin/agy --print-timeout 45s -p /usage'`;
const AGY = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "magpie", AGY_REMOTE];
// magpie prints every request of the last 30 days to count Jev's: read it less often than the quotas.
const JEV_MS = 5 * 60_000;
// awk sums Jev's calls, input tokens (the ones TypeSafe bills) and cost since each cutoff, on the host, so three lines
// come back instead of the whole CSV.
const JEV_AWK = `BEGIN { cut[0] = c0; cut[1] = c1; cut[2] = c2 }
NR == 1 { for (i = 1; i <= NF; i++) c[$i] = i; if (!c["time"] || !c["provider"] || !c["input_tokens"] || !c["cost_usd"]) { print "magpie usage --csv no longer has the columns time, provider, input_tokens and cost_usd" > "/dev/stderr"; bad = 1; exit } next }
$c["provider"] == "typesafe" { for (b = 0; b < 3; b++) if ($c["time"] >= cut[b]) { n[b]++; tok[b] += $c["input_tokens"]; usd[b] += $c["cost_usd"] } }
END { if (bad) exit 3; if (NR == 0) { print "magpie usage --csv printed nothing" > "/dev/stderr"; exit 3 } for (b = 0; b < 3; b++) printf "%d\\t%d\\t%.6f\\n", n[b], tok[b], usd[b] }`;
export const incoScript = () => `${appHome()}/mods/usage/inco.mjs`;

// The key Pi already uses for this gateway: `pi-magpie-key` puts it in the login Keychain.
const KEYCHAIN = ["find-generic-password", "-s", "pi-magpie", "-a", "api-key", "-w"];
// Pi's rendered provider file names this machine's gateway address.
const MODELS = ".pi/agent/models.json";

const failed = (cause) => ({ state: "failed", cause: String(cause?.message ?? cause) });

async function gateway() {
  const path = `${home()}/${MODELS}`;
  const text = await readTextFile(path);
  if (text === null) throw new Error(`${path} is missing: it names the magpie gateway`);
  const base = JSON.parse(text)?.providers?.magpie?.baseUrl;
  if (typeof base !== "string" || !base) throw new Error(`${path} has no providers.magpie.baseUrl`);
  const key = await exec("security", KEYCHAIN, { timeout: 5000 });
  if (key.code !== 0 || !key.stdout.trim()) throw new Error(`the Keychain item pi-magpie could not be read: ${key.stderr.trim() || `exit ${key.code}`}`);
  return { origin: base.replace(/\/v1\/?$/, ""), headers: { authorization: `Bearer ${key.stdout.trim()}` } };
}

async function get(gw, path) {
  const res = await fetch(`${gw.origin}${path}`, { headers: gw.headers });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); }
  catch { throw new Error(`magpie answered ${res.status} without JSON on ${path}`); }
  if (!res.ok) throw new Error(body?.error?.message ?? `magpie answered ${res.status} on ${path}`);
  return body;
}

// `kept`: magpie's last readings, without asking the vendors again (what a poll wants).
async function readQuotas(gw, kept) {
  const body = await get(gw, `/v1/magpie/quotas${kept ? "?kept=1" : ""}`);
  if (!Array.isArray(body?.data)) throw new Error("magpie's quota answer has no `data` list of accounts");
  return { state: "ready", entries: body.data };
}

async function readLimit(gw) {
  const body = await get(gw, "/v1/magpie/limit");
  return { state: "ready", limits: Array.isArray(body?.limits) ? body.limits : [], heldTo: Array.isArray(body?.heldTo) ? body.heldTo : [] };
}

async function readInco() {
  const run = await exec("node", [incoScript(), "read"], { timeout: 90_000 });
  if (run.code !== 0) throw new Error(run.stderr.trim() || `inco.mjs exited with ${run.code}`);
  return { ...JSON.parse(run.stdout), at: Date.now() };
}

/** agy prints one line per limit: group, "<Window> Limit Remaining", percent left, reset time (1970 when none). */
async function readAgy() {
  const run = await exec("ssh", AGY, { timeout: 70_000 });
  if (run.code !== 0) throw new Error(run.stderr.trim() || run.stdout.trim() || `agy's /usage exited with ${run.code}`);
  const windows = [];
  for (const line of run.stdout.split("\n")) {
    const [group, name, left, at] = line.split("\t");
    const remaining = /^(\d+(?:\.\d+)?)%$/.exec(left ?? "");
    // The Claude and GPT limits are left out: the user reads Antigravity for its Gemini models only.
    if (!remaining || !/^Gemini/.test(group)) continue;
    const window = { name: `${group} · ${name.replace(/ Limit Remaining$/, "").toLowerCase()}`, remaining: Number(remaining[1]), used: 100 - Number(remaining[1]) };
    if (Date.parse(at) > 0) window.resetsAt = at;
    windows.push(window);
  }
  if (windows.length === 0) throw new Error(`agy's /usage gave no limit: ${run.stdout.trim().split("\n")[0] || "empty answer"}`);
  const at = Date.now();
  return { state: "ready", at, entry: { provider: "antigravity", name: "Antigravity", windows, readAt: new Date(at).toISOString() } };
}

/** Jev's calls since this Mac's midnight, over 7 days and over 30 days, as magpie counted them. */
async function readJev() {
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"); // the CSV's own form, which sorts as text
  const now = Date.now(), midnight = new Date(now).setHours(0, 0, 0, 0);
  const spans = [["Today", midnight], ["Last 7 days", now - 7 * 86_400_000], ["Last 30 days", now - 30 * 86_400_000]];
  const remote = `set -o pipefail; cd /tmp && HOME=/home/magpie runuser -u magpie -- /home/magpie/.local/bin/magpie usage --csv --days 30 | awk -F, ${spans.map(([, at], i) => `-v c${i}=${iso(at)}`).join(" ")} '${JEV_AWK}'`;
  const run = await exec("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "magpie", remote], { timeout: 60_000 });
  if (run.code !== 0) throw new Error(run.stderr.trim() || `magpie usage exited with ${run.code}`);
  const rows = run.stdout.trim().split("\n").map((line) => line.split("\t").map(Number));
  if (rows.length !== spans.length || rows.some((r) => r.length !== 3 || r.some(Number.isNaN))) throw new Error(`magpie usage was not counted: ${run.stdout.trim().slice(0, 120)}`);
  return { state: "ready", at: now, spans: spans.map(([name], i) => ({ name, calls: rows[i][0], tokens: rows[i][1], cost: rows[i][2] })) };
}

/** Reads every source and publishes the snapshot to every copy.
 *  `fresh` makes magpie ask the vendors now, which takes seconds: for a person's click, not a poll.
 *  No in-flight read is shared between callers: the app drops a view's task when the view closes, and a read kept
 *  here would then never end and block every later one. */
export async function refresh({ fresh = false } = {}) {
  let quotas, limit;
  try {
    const gw = await gateway();
    [quotas, limit] = await Promise.all([readQuotas(gw, !fresh).catch(failed), readLimit(gw).catch(failed)]);
  } catch (e) {
    quotas = limit = failed(e);
  }
  const last = snapshot();
  const kept = (r, ms) => !fresh && r?.state === "ready" && Date.now() - r.at < ms;
  const [inco, agy, jev] = await Promise.all([
    kept(last?.inco, INCO_MS) ? last.inco : readInco().catch(failed),
    kept(last?.agy, AGY_MS) ? last.agy : readAgy().catch(failed),
    kept(last?.jev, JEV_MS) ? last.jev : readJev().catch(failed),
  ]);
  for (const r of new Set([quotas, limit, inco, agy, jev])) if (r.state === "failed") console.log(`usage: ${r.cause}`);
  setShared(SNAPSHOT, { at: Date.now(), quotas, limit, inco, agy, jev });
}

export const snapshot = () => shared(SNAPSHOT) ?? null;

/** Accounts grouped by provider, the user's own first, in the order magpie gave otherwise. */
const ORDER = ["claude", "codex", "gemini", "antigravity", "inco"];
export function providers(entries) {
  const groups = new Map();
  for (const e of entries) {
    const id = String(e.provider ?? e.name ?? "unknown");
    if (!groups.has(id)) groups.set(id, { id, name: e.name ?? id, accounts: [] });
    groups.get(id).accounts.push(e);
  }
  const rank = (g) => { const i = ORDER.indexOf(g.id.toLowerCase()); return i < 0 ? ORDER.length : i; };
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

export const windowsOf = (account) => Array.isArray(account.windows) ? account.windows : [];
export const usedOf = (w) => typeof w.used === "number" ? w.used : typeof w.remaining === "number" ? 100 - w.remaining : null;

/** A window whose `used` is a reading: not unlimited, and not a text-only or wallet window. */
export const counted = (w) => !w.unlimited && !w.text && w.balance === undefined && usedOf(w) !== null;

/** The fullest limited window of a provider, in percent, or null when none is counted. */
export function peak(group) {
  let max = null;
  for (const a of group.accounts) for (const w of windowsOf(a)) {
    const used = counted(w) ? usedOf(w) : null;
    if (used !== null && (max === null || used > max)) max = used;
  }
  return max;
}

export const budgetUsed = (l) => typeof l.cost === "number" && l.costLimit > 0 ? (l.cost / l.costLimit) * 100 : null;
