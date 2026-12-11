// The wall: in place of the queue and the stage, one card per piece of work that is running or waits on you.
// Every card has the same size and the same four parts: its name, where it runs, what it is doing, what it started.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { model, open, viewName } from "./store.js";
import { Tails, glyph, lines, mono, segments, tag, tint, unzoom } from "./ui.js";

const GAP = 12, MIN = 420, HEIGHT = 236, CHIPS = 3;

export class Wall {
  constructor(cx) {
    this.width = 0;
    this.tails = new Tails(cx, () => viewName() === "wall" ? model().cards.filter(c => c.kind === "terminal").map(c => c.address) : []);
  }

  // A child has no screen: its card shows what it runs and the last thing that printed.
  doing(t, child) {
    const part = (name, text, small, tone) => h_flex().gap(8).items_start()
      .child(div().w(38).flex_none().pt(1).text_size(11).font_semibold().text_color(t.dim).child(name))
      .child(v_flex().flex_1().min_w(0).max_h(51).overflow_hidden().font_family(mono()).text_size(11.5).line_height("17px").text_color(tone ?? t.foreground)
        .when(Boolean(small), el => el.child(div().text_color(t.muted).child(small))).child(text));
    return v_flex().gap(6)
      .when(Boolean(child.now), el => el.child(part("NOW", child.now.tool === "model" ? "" : child.now.text, child.now.tool === "model" ? child.now.text : `${child.now.tool} · ${child.now.age}`)))
      .when(Boolean(child.out), el => el.child(part("OUT", child.out.text, child.out.age ? `${child.out.age} ago` : "")))
      .when(Boolean(child.warn), el => el.child(part("", child.warn, "", t.blocked)))
      .when(!child.now && !child.out && !child.warn, el => el.child(div().text_size(11.5).text_color(t.dim).child("pots children says nothing more about it.")));
  }

  card(t, c, width, m, cx) {
    const where = c.kind === "child" ? [{ b: c.machine }, ` · ${c.child.id}`] : c.kind === "pot" ? [{ b: c.machine }, " · Pot"] : c.m ?? [{ b: c.machine }];
    const top = c.kind !== "terminal";
    const body = c.kind === "child" ? this.doing(t, c.child)
      : c.kind === "pot" ? lines(t, (m.data.machines[c.machine]?.statusText ?? "").split("\n").map(line => /^gateway: /.test(line) ? [line, t.blocked] : line))
      : this.tails.body(t, c.address, cx);
    const chips = c.chips.length > CHIPS + 1 ? [...c.chips.slice(0, CHIPS), { s: null, t: `+${c.chips.length - CHIPS}` }] : c.chips;
    return v_flex().id(`card-${c.id}`).w(width).h(HEIGHT).flex_none().px(14).pt(11).pb(12).gap(5).overflow_hidden().rounded(10)
      .border(1).border_color(c.s === "blocked" ? t.blocked : t.border).bg(t.background)
      .when(Boolean(c.pick), el => el.cursor_pointer().hover(s => s.border_color(t.accent)).on_click(() => open(c.pick)))
      .child(h_flex().flex_none().gap(8).items_center().child(glyph(t, c.s))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().child(c.t))
        .when(Boolean(c.age), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(c.age))))
      .child(h_flex().flex_none().min_w(0).overflow_hidden().text_size(11.5).text_color(t.muted).children(segments(t, where)))
      .child(v_flex().flex_1().min_h(0).mt(4).pt(8).border_t(1).border_color(tint(t.border, 0.6)).overflow_hidden()
        .when(!top, el => el.justify_end()).child(body))
      .when(chips.length > 0, el => el.child(h_flex().flex_none().gap(6).overflow_hidden().children(chips.map(chip => tag(t, chip.t, chip.s)))));
  }

  render(t, cx) {
    const m = model();
    const inner = Math.max(0, this.width - GAP * 2);
    const columns = Math.max(1, Math.floor((inner + GAP) / (MIN + GAP)));
    const width = this.width ? Math.floor((inner - GAP * (columns - 1)) / columns) : MIN;
    return v_flex().id("fleet-wall").size_full().min_h(0).text_color(t.foreground).text_size(12.5)
      .on_size_change((size, cx) => {
        const next = unzoom(size.width);
        if (Math.abs(next - this.width) > 1) { this.width = next; cx.notify(); }
      })
      .child(m.cards.length
        ? h_flex().id("fleet-cards").flex_1().min_h(0).px(GAP).pt(4).pb(GAP).gap(GAP).items_start().content_start().flex_wrap().overflow_y_scrollbar().mode("hover")
          .children(m.cards.map(c => this.card(t, c, width, m, cx)))
        : h_flex().flex_1().items_center().justify_center().text_color(t.dim).child("Nothing is running and nothing waits on you."));
  }
}
