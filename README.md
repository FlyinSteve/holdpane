# Holdpane

![Holdpane: holds risky Bash and PowerShell commands before they run](docs/social-preview.png)

**See what a command will touch, before it runs.** A [Claude Code](https://claude.com/claude-code) mod that holds risky shell commands, shows what they would change, and waits for your Proceed or Cancel. It works for **Bash and PowerShell**, and it is built to run on **Windows**.

When Claude proposes `rm -rf build`, `Remove-Item -Recurse -Force build` or `git reset --hard`, the command stops. A pane opens with the files it would delete, the count and the size. Cancel is pre-selected, so a stray Enter refuses the command. Claude gets the refusal and the reason.

![The Holdpane pane holding a Remove-Item -Recurse -Force command: it lists the five files it would delete (about 402 B) and shows Proceed and Cancel, with Cancel pre-selected](docs/pane.png)

> Based on [Blast Radius](https://github.com/anthropics/claude-code-playground/tree/main/claude-code/mods/blast-radius) from `anthropics/claude-code-playground` (Apache-2.0). Not an official Anthropic product. See [what changed](#what-is-different-from-the-original).

## Install

In a terminal session of Claude Code:

```
/plugin install holdpane --marketplace FlyinSteve/holdpane
```

Answer `y` to add the marketplace, then pick a scope (user scope loads it in every session). From a shell:

```
claude plugin install holdpane --marketplace FlyinSteve/holdpane
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `FlyinSteve/holdpane`, then **Add plugin**.

To remove it: `claude plugin uninstall holdpane`.

**Turn on updates right away.** Claude Code updates plugins on its own only for Anthropic's marketplaces; for this one (`flyinsteve-mods`) auto-update is off until you turn it on. See [Updating](#updating).

**Try it:** see [Examples](#examples).

**Using the pane:** press `2` to Cancel, or click Proceed (or Tab to it and press Enter). Proceed has no hotkey on purpose, so a typed `1` can never run a command. No answer within the wait time (3 minutes by default, see [Settings](#settings)) refuses the command, and so does interrupting the turn (Esc).

**Where the answer comes from:** In the terminal and in the desktop app Holdpane shows the pane (in a terminal narrower than 144 columns, a band above the prompt instead). A Remote Control session has no screen of its own, and neither has a session whose attached screens place no panes, so there Holdpane asks in Claude Code's own question dialog in the app, with Cancel and Proceed. Only the exact Proceed choice runs the command; any other answer refuses it, typed text such as "yes" or just "Proceed" included. In the tested version (Claude Code 2.1.337), Claude Code's usual permission question comes first in the terminal and in Remote Control, and Holdpane's follows. Without an answer within the wait time the command is refused; the question may stay in the app, and answering it later does nothing (tested: Proceed on such a question deleted nothing). In `claude -p` there is nobody to ask, so the command is refused at once and the refusal says why.

## Updating

Claude Code checks for a new version only when auto-update is on for the marketplace, and it is off by default for every marketplace that is not Anthropic's. To turn it on:

- **In a terminal session:** run `/plugin`, open the **Marketplaces** tab, select `flyinsteve-mods` and turn auto-update on.
- **In your settings file** (`~/.claude/settings.json`): add `"autoUpdate": true` to the `flyinsteve-mods` entry under `extraKnownMarketplaces`. If the entry is not there yet, add it whole:

```json
{
  "extraKnownMarketplaces": {
    "flyinsteve-mods": {
      "source": { "source": "github", "repo": "FlyinSteve/holdpane" },
      "autoUpdate": true
    }
  }
}
```

With auto-update on, Claude Code looks for updates within ten minutes after your first message in a session and shows `Plugin updated: holdpane · Run /reload-plugins to apply`. Run `/reload-plugins`, or the new version loads at the next start.

To update by hand: `claude plugin update holdpane@flyinsteve-mods` in a shell, or **Update now** on the plugin in the **Installed** tab of `/plugin`. `claude plugin list` shows the version you have.

To hear about new versions without opening Claude Code, watch this repository on GitHub with **Watch → Custom → Releases**. From 0.3.5 on, each version gets a [release](https://github.com/FlyinSteve/holdpane/releases) with its notes from the [changelog](CHANGELOG.md).

Holdpane itself never checks for updates: it opens no network connection (see [What it runs and what it sends](#what-it-runs-and-what-it-sends)). Updating is done by Claude Code.

## Examples

In a throwaway folder (a copy of a project is fine), ask Claude:

- In a folder that has a `build` folder: "Delete the `build` folder with `rm -rf build`." On PowerShell: "Delete the `build` folder with `Remove-Item -Recurse -Force build`." (If there is no `build` folder, there is nothing to lose and the command runs without a pane.)
- "Run `git reset --hard` to throw away my uncommitted changes." The pane lists the files with uncommitted changes.
- "Run `git clean -fd` to remove everything untracked." The pane lists what `git clean -n` would remove.

Press `2` to Cancel in each case, and check that Claude reports the refusal.

## What it holds

| Tool | Commands |
|---|---|
| Bash, PowerShell | `git reset --hard`, `git checkout -- .` and `-f`, `git switch -f`, `git restore .`, `git clean`, `git push --force` (also `-fu`, `+ref`), migrations (`manage.py migrate`, `alembic upgrade`, `db:migrate`, `prisma migrate`) |
| Bash | `rm -r`, `rm -f`, `xargs rm -rf`, `bash -c '...'`, `powershell -Command`, `cmd /c rd /s`, anything after a single `&` |
| PowerShell | `Remove-Item` (also `rm`, `ri`, `del`, `rd`, `erase`) with `-Recurse` or `-Force`, abbreviated (`-r -fo`) or across lines with backticks, `$x = ...`, `[void](...)`, `Start-Process git -ArgumentList ...`, `cmd /c rd /s/q`, `powershell -Command` |
| Monitor | the command, read as Bash and as PowerShell; a risky one always gets the pane |
| all | command lines over 8000 characters (setting `maxCommandChars`), `-EncodedCommand` and `Remove-Item @splat` are held without being read |

Every other command runs as normal. If a `cd`, `pushd`, `Set-Location` or `git -C` comes first on the line, Holdpane measures in that folder.

A `rm` or `Remove-Item` (in PowerShell also its aliases) in the Bash or PowerShell tool whose targets do not exist runs without a pane. One check decides this, and it says yes only if the whole line, exactly as written, is plain: just `rm` or `Remove-Item`, then options and targets made of letters, digits and `_ . / -` (a drive letter as in `C:/x` is fine), separated by ASCII spaces or tabs. Anything else is held, even when nothing is found: quotes, backslashes, `~`, `$`, `^`, backticks, wildcards, commas, redirects, other white space (a no-break space, say, which Bash reads as part of a name), a second command on the line, and nesting such as `sudo`, `bash -c`, `cmd /c`, `xargs` or `powershell -Command`. Network paths, provider paths (`FileSystem::...`) and paths with variables are held too, and so is every Monitor command, because its shell is not known. Several targets are fine; each one must be plain and missing. The measuring must also finish cleanly (exit code 0, a readable result for every target, no error other than "path not found", and the folder above a missing target readable); a measuring that fails holds the command.

## What the pane shows

| Command | What you see |
|---|---|
| `rm`, `Remove-Item`, `rd /s` | the files it would delete, with count and size; globs, `-LiteralPath`, `~` (in Bash) and Windows paths (`C:\...` and `C:/...`) are resolved |
| `git reset --hard`, `git checkout -- .` | the files with uncommitted changes and the diff summary |
| `git clean` | the untracked paths from `git clean -n` with the same flags |
| `git push --force` | the commits on the remote branch that your branch doesn't have (from your last fetch) |
| migrations | the tool's own status command to check by hand (see [below](#measuring-only-reads)) |
| anything it cannot measure | an honest note instead of a guess: variables, `( )` expressions, `%VAR%`, network and provider paths, `del /s`, a folder it could not read and a line that is not written plainly are reported as *could not measure*, never as "deletes nothing". A line with more than one risky part says that only the first was measured. A forced `git checkout` or `git switch`, and git options Holdpane does not follow (`--git-dir`, `--work-tree`, `-c`, `GIT_DIR=`), are shown as *scope unknown* |
| characters you can't see | control characters, line breaks and bidirectional marks in the command or in file names are written out as `\uXXXX` (`\n` for a line break) in the pane, the question and the refusal; a cut command says how many characters were cut |

## Settings

Two settings, set in `/config` (or with `claude plugin configure holdpane`):

| Setting | Default | Range | What it does |
|---|---|---|---|
| `holdMinutes` | 3 | 0.5 to 15 | How long Holdpane waits for your Proceed or Cancel before it refuses the command. A second risky command that has to wait behind a held one is refused after the same time. Claude Code allows a hook 20 minutes of work on a tool call, and both the waiting in line and the pane count toward that, so Holdpane gives each command at most 19 minutes in all: a command that waited in line gets less time for its own answer, and its refusal says so. |
| `maxCommandChars` | 8000 | 1000 to 16000 | Command lines longer than this are held without being read. The upper limit keeps the reading of a hostile line short. |

Holdpane reads them when the mod loads. Only a number counts: anything else (empty, text, yes/no) is the default. A number outside the range is moved to the nearest limit.

## What it runs and what it sends

**In short:** Holdpane opens no network connection, makes no HTTP request, has no telemetry, reads no credentials and writes no files. The programs it starts only read. A command you answer Proceed to is run by Claude Code, not by Holdpane.

### Programs it starts

Every program runs only while a risky command is held, before you answer. The commands are fixed text in [`hooks/holdpane.mjs`](hooks/holdpane.mjs); paths from the held command are passed as arguments or as JSON on stdin, never as code.

| Program | Command | Why |
|---|---|---|
| `git` (Windows only) | `git --exec-path` | finds the folder Git for Windows is installed in, so Holdpane can use Git's own `bash` and `sleep` (function `findTools`) |
| Git's `bash` (Windows only) | `<Git folder>/usr/bin/bash.exe -c "echo ok"` | checks once that this `bash` works; on Windows the plain name `bash` can be the WSL launcher. The path is worked out from the output of `git --exec-path`, because Git can be installed anywhere |
| `sleep` | `sleep 0.25` (Windows: `<Git folder>/usr/bin/sleep.exe 0.25`; without it `powershell.exe -NoProfile -NonInteractive -Command "Start-Sleep -Milliseconds 250"`) | waits in short steps while the pane is open (function `pause`) |
| `bash` | `bash -c <script> holdpane <paths>` | resolves a `cd` target and counts the files `rm` would delete, with `cd`, `pwd`, `cygpath`, `compgen`, `find`, `du`, `wc`, `head` (scripts `CD_SCRIPT`, `RM_SCRIPT`) |
| `powershell.exe` (`pwsh` on macOS and Linux) | `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command <script>` | resolves a `Set-Location` target and counts the files `Remove-Item` or `rd /s` would delete, with `Get-Item` and a directory listing (scripts `PS_CD_SCRIPT`, `PS_RM_SCRIPT`). `-ExecutionPolicy Bypass` applies only to this one inline script; no script file is run |
| `git` | `git --no-optional-locks -c core.fsmonitor=false -c log.showSignature=false` with `status --porcelain`, `diff --shortstat`, `clean -n`, `rev-parse`, `log --oneline` | lists what `git reset --hard`, `git checkout -- .`, `git clean` or `git push --force` would change (functions `measureGit`, `measurePush`). All of these are local; a force push is compared with your last fetch, Holdpane does not fetch |

It never runs a project's own tools (a migration status command loads your project's code), and it does not touch network paths (`\\server\share`) or PowerShell provider paths (anything with `::`, such as `FileSystem::\\server\share`). The programs it starts get Claude Code's environment (for example `PATH`, `HOME` and your git configuration), as any program Claude Code starts does.

### What it reads

- The command text of Bash, PowerShell and Monitor tool calls, to decide whether to hold them. It does not read the rest of the conversation.
- The session folder, and the names and sizes of the files the held command would delete or change.
- For `git reset --hard` and `git checkout -- .`: `git diff --shortstat` reads the changed files' contents to count lines; Holdpane gets only the counts. For `git push --force`: the subject lines of the commits the push would drop, which the pane lists.
- One environment variable, `OS`, to tell Windows from macOS and Linux (function `findTools`). No tokens, keys, passwords or other credentials.
- Which screens the session draws on (terminal, desktop app, ...), from Claude Code's `$.session.surfaces()`, to choose between the pane and the question dialog.
- Its two settings (`holdMinutes`, `maxCommandChars`), which Claude Code hands to the mod when it loads.

### What leaves Holdpane

- The pane on your screen, and a toast when you press Proceed.
- When it has to choose another way because no pane can be shown, one line in Claude Code's debug log (`$.ui.log`, to the debug log only) saying why.
- Where no pane can be shown (Remote Control, or only screens that place no panes), a question in Claude Code's own dialog, of at most about 1000 characters: what the command would do (with the paths), a note, the first 240 characters of the command, Cancel and Proceed. Claude Code carries it to the app connected to that session; Holdpane opens no connection of its own.
- When it refuses a command, a short text that Claude Code hands to Claude like any tool result, for example: *"Holdpane held this command and did not run it: the user pressed Cancel. It would have: delete 5 files (about 402 B). Do not retry it unless the user asks you to."* It holds the reason and what the command would have done. Holdpane sends nothing else anywhere and stores nothing itself; what Claude Code does with the question and with this text is Claude Code's own matter.

## What is different from the original

The original is a good small example, written for macOS and Linux. This version:

- **Hooks PowerShell and Monitor too**, and reads PowerShell syntax: parameter abbreviations, `-Recurse:$false`, `-WhatIf`, backtick line continuation, script blocks like `try{...}`, comments, here-strings, `Start-Process`, nested `powershell -Command` and `cmd /c`.
- **Finds its tools on Windows** instead of assuming them. It locates Git's `bash`, `find`, `du` and `sleep` through `git --exec-path`. On a normal Windows PATH, `find` is the Windows `find` and `bash` can be the WSL launcher, which would measure wrongly.
- **Measures PowerShell natively** with `powershell.exe`. Paths travel as ASCII JSON on stdin, so umlauts survive and nothing in a path can run as code. Junctions and symbolic links are counted, not followed.
- **Fails closed.** Every hook has a `.catch`: if the mod itself throws, the command is refused instead of slipping through, and the refusal says why (the cause, where Holdpane knows it) and tells Claude to ask you. Command lines over 8000 characters (a setting, at most 16000) are held unread. The reading is linear in the length of the line, and shells nested in shells (`pwsh -c pwsh -c ...`) may read at most twice the line in all; deeper nesting is held unread. The slowest case found takes under 0.1 seconds at 16000 characters on a desktop PC.
- <a id="measuring-only-reads"></a>**Measuring only reads.** The measuring happens before you answer Holdpane's question. In the tested version (Claude Code 2.1.337), Claude Code's own permission question comes first in the terminal and in Remote Control when the tool needs one, and Holdpane's follows; in `claude -p`, which has nobody to ask, Holdpane ran before the permission check in the test. So it never runs a project's own tools (a migration status command loads your project's code) and it starts Git with `core.fsmonitor=false` and `--no-optional-locks`, so `git status` does not rewrite the index. Network paths (`\\server\share`) and provider paths (`FileSystem::...`) are not touched.
- **Reads the command line properly.** It splits at `;`, `|`, `&&`, `||`, `&` and line breaks, but not inside quotes. Quotes in comments, heredocs and here-strings don't confuse it, and if a quote is left open it reads the line again without regard to quotes. It is still not a shell parser: *Known limits* lists the ways of writing a command that it misses.

## Requirements

- Claude Code with mods support (the original names 2.1.287 or later). Tested with **2.1.337** (0.3.4 with 2.1.310).
- **Windows:** Git for Windows (it brings `bash`, `find`, `du`, `sleep`) and Windows PowerShell 5.1, which is part of Windows and does the measuring. Tested on Windows 11 with Git 2.55; the PowerShell cases were checked again with PowerShell 7.7 installed.
- macOS and Linux: the Bash part is the original's and should work as before; this version has not been tested there. The PowerShell part uses `pwsh`.
- No packages to install, no configuration.

## How far to trust it

This is a safety net, not a permission system. It reads the text of a command, it does not run a shell parser, and it cannot see what a script does. Use [permission rules](https://code.claude.com/docs/en/settings) for a hard block.

It has been tested on a real Windows setup, including live sessions with Claude Code. Version 0.3.5 was reviewed by two AI reviewers working independently (Claude and OpenAI Codex), then given an AI security review by both, and the fixes were checked again. That is **not** an independent security audit.

Known limits:

- Not recognised: `Invoke-Expression`, `eval`, `[IO.Directory]::Delete`, scripts and functions that delete by themselves, `find -delete` and `find -exec rm`, commands inside `$(...)` or aliases, a backslash-escaped space in a Bash program path (`Program\ Files`).
- Not recognised either, because Holdpane does not find where the command starts: a command after the Bash keywords `if`, `elif`, `while`, `until` or `coproc`, inside `case ... esac` or a function body; a command name with quotes or a backslash in it (`r"m"`, `'r'm`, `r\m`, `g"it"`); programs in front of the command that Holdpane does not know (`strace`, `taskset`, `runuser`, `winpty`, `su -c`, `script -c` and the like). In PowerShell: a command after more than two chained assignments (`$a = $b = $c = Remove-Item ...`), inside `Write-Output (...)`, and PowerShell 7's `? :` and `??` operators. Right after `sudo` or `doas`, a program path with `=` in it (`sudo ./x=1/rm -rf src`) is read as a variable assignment and skipped.
- Only the first risky part of a line is measured. The pane says so ("only the first of 2 risky parts was measured"), and Proceed runs the whole line: in `rm -rf build⏎git push --force` the force push is not measured.
- Mapped network drives (`Z:\`) and a session folder on a network share are measured like local folders, so the measuring reaches the share before you answer. Only `\\server\share`, `//server/share` and provider paths are left alone.
- `Remove-Item` through a pipeline and `del /s` are held but not measured. `-Include`, `-Exclude` and `-Filter` are not applied when counting.
- Git Bash re-parses arguments at start, so a Bash path with `'` or `{}` may be reported as "not found". The command is still held.
- A Git filter (`filter.<name>.clean`) from a changed `.git/config` could run code during `git status`. Claude Code protects `.git`, so this is theoretical.
- `git` and `powershell.exe` are found through PATH, not by fixed paths.
- Without a screen and without a question dialog (`claude -p`), every held command is refused at once, because nobody can be asked.
- If a question in Remote Control goes unanswered for the wait time, Holdpane refuses the command, but the question stays open in the app; answering it late does nothing (tested). Whether Claude Code can withdraw it is not known.
- A `rm` or `Remove-Item` on a target that does not exist passes without a pane. If the target appears between the check and the run, it is deleted unasked.

## Support

Questions, bugs, and commands that should have been held: [open an issue](https://github.com/FlyinSteve/holdpane/issues). Security problems: see [SECURITY.md](SECURITY.md). To help, see [CONTRIBUTING.md](CONTRIBUTING.md); changes are listed in [CHANGELOG.md](CHANGELOG.md).

If Holdpane has stopped a command you were glad not to run, a star on GitHub helps other people find it.

## Deutsch (Kurzfassung)

**Holdpane** hält riskante Befehle an, bevor sie laufen, und zeigt, was sie treffen würden: `rm -rf`, `Remove-Item -Recurse -Force`, `git reset --hard`, `git clean`, Force-Push und Migrationen. In einer Pane siehst du die betroffenen Dateien mit Anzahl und Größe und entscheidest mit **Proceed** oder **Cancel**. Cancel ist vorausgewählt (Taste 2); Proceed hat bewusst keine Taste.

Gegenüber dem Original (macOS/Linux) funktioniert es mit **Bash und PowerShell unter Windows**: Es findet Git-Bash, `find` und `du` selbst, misst PowerShell-Löschungen nativ (Umlaute, Junctions, `C:\`-Pfade), liest auch mehrzeilige und verschachtelte Befehle und **lehnt einen Befehl ab, wenn der Mod selbst einen Fehler hat**. Die Messung liest nur: Sie führt keine Werkzeuge deines Projekts aus, bevor du geantwortet hast.

Installation im Claude-Code-Terminal: `/plugin install holdpane --marketplace FlyinSteve/holdpane`

Updates: Für diesen Marketplace (`flyinsteve-mods`) ist das automatische Update in Claude Code standardmäßig aus. Einschalten unter `/plugin` → **Marketplaces** → `flyinsteve-mods` → Auto-Update, von Hand aktualisieren mit `claude plugin update holdpane@flyinsteve-mods`. Über neue Versionen informiert dich GitHub, wenn du das Repo mit **Watch → Custom → Releases** beobachtest. Holdpane selbst fragt nie nach Updates; Einzelheiten unter *Updating*.

Es startet nur `git`, `bash`, `find`, `du`, `sleep` und `powershell.exe`, und nur zum Lesen. Es baut keine Netzverbindung auf, hat keine Telemetrie, liest keine Zugangsdaten (nur die Umgebungsvariable `OS`, um Windows zu erkennen) und speichert nichts. Lehnt es einen Befehl ab, bekommt Claude wie bei jedem Tool-Ergebnis einen kurzen Text mit dem Grund und dem, was der Befehl getan hätte. Es ist ein Sicherheitsnetz, kein Berechtigungssystem: Harte Sperren gehören in die Permission-Regeln. Die Grenzen stehen oben unter *Known limits*.

Ohne Bildschirm fragt Holdpane nach: In einer Remote-Control-Sitzung stellt es die Frage im Fragedialog von Claude Code in der App (nur genau die Auswahl „Proceed (run it)“ führt den Befehl aus, jede andere Antwort lehnt ab), bei `claude -p` lehnt es sofort ab und nennt den Grund. Die Wartezeit beträgt standardmäßig 3 Minuten und lässt sich einstellen (`holdMinutes` in `/config`), ebenso die Länge, ab der eine Befehlszeile ungelesen angehalten wird (`maxCommandChars`, höchstens 16000). Ein `rm` oder `Remove-Item` auf ein Ziel, das nicht existiert, läuft nur dann ohne Pane durch, wenn es im Bash- oder PowerShell-Werkzeug als einziger Befehl auf der Zeile steht und schlicht geschrieben ist (nur ASCII-Leerzeichen, ohne Anführungszeichen, Backslash, Platzhalter, Umleitung oder Verschachtelung) und die Messung sauber durchlief; was Holdpane nicht sicher messen kann, nennt es nie „nothing“; dazu gilt der Hinweis auf das Zeitfenster unter *Known limits*.

Hat Holdpane dir einen Befehl erspart, hilft ein Stern auf GitHub anderen, es zu finden.

## License and credits

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Based on "Blast Radius", Copyright 2026 Anthropic PBC, from [anthropics/claude-code-playground](https://github.com/anthropics/claude-code-playground). Modifications Copyright 2026 FlyinSteve. Not affiliated with or endorsed by Anthropic. Git is a trademark of Software Freedom Conservancy; PowerShell and Windows are trademarks of Microsoft.
