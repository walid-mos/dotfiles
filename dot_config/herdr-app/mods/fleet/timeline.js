// The timeline (the only place that says when: what each machine did, what its routines will start) and the
// machine menu its bottom-left button opens.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, openOverlay, props, setShared, shared } from "herdr";
import * as metrics from "./metrics.js";
import { clock, span } from "./model.js";
import { model, picked } from "./store.js";
import { LABEL, SMALL, TEXT, control, icon, meter, tint } from "./ui.js";

const NAMES = 132, LANE = 22;
// The menu: the height of a line, and how often its load and memory are read again while it is open.
const LINE = 28, SAMPLE = 2000;

export function openMachines() {
  const count = model().names.length;
  // Far below the window: Herdr keeps a popup inside it, so the menu lands in the bottom-left corner, over its button.
  openOverlay({ mod: "fleet", kind: "popup", width: 620, height: LINE * (count + 1) + 23, at: { x: 8, y: 100000 }, props: { view: "machines" } });
}

export function timeline(t) {
  const m = model();
  const now = Date.now();
  const filter = shared("fleet.machine") ?? null;
  const pick = picked();
  const x = at => Math.max(0, Math.min(100, (at - m.from) / (m.to - m.from) * 100));
  const pc = v => `${v.toFixed(2)}%`;
  const here = x(now);
  const mark = (id, title, at) => div().id(id).absolute().left(pc(x(at))).tooltip(title);
  const dot = (id, title, at) => mark(id, title, at).top(6.5).ml(-4.5).size(9).rounded_full();

  const lane = l => {
    const marks = [div().absolute().left(pc(here)).right(0).top(0).bottom(0).bg(t.chrome)];
    if (l.down) {
      const since = l.down.since ?? now;
      marks.push(div().absolute().left(pc(x(since))).w(pc(here - x(since))).top(0).bottom(0).bg(tint(l.pots ? t.blocked : t.dim, 0.2)));
      marks.push(div().absolute().left(pc(here)).top(0).h(LANE).pl(8).line_height(`${LANE}px`).text_size(LABEL).text_color(l.pots ? t.blocked : t.dim).whitespace_nowrap()
        .child(l.down.since ? `unreachable since ${clock(l.down.since)}` : "unreachable"));
    }
    l.wakes.forEach((w, i) => {
      const end = Math.min(now, w.at + w.seconds * 1000);
      marks.push(mark(`wake-${l.name}-${i}`, w.title, w.at).top(6).h(10).w(pc(x(end) - x(w.at))).min_w(3).rounded(3).bg(tint(t.accent, 0.5)));
    });
    l.runs.forEach((r, i) => marks.push(mark(`run-${l.name}-${i}`, r.title, r.from).top(5).h(12).w(pc(here - x(r.from))).min_w(3).rounded(3).bg(t.working)));
    l.wakes.forEach((w, i) => { if (w.error) marks.push(mark(`error-${l.name}-${i}`, `${w.title} · an error`, w.at).top(3).w(3).ml(-1).h(16).rounded(1.5).bg(t.blocked)); });
    l.exits.forEach((e, i) => marks.push(mark(`exit-${l.name}-${i}`, e.title, e.at).top(3).w(3).ml(-1).h(16).rounded(1.5).bg(t.blocked)));
    l.done.forEach((d, i) => marks.push(dot(`done-${l.name}-${i}`, d.title, d.at).bg(t.done)));
    l.blocked.forEach((b, i) => marks.push(dot(`blocked-${l.name}-${i}`, b.title, b.at).bg(t.blocked)));
    l.due.forEach((d, i) => {
      // One target for the mark and its name: the hover says which routine it is, when it runs and what it does.
      // The name goes on the right of its mark, or on the left when the next mark leaves it no room.
      const tight = l.due[i + 1] && x(l.due[i + 1].at) - x(d.at) < 7;
      const ring = div().size(9).flex_none().rounded_full().border(1.5).border_color(t.muted);
      const name = div().whitespace_nowrap().child(d.name);
      const target = h_flex().id(`due-${l.name}-${i}`).absolute().top(0).h(LANE).gap(5).items_center().text_size(LABEL).text_color(t.dim)
        .hover(s => s.text_color(t.foreground)).tooltip(d.tip);
      marks.push(tight ? target.right(pc(100 - x(d.at))).mr(-4.5).child(name).child(ring) : target.left(pc(x(d.at))).ml(-4.5).child(ring).child(name));
    });
    if (pick?.type === "errors" && pick.machine === l.name) marks.push(div().absolute().left(pc(x(pick.at))).ml(-5).w(10).top(0).bottom(0).rounded(3).border(1.5).border_color(t.foreground));
    return h_flex().h(LANE).flex_none().items_center()
      .child(div().w(NAMES).flex_none().pl(14).truncate().text_size(SMALL).text_color(filter === l.name ? t.foreground : t.muted)
        .when(Boolean(filter) && filter !== l.name, el => el.opacity(0.45)).child(l.name))
      .child(div().relative().flex_1().h(LANE).rounded(4).overflow_hidden().bg(tint(t.border, 0.38)).children(marks));
  };

  const key = (swatch, label) => h_flex().gap(6).items_center().child(swatch).child(label);
  const ticks = [];
  for (let at = Math.ceil(m.from / 7200000) * 7200000; at <= m.to; at += 7200000) {
    if (Math.abs(x(at) - here) > 4 && x(at) < 98) ticks.push(div().absolute().left(pc(x(at))).ml(-15).top(3).child(clock(at)));
  }
  return v_flex().size_full().min_h(0).pt(7).pb(5).pr(14).gap(3).bg(t.chrome).border_t(1).border_color(t.border).text_color(t.foreground)
    .child(h_flex().h(16).flex_none().justify_end().gap(16).text_size(LABEL).text_color(t.dim)
      .child(key(div().w(14).h(10).rounded(3).bg(tint(t.accent, 0.5)), "wake"))
      .child(key(div().w(3).h(12).rounded(1.5).bg(t.blocked), "error"))
      .child(key(div().w(14).h(12).rounded(3).bg(t.working), "working"))
      .child(key(div().size(9).rounded_full().bg(t.done), "finished"))
      .child(key(div().size(9).rounded_full().border(1.5).border_color(t.muted), "routine due")))
    .child(v_flex().id("fleet-lanes").relative().flex_1().min_h(0).gap(2).overflow_y_scrollbar().mode("hover")
      .children(m.lanes.map(lane))
      .child(h_flex().absolute().inset_0().pl(NAMES).child(div().relative().flex_1().h_full().child(div().absolute().left(pc(here)).top(0).bottom(0).w(1).bg(t.foreground)))))
    .child(h_flex().h(22).flex_none().items_center()
      .child(h_flex().w(NAMES).flex_none().pl(8).child(control(h_flex().id("machines").h(22).px(6).gap(6).items_center().rounded(5).text_size(SMALL)
        .text_color(filter ? t.foreground : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Show one machine, and each machine's load").on_click(openMachines))
        .child(div().truncate().child(filter ?? "All machines")).child(icon("chevrons-up-down", 11))))
      .child(div().relative().flex_1().h(22).text_size(LABEL).text_color(t.dim).children(ticks)
        .child(div().absolute().left(pc(here)).ml(-20).top(2).h(18).px(5).line_height("18px").rounded(4).bg(t.foreground).text_color(t.background).font_semibold().child(clock(now)))));
}

/**
 * The menu: all machines or one. A machine's line holds what belongs to the machine and to nothing in the queue:
 * how full its Pot's context is, its load and its memory, the last two read again every two seconds while the
 * menu is open (`live` false: never, for Herdr's check of the script).
 */
export class Machines {
  constructor(cx, live) {
    // name -> { value: { load, cores, total, used } } | { why }
    this.samples = {};
    this.busy = new Set();
    if (!live) return;
    this.sample(cx);
    cx.timer.every(SAMPLE, cx => this.sample(cx));
  }

  sample(cx) {
    for (const l of model().lanes) {
      // A machine that has not answered yet is not asked again.
      if (l.down || this.busy.has(l.name)) continue;
      this.busy.add(l.name);
      cx.spawn(async cx => {
        let next;
        try {
          const got = await exec("sh", ["-c", metrics.SCRIPT], { on: l.self ? null : l.name, timeout: 8000 });
          if (got.code !== 0) throw new Error(`exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0] ?? ""}`);
          next = { value: metrics.parse(got.stdout) };
        } catch (error) {
          next = { why: String(error?.message ?? error) };
        }
        this.busy.delete(l.name);
        this.samples[l.name] = next;
        cx.notify();
      });
    }
  }

  render(t) {
    const m = model();
    const filter = shared("fleet.machine") ?? null;
    const choose = name => { setShared("fleet.machine", name); const id = props()?.overlay; if (id) closeOverlay(id); };
    const cell = (id, width, tip, children) => h_flex().id(id).w(width).flex_none().gap(7).items_center().text_size(SMALL).text_color(t.muted)
      .when(Boolean(tip), el => el.tooltip(tip)).children(children);
    const gib = mib => (mib / 1024).toFixed(1);
    const item = (name, lane) => {
      const pot = name && m.data.machines[name]?.pots ? m.data.machines[name] : null;
      const selected = filter === name;
      const full = pot?.context ? pot.context.used / pot.context.window : null;
      const sample = name ? this.samples[name] : null, v = sample?.value;
      const unread = sample?.why ? [div().text_color(t.blocked).child("no reading")] : name && !lane?.down ? [div().text_color(t.dim).child("reading")] : [];
      const head = text => [div().text_size(LABEL).text_color(t.dim).child(text)];
      return h_flex().id(`machine-${name ?? "all"}`).h(LINE).px(9).gap(10).flex_none().items_center().rounded(6).cursor_pointer().whitespace_nowrap()
        .hover(s => s.bg(t.hover)).on_click(() => choose(name))
        .when(Boolean(lane?.down), el => el.opacity(0.5))
        .child(h_flex().w(12).flex_none().child(selected ? icon("check", 12) : div()))
        .child(h_flex().flex_1().min_w(0).gap(7).items_center().when(selected, el => el.font_semibold())
          .child(div().min_w(0).truncate().child(name ?? "All machines"))
          .when(Boolean(lane?.self), el => el.child(div().flex_none().font_normal().text_size(SMALL).text_color(t.dim).child("this machine")))
          .when(Boolean(lane?.down), el => el.child(div().flex_none().font_normal().text_size(SMALL).text_color(t.dim).child("unreachable"))))
        .child(!name ? cell("head-context", 84, null, head("Pot context"))
          : cell(`context-${name}`, 84, full === null ? null : `${Math.round(pot.context.used / 1000)}k of ${Math.round(pot.context.window / 1000)}k tokens${pot.context.compactAt ? `, compacts at ${Math.round(pot.context.compactAt / pot.context.window * 100)}%` : ""}`,
            full === null ? [] : [meter(t, full), `${Math.round(full * 100)}%`]))
        .child(!name ? cell("head-load", 84, null, head("Load"))
          : cell(`load-${name}`, 84, v ? `load ${v.load.toFixed(2)} over the last minute, on ${v.cores} cores` : sample?.why ?? null,
            v ? [meter(t, v.load / v.cores), v.load.toFixed(2)] : unread))
        .child(!name ? cell("head-memory", 142, null, head("Memory"))
          : cell(`memory-${name}`, 142, v ? `${v.used} of ${v.total} MiB in use` : null,
            v ? [meter(t, v.used / v.total), `${gib(v.used)} of ${gib(v.total)} GiB`] : []));
    };
    return v_flex().size_full().p(5).bg(t.popover).text_size(TEXT).text_color(t.foreground)
      .child(item(null, null))
      .child(div().h(1).flex_none().my(4).bg(t.border))
      .children(m.lanes.map(l => item(l.name, l)));
  }
}
