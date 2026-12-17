// The Resources tab of the bottom panel: the machines (Proxmox, read from Ops, and the computers Herdr reaches) with
// an hour of CPU and memory, then the Pots with their context, CPU and memory.
import { PathBuilder, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, setShared, shared } from "herdr";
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

// The panel lays itself out from its width (at zoom 1) so that nothing overflows: the Pots' table takes the widest of
// its sizes that leaves each machine card room, beside the cards, or goes under them when no size does; each card then
// drops its figures as it narrows, leaving them in its lines' tooltips.
const GAP_CARD = 10, GAP_SIDE = 14, PAD = 20;
// Per size: the table's width and its columns (name's minimum, context, its bar, CPU, RAM, mini chart, gap), whether the
// context shows its tokens and the RAM its GiB. Each width is the sum of its columns, its gaps and its padding.
const POTS = {
  wide: { width: 700, name: 120, context: 170, bar: 76, tokens: true, cpu: 128, ram: 212, chart: 76, gib: true, gap: 12 },
  medium: { width: 560, name: 110, context: 150, bar: 56, tokens: true, cpu: 110, ram: 110, chart: 60, gib: false, gap: 10 },
  narrow: { width: 330, name: 90, context: 64, bar: 64, tokens: false, cpu: 44, ram: 44, chart: 0, gib: false, gap: 10 },
};
// The narrowest card each Pots size accepts beside the cards.
const CARD_BESIDE = { wide: 280, medium: 250, narrow: 210 };

/** Where the Pots go and how wide each machine card is, for a panel `width` wide with `cards` cards. */
function layoutOf(width, cards, pots) {
  const room = Math.max(0, width - PAD);
  const card = avail => (avail - (cards - 1) * GAP_CARD) / cards;
  if (!pots) return { side: false, pots: "narrow", card: card(room) };
  for (const size of ["wide", "medium", "narrow"]) {
    const each = card(room - POTS[size].width - GAP_SIDE);
    if (each >= CARD_BESIDE[size]) return { side: true, pots: size, card: each };
  }
  const under = room >= POTS.wide.width ? "wide" : room >= POTS.medium.width ? "medium" : "narrow";
  return { side: false, pots: under, card: card(room) };
}

/** What a card `width` wide shows on its lines: the detail (cores, GiB, pressure) and the hour's average and peak. */
const fitOf = width => ({ detail: width >= 340, hour: width >= 230 });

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
    this.publish();
  }

  /**
   * Shares the latest readings as `fleet.resources` for the bottom bar, which draws them while the panel is hidden:
   * { machines: [{ name, cpu, mem }] (whole percents, null when unknown or older than a minute), pots: count }.
   * Written only when a rounded figure changes, since every write re-renders every copy of the mod.
   */
  publish() {
    const { lanes } = model();
    const computers = lanes.filter(l => !l.pots).sort((a, b) => Number(b.self) - Number(a.self));
    const now = Date.now();
    const machines = [["pve", "Proxmox"], ...computers.map(l => [l.name, l.name])].map(([key, name]) => {
      const e = this.series.get(key);
      const p = e && !e.why && e.at && now - e.at < 60000 ? e.points.at(-1) : null;
      const whole = n => Number.isFinite(n) ? Math.round(n) : null;
      return { name, cpu: whole(p?.cpu), mem: whole(p?.mem) };
    });
    const next = { machines, pots: lanes.filter(l => l.pots).length };
    if (JSON.stringify(next) !== JSON.stringify(shared("fleet.resources"))) setShared("fleet.resources", next);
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
  /** `fit`: what the card's width holds, from `fitOf`; what it drops stays in the line's tooltip. */
  metric(t, id, label, colour, value, detail, hour, bins, field, full, fit) {
    const s = hour?.[field];
    const hourText = s ? `avg ${pct(s.avg)} · peak ${pct(s.peak)}` : "";
    const tip = [detail, s ? `last hour: average ${pct(s.avg)}, highest minute ${pct(s.peak)}` : null].filter(Boolean).join(" · ");
    return v_flex().min_w(0).gap(full ? 3 : 2)
      .child(h_flex().id(`${id}-line`).h(20).min_w(0).gap(7).items_center().whitespace_nowrap().overflow_hidden()
        .when(Boolean(tip), el => el.tooltip(tip))
        .child(swatch(colour))
        .child(div().w(30).flex_none().text_color(t.muted).child(label))
        .child(div().w(50).flex_none().text_size(15).font_semibold().child(pct(value)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(fit.detail ? detail : ""))
        .when(fit.hour, el => el.child(div().flex_none().text_size(LABEL).text_color(t.dim).child(hourText))))
      .child(full ? chart(t, id, bins, field, colour, CHART, true) : chart(t, id, bins, field, colour, SHORT, true, false));
  }

  /** A machine as a card: who it is, how fresh, CPU and memory over the hour, then its other figures. */
  /**
   * `full`: the hour's time axis and every figure under the charts; compact keeps the charts, with the figures that
   * matter most (`brief`: [cpu, memory] text added to each detail) in place of the rows under them.
   */
  card(t, full, fit, { key, glyph, name, sub, cpuDetail, memDetail, mem, footer, brief, down, onClick }) {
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
    return v_flex().id(`resource-${key}`).flex_1().flex_basis(0).min_w(0).overflow_hidden().p(full ? 10 : 8).gap(full ? 6 : 4).rounded(8).border(1).border_color(t.border)
      .bg(tint(t.foreground, 0.025)).when(Boolean(down), el => el.opacity(0.55))
      .when(Boolean(onClick), el => el.hover(s => s.border_color(tint(t.foreground, 0.3))).on_click(onClick))
      .child(h_flex().h(22).min_w(0).gap(7).items_center().whitespace_nowrap().overflow_hidden()
        .child(icon(glyph, 14).flex_none().text_color(t.muted))
        .child(div().flex_shrink(1).min_w(40).truncate().text_size(TEXT).font_medium().child(name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(fit.detail ? sub : ""))
        .child(div().flex_shrink_0().max_w(fit.detail ? 220 : 90).truncate().text_size(LABEL).text_color(status[1]).when(Boolean(status[2]), el => el.tooltip(status[2])).child(status[0])))
      .child(this.metric(t, `${key}-cpu`, "CPU", t.ansi4, v ? v.cpu ?? v.cpuPct : null, v ? detail(cpuDetail(v), extra[0]) : "", entry?.hour, bins, "cpu", full, fit))
      .child(this.metric(t, `${key}-mem`, "RAM", t.accent, v ? mem(v) : null, v ? detail(memDetail(v), extra[1]) : "", entry?.hour, bins, "mem", full, fit))
      .when(full, el => el.child(h_flex().h(14).min_w(0).pr(34).justify_between().text_size(MICRO).text_color(t.dim)
        .child(clock((end - HOUR) * 1000)).child(clock((end - HOUR / 2) * 1000)).child("now")))
      .children(!full ? [] : footer(v).map(stats => h_flex().h(18).min_w(0).gap(14).items_center().overflow_hidden().whitespace_nowrap().text_size(LABEL)
        .children(stats.filter(Boolean).map(([label, value, tip, warn]) => h_flex().flex_none().gap(4).when(Boolean(tip), el => el.id(`${key}-${label}`).tooltip(tip))
          .child(div().text_color(t.dim).child(label)).child(div().text_color(warn ? t.working : t.muted).child(value))))));
  }

  machines(t, lanes, full, fit) {
    const proxmox = this.card(t, full, fit, {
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
    const computer = lane => this.card(t, full, fit, {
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

  /** `size`: a key of POTS, the table's columns for the width it gets. */
  pots(t, lanes, full, size) {
    const m = model();
    const cols = POTS[size];
    const head = (width, text) => div().w(width).flex_none().truncate().child(text);
    const row = () => h_flex().h(full ? 32 : 26).px(10).gap(cols.gap).min_w(0).items_center().whitespace_nowrap().overflow_hidden();
    const mini = (id, width, bins, field, colour, value, text, tip) => h_flex().w(width).flex_none().gap(8).items_center().id(id).when(Boolean(tip), el => el.tooltip(tip))
      .when(cols.chart > 0, el => el.child(div().w(cols.chart).flex_none().child(chart(t, id, bins, field, colour, MINI, false))))
      .child(div().w(36).flex_none().font_medium().text_color(t.foreground).child(pct(value)))
      .when(Boolean(text) && cols.gib, el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(text)));
    return v_flex().min_w(0).rounded(8).border(1).border_color(t.border).overflow_hidden().bg(tint(t.foreground, 0.025))
      .child(row().h(26).text_size(LABEL).text_color(t.dim).bg(tint(t.foreground, 0.035))
        .child(div().flex_1().min_w(cols.name).child("Pot"))
        .child(head(cols.context, "Context")).child(head(cols.cpu, cols.chart ? "CPU · 1 h" : "CPU"))
        .child(head(cols.ram, cols.gib ? "RAM in the VM · 1 h" : cols.chart ? "RAM (VM) · 1 h" : "RAM")))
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
          .child(h_flex().id(`pot-name-${lane.name}`).flex_1().min_w(cols.name).gap(7).items_center()
            .tooltip([lane.name, lane.role, entry?.why].filter(Boolean).join(" · "))
            .child(icon("bot", 14).flex_none().text_color(t.accent))
            .child(div().min_w(0).truncate().font_medium().child(lane.name))
            .when(Boolean(lane.down || entry?.why), el => el.child(div().flex_none().text_color(t.blocked)
              .child(lane.down ? "unreachable" : "no reading"))))
          .child(h_flex().id(`context-${lane.name}`).w(cols.context).flex_none().gap(8).items_center()
            .when(share !== null, el => el.tooltip(`${context.used.toLocaleString()} of ${context.window.toLocaleString()} tokens${compact ? `, compacts at ${tokens(context.compactAt)} (${Math.round(compact * 100)}%)` : ""}`))
            .child(div().relative().w(cols.bar).h(6).flex_none().rounded(3).bg(tint(t.foreground, 0.12))
              .when(share !== null, el => el.child(div().absolute().left(0).top(0).bottom(0).w(`${Math.min(100, share * 100).toFixed(1)}%`).rounded(3).bg(near ? t.working : t.ansi4)))
              .when(compact !== null, el => el.child(div().absolute().left(`${(compact * 100).toFixed(1)}%`).top(-2).bottom(-2).w(1.5).bg(t.foreground))))
            .when(cols.tokens, el => el.child(div().min_w(0).truncate().text_color(share === null ? t.dim : t.foreground).child(share === null ? "—" : `${tokens(context.used)} / ${tokens(context.window)}`))))
          .child(mini(`${lane.name}-cpu`, cols.cpu, bins, "cpu", t.ansi4, v?.cpu, "",
            v ? `${v.cores} vCPU · load ${v.load.toFixed(2)}${v.pressure ? ` · CPU pressure ${pct(v.pressure.cpu)}` : ""}` : null))
          .child(mini(`${lane.name}-mem`, cols.ram, bins, "mem", t.accent, v ? ratio(v.used, v.total) : null, v ? `${gib(v.used)} / ${gib(v.total)} GiB` : "", memTip));
      }));
  }

  /** `width`: the panel's width at zoom 1. */
  render(t, width, full) {
    const { lanes } = model();
    const computers = lanes.filter(l => !l.pots).sort((a, b) => Number(b.self) - Number(a.self));
    const pots = lanes.filter(l => l.pots);
    const title = (text, count) => h_flex().h(22).gap(6).items_center().text_size(LABEL)
      .child(div().font_medium().text_color(t.muted).child(text)).child(div().text_color(t.dim).child(String(count)));
    // Compact, the cards and the Pots' table speak for themselves: their section titles give the height to the charts.
    const plan = layoutOf(width, computers.length + 1, pots.length > 0);
    const machines = v_flex().min_w(0).gap(4).when(full, el => el.child(title("Machines", computers.length + 1)))
      .child(h_flex().min_w(0).gap(GAP_CARD).items_stretch().children(this.machines(t, computers, full, fitOf(plan.card))));
    const potList = v_flex().min_w(0).gap(4).when(full, el => el.child(title("Pots", pots.length))).child(this.pots(t, pots, full, plan.pots));
    const content = !pots.length ? machines
      : plan.side ? h_flex().min_w(0).gap(GAP_SIDE).items_start()
        .child(machines.flex_1()).child(potList.w(POTS[plan.pots].width).flex_none())
      : v_flex().min_w(0).gap(12).child(machines).child(potList);
    return v_flex().id("fleet-resources").flex_1().min_h(0).min_w(0).px(10).pb(10).text_size(SMALL).text_color(t.foreground)
      .overflow_y_scrollbar().mode("hover").child(content);
  }
}
