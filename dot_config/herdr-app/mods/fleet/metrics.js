// A machine's CPU, load, memory, swap and pressure, on Linux and on macOS. Pure: the caller runs SCRIPT there and
// passes what it printed.

/**
 * Prints the system's name, then what `parse` reads for that system. Reads only. On macOS it takes one second, the
 * time `iostat` needs to measure the CPU; on Linux the CPU is the difference between two answers (`cpuShare`).
 */
export const SCRIPT = [
  `if [ -r /proc/loadavg ]; then echo linux; cat /proc/loadavg; nproc; head -1 /proc/stat; cut -d' ' -f1 /proc/uptime`,
  `grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree):' /proc/meminfo`,
  `for f in cpu memory io; do [ -r /proc/pressure/$f ] && echo "psi $f $(head -1 /proc/pressure/$f)"; done`,
  `else echo darwin; sysctl -n vm.loadavg hw.ncpu hw.memsize; sysctl -n vm.swapusage; sysctl -n kern.boottime; vm_stat`,
  `echo "cpu $(iostat -n 0 -c 2 -w 1 | tail -1)"; fi`,
].join("; ");

const MIB = 1048576;

/**
 * -> { load (1-minute average), cores, total, used, swapTotal, swapUsed, compressed (MiB, macOS only), uptime (s),
 * cpu (% of all cores, macOS) | null, ticks ({ total, idle }, Linux) | null, pressure ({ cpu, memory, io }: the share
 * of the last 10 s some task waited, Linux) | null }. Throws when a figure is missing, saying which.
 */
export function parse(text) {
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  const need = (value, what) => { if (!Number.isFinite(value)) throw new Error(`no ${what} in the machine's answer`); return value; };
  if (lines[0] === "linux") {
    const kb = name => need(Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1]), name);
    const total = kb("MemTotal"), available = kb("MemAvailable"), swapTotal = kb("SwapTotal"), swapFree = kb("SwapFree");
    const stat = /^cpu\s+(.+)$/m.exec(text)?.[1].split(/\s+/).map(Number);
    if (!stat || stat.length < 5 || stat.some(n => !Number.isFinite(n))) throw new Error("no cpu line of /proc/stat in the machine's answer");
    const psi = name => Number(new RegExp(`^psi ${name} some avg10=([\\d.]+)`, "m").exec(text)?.[1]);
    const pressure = Number.isFinite(psi("cpu")) ? { cpu: psi("cpu"), memory: psi("memory"), io: psi("io") } : null;
    return { load: need(Number(lines[1]?.split(" ")[0]), "load average"), cores: need(Number(lines[2]), "core count"),
      total: Math.round(total / 1024), used: Math.round((total - available) / 1024),
      swapTotal: Math.round(swapTotal / 1024), swapUsed: Math.round((swapTotal - swapFree) / 1024), compressed: null,
      uptime: need(Number(lines[4]), "uptime"), cpu: null,
      // idle and iowait are the time the CPU did nothing; steal and what follows are counted in the total.
      ticks: { total: stat.slice(0, 8).reduce((a, b) => a + (b || 0), 0), idle: stat[3] + (stat[4] || 0) }, pressure };
  }
  if (lines[0] === "darwin") {
    const page = need(Number(/page size of (\d+) bytes/.exec(text)?.[1]), "page size");
    const pages = name => need(Number(new RegExp(`^${name}:\\s+(\\d+)\\.`, "m").exec(text)?.[1]), name);
    // What macOS calls memory used: the pages apps hold, the wired ones and the compressed ones.
    const used = (pages("Pages active") + pages("Pages wired down") + pages("Pages occupied by compressor")) * page;
    const swap = name => need(Number(new RegExp(`${name} = ([\\d.]+)M`).exec(text)?.[1]), `swap ${name}`);
    const boot = need(Number(/\{ sec = (\d+)/.exec(text)?.[1]), "boot time");
    // iostat's second line is the last second: "us sy id 1m 5m 15m".
    const idle = need(Number(/^cpu\s+\d+\s+\d+\s+(\d+)/m.exec(text)?.[1]), "CPU idle share");
    return { load: need(Number(/^\{ ([\d.,]+) /.exec(lines[1] ?? "")?.[1]?.replace(",", ".")), "load average"), cores: need(Number(lines[2]), "core count"),
      total: Math.round(need(Number(lines[3]), "memory size") / MIB), used: Math.round(used / MIB),
      swapTotal: Math.round(swap("total")), swapUsed: Math.round(swap("used")),
      compressed: Math.round(pages("Pages occupied by compressor") * page / MIB),
      uptime: Math.round(Date.now() / 1000 - boot), cpu: 100 - idle, ticks: null, pressure: null };
  }
  throw new Error(`unknown system: ${lines[0] ?? "no answer"}`);
}

/** The CPU used between two Linux answers, in % of all cores; null without an earlier answer or time between them. */
export function cpuShare(before, after) {
  if (!before || !after) return null;
  const total = after.total - before.total, idle = after.idle - before.idle;
  return total > 0 ? Math.max(0, Math.min(100, (1 - idle / total) * 100)) : null;
}
