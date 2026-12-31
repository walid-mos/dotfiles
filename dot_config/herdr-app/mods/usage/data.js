// What magpie says about the subscriptions and about this machine's gateway key.
//
// A reading is in one of these states, never a mix:
//   { state: "ready", ... }            the source answered
//   { state: "failed", cause: string } it did not, and `cause` is what it (or the machine) said
//   { state: "signed-out" }            Inco only: no console session is kept, a sign-in is needed
//   { state: "no-vault-session", login } Inco only: the Infisical CLI holds no session on this Mac, and `login`
//                                      is the command (argv) that logs it in
// A snapshot holds one reading per source and the time it was taken. No snapshot yet means loading.
// magpie's gateway reads most of its accounts, but not those whose vendor puts an account asked too often at risk
// (Antigravity): it lists such an account with no window and the reason. The Ops quota collector on the magpie host reads
// those with the agent's own command and decides alone when the vendor may be asked; `accounts` joins the two.
// magpie knows nothing of the Inco account but what its key spent, so Inco's own figures come from its console,
// read by inco.mjs (its header says how).
// TypeSafe publishes no balance and its console turns away any client but a browser, so Jev's card shows what magpie
// counted of the calls it sent there, from every gateway key, read on the magpie host like agy.
import { exec, readTextFile, home, appHome, shared, setShared } from "herdr";

// Shared state outlives the mod's code: the name changes with the shape of a reading, so an older one is never drawn.
export const SNAPSHOT = "usage.snapshot.accounts";
export const POLL_MS = 60_000;
// The console is two requests through its sign-in: read it less often than magpie, which answers from memory.
const INCO_MS = 5 * 60_000;
// Asking the collector is not asking the vendor: on the host, collect-quotas.py answers a poll from its cache and asks
// Google at most once an hour, only while the account is in use. `--refresh`, for a person's click, still meets its
// 10-minute floor and the pause it takes after a refusal. So this only sets how soon a reading taken there shows here.
const OTHERS_MS = 15 * 60_000;
const OTHERS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "magpie", "runuser -u magpie -- python3 /usr/local/lib/magpie-telemetry/collect-quotas.py"];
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

/** The accounts magpie holds but its gateway does not read, in the gateway's entry shape.
 *  `fresh` asks the collector for a new reading, within its own limits: for a person's click, never a poll. */
async function readOthers(fresh = false) {
  const run = await exec("ssh", fresh ? [...OTHERS, "--refresh"] : OTHERS, { timeout: 130_000 });
  if (run.code !== 0) throw new Error(run.stderr.trim() || `the quota collector exited with ${run.code}`);
  const quotas = JSON.parse(run.stdout)?.quotas;
  if (!quotas || typeof quotas !== "object") throw new Error("the quota collector returned no `quotas` map");
  const entries = Object.values(quotas).filter((q) => q.source !== "magpie").map((q) => ({ ...q, readAt: q.at }));
  return { state: "ready", at: Date.now(), entries };
}

const sameAccount = (q, o) => (q.provider === o.source || q.provider === o.provider)
  && String(q.user ?? "").toLowerCase() === String(o.user ?? "").toLowerCase();
// `readAt` first: the collector passes the gateway's on, and the gateway's `asOf` is a hair later for the same reading.
const readTime = (a) => Date.parse(a.readAt ?? a.asOf) || 0;

/** One account from the gateway's entry and the collector's: the one with windows, the newer when both have some, the
 *  collector's when neither has (its error is the real one). What only the other knows of the account is kept, and so is
 *  the collector's error unless the gateway read the account since: a refusal must show over older windows.
 *  The collector dates its error by `errorAt`, its `at` staying the time its windows were measured. */
function joined(gate, other) {
  const g = windowsOf(gate).length > 0, o = windowsOf(other).length > 0;
  const [won, lost] = g && (!o || readTime(gate) > readTime(other)) ? [gate, other] : [other, gate];
  const entry = { ...won };
  for (const k of ["plan", "lastServedAt", "last"]) if (entry[k] == null && lost[k] != null) entry[k] = lost[k];
  const refused = Date.parse(other.errorAt) || readTime(other);
  if (won === gate && other.error && (!refused || refused >= readTime(gate))) entry.error = other.error;
  return entry;
}

/** Every account to show, once each: the gateway's, then the ones only the collector lists. */
export function accounts(snap) {
  const [gate, others] = [snap?.quotas, snap?.others].map((r) => r?.state === "ready" ? r.entries : []);
  const left = new Set(others);
  const entries = gate.map((q) => {
    const o = others.find((e) => left.has(e) && sameAccount(q, e));
    if (!o) return q;
    left.delete(o);
    return joined(q, o);
  });
  return [...entries, ...left];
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
  const [inco, others, jev] = await Promise.all([
    kept(last?.inco, INCO_MS) ? last.inco : readInco().catch(failed),
    kept(last?.others, OTHERS_MS) ? last.others : readOthers(fresh).catch(failed),
    kept(last?.jev, JEV_MS) ? last.jev : readJev().catch(failed),
  ]);
  for (const r of new Set([quotas, limit, inco, others, jev])) if (r.state === "failed") console.log(`usage: ${r.cause}`);
  setShared(SNAPSHOT, { at: Date.now(), quotas, limit, inco, others, jev });
}

export const snapshot = () => shared(SNAPSHOT) ?? null;

/** Accounts grouped by provider, the user's own first, in the order magpie gave otherwise. */
const ORDER = ["claude", "codex", "gemini", "antigravity", "inco"];
// The gateway names Antigravity after the agent that serves it, the collector after the vendor: one provider.
const ALIAS = { "agy-tui": { id: "antigravity", name: "Antigravity" } };
export function providers(entries) {
  const groups = new Map();
  for (const e of entries) {
    const given = String(e.provider ?? e.name ?? "unknown"), alias = ALIAS[given.toLowerCase()];
    const id = alias?.id ?? given;
    if (!groups.has(id)) groups.set(id, { id, name: alias?.name ?? e.name ?? id, accounts: [] });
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
