// The pieces every view draws with: the type scale, the state glyph, a line of the queue, a tag, a button, a meter.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";

// Three text sizes for the whole window: what is read first, what supports it, and labels. Nothing is smaller.
export const TEXT = 13, SMALL = 12, LABEL = 11.5;
const SUB = 64;

export const icon = (name, size = 13) => svg(`mods/fleet/${name}.svg`).size(size).flex_none();
/** A theme colour (#rrggbb) at an opacity. */
export const tint = (color, alpha) => `${color.slice(0, 7)}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
export const mono = () => settings().font ?? "JetBrains Mono";
/** Clicks on a control must not drag the window. */
export const control = el => el.cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation());

// A ring that turns (working), a dot (needs you), a triangle (error), a check (finished), a cross (exited with an
// error), a square (a program running), a dashed ring (unknown), a ring (quiet).
export function glyph(t, s) {
  const slot = h_flex().size(14).flex_none().items_center().justify_center();
  switch (s) {
    case "working": return slot.child(svg("mods/fleet/spinner.svg").size(12).text_color(t.working).spin(1100));
    case "blocked": return slot.child(div().size(9).rounded_full().bg(t.blocked));
    case "error": return slot.child(svg("mods/fleet/triangle.svg").size(12).text_color(t.blocked));
    case "done": return slot.child(svg("mods/fleet/check.svg").size(13).text_color(t.done));
    case "exit": return slot.child(svg("mods/fleet/x.svg").size(11).text_color(t.blocked));
    case "run": return slot.child(div().size(7).rounded(2).bg(t.ansi4));
    case "off": return slot.child(div().size(9).rounded_full().border(1.5).border_dashed().border_color(t.dim));
    default: return slot.child(div().size(9).rounded_full().border(1.5).border_color(t.dim));
  }
}

/**
 * One line of the queue: its state, its title, what follows the title when there is room, and one figure on the
 * right. The title keeps its width first; the rest of what the row knows is its hover text.
 */
export function row(t, r, { current = false, onClick = null } = {}) {
  const nested = r.d === 2;
  return h_flex().id(`row-${r.id}`).relative().flex_none().h(nested ? 26 : 30).pl(8 + r.d * 20).pr(8).gap(8).items_center().rounded(7).overflow_hidden()
    .text_size(nested ? SMALL : TEXT)
    .when(Boolean(r.tip), el => el.tooltip(r.tip))
    .when(Boolean(r.faded), el => el.opacity(0.5))
    .when(current, el => el.bg(t.selected).child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent)))
    .when(Boolean(onClick), el => el.cursor_pointer().on_click(onClick).when(!current, x => x.hover(s => s.bg(t.hover))))
    .child(glyph(t, r.s))
    .child(div().min_w(0).truncate().text_color(nested ? t.muted : t.foreground).child(r.t))
    // What follows the title shows only when at least SUB px are left for it. With less it wraps to a second line,
    // which the row's height hides: no stub of two letters.
    .child(h_flex().flex_1().min_w(0).h_full().flex_wrap().content_start().items_center().overflow_hidden()
      .child(div().w(0).h_full())
      .child(div().flex_grow(1).flex_basis(SUB).min_w(SUB).truncate().text_size(SMALL).text_color(r.warn ? t.blocked : t.muted).child(r.sub ?? "")))
    .when(Boolean(r.meta), el => el.child(div().flex_none().text_size(SMALL).text_color(t.dim).child(r.meta)));
}

export const tag = (t, text) => h_flex().h(22).max_w(280).px(8).flex_none().items_center().rounded(6).bg(t.chrome).text_color(t.muted).text_size(SMALL)
  .child(div().min_w(0).truncate().child(text));

export const button = (t, id, label, glyphName, onClick, danger = false) => control(h_flex().id(id).h(26).px(10).gap(6).flex_none().items_center().rounded(6)
  .border(1).border_color(danger ? t.blocked : t.border).bg(t.surface).text_size(SMALL).text_color(danger ? t.blocked : t.foreground)
  .hover(s => s.bg(t.hover)).on_click(onClick))
  .when(Boolean(glyphName), el => el.child(icon(glyphName, 13))).child(label);

/** A share of a whole, as a short bar: calm, then amber from 70 %, then red from 90 %. */
export const meter = (t, share) => div().w(34).h(5).flex_none().rounded(3).overflow_hidden().bg(t.border)
  .child(div().h_full().w(`${Math.max(0, Math.min(100, share * 100)).toFixed(0)}%`).rounded(3).bg(share >= 0.9 ? t.blocked : share >= 0.7 ? t.working : t.ansi4));

/** Lines of terminal text, one per row, cut at the edge. A line is text or [text, colour]. */
export const lines = (t, list) => v_flex().min_w(0).font_family(mono()).text_size(SMALL).line_height("18px")
  .children(list.map(line => div().h(18).flex_none().overflow_hidden().whitespace_nowrap()
    .text_color(Array.isArray(line) ? line[1] : t.foreground).child((Array.isArray(line) ? line[0] : line) || " ")));
