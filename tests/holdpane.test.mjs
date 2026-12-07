// Tests of hooks/holdpane.mjs against a stand-in host (tests/host.mjs). Run: node --test
//
// Nothing here runs a shell or deletes anything: the host answers what the measuring programs
// print, and a test checks whether the module lets a command through (`ran`) or holds it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { callTool, setup } from "./host.mjs";

// HOLDPANE_MODULE points the tests at another copy of the module (to see that they fail on an older one).
const MODULE = process.env.HOLDPANE_MODULE ?? fileURLToPath(new URL("../hooks/holdpane.mjs", import.meta.url));

/** Runs one command and says what happened: "pass" (ran without a question), "held" (asked, refused), or the deny text. */
async function outcome(tool, command, { options = {}, overrides = {} } = {}) {
  const host = await setup(MODULE, options, overrides);
  const r = await callTool(host, tool, command);
  return { host, ...r, how: r.ran && host.asked.length === 0 && host.opened.length === 0 ? "pass" : host.asked.length + host.opened.length > 0 && !r.ran ? "held" : r.ran ? "ran after a question" : "refused" };
}

// ---- Rule K: a rm or Remove-Item whose target does not exist runs without a pane -------------
//
// The fake host measures "nothing found" for every command here, which is the worst case for the
// rule: the only thing between these commands and a pass is canPass reading the raw text.

// Every one of these deletes something or may, and must stop even if the measuring says "nothing".
// The first group is the list of commands the two reviews of 0.3.5 got through.
const MUST_BE_HELD = [
  // Bash, review Claude H1: Holdpane read the words differently than the shell
  ["Bash", "rm -rf sr\\c"],
  ["Bash", "rm -rf my\\ folder"],
  ["Bash", "rm -rf \"sr\"c"],
  ["Bash", "rm -rf 'sr'c"],
  ["Bash", "rm -rf ~+"],
  ["Bash", "rm -rf ~+/src"],
  ["Bash", "rm -rf ~-/src"],
  ["Bash", "rm -rf ~Steven/Documents"],
  ["Bash", "bash -c 'rm -rf sr\\c'"],
  ["Bash", "sudo rm -rf sr\\c"],
  ["Bash", "powershell -Command Remove-Item -Recurse -Force 'sr'c"],
  ["Monitor", "rm -rf sr\\c"],
  // PowerShell and cmd, review Claude H2
  ["PowerShell", "cmd /c rd /s /q s^rc"],
  ["PowerShell", "cmd /c rmdir /s /q \"s\"^rc"],
  ["PowerShell", "cmd /c rd /s /q \"sr\"c"],
  ["Bash", "cmd //c rd /s /q s^rc"],
  ["PowerShell", "Remove-Item -Recurse -Force \"sr\"c"],
  // Redirects, review Codex H2: they can overwrite a file whatever the target is
  ["Bash", "rm -rf nothere > log.txt"],
  ["Bash", "rm -rf nothere 2> err.txt"],
  ["Bash", "rm -rf nothere >> log.txt"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere > log.txt"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere 2> err.txt"],
  // Nested, Monitor, review Codex M7
  ["Bash", "xargs rm -rf < list"],
  ["Bash", "powershell -Command \"Remove-Item -Recurse -Force nothere\""],
  ["Bash", "env rm -rf nothere"],
  ["Bash", "\\rm -rf nothere"],
  ["Bash", "/bin/rm -rf nothere"],
  // More than one command, or a command made at run time
  ["Bash", "rm -rf nothere; echo x"],
  ["Bash", "rm -rf nothere && ls"],
  ["Bash", "mkdir nothere && rm -rf nothere"],
  ["Bash", "rm -rf nothere &"],
  ["Bash", "rm -rf nothere\nls"],
  ["Bash", "rm -rf $HOME/x"],
  ["Bash", "rm -rf `echo x`"],
  ["Bash", "rm -rf {a,b}"],
  ["Bash", "rm -rf nothere*"],
  ["Bash", "rm -rf nothere?"],
  ["Bash", "rm -rf [n]othere"],
  ["Bash", "rm -rf -- nothere"],
  ["Bash", "rm -rf"],
  ["Bash", "rm -rf nothere \"with space\""],
  ["Bash", "rm -rf C:\\nothere"],
  ["Bash", "rm -rf C:nothere"],
  ["Bash", "rm -rf //server/share/x"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere; Write-Host x"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere | Out-Null"],
  ["PowerShell", "Remove-Item -Recurse -Force .\\nothere"],
  ["PowerShell", "Remove-Item -Recurse -Force a,b"],
  ["PowerShell", "Remove-Item -Recurse -Force $x"],
  ["PowerShell", "Remove-Item -Recurse -Force -Path $x"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere*"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere -Filter *.txt"],
  ["PowerShell", "Remove-Item -Recurse -Force -Path:nothere"],
  ["PowerShell", "Remove-Item -Recurse:$true nothere"],
  ["PowerShell", "powershell -Command \"Remove-Item -Recurse -Force nothere\""],
  ["PowerShell", "& Remove-Item -Recurse -Force nothere"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere `\n -ErrorAction Stop"],
  ["PowerShell", "$null = Remove-Item -Recurse -Force nothere"],
  ["PowerShell", "Remove-Item –Recurse -Force nothere"], // an en dash in front of the parameter
  ["PowerShell", "Remove-Item -Recurse -Force zz:/x\\y"],
  ["PowerShell", "Remove-Item -Recurse -Force HKLM:/x"],
  ["PowerShell", "Remove-Item -Recurse -Force"],
  ["Monitor", "rm -rf nothere > log"],
  ["Monitor", "rm -rf nothere; ls"],
];

// Plain commands on targets that are not there: nothing to lose, so no pane.
const MAY_PASS = [
  ["Bash", "rm -rf nothere"],
  ["Bash", "rm -r nothere"],
  ["Bash", "rm -f nothere"],
  ["Bash", "rm -rf nothere/sub"],
  ["Bash", "rm -rf ./nothere"],
  ["Bash", "rm -rf nothere src2"],
  ["Bash", "rm -rf C:/nothere"],
  ["Bash", "rm --recursive --force nothere"],
  ["Bash", "  rm -rf nothere  "],
  ["Bash", "rm -rf build_2.x/out-dir"],
  ["Bash", "\nrm -rf nothere\n"],
  ["Bash", "rm --recurs --forc nothere"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere"],
  ["PowerShell", "remove-item -recurse -force nothere"],
  ["PowerShell", "Remove-Item -r -fo nothere"],
  ["PowerShell", "ri -Force -Recurse nothere"],
  ["PowerShell", "rm -Recurse nothere"],
  ["PowerShell", "Remove-Item -Recurse -Path nothere"],
  ["PowerShell", "Remove-Item -Recurse -LiteralPath nothere"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere -ErrorAction SilentlyContinue"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere -Include foo"],
  ["PowerShell", "rd -Recurse nothere/sub"],
  ["PowerShell", "Remove-Item -Recurse -Force nothere\r\n"],
];

test("rule K: commands the reviews got through are held, even if the measuring says nothing is there", async () => {
  for (const [tool, command] of MUST_BE_HELD) {
    const r = await outcome(tool, command);
    assert.equal(r.ran, false, `${tool}: ${JSON.stringify(command)} was let through`);
  }
});

test("rule K: the held ones that Holdpane recognises as risky ask a question (none is silently refused or run)", async () => {
  // Commands that are not risky at all (PowerShell `rm -rf`, an unknown shape) are outside this check: they never ran into the rule.
  for (const [tool, command] of MUST_BE_HELD) {
    const r = await outcome(tool, command);
    assert.ok(r.how === "held" || r.how === "refused", `${tool}: ${JSON.stringify(command)} -> ${r.how}`);
  }
});

test("rule K: plain rm and Remove-Item on targets that do not exist run without a pane", async () => {
  for (const [tool, command] of MAY_PASS) {
    const r = await outcome(tool, command);
    assert.equal(r.how, "pass", `${tool}: ${JSON.stringify(command)} -> ${r.how}`);
  }
});

test("rule K: a target that exists is held", async () => {
  for (const [tool, command, name] of [["Bash", "rm -rf src", "src"], ["Bash", "rm -rf nothere src", "src"], ["PowerShell", "Remove-Item -Recurse -Force src", "src"], ["Monitor", "rm -rf src", "src"], ["Bash", "rm -rf .", "."], ["Bash", "rm -rf ..", ".."], ["PowerShell", "Remove-Item -Recurse -Force .", "."]]) {
    const exists = new Set([name]);
    const r = await outcome(tool, command, { overrides: { exists } });
    assert.equal(r.how, "held", `${tool}: ${command}`);
  }
});

// A measuring that did not complete cleanly never counts as "nothing found" (review Codex H1).
const BAD_BASH = {
  "exit 1 with text instead of numbers": { exitCode: 1, stdout: "bash: boom\n", stderr: "" },
  "exit 1 and a clean-looking result": { exitCode: 1, stdout: "0 0 0 1 0 0\n", stderr: "" },
  "exit 0 and no output": { exitCode: 0, stdout: "", stderr: "" },
  "a header without the target count": { exitCode: 0, stdout: "0 0 0\n", stderr: "" },
  "an old header without unsure and bad": { exitCode: 0, stdout: "0 0 0 1\n", stderr: "" },
  "a header with NaN": { exitCode: 0, stdout: "0 0 x 1 0 0\n", stderr: "" },
  "saw fewer targets than asked": { exitCode: 0, stdout: "0 0 0 0 0 0\n", stderr: "" },
  "saw more targets than asked": { exitCode: 0, stdout: "0 0 0 2 0 0\n", stderr: "" },
  "an extra field": { exitCode: 0, stdout: "0 0 0 1 0 0 7\n", stderr: "" },
  "a target that may exist (a folder above it can't be read)": { exitCode: 0, stdout: "0 0 0 1 1 0\n", stderr: "" },
  "a counting error": { exitCode: 0, stdout: "0 0 0 1 0 1\n", stderr: "" },
};
const BAD_PS = {
  "exit 1 with text instead of numbers": { exitCode: 1, stdout: "boom\n", stderr: "" },
  "exit 1 and a clean-looking result": { exitCode: 1, stdout: "0 0 0 0 0 1 0\n", stderr: "" },
  "exit 0 and no output": { exitCode: 0, stdout: "", stderr: "" },
  "an old header without bad and seen": { exitCode: 0, stdout: "0 0 0 0\n", stderr: "" },
  "an old header without unsure": { exitCode: 0, stdout: "0 0 0 0 0 1\n", stderr: "" },
  "an error that was not path-not-found (bad 1)": { exitCode: 0, stdout: "0 0 0 0 1 1 0\n", stderr: "" },
  "a target that may exist (a folder above it can't be listed)": { exitCode: 0, stdout: "0 0 0 0 0 1 1\n", stderr: "" },
  "saw fewer targets than asked": { exitCode: 0, stdout: "0 0 0 0 0 0 0\n", stderr: "" },
  "a null line with an error text": { exitCode: 0, stdout: "$null\n", stderr: "Cannot bind" },
};

test("rule K: a measuring that fails or is incomplete holds the command (Bash)", async () => {
  for (const [what, answer] of Object.entries(BAD_BASH)) {
    for (const [tool, command] of [["Bash", "rm -rf nothere"], ["Monitor", "rm -rf nothere"]]) {
      const run = async (argv, init, host, def) => (argv[0] === "bash" && argv[3] === "holdpane" ? answer : def(argv, init));
      const r = await outcome(tool, command, { overrides: { run } });
      assert.equal(r.how, "held", `${tool} ${what}`);
      assert.doesNotMatch(r.host.asked[0].question, /nothing/, `${tool} ${what}`);
    }
  }
});

test("rule K: a measuring that fails or is incomplete holds the command (PowerShell)", async () => {
  for (const [what, answer] of Object.entries(BAD_PS)) {
    const run = async (argv, init, host, def) => (argv[0] === "pwsh" && init?.stdin !== undefined ? answer : def(argv, init));
    const r = await outcome("PowerShell", "Remove-Item -Recurse -Force nothere", { overrides: { run } });
    assert.equal(r.how, "held", what);
    assert.doesNotMatch(r.host.asked[0].question, /nothing/, what);
  }
});

test("rule K: a program that cannot be started holds the command", async () => {
  const run = async (argv, init, host, def) => {
    if (argv[0] === "bash" && argv[3] === "holdpane") {
      throw new Error("spawn failed");
    }
    return def(argv, init);
  };
  const r = await outcome("Bash", "rm -rf nothere", { overrides: { run } });
  assert.equal(r.how, "held");
});

test("PowerShell with no path named is not reported as a pipeline", async () => {
  const r = await outcome("PowerShell", "Remove-Item -Recurse -Force");
  const question = r.host.asked[0].question;
  assert.ok(!/pipeline passes/i.test(question), question);
  assert.match(question, /no path named/);
});

// ---- Time: reading a hostile command line ------------------------------------------------------
//
// Some patterns on a long line used to cost time that grew with the square of its length (the
// reviews found 14 to 30 seconds at 100000 characters). The reading is linear now; the host gives a
// hook 10 seconds of its own time, and the longest line that is read stays limited to 16000 characters.

const MAX_READ = 16000;
const HOSTILE = {
  digits: "1".repeat(MAX_READ),
  "closing parentheses": `${")".repeat(MAX_READ - 1)}x`,
  "closing braces": `${"}".repeat(MAX_READ - 1)}x`,
  "a, spaces, a": `a${" ".repeat(MAX_READ - 2)}a`,
  "spaces after rm": `rm${" ".repeat(MAX_READ - 2)}`,
  "digits after a redirect": `echo x >${"1".repeat(MAX_READ - 8)}`,
  "Remove-Item with a long list": `Remove-Item -Recurse ${"a,".repeat((MAX_READ - 21) / 2)}`,
  "nested quotes": `${"'\"".repeat(MAX_READ / 2)}`,
  "backslashes": "\\".repeat(MAX_READ),
  "backticks": "`".repeat(MAX_READ),
  "heredoc openers": "<<a\n".repeat(MAX_READ / 4),
};
const TIME_BUDGET_MS = 5000; // half of what the host gives a hook, for a slow machine

test("time: the longest line that is read costs a few seconds at most, in every tool", async () => {
  for (const [name, line] of Object.entries(HOSTILE)) {
    assert.ok(line.length <= MAX_READ, `${name}: ${line.length}`);
    for (const tool of ["Bash", "PowerShell", "Monitor"]) {
      // 100000 is asked for; the bound brings it down to 16000.
      const host = await setup(MODULE, { maxCommandChars: 100000 });
      const started = performance.now();
      await callTool(host, tool, line);
      const took = performance.now() - started;
      assert.ok(took < TIME_BUDGET_MS, `${tool} / ${name}: ${Math.round(took)} ms`);
    }
  }
});

test("time: a line over 16000 characters is held without being read, whatever the setting asks", async () => {
  for (const asked of [100000, 1e9, Infinity, 16000]) {
    const r = await outcome("Bash", `${"1".repeat(MAX_READ)}x`, { options: { maxCommandChars: asked } });
    assert.equal(r.how, "held", `setting ${asked}`);
    assert.match(r.host.asked[0].question, /a very long command/);
  }
  // At the limit the line is read: harmless text runs.
  const r = await outcome("Bash", "1".repeat(MAX_READ), { options: { maxCommandChars: 100000 } });
  assert.equal(r.how, "pass");
});

// ---- Deadline: an answer counts only if it comes in time ----------------------------------------
//
// The tests drive the clock: every wait of the module moves it by 250 ms, and `sleepHook` runs
// inside the wait, which is where an answer can arrive in the last pause before the deadline.

const SHORT = { holdMinutes: 0.5 }; // 30 seconds
const LIMIT_MS = 30000;

/** The label of the Proceed choice in what `ui.ask` was given. */
function proceedLabel(asked) {
  const options = Array.isArray(asked.options) ? asked.options : asked.options.options;
  return options.find((o) => /proceed/i.test(o));
}

/** A host whose ask never answers by itself; `answer(label)` answers it. */
function askingHost(extra = {}) {
  let resolveAsk = () => {};
  const overrides = {
    surfaces: [],
    exists: new Set(["src"]),
    askImpl: () => new Promise((resolve) => { resolveAsk = resolve; }),
    ...extra,
  };
  return { overrides, answer: (label) => resolveAsk(label) };
}

test("deadline (question): an answer in the last pause before the deadline does not run the command", async () => {
  const { overrides, answer } = askingHost();
  const host = await setup(MODULE, SHORT, overrides);
  let sent = false;
  host.sleepHook = (h) => {
    if (h.asked.length > 0 && !sent && h.now + 250 >= h.asked[0].at + LIMIT_MS) {
      sent = true;
      answer(proceedLabel(h.asked[0])); // arrives during the pause that ends past the deadline
    }
  };
  const r = await callTool(host, "Bash", "rm -rf src");
  assert.ok(sent, "the answer was not sent");
  assert.equal(r.ran, false);
  assert.match(r.deny, /no answer within 30 seconds/);
});

test("deadline (question): an answer before the deadline runs the command", async () => {
  const { overrides, answer } = askingHost();
  const host = await setup(MODULE, SHORT, overrides);
  let sent = false;
  host.sleepHook = (h) => {
    if (h.asked.length > 0 && !sent && h.now >= h.asked[0].at + LIMIT_MS - 3000) {
      sent = true;
      answer(proceedLabel(h.asked[0]));
    }
  };
  const r = await callTool(host, "Bash", "rm -rf src");
  assert.ok(sent);
  assert.equal(r.ran, true);
});

test("deadline (pane): an answer in the last pause before the deadline does not run the command", async () => {
  const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]) });
  let pressed = false;
  host.sleepHook = (h) => {
    if (h.opened.length > 0 && !pressed && h.now + 250 >= h.opened[0].at + LIMIT_MS) {
      pressed = true;
      h.press("Proceed");
    }
  };
  const r = await callTool(host, "Bash", "rm -rf src");
  assert.ok(pressed, "Proceed was not pressed");
  assert.equal(r.ran, false);
  assert.match(r.deny, /no answer within 30 seconds/);
});

test("deadline (pane): Proceed before the deadline runs the command, Cancel does not", async () => {
  for (const [label, ran] of [["Proceed", true], ["Cancel", false]]) {
    const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]) });
    let pressed = false;
    host.sleepHook = (h) => {
      if (h.opened.length > 0 && !pressed && h.now >= h.opened[0].at + 5000) {
        pressed = true;
        h.press(label);
      }
    };
    const r = await callTool(host, "Bash", "rm -rf src");
    assert.equal(r.ran, ran, label);
  }
});

test("deadline: the wait time is counted from when the pane is shown, whatever the setting is", async () => {
  for (const minutes of [0.5, 1, 3]) {
    const host = await setup(MODULE, { holdMinutes: minutes }, { surfaces: ["terminal"], exists: new Set(["src"]) });
    const r = await callTool(host, "Bash", "rm -rf src");
    assert.equal(r.ran, false);
    const waited = host.now - host.opened[0].at;
    assert.ok(waited >= minutes * 60000 && waited <= minutes * 60000 + 1500, `${minutes} min: waited ${waited} ms`);
  }
});

test("interrupt: a turn interrupted while the pane is closing after Proceed does not run the command", async () => {
  const controller = new AbortController();
  const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]), closeImpl: async () => controller.abort() });
  let pressed = false;
  host.sleepHook = (h) => {
    if (h.opened.length > 0 && !pressed) {
      pressed = true;
      h.press("Proceed");
    }
  };
  const r = await callTool(host, "Bash", "rm -rf src", { signal: controller.signal });
  assert.ok(pressed);
  assert.equal(r.ran, false);
  assert.match(r.deny, /interrupted/);
});

test("interrupt: a turn interrupted before anything is shown opens no pane and asks no question", async () => {
  for (const surfaces of [["terminal"], []]) {
    // already interrupted when the call starts
    const controller = new AbortController();
    controller.abort();
    const a = await setup(MODULE, SHORT, { surfaces, exists: new Set(["src"]) });
    const ra = await callTool(a, "Bash", "rm -rf src", { signal: controller.signal });
    assert.equal(ra.ran, false);
    assert.equal(a.opened.length + a.asked.length, 0, `surfaces ${surfaces}: something was shown`);
    assert.match(ra.deny, /interrupted/);

    // interrupted during the measuring
    const during = new AbortController();
    const b = await setup(MODULE, SHORT, {
      surfaces,
      exists: new Set(["src"]),
      run: async (argv, init, host, def) => {
        if (argv[3] === "holdpane") {
          during.abort();
        }
        return def(argv, init);
      },
    });
    const rb = await callTool(b, "Bash", "rm -rf src", { signal: during.signal });
    assert.equal(rb.ran, false);
    assert.equal(b.opened.length + b.asked.length, 0, `surfaces ${surfaces}: something was shown after the interrupt`);
    assert.match(rb.deny, /interrupted/);
  }
});

test("interrupt: a turn interrupted while the question waits stops the wait", async () => {
  const controller = new AbortController();
  const { overrides } = askingHost();
  const host = await setup(MODULE, SHORT, overrides);
  host.sleepHook = (h) => {
    if (h.asked.length > 0) {
      controller.abort();
    }
  };
  const r = await callTool(host, "Bash", "rm -rf src", { signal: controller.signal });
  assert.equal(r.ran, false);
  assert.match(r.deny, /interrupted/);
});

// ---- Settings ------------------------------------------------------------------------------------

/** How long Holdpane waits with this setting: the wait time of a held command that nobody answers, in minutes. */
async function waitedMinutes(value) {
  const options = value === undefined ? {} : { holdMinutes: value };
  const host = await setup(MODULE, options, { surfaces: ["terminal"], exists: new Set(["src"]) });
  const r = await callTool(host, "Bash", "rm -rf src");
  assert.equal(r.ran, false);
  return Math.round(((host.now - host.opened[0].at) / 60000) * 100) / 100;
}

/** Whether a harmless line of `n` characters is read (passes) or held unread with this setting. */
async function isRead(value, n) {
  const options = value === undefined ? {} : { maxCommandChars: value };
  return (await outcome("Bash", "1".repeat(n), { options })).how === "pass";
}

test("settings: only a number counts; a number outside the bounds is moved to the nearest bound", async () => {
  const cases = [
    [undefined, 3], [3, 3], [0.5, 0.5], [1, 1], [15, 15], [12.5, 12.5],
    [0.1, 0.5], [0, 0.5], [-1, 0.5], [16, 15], [30, 15], [1e9, 15],
    [Infinity, 15], [-Infinity, 0.5],
    [NaN, 3], [null, 3], ["", 3], ["  ", 3], [false, 3], [true, 3], [[], 3], [[7], 3], ["5", 3], ["abc", 3], [{}, 3],
  ];
  for (const [value, minutes] of cases) {
    assert.equal(await waitedMinutes(value), minutes, `holdMinutes ${JSON.stringify(value)}`);
  }
  const lengths = [
    [undefined, 8000], [8000, 8000], [1000, 1000], [5000, 5000], [16000, 16000], [1234.6, 1235],
    [0, 1000], [999, 1000], [-5, 1000], [16001, 16000], [100000, 16000], [1e9, 16000],
    [Infinity, 16000], [-Infinity, 1000],
    [NaN, 8000], [null, 8000], ["", 8000], [false, 8000], [true, 8000], [[], 8000], ["5000", 8000], ["abc", 8000],
  ];
  for (const [value, chars] of lengths) {
    assert.ok(await isRead(value, chars), `maxCommandChars ${JSON.stringify(value)}: ${chars} characters should be read`);
    assert.ok(!(await isRead(value, chars + 1)), `maxCommandChars ${JSON.stringify(value)}: ${chars + 1} characters should be held unread`);
  }
});

// ---- The question dialog ---------------------------------------------------------------------------

test("question: Cancel comes first, the chip says Holdpane, and only the exact Proceed choice runs the command", async () => {
  for (const [answer, ran] of [["Cancel", false], ["Proceed", false], ["proceed", false], ["yes", false], ["Proceed,Cancel", false], ["", false], ["USE_LABEL", true]]) {
    const overrides = { surfaces: [], exists: new Set(["src"]), askImpl: (q, options) => Promise.resolve(answer === "USE_LABEL" ? options.options.find((o) => /proceed/i.test(o)) : answer) };
    const host = await setup(MODULE, {}, overrides);
    const r = await callTool(host, "Bash", "rm -rf src");
    const { options } = host.asked[0];
    assert.equal(options.options[0], "Cancel");
    assert.ok(/^Proceed/.test(options.options[1]) && options.options[1] !== "Proceed", `the Proceed label must not be the plain word that a person can type: ${options.options[1]}`);
    assert.equal(options.header, "Holdpane");
    assert.equal(r.ran, ran, `answer ${JSON.stringify(answer)}`);
  }
});

test("question: the text is short, ends in a question mark and sets the command apart", async () => {
  // A long summary (6000 characters of targets) and a long command must not make a long question.
  const command = `rm -rf ${"a ".repeat(2900)}b*`;
  const host = await setup(MODULE, {}, { surfaces: [] });
  await callTool(host, "Bash", command);
  const { question } = host.asked[0];
  assert.ok(question.length <= 1000, `question has ${question.length} characters`);
  assert.match(question, /\n\nCommand:\n.+\n\nRun it\?$/s);
  assert.match(question, / … \(\d+ more characters\)/); // cut, and says how much
  // A short command keeps its whole text.
  const short = await setup(MODULE, {}, { surfaces: [], exists: new Set(["src"]) });
  await callTool(short, "Bash", "rm -rf src");
  assert.match(short.asked[0].question, /Command:\nrm -rf src\n\nRun it\?$/);
});

test("question: where the pane cannot be shown, Holdpane asks instead (and does not leave a pane behind)", async () => {
  // 1. the host refuses the pane
  {
    const host = await setup(MODULE, {}, { surfaces: ["terminal"], exists: new Set(["src"]), openImpl: async () => { throw new Error("nobody could answer the pane"); } });
    const r = await callTool(host, "Bash", "rm -rf src");
    assert.equal(r.ran, false);
    assert.equal(host.asked.length, 1);
    assert.equal(host.closed.length, 0, "no pane was opened, so none is closed");
    assert.ok(host.debug.some((d) => /pane could not be opened.*nobody could answer/.test(d.text) && d.options.to === "debug"), JSON.stringify(host.debug));
  }
  // 2. the pane is not placed and no terminal can show the band: ask, and close the pane
  for (const surfaces of [["desktop"], ["mobile"], ["vscode", "mobile"]]) {
    const host = await setup(MODULE, {}, { surfaces, exists: new Set(["src"]), openImpl: async () => ({ isPlaced: false, reason: "no surface places panes" }) });
    const r = await callTool(host, "Bash", "rm -rf src");
    assert.equal(r.ran, false);
    assert.equal(host.asked.length, 1, `surfaces ${surfaces}`);
    assert.equal(host.closed.length, 1, "the unplaced pane is closed");
    assert.ok(host.debug.some((d) => /not placed \(no surface places panes\)/.test(d.text)));
  }
  // 3. the pane is not placed but a terminal draws the band: no question, the band waits
  {
    const host = await setup(MODULE, SHORT, { surfaces: ["terminal", "mobile"], exists: new Set(["src"]), openImpl: async () => ({ isPlaced: false, reason: "narrow" }) });
    const r = await callTool(host, "Bash", "rm -rf src");
    assert.equal(r.ran, false);
    assert.equal(host.asked.length, 0);
    assert.equal(host.closed.length, 1);
  }
});

test("question: a pane is closed only if it was opened", async () => {
  for (const [tool, command] of [["Bash", "rm -rf nothere"], ["PowerShell", "Remove-Item -Recurse -Force nothere"]]) {
    const r = await outcome(tool, command, { overrides: { surfaces: ["terminal"] } });
    assert.equal(r.how, "pass");
    assert.equal(r.host.closed.length, 0, `${tool}: ui.close after a pass`);
  }
  const asked = await setup(MODULE, {}, { surfaces: [], exists: new Set(["src"]) });
  await callTool(asked, "Bash", "rm -rf src");
  assert.equal(asked.closed.length, 0, "a question has no pane to close");
});

test("errors: a hook that fails refuses in its place, with a text that does not claim when it failed", async () => {
  const host = await setup(MODULE, {}, { surfaces: [] });
  host.$.clock.now = async () => {
    throw new Error("clock broke");
  };
  const r = await callTool(host, "Bash", "rm -rf src");
  assert.equal(r.ran, false);
  assert.match(r.deny, /unexpected error/);
  assert.doesNotMatch(r.deny, /before it could check/);
});

// ---- Security review of 0.3.5: the fixes, each with its regression test --------------------------
//
// R1 to R8 are the findings of the two security reviews that were chosen for fixing. A character
// that is hard to see is written with String.fromCharCode, so the source shows which one it is.

const ch = (code) => String.fromCharCode(code);
const NBSP = ch(0x00a0);
// Unicode spaces that JavaScript's trim() and \s remove, but Bash reads as part of a word.
const UNICODE_SPACES = [0x00a0, 0x1680, 0x2000, 0x2002, 0x2003, 0x2007, 0x2009, 0x200a, 0x202f, 0x205f, 0x3000, 0xfeff, 0x2028].map(ch);

test("R1: a Unicode space at the start, inside or at the end of a word is held, and the text says nothing about nothing", async () => {
  for (const space of UNICODE_SPACES) {
    const code = space.charCodeAt(0).toString(16);
    for (const command of [`rm -rf nothere${space}`, `rm -rf ${space}nothere`, `rm -rf no${space}there`, `${space}rm -rf nothere`, `rm${space}-rf nothere`, `rm -rf${space}nothere`, `rm -rf nothere ${space}`]) {
      const r = await outcome("Bash", command);
      assert.equal(r.ran, false, `U+${code}: ${JSON.stringify(command)} was let through`);
      if (r.host.asked.length > 0) {
        assert.doesNotMatch(r.host.asked[0].question, /nothing/, `U+${code}: ${JSON.stringify(command)}`);
      }
    }
    const ps = await outcome("PowerShell", `Remove-Item -Recurse -Force nothere${space}`);
    assert.equal(ps.ran, false, `PowerShell U+${code}`);
  }
  // NEL is no white space to JavaScript either: the name keeps it, and the line is not plain.
  assert.equal((await outcome("Bash", `rm -rf nothere${ch(0x85)}`)).ran, false);
  // A carriage return is part of a word in Bash, so it is held there; PowerShell reads it as a line break.
  assert.equal((await outcome("Bash", "rm -rf nothere\r")).ran, false);
  assert.equal((await outcome("Bash", "rm -rf nothere\r\n")).ran, false);
});

test("R1: the real-world case of the review, rm -rf on a name that ends in a no-break space, is held and not called nothing", async () => {
  const host = await setup(MODULE, {}, { surfaces: [] });
  const r = await callTool(host, "Bash", `rm -rf build${NBSP}`);
  assert.equal(r.ran, false);
  assert.equal(host.asked.length, 1);
  assert.doesNotMatch(host.asked[0].question, /nothing/);
  assert.match(host.asked[0].question, /could not measure/);
});

test("R2: -WhatIf counts only when it is surely on; any other value is risky", async () => {
  for (const value of ["(1-1)", "$x", "0", "$false", "false", "$null", "''", "@()", "(Get-Date)", "yes"]) {
    const r = await outcome("PowerShell", `Remove-Item -Recurse -Force -WhatIf:${value} src`, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", `-WhatIf:${value}`);
  }
  for (const value of ["", ":$true", ":true", ":1", ":TRUE", ":$True"]) {
    const r = await outcome("PowerShell", `Remove-Item -Recurse -Force -WhatIf${value} src`, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "pass", `-WhatIf${value} only shows what would happen`);
  }
});

test("R2: a Bash line continuation joins the words without a space, as Bash does", async () => {
  for (const command of ["r\\\nm -rf src", "rm -r\\\nf src", "r\\\r\nm -rf src", "sudo r\\\nm -rf src"]) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", JSON.stringify(command));
  }
});

test("R2: an abbreviated long option of rm counts as the option it starts; an unknown one counts as risky", async () => {
  for (const command of ["rm --recurs --forc src", "rm --rec src", "rm --r src", "rm --fo src", "rm --f src", "rm --recursive=x src", "rm --frobnicate src", "rm --Recursive src"]) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", command);
  }
  for (const command of ["rm --verbose src", "rm --interactive src", "rm --dir src", "rm --no-preserve-root src", "rm -- src"]) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "pass", `${command} neither recurses nor forces`);
  }
});

test("R2: a risky Monitor command always gets the pane, even when nothing is found", async () => {
  for (const command of ["rm -rf nothere", "rm -r nothere", "rm -rf nothere src2"]) {
    const r = await outcome("Monitor", command, { overrides: { surfaces: ["terminal"] } });
    assert.equal(r.how, "held", command);
    assert.equal(r.host.opened.length, 1, command);
  }
  // Its shell is not known, so a search that found nothing is not called nothing.
  const asked = await outcome("Monitor", "rm -rf nothere");
  assert.doesNotMatch(asked.host.asked[0].question, /nothing/);
});

test("R3: a call that waited behind another one ends before its budget of 19 minutes, with a refusal that says why", async () => {
  const host = await setup(MODULE, { holdMinutes: 15 }, { surfaces: ["terminal"], exists: new Set(["src"]) });
  let b = null;
  let entered = null;
  let cancelled = false;
  let endedAt = null;
  host.sleepHook = (h) => {
    if (b === null) {
      // B comes while the pane of A is open, in A's first pause.
      entered = h.now;
      b = callTool(h, "Bash", "rm -rf src").then((r) => {
        endedAt = h.now;
        return r;
      });
    } else if (!cancelled && h.now >= entered + 15 * 60000 - 2000) {
      // A is cancelled 2 s before B would give up waiting behind it.
      cancelled = true;
      h.press("Cancel");
    }
  };
  const ra = await callTool(host, "Bash", "rm -rf src"); // A holds its pane
  const rb = await b;
  assert.ok(cancelled);
  assert.equal(ra.ran, false);
  assert.match(ra.deny, /pressed Cancel/);
  assert.equal(rb.ran, false);
  assert.equal(host.opened.length, 2, "B showed its own pane");
  assert.match(rb.deny, /at most 19 minutes in all/);
  const took = endedAt - entered;
  assert.ok(took <= 19 * 60000 + 1000, `B took ${Math.round(took / 1000)} s`);
  assert.ok(took >= 19 * 60000 - 1000, `B gave up early, after ${Math.round(took / 1000)} s`);
});

test("R3: the wait time alone stays the deadline when the budget leaves room for it", async () => {
  const host = await setup(MODULE, { holdMinutes: 15 }, { surfaces: ["terminal"], exists: new Set(["src"]) });
  const r = await callTool(host, "Bash", "rm -rf src");
  assert.equal(r.ran, false);
  assert.match(r.deny, /no answer within 15 minutes/);
});

test("R3: shells nested in shells are read at most twice the line in all; deeper ones are held unread", async () => {
  const deep = `${"pwsh -c ".repeat(3)}${"x".repeat(200)}`;
  for (const tool of ["Bash", "PowerShell", "Monitor"]) {
    const r = await outcome(tool, deep);
    assert.equal(r.how, "held", tool);
    assert.match(r.host.asked[0].question, /deeply nested/, tool);
  }
  // A short nested command stays well within the budget and is read as before.
  assert.equal((await outcome("Bash", "bash -c \"pwsh -c 'echo hi'\"")).how, "pass");
  assert.equal((await outcome("Bash", "bash -c \"powershell -Command 'Remove-Item -Recurse -Force src'\"", { overrides: { exists: new Set(["src"]) } })).how, "held");
});

const OWN_TIME_MS = 3000;

test("R3: nested pwsh -c before a run of closing parentheses, up to 16000 characters, costs under 3 s in every tool", async () => {
  const timings = [];
  for (const k of [0, 1, 3, 20, 40, 100]) {
    const line = `${"pwsh -c ".repeat(k)}${")".repeat(MAX_READ - 8 * k - 1)}x`;
    assert.equal(line.length, MAX_READ);
    for (const tool of ["Bash", "PowerShell", "Monitor"]) {
      const host = await setup(MODULE, { maxCommandChars: MAX_READ });
      const started = performance.now();
      await callTool(host, tool, line);
      const took = performance.now() - started;
      timings.push(`k=${k} ${tool} ${Math.round(took)} ms`);
      assert.ok(took < OWN_TIME_MS, `k=${k} ${tool}: ${Math.round(took)} ms`);
    }
  }
  if (process.env.HOLDPANE_TIMINGS) {
    console.log(timings.join("\n"));
  }
});

test("R4: a line with more than one risky part says that only the first was measured, never nothing", async () => {
  for (const [tool, command] of [["Bash", "rm -rf old_build; rm -rf src"], ["Bash", "rm -rf old_build\nrm -rf src"], ["PowerShell", "Remove-Item -Recurse -Force old_build; Remove-Item -Recurse -Force src"], ["Bash", "git reset --hard && rm -rf src"]]) {
    const r = await outcome(tool, command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", command);
    const { question } = r.host.asked[0];
    assert.doesNotMatch(question, /nothing/, command);
    assert.match(question, /only the first of 2 risky parts was measured/, command);
  }
});

test("R4: a held command that is not written plainly is never called nothing", async () => {
  for (const [tool, command] of [["PowerShell", "cmd /c rd /s /q s^rc"], ["PowerShell", "cmd /c \"rd /s /q old;src\""], ["PowerShell", "cmd /c \"rd /s /q old=src\""], ["Bash", "rm -rf \"sr\"c"], ["Bash", "rm -rf sr\\c"], ["Bash", "rm -rf nothere*"], ["Bash", "sudo rm -rf nothere"], ["Bash", "cd sub && rm -rf nothere"]]) {
    const r = await outcome(tool, command);
    assert.equal(r.ran, false, command);
    const { question } = r.host.asked[0];
    assert.doesNotMatch(question, /nothing/, `${command}: ${question}`);
  }
});

test("R4: a git measuring that fails is not reported as no lost commits", async () => {
  const run = async (argv, init, host, def) => (argv.includes("log") ? { exitCode: 128, stdout: "", stderr: "fatal: bad revision" } : def(argv, init));
  const r = await outcome("Bash", "git push --force origin main", { overrides: { run } });
  assert.equal(r.how, "held");
  assert.doesNotMatch(r.host.asked[0].question, /drops no commits/);
  assert.match(r.host.asked[0].question, /could not measure/);
  const headFails = async (argv, init, host, def) => (argv.includes("--abbrev-ref") ? { exitCode: 128, stdout: "", stderr: "fatal" } : def(argv, init));
  const h = await outcome("Bash", "git push --force", { overrides: { run: headFails } });
  assert.match(h.host.asked[0].question, /could not measure/);
});

test("R4: a forced checkout or switch and git options Holdpane does not follow give scope unknown, and no git runs", async () => {
  for (const command of ["git checkout -f main", "git switch --discard-changes main", "git switch -f main", "git --git-dir=other/.git reset --hard", "git --work-tree=../x reset --hard", "git -c core.worktree=/x reset --hard", "GIT_DIR=x git reset --hard", "GIT_WORK_TREE=y git clean -fd", "git --bare reset --hard", "git checkout HEAD -- .", "git restore --source=HEAD~3 .", "git restore --staged --worktree ."]) {
    const r = await outcome("Bash", command);
    assert.equal(r.how, "held", command);
    assert.match(r.host.asked[0].question, /scope unknown/, command);
    assert.ok(!r.host.commands.some((argv) => argv[0] === "git"), `${command}: git ran`);
  }
  // What the measuring follows is still measured, with git's optional locks off.
  for (const command of ["git reset --hard", "git -C sub reset --hard", "git --no-pager reset --hard", "git checkout -- .", "git restore ."]) {
    const r = await outcome("Bash", command);
    assert.doesNotMatch(r.host.asked[0].question, /scope unknown/, command);
    const status = r.host.commands.find((argv) => argv.includes("status"));
    assert.ok(status !== undefined && status.includes("--no-optional-locks"), `${command}: ${JSON.stringify(status)}`);
  }
});

test("R4: control and bidirectional characters show up written out in the question, the pane and the refusal", async () => {
  const rlo = ch(0x202e);
  const hidden = [ch(0x202e), ch(0x2066), ch(0x200f), ch(0x1b), ch(0x07), ch(0x9b), ch(0x2028)];
  for (const c of hidden) {
    const code = `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
    const host = await setup(MODULE, {}, { surfaces: [] });
    const r = await callTool(host, "Bash", `rm -rf${c} a${c}b`);
    const { question } = host.asked[0];
    assert.ok(!question.includes(c), `${code} is in the question`);
    assert.ok(question.includes(code), `${code} is not written out: ${JSON.stringify(question)}`);
    assert.ok(!r.deny.includes(c), `${code} is in the refusal`);
  }
  // The refusal writes out what the label carries from the command.
  const refused = await setup(MODULE, {}, { surfaces: [] });
  const rr = await callTool(refused, "Bash", `rm -rf${rlo} x`);
  assert.ok(!rr.deny.includes(rlo) && rr.deny.includes("\\u202e"), rr.deny);
  // A line break shows as \n, so a second command on the line can be seen.
  const lines = await setup(MODULE, {}, { surfaces: [] });
  await callTool(lines, "PowerShell", "Remove-Item -Recurse -Force src\nWrite-Host done");
  assert.match(lines.asked[0].question, /src\\nWrite-Host done/);
  // In the pane: the command, the summary and the file names from the measuring.
  const name = `report${rlo}fdp.exe`;
  const pane = await setup(MODULE, SHORT, {
    surfaces: ["terminal"],
    run: async (argv, init, host, def) => (argv[3] === "holdpane" ? { exitCode: 0, stdout: `1 10 1 1 0 0\n./src/${name}\n`, stderr: "" } : def(argv, init)),
  });
  let drawn = null;
  pane.sleepHook = (h) => {
    if (drawn === null && h.opened.length > 0) {
      drawn = JSON.stringify(h.hooks.hooks.get("ui.render:Pane")(h.$, { requestId: "holdpane" }, () => "next"));
    }
  };
  await callTool(pane, "Bash", `rm -rf src${rlo}x`);
  assert.ok(drawn !== null);
  assert.ok(!drawn.includes(rlo), "a bidi override is drawn raw in the pane");
  assert.ok(drawn.includes("\\\\u202e"), drawn);
});

test("R4: the question and the pane say how much of a long command they cut", async () => {
  const command = `rm -rf src ${"x".repeat(2000)}`;
  const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]) });
  let drawn = null;
  host.sleepHook = (h) => {
    if (drawn === null && h.opened.length > 0) {
      drawn = JSON.stringify(h.hooks.hooks.get("ui.render:Pane")(h.$, { requestId: "holdpane" }, () => "next"));
    }
  };
  const r = await callTool(host, "Bash", command);
  assert.match(drawn, /more characters\)/);
  assert.ok(r.deny.length < 1000, `refusal of ${r.deny.length} characters`);
  const asked = await setup(MODULE, {}, { surfaces: [], exists: new Set(["src"]) });
  await callTool(asked, "Bash", command);
  assert.match(asked.asked[0].question, /\(\d+ more characters\)/);
});

test("R5: a path with :: is not measured, and no measuring program starts", async () => {
  const isSleep = (argv) => /(^|[\\/])sleep(\.exe)?$/.test(argv[0]);
  for (const [tool, command] of [
    ["PowerShell", "Remove-Item -Recurse -Force FileSystem::\\\\host\\s\\x"],
    ["PowerShell", "Remove-Item -Recurse -Force -LiteralPath Microsoft.PowerShell.Core\\FileSystem::\\\\host\\s\\x"],
    ["PowerShell", "Set-Location FileSystem::\\\\host\\s; Remove-Item -Recurse -Force x"],
    ["PowerShell", "cd FileSystem::\\\\host\\s; Remove-Item -Recurse -Force x"],
    ["PowerShell", "Remove-Item -Recurse -Force FileSystem::C:\\x"],
    ["PowerShell", "cmd /c rd /s /q FileSystem::\\\\host\\s\\x"],
    ["Bash", "rm -rf FileSystem::x"],
    ["Bash", "cd //host/s && rm -rf x"],
  ]) {
    const r = await outcome(tool, command);
    assert.equal(r.how, "held", command);
    assert.ok(r.host.commands.every(isSleep), `${command}: started ${JSON.stringify(r.host.commands.filter((argv) => !isSleep(argv)))}`);
    assert.match(r.host.asked[0].question, /network or (?:a )?provider path/, command);
  }
});

test("R6: a turn interrupted during a slow measuring before a pass does not run the command", async () => {
  const controller = new AbortController();
  const run = async (argv, init, host, def) => {
    if (argv[3] === "holdpane") {
      controller.abort(); // the user pressed Esc while the measuring ran
    }
    return def(argv, init);
  };
  const host = await setup(MODULE, {}, { run });
  const r = await callTool(host, "Bash", "rm -rf nothere", { signal: controller.signal });
  assert.equal(r.ran, false);
  assert.match(r.deny, /interrupted/);
});

test("R6: a turn interrupted while the clock is read after Proceed does not run the command", async () => {
  const controller = new AbortController();
  const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]) });
  const now = host.$.clock.now;
  host.$.clock.now = async () => {
    if (host.closed.length > 0) {
      controller.abort(); // the last clock read, after the pane was closed
    }
    return now();
  };
  host.sleepHook = (h) => {
    if (h.opened.length > 0 && h.closed.length === 0) {
      h.press("Proceed");
    }
  };
  const r = await callTool(host, "Bash", "rm -rf src", { signal: controller.signal });
  assert.equal(r.ran, false);
  assert.match(r.deny, /interrupted/);
});

test("R6: a pass whose hold was taken over during a slow measuring does not run the command", async () => {
  const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]) });
  let other = null;
  host.run = async (argv, init, h, def) => {
    if (argv[3] === "holdpane" && argv[4] === "nothere" && other === null) {
      h.now += LIMIT_MS + 31000; // the measuring hangs past the wait time and the slack
      other = callTool(h, "Bash", "rm -rf src"); // another call takes the hold over as stale
      while (h.opened.length === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    return def(argv, init);
  };
  const r = await callTool(host, "Bash", "rm -rf nothere");
  assert.equal(r.ran, false);
  assert.match(r.deny, /took over/);
  assert.equal((await other).ran, false);
});

test("R8: a toast that fails after Proceed does not undo the Proceed", async () => {
  for (const toast of [() => { throw new Error("no screen"); }, () => Promise.reject(new Error("no screen"))]) {
    const host = await setup(MODULE, SHORT, { surfaces: ["terminal"], exists: new Set(["src"]) });
    host.$.ui.toast = toast;
    host.sleepHook = (h) => {
      if (h.opened.length > 0) {
        h.press("Proceed");
      }
    };
    const r = await callTool(host, "Bash", "rm -rf src");
    assert.equal(r.ran, true);
  }
});

test("wrappers: a command after env, time, nice, timeout, sudo and the like is read with their options and values", async () => {
  const held = [
    "env -u NAME rm -rf src",
    "env -uNAME rm -rf src",
    "env -iu NAME rm -rf src",
    "env -C /tmp rm -rf src",
    "env --unset=NAME rm -rf src",
    "env --unset NAME rm -rf src",
    "env --chdir=/tmp rm -rf src",
    "env - rm -rf src",
    "env -S 'rm -rf src'",
    "env --split-string='rm -rf src'",
    "env -i X=1 GIT=2 rm -rf src",
    "time -f fmt rm -rf src",
    "time -o out.txt -a rm -rf src",
    "time --format=%e rm -rf src",
    "nice -n 5 rm -rf src",
    "nice -n5 rm -rf src",
    "nice -5 rm -rf src",
    "nice --adjustment=5 rm -rf src",
    "timeout -s KILL 5 rm -rf src",
    "timeout --signal=KILL -k 2 5 rm -rf src",
    "timeout --preserve-status 5 rm -rf src",
    "stdbuf -o L rm -rf src",
    "stdbuf -oL -eL rm -rf src",
    "ionice -c 3 rm -rf src",
    "ionice -c3 -n7 rm -rf src",
    "nohup rm -rf src",
    "sudo -u root rm -rf src",
    "sudo -uroot rm -rf src",
    "sudo --user=root rm -rf src",
    "sudo -g wheel -E rm -rf src",
    "sudo -D /tmp rm -rf src",
    "doas -u root rm -rf src",
    "exec -a name rm -rf src",
    "command -p rm -rf src",
    "sudo env X=1 nice -n 5 timeout 5 rm -rf src",
    "/usr/bin/env -u NAME rm -rf src",
    "then env -u NAME rm -rf src",
  ];
  for (const command of held) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", command);
  }
  // Harmless commands behind the same wrappers still run.
  for (const command of ["env -u NAME ls", "time -f fmt echo hi", "nice -n 5 make", "timeout -s KILL 5 sleep 1", "sudo -u root whoami", "env -S 'echo hi'"]) {
    const r = await outcome("Bash", command);
    assert.equal(r.how, "pass", command);
  }
});

test("wrappers: an option that is not known, followed by a risky command name, is held", async () => {
  for (const command of ["env --frobnicate x rm -rf src", "env -Z x rm -rf src", "nice --frob rm -rf src", "sudo -Q x rm -rf src", "time -Z x git reset --hard", "env --frob x git status", "timeout --frob 5 bash -c 'rm -rf src'", "env -Z x python manage.py migrate"]) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", command);
  }
  // More wrappers than are read in front of a risky command: held as well.
  assert.equal((await outcome("Bash", `${"env ".repeat(150)}rm -rf src`, { overrides: { exists: new Set(["src"]) } })).how, "held");
  // Without a risky name after it, an unknown option changes nothing.
  assert.equal((await outcome("Bash", "env --frobnicate x ls")).how, "pass");
});

test("wrappers: env -C and sudo -D measure in the folder the command runs in", async () => {
  for (const [command, folder] of [["env -C sub rm -rf src", "sub"], ["sudo -D sub rm -rf src", "sub"], ["env --chdir=sub rm -rf src", "sub"]]) {
    const host = await setup(MODULE, {}, { surfaces: [] });
    await callTool(host, "Bash", command);
    const cd = host.commands.find((argv) => argv.includes("holdpane") && argv.includes(folder) && argv.length === 5);
    assert.ok(cd !== undefined, `${command}: ${JSON.stringify(host.commands)}`);
  }
});

test("git scope: GIT_DIR and the like set earlier on the line make the scope unknown, and no git runs", async () => {
  const cases = [
    ["PowerShell", "$env:GIT_DIR = 'other/.git'; git reset --hard"],
    ["PowerShell", "$env:GIT_WORK_TREE='../x'; git checkout -- ."],
    ["PowerShell", "$Env:git_index_file = 'x'; git reset --hard"],
    ["PowerShell", "Set-Item env:GIT_DIR other; git clean -fd"],
    ["PowerShell", "[Environment]::SetEnvironmentVariable('GIT_DIR', 'x'); git reset --hard"],
    ["PowerShell", "$env:GIT_DIR = 'x'\ngit reset --hard"],
    ["Bash", "export GIT_DIR=other/.git; git reset --hard"],
    ["Bash", "GIT_WORK_TREE=../x; git reset --hard"],
    ["Bash", "export GIT_INDEX_FILE=x && git checkout -- ."],
  ];
  for (const [tool, command] of cases) {
    const r = await outcome(tool, command);
    assert.equal(r.how, "held", command);
    assert.match(r.host.asked[0].question, /scope unknown/, command);
    assert.ok(!r.host.commands.some((argv) => argv[0] === "git"), `${command}: git ran`);
  }
  // Other variables leave the scope as it is.
  for (const [tool, command] of [["PowerShell", "$env:FOO = 'x'; git reset --hard"], ["Bash", "export FOO=x; git reset --hard"]]) {
    const r = await outcome(tool, command);
    assert.doesNotMatch(r.host.asked[0].question, /scope unknown/, command);
  }
});

// ---- Second review of 0.3.5 -------------------------------------------------------------------

/** A host whose PowerShell measuring runs the real program (powershell.exe on Windows, else pwsh) in `cwd`; null if there is none. */
async function realPowerShellHost(cwd) {
  const exe = process.platform === "win32" ? "powershell.exe" : "pwsh";
  if (spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], { timeout: 30000 }).status !== 0) {
    return null;
  }
  const host = await setup(MODULE, {}, {
    run: async (argv, init, h, def) => {
      if (argv[0] !== "pwsh" || init?.stdin === undefined) {
        return def(argv, init);
      }
      const r = spawnSync(exe, argv.slice(1), { input: init.stdin, cwd: init.cwd, encoding: "utf8", timeout: 60000 });
      return { exitCode: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
  });
  host.$.session.cwd = async () => cwd;
  return host;
}

test("long paths: a missing target whose full path has 248 characters or more is not taken as missing (real PowerShell)", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "holdpane-long-"));
  try {
    // The runner works: a short missing target passes.
    const short = await realPowerShellHost(root);
    if (short === null) {
      t.skip("no PowerShell on this machine");
      return;
    }
    assert.equal((await callTool(short, "PowerShell", "Remove-Item -Recurse -Force nothere")).ran, true, "a short missing target");
    assert.equal(short.asked.length, 0);
    // Full path of 250 characters (Windows PowerShell 5.1 can't see a folder from 248 on): held, could not measure.
    const tail = 250 - root.length - 1 - 121;
    const target = `${"p".repeat(120)}/${"q".repeat(tail)}`;
    const long = await realPowerShellHost(root);
    const r = await callTool(long, "PowerShell", `Remove-Item -Recurse -Force ${target}`);
    assert.equal(r.ran, false, "a long missing target ran without a question");
    assert.match(long.asked[0].question, /could not measure it/);
    // A folder that exists, with a full path over 260 characters: held, whichever PowerShell measures.
    const deep = `${"d".repeat(120)}/${"e".repeat(150)}`;
    mkdirSync(join(root, deep), { recursive: true });
    writeFileSync(join(root, deep, "keep.txt"), "x");
    const there = await realPowerShellHost(root);
    assert.equal((await callTool(there, "PowerShell", `Remove-Item -Recurse -Force ${deep}`)).ran, false, "a long existing folder ran without a question");
  } finally {
    rmSync(root, { recursive: true, force: true }); // the test's own throwaway folder
  }
});

test("names: upper case and .exe in command and wrapper names, chroot, setsid, busybox and odd assignments are read", async () => {
  const held = [
    "RM -rf src",
    "Rm -rf src",
    "rM.EXE -rf src",
    "GIT reset --hard",
    "xargs RM -rf < list",
    "ENV rm -rf src",
    "env.exe rm -rf src",
    "Sudo rm -rf src",
    "sudo.exe rm -rf src",
    "timeout.exe 5 rm -rf src",
    "chroot / rm -rf src",
    "chroot --userspec=a:b /x rm -rf src",
    "setsid rm -rf src",
    "setsid -f rm -rf src",
    "busybox rm -rf src",
    "env A-B=1 rm -rf src",
    "env 1=2 rm -rf src",
    "nice env A-B=1 rm -rf src",
    "sudo A-B=1 rm -rf src",
    "doas A-B=1 rm -rf src",
    "env a/b=1 rm -rf src",
    "env -i A-B=1 C:a=b rm -rf src",
    "FOO+=1 rm -rf src",
    "FOO=1 BAR+=2 rm -rf src",
    "cmd /c RMDIR /S /Q src",
  ];
  for (const command of held) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", command);
  }
  // GIT_DIR+=x moves git as GIT_DIR=x does.
  const git = await outcome("Bash", "GIT_DIR+=x git reset --hard");
  assert.match(git.host.asked[0].question, /scope unknown/);
  // chroot runs the command in its new root.
  const host = await setup(MODULE, {}, { surfaces: [] });
  await callTool(host, "Bash", "chroot sub rm -rf src");
  assert.ok(host.commands.some((argv) => argv.includes("holdpane") && argv.includes("sub") && argv.length === 5), JSON.stringify(host.commands));
  // Harmless commands behind the same names still run.
  for (const command of ["ENV ls", "FOO=1 ls", "FOO+=1 ls", "chroot / ls", "busybox ls", "setsid sleep 1", "make CFLAGS=-O2", "echo a=b rm"]) {
    assert.equal((await outcome("Bash", command)).how, "pass", command);
  }
});

test("assignments: only a valid name counts at the start of a command and after nice or timeout; a program path with = is the command", async () => {
  // Bash runs these words as programs (no valid name before the =), so the rm or git in them is the command.
  const held = [
    "C:/a=b/rm.exe -rf src",
    "/opt/x=y/bin/rm -rf src",
    "./x=1/git reset --hard",
    "C:a=b/rm.exe -rf src",
    "nice ./x=1/rm -rf src",
    "timeout 5 /opt/x=y/bin/rm -rf src",
    "time C:/a=b/rm.exe -rf src",
    "FOO=1 ./x=1/rm -rf src",
  ];
  for (const command of held) {
    const r = await outcome("Bash", command, { overrides: { exists: new Set(["src"]) } });
    assert.equal(r.how, "held", command);
  }
  // A word with = that is no valid name, at the start: Bash looks for a program of that name, so nothing behind it runs.
  assert.equal((await outcome("Bash", "A-B=1 rm -rf src", { overrides: { exists: new Set(["src"]) } })).how, "pass");
});

test("git scope: Env:\\GIT_DIR (with a backslash or a slash) makes the scope unknown, and no git runs", async () => {
  for (const command of ["Set-Item -Path Env:\\GIT_DIR -Value x; git reset --hard", "Set-Item Env:/GIT_WORK_TREE x; git reset --hard", "Set-Item Env:GIT_DIR x; git reset --hard", "${Env:\\GIT_DIR} = 'x'; git reset --hard"]) {
    const r = await outcome("PowerShell", command);
    assert.equal(r.how, "held", command);
    assert.match(r.host.asked[0].question, /scope unknown/, command);
    assert.ok(!r.host.commands.some((argv) => argv[0] === "git"), `${command}: git ran`);
  }
});

test("hidden characters: zero-width characters, the soft hyphen and every space but the plain one are written out", async () => {
  const hidden = [0xa0, 0x2003, 0x3000, 0x202f, 0x200b, 0x200d, 0x2060, 0xfeff, 0xad, 0x180e];
  for (const code of hidden) {
    const c = ch(code);
    const written = `\\u${code.toString(16).padStart(4, "0")}`;
    const host = await setup(MODULE, {}, { surfaces: [] });
    const r = await callTool(host, "Bash", `rm -rf src${c}x`);
    const { question } = host.asked[0];
    assert.ok(!question.includes(c), `${written} is in the question`);
    assert.ok(question.includes(written), `${written} is not written out: ${JSON.stringify(question)}`);
    assert.ok(!r.deny.includes(c), `${written} is in the refusal`);
  }
  // A tag character beyond the BMP is written out whole, as \u{...}.
  const tag = String.fromCodePoint(0xe0041);
  const host = await setup(MODULE, {}, { surfaces: [] });
  await callTool(host, "Bash", `rm -rf src${tag}x`);
  assert.ok(!host.asked[0].question.includes(tag));
  assert.ok(host.asked[0].question.includes("\\" + "u{e0041}"), host.asked[0].question);
  // A plain space, a tab and letters beyond ASCII stay as they are.
  const plain = await setup(MODULE, {}, { surfaces: [] });
  await callTool(plain, "Bash", "rm -rf Größe\tsrc");
  assert.match(plain.asked[0].question, /rm -rf Größe\tsrc/);
});
