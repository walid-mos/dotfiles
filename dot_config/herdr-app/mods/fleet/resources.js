// The Resources tab of the bottom panel: the machines (Proxmox, read from Ops, and the computers Herdr reaches) with
// an hour of CPU and memory, then the Pots with their context, CPU and memory.
import { PathBuilder, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec } from "herdr";
import * as metrics from "./metrics.js";
import { clock } from "./model.js";
import { model, setView, timelineShown, visible } from "./store.js";
import { LABEL, MICRO, SMALL, TEXT, icon, tint } from "./ui.js";

const OPS_SERIES = "https://ops.tail4df91e.ts.net/api/series/node/pve";
// Every two seconds while the tab shows; every fifteen otherwise, so the hour keeps filling.
const SHOWN_MS = 2000, HIDDEN_MS = 15000;
const HOUR = 3600, BINS = 60;
// After this long without a Proxmox point, the whole hour is read again rather than continued.
const GAP = 120;
// Chart heights: a full card's, a compact card's, a Pot row's.
const CHART = 36, SHORT = 26, MINI = 18;

const finite = Number.isFinite;
const pct = v => !finite(v) ? "—" : `${v < 10 ? v.toFixed(1) : v.toFixed(0)}%`;
const gib = mib => finite(mib) ? (mib / 1024).toFixed(1) : "—";
const ratio = (used, total) => finite(used) && finite(total) && total > 0 ? used / total * 100 : null;
const rate = bps => !finite(bps) ? "—" : bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} MB/s` : `${(bps / 1e3).toFixed(0)} kB/s`;
const tokens = n => `${Math.round(n / 1000)}k`;
const uptime = s => !finite(s) ? "—" : s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor(s % 86400 / 3600)} h` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;

/** Proxmox's latest reading, with every field Ops keeps. */
async function opsLatest() {
  const got = await exec("curl", ["--fail", "--silent", "--show-error", "--max-time", "8", `${OPS_SERIES}?limit=1`], { timeout: 10000 });
  if (got.code !== 0) throw new Error(got.stderr.trim() || `curl exited ${got.code}`);
  const point = JSON.parse(got.stdout).points?.[0];
  if (!finite(point?.ts)) throw new Error("Ops returned no timestamped Proxmox reading");
  return point;
}

/**
 * Proxmox's last hour as { ts, cpu, mem } points. Ops sends every field of 1800 points (750 kB), more than a mod may
 * parse in one go: jq keeps the three the charts draw.
 */
async function opsHour() {
  const keep = "[.points[] | [.ts, .cpuPct, (if (.ramLimitBytes // 0) > 0 then .ramBytes / .ramLimitBytes * 100 else null end)]]";
  const got = await exec("bash", ["-c", `set -o pipefail; curl --fail --silent --show-error --max-time 10 '${OPS_SERIES}?limit=1800' | /usr/bin/jq -c '${keep}'`], { timeout: 15000 });
  if (got.code !== 0) throw new Error(got.stderr.trim() || `reading the hour exited ${got.code}`);
  const rows = JSON.parse(got.stdout);
  if (!Array.isArray(rows) || !rows.length) throw new Error("Ops returned no Proxmox history");
  return rows.map(([ts, cpu, mem]) => ({ ts, cpu, mem }));
}

/** Average and peak of a field over the points. */
function summary(points, field) {
  const values = points.map(p => p[field]).filter(finite);
  return values.length ? { avg: values.reduce((a, b) => a + b, 0) / values.length, peak: Math.max(...values) } : null;
}

/** The hour ending now in `count` bins: { cpu: {avg, peak}, mem: {avg, peak} } or null for a bin with no point. */
function binsOf(points, end, count = BINS) {
  const start = end - HOUR, width = HOUR / count;
  const groups = Array.from({ length: count }, () => []);
  for (const p of points) {
    const i = Math.floor((p.ts - start) / width);
    if (i >= 0 && i < count) groups[i].push(p);
  }
  return groups.map(group => group.length ? { cpu: summary(group, "cpu"), mem: summary(group, "mem") } : null);
}

const EMPTY = Array(BINS).fill(null);
const at = share => `${Math.round(share * 10000) / 100}%`;

/** A step area of one value per bin as a single painted path: a few elements a chart rather than one a bar. */
function area(bins, field, key, colour) {
  const n = bins.length;
  const y = bin => { const v = bin?.[field]?.[key]; return finite(v) ? 1 - Math.max(0, Math.min(100, v)) / 100 : 1; };
  if (!bins.some(bin => finite(bin?.[field]?.[key]))) return null;
  const points = [["0%", "100%"]];
  bins.forEach((bin, i) => points.push([at(i / n), at(y(bin))], [at((i + 1) / n), at(y(bin))]));
  points.push(["100%", "100%"]);
  return globalThis.window.paint_path(PathBuilder.fill().add_polygon(points, true).build(), colour).absolute().top(0).left(0).size_full();
}

/**
 * A minute per step: the minute's average, solid, over its peak, faint. `grid`: the 50 % and 100 % lines with their
 * labels and the peak, for a full chart; a mini chart has only the average. `labels`: false leaves the lines unlabelled,
 * for a chart too short to hold them.
 */
function chart(t, id, bins, field, colour, height, grid, labels = grid) {
  const line = top => div().absolute().left(0).right(0).top(top).h(1).bg(tint(t.foreground, 0.08));
  const plot = div().id(`${id}-plot`).relative().flex_1().min_w(0).h(height).border_b(1).border_color(t.border)
    .when(grid, el => el.tooltip("A step a minute: solid is the minute's average, faint is its peak"))
    .when(grid, el => el.child(line(0)).child(line(Math.round(height / 2))))
    .children([grid ? area(bins, field, "peak", tint(colour, 0.3)) : null, area(bins, field, "avg", colour)].filter(Boolean));
  if (!labels) return plot;
  return h_flex().h(height).min_w(0).gap(6)
    .child(plot)
    .child(div().relative().w(28).h(height).flex_none().text_size(MICRO).text_color(t.dim)
      .child(div().absolute().top(-6).child("100%"))
      .child(div().absolute().top(Math.round(height / 2) - 6).child("50%")));
}

const swatch = colour => div().size(8).flex_none().rounded(2).bg(colour);

export class Resources {
  constructor(cx, live, active) {
    this.active = active;
    // key ("pve" or a machine's name) -> { points: [{ ts, cpu, mem }], latest, at, why }
    this.series = new Map();
    this.ticks = new Map();
    this.busy = new Set();
    this.round = 0;
    if (live) cx.timer.every(SHOWN_MS, cx => {
      const shown = this.active() && timelineShown() && visible();
      if (shown || Date.now() - this.round >= HIDDEN_MS) this.sample(cx);
    });
  }

  record(key, edit) {
    const entry = this.series.get(key) ?? { points: [], latest: null, at: null, why: null };
    edit(entry);
    // What a render draws is worked out here, once a reading, so that drawing stays cheap.
    entry.end = Date.now() / 1000;
    entry.points = entry.points.filter(p => p.ts >= entry.end - HOUR);
    entry.bins = binsOf(entry.points, entry.end);
    entry.hour = { cpu: summary(entry.points, "cpu"), mem: summary(entry.points, "mem") };
    this.series.set(key, entry);
  }

  /** Asks every machine and Ops now. */
  sample(cx) {
    this.round = Date.now();
    for (const lane of model().lanes) {
      if (lane.down || this.busy.has(lane.name)) continue;
      this.busy.add(lane.name);
      cx.spawn(async cx => {
        try {
          const got = await exec("sh", ["-c", metrics.SCRIPT], { on: lane.self ? null : lane.name, timeout: 8000 });
          if (got.code !== 0) throw new Error(`exited ${got.code}: ${(got.stderr || got.stdout).trim().split("\n")[0]}`);
          const v = metrics.parse(got.stdout);
          const cpu = v.cpu ?? metrics.cpuShare(this.ticks.get(lane.name), v.ticks);
          if (v.ticks) this.ticks.set(lane.name, v.ticks);
          const now = Date.now();
          this.record(lane.name, e => {
            e.latest = { ...v, cpu }; e.at = now; e.why = null;
            e.points.push({ ts: now / 1000, cpu, mem: ratio(v.used, v.total) });
          });
        } catch (error) {
          this.record(lane.name, e => { e.why = String(error?.message ?? error); });
        } finally {
          this.busy.delete(lane.name);
        }
        cx.notify();
      });
    }
    this.sampleOps(cx);
  }

  sampleOps(cx) {
    if (this.busy.has("pve")) return;
    this.busy.add("pve");
    const last = this.series.get("pve")?.points.at(-1)?.ts ?? 0;
    const whole = Date.now() / 1000 - last > GAP;
    cx.spawn(async cx => {
      try {
        const hour = whole ? await opsHour() : null;
        const latest = await opsLatest();
        const point = { ts: latest.ts, cpu: latest.cpuPct, mem: ratio(latest.ramBytes, latest.ramLimitBytes) };
        this.record("pve", e => {
          const points = hour ?? e.points;
          e.points = point.ts > (points.at(-1)?.ts ?? 0) ? [...points, point] : points;
          e.latest = latest; e.at = latest.ts * 1000; e.why = null;
        });
      } catch (error) {
        this.record("pve", e => { e.why = String(error?.message ?? error); });
      } finally {
        this.busy.delete("pve");
      }
      cx.notify();
    });
  }

  /** One metric of a machine: its name, value, detail, hour average and peak, and its chart. */
  metric(t, id, label, colour, value, detail, hour, bins, field, full) {
    const s = hour?.[field];
    return v_flex().min_w(0).gap(full ? 3 : 2)
      .child(h_flex().h(20).min_w(0).gap(7).items_center().whitespace_nowrap()
        .child(swatch(colour))
        .child(div().w(30).flex_none().text_color(t.muted).child(label))
        .child(div().w(50).flex_none().text_size(15).font_semibold().child(pct(value)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(detail))
        .child(div().flex_none().text_size(LABEL).text_color(t.dim)
          .tooltip(`Over the last hour: average ${pct(s?.avg)}, highest minute ${pct(s?.peak)}`)
          .child(s ? `avg ${pct(s.avg)} · peak ${pct(s.peak)}` : "")))
      .child(full ? chart(t, id, bins, field, colour, CHART, true) : chart(t, id, bins, field, colour, SHORT, true, false));
  }

  /** A machine as a card: who it is, how fresh, CPU and memory over the hour, then its other figures. */
  /**
   * `full`: the hour's time axis and every figure under the charts; compact keeps the charts, with the figures that
   * matter most (`brief`: [cpu, memory] text added to each detail) in place of the rows under them.
   */
  card(t, full, { key, glyph, name, sub, cpuDetail, memDetail, mem, footer, brief, down, onClick }) {
    const entry = this.series.get(key);
    const end = entry?.end ?? Date.now() / 1000;
    const points = entry?.points ?? [];
    const bins = entry?.bins ?? EMPTY;
    const age = entry?.at ? Math.max(0, Math.round((Date.now() - entry.at) / 1000)) : null;
    const since = points[0]?.ts;
    const status = down ? [down, t.blocked, down]
      : entry?.why ? ["No reading", t.blocked, entry.why]
      : age === null ? ["Reading…", t.dim, null]
      : [`${age > 30 ? "stale · " : ""}${age} s ago${since && end - since < HOUR - 300 ? ` · since ${clock(since * 1000)}` : ""}`,
        age > 30 ? t.working : t.dim, since ? `History kept since ${clock(since * 1000)}` : null];
    const v = down ? null : entry?.latest;
    const extra = !full && v && brief ? brief(v) : [null, null];
    const detail = (text, more) => [text, more].filter(Boolean).join(" · ");
    return v_flex().id(`resource-${key}`).flex_1().flex_basis(0).min_w(320).p(full ? 10 : 8).gap(full ? 6 : 4).rounded(8).border(1).border_color(t.border)
      .bg(tint(t.foreground, 0.025)).when(Boolean(down), el => el.opacity(0.55))
      .when(Boolean(onClick), el => el.hover(s => s.border_color(tint(t.foreground, 0.3))).on_click(onClick))
      .child(h_flex().h(22).min_w(0).gap(7).items_center().whitespace_nowrap()
        .child(icon(glyph, 14).text_color(t.muted))
        .child(div().flex_none().text_size(TEXT).font_medium().child(name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(sub))
        .child(div().flex_none().max_w(220).truncate().text_size(LABEL).text_color(status[1]).when(Boolean(status[2]), el => el.tooltip(status[2])).child(status[0])))
      .child(this.metric(t, `${key}-cpu`, "CPU", t.ansi4, v ? v.cpu ?? v.cpuPct : null, v ? detail(cpuDetail(v), extra[0]) : "", entry?.hour, bins, "cpu", full))
      .child(this.metric(t, `${key}-mem`, "RAM", t.accent, v ? mem(v) : null, v ? detail(memDetail(v), extra[1]) : "", entry?.hour, bins, "mem", full))
      .when(full, el => el.child(h_flex().h(14).min_w(0).pr(34).justify_between().text_size(MICRO).text_color(t.dim)
        .child(clock((end - HOUR) * 1000)).child(clock((end - HOUR / 2) * 1000)).child("now")))
      .children(!full ? [] : footer(v).map(stats => h_flex().h(18).min_w(0).gap(14).items_center().overflow_hidden().whitespace_nowrap().text_size(LABEL)
        .children(stats.filter(Boolean).map(([label, value, tip, warn]) => h_flex().flex_none().gap(4).when(Boolean(tip), el => el.id(`${key}-${label}`).tooltip(tip))
          .child(div().text_color(t.dim).child(label)).child(div().text_color(warn ? t.working : t.muted).child(value))))));
  }

  machines(t, lanes, full) {
    const proxmox = this.card(t, full, {
      key: "pve", glyph: "server", name: "Proxmox", sub: `pve · from Ops${finite(this.series.get("pve")?.latest?.uptimeSec) ? ` · up ${uptime(this.series.get("pve").latest.uptimeSec)}` : ""}`,
      cpuDetail: v => `${v.cores} cores`, mem: v => ratio(v.ramBytes, v.ramLimitBytes),
      memDetail: v => `${gib(v.ramBytes / 1048576)} / ${gib(v.ramLimitBytes / 1048576)} GiB`,
      brief: v => [`pressure ${pct(v.pressurePct?.["cpu.some"])}`, `pressure ${pct(v.pressurePct?.["memory.some"])} · swap ${gib(v.swapBytes / 1048576)} GiB`],
      footer: v => {
        const p = v?.pressurePct ?? {};
        return [
          [["Pressure", "", null], ["CPU", pct(p["cpu.some"]), "Share of the last 10 s some task waited for CPU", p["cpu.some"] >= 25],
            ["RAM", `${pct(p["memory.some"])} / ${pct(p["memory.full"])}`, "Share of the last 10 s some / all tasks waited for memory", p["memory.some"] >= 5],
            ["I/O", pct(p["io.some"]), "Share of the last 10 s some task waited for disk", p["io.some"] >= 10]],
          [["Swap", `${gib(v?.swapBytes / 1048576)} / ${gib(v?.swapLimitBytes / 1048576)} GiB`],
            ["Load", finite(v?.loadAvg1) ? v.loadAvg1.toFixed(2) : "—"], ["Temp", finite(v?.cpuTempC) ? `${v.cpuTempC.toFixed(0)} °C` : "—", null, v?.cpuTempC >= 80],
            ["I/O wait", pct(v?.ioWaitPct)]],
          [["Disk", `↓ ${rate(v?.diskReadBps)}  ↑ ${rate(v?.diskWriteBps)}`], ["Net", `↓ ${rate(v?.netInBps)}  ↑ ${rate(v?.netOutBps)}`]],
        ];
      },
    });
    const computer = lane => this.card(t, full, {
      key: lane.name, glyph: "terminal", name: lane.name,
      sub: [lane.self ? "this computer" : lane.role, finite(this.series.get(lane.name)?.latest?.uptime) ? `up ${uptime(this.series.get(lane.name).latest.uptime)}` : null].filter(Boolean).join(" · "),
      down: lane.down ? (lane.down.since ? `unreachable since ${clock(lane.down.since)}` : "unreachable") : null,
      onClick: () => setView("agents"),
      cpuDetail: v => `${v.cores} cores · load ${v.load.toFixed(2)}`, mem: v => ratio(v.used, v.total),
      memDetail: v => `${gib(v.used)} / ${gib(v.total)} GiB`,
      brief: v => [null, finite(v.swapUsed) ? `swap ${gib(v.swapUsed)} GiB` : null],
      footer: v => [[["Swap", `${gib(v?.swapUsed)} / ${gib(v?.swapTotal)} GiB`, null, v && v.swapUsed / v.swapTotal >= 0.8],
        v?.compressed !== null && v?.compressed !== undefined ? ["Compressed", `${gib(v.compressed)} GiB`, "Memory macOS holds compressed"] : null,
        v?.pressure ? ["RAM pressure", pct(v.pressure.memory), "Share of the last 10 s some task waited for memory", v.pressure.memory >= 5] : null]],
    });
    return [proxmox, ...lanes.map(computer)];
  }

  pots(t, lanes, full) {
    const m = model();
    const head = (width, text) => div().w(width).flex_none().child(text);
    const row = () => h_flex().h(full ? 32 : 26).px(10).gap(12).min_w(0).items_center().whitespace_nowrap();
    const mini = (id, width, bins, field, colour, value, text, tip) => h_flex().w(width).flex_none().gap(8).items_center().id(id).when(Boolean(tip), el => el.tooltip(tip))
      .child(div().w(76).flex_none().child(chart(t, id, bins, field, colour, MINI, false)))
      .child(div().w(36).flex_none().font_medium().text_color(t.foreground).child(pct(value)))
      .when(Boolean(text), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(text)));
    return v_flex().min_w(0).rounded(8).border(1).border_color(t.border).overflow_hidden().bg(tint(t.foreground, 0.025))
      .child(row().h(26).text_size(LABEL).text_color(t.dim).bg(tint(t.foreground, 0.035))
        .child(div().flex_1().min_w(120).child("Pot"))
        .child(head(170, "Context")).child(head(128, "CPU · 1 h")).child(head(212, "RAM in the VM · 1 h")))
      .children(lanes.map(lane => {
        const entry = this.series.get(lane.name);
        const v = lane.down ? null : entry?.latest;
        const bins = entry?.bins ?? EMPTY;
        const context = m.data.machines[lane.name]?.context;
        const share = context?.window > 0 ? context.used / context.window : null;
        const compact = context?.compactAt && context.window ? context.compactAt / context.window : null;
        const near = share !== null && compact !== null && share >= compact * 0.85;
        const memTip = v ? `${v.used} of ${v.total} MiB used inside the VM (MemTotal − MemAvailable) · swap ${gib(v.swapUsed)} / ${gib(v.swapTotal)} GiB${v.pressure ? ` · memory pressure ${pct(v.pressure.memory)}` : ""}` : entry?.why ?? null;
        return row().id(`resource-pot-${lane.name}`).border_t(1).border_color(t.border).hover(s => s.bg(t.hover))
          .when(Boolean(lane.down), el => el.opacity(0.55)).on_click(() => setView(lane.name))
          .child(h_flex().id(`pot-name-${lane.name}`).flex_1().min_w(120).gap(7).items_center()
            .tooltip([lane.name, lane.role, entry?.why].filter(Boolean).join(" · "))
            .child(icon("bot", 14).flex_none().text_color(t.accent))
            .child(div().min_w(0).truncate().font_medium().child(lane.name))
            .when(Boolean(lane.down || entry?.why), el => el.child(div().flex_none().text_color(t.blocked)
              .child(lane.down ? "unreachable" : "no reading"))))
          .child(h_flex().id(`context-${lane.name}`).w(170).flex_none().gap(8).items_center()
            .when(share !== null, el => el.tooltip(`${context.used.toLocaleString()} of ${context.window.toLocaleString()} tokens${compact ? `, compacts at ${tokens(context.compactAt)} (${Math.round(compact * 100)}%)` : ""}`))
            .child(div().relative().w(76).h(6).flex_none().rounded(3).bg(tint(t.foreground, 0.12))
              .when(share !== null, el => el.child(div().absolute().left(0).top(0).bottom(0).w(`${Math.min(100, share * 100).toFixed(1)}%`).rounded(3).bg(near ? t.working : t.ansi4)))
              .when(compact !== null, el => el.child(div().absolute().left(`${(compact * 100).toFixed(1)}%`).top(-2).bottom(-2).w(1.5).bg(t.foreground))))
            .child(div().text_color(share === null ? t.dim : t.foreground).child(share === null ? "—" : `${tokens(context.used)} / ${tokens(context.window)}`)))
          .child(mini(`${lane.name}-cpu`, 128, bins, "cpu", t.ansi4, v?.cpu, "",
            v ? `${v.cores} vCPU · load ${v.load.toFixed(2)}${v.pressure ? ` · CPU pressure ${pct(v.pressure.cpu)}` : ""}` : null))
          .child(mini(`${lane.name}-mem`, 212, bins, "mem", t.accent, v ? ratio(v.used, v.total) : null, v ? `${gib(v.used)} / ${gib(v.total)} GiB` : "", memTip));
      }));
  }

  render(t, wide, full) {
    const { lanes } = model();
    const computers = lanes.filter(l => !l.pots).sort((a, b) => Number(b.self) - Number(a.self));
    const pots = lanes.filter(l => l.pots);
    const title = (text, count) => h_flex().h(22).gap(6).items_center().text_size(LABEL)
      .child(div().font_medium().text_color(t.muted).child(text)).child(div().text_color(t.dim).child(String(count)));
    // Compact, the cards and the Pots' table speak for themselves: their section titles give the height to the charts.
    const machines = v_flex().min_w(0).gap(4).when(full, el => el.child(title("Machines", computers.length + 1)))
      .child(h_flex().min_w(0).gap(10).flex_wrap().items_stretch().children(this.machines(t, computers, full)));
    const potList = v_flex().min_w(0).gap(4).when(full, el => el.child(title("Pots", pots.length))).child(this.pots(t, pots, full));
    const content = wide ? h_flex().min_w(0).gap(14).items_start()
      .child(machines.flex_1()).child(potList.w(700).flex_none())
      : v_flex().min_w(0).gap(12).child(machines).child(potList);
    return v_flex().id("fleet-resources").flex_1().min_h(0).min_w(0).px(10).pb(10).text_size(SMALL).text_color(t.foreground)
      .overflow_y_scrollbar().mode("hover").child(content);
  }
}
