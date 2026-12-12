// The strip above the queue (search) and the queue: the only list in the window.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { keys, run, setAgentOrder, setShared, shared, window } from "herdr";
import { currentId, dismiss, markRead, model, open } from "./store.js";
import { LABEL, MICRO, SMALL, action, control, icon, row, shortcut, tint } from "./ui.js";

const TONE = { blocked: "blocked", error: "blocked", working: "working", done: "done" };
// What the queue can be narrowed to: [shared value, label, what it holds].
const KINDS = [
  [null, "All", "Everything that runs or waits"],
  ["pots", "Pots", "The Pots, their children and what they started"],
  ["agents", "Agents", "The coding agents in your terminals and what they started"],
  ["terminals", "Terminals", "The terminals that report no state"],
];

/** The strip above the queue: macOS draws its window buttons on its left, and what the search leaves moves the window. */
export function top(t) {
  const mac = window()?.platform === "macos";
  const palette = keys().find(k => k.action === "app.palette" && k.section === "global")?.keys;
  return h_flex().size_full().items_center().pl(mac && !window()?.fullscreen ? 80 : 8).pr(8)
    .child(control(h_flex().id("jump").flex_1().min_w(0).h(26).pl(9).pr(5).gap(7).items_center().rounded(7).border(1).border_color(t.border).bg(t.surface)
      .text_size(SMALL).text_color(t.dim).hover(s => s.border_color(t.input).text_color(t.muted)).on_click(() => run("app.palette")))
      .child(icon("search", 13)).child(div().flex_1().min_w(0).truncate().child("Search or run"))
      .when(Boolean(palette), el => el.child(div().flex_none().h(16).px(4).rounded(4).bg(tint(t.foreground, 0.06)).text_size(MICRO).line_height("16px").child(shortcut(palette, mac)))));
}

export class Queue {
  constructor() {
    // The row the pointer is on, for the rows that offer something to do.
    this.hovered = null;
  }

  kinds(t, m) {
    const kind = shared("fleet.kind") ?? null;
    return h_flex().flex_none().h(28).mx(2).mb(8).p(2).gap(2).rounded(8).bg(tint(t.foreground, 0.05))
      .children(KINDS.map(([value, label, tip]) => {
        const on = kind === value;
        return h_flex().id(`kind-${value ?? "all"}`).flex_1().min_w(0).h(24).gap(5).items_center().justify_center().rounded(6).cursor_pointer()
          .text_size(SMALL).text_color(on ? t.foreground : t.muted).tooltip(tip)
          .when(on, el => el.bg(t.surface).shadow_sm().font_medium())
          .when(!on, el => el.hover(s => s.text_color(t.foreground)))
          .on_click(() => setShared("fleet.kind", value))
          .child(div().min_w(0).truncate().child(label))
          .child(div().flex_none().font_normal().text_size(MICRO).text_color(t.dim).child(String(m.groups[value ?? "all"])));
      }));
  }

  render(t) {
    const m = model();
    setAgentOrder(m.order);
    const current = currentId();
    const folded = new Set(shared("fleet.folded") ?? []);
    const out = [];
    if (m.data.error) out.push(div().flex_none().px(8).py(6).text_size(SMALL).text_color(t.blocked).child(`The machines could not be asked: ${m.data.error}`));
    // A section with nothing in it is not drawn: what the queue shows is what there is.
    for (const s of m.sections.filter(s => s.rows.length)) {
      const shut = folded.has(s.key);
      const wakes = s.rows.filter(r => r.id.startsWith("e:"));
      // The ended children in Finished, which a click clears; the stage keeps the one it shows.
      const ended = s.key === "done" ? s.rows.filter(r => r.kind === "child").map(r => r.id.slice(2)) : [];
      out.push(h_flex().id(`section-${s.key}`).flex_none().h(26).mt(out.length ? 8 : 0).pl(8).pr(5).gap(7).items_center().rounded(7).cursor_pointer().text_size(LABEL)
        .hover(x => x.bg(t.hover)).tooltip(shut ? `Show ${s.label}` : `Hide ${s.label}`)
        .on_click(() => setShared("fleet.folded", shut ? [...folded].filter(key => key !== s.key) : [...folded, s.key]))
        .child(div().font_medium().text_color(TONE[s.key] ? t[TONE[s.key]] : t.muted).child(s.label))
        .child(div().text_color(t.dim).child(String(s.count)))
        .child(div().flex_1())
        .when(wakes.length > 0, el => el.child(action(t, "seen-all", "check-check", "Mark every failed wake seen", () => dismiss(wakes.map(r => r.machine)))))
        .when(ended.length > 0, el => el.child(action(t, "read-all", "check-check", "Clear the finished children", () => markRead(ended))))
        .when(shut, el => el.child(h_flex().size(20).flex_none().items_center().justify_center().child(icon("chevron-right", 13).text_color(t.dim)))));
      if (shut) continue;
      for (const r of s.rows) {
        // A Pot's failed wakes can be marked seen from the row, without opening them.
        const wake = r.id.startsWith("e:");
        out.push(row(t, r, {
          current: r.id === current,
          onClick: r.pick ? () => open(r.pick) : null,
          onHover: wake ? (over, cx) => { if (over) this.hovered = r.id; else if (this.hovered === r.id) this.hovered = null; cx.notify(); } : null,
          actions: wake && this.hovered === r.id ? [action(t, `seen-${r.machine}`, "check", "Mark seen", () => { this.hovered = null; dismiss([r.machine]); })] : null,
        }));
      }
    }
    if (!out.length) out.push(div().flex_none().px(8).py(6).text_size(SMALL).text_color(t.dim)
      .child(!m.data.self ? "Asking the machines" : shared("fleet.kind") || shared("fleet.machine") ? "Nothing here matches what you narrowed the list to." : "Nothing runs and nothing waits."));
    return v_flex().id("fleet-queue").size_full().min_h(0).px(6).pb(6).text_color(t.foreground)
      .child(this.kinds(t, m))
      .child(v_flex().id("fleet-queue-rows").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(out));
  }
}
