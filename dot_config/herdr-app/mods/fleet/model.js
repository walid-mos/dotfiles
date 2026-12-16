// Turns what Herdr and the Pots report into what the window shows: the sidebar's views (the agents of every machine
// that is not a Pot, then each Pot) and the timeline's lanes. Pure (no Herdr import): every input is passed in.
import { occurrences } from "./pots.js";

/** The timeline shows this much of the past and of the future. */
export const PAST = 14 * 3600000, FUTURE = 8 * 3600000;

const URGENCY = { blocked: 3, working: 2, done: 1, idle: 0 };
const urgent = (a, b) => (URGENCY[b] ?? 0) > (URGENCY[a] ?? 0) ? b : a;
const bare = address => address.slice(address.lastIndexOf("/") + 1);
export const machineOf = (address, self) => address.includes("/") ? address.slice(0, address.indexOf("/")) : self;
// The same title rule as Herdr's own agents list: a leading status mark is not part of the name.
const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]️?(?=\s)|(?!(?:\p{Emoji}️|[#*]⃣))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();
export function nativeAgentTitle(agent, cwd) {
  const folder = cwd?.split("/").at(-1);
  let title = clean(agent.title).replace(/^π\s*-\s*/u, "");
  if (agent.app === "pi" && folder && title.endsWith(` - ${folder}`)) title = title.slice(0, -folder.length - 3);
  return title && ![agent.address, bare(agent.address), project(cwd), folder, agent.program?.name].includes(title) ? title : null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : word === "child" ? "ren" : "s"}`;
// What woke a Pot, in the words of `pots trace`, said plainly.
const KIND = { timer: "a wake it set itself", relevant: "a message it judged relevant", steer: "a message while it worked", interaction: "a message for it", routine: "a routine" };
const cut = (text, max) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** How long, as the queue writes it: "14 s", "5 min", "2.5 h", "10 h", "3 d". */
export function span(ms) {
  const s = Math.max(0, ms / 1000);
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 36000) return `${(s / 3600).toFixed(1).replace(/\.0$/, "")} h`;
  return s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
}

const two = n => String(n).padStart(2, "0");
export const clock = ms => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The time when it is today, else the day: "16:44", "9 Dec". */
export function when(ms, now) {
  const d = new Date(ms), n = new Date(now);
  return d.toDateString() === n.toDateString() ? clock(ms) : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** A moment, with its day when it is not today: "16:44", "9 Dec 16:44". */
export function stamp(ms, now) {
  const d = new Date(ms);
  return d.toDateString() === new Date(now).toDateString() ? clock(ms) : `${d.getDate()} ${MONTHS[d.getMonth()]} ${clock(ms)}`;
}

/** The day a moment is in, as a heading says it: "Today", "Yesterday", "10 Dec". */
function day(ms, now) {
  const midnight = at => { const d = new Date(at); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const back = Math.round((midnight(now) - midnight(ms)) / 86400000);
  if (back === 0) return "Today";
  if (back === 1) return "Yesterday";
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The folder a terminal works in, as a row names it: "infrastructure"; under a hidden folder, with it: ".pi/agent". */
export function project(cwd) {
  if (!cwd) return null;
  const parts = cwd.split("/").filter(Boolean);
  if (!parts.length) return "/";
  const last = parts.at(-1);
  return parts.length > 1 && parts.at(-2).startsWith(".") ? `${parts.at(-2)}/${last}` : last;
}

/** The ticket keys a name carries, so a worker terminal finds the child it works for: "api-da-217" and "DA-217 rerun" share "da217". */
export function tickets(text) {
  const keys = new Set();
  for (const m of String(text ?? "").matchAll(/(?<![a-z0-9])([a-z]{2,10})[-_]?(\d{2,6})(?![a-z0-9])/gi)) keys.add(`${m[1]}${m[2]}`.toLowerCase());
  return keys;
}

/** "Its model's last request failed (why); it tries again in 2 min." -> the short form the queue writes. */
function shortWarn(warn) {
  const m = /it tries again in (.+?)\.?$/.exec(warn);
  return m ? `model request failed, tries again in ${m[1]}` : warn;
}

export const rowId = pick => pick.type === "pot" ? `p:${pick.machine}` : pick.type === "child" ? `c:${pick.machine}/${pick.id}`
  : pick.type === "errors" ? `e:${pick.machine}/${pick.id}` : `t:${pick.terminal}`;
/** Whether a row stands for what has this id: the row of a cause stands for each failed wake it counts. */
export const holds = (row, id) => row.id === id || Boolean(row.ids?.includes(id));

/** The failed wakes of a Pot the person has not seen: the ones after `since`, whose error the bot did not carry on from. */
export const failed = (pot, errors, since) => (pot?.wakes ?? []).filter(w => w.error && w.at > since && errors[w.id]?.serious !== false);

// nodes: [{ row, kids: [node] }] -> the rows in order, each with its depth (1 for what is directly under its parent).
const nest = (nodes, d = 1) => nodes.flatMap(n => [{ ...n.row, d }, ...nest(n.kids ?? [], d + 1)]);

// A row counts when it stands for something of its own: not a terminal started by what is above it, not a folder,
// not a stale copy.
const counted = row => row.kind !== "worker" && row.kind !== "folder" && !row.faded;
const section = (key, label, tone, rows, extra = {}) => ({ key, label, tone, rows, count: rows.filter(counted).length, note: null, fold: key, shut: false, action: null, ...extra });

/**
 * input: { now, self, machines: [name], links: {name: {state, since_ms, why}}, spaces, agents, terminals, panes,
 *          finished: {name: [terminal]}, pots: {name: pot}, errors: {traceId: {serious, text}}, seen: {name: ms},
 *          pick (what the stage shows, or null), view ("agents" or a Pot's name; null for the agents) }
 *
 * A row is one line: { id, machine, s (state), t (title), sub (what follows the title, when there is room),
 * warn (sub is a problem), meta (right-hand text), tip (what a hover says), d (how deep it is under what started it), faded,
 * quiet, indent, kind ("pot" | "child" | "agent" | "terminal" | "worker" | "error" | "machine" | "routine" | "folder"),
 * program (what draws its icon), chip (a child's id), count (a figure after the title), pick (what a click opens),
 * ids (the other ids it stands for), fold (a folder's key), shut (whether that folder starts folded), icon (a
 * folder's), in (the key of the folder it is in), tab (the Herdr tab its pane is in), hue (see byTab) }.
 *
 * A section: { key, label, tone (a theme colour, or null), note (said after the label in place of its count while the
 * section is folded), rows,
 * count, fold (its key), shut (whether it starts folded), action ("seen": its failed wakes can be marked seen) }.
 *
 * A Pot's card is a row with the Pot's own facts: { role, model, channels, gateway, context, say (its state in words),
 * why (why it cannot work), warns, next (its next routine), lane (its lane of the timeline) }.
 *
 * Returns { tabs: [{ key, label, pot, needs, working, alarm, tip }] (the switch: the agents, then each Pot),
 * view (the key shown), sections and card (the shown view's: a Pot's card, or null for the agents), rows (every
 * view's rows and cards, to find one by its id), order (the agents, for Herdr's agent navigation), lanes, next,
 * from, to }.
 */
export function build(input) {
  const { now, self, machines, links, spaces, agents, terminals, panes, finished, pots, errors, seen, pick: shown = null, view: asked = null } = input;
  const from = now - PAST, to = now + FUTURE;
  const tabsById = new Map(spaces.flatMap(space => space.tabs.map(tab => [tab.id, tab])));
  const spaceOfTab = new Map(spaces.flatMap(space => space.tabs.map(tab => [tab.id, space.id])));
  const places = new Map(spaces.flatMap(space => space.tabs.map(tab => [tab.id, `${space.name} / ${tab.name}`])));
  const paneCounts = new Map();
  for (const pane of panes) paneCounts.set(pane.tab, (paneCounts.get(pane.tab) ?? 0) + 1);
  const terminalOf = new Map(terminals.map(terminal => [terminal.address, terminal]));
  const paneOf = new Map(panes.filter(p => p.terminal).map(p => [p.terminal, p]));
  const paneById = new Map(panes.map(p => [p.pane, p]));
  const listed = new Map(agents.map(a => [a.address, a]));
  const agentTitle = a => {
    const pane = paneById.get(a.pane);
    const tab = tabsById.get(a.tab);
    return pane?.name || (paneCounts.get(a.tab) === 1 && tab?.named ? tab.name : null)
      || nativeAgentTitle(a, pane?.cwd) || terminalOf.get(a.address)?.labels?.["agent.title"];
  };
  const potMachines = machines.filter(name => pots[name]?.pots);
  const isPot = new Set(potMachines);
  // A machine nobody has asked about yet counts as reachable: only a refused connection says otherwise.
  const reachable = name => name === self || !links[name] || links[name].state === "connected";

  // Families: what each terminal started, live or exited with an error since the timeline's start.
  const families = new Map();
  const adopt = k => { if (!families.has(k.parent)) families.set(k.parent, []); families.get(k.parent).push(k); };
  for (const k of terminals) if (k.parent && k.state === "live") adopt(k);
  for (const [name, list] of Object.entries(finished)) for (const k of list) {
    if (k.parent) adopt({ ...k, parent: name === self || k.parent.includes("/") ? k.parent : `${name}/${k.parent}` });
  }
  const pick = k => paneOf.has(k.address) ? { type: "pane", pane: paneOf.get(k.address).pane, terminal: k.address } : { type: "peek", terminal: k.address };
  const helperRow = k => {
    const exited = k.state !== "live";
    return {
      id: `t:${k.address}`, machine: machineOf(k.address, self), kind: "worker", program: k.program ?? null,
      s: exited ? "exit" : k.status === "working" ? "working" : k.status === "blocked" || k.status === "error" ? "blocked" : "run",
      t: k.name || k.template || k.program?.name || bare(k.address), sub: "", meta: exited ? `exit ${k.exit_code}` : "",
      tip: exited ? `${k.address} exited with ${k.exit_code} at ${clock(k.finished_ms)}` : k.address, exited, pick: exited ? null : pick(k),
    };
  };
  // What a terminal started: the live ones, then the ones that exited with an error, folded in one line.
  const helperNodes = address => {
    const kids = families.get(address) ?? [];
    const nodes = kids.filter(k => k.state === "live").map(k => ({ row: helperRow(k), kids: helperNodes(k.address) }));
    const gone = kids.filter(k => k.state !== "live");
    if (gone.length) {
      const fold = `x:${address}`;
      nodes.push({
        row: { id: fold, kind: "folder", fold, shut: true, machine: machineOf(address, self), s: "none", t: `${plural(gone.length, "terminal")} exited`, sub: "", meta: "",
          tip: gone.map(k => `${k.name || bare(k.address)}: exit ${k.exit_code} at ${clock(k.finished_ms)}`).join("\n"), pick: null },
        kids: gone.map(k => ({ row: { ...helperRow(k), in: fold } })),
      });
    }
    return nodes;
  };
  const helpers = address => nest(helperNodes(address));
  const nested = new Set();
  const mark = address => { for (const k of families.get(address) ?? []) { nested.add(k.address); mark(k.address); } };
  for (const a of agents) mark(a.address);

  // The agents view holds the machines that are not Pots. Each entry is a row followed by the rows under it.
  const lists = { blocked: [], working: [], done: [], idle: [] };
  const offline = new Map(machines.filter(name => !isPot.has(name) && !reachable(name)).map(name => [name, []]));
  // A Pot machine's own panes: the terminals the person opened there.
  const yours = Object.fromEntries(potMachines.map(name => [name, []]));
  const order = [];
  // Rows of another computer say its name.
  const away = (machine, rest) => [machine === self ? null : machine, rest].filter(Boolean).join(" · ");
  // `state` picks the section: an agent's is the most urgent of its own and its helpers', while each row draws its own.
  const file = (row, kids, state = row.s) => {
    const entry = [row, ...kids];
    if (isPot.has(row.machine)) yours[row.machine].push(entry);
    else if (offline.has(row.machine)) offline.get(row.machine).push(entry);
    else lists[state in lists ? state : "idle"].push(entry);
  };

  for (const a of agents) {
    if (nested.has(a.address)) continue;
    const machine = machineOf(a.address, self);
    const kids = helpers(a.address);
    const state = kids.filter(k => k.kind === "worker" && !k.exited).reduce((top, k) => urgent(top, k.s === "run" ? "idle" : k.s), a.status);
    const pane = paneById.get(a.pane);
    const folder = project(pane?.cwd);
    const app = a.program?.name ?? a.app ?? "Agent";
    const place = `${a.space_name} / ${a.tab_name}`;
    order.push(a.address);
    file({
      id: `t:${a.address}`, machine, s: a.status, kind: "agent", program: a.program ?? null, address: a.address, tab: a.tab, project: folder, cwd: pane?.cwd ?? null, branch: pane?.branch ?? null,
      t: agentTitle(a) || app, sub: away(machine, folder), meta: a.since ? span(now - a.since) : "", since: a.since,
      tip: ["Agent", app, machine, place, pane?.cwd, pane?.branch].filter(Boolean).join(" · "), pick: { type: "pane", pane: a.pane, terminal: a.address },
    }, kids, state);
  }

  // Terminals that report no status: the ones in a pane, then the ones nobody shows.
  for (const p of panes) {
    if (!p.terminal || listed.has(p.terminal)) continue;
    const machine = machineOf(p.terminal, self);
    const program = p.program?.name ?? "terminal";
    file({ id: `t:${p.terminal}`, machine, s: "idle", kind: "terminal", program: p.program ?? null, address: p.terminal, tab: p.tab, project: project(p.cwd), cwd: p.cwd ?? null, branch: p.branch ?? null,
      t: p.name || program, sub: away(machine, project(p.cwd)), meta: "", tip: ["Terminal", program, machine, places.get(p.tab), p.cwd].filter(Boolean).join(" · "),
      pick: { type: "pane", pane: p.pane, terminal: p.terminal } }, helpers(p.terminal));
  }
  // An attached pool session already has a row for its pane. Other terminals on that worker still have their own rows.
  const attached = new Set(panes.map(p => terminalOf.get(p.terminal)?.labels?.["vmfactory.attach"]).filter(Boolean));
  const workers = new Map();
  for (const k of terminals) {
    if (k.state !== "live" || listed.has(k.address) || paneOf.has(k.address) || nested.has(k.address) || attached.has(k.address)) continue;
    const machine = machineOf(k.address, self);
    if (isPot.has(machine)) { if (!workers.has(machine)) workers.set(machine, []); workers.get(machine).push(k); continue; }
    if (k.parent && paneOf.has(k.parent)) continue;
    file({ id: `t:${k.address}`, machine, s: "run", kind: "terminal", program: k.program ?? null, address: k.address, project: project(k.cwd), cwd: k.cwd ?? null, branch: null,
      t: k.name || k.program?.name || bare(k.address), sub: away(machine, "background"), meta: "", tip: `Background terminal · ${k.address}${k.cwd ? ` · ${k.cwd}` : ""}`, pick: pick(k) }, []);
  }

  // The timeline: one lane per machine. A Pot's card draws its own lane.
  const lanes = machines.map(name => {
    const pot = pots[name]?.pots ? pots[name] : null;
    const link = links[name];
    const lane = { name, self: name === self, pots: Boolean(pot), down: reachable(name) ? null : { since: link?.since_ms ?? null },
      role: pot?.status?.bots?.[0]?.role ?? null, wakes: [], runs: [], done: [], blocked: [], exits: [], due: [] };
    for (const a of agents) {
      if (machineOf(a.address, self) !== name || !a.since) continue;
      const label = agentTitle(a) || `${a.space_name} / ${a.tab_name}`;
      if (a.status === "working") lane.runs.push({ from: a.since, title: `${label} · working since ${clock(a.since)}` });
      else if (a.status === "blocked") lane.blocked.push({ at: a.since, title: `${label} · needs you since ${clock(a.since)}` });
      else if (a.since >= from) lane.done.push({ at: a.since, title: `${label} · finished at ${clock(a.since)}` });
    }
    for (const k of finished[name] ?? []) if (k.finished_ms >= from) lane.exits.push({ at: k.finished_ms, title: `${k.name || bare(k.address)} · exit ${k.exit_code} at ${clock(k.finished_ms)}` });
    if (pot) {
      const until = lane.down ? lane.down.since ?? pot.fastAt : now;
      const routines = new Set((pot.routines ?? []).map(r => r.name));
      // A wake's listing says a routine caused it, not which: the routine due at that minute is the one.
      const ran = (pot.routines ?? []).flatMap(r => r.offset === null ? [] : (occurrences(r.cron, from - 60000, now, r.offset) ?? []).map(at => ({ at, name: r.name })));
      for (const w of pot.wakes ?? []) {
        if (w.at + w.seconds * 1000 < from || w.at > until) continue;
        const routine = w.kind === "routine" ? ran.find(o => Math.abs(o.at - w.at) < 90000)?.name ?? null : null;
        lane.wakes.push({ ...w, serious: w.error && errors[w.id]?.serious !== false,
          title: `${clock(w.at)} · ${routine ? `routine ${routine}` : KIND[w.kind] ?? w.kind} · ${span(w.seconds * 1000)}` });
      }
      for (const c of pot.children ?? []) {
        if (c.age === null) continue;
        const at = (pot.fastAt ?? now) - c.age * 1000;
        const what = `${routines.has(c.title) ? `routine ${c.title}` : c.title} · ${c.id}`;
        if (c.state === "working") { if (!lane.down) lane.runs.push({ from: at, title: `${what} · working since ${clock(at)}` }); }
        else if (at >= from) lane.done.push({ at, title: `${what} · ${c.state} at ${clock(at)}` });
      }
      for (const r of pot.routines ?? []) {
        const times = r.offset === null ? null : occurrences(r.cron, now, to, r.offset);
        for (const at of times ?? (r.next && r.next > now && r.next <= to ? [r.next] : [])) lane.due.push({ at, name: r.name, tip: cut(`routine ${r.name} · ${clock(at)} · ${r.text ?? r.does}`, 240) });
      }
      lane.due.sort((a, b) => a.at - b.at);
    }
    return lane;
  });

  // Each Pot: its card, what needs the person, what runs, the person's terminals there, its routines, its history.
  const views = {};
  const tabs = [];
  for (const name of potMachines) {
    const pot = pots[name];
    const bot = pot.status?.bots?.[0];
    const role = bot?.role ?? "";
    const children = pot.children ?? [];
    const working = children.filter(c => c.state === "working");
    const free = [...(workers.get(name) ?? [])];
    // A worker goes under the working child that shares a ticket key with it, else under the Pot.
    const owned = new Map(working.map(c => [c.id, []]));
    for (const c of working) {
      const keys = tickets(c.title);
      for (const k of [...free]) {
        const mine = tickets(`${k.name ?? ""} ${Object.values(k.labels ?? {}).join(" ")}`);
        if ([...mine].some(key => keys.has(key))) { owned.get(c.id).push(k); free.splice(free.indexOf(k), 1); }
      }
    }
    const title = c => c.title.replace(/ \([0-9a-f]{8}\)$/, "");
    // What a working child is in, in a word; the whole of it is the hover's and the stage's.
    const doing = c => c.warn ? shortWarn(c.warn) : c.now?.tool === "model" ? "answering" : c.now?.tool ?? "";
    const whole = c => c.warn ?? (c.now?.tool === "model" ? "its model is answering" : c.now ? `in ${c.now.tool} for ${c.now.age}: ${c.now.text}`
      : c.out ? `last output ${c.out.age} ago: ${c.out.text}` : "working");
    const childRow = (c, extra = {}) => ({
      id: `c:${name}/${c.id}`, machine: name, s: "working", kind: "child", chip: c.id, child: c, t: title(c), sub: doing(c), warn: Boolean(c.warn),
      meta: c.ageText, tip: cut(`Child ${c.id} of ${name} · ${whole(c)}`, 220), pick: { type: "child", machine: name, id: c.id }, ...extra,
    });

    const down = !reachable(name);
    const gateway = pot.status?.gateway ?? null;
    const stalled = down || (gateway && !gateway.running);
    // A worker row says which child it works for, so the stage can list a child's terminals.
    const running = nest([
      ...working.map(c => ({
        row: stalled ? childRow(c, { s: "off", faded: true, warn: false, sub: `last seen working ${clock(pot.fastAt)}`, meta: "" }) : childRow(c),
        kids: owned.get(c.id).map(k => ({ row: { ...helperRow(k), of: c.id } })),
      })),
      ...children.filter(c => c.state === "other").map(c => ({ row: childRow(c, { s: "off", sub: c.extras.join(", "), warn: false }) })),
      // A terminal that works for no child is a row of its own.
      ...free.map(k => ({ row: { ...helperRow(k), kind: "terminal" } })),
    ]);

    // The failed wakes not seen yet, one row per cause: errors that differ only by a number ("this one has 2116
    // characters") are one cause, said in the words of its latest. Opening them marks them seen; they stay listed for
    // as long as the stage shows them.
    const open = shown?.type === "errors" && shown.machine === name;
    const bad = failed(pot, errors, open ? shown.since ?? 0 : seen[name] ?? 0);
    const causes = new Map();
    for (const w of bad) {
      const cause = (errors[w.id]?.text ?? "reading its trace").replace(/\d+/g, "#");
      if (!causes.has(cause)) causes.set(cause, []);
      causes.get(cause).push(w);
    }
    const needs = [...causes.values()].map(list => {
      const latest = list.at(-1);
      const why = errors[latest.id]?.text ?? "reading its trace";
      return { id: `e:${name}/${latest.id}`, ids: list.map(w => `e:${name}/${w.id}`), at: latest.at, machine: name, s: "error", kind: "error", t: why,
        count: list.length, sub: "", meta: when(latest.at, now), tip: cut(`${plural(list.length, "failed wake")} on ${name}: ${why}. The latest: ${stamp(latest.at, now)}.`, 240),
        pick: { type: "errors", machine: name, id: latest.id, at: latest.at } };
    }).sort((a, b) => b.at - a.at);

    const routines = (pot.routines ?? []).map(r => ({ id: `r:${name}/${r.name}`, machine: name, s: "none", kind: "routine", quiet: true, t: r.name, sub: r.does ?? "",
      meta: r.next ? stamp(r.next, now) : "", next: r.next ?? Infinity, tip: cut(`${r.name} · ${r.cron} · ${r.text ?? r.does ?? ""}`, 240), pick: null }))
      .sort((a, b) => a.next - b.next);

    // What ended, by day, newest first. A routine's runs fold into one line per routine and day.
    const routineNames = new Set((pot.routines ?? []).map(r => r.name));
    const days = new Map();
    const ended = children.filter(c => (c.state === "ended" || c.state === "stopped") && c.age !== null)
      .map(c => ({ c, at: (pot.fastAt ?? now) - c.age * 1000 })).sort((a, b) => b.at - a.at);
    for (const e of ended) {
      const label = day(e.at, now);
      if (!days.has(label)) days.set(label, { tasks: [], runs: new Map() });
      const d = days.get(label);
      if (routineNames.has(e.c.title)) { if (!d.runs.has(e.c.title)) d.runs.set(e.c.title, []); d.runs.get(e.c.title).push(e); }
      else d.tasks.push(e);
    }
    const endedRow = e => ({ id: `c:${name}/${e.c.id}`, machine: name, s: e.c.state === "stopped" ? "off" : "done", kind: "child", chip: e.c.id, child: e.c, quiet: true,
      t: title(e.c), sub: "", meta: clock(e.at), tip: `Child ${e.c.id} of ${name} · ${e.c.state} at ${stamp(e.at, now)}`, pick: { type: "child", machine: name, id: e.c.id } });
    const history = [...days].map(([label, d]) => {
      const key = `h:${name}/${label}`;
      const rows = [
        ...d.tasks.map(endedRow),
        ...[...d.runs].flatMap(([routine, list]) => {
          const fold = `${key}/${routine}`;
          return [{ id: fold, kind: "folder", fold, shut: true, icon: "repeat", machine: name, s: "none", t: `${routine} ran ${list.length === 1 ? "once" : `${list.length} times`}`,
            sub: "", meta: "", tip: list.map(e => `${e.c.id} at ${clock(e.at)}`).join(", "), pick: null },
            ...list.map(e => ({ ...endedRow(e), in: fold, indent: true }))];
        }),
      ];
      const note = [d.tasks.length ? plural(d.tasks.length, "task") : null, ...[...d.runs].map(([routine, list]) => `${routine} ×${list.length}`)].filter(Boolean).join(" · ");
      return section(key, label, null, rows, { note, shut: label !== "Today" });
    });

    const s = down ? "error" : gateway && !gateway.running ? "blocked" : working.length || (bot && bot.state !== "idle") ? "working" : "idle";
    const lost = pot.unparsed?.length ? `${plural(pot.unparsed.length, "line")} of its children's listing not understood` : null;
    const card = {
      id: `p:${name}`, machine: name, kind: "pot", s, t: name, role, model: bot?.model ?? null, channels: bot?.channels ?? [], gateway, context: pot.context ?? null,
      meta: working.length ? plural(working.length, "child") : bot ? bot.state : "no bot",
      say: { working: working.length ? `Working · ${plural(working.length, "child")}` : "Working", blocked: "Gateway not running", error: "Unreachable", idle: "Quiet" }[s],
      why: down ? `unreachable: ${links[name]?.why ?? "no connection"}` : gateway && !gateway.running ? `gateway: ${gateway.text}` : null,
      warns: [pot.error ? `No full update since ${clock(pot.fastAt ?? now)}: ${pot.error}` : null, lost].filter(Boolean),
      next: routines[0]?.next < Infinity ? { name: routines[0].t, at: routines[0].next } : null, lane: lanes.find(l => l.name === name),
      tip: `Pot · ${[role, bot?.model, bot ? `channels ${bot.channels.join(", ")}` : ""].filter(Boolean).join(" · ")}`, pick: { type: "pot", machine: name },
    };
    views[name] = { card, sections: [
      section("needs", "Needs you", "blocked", needs, { fold: `${name}/needs`, action: "seen" }),
      section("working", "Running", "working", running, { fold: `${name}/working` }),
      section("yours", "Your terminals", null, yours[name].flat(), { fold: `${name}/yours` }),
      section("routines", "Routines", null, routines, { fold: `${name}/routines` }),
      ...history,
    ] };
    tabs.push({ key: name, label: name, pot: true, needs: open ? 0 : bad.length, working: working.length, alarm: s === "error" || s === "blocked",
      tip: [role, card.why, bad.length ? plural(bad.length, "failed wake") : null, working.length ? `${plural(working.length, "child")} working` : null].filter(Boolean).join(" · ") });
  }

  // The agents of one tab sit next to each other, where the first of them is. When more than one is in the view, their
  // rows carry the tab's colour (`hue`, its index, the same in every section; -1: none).
  const tabbed = [...lists.blocked, ...lists.working, ...lists.done, ...lists.idle].map(([row]) => row.tab).filter(Boolean);
  const hues = [...new Set(tabbed.filter((tab, i) => tabbed.indexOf(tab) !== i))];
  const byTab = list => {
    const groups = new Map();
    for (const entry of list) {
      const key = entry[0].tab ?? entry[0].id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    return [...groups.values()].flatMap(group => group.map(entry => entry.map(r => ({ ...r, hue: hues.indexOf(entry[0].tab) }))));
  };

  // The agents view: what finished unseen, what needs the person, what works, then the rest by machine and folder.
  // A tab's terminals stay together, under the folder of the first of them; one that works elsewhere says where.
  const folders = new Map();
  const homes = new Map();
  for (const entry of lists.idle) {
    const [row] = entry;
    const key = (row.tab && homes.get(row.tab)) ?? `f:${row.machine}:${row.cwd ?? ""}`;
    if (row.tab && !homes.has(row.tab)) homes.set(row.tab, key);
    // Where a new terminal of this folder starts: the space and the folder of its first row.
    if (!folders.has(key)) folders.set(key, { key, machine: row.machine, project: row.project, branch: null, entries: [],
      space: row.tab ? spaceOfTab.get(row.tab) ?? null : null, cwd: row.cwd ?? null });
    const f = folders.get(key);
    f.branch ??= row.branch;
    f.entries.push(entry);
  }
  const rest = [...folders.values()].flatMap(f => [
    { id: f.key, kind: "folder", fold: f.key, shut: false, icon: "folder", machine: f.machine, space: f.space, cwd: f.cwd, s: "none", t: f.project ?? "no folder",
      sub: away(f.machine, f.branch), meta: "", tip: [plural(f.entries.length, "agent"), f.machine, f.cwd, f.branch].filter(Boolean).join(" · "), pick: null },
    ...byTab(f.entries).flat().map(row => ({ ...row, in: row.in ?? f.key, sub: row.kind === "worker" ? row.sub : row.project && row.project !== f.project ? row.project : "" })),
  ]);
  const unreachable = [...offline].flatMap(([name, entries]) => [
    { id: `m:${name}`, machine: name, s: "off", kind: "machine", t: name, sub: "", meta: links[name]?.since_ms ? `since ${stamp(links[name].since_ms, now)}` : "",
      tip: links[name]?.why ?? "no connection", pick: null },
    ...byTab(entries).flat().map(r => ({ ...r,
      indent: true, sub: r.project ?? "", s: r.exited ? r.s : "off", meta: r.exited ? r.meta : "",
      tip: `Last known · ${r.tip}`, pick: null,
    })),
  ]);
  // Working: the longest at work first. To look at: the most recent first.
  lists.working.sort((a, b) => (a[0].since ?? now) - (b[0].since ?? now));
  lists.done.sort((a, b) => (b[0].since ?? 0) - (a[0].since ?? 0));
  views.agents = { card: null, sections: [
    section("done", "To look at", "done", byTab(lists.done).flat(), { fold: "agents/done" }),
    section("blocked", "Needs you", "blocked", byTab(lists.blocked).flat(), { fold: "agents/blocked" }),
    section("working", "Working", "working", byTab(lists.working).flat(), { fold: "agents/working" }),
    section("idle", "Open", null, rest, { fold: "agents/idle", count: lists.idle.length }),
    section("off", "Unreachable", null, unreachable, { fold: "agents/off", count: offline.size }),
  ] };
  tabs.unshift({ key: "agents", label: "Agents", pot: false, needs: lists.blocked.length, working: lists.working.length, alarm: false,
    tip: `The agents and terminals of ${machines.filter(name => !isPot.has(name)).join(", ")}` });

  const view = views[asked] ? asked : "agents";
  const rows = Object.values(views).flatMap(v => [...(v.card ? [v.card] : []), ...v.sections.flatMap(s => s.rows)]);
  // The routine that starts next, on any machine.
  const next = lanes.flatMap(l => l.due.slice(0, 1).map(d => ({ ...d, machine: l.name }))).sort((a, b) => a.at - b.at)[0] ?? null;
  return { tabs, view, sections: views[view].sections, card: views[view].card, rows, order, lanes, next, from, to };
}
