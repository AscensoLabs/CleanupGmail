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
  const setTimer = (cb, ms) => { const id = ++timerId; timers.set(id, { cb, ms }); return id; };
  const clearTimer = id => timers.delete(id);
  const execute = new Function("browser", "fetch", "crypto", "setTimeout", "clearTimeout",
    "setInterval", "clearInterval", "URL", "console", source);
  execute(browser, (url, options) => {
    const reply = deferred();
    const params = new URL(url).searchParams;
    calls.push({ action: params.get("action"), runId: params.get("runId"), signal: options.signal, ...reply });
    return reply.promise;
  }, { randomUUID: () => "run-" + ++nextId }, setTimer, clearTimer, setTimer, clearTimer, URL, console);
  const send = msg => listener(msg);
  return {
    send, calls, writes, refreshes, timers,
    fireTimer(ms) {
      const entry = [...timers.entries()].find(([, timer]) => timer.ms === ms);
      assert.ok(entry, "expected timer " + ms);
      timers.delete(entry[0]);
      entry[1].cb();
    },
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
  await until(() => h.state.phase === "stopped");
  assert.equal(h.calls[0].signal.aborted, true);
  assert.equal(h.state.lastBatchUnconfirmed, false);
  h.reply(0, { status: "success", unreadCount: 500 });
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
  await until(() => h.state.phase === "stopped" && h.timers.size === 0);
  assert.equal(h.state.active, false);
  assert.equal(h.state.finished, false);
  assert.equal(h.state.lastBatchUnconfirmed, true);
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
    initialCount: 900, processed: 400, remaining: 500, progressPct: 44,
    totalEstimateAvailable: true, etaSeconds: 120, etaIsNext500Only: false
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
        stored = { ...stored, phase: "stopping", revision: 5, stopDeadline: Date.now() + 5000 };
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
  assert.match(elements.progressText.textContent, /Estimated time left: ~2m 0s/);
  await elements.stopCleanBtn.events.click();
  assert.deepEqual(messages.find(m => m.type === "STOP_CLEANING"), { type: "STOP_CLEANING", runId: "run-7" });
  assert.equal(elements.stopCleanBtn.disabled, true);
  assert.match(elements.progressText.textContent, /Stopping: waiting up to [1-5]s/);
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

test("hung or abort-ignoring Google request terminates locally after five seconds", async () => {
  const h = harness();
  const runId = await startBatch(h);
  const before = Date.now();
  await h.stop(runId);
  assert.ok(h.state.stopDeadline >= before + 5000);
  assert.equal(h.state.phase, "stopping");
  h.fireTimer(5000);
  await until(() => h.state.phase === "stopped" && h.timers.size === 0);
  assert.equal(h.state.lastBatchUnconfirmed, true);
  assert.equal(h.state.processed, 0);
  assert.equal(h.state.finished, false);
  assert.equal(h.calls[1].signal.aborted, true);
  h.reply(1, { status: "success", processed: 500, remaining: 500, hasMore: true });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(h.activeCalls, 1);
  assert.equal(h.state.processed, 0);
});

test("reopening after background restart while stopping reports stopped locally", async () => {
  const h = harness({ active: true, phase: "stopping", runId: "old", profileId: "p1", processed: 100 });
  const result = await h.status();
  assert.equal(result.state.active, false);
  assert.equal(result.state.stopped, true);
  assert.equal(result.state.lastBatchUnconfirmed, true);
  assert.equal(h.calls.length, 0);
});

test("an updated Google script supplies a full count for progress and total ETA", async () => {
  const h = harness();
  const started = await h.start();
  await until(() => h.calls.length === 1);
  h.reply(0, { status: "success", unreadCount: 500, supportsFullCount: true });
  await until(() => h.calls.length === 2);
  assert.equal(h.calls[1].action, "count");
  assert.equal(h.state.phase, "counting");
  h.reply(1, { status: "success", unreadCount: 2500, countComplete: true });
  await until(() => h.calls.length === 3);
  assert.equal(h.calls[2].action, "clean");
  h.reply(2, { status: "success", processed: 500, remaining: 500, hasMore: true });
  await until(() => h.timers.size === 2);
  assert.equal(h.state.processed, 500);
  assert.equal(h.state.initialCount, 2500);
  assert.equal(h.state.remaining, 2000);
  assert.equal(h.state.progressPct, 20);
  assert.equal(h.state.totalEstimateAvailable, true);
  assert.equal(h.state.etaIsNext500Only, false);
  assert.ok(h.state.etaSeconds > 0);
  await h.stop(started.state.runId);
  await until(() => h.state.phase === "stopped");
});

test("legacy Google script skips the full count and estimates only the next 500 threads", async () => {
  const h = harness();
  const runId = await startBatch(h);
  h.reply(1, { status: "success", processed: 500, remaining: 500, hasMore: true });
  await until(() => h.timers.size === 2);
  assert.equal(h.state.totalEstimateAvailable, false);
  assert.equal(h.state.etaIsNext500Only, true);
  assert.ok(h.state.etaSeconds > 0);
  await h.stop(runId);
  await until(() => h.state.phase === "stopped");
});

test("full count timing out falls back without blocking cleanup", async () => {
  const h = harness();
  const started = await h.start();
  await until(() => h.calls.length === 1);
  h.reply(0, { status: "success", unreadCount: 500, supportsFullCount: true });
  await until(() => h.calls.length === 2);
  h.fireTimer(20000);
  await until(() => h.calls.length === 3);
  assert.equal(h.calls[1].signal.aborted, true);
  assert.equal(h.calls[2].action, "clean");
  await h.stop(started.state.runId);
  h.reply(2, { status: "success", processed: 100, remaining: 20, hasMore: true });
  await until(() => h.state.phase === "stopped");
  assert.equal(h.state.totalEstimateAvailable, true);
  assert.equal(h.state.remaining, 20);
});

test("stop during optional full count aborts the read-only request immediately", async () => {
  const h = harness();
  const started = await h.start();
  await until(() => h.calls.length === 1);
  h.reply(0, { status: "success", unreadCount: 500, supportsFullCount: true });
  await until(() => h.calls.length === 2);
  await h.stop(started.state.runId);
  await until(() => h.state.phase === "stopped");
  assert.equal(h.calls[1].signal.aborted, true);
  assert.equal(h.activeCalls, 0);
  assert.equal(h.state.lastBatchUnconfirmed, false);
});

test("Google script counts all unread threads across pages; normal status remains capped", () => {
  const backend = readFileSync("scripts/backend-script.js", "utf8");
  const optionSource = readFileSync("options/options.js", "utf8");
  assert.ok(popupSource.includes(backend.trimEnd()), "popup clipboard script matches canonical backend");
  assert.ok(optionSource.includes(backend.trimEnd()), "options clipboard script matches canonical backend");
  const offsets = [];
  const GmailApp = {
    search(query, start, max) {
      assert.equal(query, "is:unread");
      offsets.push(start);
      return Array(Math.max(0, Math.min(max, 1234 - start))).fill({});
    },
    markThreadsRead() { throw new Error("read-only count must not modify Gmail"); }
  };
  const ContentService = {
    MimeType: { JSON: "json" },
    createTextOutput(content) { return { setMimeType() { return JSON.parse(content); } }; }
  };
  const doGet = new Function("GmailApp", "ContentService", backend + "\nreturn doGet;")(GmailApp, ContentService);
  assert.equal(doGet({ parameter: { action: "status" } }).unreadCount, 500);
  offsets.length = 0;
  const count = doGet({ parameter: { action: "count" } });
  assert.equal(count.countComplete, true);
  assert.equal(count.unreadCount, 1234);
  assert.deepEqual(offsets, [0, 500, 1000]);
});

async function startTrackedBatch(h, total = 240) {
  const started = await h.start(total);
  const runId = started.state.runId;
  await until(() => h.calls.length === 1);
  h.reply(0, { status: "success", unreadCount: total, supportsRunProgress: true, chunkLimit: 100 });
  await until(() => h.calls.length === 2);
  assert.equal(h.calls[1].action, "startRun");
  assert.equal(h.calls[1].runId, runId);
  h.reply(1, { status: "success", runId, phase: "running", chunkLimit: 100 });
  await until(() => h.calls.length === 3);
  assert.equal(h.calls[2].action, "clean");
  assert.equal(h.calls[2].runId, runId);
  return runId;
}

test("updated extension negotiates tracked runs and uses cumulative 100-thread progress", async () => {
  const h = harness();
  const runId = await startTrackedBatch(h);
  h.reply(2, { status: "success", runId, processed: 100, totalProcessed: 100, remaining: 140, hasMore: true, lastChunkUnconfirmed: false });
  await until(() => h.timers.size === 2);
  assert.equal(h.state.processed, 100);
  assert.equal(h.state.chunkLimit, 100);
  h.fireTimer(500);
  await until(() => h.calls.length === 4);
  h.reply(3, { status: "success", runId, processed: 100, totalProcessed: 200, remaining: 40, hasMore: true, lastChunkUnconfirmed: false });
  await until(() => h.state.processed === 200 && h.timers.size === 2);
  assert.equal(h.state.remaining, 40);
  await h.stop(runId);
  await until(() => h.calls.length === 5);
  assert.equal(h.calls[4].action, "cancel");
  assert.equal(h.calls[4].runId, runId);
  h.reply(4, { status: "success", runId, phase: "stopped", busy: false, cancelled: true,
    totalProcessed: 200, remaining: 40, lastChunkUnconfirmed: false });
  await until(() => h.state.phase === "stopped");
  assert.equal(h.state.serverCancelConfirmed, true);
  assert.equal(h.state.processed, 200);
  assert.equal(h.activeCalls, 2);
});

test("cancel control request is independent of a hung tracked clean request", async () => {
  const h = harness();
  const runId = await startTrackedBatch(h);
  await h.stop(runId);
  await until(() => h.calls.length === 4);
  assert.equal(h.calls[3].action, "cancel");
  assert.equal(h.calls[2].signal.aborted, false);
  h.reply(3, { status: "success", runId, phase: "stopping", busy: true, cancelled: true,
    totalProcessed: 0, remaining: null, lastChunkUnconfirmed: true });
  await until(() => h.timers.size === 2);
  // Let the five-second budget expire without a clean response.
  h.fireTimer(5000);
  await until(() => h.state.phase === "stopped");
  assert.equal(h.calls[2].signal.aborted, true);
  assert.equal(h.state.chunkLimit, 100);
  assert.equal(h.state.serverCancelConfirmed, true);
  assert.equal(h.state.lastBatchUnconfirmed, true);
  assert.equal(h.activeCalls, 1);
});

test("server-cancelled zero-work response is stopped rather than a batch error", async () => {
  const h = harness();
  const runId = await startTrackedBatch(h);
  await h.stop(runId);
  await until(() => h.calls.length === 4);
  h.reply(3, { status: "success", runId, phase: "stopping", busy: true, cancelled: true,
    totalProcessed: 0, remaining: null, lastChunkUnconfirmed: false });
  h.reply(2, { status: "success", runId, phase: "stopped", processed: 0, totalProcessed: 0,
    cancelled: true, remaining: 240, hasMore: true, lastChunkUnconfirmed: false });
  await until(() => h.state.phase === "stopped");
  assert.equal(h.state.error, false);
  assert.equal(h.state.processed, 0);
  assert.equal(h.state.lastBatchUnconfirmed, false);
  assert.equal(h.activeCalls, 1);
});

function scriptHarness(initial = 250) {
  const backend = readFileSync("scripts/backend-script.js", "utf8");
  let unread = Array.from({ length: initial }, (_, i) => i);
  const props = new Map();
  const marks = [];
  let locked = false;
  const hooks = { beforeSearch: null, duringMark: null };
  const GmailApp = {
    search(query, start, max) {
      assert.equal(locked, false);
      assert.equal(query, "is:unread");
      if (hooks.beforeSearch) {
        const hook = hooks.beforeSearch;
        hooks.beforeSearch = null;
        hook();
      }
      return unread.slice(start, start + max);
    },
    markThreadsRead(threads) {
      assert.equal(locked, false);
      marks.push(threads.length);
      if (hooks.duringMark) {
        const hook = hooks.duringMark;
        hooks.duringMark = null;
        hook();
      }
      const read = new Set(threads);
      unread = unread.filter(id => !read.has(id));
    }
  };
  const ContentService = { MimeType: { JSON: "json" }, createTextOutput(content) {
    return { setMimeType() { return JSON.parse(content); } };
  }};
  const PropertiesService = { getScriptProperties() {
    return { getProperty: key => props.get(key) || null, setProperty: (key, value) => props.set(key, value) };
  }};
  const LockService = { getScriptLock() { return {
    tryLock() { assert.equal(locked, false); locked = true; return true; },
    releaseLock() { assert.equal(locked, true); locked = false; }
  }; }};
  const Utilities = { getUuid: () => "legacy-id" };
  const doGet = new Function("GmailApp", "ContentService", "PropertiesService", "LockService", "Utilities",
    backend + "\nreturn doGet;")(GmailApp, ContentService, PropertiesService, LockService, Utilities);
  const call = (action, runId) => doGet({ parameter: { action, ...(runId ? { runId } : {}) } });
  return { call, marks, hooks, get remaining() { return unread.length; } };
}

test("server stores cumulative running counts, then rejects mutation after cancellation", () => {
  const s = scriptHarness();
  assert.equal(s.call("status").supportsRunProgress, true);
  assert.equal(s.call("startRun", "run-1").status, "success");
  assert.equal(s.call("clean", "run-1").totalProcessed, 100);
  assert.equal(s.call("progress", "run-1").totalProcessed, 100);
  assert.equal(s.call("clean", "run-1").totalProcessed, 200);
  assert.equal(s.call("cancel", "run-1").phase, "stopped");
  const stopped = s.call("clean", "run-1");
  assert.equal(stopped.cancelled, true);
  assert.equal(stopped.totalProcessed, 200);
  assert.deepEqual(s.marks, [100, 100]);
  assert.equal(s.remaining, 50);
});

test("server checks the stop flag again after search and before marking a chunk", () => {
  const s = scriptHarness();
  s.call("startRun", "run-1");
  s.hooks.beforeSearch = () => {
    assert.equal(s.call("cancel", "run-1").phase, "stopping");
  };
  const result = s.call("clean", "run-1");
  assert.equal(result.phase, "stopped");
  assert.equal(result.processed, 0);
  assert.equal(result.totalProcessed, 0);
  assert.deepEqual(s.marks, []);
});

test("cancel during a Gmail mutation allows only the active 100-thread chunk to finish", () => {
  const s = scriptHarness();
  s.call("startRun", "run-1");
  s.hooks.duringMark = () => {
    const ack = s.call("cancel", "run-1");
    assert.equal(ack.busy, true);
    assert.equal(ack.lastChunkUnconfirmed, true);
    assert.equal(ack.cancelled, true);
  };
  const result = s.call("clean", "run-1");
  assert.equal(result.phase, "stopped");
  assert.equal(result.totalProcessed, 100);
  assert.equal(result.lastChunkUnconfirmed, false);
  assert.equal(s.call("clean", "run-1").processed, 0);
  assert.deepEqual(s.marks, [100]);
});

test("server guard rejects overlapping runs, stale IDs and late registration after cancellation", () => {
  const s = scriptHarness();
  assert.equal(s.call("cancel", "late").cancelled, true);
  assert.equal(s.call("startRun", "late").status, "error");
  assert.equal(s.call("startRun", "run-1").status, "success");
  assert.equal(s.call("startRun", "run-2").status, "error");
  assert.equal(s.call("clean", "run-2").status, "error");
  assert.equal(s.call("cancel", "run-2").status, "error");
  assert.equal(s.call("clean").status, "error");
  s.call("cancel", "run-1");
  assert.equal(s.call("startRun", "run-2").status, "success");
  assert.equal(s.call("clean", "run-1").status, "error");
  assert.deepEqual(s.marks, []);
});

test("legacy extension still processes up to 500 threads with the old response format", () => {
  const s = scriptHarness(550);
  assert.deepEqual(s.call("clean"), { status: "success", processed: 500, remaining: 50, hasMore: true });
  assert.deepEqual(s.call("clean"), { status: "success", processed: 50, remaining: 0, hasMore: false });
  assert.deepEqual(s.marks, [100, 100, 100, 100, 100, 50]);
});
