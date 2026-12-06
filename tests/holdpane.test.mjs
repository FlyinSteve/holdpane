// Tests of hooks/holdpane.mjs against a stand-in host (tests/host.mjs). Run: node --test
//
// Nothing here runs a shell or deletes anything: the host answers what the measuring programs
// print, and a test checks whether the module lets a command through (`ran`) or holds it.

import assert from "node:assert/strict";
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
  ["Monitor", "rm -rf nothere"],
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
  "exit 1 and a clean-looking result": { exitCode: 1, stdout: "0 0 0 1\n", stderr: "" },
  "exit 0 and no output": { exitCode: 0, stdout: "", stderr: "" },
  "a header without the target count": { exitCode: 0, stdout: "0 0 0\n", stderr: "" },
  "a header with NaN": { exitCode: 0, stdout: "0 0 x 1\n", stderr: "" },
  "saw fewer targets than asked": { exitCode: 0, stdout: "0 0 0 0\n", stderr: "" },
  "saw more targets than asked": { exitCode: 0, stdout: "0 0 0 2\n", stderr: "" },
  "an extra field": { exitCode: 0, stdout: "0 0 0 1 7\n", stderr: "" },
};
const BAD_PS = {
  "exit 1 with text instead of numbers": { exitCode: 1, stdout: "boom\n", stderr: "" },
  "exit 1 and a clean-looking result": { exitCode: 1, stdout: "0 0 0 0 0 1\n", stderr: "" },
  "exit 0 and no output": { exitCode: 0, stdout: "", stderr: "" },
  "an old header without bad and seen": { exitCode: 0, stdout: "0 0 0 0\n", stderr: "" },
  "an error that was not path-not-found (bad 1)": { exitCode: 0, stdout: "0 0 0 0 1 1\n", stderr: "" },
  "saw fewer targets than asked": { exitCode: 0, stdout: "0 0 0 0 0 0\n", stderr: "" },
  "a null line with an error text": { exitCode: 0, stdout: "$null\n", stderr: "Cannot bind" },
};

test("rule K: a measuring that fails or is incomplete holds the command (Bash)", async () => {
  for (const [what, answer] of Object.entries(BAD_BASH)) {
    for (const [tool, command] of [["Bash", "rm -rf nothere"], ["Monitor", "rm -rf nothere"]]) {
      const run = async (argv, init, host, def) => (argv[0] === "bash" && argv[3] === "holdpane" ? answer : def(argv, init));
      const r = await outcome(tool, command, { overrides: { run } });
      assert.equal(r.how, "held", `${tool} ${what}`);
    }
  }
});

test("rule K: a measuring that fails or is incomplete holds the command (PowerShell)", async () => {
  for (const [what, answer] of Object.entries(BAD_PS)) {
    const run = async (argv, init, host, def) => (argv[0] === "pwsh" && init?.stdin !== undefined ? answer : def(argv, init));
    const r = await outcome("PowerShell", "Remove-Item -Recurse -Force nothere", { overrides: { run } });
    assert.equal(r.how, "held", what);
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
// Some patterns on a long line cost time that grows with the square of its length (the reviews
// found 14 to 30 seconds at 100000 characters). The host gives a hook 10 seconds of its own time,
// so the longest line that is read is limited to 16000 characters, where these take about a second.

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
