// The strip above the queue (search) and the queue: the switch between the agents and each Pot, then the shown
// view's list, the only list in the window.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { keys, openOverlay, run, setAgentOrder, window } from "herdr";
import { clock, holds, stamp } from "./model.js";
import { currentId, dismiss, isShut, model, open, setView, shownSections, terminalIn, toggleFold } from "./store.js";
import { along, hoursOf, laneMarks } from "./timeline.js";
import { LABEL, MICRO, SMALL, TEXT, action, control, count, icon, meter, pill, row, shortcut, spinner, tint } from "./ui.js";

/**
 * The strip above the queue: macOS draws its window buttons on its left, and what the search and the + leave moves the
 * window. The + opens Herdr's own menu of what can be started: a terminal, an agent, a space, a worktree.
 */
export function top(t) {
  const mac = window()?.platform === "macos";
  const palette = keys().find(k => k.action === "app.palette" && k.section === "global")?.keys;
  const box = id => h_flex().id(id).h(26).items_center().rounded(7).border(1).border_color(t.border).bg(t.surface).text_color(t.dim)
    .hover(s => s.border_color(t.input).text_color(t.muted));
  return h_flex().size_full().items_center().gap(6).pl(mac && !window()?.fullscreen ? 80 : 8).pr(8)
    .child(control(box("jump").flex_1().min_w(0).pl(9).pr(5).gap(7).text_size(SMALL).on_click(() => run("app.palette")))
      .child(icon("search", 13)).child(div().flex_1().min_w(0).truncate().child("Search or run"))
      .when(Boolean(palette), el => el.child(div().flex_none().h(16).px(4).rounded(4).bg(tint(t.foreground, 0.06)).text_size(MICRO).line_height("16px").child(shortcut(palette, mac)))))
    .child(control(box("new").w(26).flex_none().justify_center().tooltip("New terminal, agent, space or worktree")
      .on_click(() => openOverlay({ mod: "fleet-new", kind: "popup", width: 250, height: 560 })))
      .child(icon("plus", 14)));
}

// The switch: the agents on a wide tile of their own, then a tile per Pot. A tile says how its view is: a dot in the
// colour of its most urgent state (a breathing red for needs you, amber for working), what needs the person (a warning
// when a Pot cannot work, a count) and how many work, in solid badges. The shown view is filled with the accent.
// The Pot tiles are as wide as their names and wrap onto a new line, so a name is never cut however many Pots there
// are; a Pot's tile drops the "pot-" every Pot's name starts with, and its tooltip keeps the whole name.
function views(t, m) {
  const badge = (color, ink, lead, n) => h_flex().h(17).min_w(17).px(5).gap(3).flex_none().items_center().justify_center().rounded_full()
    .bg(color).text_color(ink).text_size(MICRO).font_bold().when(Boolean(lead), el => el.child(lead)).child(String(n));
  const tile = (tab, hero) => {
    const on = tab.key === m.view;
    const ink = on ? t.accent_foreground : t.surface;
    const tone = tab.alarm || tab.needs > 0 ? t.blocked : tab.working > 0 ? t.working : null;
    const short = tab.pot ? tab.label.replace(/^pot-/, "") : tab.label;
    return h_flex().id(`view-${tab.key}`).flex_none().flex_grow(1).h(hero ? 36 : 30).px(hero ? 12 : 9).gap(hero ? 8 : 6).items_center()
      .rounded(hero ? 10 : 8).border(1).cursor_pointer().whitespace_nowrap()
      .tooltip(tab.pot ? `${tab.label}${tab.tip ? ` · ${tab.tip}` : ""}` : tab.tip)
      .when(on, el => el.bg(t.accent).border_color(t.accent).text_color(t.accent_foreground).shadow_md())
      .when(!on, el => el.bg(t.surface).border_color(tone ? tint(tone, 0.45) : t.border).text_color(t.foreground)
        .hover(s => s.border_color(t.accent).bg(tint(t.accent, 0.08))))
      .on_click(() => setView(tab.key))
      .child(hero
        ? icon("bot", 16).text_color(on ? t.accent_foreground : t.accent)
        : div().size(7).flex_none().rounded_full().bg(on ? t.accent_foreground : tone ?? tint(t.dim, 0.6))
          .when(tone === t.blocked, el => el.loop("opacity", { from: 0.35, to: 1, period: 1600 })))
      .child(div().flex_1().text_size(hero ? TEXT + 1 : SMALL).font_weight(on || hero ? 650 : 500).child(short))
      .when(tab.alarm, el => el.child(icon("alert", 13).text_color(on ? t.accent_foreground : t.blocked)))
      .when(tab.needs > 0, el => el.child(badge(t.blocked, t.surface, null, tab.needs)))
      .when(tab.working > 0, el => el.child(badge(on ? t.accent_foreground : t.working, on ? t.accent : ink,
        spinner(t, 10).text_color(on ? t.accent : ink), tab.working)));
  };
  return v_flex().flex_none().mx(2).mb(10).gap(5)
    .children(m.tabs.filter(tab => !tab.pot).map(tab => tile(tab, true)))
    .child(h_flex().flex_wrap().gap(5).children(m.tabs.filter(tab => tab.pot).map(tab => tile(tab, false))));
}

const STATE = { working: "working", blocked: "blocked", error: "blocked" };

// The rows of the agents that share a tab: a card, faintly tinted in the tab's own colour, the same in every section.
// The theme's red, yellow and sixth colour are left out: in some themes they are those of needs you and working.
function together(t, hue, rows) {
  const hues = [t.ansi4, t.ansi5, t.ansi2];
  const color = hues[hue % hues.length];
  return v_flex().flex_none().my(2).rounded(9).border(1).border_color(tint(color, 0.2)).bg(tint(color, 0.06)).children(rows);
}

// A Pot's card: who it is and how it is, how full its context is, its next routine, whether its gateway runs, and its
// day, drawn as its lane of the timeline. A click opens the Pot.
function card(t, m, c, current) {
  const now = Date.now();
  const color = t[STATE[c.s] ?? "dim"];
  const full = c.context ? c.context.used / c.context.window : null;
  const fact = (id, tip, children) => h_flex().id(id).gap(6).flex_none().items_center().when(Boolean(tip), el => el.tooltip(tip)).children(children);
  const online = c.gateway?.running ?? false;
  const labels = hoursOf(m).filter((_, i) => i % 2 === 0).filter(at => { const share = (at - m.from) / (m.to - m.from); return share > 0.05 && share < 0.95; });
  return v_flex().id(`card-${c.machine}`).flex_none().mx(2).mb(6).px(12).pt(10).pb(6).gap(8).rounded(10).border(1)
    .border_color(current ? tint(t.accent, 0.65) : t.border).bg(t.surface).cursor_pointer()
    .when(!current, el => el.hover(s => s.border_color(t.input))).on_click(() => open(c.pick))
    .child(h_flex().gap(8).items_center().whitespace_nowrap()
      .child(icon("bot", 17).text_color(t.accent))
      .child(div().flex_none().text_size(TEXT + 1).font_semibold().child(c.t))
      .child(div().flex_1().min_w(0).truncate().text_size(SMALL).text_color(t.dim).child(c.role))
      .child(div().id(`card-state-${c.machine}`).flex_none().when(Boolean(c.why), el => el.tooltip(c.why))
        .child(pill(t, c.say, color, c.s === "working" ? spinner(t, 11) : c.s === "idle" ? null : icon("alert", 12)))))
    .child(h_flex().gap(14).items_center().text_size(LABEL).text_color(t.muted).whitespace_nowrap()
      .when(full !== null, el => el.child(fact(`card-context-${c.machine}`,
        `Context: ${Math.round(c.context.used / 1000)}k of ${Math.round(c.context.window / 1000)}k tokens${c.context.compactAt ? `, compacts at ${Math.round(c.context.compactAt / c.context.window * 100)}%` : ""}`,
        [div().child("context"), meter(t, full), div().text_color(t.foreground).child(`${Math.round(full * 100)}%`)])))
      .when(Boolean(c.next), el => el.child(fact(`card-next-${c.machine}`, "Its next routine",
        [icon("clock", 12).text_color(t.dim), div().text_color(t.foreground).child(`${c.next.name} ${stamp(c.next.at, now)}`)])))
      .when(Boolean(c.gateway), el => el.child(fact(`card-gateway-${c.machine}`, `Gateway: ${c.gateway.text}${c.channels.length ? ` · channels ${c.channels.join(", ")}` : ""}`,
        [div().size(6).rounded_full().bg(online ? t.done : t.blocked), div().child(online ? "online" : "offline")])))
      .when(c.warns.length > 0, el => el.child(fact(`card-warn-${c.machine}`, c.warns.join("\n"), [icon("alert", 12).text_color(t.working)]))))
    .when(Boolean(c.lane), el => el.child(v_flex().gap(2)
      .child(div().relative().h(24).children(laneMarks(t, c.lane, m, now, null)))
      .child(div().relative().h(14).text_size(MICRO).text_color(t.dim).children(labels.map(at => div().absolute().left(along(m, at)).ml(-14).child(clock(at)))))));
}

export class Queue {
  constructor() {
    // The folder label under the pointer, which shows its fold mark.
    this.hovered = null;
  }

  render(t) {
    const m = model();
    setAgentOrder(m.order);
    const current = currentId();
    const out = [];
    if (m.data.error) out.push(div().flex_none().px(8).py(6).text_size(SMALL).text_color(t.blocked).child(`The machines could not be asked: ${m.data.error}`));
    if (m.card) out.push(card(t, m, m.card, holds(m.card, current)));
    // A section with nothing in it is not drawn: what the queue shows is what there is. Its heading reads as a divider
    // (small capitals, its count, a rule across), so that it is not taken for one of the folder names under it.
    // What needs a decision is a tray of its own, tinted in its colour, so that it catches the eye from afar.
    for (const s of shownSections(m)) {
      const wakes = s.action === "seen" ? [...new Set(m.sections.find(x => x.key === s.key).rows.map(r => r.machine))] : [];
      const tray = s.tone === "blocked";
      const gap = out.length ? 8 : 0;
      const heading = h_flex().id(`section-${s.fold}`).flex_none().h(26).pl(8).pr(5).gap(7).items_center().rounded(7).cursor_pointer().text_size(LABEL)
        .hover(x => x.bg(t.hover)).tooltip(s.shut ? `Show ${s.label}` : `Hide ${s.label}`)
        .on_click(() => toggleFold(s.fold, s.start))
        .when(s.shut, el => el.child(icon("chevron-right", 12).text_color(t.dim)))
        .when(tray, el => el.child(icon("alert", 12).text_color(t.blocked)))
        .child(div().flex_none().text_size(MICRO).font_semibold().text_color(s.tone ? t[s.tone] : t.muted).child(s.label.toUpperCase()))
        .child(tray ? count(t, s.count, t.blocked) : div().flex_none().max_w(200).truncate().text_size(MICRO).text_color(t.dim).child(s.shut && s.note ? s.note : String(s.count)))
        .child(div().flex_1().min_w(12).h(1).when(!tray, el => el.bg(t.border)))
        .when(wakes.length > 0, el => el.child(action(t, `seen-${s.fold}`, "check-check", "Mark these failed wakes seen", () => dismiss(wakes))));
      const drawn = s.rows.map(r => {
        const folder = r.kind === "folder";
        return row(t, folder ? { ...r, shut: isShut(r.fold, r.shut) } : r, {
          current: holds(r, current),
          onClick: folder ? () => toggleFold(r.fold, r.shut) : r.pick ? () => open(r.pick) : null,
          onHover: folder ? (over, cx) => { if (over) this.hovered = r.id; else if (this.hovered === r.id) this.hovered = null; cx.notify(); } : null,
          peek: this.hovered === r.id,
          // A folder of the open list takes a terminal while the pointer is on it.
          actions: folder && r.icon === "folder" && this.hovered === r.id
            ? [action(t, `new-${r.id}`, "plus", `New terminal in ${r.t} · ${r.machine}`, () => terminalIn(r, m.data.self))] : null,
        });
      });
      const rows = [];
      for (let i = 0; i < s.rows.length;) {
        const hue = s.rows[i].hue ?? -1;
        let j = i + 1;
        while (hue >= 0 && j < s.rows.length && s.rows[j].hue === hue) j++;
        rows.push(hue < 0 ? drawn[i] : together(t, hue, drawn.slice(i, j)));
        i = j;
      }
      if (tray) out.push(v_flex().flex_none().mt(gap).p(3).rounded(10).border(1).border_color(tint(t.blocked, 0.3)).bg(tint(t.blocked, 0.07))
        .child(heading).children(rows));
      else out.push(heading.mt(gap), ...rows);
    }
    if (!out.length) out.push(div().flex_none().px(8).py(6).text_size(SMALL).text_color(t.dim).child(!m.data.self ? "Asking the machines" : "Nothing runs and nothing waits."));
    return v_flex().id("fleet-queue").size_full().min_h(0).px(6).pb(6).text_color(t.foreground)
      .child(views(t, m))
      .child(v_flex().id(`fleet-queue-rows-${m.view}`).flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(out));
  }
}
