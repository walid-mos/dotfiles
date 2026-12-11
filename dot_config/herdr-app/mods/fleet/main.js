// The fleet layout's panels: one mod, one copy per region. `props().view` says which region a copy draws:
// "top", "queue", "head", "detail", "timeline" or "wall"; with no view it is the machine menu.
// The copy with `poll: true` (the timeline's) asks the machines and listens for the mod's commands.
import { View } from "gpui-kit";
import { checking, exec, nextCommand, notify, props, theme } from "herdr";
import { Queue, top } from "./queue.js";
import { Detail, head } from "./stage.js";
import { Poller, data, showView, step, viewName } from "./store.js";
import { machinesMenu, openMachines, timeline } from "./timeline.js";
import { Wall } from "./wall.js";

export default class Fleet extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.view = p.view ?? "machines";
    this.wall = Boolean(p.wall);
    if (this.view === "queue") this.part = new Queue();
    else if (this.view === "detail") this.part = new Detail(cx);
    else if (this.view === "wall") this.part = new Wall(cx);
    if (!p.poll || checking()) return;
    this.poller = new Poller(cx);
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        // A command that fails must not end the loop: the next ones would be lost without a word.
        try {
          const stop = /^stop\/([^/]+)\/(c\d+)$/.exec(command);
          if (command === "view") showView(viewName() === "wall" ? "focus" : "wall");
          else if (command === "machines") openMachines();
          else if (command === "next") step(1);
          else if (command === "prev") step(-1);
          else if (command === "refresh") this.poller.poll(cx);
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
      case "top": return top(t, this.wall);
      case "queue": return this.part.render(t);
      case "head": return head(t);
      case "detail": return this.part.render(t, cx);
      case "timeline": return timeline(t);
      case "wall": return this.part.render(t, cx);
      default: return machinesMenu(t);
    }
  }
}
