// The timeline (the only place that says when: what each machine did, what its routines will start) and the
// machine menu its bottom-left button opens.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, setShared, shared } from "herdr";
import { clock, span } from "./model.js";
import { model, picked } from "./store.js";
import { control, icon, tint } from "./ui.js";

const LABEL = 132, LANE = 20;

export function openMachines() {
  const count = model().names.length;
  // Far below the window: Herdr keeps a popup inside it, so the menu lands in the bottom-left corner, over its button.
  openOverlay({ mod: "fleet", kind: "popup", width: 540, height: 26 * (count + 1) + 23, at: { x: 8, y: 100000 }, props: { view: "machines" } });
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
  const dot = (id, title, at) => mark(id, title, at).top(6).ml(-4).size(8).rounded_full();

  const lane = l => {
    const marks = [div().absolute().left(pc(here)).right(0).top(0).bottom(0).bg(t.chrome)];
    if (l.down) {
      const since = l.down.since ?? now;
      marks.push(div().absolute().left(pc(x(since))).w(pc(here - x(since))).top(0).bottom(0).bg(tint(l.pots ? t.blocked : t.dim, 0.2)));
      marks.push(div().absolute().left(pc(here)).top(0).h(LANE).pl(8).line_height(`${LANE}px`).text_size(11).text_color(l.pots ? t.blocked : t.dim).whitespace_nowrap()
        .child(l.down.since ? `unreachable since ${clock(l.down.since)}` : "unreachable"));
    }
    l.wakes.forEach((w, i) => {
      const end = Math.min(now, w.at + w.seconds * 1000);
      marks.push(mark(`wake-${l.name}-${i}`, `${clock(w.at)} ${w.kind}, ${span(w.seconds * 1000)}`, w.at).top(6).h(8).w(pc(x(end) - x(w.at))).min_w(2).rounded(2).bg(tint(t.accent, 0.5)));
    });
    l.runs.forEach((r, i) => marks.push(mark(`run-${l.name}-${i}`, r.title, r.from).top(5).h(10).w(pc(here - x(r.from))).min_w(3).rounded(3).bg(t.working)));
    l.wakes.forEach((w, i) => { if (w.error) marks.push(mark(`error-${l.name}-${i}`, `${clock(w.at)} ${w.kind}: an error`, w.at).top(2).w(2).h(16).rounded(1).bg(t.blocked)); });
    l.exits.forEach((e, i) => marks.push(mark(`exit-${l.name}-${i}`, e.title, e.at).top(2).w(2).h(16).rounded(1).bg(t.blocked)));
    l.done.forEach((d, i) => marks.push(dot(`done-${l.name}-${i}`, d.title, d.at).bg(t.done)));
    l.blocked.forEach((b, i) => marks.push(dot(`blocked-${l.name}-${i}`, b.title, b.at).bg(t.blocked)));
    l.due.forEach((d, i) => {
      // The name goes on the right of its mark, or on the left when the next mark leaves it no room.
      const tight = l.due[i + 1] && x(l.due[i + 1].at) - x(d.at) < 7;
      marks.push(dot(`due-${l.name}-${i}`, `${d.name} ${clock(d.at)}`, d.at).border(1.5).border_color(t.muted));
      marks.push((tight ? div().absolute().right(pc(100 - x(d.at))).pr(9) : div().absolute().left(pc(x(d.at))).pl(9))
        .top(0).h(LANE).line_height(`${LANE}px`).text_size(11).text_color(t.dim).whitespace_nowrap().child(d.name));
    });
    if (pick?.type === "errors" && pick.machine === l.name) marks.push(div().absolute().left(pc(x(pick.at))).ml(-4).w(9).top(0).bottom(0).rounded(3).border(1.5).border_color(t.foreground));
    return h_flex().h(LANE).flex_none().items_center()
      .child(div().w(LABEL).flex_none().pl(14).truncate().text_size(11.5).text_color(filter === l.name ? t.foreground : t.muted)
        .when(Boolean(filter) && filter !== l.name, el => el.opacity(0.45)).child(l.name))
      .child(div().relative().flex_1().h(LANE).rounded(4).overflow_hidden().bg(tint(t.border, 0.38)).children(marks));
  };

  const key = (swatch, label) => h_flex().gap(5).items_center().child(swatch).child(label);
  const ticks = [];
  for (let at = Math.ceil(m.from / 7200000) * 7200000; at <= m.to; at += 7200000) {
    if (Math.abs(x(at) - here) > 4 && x(at) < 98) ticks.push(div().absolute().left(pc(x(at))).ml(-15).top(3).child(clock(at)));
  }
  return v_flex().size_full().min_h(0).pt(6).pb(5).pr(14).gap(2).bg(t.chrome).border_t(1).border_color(t.border).text_color(t.foreground)
    .child(h_flex().h(15).flex_none().justify_end().gap(14).text_size(11).text_color(t.dim)
      .child(key(div().w(14).h(8).rounded(2).bg(tint(t.accent, 0.5)), "wake"))
      .child(key(div().w(2).h(11).rounded(1).bg(t.blocked), "error"))
      .child(key(div().w(14).h(10).rounded(3).bg(t.working), "working"))
      .child(key(div().size(8).rounded_full().bg(t.done), "finished"))
      .child(key(div().size(8).rounded_full().border(1.5).border_color(t.muted), "routine due")))
    .child(v_flex().id("fleet-lanes").relative().flex_1().min_h(0).gap(2).overflow_y_scrollbar().mode("hover")
      .children(m.lanes.map(lane))
      .child(h_flex().absolute().inset_0().pl(LABEL).child(div().relative().flex_1().h_full().child(div().absolute().left(pc(here)).top(0).bottom(0).w(1).bg(t.foreground)))))
    .child(h_flex().h(20).flex_none().items_center()
      .child(h_flex().w(LABEL).flex_none().pl(8).child(control(h_flex().id("machines").h(18).px(6).gap(6).items_center().rounded(5).text_size(11.5)
        .text_color(filter ? t.foreground : t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Show one machine").on_click(openMachines))
        .child(div().truncate().child(filter ?? "All machines")).child(icon("chevrons-up-down", 10))))
      .child(div().relative().flex_1().h(20).text_size(11).text_color(t.dim).children(ticks)
        .child(div().absolute().left(pc(here)).ml(-19).top(2).h(16).px(5).rounded(4).bg(t.foreground).text_color(t.background).font_semibold().child(clock(now)))));
}

/** The menu: all machines or one. A Pot's line holds what belongs to the machine and to nothing in the queue. */
export function machinesMenu(t) {
  const m = model();
  const filter = shared("fleet.machine") ?? null;
  const choose = name => { setShared("fleet.machine", name); const id = props()?.overlay; if (id) closeOverlay(id); };
  const item = (name, lane) => {
    const pot = name && m.data.machines[name]?.pots ? m.data.machines[name] : null;
    const selected = filter === name;
    const used = pot?.context ? Math.round(pot.context.used / pot.context.window * 100) : null;
    const gib = mib => (mib / 1024).toFixed(1);
    return h_flex().id(`machine-${name ?? "all"}`).h(26).px(9).gap(8).flex_none().items_center().rounded(6).cursor_pointer().whitespace_nowrap()
      .hover(s => s.bg(t.hover)).on_click(() => choose(name))
      .when(Boolean(lane?.down), el => el.opacity(0.5))
      .child(h_flex().w(12).flex_none().child(selected ? icon("check", 12) : div()))
      .child(h_flex().w(190).flex_none().gap(6).items_center().when(selected, el => el.font_semibold())
        .child(div().truncate().child(name ?? "All machines"))
        .when(Boolean(lane?.self), el => el.child(div().flex_none().font_normal().text_size(11.5).text_color(t.dim).child("this machine")))
        .when(Boolean(lane?.down), el => el.child(div().flex_none().font_normal().text_size(11.5).text_color(t.dim).child("unreachable"))))
      .when(used !== null, el => el
        .child(div().w(28).h(4).flex_none().rounded(2).overflow_hidden().bg(t.border)
          .tooltip(`${Math.round(pot.context.used / 1000)}k of ${Math.round(pot.context.window / 1000)}k tokens${pot.context.compactAt ? `, compacts at ${Math.round(pot.context.compactAt / pot.context.window * 100)}%` : ""}`)
          .child(div().h_full().w(`${Math.min(100, used)}%`).bg(used >= 80 ? t.working : t.ansi4)))
        .child(div().w(84).flex_none().text_size(11.5).text_color(t.dim).child(`context ${used}%`)))
      .when(Boolean(pot?.load), el => el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
        .child(`load ${pot.load}${pot.mem ? ` · ${gib(pot.mem.used)} of ${gib(pot.mem.total)} GiB` : ""}`)));
  };
  return v_flex().size_full().p(5).bg(t.popover).text_size(12.5).text_color(t.foreground)
    .child(item(null, null))
    .child(div().h(1).flex_none().my(4).bg(t.border))
    .children(m.lanes.map(l => item(l.name, l)));
}
