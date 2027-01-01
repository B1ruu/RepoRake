import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scan } from "../dist/scan.js";
import { select, clean } from "../dist/clean.js";
import { safe } from "../dist/display.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
function project(t) {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "reporake-test-")),
  );
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function file(name, body = "data") {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    return path;
  }
  file("package.json", "{}");
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      encoding: "utf8",
      input: "1\nTRASH\n",
    });
  return { root, file, run };
}

test("scan reports paths and sizes in descending order without double counting", (t) => {
  const { file, root, run } = project(t);
  file("node_modules/a/node_modules/b/x", "hello");
  file("node_modules/a/x", "123");
  file(".next/x");
  file("ignored/.git/__pycache__/a.pyc");
  file("unrelated/node_modules/file");
  file("src/__pycache__/a.pyc", "a");
  file("packages/site/package.json", "{}");
  file("packages/site/.nuxt/x", "1234567");
  const result = run("scan", "--json");
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.root, root);
  assert.equal(report.eligibleBytes, 20);
  assert.deepEqual(
    report.items.map((i) => i.bytes),
    [8, 7, 4, 1],
  );
  assert.deepEqual(report.issues, []);
  assert.equal(report.items[0].fingerprint, undefined);
  assert.ok(existsSync(join(root, ".next/x")));
});

test("CLI filters compose and consider the newest child even if the directory is old", (t) => {
  const { file, run } = project(t);
  const old = new Date(Date.now() - 40 * 86400000);
  for (const kind of [".next", ".nuxt", ".turbo", ".svelte-kit"]) {
    const path = file(
      kind + "/data",
      kind === ".turbo" ? "x" : "x".repeat(1500),
    );
    if (kind !== ".nuxt") utimesSync(path, old, old);
    utimesSync(dirname(path), old, old);
  }
  const report = JSON.parse(
    run(
      "scan",
      ".",
      "--older-than",
      "30d",
      "--min-size",
      "1.5KB",
      "--only",
      ".next,.nuxt,.turbo",
      "--json",
    ).stdout,
  );
  assert.deepEqual(
    report.items.map((i) => i.kind),
    [".next"],
  );
});

test("invalid inputs and piped confirmations cannot trigger cleanup", (t) => {
  const { run, file } = project(t);
  const target = file(".next/file");
  for (const args of [
    ["clean"],
    ["clean", "--json"],
    ["clean", "--yes"],
    ["scan", "--only", "src"],
    ["scan", "--min-size", "-1"],
    ["scan", "--older-than", "30"],
    ["scan", "absent"],
    ["scan", "package.json"],
    ["remove"],
  ]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /RepoRake/);
    assert.ok(existsSync(target));
  }
});

test("plain text, version and usage output", (t) => {
  const { run } = project(t);
  assert.match(run("scan").stdout, /No matching folders/);
  assert.match(run().stdout, /reporake scan/);
  assert.match(run("-v").stdout, /^\d+\.\d+\.\d+/);
  assert.equal(safe("ab\n\x1b[31m\u202e"), "ab\\u000a\\u001b[31m\\u202e");
});

test("directory junctions and symlinks are skipped, including links inside a candidate", (t) => {
  const { file, root } = project(t);
  const other = dirname(file("elsewhere/data", "x".repeat(100)));
  file(".next/a");
  for (const name of ["node_modules", ".next/link", "loop"])
    symlinkSync(name === "loop" ? root : other, join(root, name), "junction");
  assert.deepEqual(
    scan(root).items.map((i) => i.bytes),
    [4],
  );
});

test("outer dist, nested Git repos and unusual Python caches are report only", (t) => {
  const { file, root } = project(t);
  file("dist/index.js");
  file("node_modules/foo/.git/config");
  file("__pycache__/notes.md");
  const { items } = scan(root);
  assert.equal(items.length, 3);
  assert.ok(items.every((i) => i.blocked));
  assert.throws(() => select(items, "1"));
});

test("Git-tracked artifacts stay protected even when scanning below a repository root", (t) => {
  const { root, file } = project(t);
  file("app/package.json", "{}");
  file("app/.next/tracked.txt");
  file("app/node_modules/cache");
  git(root, "init", "-q");
  git(root, "add", "-f", "app/.next/tracked.txt");
  const { items } = scan(join(root, "app"));
  assert.match(items.find((i) => i.kind === ".next").blocked, /Git-tracked/);
  assert.equal(items.find((i) => i.kind === "node_modules").blocked, undefined);
});

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

test("a case-only rename still protects tracked files", (t) => {
  const { root, file } = project(t);
  file(".NEXT/tracked.txt");
  git(root, "init", "-q");
  git(root, "add", "-f", ".NEXT/tracked.txt");
  renameSync(join(root, ".NEXT"), join(root, ".next"));
  assert.equal(git(root, "ls-files"), ".NEXT/tracked.txt");
  assert.equal(scan(root).items[0].blocked, "contains Git-tracked files");
});

test("a nested worktree cannot hide files in an enclosing Git index", (t) => {
  const { root, file } = project(t);
  const app = dirname(file("app [1]/package.json", "{}"));
  file("app [1]/.next/tracked.txt");
  file("app [1]/.nuxt/cache");
  git(root, "init", "-q");
  git(
    root,
    "--literal-pathspecs",
    "add",
    "-f",
    "--",
    "app [1]/.next/tracked.txt",
  );
  git(app, "init", "-q");
  const { items } = scan(app);
  assert.equal(
    items.find((i) => i.kind === ".next").blocked,
    "contains Git-tracked files",
  );
  assert.equal(items.find((i) => i.kind === ".nuxt").blocked, undefined);
});

test("cleanup rechecks enclosing Git indexes after the preview", async (t) => {
  const { root, file } = project(t);
  const app = dirname(file("app/package.json", "{}"));
  file("app/.next/file");
  git(root, "init", "-q");
  const report = scan(app);
  assert.equal(report.items[0].blocked, undefined);
  await assert.rejects(
    clean(
      report,
      answers("1", "TRASH"),
      () => {
        git(root, "add", "-f", "app/.next/file");
        git(app, "init", "-q");
        assert.equal(git(root, "ls-files"), "app/.next/file");
      },
      never,
      never,
    ),
    /changed/,
  );
});

test("bare repositories block cleanup at any depth without a .git suffix", (t) => {
  const { root } = project(t);
  for (const dir of [".next", "node_modules/sub/backup"]) {
    const folder = join(root, dir);
    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q", "--bare");
  }
  const { items } = scan(root);
  assert.equal(items.length, 2);
  for (const item of items) assert.equal(item.blocked, "contains a repository");
});

test("Linux Trash locations are skipped even when the scan starts inside them", (t) => {
  const { root, file } = project(t);
  for (const dir of [".local/share/Trash", ".Trash-1000", ".Trash/1000"]) {
    const projectDir = dirname(file(dir + "/files/demo/package.json", "{}"));
    file(dir + "/files/demo/node_modules/cache");
    assert.deepEqual(scan(projectDir).items, []);
  }
  file("Trash/package.json", "{}");
  file("Trash/.next/data");
  assert.deepEqual(
    scan(root).items.map((i) => i.path),
    [join(root, "Trash", ".next")],
  );
});

test("the configured XDG Trash folder is skipped", (t) => {
  const { root, file } = project(t);
  file("custom/Trash/files/demo/__pycache__/old.pyc");
  const result = spawnSync(process.execPath, [cli, "scan", root, "--json"], {
    env: { ...process.env, XDG_DATA_HOME: join(root, "custom") },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).items, []);
});

test("minimum sizes include exact decimal boundaries and round partial bytes up", (t) => {
  const { file, run } = project(t);
  file(".next/data", "a".repeat(2007));
  for (const [min, count] of [
    ["2007B", 1],
    ["2.007KB", 1],
    ["0.002007MB", 1],
    ["2.0070001KB", 0],
    ["2007.00001B", 0],
  ]) {
    const result = run("scan", "--min-size", min, "--json");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).items.length, count, min);
  }
  assert.equal(run("scan", "--min-size", "9007199254740991.1B").status, 1);
});

test("unreadable Git indexes fail closed", (t) => {
  const { root, file } = project(t);
  file(".git", "invalid");
  file(".next/test");
  assert.match(scan(root).items[0].blocked, /Git index/);
});

test("selection deduplicates numbers and rejects a mixed invalid list", (t) => {
  const { file, root } = project(t);
  file(".next/x");
  file(".turbo/x");
  const { items } = scan(root);
  assert.deepEqual(select(items, "2, 2 1"), [items[1], items[0]]);
  for (const bad of ["1,0", "1 3", "1a", "-1", "1.0", "all"])
    assert.throws(() => select(items, bad));
});

const answers =
  (...values) =>
  async () =>
    values.shift();
const never = () => assert.fail("unexpected callback");
test("both selection and final confirmation can cancel without moving anything", async (t) => {
  const { file, root } = project(t);
  file(".next/data");
  const report = scan(root);
  assert.equal(await clean(report, answers(""), never, never, never), 0);
  assert.equal(
    await clean(report, answers("1", "yes"), () => {}, never, never),
    0,
  );
});

test("only the previewed literal path reaches the move function", async (t) => {
  const { file, root } = project(t);
  file("[demo]/package.json", "{}");
  const expected = dirname(file("[demo]/.next/data", "bigger"));
  file(".next/data");
  const events = [];
  const n = await clean(
    scan(root),
    answers("1,1", "TRASH"),
    (rows) => events.push(rows.map((i) => i.path)),
    (item) => events.push(item.path),
    async (path) => events.push(path),
  );
  assert.equal(n, 1);
  assert.deepEqual(events, [[expected], expected, expected]);
});

test("changes after preview abort before moving", async (t) => {
  const { file, root } = project(t);
  file(".next/data");
  await assert.rejects(
    clean(
      scan(root),
      answers("1", "TRASH"),
      () => file(".next/data", "different"),
      never,
      never,
    ),
    /changed/,
  );
});

test("a directory replaced with a junction after preview is rejected", async (t) => {
  const { file, root } = project(t);
  const path = dirname(file(".next/data"));
  const other = dirname(file("other/file"));
  await assert.rejects(
    clean(
      scan(root),
      answers("1", "TRASH"),
      () => {
        rmSync(path, { recursive: true });
        symlinkSync(other, path, "junction");
      },
      never,
      never,
    ),
    /Unsafe path/,
  );
  assert.ok(existsSync(join(other, "file")));
});

test("a failed move stops the batch", async (t) => {
  const { file, root } = project(t);
  file(".next/data");
  file(".nuxt/data");
  let calls = 0;
  await assert.rejects(
    clean(
      scan(root),
      answers("1 2", "TRASH"),
      () => {},
      never,
      async () => {
        calls++;
        throw new Error("busy");
      },
    ),
    /busy/,
  );
  assert.equal(calls, 1);
});
