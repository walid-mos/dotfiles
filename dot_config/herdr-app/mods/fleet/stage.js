// The stage's header (what is shown, its state, the facts written nowhere else, what can be done to it) and the
// detail view that takes the terminals' place for what is not a terminal: a Pot, one of its children, failed wakes.
import { div } from "gpui-kit";
import { ScrollHandle, h_flex, v_flex } from "gpui-base";
import { exec, focused, openOverlay, panes, run, spaces, terminals } from "herdr";
import { clock, failed, stamp } from "./model.js";
import { database, followFocus, model, open, picked, shell, visible } from "./store.js";
import * as transcript from "./transcript.js";
import { LABEL, MICRO, SMALL, TEXT, button, icon, identity, lines, mark, meter, mono, pill, spinner, tint } from "./ui.js";

// The feed is read as a column of text, however wide the stage is.
const COLUMN = 1040, TIME = 44, TOOL = 84;

const rowsOf = m => m.sections.flatMap(s => s.rows);
const potOf = (m, pick) => m.data.machines[pick.machine] ?? null;
const childOf = (m, pick) => potOf(m, pick)?.children?.find(c => c.id === pick.id) ?? null;
const cut = (text, max) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function askStop(pick, child) {
  openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 190, props: {
    title: `Stop ${pick.id} on ${pick.machine}?`,
    detail: `"${child.title}" stops, with what it runs and the children it started.`,
    command: { name: `fleet.stop/${pick.machine}/${pick.id}` } } });
}

// A row's state in words, in its colour.
function state(t, s, text) {
  switch (s) {
    case "working": return pill(t, text, t.working, spinner(t, 11));
    case "blocked": return pill(t, text, t.blocked, div().size(6).rounded_full().bg(t.blocked));
    case "error": return pill(t, text, t.blocked, icon("alert", 12));
    case "done": return pill(t, text, t.done, icon("check", 12));
    default: return pill(t, text, t.muted);
  }
}

export function head(t) {
  followFocus();
  const m = model();
  const pick = picked();
  const shellButton = machine => button(t, "act-shell", "Shell", "terminal", () => shell(machine, m.self));
  let lead = null, title = "", status = null, facts = [], actions = [];
  if (!pick) {
    const f = focused();
    const shown = f?.terminal ? rowsOf(m).find(r => r.id === `t:${f.terminal}`) : null;
    const pane = panes().find(p => p.pane === f?.pane);
    const space = spaces().find(s => s.id === f?.space);
    const tab = space?.tabs.find(x => x.id === f?.tab);
    const place = space && tab ? `${space.name} / ${tab.name}` : "";
    const turn = f?.terminal ? terminals().find(k => k.address === f.terminal)?.turn : null;
    if (shown) lead = identity(t, shown);
    else if (pane) lead = identity(t, { kind: "terminal", program: pane.program });
    title = shown?.t ?? pane?.title ?? place;
    if (shown?.kind === "agent" && shown.s !== "idle") status = state(t, shown.s, { working: `Working · ${shown.meta}`, blocked: "Needs you", done: "Finished" }[shown.s] ?? shown.s);
    facts = [title === place ? null : place, pane?.branch, turn ? `turn ${turn}` : null];
  } else if (pick.type === "pot") {
    const bot = potOf(m, pick)?.status?.bots?.[0];
    const shown = rowsOf(m).find(r => r.id === `p:${pick.machine}`);
    lead = identity(t, { kind: "pot" });
    title = pick.machine;
    // A Pot that works without a child has only its bot's state to add, which says the same.
    if (shown) status = state(t, shown.s, { working: /child/.test(shown.meta) ? `Working · ${shown.meta}` : "Working", blocked: "Gateway not running", error: "Unreachable", idle: "Quiet" }[shown.s] ?? shown.s);
    facts = [bot?.role, bot?.model, bot ? `channels ${bot.channels.join(", ")}` : null];
    actions = [button(t, "act-chat", "Chat", "message", () => shell(pick.machine, m.self, "pots chat")), shellButton(pick.machine)];
  } else if (pick.type === "child") {
    const child = childOf(m, pick);
    lead = identity(t, { chip: pick.id });
    title = child?.title.replace(/ \([0-9a-f]{8}\)$/, "") ?? pick.id;
    status = !child ? state(t, "off", "No longer listed") : child.state === "working" ? state(t, "working", `Working · ${child.ageText}`)
      : state(t, child.state === "stopped" ? "off" : "done", `${child.state[0].toUpperCase()}${child.state.slice(1)} ${child.ageText} ago`);
    facts = [`on ${pick.machine}`, child?.thinking ? `thinking ${child.thinking}` : null];
    actions = [shellButton(pick.machine), ...(child?.state === "working" ? [button(t, "act-stop", "Stop", "square", () => askStop(pick, child), true)] : [])];
  } else {
    const all = failed(potOf(m, pick), m.data.errors, pick.since ?? 0);
    lead = identity(t, { kind: "error" });
    title = pick.machine;
    status = state(t, "error", plural(all.length, "failed wake"));
    facts = [`showing the one of ${stamp(pick.at, Date.now())}`];
    actions = [shellButton(pick.machine)];
  }
  return h_flex().size_full().min_w(0).pl(14).pr(10).gap(10).items_center().bg(t.background).border_b(1).border_color(t.border).text_color(t.foreground)
    .when(Boolean(lead), el => el.child(lead))
    .child(div().min_w(0).truncate().text_size(TEXT).font_semibold().child(title))
    .when(Boolean(status), el => el.child(status))
    .child(div().flex_1().min_w(0).truncate().text_size(SMALL).text_color(t.dim).child(facts.filter(Boolean).join("  ·  ")))
    .children(actions);
}

// What the stage says when it has nothing to list: one line, under a mark when there is one.
const note = (t, text, { color = null, lead = null } = {}) => v_flex().flex_1().size_full().p(24).gap(12).items_center().justify_center()
  .when(Boolean(lead), el => el.child(lead))
  .child(div().max_w(560).text_center().text_size(TEXT).text_color(color ?? t.dim).child(text));
const reading = (t, text) => note(t, text, { lead: spinner(t, 16) });
const failure = (t, text) => note(t, text, { color: t.blocked, lead: icon("alert", 18).text_color(t.blocked) });

// The first lines of what a tool ran or printed, or the last ones of what a failed tool printed; the rest dropped.
const firstLines = (text, max) => { const all = text.split("\n").filter(line => line.trim()); return all.length > max ? [...all.slice(0, max), "…"] : all; };
const lastLines = (text, max) => { const all = text.split("\n").filter(line => line.trim()); return all.length > max ? ["…", ...all.slice(-max)] : all; };
const prose = text => text.replace(/\*\*/g, "").replace(/\s*\n\s*/g, " ").trim();

// Markdown's inline marks, taken out: the text is drawn in one style. A link keeps its label, not its address.
const inline = text => text.replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/\*\*|`/g, "");

/**
 * What an agent wrote, laid out from its Markdown: paragraphs, list items with their mark, headings, rules and
 * code blocks. It is drawn here and not by the toolkit's Markdown view, whose height is only known some frames
 * after it is first drawn: the feed could not stay on its newest step.
 */
function written(t, text, max) {
  const blocks = [];
  let open = null, code = null;
  for (const raw of cut(text.trim(), max).split("\n")) {
    if (/^\s*```/.test(raw)) { code = code ? null : []; if (code) blocks.push({ kind: "code", lines: code }); open = null; continue; }
    if (code) { code.push(raw); continue; }
    const line = raw.trim();
    const item = /^([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (!line) open = null;
    else if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) { blocks.push({ kind: "rule" }); open = null; }
    else if (/^#+\s/.test(line)) { blocks.push({ kind: "head", text: inline(line.replace(/^#+\s*/, "")) }); open = null; }
    else if (item) blocks.push(open = { kind: "item", mark: /\d/.test(item[1]) ? item[1] : "•", text: inline(item[2]) });
    else if (open) open.text += ` ${inline(line)}`;
    else blocks.push(open = { kind: "text", text: inline(line) });
  }
  return v_flex().min_w(0).gap(4).children(blocks.map(b => {
    if (b.kind === "rule") return div().h(1).my(4).bg(t.border);
    if (b.kind === "head") return div().min_w(0).pt(2).font_medium().child(b.text);
    if (b.kind === "code") return div().min_w(0).px(10).py(6).rounded(6).bg(t.surface).border(1).border_color(t.border).overflow_hidden().child(lines(t, b.lines));
    if (b.kind === "item") return h_flex().gap(8).items_start().child(div().min_w(8).flex_none().text_color(t.dim).child(b.mark)).child(div().flex_1().min_w(0).child(b.text));
    return div().min_w(0).child(b.text);
  }));
}

/** What a Pot's agent did, newest last, read again every few seconds while the stage shows it. */
class Feed {
  constructor(cx) {
    this.key = null;
    this.target = null;
    this.state = { status: "idle" };
    this.busy = false;
    this.scroll = ScrollHandle.new();
    // Whether a new step is brought on screen. Only the person's scrolling changes it: see `track`.
    this.follow = true;
    this.seen = { y: 0, height: 0 };
    cx.timer.every(5000, cx => { if (visible() && this.target) this.load(cx); });
  }

  /**
   * Scrolling back to read stops the feed from following its newest step, and coming back to its end resumes it.
   * `back`: the person's wheel just moved toward the older steps.
   */
  track(back = false) {
    const y = this.scroll.offset().y, height = this.scroll.content_size().height;
    if (back || (height === this.seen.height && y < this.seen.y - 1)) this.follow = false;
    else if (y + this.scroll.viewport_size().height >= height - 60) this.follow = true;
    this.seen = { y, height };
  }

  /** `target`: { machine, on, database, child } or null. Another target starts over. */
  show(target, cx) {
    const key = target ? `${target.machine}/${target.child ?? "main"}` : null;
    if (key === this.key) return;
    this.key = key;
    this.target = target;
    this.follow = true;
    this.seen = { y: 0, height: 0 };
    this.state = { status: target ? "reading" : "idle" };
    if (target) this.load(cx);
  }

  load(cx) {
    if (this.busy) return;
    const target = this.target, key = this.key;
    this.busy = true;
    cx.spawn(async cx => {
      let next;
      try {
        const got = await exec("bash", ["-lc", transcript.script(target.database, target.child)], { on: target.on, timeout: 20000 });
        if (got.code !== 0) throw new Error(`sqlite3 exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0] ?? ""}`);
        next = { status: "read", ...transcript.parse(got.stdout) };
      } catch (error) {
        next = { status: "failed", why: String(error?.message ?? error) };
      }
      this.busy = false;
      // The stage moved to something else while this was read.
      if (key !== this.key) { if (this.target) this.load(cx); return; }
      // Looked at on every read, changed or not: it is how a scrollbar dragged back is noticed.
      this.track();
      if (JSON.stringify(next) === JSON.stringify(this.state)) return;
      this.state = next;
      // One request for each change: a step taller than the view is shown from its top.
      if (this.follow && next.steps?.length) this.scroll.scroll_to_item(next.steps.length - 1);
      cx.notify();
    });
  }

  step(t, s, i, steps, latest) {
    const under = s.k === "result" || s.k === "fail";
    // The time is written where a step starts, once per minute.
    const before = steps.slice(0, i).findLast(x => x.at && x.k !== "result" && x.k !== "fail");
    const time = !under && s.at && (!before || clock(before.at) !== clock(s.at)) ? clock(s.at) : "";
    // A run of tool calls reads as one block: only what the agent says or is told opens a new one.
    const follows = i > 0 && ["call", "result", "fail"].includes(steps[i - 1].k);
    const tool = h_flex().w(TOOL).flex_none();
    let body;
    if (s.k === "call") body = h_flex().flex_1().min_w(0).gap(8).items_start()
      .child(tool.child(div().h(18).max_w(TOOL).px(6).rounded(4).bg(tint(t.accent, 0.12)).text_color(t.accent).font_family(mono()).text_size(LABEL).line_height("18px").truncate().child(s.tool)))
      .child(div().flex_1().min_w(0).child(lines(t, firstLines(s.text, 2))));
    else if (s.k === "fail") body = h_flex().flex_1().min_w(0).gap(8).items_start().child(tool)
      .child(div().flex_1().min_w(0).px(8).py(4).rounded(6).bg(tint(t.blocked, 0.08)).child(lines(t, lastLines(s.text, 4).map(line => [line, t.blocked]))));
    else if (s.k === "result") body = h_flex().flex_1().min_w(0).gap(8).items_start().child(tool)
      .child(div().flex_1().min_w(0).child(lines(t, firstLines(s.text, 3).map(line => [line, t.muted]))));
    // The last thing it said is what the person came for: it is not cut short like the ones before it.
    else if (s.k === "say") body = div().flex_1().min_w(0).text_size(TEXT).line_height("20px").child(written(t, s.text, i === latest ? 6000 : 700));
    else if (s.k === "told") body = v_flex().flex_1().min_w(0).px(11).py(8).gap(3).rounded(8).bg(t.surface).border(1).border_color(t.border)
      .child(div().text_size(MICRO).font_medium().text_color(t.dim).child("It was told"))
      .child(div().text_size(SMALL).line_height("18px").child(written(t, s.text, 480)));
    else body = div().flex_1().min_w(0).pl(10).border_l(2).border_color(t.border).text_size(SMALL).line_height("18px").text_color(t.muted).child(cut(prose(s.text), 360));
    return h_flex().flex_none().max_w(COLUMN).gap(10).items_start().pt(under ? 2 : s.k === "call" && follows ? 5 : 12)
      .child(div().w(TIME).flex_none().text_size(LABEL).line_height("18px").text_color(t.dim).child(time))
      .child(body);
  }

  render(t) {
    const s = this.state;
    if (s.status === "reading") return reading(t, "Reading what it did");
    if (s.status === "failed") return failure(t, `Its records could not be read: ${s.why}`);
    if (s.status !== "read") return note(t, "");
    if (!s.found) return note(t, "The Pot's records hold no conversation for it.");
    return v_flex().flex_1().min_h(0)
      .when(Boolean(s.brief), el => el.child(h_flex().flex_none().px(20).pt(14).pb(4)
        .child(h_flex().flex_1().min_w(0).max_w(COLUMN).px(12).py(9).gap(10).items_start().rounded(8).bg(t.surface).border(1).border_color(t.border)
          .child(div().w(TIME - 12).flex_none().text_size(MICRO).line_height("18px").font_medium().text_color(t.dim).child("Brief"))
          .child(div().flex_1().min_w(0).text_size(SMALL).line_height("18px").text_color(t.muted).child(written(t, s.brief, 420))))))
      .child(s.steps.length
        ? v_flex().id(`feed-${this.key}`).track_scroll(this.scroll).flex_1().min_h(0).px(20).pb(20).overflow_y_scrollbar()
          .on_scroll_wheel(event => { if (event.delta.y > 0) this.track(true); })
          .children(s.steps.map((step, i) => this.step(t, step, i, s.steps, s.steps.findLastIndex(x => x.k === "say"))))
        : note(t, "It has done nothing yet."));
  }
}

// A trace is long: keep its first lines and each error with the lines around it.
function condense(t, text) {
  const all = text.split("\n").filter(l => l.trim()).map(l => l.replace(/^[\s│├└─]+/, ""));
  const keep = new Set(all.slice(0, 6).keys());
  all.forEach((line, i) => { if (line.includes("ERROR")) for (let j = Math.max(0, i - 2); j <= Math.min(all.length - 1, i + 1); j++) keep.add(j); });
  const out = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i > last + 1) out.push([`… ${i - last - 1} lines …`, t.dim]);
    out.push(all[i].includes("ERROR") ? [all[i], t.blocked] : all[i]);
    last = i;
  }
  if (last < all.length - 1) out.push([`… ${all.length - 1 - last} lines …`, t.dim]);
  return out;
}

export class Detail {
  constructor(cx) {
    this.traces = new Map();
    this.feed = new Feed(cx);
  }

  trace(pick, self, cx) {
    const key = `${pick.machine}/${pick.id}`;
    if (!this.traces.has(key) && /^[0-9a-f]{12}$/.test(pick.id)) {
      this.traces.set(key, { state: "reading" });
      cx.spawn(async cx => {
        try {
          const got = await exec("bash", ["-lc", `pots trace ${pick.id}`], { on: pick.machine === self ? null : pick.machine, timeout: 90000 });
          this.traces.set(key, got.code === 0 ? { state: "read", text: got.stdout } : { state: "failed", why: `pots trace exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0]}` });
        } catch (error) { this.traces.set(key, { state: "failed", why: String(error?.message ?? error) }); }
        cx.notify();
      });
    }
    return this.traces.get(key) ?? { state: "failed", why: `${pick.id} is not a trace id` };
  }

  // A strip of what belongs to the Pot itself: its gateway, its service, how full its context is.
  facts(t, pot) {
    const fact = (label, value, color, lead = null) => h_flex().gap(7).items_center().child(div().text_color(t.dim).child(label))
      .when(Boolean(lead), el => el.child(lead)).child(div().text_color(color ?? t.foreground).child(value));
    const gateway = pot.status?.gateway, used = pot.context ? pot.context.used / pot.context.window : null;
    return h_flex().flex_none().h(38).px(20).gap(26).items_center().border_b(1).border_color(t.border).text_size(SMALL).whitespace_nowrap().overflow_hidden()
      .when(Boolean(gateway), el => el.child(fact("Gateway", gateway.text, gateway.running ? null : t.blocked, div().size(6).rounded_full().bg(gateway.running ? t.done : t.blocked))))
      .when(Boolean(pot.status?.service), el => el.child(fact("Service", pot.status.service)))
      .when(used !== null, el => el.child(fact("Context", `${Math.round(used * 100)}% of ${Math.round(pot.context.window / 1000)}k`, null, meter(t, used))))
      .when(Boolean(pot.error), el => el.child(fact("Last update failed", pot.error, t.blocked)));
  }

  // The terminals the picked child started: the rows under it in the queue.
  workers(t, m, pick) {
    const out = rowsOf(m).filter(r => r.kind === "worker" && r.machine === pick.machine && r.of === pick.id && r.pick);
    if (!out.length) return null;
    return h_flex().flex_none().h(38).px(20).gap(8).items_center().border_b(1).border_color(t.border).text_size(SMALL)
      .child(div().mr(4).text_color(t.dim).child("Terminals"))
      .children(out.map(r => h_flex().id(`worker-${r.id}`).h(24).pl(6).pr(8).gap(6).flex_none().items_center().rounded(6).border(1).border_color(t.border).cursor_pointer()
        .hover(s => s.bg(t.hover)).tooltip(r.tip).on_click(() => run("terminal.peek", { terminal: r.pick.terminal }))
        .child(identity(t, r)).child(r.t).child(mark(t, r.s))));
  }

  // A Pot's failed wakes, the newest first, and the trace of the one that is picked.
  wakes(t, m, pick, cx) {
    const now = Date.now();
    const list = failed(potOf(m, pick), m.data.errors, pick.since ?? 0).reverse();
    const trace = this.trace(pick, m.self, cx);
    // The times take the room of a day only when a wake of the list is not of today.
    const today = list.every(w => stamp(w.at, now).length <= 5);
    const item = w => {
      const on = w.id === pick.id;
      const why = m.data.errors[w.id]?.text ?? "reading its trace";
      return h_flex().id(`wake-${w.id}`).relative().h(30).flex_none().px(10).gap(10).items_center().rounded(7).overflow_hidden().cursor_pointer().text_size(SMALL).tooltip(`${stamp(w.at, now)} · ${why}`)
        .when(on, el => el.bg(t.selected).child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent)))
        .when(!on, el => el.hover(s => s.bg(t.hover)))
        .on_click(() => open({ type: "errors", machine: pick.machine, id: w.id, at: w.at }))
        .child(div().w(today ? 40 : 84).flex_none().whitespace_nowrap().text_color(t.dim).child(stamp(w.at, now)))
        .child(div().flex_1().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(why));
    };
    return h_flex().size_full().min_h(0).items_start()
      .child(v_flex().w(today ? 360 : 400).h_full().flex_none().min_h(0).border_r(1).border_color(t.border)
        .child(h_flex().h(38).flex_none().px(16).gap(7).items_center().text_size(LABEL)
          .child(div().font_medium().text_color(t.blocked).child("Failed wakes")).child(div().text_color(t.dim).child(String(list.length))))
        .child(v_flex().id("detail-wakes").flex_1().min_h(0).px(6).pb(6).overflow_y_scrollbar().mode("hover").children(list.map(item))))
      .child(trace.state === "read" ? div().id("detail-trace").flex_1().min_w(0).h_full().min_h(0).px(20).py(14).overflow_y_scrollbar()
          .child(lines(t, [[`$ pots trace ${pick.id}`, t.accent], ...condense(t, trace.text)]))
        : trace.state === "reading" ? reading(t, `Reading the trace of ${pick.id} on ${pick.machine}`) : failure(t, `The trace could not be read: ${trace.why}`));
  }

  render(t, cx) {
    const m = model();
    const pick = picked();
    const pot = pick ? potOf(m, pick) : null;
    const reads = pick && pick.type !== "errors";
    const records = reads ? database(pot) : null;
    this.feed.show(records ? { machine: pick.machine, on: pick.machine === m.self ? null : pick.machine, database: records, child: pick.type === "child" ? pick.id : null } : null, cx);
    let body;
    if (!pick) body = note(t, "");
    else if (reads) {
      body = v_flex().size_full().min_h(0)
        .when(pick.type === "pot" && Boolean(pot), el => el.child(this.facts(t, pot)))
        .when(pick.type === "child", el => { const strip = this.workers(t, m, pick); return strip ? el.child(strip) : el; })
        .child(records ? this.feed.render(t) : pot?.error ? failure(t, pot.error) : reading(t, `Asking ${pick.machine}`));
    } else body = this.wakes(t, m, pick, cx);
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(TEXT).child(body);
  }
}
