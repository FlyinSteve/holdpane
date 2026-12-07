// Based on Blast Radius from anthropics/claude-code-playground (Apache-2.0,
// Copyright 2026 Anthropic PBC). Changed for Windows and PowerShell.
//
// Holdpane: holds a risky Bash or PowerShell command and shows what it would change.
//
// tool.call (Bash, PowerShell): if the command is risky, work out its blast
// radius, open a pane with Proceed and Cancel, and hold the call until one is
// pressed. A hook that fails is skipped by the host and the tool then runs, so
// both registrations carry a `.catch` that refuses in the hook's place.
// ui.render (Pane): draws the report. If the surface won't place the pane (a
// narrow terminal), the same report is drawn in the AbovePrompt band instead.
//
// Where the answer comes from: a pane where a surface draws it (terminal, desktop
// app). With no surface (Remote Control, `claude -p`) the host refuses a pane that
// nobody could answer, so Holdpane asks in Claude Code's own question dialog
// (`$.ui.ask`), which the Remote Control app shows; where that does not exist
// either (`claude -p`) it refuses at once and says why. The wait time and the
// longest command read are the two `userConfig` settings of plugin.json.
//
// Holding: a hook has 10 s of its own time, but time spent inside a `$` call is
// free. So the hold loop waits on a short `$.process.run` of a sleep until a
// button's onPress sets the decision. ($.clock.sleep would use up the budget.)
//
// Measuring happens BEFORE the user has answered, so it only reads: it never runs
// the project's own tools (migration status commands run project code), and git
// runs with fsmonitor off.
//
// Windows: the tools are looked up, not assumed. Bash measuring runs in Git's
// bash (found through `git --exec-path`), and its scripts put /usr/bin first on
// PATH, so `find` is not the Windows find. PowerShell measuring runs in
// powershell.exe, with the paths passed as ASCII JSON on stdin, never as source.
//
// The host reads `on(...)` and `$.noun.method(...)` from source, so they are
// spelled literally, and helpers that take `$` are top-level functions.

const PANE_ID = "holdpane";
const POLL_SECONDS = "0.25";
const STALE_SLACK_MS = 30 * 1000;
const LIST_MAX = 10;
// Two settings (plugin.json `userConfig`, shown in /config). The defaults and the
// bounds live here as well, so a missing or odd value never leaves the hold
// without a limit.
const DEFAULT_HOLD_MINUTES = 3;
const HOLD_MINUTES_RANGE = [0.5, 15];
// Claude Code lets a hook spend 20 minutes in `$` calls on tool.call, and the pane waits in
// `$.process.run` pauses. A call that first waits behind another held one and then shows its own
// pane could need twice the wait time, so every call has one budget from its first `$` call:
// its own deadline is the earlier of "shown + wait time" and "start + 19 minutes".
const CALL_BUDGET_MS = 19 * 60 * 1000;
// Longer command lines are held without being read: the reading is where a
// pathological input could cost time, and no real risky command is this long. The reading is
// linear in the length of the line, and shells nested in shells (`pwsh -c pwsh -c ...`) may read
// at most twice the line in all (see classify). Measured on a desktop PC: under 0.1 s for the
// slowest line found at 16000 characters (the host gives a hook 10 s of its own time). The test
// file checks this bound.
const DEFAULT_MAX_COMMAND = 8000;
const MAX_COMMAND_RANGE = [1000, 16000];
// git for the measuring: fsmonitor runs a program named in the repository's config, and
// --no-optional-locks keeps `git status` from writing a refreshed index.
const GIT = ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];

// The call being held, or null. One at a time: Bash calls in a turn run in order.
let held = null;
// The settings, set once when the module loads (see applySettings).
let holdLimitMs = DEFAULT_HOLD_MINUTES * 60 * 1000;
let maxCommand = DEFAULT_MAX_COMMAND;
// Where bash, sleep and PowerShell live on this machine; looked up on first use.
let tools = null;

export function register(on, options) {
  applySettings(options);
  on("tool.call", { tool: "Bash" }, async ($, e, next) => hold($, e, next, "bash")).catch(($, e, next) => refuse(e, next));
  on("tool.call", { tool: "PowerShell" }, async ($, e, next) => hold($, e, next, "ps")).catch(($, e, next) => refuse(e, next));
  // Monitor runs a shell command too; which shell is not known here, so it is read as both, and a
  // risky Monitor command always gets the pane (canPass is not used for it).
  on("tool.call", { tool: "Monitor" }, async ($, e, next) => hold($, e, next, "any")).catch(($, e, next) => refuse(e, next));

  on("ui.render", { component: "Pane" }, ($, e, next) => {
    if (e.requestId !== PANE_ID || held === null || held.report === null) {
      return next(e);
    }
    return draw($.ui.resolve(e), held);
  });

  on("ui.render", { component: "AbovePrompt" }, ($, e, next) => {
    if (held === null || held.report === null || held.where !== "band") {
      return next(e);
    }
    return draw($.ui.resolve(e), held);
  });
}

/** What the `.catch` answers when the hook itself failed: refuse, unless the command was already let through. */
function refuse(e, next) {
  return next.called ? next(e) : { deny: "Holdpane hit an unexpected error, so it did not run this command. This is a safety stop, not a judgement of the command. Tell the user what you wanted to run and let them decide; do not retry it unless they ask you to." };
}

/**
 * Takes the two settings from the `options` the host hands to `register`: the values of
 * the manifest's `userConfig` fields, defaults filled in. Only a number counts: anything else
 * (a missing value, null, an empty string, a boolean, text) is the default, so that a stray
 * value never becomes the lowest bound. A number outside its bounds, infinity included, is
 * moved to the nearest bound.
 */
function applySettings(options) {
  const pick = (name, fallback, [low, high]) => {
    const n = options?.[name];
    return typeof n === "number" && !Number.isNaN(n) ? Math.min(high, Math.max(low, n)) : fallback;
  };
  holdLimitMs = Math.round(pick("holdMinutes", DEFAULT_HOLD_MINUTES, HOLD_MINUTES_RANGE) * 60 * 1000);
  maxCommand = Math.round(pick("maxCommandChars", DEFAULT_MAX_COMMAND, MAX_COMMAND_RANGE));
}

/** A line for the debug log only: where Holdpane chose another way, and why. Never throws. */
function debugLog($, text) {
  try {
    $.ui.log(`Holdpane: ${text}`, { to: "debug" });
  } catch {
    // no log to write to
  }
}

/** "3 minutes", "30 seconds": the wait time as the refusal texts say it. */
function waitText(ms) {
  if (ms < 60000) {
    return `${Math.round(ms / 1000)} seconds`;
  }
  const minutes = Math.round((ms / 60000) * 10) / 10;
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

// What canPass accepts, spelled as plain as possible so that the shell, PowerShell and
// Holdpane read a word the same way: no quotes, no backslash, no ~ ^ ` $ @, no wildcard
// * ? [, no + and no comma. A target may begin with a drive letter and a slash (C:/x).
const SIMPLE_TARGET = /^(?:[A-Za-z]:\/)?[A-Za-z0-9_./][A-Za-z0-9_./-]*$/;
const SIMPLE_VALUE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const SIMPLE_OPTION_BASH = /^--?[A-Za-z][A-Za-z-]*$/;
const SIMPLE_OPTION_PS = /^-[A-Za-z]+$/;

// The white space a plain line may have at its start and end. Bash reads a carriage return as part
// of a word, so only PowerShell may have one there. Between the words only a space or a tab counts.
const PLAIN_EDGE = { bash: " \t\n", ps: " \t\r\n" };
const PLAIN_CORE = /^[!-~]+(?:[ \t]+[!-~]+)*$/; // printable ASCII words, split by spaces or tabs only

/**
 * Whether the whole command line, exactly as written, is a plain `rm` (in PowerShell `Remove-Item`
 * or one of its aliases): the command, then options and targets made of simple characters only
 * (see SIMPLE_TARGET), separated by ASCII spaces or tabs. Returns the targets as written, or null
 * when the line is anything else. The text is not trimmed with JavaScript's idea of white space:
 * Bash reads a no-break space or an em space as part of a name, so such a line is not plain.
 * Plain means: no redirect, no second command, no nesting (`sudo`, `bash -c`, `cmd /c`, ...) and
 * nothing the shell could read as a different name than the one Holdpane measured.
 */
function isPlain(text, shell) {
  const s = String(text);
  const edge = shell === "ps" ? PLAIN_EDGE.ps : PLAIN_EDGE.bash;
  let start = 0;
  let end = s.length;
  while (start < end && edge.includes(s[start])) {
    start += 1;
  }
  while (end > start && edge.includes(s[end - 1])) {
    end -= 1;
  }
  const core = s.slice(start, end);
  if (!PLAIN_CORE.test(core)) {
    return null;
  }
  const asPs = shell === "ps";
  const words = core.split(/[ \t]+/);
  if (asPs ? !PS_REMOVE.has(words[0].toLowerCase()) : words[0] !== "rm") {
    return null;
  }
  const targets = [];
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    if (!(asPs ? SIMPLE_OPTION_PS : SIMPLE_OPTION_BASH).test(word)) {
      if (!SIMPLE_TARGET.test(word)) {
        return null;
      }
      targets.push(word);
      continue;
    }
    if (!asPs) {
      continue; // rm -rf, --force: options of rm take no value
    }
    // PowerShell: read the parameter the way the classifier does, so its value is not taken for a target.
    const name = word.slice(1).toLowerCase();
    if (isParam(name, "path", 2) || isParam(name, "literalpath", 1)) {
      i += 1;
      if (!SIMPLE_TARGET.test(words[i] ?? "")) {
        return null;
      }
      targets.push(words[i]);
    } else if (!isParam(name, "recurse", 1) && !isParam(name, "force", 2) && !isParam(name, "whatif", 2) && PS_VALUE_PARAMS.some((n) => n.startsWith(name))) {
      i += 1;
      if (!SIMPLE_VALUE.test(words[i] ?? "")) {
        return null;
      }
    }
  }
  return targets;
}

/**
 * The one place that lets a risky command through without a pane (the rule: a `rm` or
 * `Remove-Item` whose targets do not exist has nothing to lose). It says yes only when
 * all of this holds, and every other case is held:
 *  - the tool is Bash or PowerShell; a Monitor command always gets the pane, because the
 *    shell it runs in is not known here;
 *  - the measuring is complete: it found nothing for every target (`report.nothing`,
 *    which the measuring sets only for a clean run with a well-formed result);
 *  - the whole raw command text is plain (see isPlain);
 *  - the targets read from those words are exactly the ones that were measured. There may
 *    be several; each one must be plain and found missing.
 */
function canPass(text, shell, risk, report) {
  if (shell !== "bash" && shell !== "ps") {
    return false;
  }
  if (report === null || report.nothing !== true || risk.kind !== "rm" || risk.piped === true || risk.unmeasurable === true || (risk.dir ?? null) !== null || risk.shell !== shell) {
    return false;
  }
  const targets = isPlain(text, shell);
  if (targets === null) {
    return false;
  }
  const measured = risk.targets.map((t) => (typeof t === "string" ? t : t.p));
  return targets.length > 0 && targets.length === measured.length && targets.every((t, i) => t === measured[i]);
}

// The two choices of the question dialog. Cancel comes first, so that a first or default pick
// never runs the command. The Proceed label is longer than the word on purpose: the dialog
// hands back typed "Other" text in the same way as a chosen label, and typing just "Proceed"
// (or "yes", "ok", "go") must not count as consent.
const ASK_CANCEL = "Cancel";
const ASK_PROCEED = "Proceed (run it)";
const ASK_MAX_CHARS = 1000;

// Characters that would hide or rearrange text in the pane, the question or the refusal: control
// characters (Unicode class Cc, tab excepted), format characters (Cf: zero-width spaces and joiners,
// the soft hyphen, the byte order mark, the bidirectional marks, embeddings, overrides and isolates,
// tag characters), line and paragraph separators (Zl, Zp) and every space but the plain one (Zs:
// no-break space, em space, ideographic space ...). They are shown as \uXXXX, beyond the BMP as
// \u{XXXXX} (a line break as \n, \r).
const HIDDEN_CHARS = /(?!\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|(?! )\p{Zs}/gu;

/** `text` with every hidden character written out, so a name or a command shows what it really holds. */
function visible(text) {
  return String(text).replace(HIDDEN_CHARS, (c) => {
    if (c === "\n") {
      return "\\n";
    }
    if (c === "\r") {
      return "\\r";
    }
    const code = c.codePointAt(0).toString(16);
    return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
  });
}

/** `text` cut to `max` characters, saying how many were cut. A surrogate pair is not split. */
function clip(text, max) {
  const s = String(text);
  if (s.length <= max) {
    return s;
  }
  const cut = /[\ud800-\udbff]/.test(s[max - 1]) ? max - 1 : max;
  return `${s.slice(0, cut)} … (${s.length - cut} more characters)`;
}

/** Text from the command or the measuring as it may be shown: hidden characters written out, then cut. */
function shown(text, max) {
  return clip(visible(text), max);
}

/** The question: what the command would do, the command set apart on its own lines, and the ask; under ASK_MAX_CHARS. */
function questionText(mine) {
  const note = mine.report.note ? ` ${shown(mine.report.note, 280)}` : "";
  return `Holdpane held a command. It would ${shown(mine.report.summary, 280)}.${note}\n\nCommand:\n${shown(mine.command, 240)}\n\nRun it?`;
}

/**
 * Asks in Claude Code's own question dialog, where no pane can be shown (Remote
 * Control: the app answers). Gives up at the deadline; the dialog may stay open
 * after that, its late answer is then ignored. Only the exact Proceed choice runs the
 * command; a refused ask is `noask`, and a throw is the caller's error path.
 */
async function askInstead($, mine, signal, stillMine) {
  let outcome = null;
  $.ui.ask(questionText(mine), { options: [ASK_CANCEL, ASK_PROCEED], header: "Holdpane" }).then(
    (answer) => {
      outcome = answer === ASK_PROCEED ? "proceed" : "cancel"; // anything but the Proceed label, typed "Other" text included, refuses
    },
    () => {
      outcome = "noask"; // no dialog in this session (claude -p), or it was dismissed
    },
  );
  while (outcome === null) {
    if (signal.aborted) {
      return "interrupted";
    }
    if (!stillMine()) {
      return "taken";
    }
    if ((await $.clock.now()) >= mine.deadline) {
      return "timeout";
    }
    await pause($);
  }
  return outcome;
}

/** The first risky part of the line and how many risky parts it has; Monitor is read as Bash, then as PowerShell. */
function classifyLine(text, shell) {
  for (const as of shell === "any" ? ["bash", "ps"] : [shell]) {
    const all = [];
    const risk = classify(text, as, null, all);
    if (risk !== null) {
      return { risk, parts: Math.max(1, all.length) };
    }
  }
  return { risk: null, parts: 0 };
}

/**
 * The report as it may be shown. "Nothing" is said only where it is known: an `rm` that found no
 * file says so only when the whole line is plain (see isPlain) and the measuring finished cleanly,
 * and a line with more than one risky part says that only the first one was measured. For Monitor
 * the shell is not known, so a search that found nothing is not called nothing either.
 */
function honest(report, text, shell, risk, parts) {
  if (parts > 1) {
    const note = `The line has ${parts} risky parts. Holdpane measured only the first one, so it can't tell what the whole line would change.`;
    return report.empty === true
      ? { ...report, summary: `${risk.label} (only the first of ${parts} risky parts was measured)`, lines: [], more: 0, note }
      : { ...report, summary: `${report.summary} (only the first of ${parts} risky parts was measured)`, note: `${note} ${report.note ?? ""}`.trim() };
  }
  if (report.empty === true && risk.kind === "rm" && !(shell !== "any" && report.nothing === true && isPlain(text, risk.shell) !== null)) {
    const note = shell === "any"
      ? "Found no file under these names, but Monitor's shell is not known here, so the names may lead elsewhere when it runs."
      : report.nothing === true
      ? "Found no file under these names, but the command is not written plainly, so the shell may read the names differently than Holdpane did."
      : "Found no file under these names, but the measuring did not finish cleanly (a folder it could not read or a path too long to look at, for example), so it can't tell what the command would delete.";
    return { ...report, summary: `${risk.label} (could not measure it)`, lines: [], more: 0, note };
  }
  return report;
}

async function hold($, e, next, shell) {
  const text = String(e.command ?? "");
  const { risk, parts } = classifyLine(text, shell);
  if (risk === null) {
    return next(e);
  }
  const limitMs = holdLimitMs;
  // The call's budget runs from its first `$` call: the time in the queue, the measuring and the
  // answer together stay within CALL_BUDGET_MS (the reading above is the hook's own time).
  const entered = await $.clock.now();
  // One hold at a time. If another risky call is already held (a subagent's,
  // say), wait until it is answered, but no longer than the wait time. `held` is
  // claimed with no await between the check and the claim, so two waiting calls
  // can't both get through.
  let since = entered;
  const waitStart = since;
  while (held !== null) {
    if (next.signal.aborted) {
      return { deny: "Holdpane held this command and did not run it: the turn was interrupted. Do not retry it unless the user asks you to." };
    }
    if (since - held.since > held.limitMs + STALE_SLACK_MS) {
      held = null; // the call that claimed it is gone without releasing it
      break;
    }
    if (since - waitStart > limitMs) {
      return { deny: `Holdpane did not run this command: another held command is still waiting for the user's answer (waited ${waitText(limitMs)}). Tell the user that two commands are waiting; do not retry this one unless they ask you to.` };
    }
    await pause($);
    since = await $.clock.now();
  }
  // `deadline` is the one time by which the answer must be in: it is fixed when the pane or
  // the question is shown, and every wait and the last look before `next(e)` use it.
  const mine = { command: text, risk, report: null, decision: null, where: "pane", paneOpen: false, since, deadline: null, cut: false, limitMs, errorText: "", kept: false };
  held = mine;
  const stillMine = () => held === mine;

  let opened = { isPlaced: false };
  let decision;
  let summary = risk.label;
  try {
    await findTools($);
    // Measure where the command will run: the session folder, moved by any
    // `cd dir &&` or `git -C dir` earlier in the same command line.
    const sessionCwd = await $.session.cwd();
    let cwd = sessionCwd;
    let away = false; // the folder is a network or provider path: not touched before the answer
    if (risk.dir) {
      if (untouchable(risk.dir)) {
        away = true;
      } else {
        try {
          cwd = await resolveDir($, sessionCwd, risk.dir, risk.shell);
        } catch {
          cwd = null; // no tool to look the folder up with: the pane still opens and says so
        }
      }
    }
    const report = away
      ? { summary: `${risk.label} in ${risk.dir}`, lines: [], note: `${risk.dir} is a network or provider path. I don't touch those before you answer, so I can't tell what this would change.` }
      : cwd === null
        ? { summary: `${risk.label} in ${risk.dir}`, lines: [], note: `Couldn't find the folder ${risk.dir}, so I couldn't measure what this would change.` }
        : await measure($, risk, cwd);
    mine.report = honest(report, text, shell, risk, parts);
    summary = mine.report.summary;

    if (canPass(text, shell, risk, report)) {
      // Nothing to lose (see canPass): no hold. The last look before `next(e)` is below.
      mine.decision = "pass";
    } else if (next.signal.aborted) {
      mine.decision = "interrupted"; // the user interrupted during the measuring: show nothing
    } else {
      // Where can the answer come from? A pane needs a surface that draws it (terminal,
      // desktop app). With none (Remote Control, `claude -p`) the host refuses the pane,
      // and the question goes to Claude Code's own dialog, which the app answers.
      const surfaces = await $.session.surfaces();
      let ask = surfaces.length === 0;
      if (!ask) {
        try {
          opened = await $.ui.open({ id: PANE_ID, title: "Holdpane", focus: true, rows: paneRows(mine.report, text) });
          mine.paneOpen = true;
        } catch (error) {
          ask = true; // the host says nobody could answer a pane: ask in the dialog instead
          debugLog($, `the pane could not be opened, asking in the question dialog instead: ${visible(String(error?.message ?? error).slice(0, 300))}`);
        }
      }
      if (!ask && !opened.isPlaced && !surfaces.includes("terminal")) {
        // The pane waits unseen: the surfaces that are attached place no panes, and the band
        // above the prompt is drawn only in the terminal. Close it and ask in the dialog.
        ask = true;
        debugLog($, `the pane was not placed (${visible(String(opened.reason ?? "no reason given").slice(0, 300))}) and there is no terminal for the band, asking in the question dialog instead`);
        try {
          await $.ui.close({ id: PANE_ID });
          mine.paneOpen = false;
        } catch {
          // nothing to close, or it stays; the finally below tries again
        }
      }
      mine.since = await $.clock.now(); // the wait time runs from here, so a waiting call must not take over before that
      // The wait time, but never past the call's budget (a call that waited in the queue has less left).
      mine.deadline = Math.min(mine.since + limitMs, entered + CALL_BUDGET_MS);
      mine.cut = mine.deadline < mine.since + limitMs;
      if (next.signal.aborted) {
        mine.decision = "interrupted"; // interrupted while the pane was opening: do not leave a question behind
      } else if (ask) {
        mine.where = "ask";
        mine.decision = await askInstead($, mine, next.signal, stillMine);
      } else {
        if (!opened.isPlaced) {
          mine.where = "band";
        }
        $.ui.invalidate("ui.render");
        while (mine.decision === null) {
          if (next.signal.aborted) {
            mine.decision = "interrupted";
            break;
          }
          if (!stillMine()) {
            mine.decision = "taken";
            break;
          }
          if ((await $.clock.now()) >= mine.deadline) {
            mine.decision = "timeout";
            break;
          }
          await pause($);
        }
      }
    }
  } catch (error) {
    mine.errorText = String(error?.message ?? error).slice(0, 200);
    mine.decision = "error"; // anything unexpected refuses the command
  } finally {
    decision = mine.decision;
    // Close this call's pane before releasing the hold, so the next call's
    // pane can't be the one that gets closed. A pane that was not placed waits
    // unseen and could appear later, so it is closed too. If the hold was taken
    // over as stale, the pane belongs to the new holder and is left alone.
    if (held === mine) {
      if (mine.paneOpen) {
        try {
          await $.ui.close({ id: PANE_ID });
        } catch {
          // the pane is already gone
        }
      }
      if (held === mine) {
        held = null;
        mine.kept = true; // this call held the hold until it let go of it itself
      }
    }
    try {
      $.ui.invalidate("ui.render");
    } catch {
      // nothing to redraw
    }
  }

  if (decision === "proceed" && (await $.clock.now()) >= mine.deadline) {
    decision = "timeout"; // an answer that came in during the last pause, past the deadline
  }
  // The last look, with no await between it and `next(e)`: closing the pane and reading the clock
  // took time, and the turn may have been interrupted or the hold taken over meanwhile. Neither an
  // interrupted turn nor a call that lost its hold runs the command, on any way to `next(e)`.
  if (decision === "pass" || decision === "proceed") {
    if (next.signal.aborted) {
      decision = "interrupted";
    } else if (!mine.kept) {
      decision = "taken";
    }
  }
  if (decision === "pass") {
    return next(e);
  }
  if (decision === "proceed") {
    try {
      // A toast that fails (no screen) must not undo the user's Proceed.
      Promise.resolve($.ui.toast("Holdpane: running it")).catch(() => {});
    } catch {
      // no toast here
    }
    return next(e);
  }
  const why = {
    cancel: "the user pressed Cancel",
    timeout: mine.cut
      ? `no answer in time: Holdpane gives a command at most ${waitText(CALL_BUDGET_MS)} in all, and this one first waited ${waitText(mine.since - entered)} behind another held command and for the measuring`
      : `no answer within ${waitText(limitMs)}`,
    interrupted: "the turn was interrupted",
    taken: "another held command took over before it was answered",
    error: `Holdpane hit an error while holding it${mine.errorText === "" ? "" : ` (${visible(mine.errorText)})`}`,
    noask: "the user can't be asked here (this session has no screen and no question dialog, for example claude -p) or the question was dismissed",
  }[decision] ?? "no answer was recorded";
  // After an error or when nobody can be asked, the command was not judged: say so, and who decides.
  const hint = decision === "error" || decision === "noask" || decision === "taken" ? " This is a safety stop, not a judgement of the command. Tell the user what you wanted to run and let them decide." : "";
  return {
    deny: `Holdpane held this command and did not run it: ${why}. It would have: ${shown(summary, 300)}.${hint} Do not retry it unless the user asks you to.`,
  };
}

// ---- Where the tools are ----------------------------------------------------

/**
 * Looks up bash, sleep and PowerShell. Never throws. On Windows the plain name
 * `bash` can be the WSL launcher, so without Git's bash there is none (null) and the
 * result is not kept: the next call looks again.
 */
async function findTools($) {
  if (tools !== null) {
    return tools;
  }
  const found = { win: false, bash: "bash", sleep: ["sleep", POLL_SECONDS], ps: "pwsh" };
  let complete = true;
  try {
    found.win = (await $.env.get("OS")) === "Windows_NT";
    if (found.win) {
      found.ps = "powershell.exe";
      found.bash = null;
      complete = false;
      const git = await $.process.run(["git", "--exec-path"], { timeoutMs: 5000 });
      const exec = git.stdout.trim().replace(/[\\/]+$/, "");
      const root = exec.replace(/[\\/](?:(?:mingw64|mingw32|clangarm64)[\\/])?libexec[\\/]git-core$/i, "");
      if (git.exitCode === 0 && root !== exec) {
        const usr = `${root}/usr/bin`;
        const probe = await $.process.run([`${usr}/bash.exe`, "-c", "echo ok"], { timeoutMs: 8000 });
        if (probe.exitCode === 0 && probe.stdout.trim() === "ok") {
          found.bash = `${usr}/bash.exe`;
          found.sleep = [`${usr}/sleep.exe`, POLL_SECONDS];
          complete = true;
        }
      }
    }
  } catch {
    // keep what was found
  }
  try {
    await $.process.run(found.sleep, { timeoutMs: 5000 });
  } catch {
    found.sleep = [found.ps, "-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Milliseconds 250"];
  }
  if (complete) {
    tools = found;
  }
  return found;
}

async function pause($) {
  const t = await findTools($);
  await $.process.run(t.sleep, { timeoutMs: 5000 });
}

/** JSON that is pure ASCII, so no code page can change a path on its way into PowerShell. */
function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

async function runBash($, script, args, init) {
  const t = await findTools($);
  if (t.bash === null) {
    throw new Error("Git's bash was not found, so the paths can't be measured with it");
  }
  return await $.process.run([t.bash, "-c", script, "holdpane", ...args], init);
}

// The script has single quotes only and no line breaks that matter, so the command
// line survives Windows argument quoting. Its input arrives as ASCII JSON on stdin.
async function runPowerShell($, script, input, init) {
  const t = await findTools($);
  return await $.process.run([t.ps, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { ...init, stdin: asciiJson(input) });
}

// ---- Cutting a command line apart ---------------------------------------------

/**
 * Cuts a command line at `;` `|` `&&` `||` and line breaks, in Bash also at a single `&`,
 * in PowerShell also at the braces of a script block. Nothing is cut inside quotes, and a
 * brace that sits inside a word (`C:\x\{guid}`, `${env:TEMP}`, `@{a=1}`) is not a block.
 * Comments, Bash heredocs and PowerShell here-strings are text, not commands: their quotes
 * are skipped. Returns { parts, open }; `open` is true when a quote was never closed, which
 * means the scan lost track, and the caller then also reads the line without regard to quotes.
 */
function splitCommand(command, shell) {
  const ps = shell === "ps";
  const parts = [];
  const blocks = []; // for each open `{`: whether it was cut at (a block) or part of a word
  const heredocs = []; // Bash: delimiters whose bodies start after the current line
  let cur = "";
  let quote = null;
  const cut = () => {
    parts.push(cur);
    cur = "";
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const after = command[i + 1];
    const before = command[i - 1];
    if (quote !== null) {
      cur += ch;
      if (ch === "`" && ps && quote === "\"" && after !== undefined) {
        cur += after;
        i += 1;
      } else if (ch === "\\" && !ps && quote === "\"" && after !== undefined) {
        cur += after;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "#" && (i === 0 || /[\s;|&(]/.test(before))) {
      const end = command.indexOf("\n", i); // a comment runs to the end of the line
      i = end < 0 ? command.length : end - 1;
    } else if (ps && ch === "<" && after === "#") {
      const end = command.indexOf("#>", i + 2); // <# block comment #>
      i = end < 0 ? command.length : end + 1;
    } else if (ps && ch === "@" && (after === "'" || after === "\"") && /^[ \t]*\r?\n/.test(command.slice(i + 2, i + 40))) {
      const close = command.indexOf(`\n${after}@`, i + 2); // @' here-string '@
      const stop = close < 0 ? command.length : close + 3;
      cur += command.slice(i, stop);
      i = stop - 1;
    } else if (!ps && ch === "<" && after === "<" && command[i + 2] !== "<") {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z0-9_.-]+))/.exec(command.slice(i, i + 200));
      if (m === null) {
        cur += ch;
      } else {
        heredocs.push({ delim: m[2] ?? m[3] ?? m[4], strip: m[1] === "-" });
        cur += m[0];
        i += m[0].length - 1;
      }
    } else if (ch === "'" || ch === "\"") {
      quote = ch;
      cur += ch;
    } else if ((ch === "`" && ps) || (ch === "\\" && !ps)) {
      cur += ch;
      if (after !== undefined) {
        cur += after;
        i += 1;
      }
    } else if (ps && ch === "$" && after === "{") {
      const end = command.indexOf("}", i);
      const stop = end < 0 ? command.length : end + 1;
      cur += command.slice(i, stop);
      i = stop - 1;
    } else if ((ch === "&" && after === "&") || (ch === "|" && after === "|")) {
      cut();
      i += 1;
    } else if (ch === ";" || ch === "|" || ch === "\n") {
      cut();
      if (ch === "\n" && heredocs.length > 0) {
        let pos = i + 1;
        for (const h of heredocs) {
          pos = skipHeredoc(command, pos, h.delim, h.strip);
        }
        heredocs.length = 0;
        i = pos - 1;
      }
    } else if (ch === "&" && !ps && before !== ">" && before !== "<" && after !== ">") {
      cut();
    } else if (ps && ch === "{") {
      // A block follows whitespace, ( ; | & { }, a closing ), %, ? or a keyword (try{ else{ ForEach-Object{).
      const isBlock = before === undefined || /[\s(;|&{})%?]/.test(before) || /(?:^|[\s;|&(){}])(?:try|catch|finally|else|do|begin|process|end|dynamicparam|foreach-object|where-object)$/i.test(cur);
      blocks.push(isBlock);
      if (isBlock) {
        cut();
      } else {
        cur += ch;
      }
    } else if (ps && ch === "}") {
      if (blocks.pop() === true) {
        cut();
      } else {
        cur += ch;
      }
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return { parts, open: quote !== null };
}

/** The index after the line that ends a heredoc body (the line that is just the delimiter). */
function skipHeredoc(command, from, delim, strip) {
  let pos = from;
  while (pos < command.length) {
    const end = command.indexOf("\n", pos);
    let line = command.slice(pos, end < 0 ? command.length : end).replace(/\r$/, "");
    if (strip) {
      line = line.replace(/^\t+/, "");
    }
    pos = end < 0 ? command.length : end + 1;
    if (line === delim) {
      return pos;
    }
  }
  return command.length;
}

/** The line cut at every operator, with no regard to quotes: what the scan falls back on when it lost track of them. */
function splitNaively(command, shell) {
  return command.split(shell === "ps" ? /&&|\|\||;|\||\n|[{}]/ : /&&|\|\||;|\||\n|(?<![<>&])&(?![>&])/);
}

/** The segment without trailing redirects and `&`: `(cd sub && make) > log` still shows its closing ). */
function stripRedirects(segment) {
  let text = segment;
  for (let guard = 0; guard < 50; guard += 1) {
    // Bounded white space and digits keep this linear on a line of thousands of spaces or digits
    // (a file descriptor has a few digits; a longer number is left in place and read as a word).
    const trimmed = text.replace(/\s{0,64}(?:\d{0,9}>>?&?|&>>?|<)\s{0,64}[^\s<>&]+\s{0,64}$/, "").replace(/\s{0,64}&\s{0,64}$/, "");
    if (trimmed === text) {
      break;
    }
    text = trimmed;
  }
  return text;
}

// ---- What counts as risky -------------------------------------------------

// Commands that only read, so a bare word "migrate" in them isn't a migration.
const READ_ONLY = new Set(["ls", "cat", "echo", "printf", "grep", "rg", "find", "less", "head", "tail", "cd", "git", "get-content", "select-string", "write-host", "write-output", "get-childitem", "gci", "dir"]);

/** A risk the command line can't be read for: it is held and the pane says so. */
function opaque(shell, label, note, dir) {
  return { kind: "opaque", shell, label, note, dir: dir ?? null };
}

/** A folder a later `cd arg` moves to, given the folder so far (null = the session folder). */
function joinDir(dir, arg) {
  if (arg === undefined || arg === "~" || arg.startsWith("/") || arg.startsWith("\\") || /^[A-Za-z]:/.test(arg) || arg.startsWith("~/") || arg.startsWith("~\\")) {
    return arg ?? "~";
  }
  return dir ? `${dir}/${arg}` : arg;
}

// What the reading of one line may still read, shared by the nested calls of classify (a shell
// inside a shell reads its text again). null when no line is being read.
let readBudget = null;

/**
 * The first risky segment of a shell command, or null. `shell` is "bash" or "ps". If `collect` is
 * an array, the scan goes on past the first risk and puts every risky segment of the line in it
 * (a nested shell counts as one), so the pane can say how many risky parts the line has.
 * All the nested calls for one line together read at most twice its length: a line of shells in
 * shells (`pwsh -c pwsh -c ...`) would otherwise be read once per level. Past that, the line is
 * held as one that can't be read.
 */
function classify(command, shell, startDir, collect = null) {
  const top = readBudget === null;
  if (top) {
    readBudget = { left: 2 * command.length };
  }
  try {
    readBudget.left -= command.length;
    if (readBudget.left < 0) {
      return opaque(shell, "a deeply nested command", "The command runs shells inside shells (bash -c, powershell -Command, cmd /c, ...) deeper than Holdpane reads, so I can't tell what this does.", startDir);
    }
    if (command.length > maxCommand) {
      return opaque(shell, "a very long command", `The command line has ${command.length} characters. Commands over ${maxCommand} are held without being read, so I can't tell what this does. (The limit is the setting maxCommandChars.)`, startDir);
    }
    // PowerShell reads en and em dashes as a hyphen in front of a parameter.
    const text = shell === "ps" ? command.replace(/[–—―]/g, "-") : command;
    // A line continuation joins the lines before the command is cut apart. Bash removes a
    // backslash and the line break after it, with no space in their place (r, backslash, line break, m is `rm`).
    const joined = shell === "ps" ? text.replace(/`\r?\n/g, " ") : text.replace(/\\\r?\n/g, "");
    const { parts, open } = splitCommand(joined, shell);
    const risk = scanSegments(parts, shell, startDir, collect);
    if (risk !== null || !open) {
      return risk;
    }
    // A quote was never closed: the scan lost track (a quote inside a $( ) heredoc, say).
    // Read the line again without regard to quotes, so nothing hides behind the lost quote.
    return scanSegments(splitNaively(joined, shell), shell, startDir, collect);
  } finally {
    if (top) {
      readBudget = null;
    }
  }
}

/** `text` without a run of the `chars` at its very end and the white space before that run: /\s*[chars]+$/ in linear time. */
function cutTail(text, chars) {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1])) {
    end -= 1;
  }
  if (end === text.length) {
    return text;
  }
  while (end > 0 && /\s/.test(text[end - 1])) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** How many `ch` end `text` once its trailing white space is left out: the length of /\)+\s*$/ without the space, in linear time. */
function countTail(text, ch) {
  let end = text.length;
  while (end > 0 && /\s/.test(text[end - 1])) {
    end -= 1;
  }
  let n = 0;
  while (end > 0 && text[end - 1] === ch) {
    end -= 1;
    n += 1;
  }
  return n;
}

/** The first risky one of the segments, following cd, pushd and popd; null if none. With `collect`, every risky one is put in it. */
function scanSegments(segments, shell, startDir, collect = null) {
  let dir = startDir; // where a `cd` earlier on the line moved to; null means the session folder
  const scopes = []; // dir to restore when a ( subshell ) closes
  const pushed = []; // pushd stack, for popd
  let first = null;
  let gitEnv = false; // a GIT_* variable was set by an earlier segment
  for (const raw of segments) {
    const opens = (raw.match(/^\s*\(+/)?.[0].trim().length) ?? 0;
    const closes = countTail(stripRedirects(raw), ")");
    for (let k = 0; k < opens; k += 1) {
      scopes.push(dir);
    }
    const risk = shell === "ps" ? classifyPsSegment(raw, dir, pushed, gitEnv) : classifySegment(raw, dir, pushed, gitEnv);
    gitEnv = gitEnv || risk?.gitEnv === true;
    if (risk !== null && risk.cd === undefined) {
      if (collect === null) {
        return risk;
      }
      collect.push(risk);
      first = first ?? risk;
    } else if (risk !== null) {
      dir = risk.cd; // a cd, pushd or popd moved the folder
    }
    for (let k = 0; k < closes && scopes.length > 0; k += 1) {
      dir = scopes.pop(); // a cd inside ( ... ) doesn't outlive it
    }
  }
  return first;
}

// Programs and words that run the command after them (`sudo -u root rm -rf x`). For each: the
// short options that take a value (`short`, also written together as `-uroot`), the short options
// that take none (`flags`), the same for long options (`long`, `longFlags`; any unambiguous start
// counts), the option whose value is a folder the command runs in (`chdir`), the option whose value
// is itself a command line (`split`, env -S), and how many plain words follow the options before
// the command (`positional`: the duration of timeout, the new root of chroot; `positionalChdir`: that
// word is the folder the command runs in). null: a shell keyword, no options. Names are compared
// without folder and .exe and in lower case (Git Bash on Windows finds `ENV` and `env.exe` too).
const WRAPPERS = new Map([
  ["sudo", { short: "ugCDhprtTU", flags: "AbEeHiKklnPSsVv", long: ["user", "group", "close-from", "chdir", "host", "prompt", "role", "type", "command-timeout", "other-user"], longFlags: ["askpass", "background", "preserve-env", "edit", "set-home", "login", "remove-timestamp", "reset-timestamp", "list", "non-interactive", "preserve-groups", "stdin", "shell", "validate", "version", "help", "bell"], chdir: ["D", "chdir"] }],
  ["doas", { short: "uC", flags: "nsL" }],
  ["env", { short: "uCS", flags: "i0v", long: ["unset", "chdir", "split-string"], longFlags: ["ignore-environment", "null", "debug", "block-signal", "default-signal", "ignore-signal", "list-signal-handling"], chdir: ["C", "chdir"], split: ["S", "split-string"] }],
  ["time", { short: "fo", flags: "pavq", long: ["format", "output"], longFlags: ["portability", "append", "verbose", "quiet"] }],
  ["nice", { short: "n", long: ["adjustment"], numeric: true }],
  ["timeout", { short: "sk", flags: "v", long: ["signal", "kill-after"], longFlags: ["preserve-status", "foreground", "verbose"], positional: 1 }],
  ["stdbuf", { short: "ioe", long: ["input", "output", "error"] }],
  ["ionice", { short: "cnpPu", flags: "t", long: ["class", "classdata", "pid", "pgid", "uid"], longFlags: ["ignore"] }],
  ["nohup", {}],
  ["chroot", { long: ["groups", "userspec"], longFlags: ["skip-chdir", "help", "version"], positional: 1, positionalChdir: true }],
  ["setsid", { flags: "cfw", longFlags: ["ctty", "fork", "wait", "help", "version"] }],
  ["busybox", { longFlags: ["list", "list-full", "install", "help"] }],
  ["command", { flags: "pvV" }],
  ["exec", { short: "a", flags: "cl" }],
  ["then", null],
  ["do", null],
  ["else", null],
  ["!", null],
]);
// Command names that make a line risky when an option Holdpane does not know hides where the command starts.
const RISKY_NAMES = new Set(["rm", "git", "xargs", "bash", "sh", "zsh", "dash", "powershell", "pwsh", "cmd"]);
// A word in front of the command that sets a variable. Where it is depends on who reads it: Bash
// (at the start of a command, and after wrappers like nice or timeout, which run the next word as a
// program) takes only a valid name, NAME=value or NAME+=value, and runs any other word with `=` as a
// program (`./x=1/rm`, `C:/a=b/rm.exe`). env, sudo and doas take any word with `=` that is not an
// option as a variable (`env A-B=1 rm ...`), so right after them the loose rule holds.
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const ASSIGNMENT_LOOSE = /^[^-=][^=]*=/;
const TAKES_ANY_ASSIGNMENT = new Set(["env", "sudo", "doas"]);

/** A wrapper's name as Holdpane compares it: no leading backslash, no folder, no .exe, lower case. */
function wrapperName(word) {
  return word.replace(/^\\/, "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
}

/**
 * Takes the wrappers and VAR=value words off the front of `words` (changed in place), with their
 * options and the values of those options. Returns { gitEnv, doubt, chdir }: whether a GIT_* variable
 * is set for the command, whether an option was not known (its value may then be taken for the
 * command), and the folders the command is moved to (`env -C dir`, `sudo -D dir`).
 */
function skipWrappers(words) {
  let gitEnv = false;
  let doubt = false;
  const chdir = [];
  let loose = false; // right after env, sudo or doas: any word with `=` is a variable
  for (let guard = 0; guard < 100 && words.length > 0; guard += 1) {
    if ((loose ? ASSIGNMENT_LOOSE : ASSIGNMENT).test(words[0])) {
      gitEnv = gitEnv || /^GIT_/i.test(words[0]);
      words.shift(); // VAR=value
      continue;
    }
    const name = wrapperName(words[0]);
    if (!WRAPPERS.has(name)) {
      break;
    }
    const w = WRAPPERS.get(name);
    words.shift();
    loose = TAKES_ANY_ASSIGNMENT.has(name);
    if (w === null) {
      continue;
    }
    let split = null; // env -S: its value is the command line
    while (split === null && words.length > 0 && words[0].startsWith("-")) {
      const option = words.shift();
      if (option === "--") {
        break;
      }
      if (option === "-") {
        continue; // env -: an empty environment
      }
      const take = (rest) => (rest !== "" ? rest : (words.shift() ?? ""));
      if (option.startsWith("--")) {
        const eq = option.indexOf("=");
        const long = option.slice(2, eq < 0 ? undefined : eq);
        const valued = (w.long ?? []).filter((o) => o.startsWith(long));
        const plain = (w.longFlags ?? []).filter((o) => o.startsWith(long));
        if (valued.length === 0 && plain.length === 0) {
          doubt = true;
          continue;
        }
        if (valued.length > 0 && plain.length > 0) {
          doubt = true; // ambiguous: whether the next word is its value is not known
          continue;
        }
        if (valued.length > 0) {
          const value = eq < 0 ? (words.shift() ?? "") : option.slice(eq + 1);
          doubt = doubt || /['"]/.test(value); // a quote inside a word: the words may be cut wrongly
          if (w.chdir !== undefined && valued.length === 1 && valued[0] === w.chdir[1]) {
            chdir.push(value);
          } else if (w.split !== undefined && valued.length === 1 && valued[0] === w.split[1]) {
            split = value;
          }
        }
        continue;
      }
      if (w.numeric === true && /^-\d+$/.test(option)) {
        continue; // nice -5
      }
      for (let j = 1; j < option.length; j += 1) {
        const c = option[j];
        if ((w.short ?? "").includes(c)) {
          const value = take(option.slice(j + 1));
          doubt = doubt || /['"]/.test(value); // a quote inside a word: the words may be cut wrongly
          if (w.chdir !== undefined && c === w.chdir[0]) {
            chdir.push(value);
          } else if (w.split !== undefined && c === w.split[0]) {
            split = value;
          }
          break;
        }
        if (!(w.flags ?? "").includes(c)) {
          doubt = true; // an option that is not known, maybe with a value
          break;
        }
      }
    }
    if (split !== null) {
      words.unshift(...tokenize(split.replace(/['"]/g, ""))); // the shell has removed the quotes of the value
      continue;
    }
    for (let k = 0; k < (w.positional ?? 0) && words.length > 0; k += 1) {
      const word = words.shift(); // timeout's duration, chroot's new root
      if (w.positionalChdir === true) {
        chdir.push(word);
      }
    }
  }
  if (words.length > 0 && ((loose ? ASSIGNMENT_LOOSE : ASSIGNMENT).test(words[0]) || WRAPPERS.has(wrapperName(words[0])))) {
    doubt = true; // more wrappers than the guard reads: where the command starts is not sure
  }
  return { gitEnv, doubt, chdir };
}

// The long options of GNU rm that neither recurse nor force. rm takes any unambiguous start of a
// long option (`--rec`, `--forc`), so a start is read as every option it could be the start of.
const RM_LONG_HARMLESS = ["interactive", "one-file-system", "no-preserve-root", "preserve-root", "dir", "verbose", "help", "version"];

/**
 * Whether the flags of an `rm` make it recursive, forced, or both. A long option counts as
 * --recursive or --force if it is a start of that name (`--r`, `--recurs`, `--fo`); one that is
 * the start of no known option is taken as recursive, since rm's options are not all known here.
 */
function rmFlags(flags) {
  let recursive = false;
  let force = false;
  for (const f of flags) {
    if (f.startsWith("--")) {
      const name = f.slice(2).replace(/=[^]*$/, "").toLowerCase();
      if (name === "") {
        continue; // `--` ends the options
      }
      recursive = recursive || "recursive".startsWith(name);
      force = force || "force".startsWith(name);
      if (!"recursive".startsWith(name) && !"force".startsWith(name) && !RM_LONG_HARMLESS.some((o) => o.startsWith(name))) {
        recursive = true; // in doubt, risky
      }
    } else if (/^-[^-]/.test(f)) {
      recursive = recursive || /[rR]/.test(f);
      force = force || f.includes("f");
    }
  }
  return { recursive, force };
}

// git's own options that change neither the repository nor the work tree it acts on. -C moves
// where it runs and is followed; any other option before the subcommand (`--git-dir`,
// `--work-tree`, `-c core.worktree=...`, `--bare`, ...) makes the scope unknown.
const GIT_GLOBAL_HARMLESS = new Set(["--no-pager", "-p", "--paginate", "-P", "--no-optional-locks", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs", "--no-replace-objects", "--no-advice"]);
// The words of `git checkout -- .` and `git restore .` whose effect the measuring follows exactly.
const GIT_CHECKOUT_PLAIN = { checkout: new Set(["--", ".", "-q", "--quiet"]), restore: new Set(["--", ".", "-q", "--quiet", "--worktree", "-W"]) };

/**
 * A git risk for `git args...` run in `dir`, or null. Git's own options come first; -C moves where it
 * runs. `scope: "unknown"` marks a risk whose reach the measuring would get wrong: a global option it
 * does not follow (or GIT_DIR and the like set in front, `env`), a forced checkout or switch, or a
 * checkout from another source than the index.
 */
function classifyGit(args, dir, env = false) {
  let gitDir = dir;
  let unknown = env;
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "-C" && i + 1 < args.length) {
      gitDir = joinDir(gitDir, args[i + 1]);
      i += 2;
      continue;
    }
    if (!GIT_GLOBAL_HARMLESS.has(args[i])) {
      unknown = true;
    }
    if ((args[i] === "-c" || args[i] === "--git-dir" || args[i] === "--work-tree" || args[i] === "--namespace" || args[i] === "--config-env" || args[i] === "--exec-path") && i + 1 < args.length) {
      i += 2;
    } else {
      i += 1;
    }
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  const scope = unknown ? "unknown" : undefined;
  if (sub === "reset" && rest.includes("--hard")) {
    return { kind: "git-reset", label: "git reset --hard", args: rest, dir: gitDir, scope };
  }
  if (sub === "clean") {
    return { kind: "git-clean", label: "git clean", args: rest, dir: gitDir, scope };
  }
  // -f may sit in a bundle of short flags (-fu, -uf).
  if (sub === "push" && rest.some((a) => a === "--force" || a.startsWith("--force-with-lease") || /^\+/.test(a) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(a))) {
    return { kind: "git-push-force", label: "git push --force", args: rest, dir: gitDir, scope };
  }
  const stagedOnly = sub === "restore" && rest.includes("--staged") && !rest.includes("--worktree") && !rest.includes("-W");
  if ((sub === "checkout" || sub === "restore") && rest.includes(".") && !stagedOnly) {
    // From another source (`checkout HEAD -- .`, `restore --source`, `--staged --worktree`) it drops more than unstaged changes.
    const exact = rest.every((a) => GIT_CHECKOUT_PLAIN[sub].has(a));
    return { kind: "git-checkout", label: `git ${sub} -- .`, args: rest, dir: gitDir, scope: exact ? scope : "unknown" };
  }
  // checkout -f and switch -f throw away local changes, staged ones too, and change the branch.
  if ((sub === "checkout" && rest.some((a) => a === "-f" || a === "--force")) || (sub === "switch" && rest.some((a) => a === "-f" || a === "--force" || a === "--discard-changes"))) {
    return { kind: "git-checkout", label: `git ${sub} --force`, args: rest, dir: gitDir, scope: "unknown" };
  }
  return null;
}

/** A migration risk for the words of one segment, or null. */
function classifyMigration(cmd, args, joined, dir, shell) {
  if (/\balembic\s+upgrade\b/.test(joined)) {
    return { kind: "migrate", shell, tool: "alembic", label: "alembic upgrade", dir };
  }
  if (/\bdb:migrate(?!:status\b)/.test(joined)) {
    return { kind: "migrate", shell, tool: "rails", label: "db:migrate", dir };
  }
  if (/\bprisma\s+migrate\b/.test(joined)) {
    return { kind: "migrate", shell, tool: "prisma", label: "prisma migrate", dir };
  }
  if (/\bmanage\.py\s+migrate\b/.test(joined)) {
    return { kind: "migrate", shell, tool: "django", label: "manage.py migrate", dir };
  }
  if (!READ_ONLY.has(cmd) && args.includes("migrate")) {
    return { kind: "migrate", shell, tool: "unknown", label: "migrate", dir };
  }
  return null;
}

/** `powershell -Command "..."` (args as strings): the text is classified as PowerShell; an encoded command is held unread. */
function classifyPowerShellCall(args, dir) {
  const named = (a, full, min) => /^-[A-Za-z]+$/.test(a) && a.length - 1 >= min && full.startsWith(a.slice(1).toLowerCase());
  const at = args.findIndex((a) => named(a, "command", 1));
  if (at >= 0) {
    return classify(args.slice(at + 1).join(" "), "ps", dir);
  }
  if (args.some((a) => named(a, "encodedcommand", 1) || a.toLowerCase() === "-ec")) {
    return opaque("ps", "an encoded PowerShell command", "The command is passed base64-encoded, so I can't read what it does.", dir);
  }
  // Without -Command, the first word that is neither an option nor an option's value is the command
  // (Windows PowerShell's default parameter). A script given with -File is not read.
  const valued = ["executionpolicy", "ep", "windowstyle", "outputformat", "inputformat", "version", "configurationname", "workingdirectory", "psconsolefile", "custompipename"];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith("-")) {
      if (named(args[i], "file", 1)) {
        return null;
      }
      if (valued.some((v) => v.startsWith(args[i].slice(1).toLowerCase()))) {
        i += 1;
      }
    } else {
      return classify(args.slice(i).join(" "), "ps", dir);
    }
  }
  return null;
}

/**
 * One segment: a risk, { cd } for a folder change, or null. `gitEnv`: a GIT_* variable was set
 * earlier on the line. A segment that sets one returns { cd, gitEnv: true }.
 */
function classifySegment(segment, dir, pushed, gitEnvBefore = false) {
  // Redirects at the end go first, so `(cd sub && rm -rf out) > log 2>&1` leaves `rm -rf out`.
  // A closing } is only dropped when the segment opened a { group: in `rm -rf {a,b}` it is part of a path.
  const trimmed = stripRedirects(segment.trim());
  const inner = cutTail(trimmed.replace(/^[({]+\s*/, ""), ")");
  const words = tokenize(trimmed.startsWith("{") ? cutTail(inner, "}") : inner);
  const wrapped = skipWrappers(words);
  // GIT_DIR=..., GIT_WORK_TREE=... in front, or set earlier on the line, move what git acts on.
  const gitEnv = gitEnvBefore || wrapped.gitEnv;
  // env -C dir and sudo -D dir run the command in another folder.
  const runDir = wrapped.chdir.reduce((d, c) => joinDir(d, c), dir);
  if (words.length === 0) {
    return wrapped.gitEnv ? { cd: dir, gitEnv: true } : null; // GIT_DIR=x on its own
  }
  if (["export", "declare", "typeset", "local", "readonly"].includes(words[0]) && words.slice(1).some((w) => /^GIT_[A-Za-z0-9_]*\+?=/i.test(w))) {
    return { cd: dir, gitEnv: true }; // export GIT_DIR=x
  }
  const risk = classifyWords(words, runDir, pushed, gitEnv);
  if (risk !== null || !wrapped.doubt) {
    return risk;
  }
  // An option Holdpane does not know may have taken the next word as its value, so where the command
  // starts is not sure. A risky command name further on is read from there, or held unread.
  for (let i = 1; i < words.length; i += 1) {
    const name = words[i].replace(/^\\/, "").replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
    if (RISKY_NAMES.has(name)) {
      const later = classifyWords(words.slice(i), runDir, [...pushed], gitEnv);
      return later !== null && later.cd === undefined
        ? later
        : opaque("bash", `${name} after an option Holdpane does not know`, "An option in front of the command is not one Holdpane knows, so it can't tell where the command starts and what it does.", runDir);
    }
  }
  return classifyMigration("", words.slice(1), words.join(" "), runDir, "bash");
}

/** The command words of a segment, once the wrappers in front are gone: a risk, { cd }, or null. */
function classifyWords(words, dir, pushed, gitEnv) {
  const [first, ...args] = words;
  if (first === undefined) {
    return null;
  }
  const cmd = first.replace(/^\\/, ""); // \rm skips aliases; it's still rm
  if (cmd === "cd") {
    return { cd: args[0] === "-" ? "-" : joinDir(dir, args[0]) };
  }
  if (cmd === "pushd") {
    pushed.push(dir);
    return { cd: joinDir(dir, args[0]) };
  }
  if (cmd === "popd") {
    return { cd: pushed.length > 0 ? pushed.pop() : "-" };
  }
  // The program's name without its folder and .exe and in lower case, so /c/Program Files/Git/cmd/git.exe
  // is git, and so is GIT: Git Bash on Windows finds RM and Rm as rm, the file system ignores case.
  const base = cmd.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "").toLowerCase();
  if (base === "rm") {
    const flags = args.filter((a) => a.startsWith("-"));
    const { recursive, force } = rmFlags(flags);
    if (recursive || force) {
      const targets = args.filter((a) => (!a.startsWith("-") || a === "-") && !/^(?:\d*>|&>|<)/.test(a));
      return { kind: "rm", shell: "bash", label: `rm ${flags.join(" ")}`.trim(), targets, dir };
    }
  }
  if (base === "xargs") {
    const at = args.findIndex((a) => wrapperName(a) === "rm");
    if (at >= 0) {
      const flags = args.slice(at + 1).filter((a) => a.startsWith("-"));
      const { recursive, force } = rmFlags(flags);
      if (recursive || force) {
        return { kind: "rm", shell: "bash", label: `xargs rm ${flags.join(" ")}`.trim(), targets: [], piped: true, dir };
      }
    }
  }
  if (base === "git") {
    const risk = classifyGit(args, dir, gitEnv);
    if (risk !== null) {
      return { ...risk, shell: "bash" };
    }
  }
  if (["bash", "sh", "zsh", "dash"].includes(base)) {
    const at = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (at >= 0 && args[at + 1] !== undefined) {
      const risk = classify(args[at + 1], "bash", dir);
      if (risk !== null) {
        return risk;
      }
    }
  }
  if (base.toLowerCase() === "powershell" || base.toLowerCase() === "pwsh") {
    const risk = classifyPowerShellCall(args, dir);
    if (risk !== null) {
      return risk;
    }
  }
  if (base.toLowerCase() === "cmd") {
    const at = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
    if (at >= 0) {
      const risk = classifyCmd(args.slice(at + 1).join(" "), dir);
      if (risk !== null) {
        return risk;
      }
    }
  }
  return classifyMigration(base, args, words.join(" "), dir, "bash");
}

// ---- PowerShell -------------------------------------------------------------

const PS_REMOVE = new Set(["remove-item", "ri", "rm", "rmdir", "rd", "del", "erase"]);
const PS_CD = new Set(["cd", "chdir", "sl", "set-location"]);
const PS_PUSH = new Set(["pushd", "push-location"]);
const PS_POP = new Set(["popd", "pop-location"]);
const PS_START = new Set(["start-process", "saps", "start"]);
// Parameters that take a value, so the value isn't read as a path. PowerShell accepts
// any unambiguous start of a name; a start of one of these is taken as theirs.
const PS_VALUE_PARAMS = ["path", "literalpath", "filter", "include", "exclude", "credential", "stream", "erroraction", "errorvariable", "warningaction", "warningvariable", "informationaction", "informationvariable", "outvariable", "outbuffer", "pipelinevariable", "ea", "ev", "wa", "wv", "infa", "iv", "ov", "ob", "pv"];
const PS_START_VALUE_PARAMS = ["workingdirectory", "redirectstandardinput", "redirectstandardoutput", "redirectstandarderror", "verb", "windowstyle", "credential", "environment"];

/**
 * Splits one PowerShell segment into words, honouring quotes ('' and "" inside them,
 * a backtick escape in double quotes). A word is { raw, parts }: the text as written,
 * and its comma-separated pieces unquoted (`a,'b c'` is two pieces).
 */
function psTokenize(text) {
  const words = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i += 1;
      continue;
    }
    const parts = [""];
    let raw = "";
    while (i < text.length && !/\s/.test(text[i])) {
      const ch = text[i];
      if (ch === "\"" || ch === "'") {
        let j = i + 1;
        let value = "";
        while (j < text.length) {
          if (ch === "\"" && text[j] === "`" && j + 1 < text.length) {
            value += text[j + 1];
            j += 2;
          } else if (text[j] === ch) {
            if (text[j + 1] === ch) {
              value += ch;
              j += 2;
            } else {
              break;
            }
          } else {
            value += text[j];
            j += 1;
          }
        }
        parts[parts.length - 1] += value;
        raw += text.slice(i, j + 1);
        i = j + 1;
      } else if (ch === ",") {
        parts.push("");
        raw += ch;
        i += 1;
      } else if (ch === "`" && i + 1 < text.length) {
        parts[parts.length - 1] += text[i + 1];
        raw += text.slice(i, i + 2);
        i += 2;
      } else {
        parts[parts.length - 1] += ch;
        raw += ch;
        i += 1;
      }
    }
    words.push({ raw, parts });
  }
  return words;
}

/** { name, value } for `-Name` or `-Name:value` (name lower-cased), or null for any other word. */
function psParam(word) {
  const m = /^-([A-Za-z]+)(?::(.*))?$/.exec(word.raw);
  return m === null ? null : { name: m[1].toLowerCase(), value: m[2] };
}

/** Whether a parameter name is a start of `full` at least `min` letters long. */
function isParam(name, full, min) {
  return name.length >= min && full.startsWith(name);
}

/** Whether a word as written is worked out by PowerShell or cmd at run time: a variable, a ( ) expression, @splat or %VAR%. */
function isDynamic(raw) {
  return (!raw.startsWith("'") && raw.includes("$")) || /^[(@]/.test(raw) || /%[A-Za-z_][^%\s]*%/.test(raw);
}

/** The unquoted pieces of the value in `-Name:value`. */
function psValueParts(value) {
  return psTokenize(value)[0]?.parts ?? [];
}

// Setting a GIT_* environment variable in PowerShell: $env:GIT_DIR = ..., Set-Item env:GIT_DIR (also Env:\GIT_DIR),
// [Environment]::SetEnvironmentVariable('GIT_DIR', ...).
const PS_GIT_ENV = /(?:\benv:[\\/]?|SetEnvironmentVariable\s*\(\s*['"])GIT_/i;

/** One PowerShell segment: a risk, { cd } for a folder change, or null. `gitEnv` as in classifySegment. */
function classifyPsSegment(segment, dir, pushed, gitEnv = false) {
  const risk = classifyPsCommand(segment, dir, pushed, gitEnv);
  if (risk === null && PS_GIT_ENV.test(segment)) {
    return { cd: dir, gitEnv: true };
  }
  return risk;
}

function classifyPsCommand(segment, dir, pushed, gitEnv) {
  const text = stripRedirects(segment.trim())
    .replace(/^(?:\[[\w.,[\]\s]+\]\s*)?\$[\w:.]+(?:\[[^\]]*\])?\s*[+\-*/%]?=\s*/, "") // $out = cmd, [string]$o = cmd, $x[0] = cmd
    .replace(/^\$[\w:.]+\s*=\s*/, "") // $a = $b = cmd
    .replace(/^\[[\w.,[\]\s]+\]\s*/, "") // [void](cmd)
    .replace(/^[&.](?=["'])/, "") // &"git" with no space
    .replace(/^[({]+\s*/, "");
  const words = psTokenize(cutTail(text, ")}"));
  while (words.length > 0 && (words[0].raw === "&" || words[0].raw === ".")) {
    words.shift(); // call operator and dot-sourcing
  }
  if (words.length === 0) {
    return null;
  }
  const cmd = words[0].parts.join(",").replace(/^.*[\\/]/, "").replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
  const args = words.slice(1);

  if (PS_CD.has(cmd) || PS_PUSH.has(cmd) || PS_POP.has(cmd)) {
    if (PS_POP.has(cmd)) {
      return { cd: pushed.length > 0 ? pushed.pop() : "-" };
    }
    let target;
    for (let i = 0; i < args.length && target === undefined; i += 1) {
      const p = psParam(args[i]);
      if (p === null && !args[i].raw.startsWith("-")) {
        target = args[i].parts.join(",");
      } else if (p !== null && (isParam(p.name, "path", 1) || isParam(p.name, "literalpath", 1))) {
        target = p.value !== undefined ? psValueParts(p.value).join(",") : args[i + 1]?.parts.join(",");
      }
    }
    if (PS_PUSH.has(cmd)) {
      pushed.push(dir);
    }
    if (target === undefined) {
      return { cd: dir }; // a bare cd stays where it is
    }
    return { cd: target === "-" ? "-" : joinDir(dir, target) };
  }

  if (PS_REMOVE.has(cmd)) {
    const name = cmd === "remove-item" ? "Remove-Item" : cmd;
    if (args.some((w) => w.raw.startsWith("@"))) {
      return opaque("ps", `${name} with splatted parameters`, "The parameters come from a variable (@name), so I can't tell what this removes.", dir);
    }
    let recurse = false;
    let force = false;
    let whatIf = false;
    let filters = false;
    const flags = [];
    const targets = [];
    for (let i = 0; i < args.length; i += 1) {
      const p = psParam(args[i]);
      if (p === null) {
        if (/^\d*>/.test(args[i].raw)) {
          continue; // a redirect, not a path
        }
        for (const part of args[i].parts) {
          if (part !== "") {
            targets.push({ p: part, lit: false, dyn: isDynamic(args[i].raw) });
          }
        }
        continue;
      }
      const enabled = p.value === undefined ? true : !/^\$?false$/i.test(p.value);
      if (isParam(p.name, "recurse", 1)) {
        recurse = enabled;
        flags.push(args[i].raw);
      } else if (isParam(p.name, "force", 2)) {
        force = enabled;
        flags.push(args[i].raw);
      } else if (isParam(p.name, "whatif", 2)) {
        // Only a value that is surely true turns -WhatIf on; `-WhatIf:(1-1)` or `-WhatIf:$x` may be false when it runs.
        whatIf = p.value === undefined || /^(?:\$true|true|1)$/i.test(p.value);
      } else if (isParam(p.name, "path", 2) || isParam(p.name, "literalpath", 1)) {
        const lit = isParam(p.name, "literalpath", 1);
        const parts = p.value !== undefined ? psValueParts(p.value) : (args[i + 1]?.parts ?? []);
        const dyn = isDynamic(p.value !== undefined ? p.value : (args[i + 1]?.raw ?? ""));
        if (p.value === undefined) {
          i += 1;
        }
        for (const part of parts) {
          if (part !== "") {
            targets.push({ p: part, lit, dyn });
          }
        }
      } else if (PS_VALUE_PARAMS.some((n) => n.startsWith(p.name))) {
        filters = filters || isParam(p.name, "filter", 2) || isParam(p.name, "include", 3) || isParam(p.name, "exclude", 2);
        if (p.value === undefined) {
          i += 1; // its value
        }
      }
    }
    if (whatIf || (!recurse && !force)) {
      return null;
    }
    return { kind: "rm", shell: "ps", label: `${name} ${flags.join(" ")}`.trim(), targets, filters, dir };
  }

  if (cmd === "git") {
    const risk = classifyGit(args.map((w) => w.parts.join(",")), dir, gitEnv);
    if (risk !== null) {
      return { ...risk, shell: "ps" };
    }
  }

  if (PS_START.has(cmd)) {
    // Start-Process git -ArgumentList 'reset','--hard' runs git as well.
    let file;
    let list = [];
    for (let i = 0; i < args.length; i += 1) {
      const p = psParam(args[i]);
      if (p === null) {
        if (file === undefined) {
          file = args[i].parts.join(",");
        } else if (list.length === 0) {
          list = args[i].parts; // the second positional parameter is ArgumentList
        }
      } else if (isParam(p.name, "filepath", 2)) {
        file = p.value !== undefined ? psValueParts(p.value).join(",") : args[i + 1]?.parts.join(",");
        i += p.value === undefined ? 1 : 0;
      } else if (isParam(p.name, "argumentlist", 1) || p.name === "args") {
        list = p.value !== undefined ? psValueParts(p.value) : (args[i + 1]?.parts ?? []);
        i += p.value === undefined ? 1 : 0;
      } else if (PS_START_VALUE_PARAMS.some((n) => n.startsWith(p.name)) && p.value === undefined) {
        i += 1;
      }
    }
    if (file !== undefined) {
      const risk = classify([file, ...list].join(" "), "ps", dir);
      if (risk !== null) {
        return risk;
      }
    }
  }

  // powershell -Command "..." and cmd /c "..." run text of their own.
  if (cmd === "powershell" || cmd === "pwsh") {
    const risk = classifyPowerShellCall(args.map((w) => w.parts.join(",")), dir);
    if (risk !== null) {
      return risk;
    }
  }
  if (cmd === "cmd") {
    const at = args.findIndex((w) => /^\/[ck]$/i.test(w.raw));
    if (at >= 0) {
      const risk = classifyCmd(args.slice(at + 1).map((w) => w.parts.join(",")).join(" "), dir);
      if (risk !== null) {
        return risk;
      }
    }
  }

  return classifyMigration(cmd, args.map((w) => w.parts.join(",")), words.map((w) => w.parts.join(",")).join(" "), dir, "ps");
}

/** A risk in cmd.exe text: `rd /s` or `rmdir /s`, also `/s/q`; `del /s` too, which is held but not measured. */
function classifyCmd(text, dir) {
  for (const part of text.split(/&&|\|\||&|\|/)) {
    const words = psTokenize(part.trim());
    const cmd = (words[0]?.parts.join(",") ?? "").toLowerCase();
    if (!["rd", "rmdir", "del", "erase"].includes(cmd)) {
      continue;
    }
    const args = words.slice(1);
    const switches = args.filter((w) => w.raw.startsWith("/")).flatMap((w) => w.raw.split("/").filter((s) => s !== ""));
    if (!switches.some((s) => /^s$/i.test(s))) {
      continue;
    }
    const lit = cmd === "rd" || cmd === "rmdir"; // del matches wildcards, rd does not
    const targets = args.filter((w) => !w.raw.startsWith("/")).flatMap((w) => w.parts.filter((p) => p !== "").map((p) => ({ p, lit, dyn: isDynamic(w.raw) })));
    return { kind: "rm", shell: "ps", label: `${cmd} /s`, targets, filters: false, unmeasurable: !lit, dir };
  }
  return null;
}

// Resolves a `cd` target to an absolute folder, or null if it doesn't exist.
// The target is passed as an argument, never as source.
const CD_SCRIPT = `PATH="/usr/bin:$PATH"; unset CDPATH; d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#\\~/}";; esac; cd -- "$d" 2>/dev/null && { pwd -W 2>/dev/null || pwd -P; }`;
const PS_CD_SCRIPT = "$ErrorActionPreference='Stop'; $d=([Console]::In.ReadToEnd()|ConvertFrom-Json).d; if($d -eq '~'){$d=$HOME}elseif($d.StartsWith('~/') -or $d.StartsWith('~\\')){$d=Join-Path $HOME $d.Substring(2)}; try{Set-Location -LiteralPath $d; [Uri]::EscapeDataString((Get-Location).ProviderPath)}catch{exit 1}";

/**
 * A path Holdpane does not touch before the answer: \\server\share and //server/share (even looking
 * at one opens a network connection), and any path with `::`, PowerShell's provider form
 * (`FileSystem::\\server\share`, `Microsoft.PowerShell.Core\FileSystem::...`), which can lead to the
 * network as well and is rare in a delete command.
 */
function untouchable(p) {
  return /^(?:\\\\|\/\/)/.test(p) || p.includes("::");
}

async function resolveDir($, sessionCwd, dir, shell) {
  if (dir === "-" || untouchable(dir)) {
    return null; // `cd -` depends on the shell's history; a network folder is not touched before the answer
  }
  if (shell === "ps") {
    const run = await runPowerShell($, PS_CD_SCRIPT, { d: dir }, { cwd: sessionCwd, timeoutMs: 15000 });
    const out = run.stdout.trim();
    return run.exitCode === 0 && out !== "" ? decodeURIComponent(out) : null;
  }
  const run = await runBash($, CD_SCRIPT, [dir], { cwd: sessionCwd, timeoutMs: 5000 });
  const out = run.stdout.trim();
  return run.exitCode === 0 && out !== "" ? out : null;
}

/** Splits one segment into words, honouring quotes. Good enough to read flags and paths. */
function tokenize(text) {
  const words = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    words.push(m[1] ?? m[2] ?? m[3]);
  }
  return words;
}

// ---- Measuring the blast radius -------------------------------------------

/** { summary, lines, note } for the pane. Never throws: a failed read is said, not hidden. */
async function measure($, risk, cwd) {
  try {
    if (risk.kind === "opaque") {
      return { summary: `${risk.label}: I can't tell what it does`, lines: [], note: risk.note };
    }
    if (risk.kind === "rm") {
      return risk.shell === "ps" ? await measureRmPs($, risk, cwd) : await measureRm($, risk, cwd);
    }
    if (risk.kind === "migrate") {
      return measureMigrations(risk);
    }
    return await measureGit($, risk, cwd);
  } catch (error) {
    return { summary: `${risk.label} (could not measure it)`, lines: [], note: `Could not measure: ${String(error?.message ?? error).slice(0, 200)}` };
  }
}

/** A report for paths that hold a variable or an expression: they are not expanded, so nothing can be said. */
function unexpandedReport(risk, targets) {
  return {
    summary: `${risk.label}: the target is worked out when it runs`,
    lines: [],
    note: `Paths: ${targets.join(" ")}. They use a variable or an expression, which I can't expand, so I can't tell what this would delete.`,
  };
}

/** A report for a network or provider path: looking at it could open a connection before you have answered. */
function networkReport(risk, targets) {
  return {
    summary: `${risk.label}: the target is on the network or a provider path`,
    lines: [],
    note: `Paths: ${targets.join(" ")}. I don't touch network paths or provider paths (with ::) before you answer, so I can't tell what this would delete.`,
  };
}

// The paths are passed to bash as arguments, never as source, so nothing in
// them runs. compgen -G expands a glob without command substitution.
// Output: "files bytes found targets unsure bad", then up to LIST_MAX files. `unsure` counts the
// targets that were not found but may exist all the same (a folder above them can't be read);
// `bad` is 1 when counting met an error (a folder below a target that can't be read).
const RM_SCRIPT = `
PATH="/usr/bin:$PATH"  # Git's find and du, not the Windows find
set -o pipefail
shopt -s nullglob dotglob
unset CDPATH
# Whether a path that was not found surely does not exist: the nearest folder above it that
# exists can be entered. -e is also false when a folder above the path can't be read.
gone() {
  local q=$1
  while :; do
    case "$q" in */*) q="\${q%/*}"; [[ -n "$q" ]] || q=/;; *) q=.;; esac
    if [[ -e "$q" || -L "$q" ]]; then
      [[ -d "$q" ]] || return 0
      ( cd -- "$q" ) 2>/dev/null
      return
    fi
    [[ "$q" == / || "$q" == . ]] && return 1
  done
}
paths=()
unsure=0
for p in "$@"; do
  case "$p" in [A-Za-z]:?*) p=$(cygpath -u "$p");; esac  # C:\\x or C:/x
  case "$p" in "~"|"~/"*) p="$HOME\${p#\\~}";; esac
  if [[ "$p" == *[*?[]* ]]; then
    while IFS= read -r m; do paths+=("$m"); done < <(compgen -G "$p")
  elif [[ -e "$p" || -L "$p" ]]; then
    paths+=("$p")
  elif ! gone "$p"; then
    unsure=$(( unsure + 1 ))
  fi
done
if (( \${#paths[@]} == 0 )); then echo "0 0 0 $# $unsure 0"; exit 0; fi
# A relative path gets ./ in front, so find never reads a name like -delete as an action.
for i in "\${!paths[@]}"; do case "\${paths[$i]}" in /*) ;; *) paths[$i]="./\${paths[$i]}";; esac; done
bad=0
files=$(find "\${paths[@]}" \\( -type f -o -type l \\) 2>/dev/null | wc -l | tr -d ' ') || bad=1
kb=$(du -skc "\${paths[@]}" 2>/dev/null | tail -n1 | cut -f1) || bad=1
echo "$files $(( \${kb:-0} * 1024 )) \${#paths[@]} $# $unsure $bad"
find "\${paths[@]}" \\( -type f -o -type l \\) 2>/dev/null | head -n ${LIST_MAX}
exit 0
`;

/** The report for a count that met an error: what was found is the least, not the whole, and a size would mislead. */
function partialReport(risk, files, lines, paths) {
  return {
    summary: `${risk.label} (could not measure all of it)`,
    lines,
    more: Math.max(0, files - lines.length),
    note: files > 0
      ? `Paths: ${paths.join(" ")}. Some folders could not be read, so this would delete at least ${files} ${files === 1 ? "file" : "files"}, maybe more.`
      : `Paths: ${paths.join(" ")}. Some folders could not be read, so I can't tell how many files this would delete.`,
  };
}

async function measureRm($, risk, cwd) {
  if (risk.targets.length === 0) {
    return risk.piped
      ? { summary: `${risk.label} on what an earlier command lists`, lines: [], note: "The paths come from an earlier command, so I can't list them." }
      : { summary: "rm with no paths", lines: [], note: "No paths to expand." };
  }
  if (risk.targets.some(untouchable)) {
    return networkReport(risk, risk.targets);
  }
  if (risk.targets.some((t) => /\$|`|[{}]/.test(t))) {
    return unexpandedReport(risk, risk.targets);
  }
  const run = await runBash($, RM_SCRIPT, risk.targets, { cwd, timeoutMs: 15000 });
  const [head, ...rest] = run.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l !== "");
  // The first line is "files bytes found targets unsure bad"; anything else is a measuring that failed.
  if (!/^\d+ \d+ \d+ \d+ \d+ \d+$/.test(head ?? "")) {
    return { summary: `${risk.label} (could not measure it)`, lines: [], note: `The measuring gave no result I can read${run.stderr.trim() === "" ? "" : `: ${run.stderr.trim().slice(0, 200)}`}.` };
  }
  const [files, bytes, found, seen, unsure, bad] = head.split(" ").map(Number);
  const lines = rest.map((l) => l.replace(/^\.\//, ""));
  if (!found) {
    // Only a clean run (exit code 0) that saw every target, could look at every place a target would
    // be, and found none says there is nothing; canPass and honest decide what that allows and shows.
    return { summary: `delete nothing: no file matches ${risk.targets.join(" ")}`, lines: [], note: "The paths don't exist, so rm has nothing to remove.", empty: true, nothing: run.exitCode === 0 && seen === risk.targets.length && unsure === 0 && bad === 0 };
  }
  if (bad || unsure || run.exitCode !== 0) {
    return partialReport(risk, files, lines, risk.targets);
  }
  if (!files) {
    return { summary: `delete ${found} ${found === 1 ? "path" : "paths"} with no files in ${found === 1 ? "it" : "them"}`, lines: [], note: `Paths: ${risk.targets.join(" ")}` };
  }
  return {
    summary: `delete ${files} ${files === 1 ? "file" : "files"} (about ${size(bytes)})`,
    lines,
    more: Math.max(0, files - rest.length),
    note: `Paths: ${risk.targets.join(" ")}`,
  };
}

// Counts the files below the given paths without following junctions or symbolic links.
// Output: "files bytes found links bad seen unsure", then up to LIST_MAX percent-encoded file paths.
// `bad` counts errors other than "path not found" and folders below a target that can't be listed;
// `unsure` counts targets not found whose nearest existing folder above can't be listed either, and
// targets not found whose full path has 248 characters or more: Windows PowerShell 5.1 does not see
// such paths, while PowerShell 7 finds them and would delete them.
const PS_RM_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$in=([Console]::In.ReadToEnd()|ConvertFrom-Json).t",
  "if($null -eq $in){'no input'; exit 3}",
  "$n=0;$bytes=0;$found=0;$links=0;$bad=0;$seen=0;$unsure=0",
  "$list=New-Object Collections.ArrayList;$stack=New-Object Collections.Stack",
  "function Test-Gone($p){ $q=$p; while($true){ $q=Split-Path -Path $q -Parent; if([string]::IsNullOrEmpty($q)){$q='.'}; if(Test-Path -LiteralPath $q){ $d=Get-Item -LiteralPath $q -Force; if($d -isnot [IO.DirectoryInfo]){return $true}; try{ [void]$d.EnumerateFileSystemInfos().GetEnumerator().MoveNext(); return $true }catch{ return $false } }; if($q -eq '.'){return $false} } }",
  "function Test-Long($p){ try{ $f=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($p) }catch{ return $true }; return ($null -eq $f -or $f.Length -ge 248) }",
  "foreach($t in @($in)){ if($null -ne $t.p){$seen++}; $e=$null; if($t.lit){$r=@(Get-Item -LiteralPath $t.p -Force -ErrorVariable e)}else{$r=@(Get-Item -Path $t.p -Force -ErrorVariable e)}; foreach($x in @($e)){ if($x.FullyQualifiedErrorId -notlike 'PathNotFound*'){$bad++}elseif((Test-Long $t.p) -or -not (Test-Gone $t.p)){$unsure++} }; foreach($i in $r){ $found++; if($i -is [IO.DirectoryInfo]){ if($i.Attributes -band 1024){$links++}else{$stack.Push($i)} }else{ $n++; $bytes+=$i.Length; if($list.Count -lt " + LIST_MAX + "){[void]$list.Add($i.FullName)} } } }",
  "while($stack.Count -gt 0){ $d=$stack.Pop(); try{ foreach($c in $d.EnumerateFileSystemInfos()){ if($c -is [IO.DirectoryInfo]){ if($c.Attributes -band 1024){$links++}else{$stack.Push($c)} }else{ $n++; $bytes+=$c.Length; if($list.Count -lt " + LIST_MAX + "){[void]$list.Add($c.FullName)} } } }catch{$bad++} }",
  "'{0} {1} {2} {3} {4} {5} {6}' -f $n,$bytes,$found,$links,$bad,$seen,$unsure",
  "foreach($p in $list){[Uri]::EscapeDataString($p)}",
  "exit 0",
].join("; ");

async function measureRmPs($, risk, cwd) {
  const paths = risk.targets.map((t) => t.p);
  if (risk.unmeasurable) {
    return { summary: `${risk.label}: deletes every matching file in the folder and below it`, lines: [], note: `Paths: ${paths.join(" ")}. I don't measure del /s, because it matches names at every level.` };
  }
  if (paths.length === 0) {
    // No path is named on the line, so there is nothing to look at. A pipeline may still hand it paths; they are not known here.
    return { summary: `${risk.label} with no path named`, lines: [], note: "No path is named on the command line, so I can't list what it removes (it may take its paths from an earlier command in a pipeline)." };
  }
  if (paths.some(untouchable)) {
    return networkReport(risk, paths);
  }
  if (risk.targets.some((t) => t.dyn)) {
    return unexpandedReport(risk, paths);
  }
  const run = await runPowerShell($, PS_RM_SCRIPT, { t: risk.targets.map(({ p, lit }) => ({ p, lit })) }, { cwd, timeoutMs: 25000 });
  const [head, ...rest] = run.stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  // The first line is "files bytes found links bad seen unsure"; anything else is a measuring that failed.
  if (!/^\d+ \d+ \d+ \d+ \d+ \d+ \d+$/.test(head ?? "")) {
    return { summary: `${risk.label} (could not measure it)`, lines: [], note: `The measuring gave no result I can read${run.stderr.trim() === "" ? "" : `: ${run.stderr.trim().slice(0, 200)}`}.` };
  }
  const [files, bytes, found, links, bad, seen, unsure] = head.split(" ").map(Number);
  const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const lines = rest.map((l) => {
    let full;
    try {
      full = decodeURIComponent(l).replace(/\\/g, "/");
    } catch {
      full = l; // not percent-encoded as expected: shown as it came
    }
    return full.toLowerCase().startsWith(`${base}/`) ? full.slice(base.length + 1) : full;
  });
  const extra = [
    risk.filters ? "Include, Exclude and Filter are not applied here, so the real number may be smaller." : "",
    links ? `${links} junction or symbolic link folder${links === 1 ? "" : "s"} not followed.` : "",
  ].filter((s) => s !== "").join(" ");
  if (!found) {
    // Only a clean run that saw every target, met no error other than "path not found" (a drive it
    // cannot look at, no access) and could look at every place a target would be says there is nothing.
    return { summary: `delete nothing: no file matches ${paths.join(" ")}`, lines: [], note: "The paths don't exist, so there is nothing to remove.", empty: true, nothing: run.exitCode === 0 && bad === 0 && unsure === 0 && seen === paths.length };
  }
  if (bad || unsure || run.exitCode !== 0) {
    const report = partialReport(risk, files, lines, paths);
    return { ...report, note: `${report.note} ${extra}`.trim() };
  }
  if (!files) {
    return { summary: `delete ${found} ${found === 1 ? "path" : "paths"} with no files in ${found === 1 ? "it" : "them"}`, lines: [], note: `Paths: ${paths.join(" ")}. ${extra}`.trim() };
  }
  return {
    summary: `delete ${files} ${files === 1 ? "file" : "files"} (about ${size(bytes)})`,
    lines,
    more: Math.max(0, files - lines.length),
    note: `Paths: ${paths.join(" ")}. ${extra}`.trim(),
  };
}

async function measureGit($, risk, cwd) {
  if (risk.scope === "unknown") {
    // Nothing is run: a list from the wrong repository or work tree would mislead.
    return { summary: `${risk.label} (scope unknown)`, lines: [], note: "The command uses options Holdpane does not follow (a forced checkout or switch, another source, --git-dir, --work-tree, -c, GIT_DIR and the like), so I can't tell which changes or commits it would throw away." };
  }
  if (risk.kind === "git-push-force") {
    return await measurePush($, risk, cwd);
  }
  if (risk.kind === "git-clean") {
    const flags = [];
    const paths = [];
    for (let i = 0; i < risk.args.length; i += 1) {
      const a = risk.args[i];
      if (a === "--") {
        paths.push(...risk.args.slice(i + 1));
        break;
      }
      if (a === "-e" || a === "--exclude") {
        flags.push(a, risk.args[i + 1] ?? "");
        i += 1;
      } else if (a.startsWith("--exclude=") || /^-e./.test(a)) {
        flags.push(a);
      } else if (/^-[a-zA-Z]+$/.test(a)) {
        const kept = a.replace(/[finq]/g, ""); // -n is added below; -f, -i and -q would change the dry run
        if (kept !== "-") {
          flags.push(kept);
        }
        if (a.endsWith("e")) {
          flags.push(risk.args[i + 1] ?? ""); // -fde 'pattern': the e takes the next word
          i += 1;
        }
      } else if (!a.startsWith("-")) {
        paths.push(a);
      }
    }
    const run = await $.process.run([...GIT, "clean", "-n", ...flags, "--", ...paths], { cwd, timeoutMs: 15000 });
    if (run.exitCode !== 0) {
      return { summary: "git clean (could not dry-run it)", lines: [], note: run.stderr.trim().slice(0, 200) };
    }
    const gone = run.stdout.split("\n").filter((l) => l.startsWith("Would remove ")).map((l) => l.slice(13).trim());
    return {
      empty: gone.length === 0,
      summary: gone.length === 0 ? "remove nothing: no untracked files match" : `remove ${gone.length} untracked ${gone.length === 1 ? "path" : "paths"}`,
      lines: gone.slice(0, LIST_MAX),
      more: Math.max(0, gone.length - LIST_MAX),
      note: "From git clean -n. Untracked files are not in git, so they can't be recovered.",
    };
  }
  const status = await $.process.run([...GIT, "-c", "core.quotepath=false", "status", "--porcelain"], { cwd, timeoutMs: 15000 });
  if (status.exitCode !== 0) {
    return { summary: `${risk.label} (not a git repo here?)`, lines: [], note: status.stderr.trim().slice(0, 200) };
  }
  const rows = status.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.length > 3 && !l.startsWith("??"));
  // reset --hard drops staged and unstaged changes; checkout -- . drops unstaged ones.
  const lost = risk.kind === "git-reset" ? rows : rows.filter((l) => l[1] !== " ");
  const stat = await $.process.run([...GIT, "diff", "--no-ext-diff", "--no-textconv", "--shortstat", risk.kind === "git-reset" ? "HEAD" : "--"], { cwd, timeoutMs: 15000 });
  const shortstat = stat.exitCode === 0 ? stat.stdout.trim() : "";
  return {
    empty: lost.length === 0,
    summary: lost.length === 0 ? "discard nothing: no uncommitted changes" : `discard uncommitted changes in ${lost.length} ${lost.length === 1 ? "file" : "files"}`,
    lines: lost.slice(0, LIST_MAX).map((l) => `${l.slice(0, 2)} ${l.slice(3)}`),
    more: Math.max(0, lost.length - LIST_MAX),
    note: shortstat !== "" ? `${shortstat}. Uncommitted changes can't be recovered.` : "From git status --porcelain.",
  };
}

async function measurePush($, risk, cwd) {
  const positional = risk.args.filter((a) => !a.startsWith("-"));
  const remote = positional[0] ?? "origin";
  // A refspec is src:dst. With no colon, the local branch of the same name is pushed.
  const spec = (positional[1] ?? "").replace(/^\+/, "");
  let [source, branch] = spec.includes(":") ? spec.split(":") : [spec, spec];
  branch = (branch ?? "").replace(/^refs\/heads\//, "");
  if (source.startsWith("-") || branch.startsWith("-") || remote.startsWith("-")) {
    return { summary: "force-push", lines: [], note: "The branch names start with a dash, so I can't tell which commits the push would drop." };
  }
  if (!branch || branch === "HEAD") {
    // No refspec, or `git push origin HEAD`: the current branch is pushed to its namesake.
    const head = await $.process.run([...GIT, "rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeoutMs: 10000 });
    branch = head.exitCode === 0 ? head.stdout.trim() : "";
    source = "HEAD";
    if (branch === "" || branch === "HEAD") {
      return { summary: "force-push (could not measure it)", lines: [], note: "I can't tell which branch this pushes (no current branch, or git failed), so I can't tell which commits it would drop." };
    }
  }
  source = source || "HEAD";
  const ref = `${remote}/${branch}`;
  const known = await $.process.run([...GIT, "rev-parse", "--verify", "--quiet", ref], { cwd, timeoutMs: 10000 });
  if (known.exitCode !== 0) {
    return { summary: `force-push to ${ref}`, lines: [], note: `No local copy of ${ref}, so I can't tell which commits the push would drop. Run git fetch first.` };
  }
  const log = await $.process.run([...GIT, "log", "--oneline", "--no-decorate", "--end-of-options", `${source}..${ref}`], { cwd, timeoutMs: 15000 });
  if (log.exitCode !== 0) {
    return { summary: `force-push to ${ref} (could not measure it)`, lines: [], note: `git log failed, so I can't tell which commits on ${ref} the push would drop.${log.stderr.trim() === "" ? "" : ` ${log.stderr.trim().slice(0, 200)}`}` };
  }
  const dropped = log.stdout.split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l !== "");
  return {
    empty: dropped.length === 0,
    summary: dropped.length === 0 ? `force-push to ${ref}: drops no commits` : `force-push to ${ref}: drops ${dropped.length} ${dropped.length === 1 ? "commit" : "commits"}`,
    lines: dropped.slice(0, LIST_MAX),
    more: Math.max(0, dropped.length - LIST_MAX),
    note: `Commits on ${ref} that ${source} doesn't have, as of the last fetch.`,
  };
}

// The tool's own status command is NOT run for the pane: it loads the project's code
// (manage.py, the alembic revisions, prisma from node_modules) before you have answered.
const MIGRATION_STATUS = {
  django: "python manage.py showmigrations",
  alembic: "alembic history -r current:head",
  rails: "bin/rails db:migrate:status",
  prisma: "npx prisma migrate status",
};

function measureMigrations(risk) {
  const status = MIGRATION_STATUS[risk.tool];
  return {
    summary: `run ${risk.label}`,
    lines: [],
    note: `I don't list the pending migrations: the status command runs your project's code, and you haven't answered yet.${status ? ` Check with: ${status}` : ""}`,
  };
}

function size(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${bytes || 0} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = -1;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

// ---- Drawing --------------------------------------------------------------

// The pane shows at most this much of the command, wrapped, and says how much it cut.
const PANE_COMMAND_CHARS = 400;

function paneRows(report, command) {
  const commandRows = Math.min(4, Math.floor(Math.min(visible(command).length, PANE_COMMAND_CHARS) / 100));
  return Math.min(24, 10 + commandRows + report.lines.length + (report.more ? 1 : 0));
}

function draw(t, state) {
  const { Box, Text, Button } = t;
  const { report } = state;
  // Everything from the command or the measuring is drawn with its hidden characters written out.
  const list = report.lines.map((line, i) => Text({ key: `l${i}`, children: `  ${shown(line, 300)}`, wrap: "truncate-end" }));
  if (report.more) {
    list.push(Text({ key: "more", dimColor: true, children: `  + ${report.more} more` }));
  }
  // The buttons answer the call this pane was drawn for, never whichever one is held now.
  const decide = (choice) => () => {
    if (state.decision === null) {
      state.decision = choice;
    }
  };
  return Box({
    flexDirection: "column",
    borderStyle: "round",
    borderColor: "yellow",
    paddingX: 1,
    children: [
      Box({ key: "title", marginBottom: 1, children: Text({ bold: true, color: "yellow", children: `⚠  Holdpane · ${shown(state.risk.label, 120)}` }) }),
      Text({ key: "cmd", children: [Text({ dimColor: true, children: "Command  " }), Text({ bold: true, children: shown(state.command, PANE_COMMAND_CHARS) })], wrap: "wrap" }),
      Text({ key: "sum", children: [Text({ dimColor: true, children: "Would    " }), Text({ color: "red", bold: true, children: shown(report.summary, 300) })] }),
      Box({ key: "list", flexDirection: "column", marginTop: 1, children: list }),
      report.note ? Text({ key: "note", dimColor: true, italic: true, children: shown(report.note, 600), wrap: "wrap" }) : null,
      Box({
        key: "buttons",
        marginTop: 1,
        gap: 2,
        children: [
          // No hotkey on Proceed: a typed "1" must never run a command. Cancel has the focus.
          Button({ key: "proceed", label: "Proceed", plain: true, onPress: decide("proceed") }),
          Button({ key: "cancel", label: "Cancel", hotkey: "2", plain: true, autoFocus: true, onPress: decide("cancel") }),
          Text({ key: "hint", dimColor: true, children: "Claude is waiting on your answer" }),
        ],
      }),
    ],
  });
}
