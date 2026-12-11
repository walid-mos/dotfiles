// What the views share: the snapshot of the Pots (shared "fleet.data"), the poller that refreshes it,
// what is picked, and the commands the views run.
import { agents, exec, focused, hc, layout, machines, panes, run, setShared, shared, spaces, terminals, window } from "herdr";
import * as pots from "./pots.js";
import { PAST, build } from "./model.js";

const DATA = "fleet.data", VERSION = 2;
// How often each machine is asked: its bots and children, then the slower listings (wakes, routines, context, load).
const FAST = 30000, SLOW = 300000, RECHECK = 3600000;
const WAKES = 70, BATCH = 8;

const empty = () => ({ v: VERSION, self: null, error: null, links: {}, machines: {}, errors: {}, exits: [] });
export const data = () => { const value = shared(DATA); return value?.v === VERSION ? value : empty(); };
const change = edit => { const next = JSON.parse(JSON.stringify(data())); edit(next); setShared(DATA, next); };

// One round trip per machine: each listing between a "@@name" line and its "@@exit code" line.
const part = (name, command) => `echo "@@${name}"; ${command} 2>&1; echo "@@exit $?"`;
const script = slow => [
  `if ! command -v pots >/dev/null 2>&1; then echo "@@nopots"; exit 0; fi`,
  part("status", "pots status"), part("children", "pots children"),
  ...(slow ? [part("routines", "pots routine list"), part("context", "pots context"), part("trace", `pots trace -n ${WAKES}`),
    part("tz", "date +%z"), part("uptime", "uptime"), part("mem", "free -m")] : []),
].join("\n");
const errorsScript = ids => ids.map(id => `echo "@@errors ${id}"; pots trace ${id} 2>&1 | grep -F ERROR | head -60; echo "@@exit 0"`).join("\n");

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
    cx.timer.every(FAST, cx => { if (window()?.visible !== false) this.poll(cx); });
    this.poll(cx);
  }

  poll(cx) {
    cx.spawn(async () => {
      try {
        await this.links();
        const self = data().self;
        await Promise.all([this.exits(), this.machine(null, self), ...machines().filter(m => m.name).map(m => this.machine(m.name, m.name))]);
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
        const routines = text("routines"), context = text("context"), trace = text("trace"), tz = text("tz"), uptime = text("uptime"), mem = text("mem");
        const offset = tz === null ? null : pots.offsetMinutes(tz.trim());
        if (routines !== null) patch.routines = pots.parseRoutines(routines).routines;
        if (context !== null) patch.context = pots.parseContext(context);
        if (trace !== null && offset !== null) {
          const from = started - PAST;
          patch.wakes = pots.parseTrace(trace, offset).wakes.filter(w => w.error || w.at + w.seconds * 1000 >= from);
        } else if (trace !== null) failed.push(`date +%z printed ${JSON.stringify(tz)}`);
        if (uptime !== null) patch.load = pots.parseLoad(uptime);
        if (mem !== null) patch.mem = pots.parseMem(mem);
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

  // Why each failed wake failed: the ERROR lines of its trace, read once per wake.
  async classify(on, key) {
    for (let round = 0; round < 4; round++) {
      const known = data().errors;
      const ids = (data().machines[key]?.wakes ?? []).filter(w => w.error && !(w.id in known) && /^[0-9a-f]{12}$/.test(w.id)).map(w => w.id).slice(-BATCH);
      if (!ids.length) return;
      const result = await exec("bash", ["-lc", errorsScript(ids)], { on, timeout: 120000 });
      const got = parts(result.stdout).errors ?? [];
      if (!got.length) throw new Error(`pots trace gave no answer (exit ${result.code})`);
      change(next => {
        for (const p of got) {
          const lines = p.lines.filter(l => l.trim());
          next.errors[p.arg] = lines.length ? pots.parseTraceErrors(lines) : { serious: true, text: "see its trace" };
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
  const names = [self, ...machines().map(m => m.name).filter(Boolean)];
  const finished = {};
  for (const k of d.exits) (finished[k.address.includes("/") ? k.address.split("/")[0] : self] ??= []).push(k);
  return { ...build({ now, self, machines: names, links: d.links, spaces: spaces(), agents: agents(), terminals: terminals(), panes: panes(),
    finished, pots: d.machines, errors: d.errors, seen: shared("fleet.seen") ?? {}, filter: shared("fleet.machine") ?? null }), self, names, data: d };
}

const find = (node, id) => { if (node?.id === id) return node; for (const child of node?.children ?? []) { const hit = find(child, id); if (hit) return hit; } return null; };
export const node = id => find(layout(), id);
export const viewName = () => node("views")?.active === "wall" ? "wall" : "focus";
export const showView = name => { if (viewName() !== name) run("layout.select", { stack: "views", child: name }); };
const showStage = name => { if (node("stage-body")?.active !== name) run("layout.select", { stack: "stage-body", child: name }); };

/** What the stage shows that is not a terminal: { type: "pot" | "child" | "errors", machine, id?, at?, pane }. */
export const picked = () => shared("fleet.pick") ?? null;

/** Opens what a row or a card stands for. A terminal goes to Herdr's own tab view; the rest to the detail view. */
export function open(pick) {
  if (!pick) return;
  if (pick.type === "peek") { run("terminal.peek", { terminal: pick.terminal }); return; }
  showView("focus");
  if (pick.type === "pane") {
    if (picked()) setShared("fleet.pick", null);
    showStage("main");
    run("pane.focus", { pane: pick.pane });
    return;
  }
  setShared("fleet.pick", { ...pick, pane: focused()?.pane ?? null });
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

export function markSeen(machine, at) {
  setShared("fleet.seen", { ...(shared("fleet.seen") ?? {}), [machine]: at });
  setShared("fleet.pick", null);
  showStage("main");
}

/** Moves the pick to the next or the previous row that opens something. */
export function step(by) {
  const rows = model().sections.flatMap(s => s.rows).filter(r => r.pick && r.pick.type !== "peek");
  if (!rows.length) return;
  const pick = picked();
  const current = pick ? `${pick.type}:${pick.machine}:${pick.id ?? ""}` : `pane:${focused()?.pane}`;
  const at = rows.findIndex(r => (r.pick.type === "pane" ? `pane:${r.pick.pane}` : `${r.pick.type}:${r.pick.machine}:${r.pick.id ?? ""}`) === current);
  open(rows[((at < 0 ? (by > 0 ? -1 : 0) : at) + by + rows.length) % rows.length].pick);
}
