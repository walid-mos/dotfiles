import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, focused, layout, panes, props, run, setShared, shared, terminals, theme } from "herdr";

const selectionKey = "fleet-dock.selection";
const TOGGLE_WIDTH = 190;
const TEXT = 13;
const SMALL = 12;
const icon = (name, size) => svg(`mods/fleet/${name}.svg`).size(size).flex_none();
const tint = (color, opacity) => `${color.slice(0, 7)}${Math.round(opacity * 255).toString(16).padStart(2, "0")}`;

function count(number, color) {
  return h_flex().h(16).min_w(16).px(5).flex_none().items_center().justify_center().rounded_full()
    .bg(tint(color, 0.15)).text_color(color).text_size(10.5).font_semibold().child(String(number));
}

function programIcon(program, color) {
  if (!program?.icon) return icon("terminal", 14).text_color(color);
  if (program.tint) return svg(program.icon).size(15).flex_none().text_color(color);
  return image(program.icon).size(15).flex_none();
}

function mark(t, status) {
  const slot = h_flex().size(14).flex_none().items_center().justify_center();
  switch (status) {
    case "blocked": return slot.child(div().size(8).rounded_full().bg(t.blocked));
    case "working": return slot.child(icon("spinner", 12).text_color(t.working).spin(1100));
    case "done": return slot.child(icon("check", 13).text_color(t.done));
    case "run": return slot.child(div().size(6).rounded_full().bg(t.ansi4));
    default: return slot;
  }
}

function dockChildren(tab) {
  const allPanes = panes();
  const attached = new Set(allPanes.map(pane => pane.terminal));
  const owners = new Set(allPanes.filter(pane => pane.tab === tab).map(pane => pane.terminal));
  const allTerminals = terminals();
  const byAddress = new Map(allTerminals.map(terminal => [terminal.address, terminal]));

  const children = allTerminals.filter(terminal => {
    if (terminal.state !== "live" || attached.has(terminal.address) || !terminal.parent) return false;
    const visited = new Set([terminal.address]);
    let parent = byAddress.get(terminal.parent);
    while (parent && !visited.has(parent.address)) {
      if (parent.state === "live") return owners.has(parent.address);
      visited.add(parent.address);
      parent = byAddress.get(parent.parent);
    }
    return false;
  });
  return children;
}

const LABEL = 11.5;
const MICRO = 10.5;

// An agent's report is Markdown; one line in the dock shows its words only: link text, no URLs, no code ticks.
const plain = text => text?.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_]/g, "").replace(/\s+/g, " ").trim() || null;

// The same row as the fleet sidebar: the shown one gets the selected background and an accent bar on its left edge.
function row(t, tab, terminal, active, quiet) {
  const blocked = terminal.status === "blocked";
  const settled = !active && (terminal.status === "done" || terminal.status === "idle");
  const name = terminal.name ?? terminal.program?.name ?? terminal.address;
  const note = quiet ? null : terminal.status === "blocked" ? "Needs input" : plain(terminal.report?.msg);
  const base = h_flex().id(`dock-row-${terminal.address}`).relative().flex_none().items_center().overflow_hidden()
    .cursor_pointer().tooltip(name)
    .when(active, el => el.bg(t.selected).child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent)))
    .when(!active, el => el.hover(style => style.bg(t.hover)))
    .on_click(() => setShared(selectionKey, { tab, address: terminal.address }));
  if (quiet) return base.h(24).rounded(6).pl(26).pr(8).gap(7).text_size(LABEL)
    .text_color(active ? t.foreground : t.dim)
    .child(programIcon(terminal.program, active ? t.muted : t.dim).size(12))
    .child(div().flex_1().min_w(0).truncate().child(name));
  return base.h(30).rounded(7).px(8).gap(8)
    .child(programIcon(terminal.program, t.muted))
    .child(div().flex_none().max_w(260).truncate().text_size(TEXT).font_medium()
      .text_color(blocked ? t.blocked : settled ? t.muted : t.foreground).child(name))
    .child(div().flex_1().min_w(0).truncate().text_size(MICRO).text_color(blocked ? t.blocked : t.dim).child(note ?? ""))
    .child(mark(t, terminal.status));
}

// A section heading as in the fleet sidebar: small capitals, its count, a rule across.
function heading(t, id, label, number, tone, chevron) {
  return h_flex().id(id).flex_none().h(24).pl(8).pr(5).gap(7).items_center().rounded(6).text_size(LABEL)
    .when(Boolean(chevron), el => el.cursor_pointer().hover(style => style.bg(t.hover))
      .child(icon(chevron, 11).text_color(t.dim)))
    .child(div().flex_none().text_size(MICRO).font_semibold().text_color(tone ?? t.muted).child(label.toUpperCase()))
    .when(number != null, el => el.child(div().flex_none().text_size(MICRO).text_color(t.dim).child(String(number))))
    .child(div().flex_1().min_w(12).h(1).bg(t.border));
}

export default class Subagents extends View {
  init() {
    this.part = props()?.part;
    this.tabs = new Map();
  }

  render() {
    const t = theme();
    const tree = layout();
    const dock = tree?.children?.find(node => node.id === "focus")?.children.find(node => node.id === "dock");
    const screen = dock?.children.find(node => node.id === "dock-term");
    const tab = focused()?.tab;
    if (!dock || !tab) return div();

    const children = dockChildren(tab);
    const agents = [];
    const programs = [];
    for (const terminal of children) {
      (terminal.program?.agent || terminal.status ? agents : programs).push(terminal);
    }
    // The orchestrator is pinned above the others; finished sub-agents go after the ones still at work.
    const orchestrators = agents.filter(terminal => terminal.labels?.["herdr.role"] === "orchestrator");
    const settledRank = terminal => Number(terminal.status === "done" || terminal.status === "idle");
    const workers = agents.filter(terminal => !orchestrators.includes(terminal))
      .sort((left, right) => settledRank(left) - settledRank(right));
    const blocked = agents.filter(terminal => terminal.status === "blocked");
    const workersBlocked = workers.filter(terminal => terminal.status === "blocked").length;
    if (this.part === "list") {
      const selected = screen?.content.terminal;
      const open = this.tabs.get(tab)?.programs ?? programs.some(terminal => terminal.address === selected);
      return v_flex().id("dock-list").size_full().bg(t.chrome).px(10).py(8).gap(2).overflow_y_scrollbar()
        .when(orchestrators.length > 0, list => list
          .child(heading(t, "dock-orchestrator", "Orchestrator", null, null))
          .children(orchestrators.map(terminal => row(t, tab, terminal, selected === terminal.address, false))))
        .when(workers.length > 0, list => list
          .child(heading(t, "dock-agents", "Sub-agents", workers.length, workersBlocked ? t.blocked : null)
            .when(orchestrators.length > 0, el => el.mt(6)))
          .children(workers.map(terminal => row(t, tab, terminal, selected === terminal.address, false))))
        .when(programs.length > 0, list => list
          .child(heading(t, "dock-programs", "Terminals", programs.length, null, open ? "chevron-down" : "chevron-right")
            .when(agents.length > 0, el => el.mt(6))
            .on_click((_event, cx) => {
              const state = this.tabs.get(tab) ?? {};
              state.programs = !open;
              this.tabs.set(tab, state);
              cx.notify();
            }))
          .when(open, list => list.children(programs.map(terminal => row(t, tab, terminal, selected === terminal.address, true)))));
    }

    const state = this.tabs.get(tab) ?? { folded: false, selected: null, blocked: new Set() };
    this.tabs.set(tab, state);
    const request = shared(selectionKey);
    if (request?.tab === tab && children.some(terminal => terminal.address === request.address)) {
      state.selected = request.address;
    }
    if (!children.some(terminal => terminal.address === state.selected)) {
      state.selected = (orchestrators[0] ?? workers[0] ?? programs[0])?.address ?? null;
    }
    if (blocked.some(terminal => !state.blocked.has(terminal.address))) state.folded = false;
    state.blocked = new Set(blocked.map(terminal => terminal.address));
    const hidden = state.folded || children.length === 0;
    const address = hidden ? null : state.selected;
    // With no sub-agent the footer block gives its width back, so the fleet bar's items reach the right edge.
    const toggle = tree.children?.find(node => node.id === "bar-row")?.children.find(node => node.id === "dock-toggle");
    const width = children.length ? TOGGLE_WIDTH : 0;
    if (!checking() && (Boolean(dock.hidden) !== hidden || (screen?.content.terminal ?? null) !== address
      || (toggle && toggle.size?.px !== width))) {
      dock.hidden = hidden;
      if (toggle) toggle.size = { px: width };
      dock.children = dock.children.filter(node => node.id !== "dock-term");
      if (address) dock.children.push({
        id: "dock-term", type: "block", background: "background", padding: [0, 0],
        border: { width: 1, color: "border" }, content: { terminal: address },
      });
      run("layout.set", { layout: tree });
    }

    if (!children.length) return div().size_full().bg(t.chrome);
    return h_flex().size_full().items_center().justify_end().px(10).bg(t.chrome)
      // The same square panel button as the fleet bar's timeline toggle, highlighted while the dock shows.
      .child(h_flex().id("toggle-dock").h(22).items_center().gap(6).pl(2).pr(7).rounded(6).cursor_pointer()
        .text_size(SMALL).text_color(hidden ? t.muted : t.foreground).hover(style => style.bg(t.hover).text_color(t.foreground))
        .tooltip(hidden ? "Show the sub-agents dock" : "Hide the sub-agents dock")
        .on_click((_event, cx) => { state.folded = !state.folded; cx.notify(); })
        .child(h_flex().size(18).flex_none().items_center().justify_center().rounded(4)
          .when(!hidden, el => el.bg(t.selected)).child(icon("panel", 14)))
        .child("Sub-agents")
        .child(count(agents.length || programs.length, t.muted))
        .when(blocked.length > 0, row => row.child(count(blocked.length, t.blocked))));
  }
}
