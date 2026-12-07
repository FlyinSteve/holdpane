# Changelog

## 0.3.5

- **No more silent waiting.** Without a screen to show the pane on (Remote Control, `claude -p`) Holdpane no longer ends in "hit an error". In Remote Control it asks in Claude Code's own question dialog in the app (Proceed or Cancel); where there is no such dialog (`claude -p`) it refuses at once and says why.
- **Shorter, adjustable wait.** The wait for your answer is now 3 minutes instead of 10, and a setting (`holdMinutes`, 0.5 to 15) changes it. A second risky command that has to wait behind a held one is refused after the same time and told why. Claude Code allows a hook 20 minutes of work on a tool call, so each command gets at most 19 minutes in all, waiting in line included; the refusal says when that cut its time.
- **Fewer needless holds.** `rm` and `Remove-Item` whose targets do not exist run without a pane, when the line is just that command written plainly (no quotes, backslashes, wildcards, redirects or nesting) and the measuring finished cleanly. One check decides this; every other case is held. The length above which a command line is held unread is a setting too (`maxCommandChars`, default 8000, at most 16000: a hostile longer line would cost seconds of reading).
- **Clear refusals.** Every refusal text now says why (the cause of an internal error where Holdpane knows it) and tells Claude to ask you instead of retrying. Errors in Holdpane itself still refuse the command.
- **An answer counts only in time.** The wait has one fixed deadline; an answer that arrives after it, or after the turn was interrupted, no longer runs the command. The question dialog lists Cancel first, shortens its text and accepts only the exact Proceed choice; any other answer refuses. Where the screens that are attached place no panes, Holdpane asks in the dialog instead of waiting unseen. An interrupted turn or a hold taken over by another command is checked last, right before the command is let through, on every way there.
- **Fixes from the security review.** The check that lets a command through without a pane reads the line exactly as written: a no-break space or other Unicode space in a name (which Bash reads as part of the name) now gets the pane, and a Monitor command always does. `-WhatIf` counts only when its value is surely true (`-WhatIf:(1-1)` is held), a Bash line continuation joins words as Bash does, and abbreviated long options of `rm` (`--rec`, `--forc`) are recognised. "Nothing" is said only for a plain line that was measured cleanly; a folder that can't be read, a line with several risky parts, a forced checkout and git options Holdpane does not follow are reported as such. Hidden characters in commands and file names are written out, and a cut command says how much was cut. Paths with `::` are not touched, git runs with `--no-optional-locks`, and reading a hostile line takes linear time (nested shells at most twice the line). A failing toast after Proceed no longer refuses the command.
- **Commands behind other programs.** A command after `env`, `time`, `nice`, `timeout`, `stdbuf`, `ionice`, `nohup`, `sudo`, `doas`, `command` or `exec` is read with their options and values (`env -u NAME rm ...`, `nice -n 5 rm ...`, `timeout -s KILL 5 rm ...`, `env -S '...'`); `env -C` and `sudo -D` move the measuring to the folder the command runs in. An option Holdpane does not know, followed by a risky command name, holds the line. `GIT_DIR`, `GIT_WORK_TREE` and the like set earlier on the line (`export GIT_DIR=...` in Bash, `$env:GIT_DIR = ...` in PowerShell) make the git scope unknown, and no git runs to measure it.
- **Fixes from the second review.** A `Remove-Item` on a path that is not found but whose full path has 248 characters or more is no longer let through: Windows PowerShell 5.1, which does the measuring, can't see such paths, while PowerShell 7 would delete them. The pane says it could not measure it. Command and wrapper names are read without regard to case and `.exe` (`RM`, `GIT`, `ENV`, `env.exe`), `chroot`, `setsid` and `busybox` count as wrappers, `NAME+=value` counts as an assignment like `NAME=value` (`FOO+=1 rm ...`), and right after `env`, `sudo` and `doas` any word with `=` does, as those programs read it (`env A-B=1 rm ...`). Elsewhere a word with `=` but no valid name before it is the program, as in Bash (`./x=1/rm -rf src` is held). `Set-Item Env:\GIT_DIR` makes the git scope unknown. Zero-width characters, the soft hyphen and every space but the plain one (no-break space and the like) are written out in the pane, the question and the refusal. Ways of writing a command that Holdpane still misses (shell keywords, quotes in a command name, chained PowerShell assignments) are listed under *Known limits* in the README.
- Settings sit in `plugin.json` (`userConfig`) and show up in `/config`; they are read when the mod loads, and only a number counts.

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
