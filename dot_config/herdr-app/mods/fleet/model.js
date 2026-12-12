// Turns what Herdr and the Pots report into what the window shows: the queue's sections and the timeline's lanes.
// Pure (no Herdr import): every input is passed in.
import { occurrences } from "./pots.js";

/** The timeline shows this much of the past and of the future; the Finished section covers the same past. */
export const PAST = 14 * 3600000, FUTURE = 8 * 3600000;

const URGENCY = { blocked: 3, working: 2, done: 1, idle: 0 };
const urgent = (a, b) => (URGENCY[b] ?? 0) > (URGENCY[a] ?? 0) ? b : a;
const bare = address => address.slice(address.lastIndexOf("/") + 1);
export const machineOf = (address, self) => address.includes("/") ? address.slice(0, address.indexOf("/")) : self;
// The same title rule as Herdr's own agents list: a leading status mark is not part of the name.
const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]️?(?=\s)|(?!(?:\p{Emoji}️|[#*]⃣))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();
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

export const rowId = pick => pick.type === "pot" ? `p:${pick.machine}` : pick.type === "child" ? `c:${pick.machine}/${pick.id}` : pick.type === "errors" ? `e:${pick.machine}` : `t:${pick.terminal}`;

/** The failed wakes of a Pot the person has not seen: the ones after `since`, whose error the bot did not carry on from. */
export const failed = (pot, errors, since) => (pot?.wakes ?? []).filter(w => w.error && w.at > since && errors[w.id]?.serious !== false);

// nodes: [{ row, kids: [node] }] -> the rows in order, each with the tree lines that lead to it ("├" "└" "│" "").
const nest = (nodes, lead = []) => nodes.flatMap((n, i) => {
  const last = i === nodes.length - 1;
  return [{ ...n.row, lines: [...lead, last ? "└" : "├"], d: lead.length + 1 }, ...nest(n.kids ?? [], [...lead, last ? "" : "│"])];
});

/**
 * input: { now, self, machines: [name], links: {name: {state, since_ms, why}}, spaces, agents, terminals, panes,
 *          finished: {name: [terminal]}, pots: {name: pot}, errors: {traceId: {serious, text}}, seen: {name: ms},
 *          read: ["machine/childId"] (the ended children opened or cleared),
 *          pick (what the stage shows, or null), filter (a machine, or null), kind (a group, or null) }
 * A row is one line: { id, machine, s (state), t (title), sub (what follows the title, when there is room),
 * warn (sub is a problem), meta (right-hand text), tip (what a hover says), d (depth), lines (its tree lines), faded,
 * kind ("pot" | "child" | "agent" | "terminal" | "worker" | "error" | "machine"), group ("pots" | "agents" |
 * "terminals" | null), program (what draws its icon), chip (a child's id), count (a figure after the title), pick }.
 */
export function build(input) {
  const { now, self, machines, links, spaces, agents, terminals, panes, finished, pots, errors, seen, read = [], pick: shown = null, filter, kind = null } = input;
  const opened = new Set(read);
  const from = now - PAST;
  const tabs = new Map(spaces.flatMap(space => space.tabs.map(tab => [tab.id, { space: space.name, tab: tab.name }])));
  const paneOf = new Map(panes.filter(p => p.terminal).map(p => [p.terminal, p]));
  const listed = new Map(agents.map(a => [a.address, a]));
  const potMachines = new Set(machines.filter(name => pots[name]?.pots));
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
  const helperNodes = address => (families.get(address) ?? []).map(k => ({ row: helperRow(k), kids: helperNodes(k.address) }));
  const helpers = address => nest(helperNodes(address));
  const nested = new Set();
  const mark = address => { for (const k of families.get(address) ?? []) { nested.add(k.address); mark(k.address); } };
  for (const a of agents) mark(a.address);

  const lists = { blocked: [], error: [], working: [], done: [], idle: [] };
  // Each entry is a row followed by the rows under it; a section is its entries, flattened.
  const put = (state, group, row, kids = []) => lists[state].push([{ ...row, d: 0, lines: [], group }, ...kids.map(k => ({ ...k, group }))]);
  const order = [];
  // What each machine has going, for the bar at the bottom: who needs the person, what works, the failed wakes not seen.
  const tally = Object.fromEntries(machines.map(name => [name, { needs: 0, working: 0, errors: 0 }]));
  // Rows of this computer do not repeat its name.
  const away = machine => machine === self ? "" : `${machine} · `;

  // Agents with a pane, each followed by what it started.
  for (const a of agents) {
    if (nested.has(a.address)) continue;
    const machine = machineOf(a.address, self);
    const kids = helpers(a.address);
    const state = kids.filter(k => !k.exited).reduce((top, k) => urgent(top, k.s === "run" ? "idle" : k.s), a.status);
    const live = clean(a.title);
    // An agent that has not named its terminal carries the terminal's address as its title.
    const named = Boolean(live) && live !== a.address && live !== bare(a.address);
    const place = `${a.space_name} / ${a.tab_name}`;
    const app = a.app ?? a.program?.name ?? "";
    order.push(a.address);
    if (state === "blocked") tally[machine].needs++;
    else if (state === "working") tally[machine].working++;
    put(state, "agents", {
      id: `t:${a.address}`, machine, s: state, kind: "agent", program: a.program ?? null, address: a.address,
      t: named ? live : place, sub: away(machine) + (named ? place : app), meta: a.since ? span(now - a.since) : "", since: a.since,
      tip: ["Agent", app, machine, place].filter(Boolean).join(" · "), pick: { type: "pane", pane: a.pane, terminal: a.address },
    }, kids);
  }

  // Terminals that report no status: the ones in a pane, then the ones nobody shows.
  for (const p of panes) {
    if (!p.terminal || listed.has(p.terminal)) continue;
    const at = tabs.get(p.tab);
    const machine = machineOf(p.terminal, self);
    const place = at ? `${at.space} / ${at.tab}` : bare(p.terminal);
    const program = p.program?.name ?? "terminal";
    put("idle", "terminals", { id: `t:${p.terminal}`, machine, s: "idle", kind: "terminal", program: p.program ?? null, address: p.terminal,
      t: place, sub: away(machine) + program, meta: "", tip: ["Terminal", program, machine, place].join(" · "),
      pick: { type: "pane", pane: p.pane, terminal: p.terminal } }, helpers(p.terminal));
  }
  const workers = new Map();
  for (const k of terminals) {
    if (k.state !== "live" || listed.has(k.address) || paneOf.has(k.address) || nested.has(k.address)) continue;
    const machine = machineOf(k.address, self);
    if (potMachines.has(machine)) { if (!workers.has(machine)) workers.set(machine, []); workers.get(machine).push(k); continue; }
    if (k.parent && paneOf.has(k.parent)) continue;
    put("idle", "terminals", { id: `t:${k.address}`, machine, s: "run", kind: "terminal", program: k.program ?? null, address: k.address,
      t: k.name || k.program?.name || bare(k.address), sub: `${away(machine)}background terminal`, meta: "", tip: `Background terminal · ${k.address}`, pick: pick(k) });
  }

  // The Pots: each bot, its children, and the terminals its children started.
  for (const name of machines) {
    const pot = pots[name];
    if (!pot?.pots) {
      if (!reachable(name)) put("idle", null, { id: `m:${name}`, machine: name, s: "off", kind: "machine", t: name, sub: "unreachable", meta: "", tip: links[name]?.why ?? "no connection", pick: null });
      continue;
    }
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
    // A worker row says which child it works for, so the stage can list a child's terminals.
    const family = (faded) => nest([
      ...working.map(c => ({
        row: faded ? childRow(c, { s: "off", faded: true, warn: false, sub: `last seen working ${clock(pot.fastAt)}`, meta: "" }) : childRow(c),
        kids: owned.get(c.id).map(k => ({ row: { ...helperRow(k), of: c.id } })),
      })),
      ...free.map(k => ({ row: helperRow(k) })),
    ]);
    const potPick = { type: "pot", machine: name };
    const lost = pot.unparsed?.length ? ` · ${plural(pot.unparsed.length, "line")} not understood` : "";
    const about = [role, bot?.model, bot ? `channels ${bot.channels.join(", ")}` : ""].filter(Boolean).join(" · ");

    if (!reachable(name)) {
      const link = links[name] ?? {};
      const why = link.why ?? "no connection";
      put("error", "pots", { id: `p:${name}`, machine: name, s: "error", kind: "pot", t: name, sub: `unreachable: ${why}`, meta: link.since_ms ? when(link.since_ms, now) : "",
        tip: `Pot ${name} is unreachable: ${why}`, pick: potPick }, family(true));
    } else if (pot.status?.gateway && !pot.status.gateway.running) {
      tally[name].needs++;
      put("blocked", "pots", { id: `p:${name}`, machine: name, s: "blocked", kind: "pot", t: name, sub: "gateway not running", meta: "",
        tip: `Pot ${name} · gateway: ${pot.status.gateway.text}`, pick: potPick }, family(true));
    } else if (working.length || (bot && bot.state !== "idle")) {
      tally[name].working += working.length || 1;
      put("working", "pots", { id: `p:${name}`, machine: name, s: "working", kind: "pot", t: name, sub: role + lost, meta: working.length ? plural(working.length, "child") : bot.state,
        tip: `Pot · ${about}`, pick: potPick }, family(false));
    } else {
      put("idle", "pots", { id: `p:${name}`, machine: name, s: "idle", kind: "pot", t: name, sub: role + lost, meta: bot ? "" : "no bot", tip: `Pot · ${about}`, pick: potPick },
        nest(free.map(k => ({ row: helperRow(k) }))));
    }
    if (pot.error) put("error", "pots", { id: `x:${name}`, machine: name, s: "error", kind: "error", t: name, sub: `no update since ${clock(pot.fastAt ?? now)}`, meta: "", tip: pot.error, pick: potPick });

    // Children that ended since the timeline's start and were not opened or cleared yet; the one the stage shows stays.
    // The runs a routine starts are on the timeline only.
    const routine = new Set((pot.routines ?? []).map(r => r.name));
    for (const c of children) {
      if (c.state === "working" || c.age === null || c.age * 1000 > PAST || routine.has(c.title)) continue;
      const shownNow = shown?.type === "child" && shown.machine === name && shown.id === c.id;
      if (opened.has(`${name}/${c.id}`) && !shownNow) continue;
      put("done", "pots", { id: `c:${name}/${c.id}`, machine: name, s: c.state === "stopped" ? "off" : "done", kind: "child", chip: c.id, t: title(c), sub: name,
        meta: c.ageText, sort: c.age, tip: `Child ${c.id} of ${name} · ${c.state} ${c.ageText} ago`, pick: { type: "child", machine: name, id: c.id } });
    }

    // The failed wakes not seen yet. Opening them marks them seen; they stay listed for as long as the stage shows them.
    const open = shown?.type === "errors" && shown.machine === name;
    const bad = failed(pot, errors, open ? shown.since ?? 0 : seen[name] ?? 0);
    if (!open) tally[name].errors += bad.length;
    if (bad.length) {
      const latest = bad.at(-1);
      const why = errors[latest.id]?.text ?? "reading its trace";
      put("error", "pots", { id: `e:${name}`, machine: name, s: "error", kind: "error", t: name, count: bad.length, sub: why, meta: when(latest.at, now),
        tip: cut(`${plural(bad.length, "failed wake")} on ${name}. The latest, ${when(latest.at, now)}: ${why}`, 220),
        pick: { type: "errors", machine: name, id: latest.id, at: latest.at } });
    }
  }

  // A row counts when it stands for something of its own: not a terminal started by what is above it, not a stale copy.
  const counted = row => row.kind !== "worker" && !row.faded;
  const here = row => !filter || row.machine === filter;
  const section = (key, label) => {
    const rows = lists[key].flat().filter(row => here(row) && (!kind || row.group === kind));
    return { key, label, rows, count: rows.filter(counted).length };
  };
  const every = Object.values(lists).flat(2).filter(row => here(row) && counted(row));
  const groups = { all: every.length, pots: 0, agents: 0, terminals: 0 };
  for (const row of every) if (row.group) groups[row.group]++;
  // Working: the Pots and their children first. Finished: the most recent first.
  lists.working.sort((a, b) => Number(b[0].kind === "pot") - Number(a[0].kind === "pot"));
  const ended = ([row]) => row.sort ?? (row.since ? (now - row.since) / 1000 : Infinity);
  lists.done.sort((a, b) => ended(a) - ended(b));
  const sections = [
    section("blocked", "Needs you"),
    section("error", "Errors"),
    section("working", "Working"),
    section("done", "Finished"),
    section("idle", "Quiet"),
  ];

  // The timeline: one lane per machine.
  const to = now + FUTURE;
  const lanes = machines.map(name => {
    const pot = pots[name]?.pots ? pots[name] : null;
    const link = links[name];
    const lane = { name, self: name === self, pots: Boolean(pot), down: reachable(name) ? null : { since: link?.since_ms ?? null }, tally: tally[name],
      role: pot?.status?.bots?.[0]?.role ?? null, wakes: [], runs: [], done: [], blocked: [], exits: [], due: [] };
    for (const a of agents) {
      if (machineOf(a.address, self) !== name || !a.since) continue;
      const label = clean(a.title) || `${a.space_name} / ${a.tab_name}`;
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

  // The routine that starts next, on any machine.
  const next = lanes.flatMap(l => l.due.slice(0, 1).map(d => ({ ...d, machine: l.name }))).sort((a, b) => a.at - b.at)[0] ?? null;
  return { sections, groups, lanes, next, order, from, to };
}
