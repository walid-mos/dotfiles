// What the views share: the snapshot of the Pots (shared "fleet.data"), the poller that refreshes it,
// what is picked, and the commands the views run.
import { agents, appHome, exec, focused, hc, layout, machines, notify, panes, run, setShared, shared, spaces, terminals, window } from "herdr";
import * as pots from "./pots.js";
import { PAST, build, failed, holds, rowId } from "./model.js";

const DATA = "fleet.data", VERSION = 5, TRACE_ERROR_VERSION = 2;
// How often each machine is asked: its bots and children, then the slower listings (wakes, routines, context).
const FAST = 30000, SLOW = 300000, RECHECK = 3600000, DISCOVER = 60000;
// How often the poller looks at whether a round is due: a window that shows again is asked about without a long wait.
const TICK = 5000;
const WAKES = 70, BATCH = 8;

const empty = () => ({ v: VERSION, self: null, error: null, discovery: null, links: {}, machines: {}, errors: {}, exits: [] });
export const data = () => { const value = shared(DATA); return value?.v === VERSION ? value : empty(); };
const change = edit => { const next = JSON.parse(JSON.stringify(data())); edit(next); setShared(DATA, next); };

// One round trip per machine: each listing between a "@@name" line and its "@@exit code" line.
const part = (name, command) => `echo "@@${name}"; ${command} 2>&1; echo "@@exit $?"`;
const script = slow => [
  `if ! command -v pots >/dev/null 2>&1; then echo "@@nopots"; exit 0; fi`,
  part("status", "pots status"), part("children", "pots children"),
  ...(slow ? [part("routines", "pots routine list"), part("context", "pots context"), part("trace", `pots trace -n ${WAKES}`),
    part("tz", "date +%z")] : []),
].join("\n");
const traceLines = [
  "ERROR",
  "send send=[^ ]+ to=discord:[^ ]+ +result=sent ",
  "call channel=discord method=PATCH /channels/[0-9]+/messages/[0-9]+ ",
  "^content\\[BASE_TYPE_MAX_LENGTH\\]",
  "^[ │├└─]*generation (request|retry|prepare) → ",
  "^[ │├└─]*model [^ ]+, .* out, (stop|toolUse)  ",
].join("|");
const errorsScript = ids => ids.map(id => `echo "@@errors ${id}"; if trace=$(pots trace ${id} 2>&1); then printf '%s\\n' "$trace" | grep -E '${traceLines}'; echo "@@exit 0"; else printf '%s\\n' "$trace"; echo "@@exit 1"; fi`).join("\n");

function parts(stdout) {
  const out = {};
  let current = null;
  for (const line of stdout.split("\n")) {
    const m = /^@@(\w+)(?: (.*))?$/.exec(line);
    if (!m) { current?.lines.push(line); continue; }
    if (m[1] === "exit") { if (current) current.exit = Number(m[2]); current = null; continue; }
    current = { lines: [], exit: 0, arg: m[2] ?? "" };
    (out[m[1]] ??= []).push(current);
  }
  return out;
}

export class Poller {
  constructor(cx) {
    this.running = new Set();
    this.live = null;
    this.asked = 0;
    this.discovering = false;
    this.discoveredAt = 0;
    this.lastDiscoveryError = null;
    cx.timer.every(TICK, cx => { if (visible() && Date.now() - this.asked >= FAST) this.poll(cx); });
    this.poll(cx);
  }

  async discover(force = false) {
    if (this.discovering || (!force && Date.now() - this.discoveredAt < DISCOVER)) return false;
    this.discovering = true;
    try {
      const got = await exec("/usr/bin/python3", [`${appHome()}/mods/fleet/discover-pots.py`], { timeout: 180000 });
      const stderr = (got.stderr ?? "").trim();
      if (stderr) console.log("fleet: discover stderr", stderr);
      if (got.code !== 0) {
        const detail = stderr.split("\n")[0] || (got.stdout ?? "").trim().split("\n")[0] || "no output";
        throw new Error(`discover-pots.py exited ${got.code}: ${detail}`);
      }
      let res;
      try {
        res = JSON.parse(got.stdout);
      } catch (parseErr) {
        throw new Error(`discover-pots.py returned invalid JSON: ${parseErr.message}`);
      }
      if (!res || typeof res !== "object") throw new Error("discover-pots.py returned non-object JSON");
      const added = Array.isArray(res.added) ? res.added : [];
      const removed = Array.isArray(res.removed) ? res.removed : [];
      const skipped = Array.isArray(res.skipped) ? res.skipped : [];
      const errors = Array.isArray(res.errors) ? res.errors : [];
      if (res.busy || added.length || removed.length || skipped.length || errors.length) {
        console.log("fleet: discover", JSON.stringify({ busy: Boolean(res.busy), added, removed, skipped, errors }));
      }
      if (res.busy) return false;
      const now = Date.now();
      this.discoveredAt = now;
      change(next => {
        next.discovery = { at: now, errors, skipped };
        for (const name of removed) delete next.machines[name];
      });
      if (errors.length) {
        const joined = errors.join("\n");
        if (joined !== this.lastDiscoveryError) {
          this.lastDiscoveryError = joined;
          notify({ title: "Fleet: Pot discovery failed", body: joined, level: "error" });
        }
      } else {
        this.lastDiscoveryError = null;
      }
      if (added.length) notify({ title: "Fleet: Pot discovered", body: `Added ${added.join(", ")}`, level: "info" });
      if (removed.length) notify({ title: "Fleet: destroyed Pot removed", body: `Removed ${removed.join(", ")}`, level: "info" });
      return Boolean(added.length || removed.length);
    } catch (error) {
      const msg = String(error?.message ?? error);
      console.log("fleet: discover failed", String(error?.stack ?? error));
      const now = Date.now();
      this.discoveredAt = now;
      change(next => { next.discovery = { at: now, errors: [msg], skipped: [] }; });
      if (msg !== this.lastDiscoveryError) {
        this.lastDiscoveryError = msg;
        notify({ title: "Fleet: Pot discovery failed", body: msg, level: "error" });
      }
      return false;
    } finally {
      this.discovering = false;
    }
  }

  poll(cx, { force = false } = {}) {
    this.asked = Date.now();
    cx.spawn(async () => {
      try {
        await this.discover(force);
        await this.links();
        const self = data().self;
        const remote = [...new Set([...machines().map(m => m.name), ...Object.keys(data().links)])].filter(name => name && name !== self);
        await Promise.all([this.exits(), this.machine(null, self), ...remote.map(name => this.machine(name, name))]);
        if (data().error) change(next => { next.error = null; });
      } catch (error) {
        console.log("fleet: poll failed", String(error?.stack ?? error));
        change(next => { next.error = String(error?.message ?? error); });
      }
    });
  }

  // Which machines answer, and this computer's name.
  async links() {
    const listed = await hc(["machine", "ls"]);
    if (listed.code !== 0) throw new Error(`hc machine ls exited ${listed.code}: ${listed.stderr.trim()}`);
    const links = Object.fromEntries(JSON.parse(listed.stdout).machines.map(m => [m.name, { state: m.state, since_ms: m.since_ms ?? null, why: m.why ?? null }]));
    let self = data().self;
    if (!self) {
      const host = await exec("hostname", ["-s"]);
      if (host.code !== 0 || !host.stdout.trim()) throw new Error(`hostname -s exited ${host.code}`);
      self = host.stdout.trim().toLowerCase();
    }
    if (JSON.stringify(links) !== JSON.stringify(data().links) || self !== data().self) change(next => { next.links = links; next.self = self; });
  }

  // A terminal that was live at the last poll and is gone now: herdr-core still knows how it ended, unless it was removed.
  async exits() {
    const now = new Map(terminals().filter(k => k.state === "live").map(k => [k.address, k]));
    const gone = this.live ? [...this.live.values()].filter(k => !now.has(k.address)) : [];
    this.live = now;
    const found = [];
    for (const k of gone) {
      const got = await hc(["get", k.address]);
      if (got.code !== 0) continue;
      const end = JSON.parse(got.stdout);
      if (end.state !== "live" && end.exit_code) found.push({ address: k.address, name: end.name ?? null, parent: k.parent ?? null, exit_code: end.exit_code, finished_ms: end.finished_ms ?? Date.now(), state: "finished" });
    }
    const from = Date.now() - PAST;
    if (found.length || data().exits.some(k => k.finished_ms < from)) change(next => { next.exits = [...next.exits, ...found].filter(k => k.finished_ms >= from); });
  }

  async machine(on, key) {
    if (!key || this.running.has(key)) return;
    const link = data().links[key];
    if (on && link && link.state !== "connected") return;
    const before = data().machines[key] ?? {};
    const started = Date.now();
    if (before.pots === false && started - before.checkedAt < RECHECK) return;
    const slow = !before.slowAt || started - before.slowAt >= SLOW;
    this.running.add(key);
    try {
      const result = await exec("bash", ["-lc", script(slow)], { on, timeout: slow ? 120000 : 45000 });
      const got = parts(result.stdout);
      if (got.nopots) { change(next => { next.machines[key] = { pots: false, checkedAt: started }; }); return; }
      if (!got.status) throw new Error(`no answer (exit ${result.code}): ${(result.stderr || result.stdout).trim().split("\n")[0] ?? ""}`);
      const failed = [];
      const text = name => {
        const p = got[name]?.[0];
        if (!p) return null;
        if (p.exit !== 0) { failed.push(`${name} exited ${p.exit}: ${p.lines.find(l => l.trim()) ?? ""}`); return null; }
        return p.lines.join("\n");
      };
      const patch = { pots: true, fastAt: started };
      const status = text("status"), children = text("children");
      if (status !== null) { patch.status = pots.parseStatus(status); patch.statusText = status.trimEnd(); }
      if (children !== null) { const c = pots.parseChildren(children); patch.children = c.children; patch.unparsed = c.unparsed; patch.childrenText = children.trimEnd(); }
      if (slow) {
        const routines = text("routines"), context = text("context"), trace = text("trace"), tz = text("tz");
        const offset = tz === null ? null : pots.offsetMinutes(tz.trim());
        if (routines !== null) patch.routines = pots.parseRoutines(routines).routines;
        if (context !== null) patch.context = pots.parseContext(context);
        if (trace !== null && offset !== null) {
          const from = started - PAST;
          patch.wakes = pots.parseTrace(trace, offset).wakes.filter(w => w.error || w.at + w.seconds * 1000 >= from);
        } else if (trace !== null) failed.push(`date +%z printed ${JSON.stringify(tz)}`);
        patch.slowAt = started;
      }
      patch.error = failed.length ? failed.join("; ") : null;
      change(next => { next.machines[key] = { ...next.machines[key], ...patch }; });
      if (slow) await this.classify(on, key);
    } catch (error) {
      change(next => { next.machines[key] = { ...next.machines[key], error: String(error?.message ?? error) }; });
    } finally {
      this.running.delete(key);
    }
  }

  // An unresolved ChatGPT cut can gain a successful retry after its trace was first read.
  async classify(on, key) {
    const known = data().errors;
    const ids = (data().machines[key]?.wakes ?? [])
      .filter(w => w.error && /^[0-9a-f]{12}$/.test(w.id))
      .filter(w => {
        const summary = known[w.id];
        return summary?.version !== TRACE_ERROR_VERSION ||
          (summary.serious && summary.text.startsWith("ChatGPT: connection lost mid-reply"));
      })
      .map(w => w.id)
      .slice(-4 * BATCH);
    for (let end = ids.length; end > 0; end -= BATCH) {
      const batch = ids.slice(Math.max(0, end - BATCH), end);
      const result = await exec("bash", ["-lc", errorsScript(batch)], { on, timeout: 120000 });
      const got = parts(result.stdout).errors ?? [];
      if (!got.length) throw new Error(`pots trace gave no answer (exit ${result.code})`);
      change(next => {
        for (const p of got) {
          const lines = p.lines.filter(l => l.trim());
          const summary = p.exit === 0 && lines.some(line => line.includes("ERROR "))
            ? pots.parseTraceErrors(lines)
            : { serious: true, text: p.exit === 0 ? "see its trace" : `could not read trace: ${lines[0] ?? "pots trace failed"}` };
          next.errors[p.arg] = { ...summary, version: TRACE_ERROR_VERSION };
        }
        const kept = new Set(Object.values(next.machines).flatMap(m => (m.wakes ?? []).map(w => w.id)));
        for (const id of Object.keys(next.errors)) if (!kept.has(id)) delete next.errors[id];
      });
    }
  }
}

/** Everything the views draw, from Herdr's live data and the snapshot. */
export function model(now = Date.now()) {
  const d = data();
  const self = d.self ?? "this computer";
  const remote = [...new Set([...machines().map(m => m.name), ...Object.keys(d.links)])].filter(name => name && name !== self);
  const names = [self, ...remote];
  const finished = {};
  for (const k of d.exits) (finished[k.address.includes("/") ? k.address.split("/")[0] : self] ??= []).push(k);
  return { ...build({ now, self, machines: names, links: d.links, spaces: spaces(), agents: agents(), terminals: terminals(), panes: panes(),
    finished, pots: d.machines, errors: d.errors, seen: shared("fleet.seen") ?? {}, pick: picked(), view: shared("fleet.view") ?? null }), self, names, data: d };
}

/** Shows the agents ("agents") or a Pot (its name) in the sidebar. */
export const setView = key => setShared("fleet.view", key);
/** Shows the next view of the switch (`by` 1) or the previous one (-1). */
export function cycleView(by) {
  const m = model();
  const at = m.tabs.findIndex(tab => tab.key === m.view);
  setView(m.tabs[(at + by + m.tabs.length) % m.tabs.length].key);
}

/** Whether a section or a folder is folded: as the person left it, else as it starts. */
export const isShut = (key, start) => (shared("fleet.folds") ?? {})[key] ?? start;
export const toggleFold = (key, start) => setShared("fleet.folds", { ...(shared("fleet.folds") ?? {}), [key]: !isShut(key, start) });

/**
 * The shown view's sections that have rows, each with the rows that show (none in a folded section, none in a folded
 * folder), `shut` as it is now and `start` as it starts.
 */
export function shownSections(m) {
  return m.sections.filter(s => s.rows.length).map(s => {
    if (isShut(s.fold, s.shut)) return { ...s, start: s.shut, shut: true, rows: [] };
    const closed = new Set();
    const rows = s.rows.filter(r => {
      const hidden = Boolean(r.in) && closed.has(r.in);
      if (r.kind === "folder" && (hidden || isShut(r.fold, r.shut))) closed.add(r.fold);
      return !hidden;
    });
    return { ...s, start: s.shut, shut: false, rows };
  });
}

const find = (node, id) => { if (node?.id === id) return node; for (const child of node?.children ?? []) { const hit = find(child, id); if (hit) return hit; } return null; };
const showStage = name => { if (find(layout(), "stage-body")?.active !== name) run("layout.select", { stack: "stage-body", child: name }); };
export const visible = () => window()?.visible !== false;

/** The timeline is a block of the layout: Herdr keeps whether it is shown, with the layout's other clicks. */
export const timelineShown = () => { const node = find(layout(), "timeline"); return Boolean(node) && !node.hidden; };
export const toggleTimeline = () => run("layout.toggle", { id: "timeline" });
/** The bottom panel's two heights: compact (the hour's charts only) and full (axes and every figure). */
export const PANEL_COMPACT = 200, PANEL_FULL = 360;
/** Gives the bottom panel its compact height (`full` false) or its full one. */
export const sizePanel = full => run("layout.resize", { id: "timeline", px: full ? PANEL_FULL : PANEL_COMPACT });

/** Where a Pot keeps its records on its machine, or null while its status has not said. */
export function database(pot) {
  const home = pot?.status?.home, bot = pot?.status?.bots?.[0]?.name;
  return home && bot ? `${home}/bots/${bot}/bot.sqlite` : null;
}

/**
 * What the stage shows that is not a terminal: { type: "pot" | "child" | "errors", machine, id?, at?, since?, pane }.
 * For "errors", `id` and `at` are the failed wake whose trace is shown and `since` is where the list starts: the time
 * up to which the Pot's failed wakes were seen before these were opened.
 */
export const picked = () => shared("fleet.pick") ?? null;

/** The row of what the stage shows: the picked Pot, child or failed wakes, else the focused terminal. */
export const currentId = () => { const pick = picked(); return pick ? rowId(pick) : focused()?.terminal ? `t:${focused().terminal}` : null; };

/** Opens what a row stands for. A terminal goes to Herdr's own tab view; the rest to the detail view. */
export function open(pick) {
  if (!pick) return;
  if (pick.type === "peek") { run("terminal.peek", { terminal: pick.terminal }); return; }
  if (pick.type === "pane") {
    if (picked()) setShared("fleet.pick", null);
    showStage("main");
    run("pane.focus", { pane: pick.pane });
    return;
  }
  if (pick.type === "errors") {
    // Opening a Pot's failed wakes is what marks them seen. Another wake of the list keeps where the list starts.
    const before = picked();
    const seen = shared("fleet.seen") ?? {};
    const since = before?.type === "errors" && before.machine === pick.machine ? before.since ?? 0 : seen[pick.machine] ?? 0;
    const latest = failed(data().machines[pick.machine], data().errors, since).at(-1);
    if (latest && latest.at > (seen[pick.machine] ?? 0)) setShared("fleet.seen", { ...seen, [pick.machine]: latest.at });
    setShared("fleet.pick", { ...pick, since, pane: focused()?.pane ?? null });
  } else setShared("fleet.pick", { ...pick, pane: focused()?.pane ?? null });
  showStage("detail");
}

/** Back to the terminals once the person moves Herdr's focus elsewhere (a key, a click in a pane). */
export function followFocus() {
  const pick = picked();
  if (!pick || (focused()?.pane ?? null) === pick.pane) return;
  setShared("fleet.pick", null);
  showStage("main");
}

/** A terminal on that machine, running `command` when one is given: in the space Herdr already has there, else in a new one. */
export function shell(machine, self, command) {
  const there = spaces().find(s => (s.machine ?? self) === machine);
  // A login shell, as the machine's own terminals are: `pots` is on its path only.
  const program = command ? { argv: ["bash", "-lc", command] } : {};
  if (picked()) setShared("fleet.pick", null);
  showStage("main");
  if (there && command) run("tab.new", { space: there.id, name: command, ...program });
  else if (there) run("space.select", { id: there.id });
  else run("space.new", { name: machine, machine: machine === self ? "" : machine, ...(command ? { tab: command, ...program } : {}) });
}

/** A terminal in a folder of the queue: a tab in that folder's space, or a new space on its machine when it has none. */
export function terminalIn(folder, self) {
  if (picked()) setShared("fleet.pick", null);
  showStage("main");
  const at = folder.cwd ? { folder: folder.cwd } : {};
  if (folder.space && spaces().some(s => s.id === folder.space)) run("tab.new", { space: folder.space, ...at });
  else run("space.new", { machine: folder.machine === self ? "" : folder.machine, ...at });
}

/** Marks the failed wakes of these machines seen without opening them; the stage leaves the ones it was showing. */
export function dismiss(names) {
  const seen = { ...(shared("fleet.seen") ?? {}) };
  for (const name of names) {
    const latest = failed(data().machines[name], data().errors, seen[name] ?? 0).at(-1);
    if (latest) seen[name] = latest.at;
  }
  setShared("fleet.seen", seen);
  const pick = picked();
  if (pick?.type === "errors" && names.includes(pick.machine)) { setShared("fleet.pick", null); showStage("main"); }
}

/** Moves the pick to the next or the previous row of the shown view that opens something, a Pot's card first. */
export function step(by) {
  const m = model();
  const rows = [...(m.card ? [m.card] : []), ...shownSections(m).flatMap(s => s.rows)].filter(r => r.pick && r.pick.type !== "peek");
  if (!rows.length) return;
  const current = currentId();
  const at = rows.findIndex(r => holds(r, current));
  open(rows[((at < 0 ? (by > 0 ? -1 : 0) : at) + by + rows.length) % rows.length].pick);
}
