// The timeline: the only place that says when. What each machine did, and what its routines will start. It is a
// block of the layout that the bar under it shows and hides.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared, settings, shared } from "herdr";
import { clock } from "./model.js";
import { model, picked, toggleTimeline } from "./store.js";
import { LABEL, SMALL, icon, tint } from "./ui.js";

const NAMES = 132, LANE = 24, TICK = 7200000, EDGE = 14;
// A routine's name as wide as it is drawn, near enough to say whether it fits: the toolkit measures no text.
const wide = name => name.length * 6.2 + 2;

/** `width`: the block's width in window pixels, or null before it was first laid out. */
export function timeline(t, width) {
  const m = model();
  const now = Date.now();
  const filter = shared("fleet.machine") ?? null;
  const pick = picked();
  const x = at => Math.max(0, Math.min(100, (at - m.from) / (m.to - m.from) * 100));
  const pc = v => `${v.toFixed(2)}%`;
  const here = x(now);
  // The lanes' own width, to place what must not overlap. A size is reported in window pixels, a layout is not.
  const room = width === null ? null : Math.max(0, width / settings().zoom - NAMES - EDGE);
  const hours = [];
  for (let at = Math.ceil(m.from / TICK) * TICK; at <= m.to; at += TICK) hours.push(at);
  const mark = (id, title, at) => div().id(id).absolute().left(pc(x(at))).tooltip(title);
  const dot = (id, title, at) => mark(id, title, at).top(7.5).ml(-4.5).size(9).rounded_full();

  const lane = l => {
    // The band, the hours and the present are drawn in each lane, under its marks: nothing lies over what is hovered.
    const marks = [
      div().absolute().left(0).w(pc(here)).top(1).bottom(1).rounded_l(4).bg(tint(t.foreground, 0.055)),
      div().absolute().left(pc(here)).right(0).top(1).bottom(1).rounded_r(4).bg(tint(t.foreground, 0.02)),
      ...hours.map(at => div().absolute().left(pc(x(at))).top(1).bottom(1).w(1).bg(tint(t.foreground, 0.06))),
    ];
    if (l.down) {
      const since = l.down.since ?? now;
      marks.push(div().absolute().left(pc(x(since))).w(pc(here - x(since))).top(1).bottom(1).bg(tint(l.pots ? t.blocked : t.dim, 0.2)));
      marks.push(div().absolute().left(pc(here)).top(0).h(LANE).pl(8).line_height(`${LANE}px`).text_size(LABEL).text_color(l.pots ? t.blocked : t.dim).whitespace_nowrap()
        .child(l.down.since ? `unreachable since ${clock(l.down.since)}` : "unreachable"));
    }
    l.wakes.forEach((w, i) => {
      const end = Math.min(now, w.at + w.seconds * 1000);
      marks.push(mark(`wake-${l.name}-${i}`, w.title, w.at).top(7).h(10).w(pc(x(end) - x(w.at))).min_w(3).rounded(3).bg(tint(t.accent, 0.5)));
    });
    l.runs.forEach((r, i) => marks.push(mark(`run-${l.name}-${i}`, r.title, r.from).top(6).h(12).w(pc(here - x(r.from))).min_w(3).rounded(3).bg(t.working)));
    l.wakes.forEach((w, i) => { if (w.error) marks.push(mark(`error-${l.name}-${i}`, `${w.title} · an error`, w.at).top(4).w(3).ml(-1).h(16).rounded(1.5).bg(t.blocked)); });
    l.exits.forEach((e, i) => marks.push(mark(`exit-${l.name}-${i}`, e.title, e.at).top(4).w(3).ml(-1).h(16).rounded(1.5).bg(t.blocked)));
    l.done.forEach((d, i) => marks.push(dot(`done-${l.name}-${i}`, d.title, d.at).bg(t.done)));
    l.blocked.forEach((b, i) => marks.push(dot(`blocked-${l.name}-${i}`, b.title, b.at).bg(t.blocked)));
    // One target for a routine's mark and its name: the hover says which routine it is, when it runs and what it
    // does. The name goes where it has room: right of its mark, else left of it, else the mark stands alone.
    let taken = here / 100 * (room ?? 0);
    l.due.forEach((d, i) => {
      const at = x(d.at) / 100 * (room ?? 0), next = l.due[i + 1] ? x(l.due[i + 1].at) / 100 * room - 10 : room;
      const side = room === null ? null : at + 10 + wide(d.name) <= next ? "right" : at - 10 - wide(d.name) >= taken + 6 ? "left" : null;
      taken = side === "right" ? at + 10 + wide(d.name) : at + 5;
      const ring = div().size(9).flex_none().rounded_full().border(1.5).border_color(t.muted);
      const name = div().whitespace_nowrap().child(d.name);
      const target = h_flex().id(`due-${l.name}-${i}`).absolute().top(0).h(LANE).gap(5).items_center().text_size(LABEL).text_color(t.muted)
        .hover(s => s.text_color(t.foreground)).tooltip(d.tip);
      marks.push(side === "left" ? target.right(pc(100 - x(d.at))).mr(-4.5).child(name).child(ring)
        : target.left(pc(x(d.at))).ml(-4.5).child(ring).when(side === "right", el => el.child(name)));
    });
    if (pick?.type === "errors" && pick.machine === l.name) marks.push(div().absolute().left(pc(x(pick.at))).ml(-5).w(10).top(1).bottom(1).rounded(3).border(1.5).border_color(t.foreground));
    marks.push(div().absolute().left(pc(here)).top(0).bottom(0).w(1).bg(t.foreground));
    const on = filter === l.name;
    return h_flex().h(LANE).flex_none().items_center()
      .child(h_flex().id(`lane-${l.name}`).w(NAMES).h_full().flex_none().pl(14).pr(8).items_center().cursor_pointer().text_size(SMALL)
        .text_color(on ? t.foreground : t.muted).when(on, el => el.font_medium()).when(Boolean(filter) && !on, el => el.opacity(0.45))
        .hover(s => s.text_color(t.foreground)).tooltip(on ? "Show every machine again" : `Show only ${l.name}`)
        .on_click(() => setShared("fleet.machine", on ? null : l.name))
        .child(div().min_w(0).truncate().child(l.name)))
      .child(div().relative().flex_1().h(LANE).children(marks));
  };

  const key = (swatch, label) => h_flex().gap(6).items_center().child(swatch).child(label);
  const ticks = hours.filter(at => Math.abs(x(at) - here) > 4 && x(at) < 98).map(at => div().absolute().left(pc(x(at))).ml(-15).top(2).child(clock(at)));
  return v_flex().size_full().min_h(0).pr(EDGE).bg(t.chrome).border_t(1).border_color(t.border).text_color(t.foreground)
    .child(h_flex().h(30).flex_none().pl(8).gap(8).items_center().text_size(LABEL)
      .child(h_flex().id("timeline-hide").size(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer().text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Hide the timeline").on_click(toggleTimeline).child(icon("chevron-down", 14)))
      .child(div().font_medium().text_color(t.muted).child("Timeline"))
      .child(div().text_color(t.dim).child(`${clock(m.from)} to ${clock(m.to)}`))
      .child(div().flex_1())
      .child(h_flex().gap(16).text_color(t.dim)
        .child(key(div().w(14).h(10).rounded(3).bg(tint(t.accent, 0.5)), "wake"))
        .child(key(div().w(3).h(12).rounded(1.5).bg(t.blocked), "error"))
        .child(key(div().w(14).h(12).rounded(3).bg(t.working), "working"))
        .child(key(div().size(9).rounded_full().bg(t.done), "finished"))
        .child(key(div().size(9).rounded_full().border(1.5).border_color(t.muted), "routine due"))))
    .child(v_flex().id("fleet-lanes").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(m.lanes.map(lane)))
    .child(h_flex().h(24).flex_none().items_center()
      .child(div().w(NAMES).flex_none())
      .child(div().relative().flex_1().h(24).text_size(LABEL).text_color(t.dim).children(ticks)
        .child(div().absolute().left(pc(here)).ml(-20).top(2).h(18).px(5).line_height("18px").rounded(4).bg(t.foreground).text_color(t.background).font_semibold().child(clock(now)))));
}
