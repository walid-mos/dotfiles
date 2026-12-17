// Parsers for what the Pots commands print: pots status, children, routine list, trace, context.
// Pure (no Herdr import). A line a parser does not recognise comes back under `unparsed`,
// so the views can show it as printed instead of dropping it.

const UNIT = { ms: 0.001, s: 1, min: 60, h: 3600, d: 86400 };

/** "29 min" -> 1740. Null when the text is not a duration. */
export function seconds(text) {
  const m = /^(\d+(?:\.\d+)?) (ms|s|min|h|d)$/.exec(String(text).trim());
  return m ? Number(m[1]) * UNIT[m[2]] : null;
}

/** "+0100" or "GMT+1" or "GMT+5:30" -> minutes east of UTC. Null when it is not an offset. */
export function offsetMinutes(text) {
  const m = /^(?:GMT|UTC)?([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(String(text).trim());
  if (!m) return /^(?:GMT|UTC)$/.test(String(text).trim()) ? 0 : null;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

const stamp = (y, mo, d, h, mi, s, offset) => Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) - offset * 60000;

export function parseStatus(text) {
  const out = { home: null, gateway: null, service: null, bots: [], unparsed: [] };
  for (const line of text.split("\n")) {
    if (!line.trim() || /^pages: /.test(line)) continue;
    let m;
    if ((m = /^home: (.*)$/.exec(line))) out.home = m[1].trim();
    else if ((m = /^gateway: (.*)$/.exec(line))) out.gateway = { running: /^running\b/.test(m[1]), text: m[1] };
    else if ((m = /^service: (.*)$/.exec(line))) out.service = m[1];
    else if ((m = /^(\S+): (.*), channels (.*)$/.exec(line))) {
      let rest = m[2], working = 0;
      const kids = /, (\d+) child(?:ren)? working$/.exec(rest);
      if (kids) { working = Number(kids[1]); rest = rest.slice(0, kids.index); }
      const parts = rest.split(", ");
      const state = parts.pop();
      const model = parts.length > 1 ? parts.pop() : "";
      out.bots.push({ name: m[1], role: parts.join(", "), model, state, working, channels: m[3].split(", ") });
    } else out.unparsed.push(line);
  }
  return out;
}

export function parseChildren(text) {
  const children = [], unparsed = [];
  let last = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const head = /^(c\d+) "(.*)": (.*)$/.exec(line);
    if (head) {
      last = { id: head[1], title: head[2], state: "other", age: null, ageText: "", channel: null, thinking: null, waits: false, extras: [], now: null, out: null, warn: null, notes: [] };
      for (const [i, part] of head[3].split(", ").entries()) {
        let m;
        if (i === 0 && part === "working") last.state = "working";
        else if (i === 0 && (m = /^(ended|stopped) (.+) ago$/.exec(part)) && seconds(m[2]) !== null) { last.state = m[1]; last.ageText = m[2]; last.age = seconds(m[2]); }
        else if (i === 0) { last.state = "other"; last.extras.push(part); }
        else if ((m = /^for (.+)$/.exec(part)) && seconds(m[1]) !== null) { last.ageText = m[1]; last.age = seconds(m[1]); }
        else if ((m = /^for (\S+:\S+)$/.exec(part))) last.channel = m[1];
        else if ((m = /^thinking (\S+)$/.exec(part))) last.thinking = m[1];
        else if (part === "waits for a message") last.waits = true;
        else last.extras.push(part);
      }
      children.push(last);
      continue;
    }
    if (last && /^\s+\S/.test(line)) {
      const detail = line.trim();
      let m;
      if ((m = /^In (\S+) for (.+?): (.*)$/.exec(detail))) last.now = { tool: m[1], age: m[2], text: m[3] };
      else if (detail === "Its model is answering.") last.now = { tool: "model", age: null, text: "its model is answering" };
      else if ((m = /^Last output (.+?) ago: (.*)$/.exec(detail))) last.out = { age: m[1], text: m[2] };
      else if (detail === "No output yet.") last.out = { age: null, text: detail };
      else if (/^Its model's last request failed/.test(detail)) last.warn = detail;
      else last.notes.push(detail);
      continue;
    }
    unparsed.push(line);
  }
  return { children, unparsed };
}

export function parseRoutines(text) {
  const routines = [], unparsed = [];
  let last = null;
  for (const line of text.split("\n")) {
    if (!line.trim() || /^Routines \(\d+\):$/.test(line) || /^No routines/.test(line)) continue;
    let m;
    if ((m = /^- (\S+): cron "([^"]*)", (.*)$/.exec(line))) {
      const does = /^(wakes the bot|starts a child|runs)/.exec(m[3]);
      last = { name: m[1], cron: m[2], does: does ? does[1] : m[3].slice(0, 40), text: m[3], next: null, last: null, offset: null };
      routines.push(last);
    } else if (last && (m = /^\s+(next|last): (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) \S+ \(([^)]+)\)/.exec(line)) && offsetMinutes(m[8]) !== null) {
      last.offset = offsetMinutes(m[8]);
      last[m[1]] = stamp(m[2], m[3], m[4], m[5], m[6], m[7], last.offset);
    } else if (last && /^\s+(next|last): /.test(line)) continue;
    else unparsed.push(line);
  }
  return { routines, unparsed };
}

/** The wakes `pots trace -n N` lists, oldest first. `offset`: the machine's minutes east of UTC. */
export function parseTrace(text, offset) {
  const wakes = [], unparsed = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || /^Model requests: /.test(line)) continue;
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\s+(\S+)\s.*?(\d+(?:\.\d+)?) (ms|s|min|h)\s+([0-9a-f]{12})(.*)$/.exec(line);
    if (!m) { unparsed.push(line); continue; }
    wakes.push({ at: stamp(m[1], m[2], m[3], m[4], m[5], m[6], offset), seconds: Math.round(Number(m[8]) * UNIT[m[9]]), kind: m[7], error: /an error/.test(m[11]), id: m[10] });
  }
  return { wakes, unparsed };
}

// A Discord length rejection is resolved by a later send to the same destination or edit of the same message.
function recoveredDiscordErrors(lines) {
  const sent = new Set(), edited = new Set(), recovered = new Set();
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    const send = /^send send=\S+ to=(discord:\S+)\s+(.*)$/.exec(line);
    const edit = /^call channel=discord method=PATCH (\/channels\/\d+\/messages\/\d+)\s+(.*)$/.exec(line);
    if (send?.[2].startsWith("result=sent ")) sent.add(send[1]);
    if (edit && !edit[2].includes("ERROR ")) edited.add(edit[1]);
    const sendRecovered = send && sent.has(send[1]) && / ERROR Discord allows at most 2000 characters in one message; this one has \d+\. Send it in parts\.$/.test(send[2]);
    const editRecovered = edit && edited.has(edit[1]) && edit[2].endsWith("ERROR Error: Discord answered 400, code 50035: Invalid Form Body")
      && lines[index + 1] === "content[BASE_TYPE_MAX_LENGTH]: Must be 2000 or fewer in length.";
    if (!sendRecovered && !editRecovered) continue;
    recovered.add(index);
    const tool = sendRecovered ? "send" : "call";
    if (lines[index - 1]?.startsWith(`tool ${tool} call → faulted `)) recovered.add(index - 1);
  }
  return recovered;
}

// Pots records the retry as a sibling of the failed request. Follow that sequence back from a successful model response.
function recoveredChatGptErrors(lines, recovered) {
  for (let index = lines.length - 1; index > 0; index--) {
    const failed = /^model (\S+), .* out, error  .* ERROR provider_error: ChatGPT: connection lost mid-reply\b/.exec(lines[index]);
    if (!failed || !lines[index - 1].startsWith("generation request → sleeping ")) continue;
    if (!lines[index + 1]?.startsWith("generation retry → next=prepare ") ||
        !lines[index + 2]?.startsWith("generation prepare → next=request ") ||
        !lines[index + 3]?.startsWith("generation request → ")) continue;
    const retry = /^model (\S+), .* out, (stop|toolUse|error)  /.exec(lines[index + 4] ?? "");
    if (retry?.[1] === failed[1] && (retry[2] !== "error" || recovered.has(index + 4))) recovered.add(index);
  }
}

/** Read the errors and recovery outcomes from one wake, in trace order. */
export function parseTraceErrors(rawLines) {
  const lines = rawLines.map(line => line.replace(/^[\s│├└─]+/, "").trimEnd());
  const recovered = recoveredDiscordErrors(lines);
  recoveredChatGptErrors(lines, recovered);
  let tool = null, text = null, serious = false, first = null;
  for (const [index, line] of lines.entries()) {
    if (recovered.has(index)) continue;
    const at = line.indexOf("ERROR ");
    if (at < 0) continue;
    const message = line.slice(at + 6).trim();
    first ??= message;
    const thrown = /^tool (\S+) (?:call|execute) → faulted/.exec(line);
    if (thrown) { tool = thrown[1]; if (tool === "send") { serious = true; text ??= message; } continue; }
    if (at === 0 && tool && tool !== "send") continue;
    serious = true;
    if (text === null || /^task_failed: Tool \S+ threw$/.test(text)) text = message;
    if (at !== 0) tool = null;
  }
  return { serious, text: (text ?? first ?? "").replace(/^(?:task_failed|provider_error|Error): /, "") };
}

export function parseContext(text) {
  const value = JSON.parse(text);
  if (typeof value?.used !== "number" || typeof value?.window !== "number") throw new Error("pots context: no used/window numbers");
  return { used: value.used, window: value.window, compactAt: typeof value.compactAt === "number" ? value.compactAt : null };
}

function cronField(expr, lo, hi) {
  const set = new Set();
  for (const part of expr.split(",")) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const from = m[1] ? lo : Number(m[2]);
    const to = m[1] ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : from;
    for (let v = from; v <= to; v += m[4] ? Number(m[4]) : 1) set.add(v);
  }
  return set;
}

/**
 * When a daily cron ("m h * * *") fires in (from, to], as epoch ms. `offset`: the machine's minutes east of UTC.
 * Null for a cron with a day, month or weekday field: then only the `next` the listing gives is known.
 */
export function occurrences(cron, from, to, offset) {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5 || f[2] !== "*" || f[3] !== "*" || f[4] !== "*") return null;
  const minutes = cronField(f[0], 0, 59), hours = cronField(f[1], 0, 23);
  if (!minutes || !hours) return null;
  const shift = offset * 60000, out = [];
  for (let hour = Math.floor((from + shift) / 3600000) * 3600000; hour <= to + shift; hour += 3600000) {
    if (!hours.has(new Date(hour).getUTCHours())) continue;
    for (const minute of [...minutes].sort((a, b) => a - b)) {
      const at = hour + minute * 60000 - shift;
      if (at > from && at <= to) out.push(at);
    }
  }
  return out;
}
