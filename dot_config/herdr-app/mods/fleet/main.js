// The fleet layout's panels: one mod, one copy per region. `props().view` says which region a copy draws:
// "top", "queue", "head", "detail", "timeline" or "bar".
// The copy with `poll: true` (the bar's, the one region that is always shown) asks the machines and listens for the
// mod's commands.
import { View } from "gpui-kit";
import { v_flex } from "gpui-base";
import { checking, exec, nextCommand, notify, props, setShared, settings, shared, theme } from "herdr";
import { bar } from "./bar.js";
import { AgentNamer } from "./naming.js";
import { Queue, top } from "./queue.js";
import { Resources } from "./resources.js";
import { Detail, head } from "./stage.js";
import { PANEL_COMPACT, PANEL_FULL, Poller, cycleView, data, step, toggleTimeline } from "./store.js";
import { panelHeader, timeline } from "./timeline.js";

const panelTab = () => shared("fleet.panel") === "Timeline" ? "Timeline" : "Resources";

export default class Fleet extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.view = p.view ?? "top";
    if (this.view === "queue") this.part = new Queue();
    else if (this.view === "detail") this.part = new Detail(cx);
    else if (this.view === "timeline") this.part = new Resources(cx, !checking(), () => panelTab() === "Resources");
    if (!p.poll || checking()) return;
    this.poller = new Poller(cx);
    new AgentNamer(cx);
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        // A command that fails must not end the loop: the next ones would be lost without a word.
        try {
          const stop = /^stop\/([^/]+)\/(c\d+)$/.exec(command);
          if (command === "timeline") toggleTimeline();
          else if (command === "next") step(1);
          else if (command === "prev") step(-1);
          else if (command === "view-next") cycleView(1);
          else if (command === "view-prev") cycleView(-1);
          else if (command === "refresh") this.poller.poll(cx, { force: true });
          else if (stop) await this.stop(stop[1], stop[2], cx);
          else console.log("fleet: unknown command", command);
        } catch (error) {
          console.log("fleet: command failed", command, String(error?.stack ?? error));
          notify({ title: `Fleet: ${command} failed`, body: String(error?.message ?? error), level: "error" });
        }
        cx.notify();
      }
    });
  }

  // Runs once the person confirmed the dialog the Stop button opened: the command names the child.
  async stop(machine, id, cx) {
    const target = { machine, id };
    try {
      const done = await exec("bash", ["-lc", `pots children --stop ${target.id}`], { on: target.machine === data().self ? null : target.machine, timeout: 60000 });
      const said = (done.stdout || done.stderr).trim().split("\n")[0] ?? "";
      notify(done.code === 0 ? { title: `${target.id} stopped on ${target.machine}`, body: said, level: "success" }
        : { title: `${target.id} was not stopped`, body: `pots children --stop exited ${done.code}: ${said}`, level: "error" });
    } catch (error) {
      notify({ title: `${target.id} was not stopped`, body: String(error?.message ?? error), level: "error" });
    }
    this.poller.poll(cx);
  }

  render(cx) {
    const t = theme();
    switch (this.view) {
      case "top": return top(t);
      case "queue": return this.part.render(t);
      case "head": return head(t);
      case "detail": return this.part.render(t, cx);
      case "timeline": {
        const tab = panelTab();
        // The view follows the panel's height, whether set by the button or by dragging its border.
        const full = (this.height ?? 0) / settings().zoom >= (PANEL_COMPACT + PANEL_FULL) / 2;
        const header = panelHeader(t, tab, (next, cx) => {
          if (next === tab) return;
          setShared("fleet.panel", next);
          if (next === "Resources") this.part.sample(cx);
          cx.notify();
        }, full);
        return v_flex().id("fleet-timeline").size_full().min_h(0).min_w(0).bg(t.chrome).border_t(1).border_color(t.border)
          .on_size_change((size, cx) => {
            if (size.width !== this.width || size.height !== this.height) { this.width = size.width; this.height = size.height; cx.notify(); }
          })
          .children(tab === "Timeline" ? [timeline(t, this.width ?? null, header)]
            : [header, this.part.render(t, (this.width ?? 0) / settings().zoom, full)]);
      }
      // The bar draws before its copy's poller exists only during Herdr's check of the script.
      case "bar": return bar(t, cx => this.poller?.poll(cx, { force: true }));
      default: return top(t);
    }
  }
}
