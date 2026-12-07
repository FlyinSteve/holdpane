// A stand-in for the Claude Code host, for the tests of hooks/holdpane.mjs.
//
// It loads the module the way the host does (`register(on, options)`), collects the hooks it
// registers, and gives them a `$` whose clock, process, session and ui calls are controlled by
// the test: nothing real runs and nothing is deleted. A test can also hand in a runner that
// starts the real programs (Git's bash, powershell.exe) to measure against a throwaway folder.
//
// Time is a number the test owns. Every `sleep` the module runs to wait moves it forward by
// 250 ms, so a wait of minutes takes no time, and `host.sleepHook` runs inside each wait: that
// is where a test lets an answer arrive in the last pause before the deadline.

import { pathToFileURL } from "node:url";

let loads = 0;

/** Loads a fresh copy of the module (its own `held`, `tools` and settings) and registers its hooks. */
export async function loadHooks(modulePath, options = {}) {
  loads += 1;
  const mod = await import(`${pathToFileURL(modulePath).href}?load=${loads}`);
  const hooks = new Map();
  const catches = new Map();
  const on = (event, filter, fn) => {
    const key = `${event}:${filter.tool ?? filter.component}`;
    hooks.set(key, fn);
    return {
      catch: (handler) => {
        catches.set(key, handler);
      },
    };
  };
  mod.register(on, options);
  return { hooks, catches };
}

/** The host: what the module's `$` talks to. Every field may be changed by a test before the call. */
export function makeHost(overrides = {}) {
  const host = {
    now: 1_000_000,
    os: "Linux",
    surfaces: [],
    exists: new Set(), // names the fake file system has
    run: null, // (argv, init, host, defaultRun) => result, to replace what a program answers
    askImpl: () => Promise.resolve("Cancel"),
    openImpl: async () => ({ isPlaced: true }),
    closeImpl: async () => {},
    sleepHook: null, // (host, ms) => void, runs inside each wait
    realSleep: false, // false: waiting only moves the clock
    asked: [],
    opened: [],
    closed: [],
    toasts: [],
    debug: [],
    commands: [], // every program the module started
    buttons: new Map(),
    hooks: null,
    press(label) {
      const render = host.hooks.hooks.get("ui.render:Pane");
      render(host.$, { requestId: "holdpane" }, () => "next"); // drawing it registers the buttons
      const onPress = host.buttons.get(label);
      if (onPress === undefined) {
        throw new Error(`no button ${label} drawn`);
      }
      onPress();
    },
    ...overrides,
  };

  const isSleep = (argv) => /(^|[\\/])sleep(\.exe)?$/.test(argv[0]) || (argv[0] === "pwsh" && argv.includes("Start-Sleep -Milliseconds 250"));

  const defaultRun = async (argv, init) => {
    if (argv[0] === "bash" && argv[1] === "-c" && argv[3] === "holdpane") {
      // The rm measuring: "files bytes found targets unsure bad", then the files.
      const targets = argv.slice(4);
      const found = targets.filter((t) => host.exists.has(t)).length;
      if (found === 0) {
        return { exitCode: 0, stdout: `0 0 0 ${targets.length} 0 0\n`, stderr: "" };
      }
      return { exitCode: 0, stdout: `${found} ${found * 1024} ${found} ${targets.length} 0 0\n${targets.filter((t) => host.exists.has(t)).map((t) => `./${t}`).join("\n")}\n`, stderr: "" };
    }
    if (argv[0] === "pwsh" && init?.stdin !== undefined) {
      // The PowerShell measuring: "files bytes found links bad seen unsure".
      const targets = JSON.parse(init.stdin).t ?? [];
      const found = targets.filter((t) => host.exists.has(t.p)).length;
      return { exitCode: 0, stdout: `${found} ${found * 1024} ${found} 0 0 ${targets.length} 0\n`, stderr: "" };
    }
    return { exitCode: 0, stdout: "ok\n", stderr: "" };
  };

  const $ = {
    env: { get: async () => host.os },
    clock: { now: async () => host.now },
    session: {
      cwd: async () => "/work",
      surfaces: async () => host.surfaces,
    },
    process: {
      run: async (argv, init) => {
        host.commands.push(argv);
        if (isSleep(argv) && !host.realSleep) {
          host.sleepHook?.(host, 250);
          host.now += 250;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        return host.run !== null ? host.run(argv, init, host, defaultRun) : defaultRun(argv, init);
      },
    },
    ui: {
      open: async (args) => {
        host.opened.push({ args, at: host.now });
        return host.openImpl(args);
      },
      close: async (args) => {
        host.closed.push(args);
        return host.closeImpl(args);
      },
      invalidate: () => {},
      toast: (text) => {
        host.toasts.push(text);
      },
      log: (text, options) => {
        host.debug.push({ text, options });
      },
      ask: (question, options) => {
        host.asked.push({ question, options, at: host.now });
        return host.askImpl(question, options, host);
      },
      resolve: () => ({
        Box: (props) => ({ type: "Box", ...props }),
        Text: (props) => ({ type: "Text", ...props }),
        Button: (props) => {
          host.buttons.set(props.label, props.onPress);
          return { type: "Button", ...props };
        },
      }),
    },
  };
  host.$ = $;
  return host;
}

function makeNext(signal) {
  const next = async (e) => {
    next.called = true;
    next.calls.push(e);
    return { ran: true };
  };
  next.called = false;
  next.calls = [];
  next.signal = signal;
  return next;
}

/**
 * Calls the module's hook for `tool` the way the host does: a hook that throws is answered by
 * its `.catch` handler. Returns { deny, ran } where `ran` says whether `next(e)` was called,
 * that is whether the command would have run.
 */
export async function callTool(host, tool, command, { signal } = {}) {
  const key = `tool.call:${tool}`;
  const { hooks, catches } = host.hooks;
  const next = makeNext(signal ?? new AbortController().signal);
  const e = { tool, command };
  let result;
  try {
    result = await hooks.get(key)(host.$, e, next);
  } catch {
    result = await catches.get(key)(host.$, e, next);
  }
  return { result, deny: result?.deny, ran: next.called };
}

/** A host with the module loaded, ready for `callTool`. */
export async function setup(modulePath, options = {}, overrides = {}) {
  const host = makeHost(overrides);
  host.hooks = await loadHooks(modulePath, options);
  return host;
}
