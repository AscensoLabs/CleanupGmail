// The background page is the only writer of cleaningState. A stop request is
// cooperative: it never aborts an already-dispatched Google Apps Script call.
let activeRun = null;

browser.runtime.onMessage.addListener((message) => {
  if (message.type === "START_CLEANING") return handleStartCleaning(message);
  if (message.type === "STOP_CLEANING") return handleStopCleaning(message);
  if (message.type === "GET_CLEANING_STATE") return getCleaningState();
});

function publish(run, patch) {
  run.state = { ...run.state, ...patch, revision: (run.state.revision || 0) + 1, lastUpdated: Date.now() };
  if (run.state.active && run.stopRequested) {
    run.state.phase = "stopping";
  }
  const snapshot = { ...run.state };
  // Serialize writes so a late progress update cannot erase a stop request.
  run.writes = run.writes.catch(() => {}).then(() =>
    browser.storage.local.set({ cleaningState: snapshot })
  );
  return run.writes;
}

async function getCleaningState() {
  const run = activeRun;
  if (run) return { success: true, state: { ...run.state } };

  const { cleaningState } = await browser.storage.local.get("cleaningState");
  // A new run may have started while storage was being read.
  if (activeRun) return { success: true, state: { ...activeRun.state } };
  if (cleaningState && cleaningState.active) {
    // The browser/background restarted. The last Google request may still
    // finish, but this extension is no longer initiating any new batches.
    return {
      success: true,
      state: {
        ...cleaningState, active: false, finished: false, error: true,
        phase: "error",
        errorMessage: "The previous run was interrupted. Its last Google batch may still finish. Check Gmail before starting again."
      }
    };
  }
  return { success: true, state: cleaningState };
}

async function handleStartCleaning(message) {
  if (activeRun) return { success: false, error: "A cleaning operation is already running." };
  const { webAppUrl, profileId, isGmailActive, tabId } = message;
  if (!webAppUrl || !profileId || profileId === "__NONE__") {
    return { success: false, error: "Select a Gmail profile first." };
  }
  const initial = Math.max(0, Number(message.initialCount) || 0);
  const run = {
    webAppUrl, isGmailActive, tabId, stopRequested: false, wakeDelay: null,
    writes: Promise.resolve(),
    state: {
      runId: crypto.randomUUID(), profileId, phase: "starting",
      active: true, stopped: false, finished: false, error: false,
      initialCount: initial, remaining: initial, processed: 0, progressPct: 0
    }
  };
  // Reserve the run before the first await, including the connection test.
  activeRun = run;
  try {
    await publish(run, {});
  } catch (error) {
    activeRun = null;
    return { success: false, error: "Unable to save cleaning progress." };
  }
  runCleaningLoop(run).catch(error => console.error("Cleaning error:", error));
  return { success: true, state: { ...run.state } };
}

async function handleStopCleaning(message) {
  const run = activeRun;
  if (!run || !run.state.active || message.runId !== run.state.runId) {
    return { success: false, error: "This cleaning run is no longer active." };
  }
  run.stopRequested = true;
  if (run.wakeDelay) run.wakeDelay();
  await publish(run, { phase: "stopping" });
  return { success: true, state: { ...run.state } };
}

function delayBetweenBatches(run) {
  return new Promise(resolve => {
    const timer = setTimeout(finish, 1500);
    function finish() {
      clearTimeout(timer);
      run.wakeDelay = null;
      resolve();
    }
    run.wakeDelay = finish;
    if (run.stopRequested) finish();
  });
}

async function request(run, action) {
  const url = new URL(run.webAppUrl);
  url.searchParams.set("action", action);
  url.searchParams.set("t", Date.now().toString());
  const res = await fetch(url.toString(), { cache: "no-store" });
  if (!res.ok) throw new Error("Google Web App request failed.");
  const data = await res.json();
  if (data.status !== "success") throw new Error(data.message || "Google Web App returned an error.");
  return data;
}

function refreshGmail(run, type = "REFRESH_GMAIL") {
  if (run.isGmailActive && run.tabId != null) {
    browser.tabs.sendMessage(run.tabId, { type }).catch(() => {});
  }
}

async function runCleaningLoop(run) {
  let refreshInterval = null;
  let completed = false;
  try {
    if (!run.stopRequested) {
      const status = await request(run, "status");
      if (!Number.isSafeInteger(status.unreadCount) || status.unreadCount < 0) {
        throw new Error("Invalid unread count from Google Web App.");
      }
      completed = status.unreadCount === 0;
      await publish(run, {
        phase: "running", initialCount: status.unreadCount,
        remaining: status.unreadCount
      });
    }
    if (!run.stopRequested && run.state.remaining > 0 && run.isGmailActive && run.tabId != null) {
      refreshInterval = setInterval(() => refreshGmail(run), 2500);
    }

    while (!run.stopRequested && run.state.remaining > 0) {
      const data = await request(run, "clean");
      if (!Number.isSafeInteger(data.processed) || data.processed < 0 ||
          !Number.isSafeInteger(data.remaining) || data.remaining < 0 ||
          typeof data.hasMore !== "boolean") {
        throw new Error("Invalid batch response from Google Web App.");
      }
      const processed = run.state.processed + data.processed;
      const remaining = data.hasMore ? data.remaining : 0;
      const initialCount = Math.max(run.state.initialCount, processed + remaining);
      const progressPct = remaining > 0
        ? Math.min(99, Math.round(100 * processed / Math.max(1, initialCount)))
        : 100;
      // Count the final batch too, including one that completes after Stop.
      await publish(run, { processed, remaining, initialCount, progressPct });

      if (!data.hasMore) { completed = true; break; }
      if (!data.processed || !remaining) {
        throw new Error("Google reported more unread threads but made no progress.");
      }
      if (run.stopRequested) break;
      await delayBetweenBatches(run);
    }

    const finished = completed;
    await publish(run, {
      active: false, phase: finished ? "finished" : "stopped",
      finished, stopped: !finished,
      ...(finished ? { remaining: 0, progressPct: 100 } : {})
    });
    // A cancelled run does not hard-reload Gmail or pretend it completed.
    refreshGmail(run, finished ? "RELOAD_PAGE" : "REFRESH_GMAIL");
  } catch (err) {
    await publish(run, {
      active: false, phase: "error", finished: false, stopped: false, error: true,
      errorMessage: run.stopRequested
        ? "No further batches will start. Google did not confirm the last batch. Check Gmail for the final unread count."
        : "Unable to confirm the last Google batch. Check Gmail before trying again."
    });
    refreshGmail(run);
  } finally {
    if (refreshInterval !== null) clearInterval(refreshInterval);
    if (activeRun === run) activeRun = null;
  }
}
