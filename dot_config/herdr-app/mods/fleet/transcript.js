// What a Pot's agent did, read from the Pot's own records (bot.sqlite in the bot's folder): its main agent's
// conversation, or a child's. Pots has no command for this, so this reads its tables as Pots 0.9 writes them;
// when they change, sqlite3 or `parse` fails and the view says so. Pure: the caller runs the script on the machine.

const STEPS = 40;
// How much of a step's text is read: what the agent said is kept long, the view shows its last answer whole.
const TEXT = 700, SAID = 6000;

/** The shell script that prints a conversation's brief and last steps. `child`: "c12", or null for the main agent. */
export function script(database, child) {
  if (!/^[\w.\/-]+$/.test(database)) throw new Error(`unexpected database path: ${database}`);
  if (child !== null && !/^c\d+$/.test(child)) throw new Error(`unexpected child id: ${child}`);
  // A child's conversation starts with its brief, which names it: "[brief from the main agent; you are child c12]".
  const conversation = child === null ? `(select min(id) from pi_conversations where owner_conversation_id is null)`
    : `(select f.c from (select conversation_id c, min(id) i from pi_entries group by conversation_id) f join pi_entries e on e.id = f.i
        where json_extract(e.record, '$.kind') = 'bot.brief' and json_extract(e.record, '$.model[0].content') like '%you are child ${child}]%' limit 1)`;
  return `sqlite3 -readonly '${database}' <<'SQL'
.mode json
.print @@conversation
select ${conversation} as id;
.print @@brief
select substr(json_extract(record, '$.model[0].content'), 1, 6000) as text from pi_entries
  where ${child === null ? "0" : "1"} and id = (select min(id) from pi_entries where conversation_id = ${conversation});
.print @@steps
select id, role, kind, tool, failed, at, case when failed then substr(body, -${TEXT})
  when role = 'assistant' and kind = 'text' then substr(body, 1, ${SAID}) else substr(body, 1, ${TEXT}) end as text from (
  select e.id as id, m.key as message, c.key as part, json_extract(m.value, '$.role') as role, json_extract(c.value, '$.type') as kind,
    coalesce(json_extract(c.value, '$.name'), json_extract(m.value, '$.toolName')) as tool,
    coalesce(json_extract(c.value, '$.text'), json_extract(c.value, '$.thinking'), json_extract(c.value, '$.arguments.command'),
      json_extract(c.value, '$.arguments.code'), json_extract(c.value, '$.arguments.path'),
      (select group_concat(a.key || ' ' || substr(a.value, 1, 240), '  ·  ') from json_each(c.value, '$.arguments') a)) as body,
    json_extract(m.value, '$.isError') as failed, json_extract(m.value, '$.timestamp') as at
  from pi_entries e, json_each(e.record, '$.model') m,
    json_each(case when json_type(m.value, '$.content') = 'array' then json_extract(m.value, '$.content')
      else json_array(json_object('type', 'text', 'text', json_extract(m.value, '$.content'))) end) c
  where e.id in (select id from pi_entries where conversation_id = ${conversation} order by id desc limit ${STEPS})
) order by id, message, part;
SQL`;
}

const rows = text => text.trim() ? JSON.parse(text) : [];

/**
 * What the script printed -> { found, brief, steps }.
 * A step: { k: "think" | "say" | "told" | "call" | "result" | "fail", at (ms or null), tool, text }.
 * `text` is the start of what was said, run or printed; for a failed tool, the end, where its error is.
 */
export function parse(stdout) {
  const parts = {};
  let name = null;
  for (const line of stdout.split("\n")) {
    const m = /^@@(\w+)$/.exec(line);
    if (m) { name = m[1]; parts[name] = ""; } else if (name) parts[name] += `${line}\n`;
  }
  for (const part of ["conversation", "brief", "steps"]) if (!(part in parts)) throw new Error(`the records' answer has no ${part} part`);
  const found = rows(parts.conversation)[0]?.id != null;
  // The brief's first lines say who gives it and how to report; the work starts after them.
  const whole = String(rows(parts.brief)[0]?.text ?? "");
  const brief = whole.replace(/^\[brief from [^\]\n]*\]\n/, "").replace(/^This is work I delegate to you;[^\n]*\n+/, "").trim();
  const steps = [];
  for (const row of rows(parts.steps)) {
    const text = String(row.text ?? "").trim();
    const at = typeof row.at === "number" ? row.at : null;
    // The brief is shown on its own, above the steps.
    if (row.role === "system" || (row.role === "user" && text.startsWith("[brief from "))) continue;
    if (row.kind === "toolCall") steps.push({ k: "call", at, tool: row.tool ?? "tool", text });
    else if (row.role === "toolResult") {
      // The harness's own notes under a result ("41 more lines in file") are not what the tool printed.
      if (text.startsWith("<harness>")) continue;
      steps.push({ k: row.failed ? "fail" : "result", at, tool: row.tool ?? "", text: row.kind === "image" ? "(an image)" : text });
    } else if (!text) continue;
    else if (row.role === "assistant") steps.push({ k: row.kind === "thinking" ? "think" : "say", at, tool: "", text });
    else if (row.role === "user") steps.push({ k: "told", at, tool: "", text });
  }
  return { found, brief, steps };
}
