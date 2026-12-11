// The stage's header (what is shown, the facts written nowhere else, what can be done to it) and the detail view
// that takes the terminals' place for what is not a terminal: a Pot, one of its children, a failed wake.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, focused, openOverlay, panes, run, spaces, terminals } from "herdr";
import { clock } from "./model.js";
import { followFocus, markSeen, model, picked, shell, viewName } from "./store.js";
import { Tails, button, glyph, lines, mono, tag } from "./ui.js";

const rowsOf = m => m.sections.flatMap(s => s.rows);
const potOf = (m, pick) => m.data.machines[pick.machine] ?? null;
const childOf = (m, pick) => potOf(m, pick)?.children?.find(c => c.id === pick.id) ?? null;

function askStop(pick, child) {
  openOverlay({ mod: "confirm", kind: "dialog", width: 440, height: 190, props: {
    title: `Stop ${pick.id} on ${pick.machine}?`,
    detail: `"${child.title}" stops, with what it runs and the children it started.`,
    command: { name: `fleet.stop/${pick.machine}/${pick.id}` } } });
}

export function head(t) {
  followFocus();
  const m = model();
  const pick = picked();
  let title = "", tags = [], actions = [];
  if (!pick) {
    const f = focused();
    const shown = f?.terminal ? rowsOf(m).find(r => r.id === `t:${f.terminal}`) : null;
    const pane = panes().find(p => p.pane === f?.pane);
    const space = spaces().find(s => s.id === f?.space);
    const tab = space?.tabs.find(x => x.id === f?.tab);
    const place = space && tab ? `${space.name} / ${tab.name}` : "";
    const turn = f?.terminal ? terminals().find(k => k.address === f.terminal)?.turn : null;
    title = shown?.t ?? pane?.title ?? place;
    tags = [title.startsWith(place) ? null : place, pane?.branch, turn ? `turn ${turn}` : null];
  } else if (pick.type === "pot") {
    const bot = potOf(m, pick)?.status?.bots?.[0];
    title = pick.machine;
    tags = [bot?.role, bot?.model, bot ? `channels ${bot.channels.join(", ")}` : null];
    actions = [button(t, "act-chat", "Chat", "message", () => shell(pick.machine, m.self, "pots chat")),
      button(t, "act-shell", "Shell", "terminal", () => shell(pick.machine, m.self))];
  } else if (pick.type === "child") {
    const child = childOf(m, pick);
    title = child?.title ?? `${pick.id} is no longer listed`;
    tags = child ? [child.thinking ? `thinking ${child.thinking}` : null, child.channel ? `for ${child.channel}` : null, ...child.extras] : [];
    actions = [button(t, "act-shell", "Shell", "terminal", () => shell(pick.machine, m.self)),
      ...(child?.state === "working" ? [button(t, "act-stop", "Stop", "square", () => askStop(pick, child), true)] : [])];
  } else {
    title = `${pick.machine} · the wake of ${clock(pick.at)}`;
    actions = [button(t, "act-shell", "Shell", "terminal", () => shell(pick.machine, m.self)),
      button(t, "act-seen", "Mark seen", "check", () => markSeen(pick.machine, pick.at))];
  }
  return h_flex().size_full().min_w(0).px(12).gap(8).items_center().bg(t.background).border_b(1).border_color(t.border).text_color(t.foreground)
    .child(div().min_w(0).truncate().text_size(14).font_semibold().child(title))
    .children(tags.filter(Boolean).map(text => tag(t, text)))
    .child(div().flex_1())
    .children(actions);
}

// A trace is long: keep its first lines and each error with the lines around it.
function condense(t, text) {
  const all = text.split("\n").filter(l => l.trim()).map(l => l.replace(/^[\s│├└─]+/, ""));
  const keep = new Set(all.slice(0, 6).keys());
  all.forEach((line, i) => { if (line.includes("ERROR")) for (let j = Math.max(0, i - 2); j <= Math.min(all.length - 1, i + 1); j++) keep.add(j); });
  const out = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i > last + 1) out.push([`… ${i - last - 1} lines …`, t.dim]);
    out.push(all[i].includes("ERROR") ? [all[i], t.blocked] : all[i]);
    last = i;
  }
  if (last < all.length - 1) out.push([`… ${all.length - 1 - last} lines …`, t.dim]);
  return out;
}

export class Detail {
  constructor(cx) {
    this.traces = new Map();
    this.tails = new Tails(cx, () => this.workers().map(r => r.pick.terminal), 12);
  }

  // The terminals the picked child started: the rows under it in the queue.
  workers() {
    const pick = picked();
    if (pick?.type !== "child" || viewName() !== "focus") return [];
    const rows = rowsOf(model());
    const at = rows.findIndex(r => r.id === `c:${pick.machine}/${pick.id}`);
    const out = [];
    for (let i = at + 1; at >= 0 && i < rows.length && rows[i].d === 2; i++) if (rows[i].pick) out.push(rows[i]);
    return out;
  }

  trace(pick, self, cx) {
    const key = `${pick.machine}/${pick.id}`;
    if (!this.traces.has(key) && /^[0-9a-f]{12}$/.test(pick.id)) {
      this.traces.set(key, { state: "reading" });
      cx.spawn(async cx => {
        try {
          const got = await exec("bash", ["-lc", `pots trace ${pick.id}`], { on: pick.machine === self ? null : pick.machine, timeout: 90000 });
          this.traces.set(key, got.code === 0 ? { state: "read", text: got.stdout } : { state: "failed", why: `pots trace exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0]}` });
        } catch (error) { this.traces.set(key, { state: "failed", why: String(error?.message ?? error) }); }
        cx.notify();
      });
    }
    return this.traces.get(key) ?? { state: "failed", why: `${pick.id} is not a trace id` };
  }

  child(t, m, pick, cx) {
    const child = childOf(m, pick);
    if (!child) return this.note(t, `${pick.id} is no longer in what pots children lists on ${pick.machine}.`);
    const label = text => div().w(44).flex_none().pt(1).text_size(11).font_semibold().text_color(t.dim).child(text);
    const line = (name, text, at, tone) => h_flex().gap(10).items_start()
      .child(label(name)).child(div().flex_1().min_w(0).font_family(mono()).text_size(11.5).text_color(tone ?? t.foreground).child(text))
      .child(div().flex_none().text_size(11.5).text_color(t.muted).child(at ?? ""));
    const state = child.state === "working" ? `working for ${child.ageText}` : `${child.state} ${child.ageText} ago`;
    const workers = this.workers();
    return v_flex().size_full().min_h(0)
      .child(v_flex().flex_none().px(12).py(10).gap(6).bg(t.surface).border_b(1).border_color(t.border)
        .child(line(child.now ? "NOW" : "STATE", child.now?.text ?? state, child.now && child.now.tool !== "model" ? [child.now.tool, child.now.age].filter(Boolean).join(" · ") : ""))
        .when(Boolean(child.out), el => el.child(line("OUT", child.out.text, child.out.age ? `${child.out.age} ago` : "")))
        .when(Boolean(child.warn), el => el.child(line("", child.warn, "", t.blocked)))
        .children(child.notes.map(note => line("", note, "", t.muted))))
      .child(workers.length
        ? h_flex().id("detail-workers").flex_1().min_h(0).p(12).gap(12).items_start().content_start().flex_wrap().overflow_y_scrollbar()
          .children(workers.map(r => v_flex().id(`worker-${r.id}`).w(520).h(260).flex_none().px(14).pt(10).pb(12).gap(6).overflow_hidden().rounded(10)
            .border(1).border_color(t.border).bg(t.background).cursor_pointer().hover(s => s.border_color(t.accent))
            .on_click(() => run("terminal.peek", { terminal: r.pick.terminal }))
            .child(h_flex().gap(8).items_center().child(glyph(t, r.s)).child(div().flex_1().min_w(0).truncate().font_semibold().child(r.t))
              .child(div().flex_none().text_size(11.5).text_color(t.dim).child(r.pick.terminal)))
            .child(v_flex().flex_1().min_h(0).pt(8).border_t(1).border_color(t.border).overflow_hidden().justify_end().child(this.tails.body(t, r.pick.terminal, cx)))))
        : this.note(t, `${child.id} has no terminal of its own.`));
  }

  note(t, text) {
    return h_flex().flex_1().size_full().items_center().justify_center().text_size(12.5).text_color(t.dim).child(text);
  }

  text(t, list) {
    return div().id("detail-text").size_full().min_h(0).px(12).py(8).overflow_y_scrollbar().child(lines(t, list));
  }

  render(t, cx) {
    const m = model();
    const pick = picked();
    let body;
    if (!pick) body = this.note(t, "");
    else if (pick.type === "child") body = this.child(t, m, pick, cx);
    else if (pick.type === "pot") {
      const pot = potOf(m, pick);
      body = pot?.statusText ? this.text(t, [["$ pots status", t.accent], ...pot.statusText.split("\n"), "", ["$ pots children", t.accent], ...(pot.childrenText ?? "").split("\n")
        .map(line => /": working/.test(line) ? [line, t.working] : /^c\d+ /.test(line) ? [line, t.muted] : line)])
        : this.note(t, pot?.error ?? `Nothing read from ${pick.machine} yet.`);
    } else {
      const trace = this.trace(pick, m.self, cx);
      body = trace.state === "read" ? this.text(t, [[`$ pots trace ${pick.id}`, t.accent], ...condense(t, trace.text)])
        : this.note(t, trace.state === "reading" ? `Reading the trace of ${pick.id} on ${pick.machine}` : `The trace could not be read: ${trace.why}`);
    }
    return v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5).child(body);
  }
}
