const test = require("node:test");
const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");

const source = readFileSync("scripts/background.js", "utf8");
const popupSource = readFileSync("popup/popup.js", "utf8");
const popupHtml = readFileSync("popup/popup.html", "utf8");

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function until(condition, message = "condition not reached") {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await Promise.resolve();
  }
  throw new Error(message);
}

function harness(savedState) {
  let listener;
  let state = savedState;
  let nextId = 0;
  const calls = [];
  const refreshes = [];
  const timers = new Map();
  const writes = [];
  const browser = {
    runtime: { onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: {
      async set(value) {
        state = { ...value.cleaningState };
        writes.push(state);
      },
      async get() { return { cleaningState: state }; }
    } },
    tabs: { async sendMessage(tab, msg) { refreshes.push(msg.type); } }
  };
  let timerId = 0;
  const setTimer = (cb) => { const id = ++timerId; timers.set(id, cb); return id; };
  const clearTimer = id => timers.delete(id);
  const execute = new Function("browser", "fetch", "crypto", "setTimeout", "clearTimeout",
    "setInterval", "clearInterval", "URL", "console", source);
  execute(browser, url => {
    const reply = deferred();
    calls.push({ action: new URL(url).searchParams.get("action"), ...reply });
    return reply.promise;
  }, { randomUUID: () => "run-" + ++nextId }, setTimer, clearTimer, setTimer, clearTimer, URL, console);
  const send = msg => listener(msg);
  return {
    send, calls, writes, refreshes, timers,
    get state() { return state; },
    get activeCalls() { return calls.filter(c => c.action === "clean").length; },
    start: (initialCount = 500) => send({
      type: "START_CLEANING", webAppUrl: "https://script.google.com/macros/s/test/exec",
      initialCount, profileId: "p1", isGmailActive: true, tabId: 7
    }),
    stop: runId => send({ type: "STOP_CLEANING", runId }),
    status: () => send({ type: "GET_CLEANING_STATE" }),
    reply: (index, value) => calls[index].resolve({ ok: true, json: async () => value })
  };
}

async function startBatch(h, unreadCount = 500) {
  const started = await h.start(unreadCount);
  assert.equal(started.success, true);
  await until(() => h.calls.length === 1);
  h.reply(0, { status: "success", unreadCount });
  await until(() => h.calls.length === 2);
  return started.state.runId;
}

test("stop during connection test prevents the first Gmail mutation and rejects duplicate starts", async () => {
  const h = harness();
  const starting = h.start();
  const duplicate = await h.start();
  assert.equal(duplicate.success, false);
  const started = await starting;
  await until(() => h.calls.length === 1);
  assert.equal((await h.stop(started.state.runId)).success, true);
  assert.equal(h.state.phase, "stopping");
  h.reply(0, { status: "success", unreadCount: 500 });
  await until(() => h.state.phase === "stopped");
  assert.equal(h.activeCalls, 0);
  assert.equal(h.state.processed, 0);
  assert.equal(h.state.remaining, 500);
});

test("stop during an in-flight batch waits for confirmation and never dispatches the next batch", async () => {
  const h = harness();
  const runId = await startBatch(h);
  const stop = await h.stop(runId);
  assert.equal(stop.success, true);
  assert.equal(h.state.active, true);
  assert.equal(h.state.phase, "stopping");
  assert.equal((await h.status()).state.runId, runId);
  assert.equal((await h.start()).success, false);
  h.reply(1, { status: "success", processed: 500, remaining: 42, hasMore: true });
  await until(() => h.state.phase === "stopped");
  assert.equal(h.state.active, false);
  assert.equal(h.state.finished, false);
  assert.equal(h.state.processed, 500);
  assert.equal(h.state.remaining, 42);
  assert.equal(h.activeCalls, 1);
  assert.equal(h.refreshes.includes("RELOAD_PAGE"), false);
  await until(() => h.timers.size === 0);
  // A stale click cannot stop a later run.
  const next = await h.start(42);
  assert.equal(next.success, true);
  assert.notEqual(next.state.runId, runId);
  assert.equal((await h.stop(runId)).success, false);
  await h.stop(next.state.runId);
  h.reply(2, { status: "success", unreadCount: 42 });
  await until(() => h.state.phase === "stopped");
});

test("stop between batches clears the delay, preserves partial progress and clears timers", async () => {
  const h = harness();
  const runId = await startBatch(h);
  h.reply(1, { status: "success", processed: 500, remaining: 500, hasMore: true });
  await until(() => h.timers.size === 2);
  await h.stop(runId);
  await until(() => h.state.phase === "stopped" && h.timers.size === 0);
  assert.equal(h.activeCalls, 1);
  assert.equal(h.state.processed, 500);
  assert.equal(h.state.progressPct, 50);
});

test("normal completion counts the last batch exactly", async () => {
  const h = harness();
  await startBatch(h, 34);
  h.reply(1, { status: "success", processed: 34, remaining: 0, hasMore: false });
  await until(() => h.state.phase === "finished");
  assert.equal(h.state.processed, 34);
  assert.equal(h.state.progressPct, 100);
  assert.equal(h.state.finished, true);
  await until(() => h.refreshes.includes("RELOAD_PAGE"));
});

test("a last batch that finishes after stop is accurately recognized as complete", async () => {
  const h = harness();
  const runId = await startBatch(h, 30);
  await h.stop(runId);
  h.reply(1, { status: "success", processed: 30, remaining: 0, hasMore: false });
  await until(() => h.state.phase === "finished");
  assert.equal(h.state.processed, 30);
  assert.equal(h.activeCalls, 1);
});

test("stop with a failed in-flight request never claims success or starts another batch", async () => {
  const h = harness();
  const runId = await startBatch(h);
  await h.stop(runId);
  h.calls[1].reject(new Error("network"));
  await until(() => h.state.phase === "error" && h.timers.size === 0);
  assert.equal(h.state.active, false);
  assert.equal(h.state.finished, false);
  assert.match(h.state.errorMessage, /No further batches/);
  assert.equal(h.activeCalls, 1);
});

test("stale active storage after a browser restart is reported as interrupted, not completed", async () => {
  const h = harness({ active: true, phase: "running", runId: "old", profileId: "p1", processed: 100 });
  const result = await h.status();
  assert.equal(result.state.active, false);
  assert.equal(result.state.phase, "error");
  assert.match(result.state.errorMessage, /last Google batch may still finish/);
  assert.equal(h.calls.length, 0);
});

test("popup reopened during a run exposes Stop and renders a stopped summary without writing cleaning state", async () => {
  let init, changeListener;
  let stored = {
    active: true, runId: "run-7", profileId: "p1", phase: "running", revision: 4,
    initialCount: 900, processed: 400, remaining: 500, progressPct: 44
  };
  const messages = [], storageWrites = [];
  function element() {
    const classes = new Set();
    return {
      value: "", textContent: "", disabled: false, style: {}, events: {},
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        contains: name => classes.has(name),
        toggle(name, force) { const add = force ?? !classes.has(name); if (add) classes.add(name); else classes.delete(name); return add; }
      },
      addEventListener(name, fn) { this.events[name] = fn; },
      appendChild(child) { if (child.selected) this.value = child.value; },
      replaceChildren() {},
      setAttribute() {}
    };
  }
  const elements = Object.fromEntries([...popupHtml.matchAll(/id="([^"]+)"/g)].map(m => [m[1], element()]));
  const document = {
    getElementById: id => elements[id],
    createElement: () => element(),
    addEventListener: (name, fn) => { if (name === "DOMContentLoaded") init = fn; }
  };
  const browser = {
    runtime: { async sendMessage(msg) {
      messages.push(msg);
      if (msg.type === "STOP_CLEANING") {
        stored = { ...stored, phase: "stopping", revision: 5 };
        changeListener({ cleaningState: { newValue: stored } }, "local");
      }
      return { success: true, state: { ...stored } };
    }},
    storage: {
      local: { async get() { return { activeProfileId: "p1", cleaningState: stored }; },
        async set(x) { storageWrites.push(x); } },
      sync: { async get() { return { profiles: [{ id: "p1", name: "Personal", url: "https://script.google.com/test" }] }; } },
      onChanged: { addListener(fn) { changeListener = fn; } }
    },
    tabs: { async query() { return [{ id: 1, url: "https://example.com" }]; } }
  };
  new Function("document", "browser", "fetch", "URL", "setInterval", "clearInterval", "setTimeout",
    popupSource)(document, browser, async () => ({ ok: true, json: async () => ({ status: "success", unreadCount: 12 }) }),
    URL, () => 1, () => {}, () => 1);
  await init();
  await until(() => !elements.stopCleanBtn.disabled && !elements.stopCleanBtn.classList.contains("hidden"));
  assert.equal(elements.startCleanBtn.disabled, true);
  assert.equal(elements.profileSelect.disabled, true);
  await elements.stopCleanBtn.events.click();
  assert.deepEqual(messages.find(m => m.type === "STOP_CLEANING"), { type: "STOP_CLEANING", runId: "run-7" });
  assert.equal(elements.stopCleanBtn.disabled, true);
  assert.match(elements.progressText.textContent, /Stop requested/);
  stored = { ...stored, active: false, stopped: true, finished: false, phase: "stopped", revision: 6, processed: 500, remaining: 12 };
  changeListener({ cleaningState: { newValue: stored } }, "local");
  await until(() => elements.unreadCount.textContent === "12");
  assert.equal(elements.stopCleanBtn.classList.contains("hidden"), true);
  assert.equal(elements.startCleanBtn.disabled, false);
  assert.equal(elements.startCleanBtn.classList.contains("hidden"), false);
  assert.equal(elements.successNotification.classList.contains("hidden"), true);
  assert.match(elements.progressText.textContent, /Stopped.*500/);
  assert.equal(storageWrites.some(x => x.cleaningState), false);
});
