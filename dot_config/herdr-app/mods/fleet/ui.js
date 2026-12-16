// The pieces every view draws with: the type scale, what a row stands for (its icon), its state mark, a line of the
// queue, a pill, a button, a meter.
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings } from "herdr";

// The text sizes of the whole window: what is read first, what supports it, labels, and the figures inside a pill.
export const TEXT = 13, SMALL = 12, LABEL = 11.5, MICRO = 10.5;
const SUB = 64;

export const icon = (name, size = 14) => svg(`mods/fleet/${name}.svg`).size(size).flex_none();
export const spinner = (t, size = 12) => svg("mods/fleet/spinner.svg").size(size).flex_none().text_color(t.working).spin(1100);
/** A theme colour (#rrggbb) at an opacity. */
export const tint = (color, alpha) => `${color.slice(0, 7)}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
export const mono = () => settings().font ?? "JetBrains Mono";
/** Clicks on a control must not drag the window. */
export const control = el => el.cursor_pointer().on_mouse_down("left", (_e, cx) => cx.stop_propagation());

/**
 * The state of a row, on its right: a ring that turns (working), a dot that breathes (needs you), a triangle (error), a check
 * (finished), a cross (exited with an error), a small dot (a program running), a dashed ring (unknown); nothing for
 * what is quiet, which its section already says.
 */
export function mark(t, s) {
  const slot = h_flex().size(14).flex_none().items_center().justify_center();
  switch (s) {
    case "working": return slot.child(spinner(t));
    case "blocked": return slot.child(div().size(8).rounded_full().bg(t.blocked).loop("opacity", { from: 0.35, to: 1, period: 1600 }));
    case "error": return slot.child(icon("alert", 13).text_color(t.blocked));
    case "done": return slot.child(icon("check", 13).text_color(t.done));
    case "exit": return slot.child(icon("x", 11).text_color(t.blocked));
    case "run": return slot.child(div().size(6).rounded_full().bg(t.ansi4));
    case "off": return slot.child(div().size(8).rounded_full().border(1.5).border_dashed().border_color(t.dim));
    case "none": return div().w(0);
    default: return slot;
  }
}

/**
 * What a row stands for, on its left: a folder (whether it is folded, and its own icon), a Pot (the bot), one of its
 * children (its id), a failed wake (the warning), a routine, an unreachable machine, or the program a terminal runs
 * (an agent's own mark, a shell), drawn `size` px wide.
 */
export function identity(t, r, size = 15) {
  if (r.kind === "folder") return h_flex().gap(6).flex_none().items_center()
    .child(icon(r.shut ? "chevron-right" : "chevron-down", 12).text_color(t.dim))
    .when(Boolean(r.icon), el => el.child(icon(r.icon, 13).text_color(t.muted)));
  if (r.chip) return h_flex().h(17).px(5).flex_none().items_center().rounded(5).bg(tint(t.accent, 0.14)).text_color(t.accent)
    .font_family(mono()).text_size(MICRO).font_medium().child(r.chip);
  const slot = h_flex().size(size + 3).flex_none().items_center().justify_center();
  if (r.kind === "pot") return slot.child(icon("bot", 16).text_color(t.accent));
  if (r.kind === "error") return slot.child(icon("alert", 15).text_color(t.blocked));
  if (r.kind === "machine") return slot.child(icon("ban", 14).text_color(t.dim));
  if (r.kind === "routine") return slot.child(icon("repeat", 14).text_color(t.dim));
  const p = r.program;
  if (p?.icon) return slot.child(p.tint ? svg(p.icon).size(size).flex_none().text_color(r.kind === "agent" ? t.foreground : t.muted) : image(p.icon).size(size).flex_none());
  return slot.child(icon("terminal", size - 1).text_color(t.muted));
}

/** A count beside a title: how many failed wakes a row stands for. */
export const count = (t, n, color) => h_flex().h(16).min_w(16).px(5).flex_none().items_center().justify_center().rounded_full()
  .bg(tint(color, 0.15)).text_color(color).text_size(MICRO).font_semibold().child(String(n));

/** A small icon button inside a row or a heading; its click does not reach what is under it. */
export const action = (t, id, name, tip, onClick) => h_flex().id(id).size(20).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
  .text_color(t.muted).hover(s => s.bg(tint(t.foreground, 0.1)).text_color(t.foreground)).tooltip(tip)
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
  .child(icon(name, 13));

/**
 * One line of the queue: what it is, its title, what follows the title when there is room, one figure and its state
 * on the right. The title keeps its width first; the rest of what the row knows is its hover text. `actions` take
 * the figure's place (while the pointer is on the row). Two kinds are drawn quieter: a folder is a label over its
 * rows (its fold mark shows while it is folded or `peek`, the pointer on it), and what a terminal started is a short
 * dim line under it, its state beside its name.
 */
export function row(t, r, { current = false, onClick = null, onHover = null, actions = null, peek = false } = {}) {
  const base = (height, radius) => h_flex().id(`row-${r.id}`).relative().flex_none().h(height).items_center().rounded(radius).overflow_hidden()
    .when(Boolean(r.tip), el => el.tooltip(r.tip))
    .when(Boolean(r.faded), el => el.opacity(0.5))
    .when(current, el => el.bg(t.selected).child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent)))
    .when(Boolean(onClick), el => el.cursor_pointer().on_click(onClick).when(!current, x => x.hover(s => s.bg(t.hover))))
    .when(Boolean(onHover), el => el.on_hover(onHover));
  if (r.kind === "folder" && r.icon === "folder") return base(24, 6).mt(6).px(8).gap(6).text_size(LABEL)
    .child(div().flex_none().text_size(SMALL).font_medium().text_color(t.foreground).child(r.t))
    .child(div().min_w(0).truncate().font_family(mono()).text_size(MICRO).text_color(t.dim).child(r.sub ?? ""))
    .child(div().flex_1())
    .child(div().w(20).flex_none().children(actions ?? []))
    .child(div().w(11).flex_none().when(r.shut || peek, el =>
      el.child(icon(r.shut ? "chevron-right" : "chevron-down", 11).text_color(t.dim))));
  // Under the title of what started it, one step further for each level; one that needs the person is not dimmed.
  if (r.kind === "worker" || (r.kind === "folder" && !r.icon)) return base(22, 6).pl(33 + ((r.d ?? 1) - 1) * 14).pr(8).gap(6).text_size(LABEL)
    .text_color(r.s === "blocked" ? t.foreground : t.dim)
    .child(r.kind === "folder" ? icon(r.shut ? "chevron-right" : "chevron-down", 11).text_color(t.dim) : identity(t, r, 12))
    .child(div().min_w(0).truncate().child(r.t))
    .child(mark(t, r.s))
    .child(div().flex_1())
    .when(Boolean(r.meta), el => el.child(div().flex_none().text_color(r.exited ? t.blocked : t.dim).child(r.meta)));
  const quiet = !current && (r.quiet || r.kind === "terminal" || r.kind === "machine" || r.s === "idle" || r.s === "off");
  return base(30, 7).px(8).gap(7)
    .when(Boolean(r.indent), el => el.pl(26))
    .text_size(TEXT)
    .child(identity(t, r))
    .child(div().min_w(0).truncate().text_color(r.kind === "folder" ? t.dim : quiet ? t.muted : t.foreground)
      .when(r.kind === "pot", el => el.font_medium()).child(r.t))
    .when(Boolean(r.count), el => el.child(count(t, r.count, t.blocked)))
    // What follows the title shows only when at least SUB px are left for it. With less it wraps to a second line,
    // which the row's height hides: no stub of two letters.
    .child(h_flex().flex_1().min_w(0).h_full().flex_wrap().content_start().items_center().overflow_hidden()
      .child(div().w(0).h_full())
      .child(div().flex_grow(1).flex_basis(SUB).min_w(SUB).truncate().text_size(SMALL).text_color(r.warn ? t.blocked : t.dim).child(r.sub ?? "")))
    .when(Boolean(actions), el => el.children(actions))
    .when(!actions && Boolean(r.meta), el => el.child(div().flex_none().text_size(SMALL).text_color(t.dim).child(r.meta)))
    // A failed wake's warning is already its icon; an unreachable machine's section already says it.
    .child(r.kind === "error" ? div().w(0) : r.kind === "machine" ? div().size(14).flex_none() : mark(t, r.s));
}

/** A state in words, in its colour: "Working · 5 min", "Finished 2 h ago". */
export const pill = (t, text, color, lead = null) => h_flex().h(20).px(8).gap(5).flex_none().items_center().rounded_full().whitespace_nowrap()
  .bg(tint(color, 0.13)).text_color(color).text_size(LABEL).font_medium().when(Boolean(lead), el => el.child(lead)).child(text);

export const button = (t, id, label, glyphName, onClick, danger = false) => control(h_flex().id(id).h(26).px(9).gap(6).flex_none().items_center().rounded(6)
  .border(1).border_color(danger ? tint(t.blocked, 0.45) : t.border).text_size(SMALL).text_color(danger ? t.blocked : t.foreground)
  .hover(s => s.bg(danger ? tint(t.blocked, 0.1) : t.hover)).on_click(onClick))
  .when(Boolean(glyphName), el => el.child(icon(glyphName, 13).text_color(danger ? t.blocked : t.muted))).child(label);

/** A key combination as the keyboard writes it: "cmd-shift-p" is "⇧⌘P" on a Mac, "Ctrl+Shift+P" elsewhere. */
export function shortcut(keys, mac) {
  const parts = keys.split("-");
  const key = parts.pop();
  const name = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1);
  if (!mac) return [...parts.map(p => (p === "cmd" ? "Super" : p[0].toUpperCase() + p.slice(1))), name].join("+");
  const SIGN = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" };
  return [...Object.keys(SIGN).filter(p => parts.includes(p)).map(p => SIGN[p]), name].join("");
}

/** A share of a whole, as a short bar: calm, then amber from 70 %, then red from 90 %. */
export const meter = (t, share) => div().w(34).h(5).flex_none().rounded(3).overflow_hidden().bg(tint(t.foreground, 0.12))
  .child(div().h_full().w(`${Math.max(0, Math.min(100, share * 100)).toFixed(0)}%`).rounded(3).bg(share >= 0.9 ? t.blocked : share >= 0.7 ? t.working : t.ansi4));

/** Lines of terminal text, one per row, cut at the edge. A line is text or [text, colour]. */
export const lines = (t, list) => v_flex().min_w(0).font_family(mono()).text_size(SMALL).line_height("18px")
  .children(list.map(line => div().h(18).flex_none().overflow_hidden().whitespace_nowrap()
    .text_color(Array.isArray(line) ? line[1] : t.foreground).child((Array.isArray(line) ? line[0] : line) || " ")));
