// A machine's load and memory, on Linux and on macOS. Pure: the caller runs SCRIPT there and passes what it printed.

/** Prints the system's name, then what `parse` reads for that system. Reads only; a few milliseconds. */
export const SCRIPT = [
  `if [ -r /proc/loadavg ]; then echo linux; cat /proc/loadavg; nproc; grep -E '^(MemTotal|MemAvailable):' /proc/meminfo`,
  `else echo darwin; sysctl -n vm.loadavg hw.ncpu hw.memsize; vm_stat; fi`,
].join("; ");

const MIB = 1048576;

/** -> { load (1-minute average), cores, total, used (MiB) }. Throws when a figure is missing, saying which. */
export function parse(text) {
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  const need = (value, what) => { if (!Number.isFinite(value)) throw new Error(`no ${what} in the machine's answer`); return value; };
  if (lines[0] === "linux") {
    const kb = name => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1]);
    const total = need(kb("MemTotal"), "MemTotal"), available = need(kb("MemAvailable"), "MemAvailable");
    return { load: need(Number(lines[1]?.split(" ")[0]), "load average"), cores: need(Number(lines[2]), "core count"),
      total: Math.round(total / 1024), used: Math.round((total - available) / 1024) };
  }
  if (lines[0] === "darwin") {
    const page = need(Number(/page size of (\d+) bytes/.exec(text)?.[1]), "page size");
    const pages = name => need(Number(new RegExp(`^${name}:\\s+(\\d+)\\.`, "m").exec(text)?.[1]), name);
    // What macOS calls memory used: the pages apps hold, the wired ones and the compressed ones.
    const used = (pages("Pages active") + pages("Pages wired down") + pages("Pages occupied by compressor")) * page;
    return { load: need(Number(/^\{ ([\d.,]+) /.exec(lines[1] ?? "")?.[1]?.replace(",", ".")), "load average"), cores: need(Number(lines[2]), "core count"),
      total: Math.round(need(Number(lines[3]), "memory size") / MIB), used: Math.round(used / MIB) };
  }
  throw new Error(`unknown system: ${lines[0] ?? "no answer"}`);
}
