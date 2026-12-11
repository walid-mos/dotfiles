// The strip above the queue (search) and the queue: the only list in the window.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, run, setAgentOrder, window } from "herdr";
import { rowId } from "./model.js";
import { model, open, picked } from "./store.js";
import { LABEL, SMALL, control, icon, row } from "./ui.js";

const TONE = { blocked: "blocked", error: "blocked", working: "working", done: "done" };

/** The strip above the queue: macOS draws its window buttons on its left, and what the search leaves moves the window. */
export function top(t) {
  const mac = window()?.platform === "macos" && !window()?.fullscreen;
  return h_flex().size_full().items_center().pl(mac ? 80 : 8).pr(8)
    .child(control(h_flex().id("jump").flex_1().min_w(0).h(26).px(9).gap(7).items_center().rounded(7).border(1).border_color(t.border).bg(t.surface)
      .text_size(SMALL).text_color(t.dim).hover(s => s.text_color(t.muted)).on_click(() => run("app.palette")))
      .child(icon("search", 13)).child(div().flex_1().min_w(0).truncate().child("Search or run")));
}

export class Queue {
  constructor() {
    this.quietOpen = true;
  }

  render(t) {
    const m = model();
    setAgentOrder(m.order);
    const pick = picked();
    const current = pick ? rowId(pick) : focused()?.terminal ? `t:${focused().terminal}` : null;
    const out = [];
    if (m.data.error) out.push(div().flex_none().px(8).py(6).text_size(SMALL).text_color(t.blocked).child(`The machines could not be asked: ${m.data.error}`));
    // A section with nothing in it is not drawn: what the queue shows is what there is.
    for (const s of m.sections.filter(s => s.rows.length)) {
      const quiet = s.key === "idle";
      const folded = quiet && !this.quietOpen;
      out.push(h_flex().id(`section-${s.key}`).flex_none().h(28).mt(out.length ? 6 : 0).px(8).gap(7).items_center().rounded(7).text_size(LABEL).font_semibold()
        .text_color(TONE[s.key] ? t[TONE[s.key]] : t.muted)
        .child(s.label.toUpperCase()).child(div().font_normal().text_color(t.dim).child(String(s.count)))
        .when(quiet, el => el.cursor_pointer().hover(x => x.bg(t.hover))
          .on_click((_e, cx) => { this.quietOpen = !this.quietOpen; cx.notify(); })
          .child(div().flex_1())
          .child(icon(folded ? "chevron-right" : "chevron-down", 13).text_color(t.dim))));
      if (!folded) for (const r of s.rows) out.push(row(t, r, { current: r.id === current, onClick: r.pick ? () => open(r.pick) : null }));
    }
    if (!out.length) out.push(div().flex_none().px(8).py(6).text_size(SMALL).text_color(t.dim).child(m.data.self ? "Nothing runs and nothing waits." : "Asking the machines"));
    return v_flex().id("fleet-queue").size_full().min_h(0).px(6).pb(6).text_color(t.foreground)
      .child(v_flex().id("fleet-queue-rows").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(out));
  }
}
