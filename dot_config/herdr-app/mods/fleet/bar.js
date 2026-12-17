// The bottom bar shows and hides the panel, sums up the machines' CPU and RAM while the panel is hidden, and reports the next routine and the freshness of the Pot data.
import { div } from "gpui-kit";
import { setShared, shared } from "herdr";
import { h_flex } from "gpui-base";
import { clock, span } from "./model.js";
import { model, timelineShown, toggleTimeline } from "./store.js";
import { LABEL, MICRO, SMALL, icon, tint } from "./ui.js";

// A Pot that has not answered for this long is said to be stale: four of the poller's rounds.
const STALE = 120000;
// A machine's CPU or RAM from this share up is drawn in the warning colour.
const HIGH = 85;

/** `refresh(cx)`: asks the machines now. */
export function bar(t, refresh) {
  const m = model();
  const now = Date.now();
  const shown = timelineShown();
  const hit = el => el.rounded(6).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground));
  const rule = () => div().w(1).h(14).flex_none().mx(4).bg(t.border);
  const summary = shared("fleet.resources");
  // One reading: its label, a small gauge in the colour the Resources panel gives that metric, and the share.
  const figure = (label, value, colour) => {
    const tone = value >= HIGH ? t.working : colour;
    return h_flex().flex_none().gap(4).items_center()
      .child(div().text_size(MICRO).text_color(t.dim).child(label))
      .child(div().w(26).h(4).flex_none().rounded(2).overflow_hidden().bg(tint(colour, 0.16))
        .when(value !== null, el => el.child(div().h_full().w(`${Math.max(4, Math.min(100, value))}%`).rounded(2).bg(tone))))
      .child(div().w(27).text_size(LABEL).font_medium().text_color(value >= HIGH ? t.working : t.foreground).child(value === null ? "—" : `${value}%`));
  };
  // A machine or the Pot count, as a soft pill that separates it from its neighbours.
  const chip = el => el.h(18).px(7).gap(7).flex_none().items_center().rounded(5).bg(tint(t.foreground, 0.045)).border(1).border_color(tint(t.foreground, 0.06));
  // How fresh the Pots' part is: the oldest answer among the Pots that can be reached.
  const asked = m.lanes.filter(l => l.pots && !l.down).map(l => m.data.machines[l.name]?.fastAt).filter(Boolean);
  const oldest = asked.length ? Math.min(...asked) : null;
  const stale = oldest !== null && now - oldest > STALE;
  const discErrors = m.data.discovery?.errors ?? [];
  const discSkipped = (m.data.discovery?.skipped ?? []).filter(s => s.reason !== "offline on tailnet");
  const skippedTip = discSkipped.length
    ? `\nDiscovery skipped: ${discSkipped.map(s => `${s.name} (${s.reason})`).join("; ")}`
    : "";
  const errorParts = [
    m.data.error ? `The machines could not be asked: ${m.data.error}` : null,
    discErrors.length ? `Pot discovery failed: ${discErrors.join("; ")}` : null,
  ].filter(Boolean);
  const fresh = errorParts.length
    ? [m.data.error ? "Not updated" : "Discovery error", t.blocked, `${errorParts.join("\n")}${skippedTip}\nClick to retry now.`]
    : oldest === null ? ["Asking the machines", t.dim, `The Pots are asked every 30 seconds while the window shows.${skippedTip}`]
    : stale ? [`Stale since ${clock(oldest)}`, t.working, `A Pot has not answered since ${clock(oldest)}. Click to ask the machines now.${skippedTip}`]
    : [`Updated ${clock(oldest)}`, t.dim, `The Pots are asked every 30 seconds while the window shows. Click to ask them now.${skippedTip}`];

  return h_flex().size_full().min_w(0).pl(8).pr(10).gap(2).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(SMALL).text_color(t.muted)
    .child(hit(h_flex().id("timeline-toggle").size(22).flex_none().items_center().justify_center().text_color(shown ? t.foreground : t.muted)
      .when(shown, el => el.bg(t.selected))
      .tooltip(shown ? "Hide the bottom panel" : "Show Resources and Timeline").on_click(toggleTimeline))
      .child(icon("panel", 14)))
    .when(!shown && Boolean(summary?.machines?.length), el => el.child(hit(h_flex().id("bar-resources").h(22).px(4).gap(6).min_w(0).flex_shrink(1)
      .items_center().whitespace_nowrap().overflow_hidden().tooltip("Open Resources")
      .on_click(() => { setShared("fleet.panel", "Resources"); toggleTimeline(); }))
      .children(summary.machines.map((m, i) => chip(h_flex())
        .child(h_flex().gap(5).items_center()
          .child(icon(i === 0 ? "server" : "terminal", 12).text_color(t.dim))
          .child(div().text_color(t.foreground).child(m.name)))
        .child(figure("CPU", m.cpu, t.ansi4)).child(figure("RAM", m.mem, t.accent))))
      .when(summary.pots > 0, el => el.child(chip(h_flex()).gap(5)
        .child(icon("bot", 12).text_color(t.accent))
        .child(div().font_medium().text_color(t.foreground).child(String(summary.pots)))
        .child(div().text_color(t.dim).child(`Pot${summary.pots > 1 ? "s" : ""}`))))))
    .child(div().flex_1())
    .when(Boolean(m.next), el => el.child(h_flex().id("bar-next").h(22).px(7).gap(6).flex_none().items_center().whitespace_nowrap()
      .tooltip(`Next routine, in ${span(m.next.at - now)}: ${m.next.tip}`)
      .child(icon("clock", 13).text_color(t.dim)).child(`${m.next.name} · ${m.next.machine}`).child(div().text_color(t.dim).child(clock(m.next.at))))
      .child(rule()))
    .child(hit(h_flex().id("bar-fresh").h(22).px(7).gap(6).flex_none().items_center().whitespace_nowrap().text_color(fresh[1]).tooltip(fresh[2])
      .on_click((_e, cx) => refresh(cx)))
      .child(icon("refresh", 12)).child(fresh[0]));
}
