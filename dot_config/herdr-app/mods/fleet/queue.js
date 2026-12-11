// The window's first row (jump, Focus or Wall) and the queue: the only list in the window.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, run, setAgentOrder, window } from "herdr";
import { rowId } from "./model.js";
import { model, node, open, picked, showView, viewName } from "./store.js";
import { control, icon, row, tint, unzoom } from "./ui.js";

const TONE = { blocked: "blocked", error: "blocked", working: "working", done: "done" };
// Below this height the queue gives up the second lines that can go, and folds Quiet.
const ROOMY = 880;

/** The first row: macOS draws its window buttons on the left of it, and the rest of it moves the window. */
export function top(t, wall) {
  const mac = window()?.platform === "macos" && !window()?.fullscreen;
  const current = viewName();
  const choice = (name, label, glyphName) => control(h_flex().id(`view-${name}`).h(22).px(9).gap(6).items_center().rounded(5).text_size(12)
    .text_color(current === name ? t.foreground : t.muted)
    .when(current === name, el => el.bg(t.background).font_semibold())
    .on_click(() => showView(name))).child(icon(glyphName, 12)).child(label);
  const controls = h_flex().h_full().flex_none().items_center().gap(6).pl(mac ? 78 : 9).pr(7)
    .child(div().flex_1())
    .child(control(h_flex().id("jump").w(26).h(24).items_center().justify_center().rounded(6).text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Search or run").on_click(() => run("app.palette"))).child(icon("search", 13)))
    .child(h_flex().p(2).rounded(7).bg(tint(t.border, 0.7)).child(choice("focus", "Focus", "panel-left")).child(choice("wall", "Wall", "layout-grid")));
  if (!wall) return controls.size_full();
  // On the wall the controls keep the place they have over the queue, and the row ends with what the wall leaves out.
  return h_flex().size_full().items_center().pr(16)
    .child(controls.w(node("sidebar")?.size?.px ?? 384))
    .child(div().flex_1())
    .child(h_flex().gap(18).text_size(11.5).text_color(t.muted).children(model().rest.map(([label, count]) =>
      h_flex().gap(5).child(label).child(div().text_color(t.foreground).font_semibold().child(String(count))))));
}

export class Queue {
  constructor() {
    this.height = 0;
    this.quietOpen = null;
  }

  render(t) {
    const m = model();
    setAgentOrder(m.order);
    const compact = this.height > 0 && this.height < ROOMY;
    const pick = picked();
    const current = pick ? rowId(pick) : focused()?.terminal ? `t:${focused().terminal}` : null;
    const quietOpen = this.quietOpen ?? !compact;
    const out = [];
    if (m.data.error) out.push(div().flex_none().px(9).py(4).text_size(11.5).text_color(t.blocked).child(`The machines could not be asked: ${m.data.error}`));
    else if (!m.data.self) out.push(div().flex_none().px(9).py(4).text_size(11.5).text_color(t.dim).child("Asking the machines"));
    for (const s of m.sections) {
      const quiet = s.key === "idle";
      const folded = quiet && !quietOpen;
      out.push(h_flex().id(`section-${s.key}`).flex_none().h(26).mt(2).px(9).gap(7).items_center().rounded(7).text_size(11).font_semibold()
        .text_color(s.count && TONE[s.key] ? t[TONE[s.key]] : t.muted)
        .child(s.label.toUpperCase()).child(div().text_color(t.dim).child(String(s.count)))
        .when(quiet, el => el.cursor_pointer().hover(x => x.bg(t.hover))
          .on_click((_e, cx) => { this.quietOpen = !quietOpen; cx.notify(); })
          .child(div().flex_1())
          .when(folded, x => x.child(div().font_normal().text_color(t.dim).child("folded")))
          .child(icon(folded ? "chevron-right" : "chevron-down", 12).text_color(t.dim))));
      if (folded) continue;
      for (const r of s.rows) out.push(row(t, r, { current: r.id === current, compact, onClick: r.pick ? () => open(r.pick) : null }));
      if (s.note) out.push(div().flex_none().pl(30).pr(9).py(3).text_size(11.5).text_color(t.dim).truncate().child(s.note));
    }
    return v_flex().id("fleet-queue").size_full().min_h(0).px(6).pb(6).text_size(12.5).text_color(t.foreground)
      .on_size_change((size, cx) => {
        const height = unzoom(size.height);
        if (Math.abs(height - this.height) > 1) { this.height = height; cx.notify(); }
      })
      .child(v_flex().id("fleet-queue-rows").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(out));
  }
}
