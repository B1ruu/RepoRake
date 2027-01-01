import { basename, relative, resolve } from "node:path";
import { lstatSync, realpathSync } from "node:fs";
import { inspect, inside, kinds, type Candidate, type Report } from "./scan.js";

export function select(items: Candidate[], answer: string) {
  if (!answer.trim()) return [];
  const ids = new Set(answer.trim().split(/[,\s]+/));
  return Array.from(ids, (id) => {
    const item = items[Number(id) - 1];
    if (!/^[1-9]\d*$/.test(id) || !item || item.blocked)
      throw new Error("Choose only eligible row numbers. Cancelled.");
    return item;
  });
}

export type Move = (path: string) => Promise<void>;
async function systemTrash(path: string) {
  const { default: trash } = await import("trash");
  await trash(path, { glob: false });
  if (lstatSync(path, { throwIfNoEntry: false }))
    throw new Error("Folder still exists after the Trash request.");
}

export async function clean(
  report: Report,
  ask: (prompt: string) => Promise<string>,
  show: (items: Candidate[]) => void,
  moved: (item: Candidate) => void,
  move: Move = systemTrash,
) {
  if (!report.items.some((item) => !item.blocked)) return 0;
  const selected = select(
    report.items,
    await ask("Select rows (e.g. 1,3) or press Enter to cancel > "),
  );
  if (!selected.length) return 0;
  show(selected);
  if ((await ask("Type TRASH to confirm > ")) !== "TRASH") return 0;

  let count = 0;
  for (const item of selected) {
    const { path, kind } = item;
    if (
      item.blocked ||
      !kinds.includes(kind) ||
      basename(path) !== kind ||
      !inside(report.root, path) ||
      path === report.root ||
      resolve(path) !== path ||
      realpathSync.native(path) !== path
    )
      throw new Error("Unsafe path. Stopped.");
    const fresh = inspect(path, kind);
    if (!fresh || fresh.blocked || fresh.fingerprint !== item.fingerprint) {
      throw new Error(
        "Folder changed since preview. Stopped at " +
          relative(report.root, path) +
          ". Scan again.",
      );
    }
    await move(path);
    moved(item);
    count++;
  }
  return count;
}
