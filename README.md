# RepoRake

Find out which projects are filling your drive. RepoRake ranks development folders by size, shows their newest modification dates and lets you send selected folders to the system Trash.

![Example terminal scan showing 2.4 GB across three eligible folders and a dist folder marked for manual review](docs/preview.svg)

## Quick start

Use Node.js 22 or later. From the project directory, install dependencies and build the CLI.

```sh
npm ci
npm run build
node dist/cli.js scan .
```

To use the shorter `reporake` command from any folder, run `npm link` in this directory. You can also run `node dist/cli.js` in place of `reporake` throughout this guide.

## Find old projects

In PowerShell, scan a workspace for development folders of at least 100 MB that have gone unchanged for 30 days.

```powershell
reporake scan 'F:\Code' --older-than 30d --min-size 100MB
```

On macOS or Linux, try `reporake scan ~/code`. Omit the path to start in the current directory.

| Option | What it does |
| --- | --- |
| `--only node_modules,.next` | Limit the scan to specific folder names. |
| `--min-size 1.5GB` | Use decimal B, KB, MB, GB or TB. |
| `--older-than 30d` | Require the folder and its contents to have modification times at least 30 days old. |
| `--json` | Return a scan report with absolute paths, byte counts, UTC timestamps, eligibility and skipped paths. |
| `-h`, `--help` | Show commands and options. |

## Reclaim space

Close running builds and dev servers. Check that you can reinstall dependencies or recreate the selected output.

```powershell
reporake clean 'F:\Code' --only node_modules,.next --older-than 30d
```

1. Read the new scan. Enter eligible row numbers such as `1,3`. An empty selection cancels.
2. Review the full paths and total size. Type `TRASH` exactly to confirm. Any other answer cancels.
3. Check that the projects still work. Restore folders from your system Trash or Recycle Bin if needed. Disk space generally returns after the trash is emptied.

Cleanup requires an interactive terminal. There is no unattended mode. The CLI rechecks each selected folder before moving it. If a check or move fails, it stops. Earlier moves remain in effect.

## What the scanner recognizes

| Folders | Rule |
| --- | --- |
| `node_modules`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.parcel-cache` | Must sit beside a regular `package.json` file. |
| `__pycache__` | Only ordinary Python bytecode files are eligible for cleanup. |
| `dist` | Reported beside `package.json` for manual review. Some projects store hand-maintained files here. |

RepoRake measures each matched tree once, including nested modules. It skips common virtual environments and version control metadata during discovery. It skips symbolic links and directory junctions encountered below the scan root. A link inside a moved folder travels with that folder.

RepoRake checks every enclosing Git index, including those above nested worktrees. It matches paths without regard to case, so a capitalization change cannot hide a tracked file. Tracked files, nested repositories (including bare repositories) and failed index checks block cleanup. This conservative check can also protect a similarly named folder on a case-sensitive drive.

RepoRake skips common system Trash locations, including Linux desktop and per-volume Trash directories. A folder name cannot tell you whether untracked work matters. Review the full selection and use only trusted local workspaces.

### Reading the numbers

- Sizes are logical file sizes. Hard links, sparse files and compression can change the actual space recovered.
- Last edit is the newest modification time found, including directory timestamps. Opening a project may leave this date unchanged.
- Skipped paths appear in the report. Use `--json` to see the full list. Reports can contain personal paths.
- Trash support and recovery depend on the operating system and volume. Keep backups. Avoid network shares, mounted project trees and folders that other programs are changing during cleanup.

## Development

```sh
npm run check
npm pack --dry-run
```

The checks cover formatting, TypeScript compilation and Node's test runner. Tests build disposable directory trees and substitute a test callback for the OS Trash operation. CI is configured for Windows, macOS and Linux on Node.js 22 and 24.
