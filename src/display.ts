import { relative } from "node:path";
import { type Candidate, type Report } from "./scan.js";

export function safe(text: string) {
  return text.replace(
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
export function size(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (bytes >= 1000 && i < units.length - 1) {
    i++;
    bytes /= 1000;
  }
  return bytes.toFixed(i ? 1 : 0) + " " + units[i];
}
export function total(items: Candidate[]) {
  return items.reduce((sum, i) => sum + i.bytes, 0);
}

export function json(report: Report) {
  const { root, items, issues } = report;
  return JSON.stringify(
    {
      root,
      eligibleBytes: total(items.filter((i) => !i.blocked)),
      items: items.map(({ path, kind, bytes, modified, blocked }) => ({
        path,
        kind,
        bytes,
        lastModified: new Date(modified).toISOString(),
        eligible: !blocked,
        reason: blocked ?? null,
      })),
      issues,
    },
    null,
    2,
  );
}

export function render(report: Report, color: boolean) {
  const { root, items, issues } = report;
  const paint = (code: string, text: string) =>
    color ? "\x1b[" + code + "m" + text + "\x1b[0m" : text;
  const accent = (s: string) => paint("1;36", s);
  const muted = (s: string) => paint("90", s);
  const lines = ["", accent("  RepoRake") + "   " + safe(root), ""];
  const eligible = items.filter((i) => !i.blocked);
  const width = Math.max(3, String(items.length).length);
  if (items.length) {
    lines.push(
      muted("  " + "#".padStart(width) + "        Size   Last edit    Folder"),
    );
    for (const [index, item] of items.entries()) {
      const id = String(index + 1).padStart(width);
      const date = new Date(item.modified);
      const day = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      ].join("-");
      const note = item.blocked ? paint("33", "  [" + item.blocked + "]") : "";
      lines.push(
        "  " +
          (item.blocked ? muted(id) : accent(id)) +
          "  " +
          size(item.bytes).padStart(10) +
          "   " +
          muted(day) +
          "   " +
          safe(relative(root, item.path)) +
          note,
      );
    }
    lines.push(
      "",
      "  " +
        accent(size(total(eligible))) +
        " eligible across " +
        eligible.length +
        " of " +
        items.length +
        " folders",
    );
  } else lines.push("  No matching folders found.");
  for (const error of issues.slice(0, 5))
    lines.push(
      paint(
        "33",
        "  Skipped " +
          safe(relative(root, error.path)) +
          " (" +
          error.code +
          ")",
      ),
    );
  if (issues.length > 5)
    lines.push(
      "  " + (issues.length - 5) + " more skipped. See --json for details.",
    );
  return lines.join("\n");
}
