// The bar at the bottom of the window: one line that is always there. It shows and hides the timeline, narrows the
// window to one machine, says what each machine has going, which routine starts next and how fresh all of it is.
// Its machine button opens the machine menu.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, openOverlay, props, setShared, shared } from "herdr";
import * as metrics from "./metrics.js";
import { clock, span } from "./model.js";
import { model, timelineShown, toggleTimeline } from "./store.js";
import { LABEL, SMALL, TEXT, icon, meter, spinner } from "./ui.js";

// The menu: the height of a line, and how often its load and memory are read again while it is open.
const LINE = 30, SAMPLE = 2000;
// A Pot that has not answered for this long is said to be stale: four of the poller's rounds.
const STALE = 120000;

export function openMachines() {
  const count = model().names.length;
  // Far below the window: Herdr keeps a popup inside it, so the menu lands in the bottom-left corner, over its button.
  openOverlay({ mod: "fleet", kind: "popup", width: 640, height: LINE * (count + 1) + 23, at: { x: 8, y: 100000 }, props: { view: "machines" } });
}

const some = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** `refresh(cx)`: asks the machines now. */
export function bar(t, refresh) {
  const m = model();
  const now = Date.now();
  const filter = shared("fleet.machine") ?? null;
  const shown = timelineShown();
  const hit = el => el.rounded(6).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground));
  const rule = () => div().w(1).h(14).flex_none().mx(4).bg(t.border);
  const figure = (lead, n, color) => h_flex().gap(4).flex_none().items_center().text_color(color).child(lead).child(div().text_size(LABEL).font_medium().child(String(n)));

  const chip = l => {
    const on = filter === l.name;
    const { needs, working, errors } = l.tally;
    const says = [
      l.role ? `Pot · ${l.role}` : l.self ? "this computer" : null,
      l.down ? "unreachable" : null,
      needs ? some(needs, "needs you", "need you") : null,
      working ? `${working} working` : null,
      errors ? `${some(errors, "failed wake", "failed wakes")} not seen` : null,
      l.due[0] ? `next routine ${l.due[0].name} at ${clock(l.due[0].at)}` : null,
      on ? "click to show every machine again" : "click to show only this machine",
    ].filter(Boolean).join(" · ");
    return hit(h_flex().id(`chip-${l.name}`).h(22).px(7).gap(7).flex_none().items_center().text_size(SMALL).whitespace_nowrap()
      .text_color(on ? t.foreground : t.muted).tooltip(`${l.name} · ${says}`)
      .when(on, el => el.bg(t.selected).font_medium())
      .when(Boolean(filter) && !on, el => el.opacity(0.5))
      .on_click(() => setShared("fleet.machine", on ? null : l.name)))
      .when(l.pots, el => el.child(icon("bot", 13).text_color(l.down ? t.dim : t.accent)))
      .child(l.name)
      .when(Boolean(l.down), el => el.child(div().size(7).flex_none().rounded_full().border(1.5).border_dashed().border_color(t.dim)))
      .when(needs > 0, el => el.child(figure(div().size(7).rounded_full().bg(t.blocked), needs, t.blocked)))
      .when(errors > 0, el => el.child(figure(icon("alert", 12), errors, t.blocked)))
      .when(working > 0, el => el.child(figure(spinner(t, 11), working, t.working)));
  };

  // How fresh the Pots' part is: the oldest answer among the Pots that can be reached.
  const asked = m.lanes.filter(l => l.pots && !l.down).map(l => m.data.machines[l.name]?.fastAt).filter(Boolean);
  const oldest = asked.length ? Math.min(...asked) : null;
  const stale = oldest !== null && now - oldest > STALE;
  const fresh = m.data.error ? ["Not updated", t.blocked, `The machines could not be asked: ${m.data.error}`]
    : oldest === null ? ["Asking the machines", t.dim, "The Pots are asked every 30 seconds while the window shows."]
    : stale ? [`Stale since ${clock(oldest)}`, t.working, `A Pot has not answered since ${clock(oldest)}. Click to ask the machines now.`]
    : [`Updated ${clock(oldest)}`, t.dim, "The Pots are asked every 30 seconds while the window shows. Click to ask them now."];

  return h_flex().size_full().min_w(0).pl(8).pr(10).gap(2).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(SMALL).text_color(t.muted)
    .child(hit(h_flex().id("timeline-toggle").size(22).flex_none().items_center().justify_center().text_color(shown ? t.foreground : t.muted)
      .when(shown, el => el.bg(t.selected))
      .tooltip(shown ? "Hide the timeline" : "Show the timeline: what each machine did and what its routines will start").on_click(toggleTimeline))
      .child(icon("panel", 14)))
    .child(hit(h_flex().id("machines").h(22).px(7).gap(6).flex_none().items_center().text_color(filter ? t.foreground : t.muted)
      .tooltip("Show one machine, and each machine's load and memory").on_click(openMachines))
      .child(div().whitespace_nowrap().child(filter ?? "All machines")).child(icon("chevrons-up-down", 11)))
    .child(rule())
    .child(h_flex().flex_1().min_w(0).gap(2).items_center().overflow_hidden().children(m.lanes.map(chip)))
    .when(Boolean(m.next), el => el.child(h_flex().id("bar-next").h(22).px(7).gap(6).flex_none().items_center().whitespace_nowrap()
      .tooltip(`Next routine, in ${span(m.next.at - now)}: ${m.next.tip}`)
      .child(icon("clock", 13).text_color(t.dim)).child(`${m.next.name} · ${m.next.machine}`).child(div().text_color(t.dim).child(clock(m.next.at))))
      .child(rule()))
    .child(hit(h_flex().id("bar-fresh").h(22).px(7).gap(6).flex_none().items_center().whitespace_nowrap().text_color(fresh[1]).tooltip(fresh[2])
      .on_click((_e, cx) => refresh(cx)))
      .child(icon("refresh", 12)).child(fresh[0]));
}

/**
 * The menu: all machines or one. A machine's line holds what belongs to the machine and to nothing in the queue:
 * how full its Pot's context is, its load and its memory, the last two read again every two seconds while the
 * menu is open (`live` false: never, for Herdr's check of the script).
 */
export class Machines {
  constructor(cx, live) {
    // name -> { value: { load, cores, total, used } } | { why }
    this.samples = {};
    this.busy = new Set();
    if (!live) return;
    this.sample(cx);
    cx.timer.every(SAMPLE, cx => this.sample(cx));
  }

  sample(cx) {
    for (const l of model().lanes) {
      // A machine that has not answered yet is not asked again.
      if (l.down || this.busy.has(l.name)) continue;
      this.busy.add(l.name);
      cx.spawn(async cx => {
        let next;
        try {
          const got = await exec("sh", ["-c", metrics.SCRIPT], { on: l.self ? null : l.name, timeout: 8000 });
          if (got.code !== 0) throw new Error(`exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0] ?? ""}`);
          next = { value: metrics.parse(got.stdout) };
        } catch (error) {
          next = { why: String(error?.message ?? error) };
        }
        this.busy.delete(l.name);
        this.samples[l.name] = next;
        cx.notify();
      });
    }
  }

  render(t) {
    const m = model();
    const filter = shared("fleet.machine") ?? null;
    const choose = name => { setShared("fleet.machine", name); const id = props()?.overlay; if (id) closeOverlay(id); };
    const cell = (id, width, tip, children) => h_flex().id(id).w(width).flex_none().gap(7).items_center().text_size(SMALL).text_color(t.muted)
      .when(Boolean(tip), el => el.tooltip(tip)).children(children);
    const gib = mib => (mib / 1024).toFixed(1);
    const item = (name, lane) => {
      const pot = name && m.data.machines[name]?.pots ? m.data.machines[name] : null;
      const selected = filter === name;
      const full = pot?.context ? pot.context.used / pot.context.window : null;
      const sample = name ? this.samples[name] : null, v = sample?.value;
      const unread = sample?.why ? [div().text_color(t.blocked).child("no reading")] : name && !lane?.down ? [div().text_color(t.dim).child("reading")] : [];
      const head = text => [div().text_size(LABEL).text_color(t.dim).child(text)];
      return h_flex().id(`machine-${name ?? "all"}`).h(LINE).px(9).gap(10).flex_none().items_center().rounded(6).cursor_pointer().whitespace_nowrap()
        .hover(s => s.bg(t.hover)).on_click(() => choose(name))
        .when(selected, el => el.bg(t.selected))
        .when(Boolean(lane?.down), el => el.opacity(0.5))
        .child(h_flex().size(16).flex_none().items_center().justify_center()
          .child(!name ? (selected ? icon("check", 12) : div()) : lane.pots ? icon("bot", 14).text_color(t.accent) : icon("terminal", 13).text_color(t.muted)))
        .child(h_flex().flex_1().min_w(0).gap(7).items_center().when(selected, el => el.font_medium())
          .child(div().min_w(0).truncate().child(name ?? "All machines"))
          .when(Boolean(lane?.role), el => el.child(div().min_w(0).truncate().font_normal().text_size(SMALL).text_color(t.dim).child(lane.role)))
          .when(Boolean(lane?.self), el => el.child(div().flex_none().font_normal().text_size(SMALL).text_color(t.dim).child("this computer")))
          .when(Boolean(lane?.down), el => el.child(div().flex_none().font_normal().text_size(SMALL).text_color(t.dim).child("unreachable"))))
        .child(!name ? cell("head-context", 84, null, head("Pot context"))
          : cell(`context-${name}`, 84, full === null ? null : `${Math.round(pot.context.used / 1000)}k of ${Math.round(pot.context.window / 1000)}k tokens${pot.context.compactAt ? `, compacts at ${Math.round(pot.context.compactAt / pot.context.window * 100)}%` : ""}`,
            full === null ? [] : [meter(t, full), `${Math.round(full * 100)}%`]))
        .child(!name ? cell("head-load", 84, null, head("Load"))
          : cell(`load-${name}`, 84, v ? `load ${v.load.toFixed(2)} over the last minute, on ${v.cores} cores` : sample?.why ?? null,
            v ? [meter(t, v.load / v.cores), v.load.toFixed(2)] : unread))
        .child(!name ? cell("head-memory", 142, null, head("Memory"))
          : cell(`memory-${name}`, 142, v ? `${v.used} of ${v.total} MiB in use` : null,
            v ? [meter(t, v.used / v.total), `${gib(v.used)} of ${gib(v.total)} GiB`] : []));
    };
    return v_flex().size_full().p(5).bg(t.popover).text_size(TEXT).text_color(t.foreground)
      .child(item(null, null))
      .child(div().h(1).flex_none().my(4).bg(t.border))
      .children(m.lanes.map(l => item(l.name, l)));
  }
}
