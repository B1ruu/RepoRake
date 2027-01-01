#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { readFileSync } from "node:fs";
import { clean } from "./clean.js";
import { json, render, safe, size, total } from "./display.js";
import { scan, kinds } from "./scan.js";

const help = [
  "RepoRake  /  Find bulky development folders",
  "",
  "  reporake scan  [folder] [filters] [--json]   Read-only report",
  "  reporake clean [folder] [filters]            Select folders for Trash",
  "",
  "  --only LIST        Comma-separated folder names",
  "  --older-than 30d   Newest modification at least 30 days ago",
  "  --min-size 50MB    Minimum size in B, KB, MB, GB or TB",
  "  --json             Machine-readable scan output",
  "  -h, --help         Show usage",
  "  -v, --version      Print version",
  "",
  "Search starts in the current directory unless you specify a path.",
  "Supported folders include " + kinds.join(", ") + ".",
  "dist is review-only. Clean requires a terminal and typed confirmation.",
].join("\n");

function bytes(input: string) {
  const match = /^(\d+)(?:\.(\d+))?(B|KB|MB|GB|TB)$/i.exec(input);
  if (!match) throw new Error("Use a size such as 500KB or 1.5GB.");
  // Shift the decimal point as text to avoid rounding exact byte thresholds up.
  const [, whole, fraction = "", unit] = match;
  const digits = 3 * ["B", "KB", "MB", "GB", "TB"].indexOf(unit!.toUpperCase());
  const integer = whole! + fraction.slice(0, digits).padEnd(digits, "0");
  const n = Number(integer) + (/[1-9]/.test(fraction.slice(digits)) ? 1 : 0);
  if (!Number.isSafeInteger(n)) throw new Error("Size is too large.");
  return n;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      only: { type: "string" },
      "older-than": { type: "string" },
      "min-size": { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (values.version)
    return console.log(
      JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ).version,
    );
  if (values.help || process.argv.length === 2) return console.log(help);
  const [command, dir = "."] = positionals;
  if ((command !== "scan" && command !== "clean") || positionals.length > 2)
    throw new Error(
      "Use reporake scan [folder] or reporake clean [folder]. See --help.",
    );
  const only = values.only?.split(",").map((s) => s.trim());
  if (only?.some((s) => !kinds.includes(s)))
    throw new Error("Choose from " + kinds.join(", "));
  const age = values["older-than"];
  if (age !== undefined && !/^\d{1,6}d$/.test(age))
    throw new Error("Use a duration such as 30d.");
  const min = values["min-size"];
  if (
    command === "clean" &&
    (values.json || !process.stdin.isTTY || !process.stdout.isTTY)
  )
    throw new Error(
      "Clean requires an interactive terminal. Use scan --json for automation.",
    );
  const filters = {
    only,
    minBytes: min === undefined ? 0 : bytes(min),
    before: age ? Date.now() - Number(age.slice(0, -1)) * 86400000 : undefined,
  };
  const progress = process.stderr.isTTY && !values.json;
  if (progress) process.stderr.write("  Scanning folders...");
  const report = (() => {
    try {
      return scan(dir, filters);
    } finally {
      if (progress) process.stderr.write("\r\x1b[2K");
    }
  })();
  if (values.json) return console.log(json(report));
  console.log(
    render(
      report,
      Boolean(process.stdout.isTTY && process.env.NO_COLOR === undefined),
    ),
  );
  if (command === "scan")
    return console.log("  Read-only scan. Nothing moved.\n");
  if (!report.items.some((i) => !i.blocked))
    return console.log("  Nothing eligible.\n");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const n = await clean(
      report,
      (prompt) => rl.question("\n  " + prompt),
      (items) => {
        console.log("\n  Move to system Trash (" + size(total(items)) + ")");
        for (const item of items) console.log("    " + safe(item.path));
        console.log(
          "  Space is released when Trash is emptied. Recovery depends on your system.",
        );
      },
      (item) => console.log("  Moved " + safe(item.path)),
    );
    console.log(
      n ? "  Moved " + n + " to Trash." : "  Cancelled. Nothing moved.",
    );
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error("RepoRake  " + safe(error.message));
  process.exitCode = 1;
});
