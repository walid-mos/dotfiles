import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec } from "herdr";
import * as metrics from "./metrics.js";
import { model, timelineShown, visible } from "./store.js";
import { LABEL, SMALL, meter, tint } from "./ui.js";

const OPS_SERIES = "https://ops.tail4df91e.ts.net/api/series/node/pve";
const SAMPLE_MS = 2000, HISTORY_MS = 60000, BINS = 60;
const gib = bytes => Number.isFinite(bytes) ? `${(bytes / 2 ** 30).toFixed(1)} GiB` : "—";
const percent = (value, digits = 1) => Number.isFinite(value) ? `${value.toFixed(digits)}%` : "—";
const ratio = (used, limit) => Number.isFinite(used) && Number.isFinite(limit) && limit > 0 ? used / limit * 100 : null;

async function opsPoints(limit) {
  const got = await exec("curl", ["--fail", "--silent", "--show-error", "--max-time", "8", `${OPS_SERIES}?limit=${limit}`], { timeout: 10000 });
  if (got.code !== 0) throw new Error(got.stderr.trim() || `curl exited ${got.code}`);
  const { points } = JSON.parse(got.stdout);
  if (!Array.isArray(points) || !points.length || !points.every(point => Number.isFinite(point?.ts))) {
    throw new Error("Ops returned no timestamped Proxmox readings");
  }
  return points;
}

// A bar is the last reading in its minute. Missing minutes leave gaps on the hour axis.
function historyBins(points) {
  const end = points.at(-1).ts, start = end - BINS * 60;
  const bins = Array(BINS).fill(null);
  for (const point of points) {
    const index = Math.min(BINS - 1, Math.floor((point.ts - start) / 60));
    if (index >= 0) bins[index] = point;
  }
  return bins;
}

function sparkline(t, label, colour, values) {
  return h_flex().h(21).flex_none().min_w(0).gap(1).items_end().border_b(1).border_color(t.border)
    .tooltip(`${label} · last hour · 0–100%`)
    .children(values.map(value => div().flex_1().min_w(0).h(Number.isFinite(value) ? Math.max(1, Math.min(20, 20 * value / 100)) : 0)
      .bg(colour)));
}

const panel = t => v_flex().min_w(0).border(1).border_color(t.border).rounded(7).overflow_hidden();
const column = () => v_flex().flex_1().flex_basis(0).min_w(0);

export class Resources {
  constructor(cx, live, active) {
    this.samples = new Map();
    this.busy = new Set();
    this.opsBusy = new Set();
    this.host = { state: "loading" };
    this.history = { state: "loading" };
    this.nextHistory = 0;
    if (live) cx.timer.every(SAMPLE_MS, cx => { if (active()) this.sample(cx); });
  }

  sample(cx) {
    if (!timelineShown() || !visible()) return;
    for (const lane of model().lanes) {
      if (lane.down || this.busy.has(lane.name)) continue;
      this.busy.add(lane.name);
      cx.spawn(async cx => {
        try {
          const got = await exec("sh", ["-c", metrics.SCRIPT], { on: lane.self ? null : lane.name, timeout: 8000 });
          if (got.code !== 0) throw new Error(`exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0]}`);
          this.samples.set(lane.name, { value: metrics.parse(got.stdout) });
        } catch (error) {
          this.samples.set(lane.name, { why: String(error?.message ?? error) });
        } finally {
          this.busy.delete(lane.name);
        }
        cx.notify();
      });
    }
    this.sampleOps(cx, "host", 1);
    if (Date.now() >= this.nextHistory) this.sampleOps(cx, "history", 1800);
  }

  sampleOps(cx, key, limit) {
    if (this.opsBusy.has(key)) return;
    this.opsBusy.add(key);
    if (key === "history") this.nextHistory = Date.now() + HISTORY_MS;
    cx.spawn(async cx => {
      try {
        const points = await opsPoints(limit);
        this[key] = { state: "ready", value: key === "host" ? points.at(-1) : historyBins(points) };
      } catch (error) {
        this[key] = { state: "failed", why: String(error?.message ?? error) };
      } finally {
        this.opsBusy.delete(key);
      }
      cx.notify();
    });
  }

  machines(t) {
    const m = model();
    const cell = (width, content, tip = null) => h_flex().w(width).flex_none().gap(6).items_center().overflow_hidden()
      .when(Boolean(tip), el => el.tooltip(tip)).children(Array.isArray(content) ? content : [content]);
    const row = () => h_flex().h(19).px(10).gap(8).flex_none().min_w(0).items_center().whitespace_nowrap();
    return panel(t).text_color(t.muted)
      .child(row().h(26).bg(tint(t.foreground, 0.045)).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child("Machines"))
        .child(cell(80, "Pot context")).child(cell(72, "Load · 1m")).child(cell(143, "Memory")))
      .children(m.lanes.map(lane => {
        const context = m.data.machines[lane.name]?.context;
        const share = context?.window > 0 ? context.used / context.window : null;
        const sample = this.samples.get(lane.name);
        const v = lane.down ? null : sample?.value;
        const status = lane.down ? "Unreachable" : sample?.why ? "No reading" : "Reading…";
        return row().id(`resource-machine-${lane.name}`).border_t(1).border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
            .tooltip([lane.name, lane.self ? "This computer" : lane.role].filter(Boolean).join(" · ")).child(lane.name))
          .child(cell(80, share === null ? "—" : [meter(t, share), percent(share * 100, 0)], share === null ? null : `${context.used.toLocaleString()} of ${context.window.toLocaleString()} tokens`))
          .child(cell(72, v ? [meter(t, v.load / v.cores), v.load.toFixed(2)] : "—", v ? `One-minute load on ${v.cores} cores` : null))
          .child(cell(143, v ? [meter(t, v.used / v.total), `${(v.used / 1024).toFixed(1)} / ${(v.total / 1024).toFixed(1)} GiB`]
            : div().text_color(lane.down || sample?.why ? t.blocked : t.dim).child(status), lane.down ? null : sample?.why ?? null));
      }));
  }

  proxmox(t) {
    const host = this.host.value;
    const age = host ? Math.max(0, Math.floor(Date.now() / 1000 - host.ts)) : null;
    const pressure = host?.pressurePct;
    const status = this.host.state === "failed" ? `No reading · ${this.host.why}`
      : age === null ? "Reading Ops…" : `${age > 30 ? "Stale · " : "Ops · "}${age}s ago`;
    const reading = (label, value, tip) => div().min_w(0).truncate().text_color(t.dim)
      .tooltip(tip ?? `${label} ${value}`).child(`${label} ${value}`);
    const history = this.history.state === "failed" ? `History unavailable · ${this.history.why}`
      : this.history.state === "loading" ? "Reading last hour…" : "Last hour";
    const bins = this.history.value ?? [];
    const metric = (name, value, detail, colour, values, pressureText, pressureTip) => column().px(10).py(4)
      .child(h_flex().h(24).items_center().gap(7).whitespace_nowrap()
        .child(div().font_medium().flex_none().child(name))
        .child(div().w(56).flex_none().font_semibold().text_size(16).child(value))
        .child(div().min_w(0).truncate().text_color(t.dim).tooltip(detail).child(detail)))
      .child(sparkline(t, name, colour, values))
      .child(h_flex().h(18).items_center().text_size(LABEL)
        .child(reading("Pressure", pressureText, pressureTip)));
    return panel(t).text_color(t.foreground)
      .child(h_flex().h(26).px(10).gap(8).items_center().bg(tint(t.foreground, 0.045)).whitespace_nowrap()
        .child(div().font_medium().flex_none().child("Proxmox"))
        .child(div().flex_1().min_w(0).truncate().text_color(this.host.state === "failed" || age > 30 ? t.blocked : t.dim).tooltip(status).child(status))
        .child(div().max_w("45%").truncate().text_color(this.history.state === "failed" ? t.blocked : t.dim).tooltip(history).child(history)))
      .child(h_flex().min_w(0).items_start()
        .child(metric("CPU", percent(host?.cpuPct), Number.isFinite(host?.cores) ? `${host.cores} cores` : "", t.ansi4,
          bins.map(point => point?.cpuPct), percent(pressure?.["cpu.some"], 2), "Time at least one task was waiting for CPU"))
        .child(div().w(1).h(71).flex_none().bg(t.border))
        .child(metric("RAM", percent(ratio(host?.ramBytes, host?.ramLimitBytes)), host ? `${gib(host.ramBytes)} / ${gib(host.ramLimitBytes)}` : "", t.accent,
          bins.map(point => ratio(point?.ramBytes, point?.ramLimitBytes)), `${percent(pressure?.["memory.some"], 2)} / ${percent(pressure?.["memory.full"], 2)}`,
          "Time some / all tasks were stalled waiting for memory")))
      .child(h_flex().h(24).px(10).gap(12).items_center().border_t(1).border_color(t.border).whitespace_nowrap().text_size(LABEL)
        .child(reading("Swap", gib(host?.swapBytes), `Capacity ${gib(host?.swapLimitBytes)}`))
        .child(reading("Load", Number.isFinite(host?.loadAvg1) ? host.loadAvg1.toFixed(2) : "—"))
        .child(reading("CPU temp", Number.isFinite(host?.cpuTempC) ? `${host.cpuTempC.toFixed(0)} °C` : "—"))
        .child(reading("I/O wait", percent(host?.ioWaitPct)))
        .child(reading("I/O pressure", percent(pressure?.["io.some"], 2), "Time at least one task was waiting for I/O")));
  }

  render(t, wide) {
    const proxmox = this.proxmox(t);
    const machines = this.machines(t);
    const content = wide ? h_flex().min_w(0).gap(10).flex_none().items_start()
      .child(column().child(proxmox))
      .child(machines.w("38%").min_w(420).max_w(620).flex_none())
      : v_flex().min_w(0).flex_none().gap(8).child(proxmox).child(machines);
    return v_flex().id("fleet-resources").flex_1().min_h(0).min_w(0).px(8).pb(6).text_size(SMALL)
      .overflow_y_scrollbar().mode("hover").child(content);
  }
}
