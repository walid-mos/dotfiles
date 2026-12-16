import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, hc } from "herdr";

// The + menu of Fleet: the shipped new-menu with a machine to start things on (the shown space's by default).
// The last agents each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "new-menu.agents";

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

function shortcut(name) {
  const k = keys().find(b => b.section === "global" && b.action === name);
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

const icon = (name, size = 14) => svg(`mods/fleet-new/${name}.svg`).size(size).flex_none();
const tint = (color, alpha) => `${color.slice(0, 7)}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
const words = state => (state ?? "unknown").replace(/_/g, " ");

export default class NewMenu extends View {
  init(_props, cx) {
    // The machine things start on, as spaces()[i].machine names it: null is this computer.
    this.home = spaces().find(s => s.active)?.machine ?? null;
    this.machine = this.home;
    this.listing = false;
    this.at = null; // the row ↑↓ lit in the list; null: the chosen machine's
    this.machines = null; // `hc machine ls` without temporary machines, once it answered
    this.listError = null;
    this.launch = { state: "idle" };
    this.agents = {};
    this.failed = {};
    this.asked = new Set();
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.check(this.home, cx);
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || `hc machine ls exited ${r.code}`);
        this.machines = (JSON.parse(r.stdout).machines ?? []).filter(m => !m.temporary || m.name === this.home);
      } catch (error) { this.listError = String(error?.message ?? error); }
      cx.notify();
    });
  }

  // The agents installed on a machine: the last known list at once, then what it answers.
  check(machine, cx) {
    const where = machine ?? "";
    this.agents[where] ??= shared(KNOWN)?.[where] ?? [];
    if (this.asked.has(where)) return;
    this.asked.add(where);
    cx.spawn(async cx => {
      try {
        this.agents[where] = await knownAgents({ on: machine });
        setShared(KNOWN, { ...shared(KNOWN), [where]: this.agents[where] });
      } catch (error) { this.failed[where] = String(error?.message ?? error); }
      cx.notify();
    });
  }

  // This computer first, then the other machines by name, the Pots last.
  entries() {
    const fleet = shared("fleet.data");
    const here = { name: null, label: fleet?.self ?? "This computer", sub: window()?.platform === "macos" ? "this Mac" : "this computer", ok: true, pot: false };
    const others = (this.machines ?? []).map(m => {
      const pot = Boolean(fleet?.machines?.[m.name]?.pots);
      return { name: m.name, label: m.name, sub: pot ? "Pot" : "", ok: m.state === "connected", pot, state: m.state, why: m.why ?? null };
    }).sort((a, b) => Number(a.pot) - Number(b.pot) || a.name.localeCompare(b.name));
    return [here, ...others];
  }

  current() {
    return this.entries().find(e => e.name === this.machine) ?? { name: this.machine, label: this.machine, sub: "", ok: !this.machines, pot: false };
  }

  use(name, cx) {
    this.machine = name;
    this.launch = { state: "idle" };
    this.listing = false;
    this.check(name, cx);
    cx.notify();
  }

  // ⇥ and ⇧⇥: the next machine that answers, without opening the list.
  cycle(step, cx) {
    const ok = this.entries().filter(e => e.ok);
    const i = ok.findIndex(e => e.name === this.machine);
    this.use(ok[(i + step + ok.length) % ok.length].name, cx);
  }

  // Where a new terminal lands: the shown space when it is on that machine, else the space Herdr has there, else none (a new space).
  place() {
    const shown = spaces().find(s => s.active);
    if (shown && (shown.machine ?? null) === this.machine) return shown;
    return spaces().find(s => (s.machine ?? null) === this.machine) ?? null;
  }

  start(extra, cx, newSpace = false) {
    if (this.launch.state === "connecting" || !this.current().ok) return;
    const machine = this.machine;
    const space = newSpace ? null : this.place();
    const overlay = props().overlay;
    if (space || !machine) {
      closeOverlay(overlay);
      if (space) run("tab.new", { space: space.id, ...extra });
      else run("space.new", { machine: "", ...extra });
      return;
    }
    this.launch = { state: "connecting" };
    cx.notify();
    cx.spawn(async cx => {
      let folder;
      try {
        const result = await hc(["exec", "--on", machine, "pwd"]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || `hc exec exited ${result.code}`);
        folder = result.stdout.trimEnd();
        if (!folder.startsWith("/")) throw new Error("Herdr did not return an absolute directory");
      } catch (error) {
        this.launch = { state: "error", detail: String(error?.message ?? error) };
        cx.notify();
        return;
      }
      closeOverlay(overlay);
      run("space.new", { machine, folder, ...extra });
    });
  }

  row(id, glyph, name, action, hint = "", enabled = true, dismiss = true) {
    const t = theme();
    return h_flex().id(id).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
      .on_click((_e, cx) => {
        if (!enabled) return;
        if (dismiss) closeOverlay(props().overlay);
        action(cx);
      })
      .child(glyph).child(div().flex_1().min_w(0).truncate().child(name)).child(div().text_size(11).text_color(t.dim).child(hint));
  }

  kbd(t, text) {
    return div().flex_none().h(16).px(4).rounded(4).bg(tint(t.foreground, 0.06)).text_size(10.5).line_height("16px").text_color(t.dim).child(text);
  }

  // The first row: the machine everything below starts on, tinted when it is not the shown space's.
  machineRow(t) {
    const m = this.current();
    const away = this.machine !== this.home;
    return h_flex().id("machine").h(34).mb(1).pl(9).pr(7).gap(9).items_center().flex_none().rounded(7).cursor_pointer()
      .border(1).border_color(away ? tint(t.accent, 0.3) : tint(t.accent, 0)).bg(away ? tint(t.accent, 0.09) : tint(t.foreground, 0.04))
      .hover(s => s.border_color(away ? tint(t.accent, 0.45) : t.border))
      .tooltip("Where this starts. Click to choose, ⇥ for the next machine.")
      .on_click((_e, cx) => this.openList(cx))
      .child(icon(m.pot ? "bot" : "monitor").text_color(away ? t.accent : t.muted))
      .child(div().flex_none().font_semibold().text_color(away ? t.accent : t.foreground).child(m.label))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(m.sub))
      .child(this.kbd(t, "⇥"))
      .child(icon("chevrons-up-down", 13).text_color(t.dim));
  }

  openList(cx) {
    if (this.launch.state === "connecting") return;
    this.listing = true;
    this.at = null;
    cx.notify();
  }

  lit(all) {
    return this.at ?? all.findIndex(e => e.name === this.machine);
  }

  move(step, cx) {
    const all = this.entries();
    const from = Math.max(0, this.lit(all));
    for (let i = 1; i <= all.length; i++) {
      const at = (from + step * i + all.length * i) % all.length;
      if (all[at].ok) { this.at = at; break; }
    }
    cx.notify();
  }

  keyDown(e, cx) {
    if (this.launch.state === "connecting" || e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
    if (e.key === "tab") { cx.stop_propagation(); this.cycle(e.modifiers.shift ? -1 : 1, cx); return; }
    if (this.listing) {
      if (e.key === "escape") { cx.stop_propagation(); this.listing = false; cx.notify(); }
      else if (e.key === "up" || e.key === "down") this.move(e.key === "up" ? -1 : 1, cx);
      else if (e.key === "enter") { const all = this.entries(); const m = all[this.lit(all)]; if (m?.ok) this.use(m.name, cx); }
      return;
    }
    if (e.key === "enter") { this.start({}, cx); return; }
    const agent = /^[1-9]$/.test(e.key) ? this.installed()[Number(e.key) - 1] : null;
    if (agent) this.start({ argv: agent.run }, cx);
  }

  installed() {
    return (this.agents[this.machine ?? ""] ?? []).filter(a => a.installed);
  }

  menu(t) {
    const space = spaces().find(s => s.active);
    const where = this.machine ?? "";
    const away = this.machine !== this.home;
    const machine = this.current();
    const label = machine.label;
    const available = machine.ok && this.launch.state !== "connecting";
    const agents = this.agents[where] ?? [];
    const failed = this.failed[where] ?? null;
    const installed = this.installed();
    const choices = failed ? installed : [...installed, ...agents.filter(a => !a.installed).slice(0, 2)];
    const target = this.place();
    const launchStatus = this.launch.state === "connecting" ? `Connecting to ${label}…` : this.launch.state === "error" ? `Could not connect to ${label}` : "";
    const height = Math.min(560, 200 + (away ? 20 : 0) + (launchStatus ? 22 : 0) + Math.max(1, choices.length + (failed ? 1 : 0)) * 31);
    return v_flex().min_h(0).w_full().h(height)
      .child(this.machineRow(t))
      .child(this.row("terminal", svg("icons/shell.svg").size(14), "Terminal", cx => this.start({}, cx), away ? "↵" : shortcut("tab.new"), available, false))
      .when(Boolean(launchStatus), el => el.child(div().id("launch-status").h(22).px(9).truncate().text_size(11)
        .text_color(this.launch.detail ? t.blocked : t.dim).tooltip(this.launch.detail ?? launchStatus).child(launchStatus)))
      .when(away, el => el.child(h_flex().h(20).flex_none().mx(9).gap(5).items_center().text_size(11).text_color(t.dim)
        .child(icon("folder", 12))
        .child(div().min_w(0).truncate().child(target ? `New tab in ${target.name}` : `New space on ${label} · ~`))))
      .child(div().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child("Start an agent"))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar()
        .children(choices.map((a, i) => this.row(a.key, a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14), a.name,
          cx => this.start({ argv: a.run }, cx), a.installed ? (i < 9 ? String(i + 1) : "") : "not installed", a.installed && available, false)))
        .when(Boolean(failed) || agents.length === 0, el => el.child(div().id("agents-state").px(9).py(6).text_color(t.dim)
          .when(Boolean(failed), x => x.tooltip(failed))
          .child(failed ? `Could not check the agents on ${label}` : away ? `Checking ${label}…` : "Checking installed agents…"))))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("space", icon("plus"), away ? `New space on ${label}` : "New space", cx => this.start({}, cx, true), away ? "" : shortcut("space.new"), available, false))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), "New worktree…", () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space) && !away))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), "Open worktree\u2026", () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space) && !away));
  }

  // The machines, in place of the menu: ↑↓ and ↵ choose, esc goes back.
  list(t) {
    const all = this.entries();
    const lit = this.lit(all);
    const rows = all.map((m, i) => h_flex().id(`machine-${m.name ?? "local"}`).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .text_color(m.ok ? t.foreground : t.dim)
      .when(m.ok && i === lit, el => el.bg(t.selected))
      .when(m.ok, el => el.cursor_pointer().hover(s => s.bg(t.selected)).on_click((_e, cx) => this.use(m.name, cx)))
      .when(!m.ok, el => el.tooltip(m.state === "needs_login"
        ? `${m.name} needs a login: run hc machine login ${m.name}`
        : `${m.name} is ${words(m.state)}${m.why ? `: ${m.why}` : ""}. Herdr reconnects by itself once it answers.`))
      .child(icon(m.pot ? "bot" : "monitor"))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().child(m.label))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(m.ok ? m.sub : words(m.state))))
      .child(m.name === this.machine ? icon("check", 13).text_color(t.accent) : m.ok ? div().size(6).rounded(3).flex_none().bg(t.ansi2) : div()));
    const pending = !this.machines && !this.listError;
    return v_flex().min_h(0).w_full().h(Math.min(560, 111 + (all.length + (pending || this.listError ? 1 : 0)) * 31))
      .child(h_flex().id("back").h(31).px(9).gap(10).rounded(7).items_center().flex_none().cursor_pointer().text_color(t.muted)
        .hover(s => s.bg(t.selected)).on_click((_e, cx) => { this.listing = false; cx.notify(); })
        .child(icon("chevron-left")).child(div().flex_1().child("Start on")).child(div().text_size(11).text_color(t.dim).child("esc")))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().children(rows)
        .when(pending, el => el.child(div().px(9).py(6).text_color(t.dim).child("Listing machines…")))
        .when(Boolean(this.listError), el => el.child(div().id("list-error").px(9).py(6).truncate().text_color(t.blocked).tooltip(this.listError ?? "")
          .child(`Could not list machines: ${this.listError}`))))
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("add-machine", icon("plus"), "Add machine…", () => run("mod.open", { name: "machine-add" })))
      .child(h_flex().h(22).flex_none().mt(5).px(9).gap(10).items_center().text_size(10.5).text_color(t.dim)
        .child("↑↓ choose").child("↵ use").child("⇥ next"));
  }

  render() {
    const t = theme();
    return v_flex().min_h(0).w_full().bg(t.popover).p(5).text_size(12.8)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e, cx) => this.keyDown(e, cx))
      .child(this.listing ? this.list(t) : this.menu(t));
  }
}
