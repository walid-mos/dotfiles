// What magpie says about the subscriptions and about this machine's gateway key.
//
// A reading is in one of these states, never a mix:
//   { state: "ready", ... }            the source answered
//   { state: "failed", cause: string } it did not, and `cause` is what it (or the machine) said
//   { state: "signed-out" }            Inco only: no console session is kept, a sign-in is needed
// A snapshot holds one reading per source and the time it was taken. No snapshot yet means loading.
// magpie knows nothing of the Inco account but what its key spent, so Inco's own figures come from its console,
// read by inco.mjs (its header says how).
import { exec, readTextFile, home, appHome, shared, setShared } from "herdr";

export const SNAPSHOT = "usage.snapshot";
export const POLL_MS = 60_000;
// The console is three page loads: read it less often than magpie, which answers from memory.
const INCO_MS = 5 * 60_000;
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

let pending = null;

/** Reads both sources and publishes the snapshot to every copy. Concurrent callers share one read.
 *  `fresh` makes magpie ask the vendors now, which takes seconds: for a person's click, not a poll. */
export function refresh({ fresh = false } = {}) {
  pending ??= (async () => {
    let quotas, limit;
    try {
      const gw = await gateway();
      [quotas, limit] = await Promise.all([readQuotas(gw, !fresh).catch(failed), readLimit(gw).catch(failed)]);
    } catch (e) {
      console.log(`usage: ${e?.message ?? e}`);
      quotas = limit = failed(e);
    }
    const last = snapshot()?.inco;
    const inco = !fresh && last?.state === "ready" && Date.now() - last.at < INCO_MS ? last : await readInco().catch(failed);
    for (const r of [quotas, limit, inco]) if (r.state === "failed") console.log(`usage: ${r.cause}`);
    setShared(SNAPSHOT, { at: Date.now(), quotas, limit, inco });
  })().finally(() => { pending = null; });
  return pending;
}

export const snapshot = () => shared(SNAPSHOT) ?? null;

/** Accounts grouped by provider, the user's four first, in the order magpie gave otherwise. */
const ORDER = ["claude", "codex", "gemini", "inco"];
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
