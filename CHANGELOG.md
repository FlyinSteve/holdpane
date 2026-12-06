# Changelog

## 0.3.5

- **No more silent waiting.** Without a screen to show the pane on (Remote Control, `claude -p`) Holdpane no longer ends in "hit an error". In Remote Control it asks in Claude Code's own question dialog in the app (Proceed or Cancel); where there is no such dialog (`claude -p`) it refuses at once and says why.
- **Shorter, adjustable wait.** The wait for your answer is now 3 minutes instead of 10, and a setting (`holdMinutes`, 0.5 to 30) changes it. A second risky command that has to wait behind a held one is refused after the same time and told why.
- **Fewer needless holds.** `rm` and `Remove-Item` whose target does not exist run without a pane, when it is the only command on the line. The length above which a command line is held unread is a setting too (`maxCommandChars`, default 8000).
- **Clear refusals.** Every refusal text now names the reason (including the cause of an internal error) and tells Claude to ask you instead of retrying. Errors in Holdpane itself still refuse the command.
- Settings sit in `plugin.json` (`userConfig`) and show up in `/config`; they are read when the mod loads.

## 0.3.4

- README: "What it runs and what it sends" now lists each program with its command and purpose, what Holdpane reads (including the one environment variable, `OS`) and the refusal text it hands back to Claude. No change in behavior.

## 0.3.3

- Hooks module: two local variables no longer share the names `on` and `next` with the hook API, so the directory reads every registration plainly. No change in behavior.

## 0.3.2

- Renamed to **Holdpane** (`holdpane`). Uninstall the old name first.

## 0.3.1

- Renamed from `blast-radius-win` to **Haltline** (`haltline`). Uninstall the old name first.
- Pane: a blank line under the title; two spaces after the warning sign.
- Added an icon, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, issue templates and this changelog.
- README: new sections "Examples", "What it runs and what it sends" and "Support".

## 0.3.0

- Hooks for PowerShell and Monitor next to Bash; reads PowerShell, `cmd /c` and nested shell commands.
- Finds Git's `bash`, `find`, `du` and `sleep` on Windows instead of assuming them on PATH.
- Measures PowerShell deletions natively with `powershell.exe`; junctions and symbolic links are counted, not followed.
- Fails closed: if the mod throws, the command is refused.
- Measuring only reads; no project tools run before you answer.
