// The stage's header (what is shown, the facts written nowhere else, what can be done to it) and the detail view
// that takes the terminals' place for what is not a terminal: a Pot, one of its children, a failed wake.
import { div } from "gpui-kit";
import { ScrollHandle, h_flex, v_flex } from "gpui-base";
import { exec, focused, openOverlay, panes, run, spaces, terminals } from "herdr";
import { clock } from "./model.js";
import { database, followFocus, markSeen, model, picked, shell, visible } from "./store.js";
import * as transcript from "./transcript.js";
import { LABEL, SMALL, TEXT, button, glyph, lines, meter, mono, tag } from "./ui.js";

const rowsOf = m => m.sections.flatMap(s => s.rows);
const potOf = (m, pick) => m.data.machines[pick.machine] ?? null;
const childOf = (m, pick) => potOf(m, pick)?.children?.find(c => c.id === pick.id) ?? null;
const cut = (text, max) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

function askStop(pick, child) {
  openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 190, props: {
    title: `Stop ${pick.id} on ${pick.machine}?`,
    detail: `"${child.title}" stops, with what it runs and the children it started.`,
    command: { name: `fleet.stop/${pick.machine}/${pick.id}` } } });
}

export function head(t) {
  followFocus();
  const m = model();
  const pick = picked();
  let title = "", tags = [], actions = [];
  if (!pick) {
    const f = focused();
    const shown = f?.terminal ? rowsOf(m).find(r => r.id === `t:${f.terminal}`) : null;
    const pane = panes().find(p => p.pane === f?.pane);
    const space = spaces().find(s => s.id === f?.space);
    const tab = space?.tabs.find(x => x.id === f?.tab);
    const place = space && tab ? `${space.name} / ${tab.name}` : "";
    const turn = f?.terminal ? terminals().find(k => k.address === f.terminal)?.turn : null;
    title = shown?.t ?? pane?.title ?? place;
    tags = [title === place ? null : place, pane?.branch, turn ? `turn ${turn}` : null];
  } else if (pick.type === "pot") {
    const bot = potOf(m, pick)?.status?.bots?.[0];
    title = pick.machine;
    tags = [bot?.role, bot?.model, bot ? `channels ${bot.channels.join(", ")}` : null];
    actions = [button(t, "act-chat", "Chat", "message", () => shell(pick.machine, m.self, "pots chat")),
      button(t, "act-shell", "Shell", "terminal", () => shell(pick.machine, m.self))];
  } else if (pick.type === "child") {
    const child = childOf(m, pick);
    title = child?.title ?? pick.id;
    tags = [`${pick.id} on ${pick.machine}`, ...(child ? [child.state === "working" ? `working for ${child.ageText}` : `${child.state} ${child.ageText} ago`,
      child.thinking ? `thinking ${child.thinking}` : null] : ["no longer listed"])];
    actions = [button(t, "act-shell", "Shell", "terminal", () => shell(pick.machine, m.self)),
      ...(child?.state === "working" ? [button(t, "act-stop", "Stop", "square", () => askStop(pick, child), true)] : [])];
  } else {
    title = `${pick.machine} · the wake of ${clock(pick.at)}`;
    actions = [button(t, "act-shell", "Shell", "terminal", () => shell(pick.machine, m.self)),
      button(t, "act-seen", "Mark seen", "check", () => markSeen(pick.machine, pick.at))];
  }
  return h_flex().size_full().min_w(0).px(14).gap(8).items_center().bg(t.background).border_b(1).border_color(t.border).text_color(t.foreground)
    .child(div().min_w(0).truncate().text_size(TEXT).font_semibold().child(title))
    .children(tags.filter(Boolean).map(text => tag(t, text)))
    .child(div().flex_1())
    .children(actions);
}

const note = (t, text, color) => h_flex().flex_1().size_full().p(24).items_center().justify_center().text_size(TEXT).text_color(color ?? t.dim).child(text);

// The first lines of what a tool ran or printed, or the last ones of what a failed tool printed; the rest dropped.
const firstLines = (text, max) => { const all = text.split("\n").filter(line => line.trim()); return all.length > max ? [...all.slice(0, max), "…"] : all; };
const lastLines = (text, max) => { const all = text.split("\n").filter(line => line.trim()); return all.length > max ? ["…", ...all.slice(-max)] : all; };
const prose = text => text.replace(/\*\*/g, "").replace(/\s*\n\s*/g, " ").trim();

/** What a Pot's agent did, newest last, read again every few seconds while the stage shows it. */
class Feed {
  constructor(cx) {
    this.key = null;
    this.target = null;
    this.state = { status: "idle" };
    this.busy = false;
    this.scroll = ScrollHandle.new();
    cx.timer.every(5000, cx => { if (visible() && this.target) this.load(cx); });
  }

  /** `target`: { machine, on, database, child } or null. Another target starts over. */
  show(target, cx) {
    const key = target ? `${target.machine}/${target.child ?? "main"}` : null;
    if (key === this.key) return;
    this.key = key;
    this.target = target;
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
      if (JSON.stringify(next) === JSON.stringify(this.state)) return;
      // Follow the newest step, unless the person scrolled back to read.
      const atEnd = this.scroll.offset().y + this.scroll.viewport_size().height >= this.scroll.content_size().height - 60;
      this.state = next;
      if (atEnd && next.steps?.length) this.scroll.scroll_to_item(next.steps.length - 1);
      cx.notify();
    });
  }

  step(t, s, i, steps) {
    const under = s.k === "result" || s.k === "fail";
    // The time is written where a step starts, once per minute.
    const before = steps.slice(0, i).findLast(x => x.at && x.k !== "result" && x.k !== "fail");
    const time = !under && s.at && (!before || clock(before.at) !== clock(s.at)) ? clock(s.at) : "";
    const tool = text => div().w(72).flex_none().truncate().font_family(mono()).text_size(SMALL).line_height("18px").text_color(t.accent).child(text);
    const body = s.k === "call" ? h_flex().flex_1().min_w(0).gap(8).items_start().child(tool(s.tool)).child(div().flex_1().min_w(0).child(lines(t, firstLines(s.text, 2))))
      : under ? h_flex().flex_1().min_w(0).gap(8).items_start().child(tool(""))
        .child(div().flex_1().min_w(0).child(lines(t, s.k === "fail" ? lastLines(s.text, 4).map(line => [line, t.blocked]) : firstLines(s.text, 3).map(line => [line, t.muted]))))
      : s.k === "say" ? div().flex_1().min_w(0).text_size(TEXT).line_height("19px").child(cut(prose(s.text), 700))
      : div().flex_1().min_w(0).text_size(SMALL).line_height("18px").text_color(t.muted).child(`${s.k === "told" ? "Told: " : ""}${cut(prose(s.text), 360)}`);
    return h_flex().flex_none().gap(10).items_start().pt(under ? 1 : 9)
      .child(div().w(38).flex_none().text_size(LABEL).line_height("18px").text_color(t.dim).child(time))
      .child(body);
  }

  render(t) {
    const s = this.state;
    if (s.status === "reading") return note(t, "Reading what it did");
    if (s.status === "failed") return note(t, `Its records could not be read: ${s.why}`, t.blocked);
    if (s.status !== "read") return note(t, "");
    if (!s.found) return note(t, "The Pot's records hold no conversation for it.");
    return v_flex().flex_1().min_h(0)
      .when(Boolean(s.brief), el => el.child(h_flex().flex_none().px(14).py(10).gap(10).items_start().border_b(1).border_color(t.border)
        .child(div().w(38).flex_none().text_size(LABEL).line_height("18px").font_semibold().text_color(t.dim).child("BRIEF"))
        .child(div().flex_1().min_w(0).text_size(SMALL).line_height("18px").text_color(t.muted).child(cut(prose(s.brief), 420)))))
      .child(s.steps.length
        ? v_flex().id(`feed-${this.key}`).track_scroll(this.scroll).flex_1().min_h(0).px(14).pb(14).overflow_y_scrollbar()
          .children(s.steps.map((step, i) => this.step(t, step, i, s.steps)))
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
    const fact = (label, value, color) => h_flex().gap(6).items_center().child(div().text_color(t.dim).child(label)).child(div().text_color(color ?? t.foreground).child(value));
    const gateway = pot.status?.gateway, used = pot.context ? pot.context.used / pot.context.window : null;
    return h_flex().flex_none().h(34).px(14).gap(22).items_center().border_b(1).border_color(t.border).text_size(SMALL)
      .when(Boolean(gateway), el => el.child(fact("Gateway", gateway.text, gateway.running ? null : t.blocked)))
      .when(Boolean(pot.status?.service), el => el.child(fact("Service", pot.status.service)))
      .when(used !== null, el => el.child(h_flex().gap(6).items_center().child(div().text_color(t.dim).child("Context")).child(meter(t, used))
        .child(`${Math.round(used * 100)}% of ${Math.round(pot.context.window / 1000)}k`)))
      .when(Boolean(pot.error), el => el.child(fact("Last update failed", pot.error, t.blocked)));
  }

  // The terminals the picked child started: the rows under it in the queue.
  workers(t, m, pick) {
    const rows = rowsOf(m);
    const at = rows.findIndex(r => r.id === `c:${pick.machine}/${pick.id}`);
    const out = [];
    for (let i = at + 1; at >= 0 && i < rows.length && rows[i].d === 2; i++) if (rows[i].pick) out.push(rows[i]);
    if (!out.length) return null;
    return h_flex().flex_none().h(38).px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(SMALL)
      .child(div().text_color(t.dim).child("Terminals"))
      .children(out.map(r => h_flex().id(`worker-${r.id}`).h(24).px(8).gap(6).flex_none().items_center().rounded(6).border(1).border_color(t.border).cursor_pointer()
        .hover(s => s.bg(t.hover)).tooltip(r.tip).on_click(() => run("terminal.peek", { terminal: r.pick.terminal }))
        .child(glyph(t, r.s)).child(r.t)));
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
        .child(records ? this.feed.render(t) : note(t, pot?.error ?? `Nothing read from ${pick.machine} yet.`));
    } else {
      const trace = this.trace(pick, m.self, cx);
      body = trace.state === "read" ? div().id("detail-trace").size_full().min_h(0).px(14).py(10).overflow_y_scrollbar()
          .child(lines(t, [[`$ pots trace ${pick.id}`, t.accent], ...condense(t, trace.text)]))
        : note(t, trace.state === "reading" ? `Reading the trace of ${pick.id} on ${pick.machine}` : `The trace could not be read: ${trace.why}`, trace.state === "failed" ? t.blocked : null);
    }
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(TEXT).child(body);
  }
}
