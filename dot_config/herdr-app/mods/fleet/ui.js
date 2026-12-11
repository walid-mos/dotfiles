// The pieces every view draws with: the state glyph, a line of the queue, a tag, a button, a terminal's last lines.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { hc, settings, window } from "herdr";

export const icon = (name, size = 13) => svg(`mods/fleet/${name}.svg`).size(size).flex_none();
/** A theme colour (#rrggbb) at an opacity. */
export const tint = (color, alpha) => `${color.slice(0, 7)}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
export const mono = () => settings().font ?? "JetBrains Mono";
/** Sizes Herdr reports are window pixels; the ones a mod writes are before zoom. */
export const unzoom = px => px / (Number(settings().zoom) || 1);
/** Clicks on a control must not drag the window. */
export const control = el => el.cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation());

// A ring that turns (working), a dot (needs you), a triangle (error), a check (finished), a cross (exited with an
// error), a square (a program running), a dashed ring (unknown), a ring (quiet).
export function glyph(t, s) {
  const slot = h_flex().size(12).flex_none().items_center().justify_center();
  switch (s) {
    case "working": return slot.child(svg("mods/fleet/spinner.svg").size(11).text_color(t.working).spin(1100));
    case "blocked": return slot.child(div().size(9).rounded_full().bg(t.blocked));
    case "error": return slot.child(svg("mods/fleet/triangle.svg").size(11).text_color(t.blocked));
    case "done": return slot.child(svg("mods/fleet/check.svg").size(12).text_color(t.done));
    case "exit": return slot.child(svg("mods/fleet/x.svg").size(10).text_color(t.blocked));
    case "run": return slot.child(div().size(7).rounded(2).bg(t.ansi4));
    case "off": return slot.child(div().size(9).rounded_full().border(1.5).border_dashed().border_color(t.dim));
    default: return slot.child(div().size(9).rounded_full().border(1.5).border_color(t.dim));
  }
}

/** The second line of a row: plain text, a name ({b}), what a program printed ({code}) or a warning ({warn}). */
export function segments(t, list) {
  const last = list.length - 1;
  return list.map((part, i) => {
    const text = typeof part === "string" ? part : part.b ?? part.code ?? part.warn;
    const el = i === last ? div().flex_1().min_w(0).truncate() : div().flex_none().whitespace_nowrap();
    if (typeof part === "string") return el.child(text);
    if (part.b !== undefined) return el.text_color(t.foreground).child(text);
    if (part.code !== undefined) return el.font_family(mono()).text_size(11).child(text);
    return el.text_color(t.blocked).child(text);
  });
}

/** One line of the queue. `compact` drops the second line of the rows that may give it up. */
export function row(t, r, { current = false, compact = false, onClick = null } = {}) {
  const second = Boolean(r.m?.length) && r.d < 2 && !(compact && r.fold);
  return v_flex().id(`row-${r.id}`).relative().flex_none().pl(r.d === 2 ? 50 : r.d === 1 ? 30 : 9).pr(9).py(r.d === 2 ? 2 : 4).rounded(7).overflow_hidden()
    .when(Boolean(r.faded), el => el.opacity(0.5))
    .when(current, el => el.bg(t.selected).child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent)))
    .when(Boolean(onClick), el => el.cursor_pointer().on_click(onClick).when(!current, x => x.hover(s => s.bg(t.hover))))
    .child(h_flex().gap(8).items_center()
      .child(glyph(t, r.s))
      .child(div().flex_1().min_w(0).truncate().text_color(r.d === 2 ? t.muted : t.foreground).when(r.d < 2, el => el.font_medium()).child(r.t))
      .when(Boolean(r.age), el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(r.age))))
    .when(second, el => el.child(h_flex().pl(20).min_w(0).overflow_hidden().text_size(11.5).text_color(t.muted).children(segments(t, r.m))));
}

export const tag = (t, text, s = null) => h_flex().h(20).max_w(260).px(7).gap(5).flex_none().items_center().rounded(5).bg(t.chrome).text_color(t.muted).text_size(11.5)
  .when(Boolean(s), el => el.child(glyph(t, s))).child(div().min_w(0).truncate().child(text));

export const button = (t, id, label, glyphName, onClick, danger = false) => control(h_flex().id(id).h(24).px(9).gap(6).flex_none().items_center().rounded(6)
  .border(1).border_color(danger ? t.blocked : t.border).bg(t.surface).text_size(11.5).text_color(danger ? t.blocked : t.foreground)
  .hover(s => s.bg(t.hover)).on_click(onClick))
  .when(Boolean(glyphName), el => el.child(icon(glyphName, 12))).child(label);

/** Lines of terminal text, one per row, cut at the edge. A line is text or [text, colour]. */
export const lines = (t, list) => v_flex().min_w(0).font_family(mono()).text_size(11.5).line_height("17px")
  .children(list.map(line => div().h(17).flex_none().overflow_hidden().whitespace_nowrap()
    .text_color(Array.isArray(line) ? line[1] : t.foreground).child((Array.isArray(line) ? line[0] : line) || " ")));

/**
 * The end of each terminal's screen, as `hc read` gives it, read again every few seconds while `wanted()` names it
 * and the window shows. A screen that could not be read keeps its reason, so the view can say so.
 */
export class Tails {
  constructor(cx, wanted, count = 8) {
    this.wanted = wanted;
    this.count = count;
    this.text = new Map();
    this.busy = false;
    cx.timer.every(5000, cx => { if (window()?.visible !== false) this.refresh(cx); });
    this.refresh(cx);
  }

  refresh(cx) {
    const addresses = this.wanted();
    if (this.busy || !addresses.length) return;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        let changed = false;
        await Promise.all(addresses.map(async address => {
          let next;
          try {
            const read = await hc(["read", address, "--lines", "0"]);
            next = read.code === 0 ? { lines: read.stdout.split("\n").map(l => l.trimEnd()).filter(l => l.trim()).slice(-this.count) }
              : { error: `hc read exited ${read.code}` };
          } catch (error) { next = { error: String(error?.message ?? error) }; }
          if (JSON.stringify(next) !== JSON.stringify(this.text.get(address))) { this.text.set(address, next); changed = true; }
        }));
        for (const address of this.text.keys()) if (!addresses.includes(address)) this.text.delete(address);
        if (changed) cx.notify();
      } finally { this.busy = false; }
    });
  }

  body(t, address, cx) {
    const tail = this.text.get(address);
    // Shown for the first time: read it now, without waiting for the timer.
    if (!tail) this.refresh(cx);
    if (!tail) return div().text_size(11.5).text_color(t.dim).child("Reading its screen");
    if (tail.error) return div().text_size(11.5).text_color(t.blocked).child(`Screen not read: ${tail.error}`);
    return tail.lines.length ? lines(t, tail.lines) : div().text_size(11.5).text_color(t.dim).child("Its screen is empty.");
  }
}
