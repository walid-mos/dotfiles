// Subscription usage: a chip for the bar (`props.chip`) and the dropdown it opens.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, props, openOverlay, closeOverlay, run, window, checking } from "herdr";
import { POLL_MS, incoScript, refresh, snapshot, providers, windowsOf, usedOf, counted, peak, budgetUsed } from "./data.js";

const WIDTH = 384, PAD = 10, CARD_PAD = 12;
const BAR = WIDTH - 2 * PAD - 2 * CARD_PAD;
const MAX_HEIGHT = 720;
const ICONS = { claude: "icons/claude.svg", codex: "icons/codex.svg", gemini: "icons/gemini.svg", antigravity: "icons/antigravity.svg" };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const two = (n) => String(n).padStart(2, "0");
const pct = (n) => `${Math.round(n)}%`;
const money = (n) => `$${n.toFixed(2)}`;
// Jev costs fractions of a cent a call: two decimals would show nothing.
const fine = (n) => n < 1 ? `$${n.toFixed(3)}` : money(n);
const count = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);
const title = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;

function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return "under a minute";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return h % 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${Math.floor(h / 24)}d`;
}
function clock(ms) {
  const d = new Date(ms), now = new Date();
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === now.toDateString() ? time : `${DAYS[d.getDay()]} ${time}`;
}
/** "in 2h 14m" and "Tue 18:00" for an RFC 3339 time, or null when it is absent or unreadable. */
function reset(at) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  return ms <= Date.now() ? { left: "resetting now", at: clock(ms) } : { left: `resets in ${span(ms - Date.now())}`, at: clock(ms) };
}
/** "19 Dec" for an RFC 3339 time, or null. */
function day(at) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
const ago = (ms) => Date.now() - ms < 60000 ? "just now" : `${span(Date.now() - ms)} ago`;

/** Green until 70%, amber until 90%, red beyond: the theme's own terminal colours. */
const tone = (t, used) => used >= 90 ? t.ansi1 : used >= 70 ? t.ansi3 : t.ansi2;

function mark(t, id, size) {
  const icon = ICONS[id.toLowerCase()];
  if (icon) return image(icon).size(size).flex_none();
  return div().size(size).flex_none().flex().items_center().justify_center().rounded(4).bg(t.raised)
    .text_size(size * 0.62).font_semibold().text_color(t.muted).child(id[0]?.toUpperCase() ?? "?");
}

/** Rows a snapshot draws, to size the dropdown before it opens. */
function height(snap) {
  if (!snap) return 300;
  let h = 46 + PAD;
  const card = (rows) => { h += 2 * CARD_PAD + 2 + 20 + rows + 8; };
  if (snap.quotas.state === "failed") card(70);
  else for (const g of providers(snap.quotas.entries)) {
    let rows = 0;
    for (const a of g.accounts) {
      rows += (g.accounts.length > 1 ? 30 : 0) + (a.balance ? 30 : 0) + (a.until ? 30 : 0) + (a.resets?.count > 0 ? 30 : 0) + (a.error ? 50 : 0) + (a.lastServedAt || a.readAt ? 27 : 0);
      for (const w of windowsOf(a)) rows += counted(w) ? 62 : 30;
    }
    card(rows);
  }
  if (snap.agy?.state === "ready") card(snap.agy.entry.windows.reduce((rows, w) => rows + (w.resetsAt ? 62 : 44), 27));
  else if (snap.agy) card(70);
  if (snap.limit.state === "failed") card(70);
  else for (const _ of snap.limit.limits) card(62 + 27);
  if (snap.inco?.state === "ready") card(40 + 12 + 84 + snap.inco.days.at(-1).models.length * 24 + 12 + 96 + 44);
  else if (snap.inco) card(60);
  if (snap.jev?.state === "ready") card(130);
  else if (snap.jev) card(60);
  return Math.min(MAX_HEIGHT, h);
}

class Chip extends View {
  init(_props, cx) {
    if (checking()) return;
    refresh();
    cx.timer.every(POLL_MS, () => { if (window()?.visible !== false) refresh(); });
  }
  render() {
    const t = theme(), snap = snapshot();
    const items = [];
    const item = (lead, used) => h_flex().gap(5).items_center().flex_none().child(lead)
      .child(div().text_color(used >= 70 ? tone(t, used) : t.muted).child(pct(used)));
    if (snap?.quotas.state === "ready") for (const g of providers(snap.quotas.entries)) {
      const used = peak(g);
      if (used !== null) items.push(item(mark(t, g.id, 13), used));
    }
    if (snap?.agy?.state === "ready") items.push(item(mark(t, "antigravity", 13), peak(providers([snap.agy.entry])[0])));
    if (snap?.limit.state === "ready") for (const l of snap.limit.limits) {
      const used = budgetUsed(l);
      if (used !== null) items.push(item(div().text_color(t.dim).child("key"), used));
    }
    if (snap?.inco?.state === "ready") items.push(h_flex().gap(5).items_center().flex_none().child(mark(t, "inco", 13)).child(money(snap.inco.balance)));
    const broken = snap && [snap.quotas, snap.limit, snap.inco, snap.agy, snap.jev].some((r) => r && r.state !== "ready");
    return h_flex().size_full().pr(10).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().id("usage-chip").h(26).px(8).gap(11).items_center().rounded(6).text_size(11.8).text_color(t.muted)
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => openOverlay({ mod: "usage", kind: "popup", width: WIDTH, height: height(snapshot()) }))
        .when(!snap, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.dim).spin(900)))
        .children(items)
        .when(Boolean(snap) && items.length === 0, (el) => el.child("Usage"))
        .when(Boolean(broken), (el) => el.child(div().size(6).rounded(3).flex_none().bg(t.ansi3)))
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).flex_none().text_color(t.dim)));
  }
}

class Dropdown extends View {
  init(_props, cx) {
    if (checking()) return;
    this.busy = false;
    const snap = snapshot();
    if (!snap || Date.now() - snap.at > 15000) this.reload(cx);
    // The countdowns move by the minute.
    cx.timer.every(30000, (cx) => cx.notify());
  }
  reload(cx, fresh = false) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => { await refresh({ fresh }); this.busy = false; cx.notify(); });
  }

  bar(t, used) {
    const fill = Math.max(used > 0 ? 3 : 0, Math.min(BAR, (BAR * used) / 100));
    return div().w(BAR).h(5).rounded(3).bg(t.raised).child(div().w(fill).h(5).rounded(3).bg(tone(t, used)));
  }
  meter(t, name, used, detail, at) {
    const r = reset(at);
    return v_flex().gap(5)
      .child(h_flex().items_center().gap(8)
        .child(div().text_color(t.foreground).child(name))
        .child(div().flex_1())
        .when(Boolean(detail), (el) => el.child(div().text_size(11).text_color(t.dim).child(detail)))
        .child(div().w(38).flex_none().flex().justify_end().font_semibold().text_color(used >= 70 ? tone(t, used) : t.foreground).child(pct(used))))
      .child(this.bar(t, used))
      .when(at !== undefined, (el) => el.child(h_flex().text_size(11).text_color(t.dim)
        .child(r ? r.left : "no reset time given").child(div().flex_1()).child(r ? r.at : "")));
  }
  plain(t, name, value) {
    return h_flex().items_center().gap(8).child(div().text_color(t.foreground).child(name)).child(div().flex_1()).child(div().text_color(t.dim).child(value));
  }
  window(t, w) {
    const name = String(w.name ?? "Window");
    if (w.unlimited) return this.plain(t, name, "Unlimited");
    if (!counted(w)) return this.plain(t, name, String(w.display ?? w.balance ?? "not counted"));
    return this.meter(t, name, usedOf(w), w.display, w.resetsAt);
  }
  account(t, a, several) {
    const read = a.asOf ?? a.readAt, served = Date.parse(a.lastServedAt);
    return v_flex().gap(10)
      .when(several, (el) => el.child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(String(a.user ?? "account")))
        .when(Boolean(a.plan), (el) => el.child(this.pill(t, a.plan)))))
      .children(windowsOf(a).map((w) => this.window(t, w)))
      .when(Boolean(a.balance), (el) => el.child(h_flex().items_center().child(div().text_color(t.foreground).child("Balance")).child(div().flex_1()).child(div().font_semibold().text_color(t.foreground).child(String(a.balance)))))
      .when(Boolean(day(a.until)), (el) => el.child(this.plain(t, "Plan runs until", day(a.until))))
      .when(a.resets?.count > 0, (el) => el.child(this.plain(t, `${a.resets.count} limit ${a.resets.count === 1 ? "reset" : "resets"} in hand`, day(a.resets.until) ? `first expires ${day(a.resets.until)}` : "")))
      .when(Boolean(a.error), (el) => el.child(div().w(BAR).text_size(11.5).text_color(t.ansi1).child(String(a.error))))
      .when(Number.isFinite(served) || Boolean(read), (el) => el.child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
        .when(a.last === true, (el) => el.child(div().size(6).rounded(3).flex_none().bg(t.accent)))
        .when(Number.isFinite(served), (el) => el.child(`${a.last === true ? "answering now · " : ""}last served ${ago(served)}`))
        .child(div().flex_1())
        .when(Boolean(read) && Number.isFinite(Date.parse(read)), (el) => el.child(`read ${ago(Date.parse(read))}`))));
  }
  pill(t, text) {
    return div().px(6).h(17).flex().items_center().flex_none().rounded(5).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(text));
  }
  card(t, id, head, body) {
    return v_flex().id(id).flex_none().p(CARD_PAD).gap(11).rounded(10).bg(t.surface).border(1).border_color(t.border)
      .child(h_flex().h(20).gap(8).items_center().children(head)).children(body);
  }
  provider(t, g) {
    const one = g.accounts.length === 1 ? g.accounts[0] : null;
    const head = [mark(t, g.id, 16), div().font_semibold().text_color(t.foreground).child(title(String(g.name)))];
    if (one?.plan) head.push(this.pill(t, one.plan));
    head.push(div().flex_1());
    head.push(div().max_w(170).truncate().text_size(11).text_color(t.dim).child(one ? String(one.user ?? "") : `${g.accounts.length} accounts`));
    return this.card(t, `p-${g.id}`, head, g.accounts.map((a) => this.account(t, a, !one)));
  }
  budget(t, l, i) {
    const used = budgetUsed(l);
    const scope = Array.isArray(l.models) && l.models.length ? l.models.join(", ") : "every model";
    const head = [mark(t, "key", 16), div().font_semibold().text_color(t.foreground).child("Gateway key"), this.pill(t, scope), div().flex_1(),
      div().text_size(11).text_color(t.dim).child("this machine")];
    const stats = [typeof l.calls === "number" ? `${count(l.calls)} calls` : null, typeof l.tokens === "number" ? `${count(l.tokens)} tokens` : null,
      typeof l.costLeft === "number" ? `${money(l.costLeft)} left` : null].filter(Boolean).join("  ·  ");
    const body = [];
    if (used !== null) body.push(this.meter(t, `${title(String(l.period ?? "period"))} budget`, used, `${money(l.cost)} / ${money(l.costLimit)}`, l.reset));
    if (stats) body.push(div().text_size(11).text_color(t.dim).child(stats));
    return this.card(t, `b-${i}`, head, body);
  }
  stat(t, label, value, before) {
    return v_flex().flex_1().min_w(0).gap(3)
      .child(div().text_size(10.5).text_color(t.dim).child(label))
      .child(div().font_semibold().text_color(t.foreground).child(value))
      .child(div().text_size(10.5).text_color(t.dim).child(before));
  }
  /** One bar per day, today's in the accent colour, each under its spend. */
  week(t, days) {
    const top = Math.max(...days.map((d) => d.spend)), slot = BAR / days.length, H = 34;
    return h_flex().items_end().children(days.map((d, i) => {
      const today = i === days.length - 1;
      const bar = top > 0 ? Math.max(d.spend > 0 ? 2 : 0, (H * d.spend) / top) : 0;
      return v_flex().w(slot).flex_none().items_center().gap(3)
        .child(div().text_size(10).text_color(today ? t.foreground : t.dim).child(d.spend >= 100 ? `$${Math.round(d.spend)}` : d.spend > 0 ? `$${d.spend.toFixed(d.spend < 10 ? 2 : 1)}` : "–"))
        .child(div().h(H).flex().items_end().child(div().w(slot - 14).h(bar).rounded(2).bg(today ? t.accent : t.raised)))
        .child(div().text_size(10).text_color(today ? t.foreground : t.dim).child(DAYS[new Date(`${d.date}T00:00:00Z`).getUTCDay()]));
    }));
  }
  inco(t, r) {
    const head = [mark(t, "inco", 16), div().font_semibold().text_color(t.foreground).child("Inco"), this.pill(t, "prepaid credit"), div().flex_1(),
      div().text_size(11).text_color(t.dim).child(`read ${ago(r.at)}`)];
    const today = r.days.at(-1), before = r.days.at(-2), body = [];
    const total = r.days.reduce((sum, d) => sum + d.spend, 0), pace = total / r.days.length;
    const hit = (d) => d.input > 0 ? pct((d.cached / d.input) * 100) : "–";
    body.push(v_flex().gap(4)
      .child(h_flex().items_center().child(div().text_color(t.foreground).child("Credit left")).child(div().flex_1()).child(div().text_size(15).font_semibold().text_color(t.foreground).child(money(r.balance))))
      .when(pace > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(`about ${span((r.balance / pace) * 86_400_000)} at ${money(pace)} a day, the pace of the last ${r.days.length} days`))));
    body.push(div().h(1).bg(t.border));
    body.push(v_flex().gap(8)
      .child(h_flex().text_size(11).text_color(t.dim).child("Today").child(div().flex_1()).child("below each: yesterday"))
      .child(h_flex().gap(8)
        .child(this.stat(t, "Spend", money(today.spend), money(before.spend)))
        .child(this.stat(t, "Requests", count(today.requests), count(before.requests)))
        .child(this.stat(t, "Tokens", count(today.input + today.output), count(before.input + before.output)))
        .child(this.stat(t, "From cache", hit(today), hit(before)))));
    if (today.models.length) body.push(v_flex().gap(6).children(today.models.map((m) => h_flex().items_center().gap(8)
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(m.name))
      .child(div().text_size(11).text_color(t.dim).child(`${count(m.requests)} req`))
      .child(div().w(56).flex_none().flex().justify_end().text_color(t.foreground).child(money(m.spend))))));
    body.push(div().h(1).bg(t.border));
    body.push(v_flex().gap(8)
      .child(h_flex().text_size(11).text_color(t.dim).child(`Last ${r.days.length} days`).child(div().flex_1()).child(`${money(total)} in all`))
      .child(this.week(t, r.days)));
    body.push(div().text_size(10.5).text_color(t.dim).child(`Days are counted in UTC, as Inco bills them: today began at ${clock(Date.parse(`${today.date}T00:00:00Z`))}.`));
    return this.card(t, "inco", head, body);
  }
  jev(t, r) {
    const head = [mark(t, "jev", 16), div().font_semibold().text_color(t.foreground).child("Jev"), this.pill(t, "TypeSafe"), div().flex_1(),
      div().text_size(11).text_color(t.dim).child(`read ${ago(r.at)}`)];
    const row = (cells, tone) => h_flex().items_center().gap(8).text_color(tone)
      .child(div().flex_1().min_w(0).child(cells[0]))
      .children(cells.slice(1).map((c) => div().w(60).flex_none().flex().justify_end().child(c)));
    return this.card(t, "jev", head, [
      v_flex().gap(6)
        .child(row(["", "calls", "tokens", "cost"], t.dim).text_size(11))
        .children(r.spans.map((s) => row([s.name, count(s.calls), count(s.tokens), fine(s.cost)], t.foreground))),
      div().w(BAR).text_size(10.5).text_color(t.dim).child("Counted by magpie from the calls it sent to TypeSafe, every gateway key. Tokens are input tokens, the ones billed. TypeSafe shows no balance outside its console."),
    ]);
  }
  signedOut(t) {
    return this.card(t, "inco-out", [mark(t, "inco", 16), div().font_semibold().text_color(t.foreground).child("Inco"), div().flex_1(),
      div().id("inco-sign-in").h(22).px(9).flex().items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(11.5)
        .on_click(() => { closeOverlay(props().overlay); run("tab.new", { name: "Inco sign-in", argv: ["node", incoScript(), "login"] }); })
        .child("Sign in")],
      [div().w(BAR).text_size(11.5).text_color(t.muted).child("No console session is kept. Signing in opens a tab that asks for the code Inco emails.")]);
  }
  noVault(t, r) {
    return this.card(t, "inco-vault", [mark(t, "inco", 16), div().font_semibold().text_color(t.foreground).child("Inco"), div().flex_1(),
      div().id("infisical-log-in").h(22).px(9).flex().items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground).text_size(11.5)
        .on_click(() => { closeOverlay(props().overlay); run("tab.new", { name: "Infisical login", argv: r.login }); })
        .child("Log in")],
      [div().w(BAR).text_size(11.5).text_color(t.muted).child("The console session is shared through Infisical, and the Infisical CLI holds no session on this Mac. Logging in opens a tab that runs the Infisical login.")]);
  }
  failure(t, id, what, cause) {
    return this.card(t, id, [div().size(7).rounded(4).flex_none().bg(t.ansi3), div().font_semibold().text_color(t.foreground).child(what)],
      [div().w(BAR).text_size(11.5).text_color(t.muted).child(cause)]);
  }
  skeleton(t, i) {
    return v_flex().id(`s-${i}`).flex_none().h(104).rounded(10).bg(t.surface).border(1).border_color(t.border).p(CARD_PAD).gap(12)
      .loop("opacity", { from: 0.45, to: 1, period: 1300 })
      .child(div().w(120).h(12).rounded(4).bg(t.raised)).child(div().w(BAR).h(5).rounded(3).bg(t.raised)).child(div().w(180).h(9).rounded(4).bg(t.raised));
  }

  render(cx) {
    const t = theme(), snap = snapshot();
    const cards = [];
    if (!snap) cards.push(this.skeleton(t, 0), this.skeleton(t, 1));
    else {
      if (snap.quotas.state === "failed") cards.push(this.failure(t, "f-quotas", "Subscriptions not readable", snap.quotas.cause));
      else {
        const groups = providers(snap.quotas.entries);
        if (groups.length === 0) cards.push(this.failure(t, "f-empty", "No subscription", "magpie answered with no account."));
        cards.push(...groups.map((g) => this.provider(t, g)));
      }
      if (snap.agy?.state === "ready") cards.push(this.provider(t, providers([snap.agy.entry])[0]));
      else if (snap.agy?.state === "failed") cards.push(this.failure(t, "f-agy", "Antigravity not readable", snap.agy.cause));
      const inco = snap.inco;
      if (inco?.state === "ready") cards.push(this.inco(t, inco));
      else if (inco?.state === "signed-out") cards.push(this.signedOut(t));
      else if (inco?.state === "no-vault-session") cards.push(this.noVault(t, inco));
      else if (inco?.state === "failed") cards.push(this.failure(t, "f-inco", "Inco console not readable", inco.cause));
      if (snap.jev?.state === "ready") cards.push(this.jev(t, snap.jev));
      else if (snap.jev?.state === "failed") cards.push(this.failure(t, "f-jev", "Jev usage not readable", snap.jev.cause));
      if (snap.limit.state === "failed") cards.push(this.failure(t, "f-limit", "Gateway key not readable", snap.limit.cause));
      else cards.push(...snap.limit.limits.map((l, i) => this.budget(t, l, i)));
    }
    return v_flex().size_full().min_h(0).bg(t.popover).text_size(12.5)
      .child(h_flex().h(46).flex_none().pl(16).pr(10).gap(8).items_center()
        .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child("Usage"))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.busy ? "reading…" : snap ? `updated ${ago(snap.at)}` : ""))
        .child(div().id("usage-refresh").size(26).flex().items_center().justify_center().rounded(6).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.reload(cx, true))
          .child(this.busy ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : svg("mods/usage/refresh.svg").size(13))))
      .child(v_flex().id("usage-list").flex_1().min_h(0).px(PAD).pb(PAD).gap(8).overflow_y_scrollbar().children(cards));
  }
}

export default class Usage extends View {
  init(p, cx) {
    this.view = p?.chip ? new Chip() : new Dropdown();
    this.view.init(p, cx);
  }
  render(cx) { return this.view.render(cx); }
}
