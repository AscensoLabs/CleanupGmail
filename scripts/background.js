// The background page is the only writer of cleaningState. A stop request is
// cooperative: an already-dispatched Google Apps Script call may finish on the
// server, even if the browser stops waiting for its response.
const STOP_GRACE_MS = 5000;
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
  if (run) {
    // A throttled background timer must not leave a reopened popup stopping.
    if (run.stopRequested && run.inFlight && Date.now() >= run.state.stopDeadline) {
      run.inFlight.stopWaiting();
    }
    return { success: true, state: { ...run.state } };
  }

  const { cleaningState } = await browser.storage.local.get("cleaningState");
  // A new run may have started while storage was being read.
  if (activeRun) return { success: true, state: { ...activeRun.state } };
  if (cleaningState && cleaningState.active) {
    // The browser/background restarted. The last Google request may still
    // finish, but this extension is no longer initiating any new batches.
    if (cleaningState.phase === "stopping") {
      return {
        success: true,
        state: {
          ...cleaningState, active: false, finished: false, stopped: true,
          error: false, phase: "stopped", lastBatchUnconfirmed: true
        }
      };
    }
    return {
      success: true,
      state: {
        ...cleaningState, active: false, finished: false, error: true,
        phase: "error", lastBatchUnconfirmed: true,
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
    inFlight: null, batchUnconfirmed: false, startedAt: null,
    serverStartDispatched: false, serverTracked: false, cancelPromise: null,
    writes: Promise.resolve(),
    state: {
      runId: crypto.randomUUID(), profileId, phase: "starting",
      active: true, stopped: false, finished: false, error: false,
      initialCount: initial, remaining: initial, processed: 0, progressPct: 0,
      chunkLimit: 500, serverCancelConfirmed: false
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
  if (!run.stopRequested) {
    run.stopRequested = true;
    run.state.stopDeadline = Date.now() + (run.inFlight?.action === "clean" || run.serverStartDispatched ? STOP_GRACE_MS : 0);
  }
  const write = publish(run, { phase: "stopping" });
  if (run.serverStartDispatched) cancelServerRun(run);
  if (run.wakeDelay) run.wakeDelay();
  if (run.inFlight) {
    const flight = run.inFlight;
    if (flight.action !== "clean") {
      // Status/count are read-only; a pending startRun does not mark mail.
      // Its matching cancel request prevents the server run from continuing.
      flight.stopWaiting();
    } else if (flight.stopTimer === null) {
      // Give a submitted batch a short chance to report its exact count.
      // Never remain stuck on Stopping if the network/server does not respond.
      flight.stopTimer = setTimeout(flight.stopWaiting, STOP_GRACE_MS);
    }
  }
  await write;
  return { success: true, state: { ...run.state } };
}

function delayBetweenBatches(run) {
  return new Promise(resolve => {
    const timer = setTimeout(finish, run.serverTracked ? 500 : 1500);
    function finish() {
      clearTimeout(timer);
      run.wakeDelay = null;
      resolve();
    }
    run.wakeDelay = finish;
    if (run.stopRequested) finish();
  });
}

async function request(run, action, timeoutMs = null) {
  const url = new URL(run.webAppUrl);
  url.searchParams.set("action", action);
  url.searchParams.set("t", Date.now().toString());
  if (action === "startRun" || (action === "clean" && run.serverTracked)) {
    url.searchParams.set("runId", run.state.runId);
  }
  const controller = new AbortController();
  const flight = { action, stopTimer: null, stopWaiting: null };
  let abandoned = false;
  let requestTimer = null;
  const cancellation = new Promise((_, reject) => {
    flight.stopWaiting = () => {
      if (abandoned) return;
      abandoned = true;
      reject(new Error("Stopped waiting for the Google response."));
      // This aborts the local HTTP request, NOT the Google server execution.
      controller.abort();
    };
  });
  run.inFlight = flight;
  if (action === "clean") run.batchUnconfirmed = true;
  if (timeoutMs !== null) requestTimer = setTimeout(flight.stopWaiting, timeoutMs);

  const response = (async () => {
    const res = await fetch(url.toString(), {
      cache: "no-store", signal: controller.signal
    });
    if (!res.ok) throw new Error("Google Web App request failed.");
    const data = await res.json();
    if (data.status !== "success") throw new Error(data.message || "Google Web App returned an error.");
    return data;
  })();

  try {
    // The explicit race also works if a fetch implementation ignores abort.
    return await Promise.race([response, cancellation]);
  } finally {
    if (flight.stopTimer !== null) clearTimeout(flight.stopTimer);
    if (requestTimer !== null) clearTimeout(requestTimer);
    if (run.inFlight === flight) run.inFlight = null;
  }
}

// A separate control request is required: it must not replace or abort the
// in-flight clean request. The server checks the run-specific flag before
// every 100-thread mutation. A timeout never implies remote acknowledgement.
function cancelServerRun(run) {
  if (!run.serverStartDispatched) return Promise.resolve(null);
  if (run.cancelPromise) return run.cancelPromise;
  const controller = new AbortController();
  const url = new URL(run.webAppUrl);
  url.searchParams.set("action", "cancel");
  url.searchParams.set("runId", run.state.runId);
  url.searchParams.set("t", Date.now().toString());
  let timer;
  const timeout = new Promise(resolve => {
    const ms = Math.min(STOP_GRACE_MS, Math.max(0, (run.state.stopDeadline || Date.now() + STOP_GRACE_MS) - Date.now()));
    timer = setTimeout(() => { controller.abort(); resolve(null); }, ms);
  });
  const response = (async () => {
    const res = await fetch(url.toString(), { cache: "no-store", signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    return data.status === "success" && data.runId === run.state.runId ? data : null;
  })().catch(() => null);
  run.cancelPromise = Promise.race([response, timeout]).finally(() => clearTimeout(timer));
  return run.cancelPromise;
}

async function reconcileServerStop(run) {
  const reply = await cancelServerRun(run);
  if (!reply) return false;
  const patch = { serverCancelConfirmed: reply.cancelled === true || reply.phase === "finished" };
  if (Number.isSafeInteger(reply.totalProcessed) && reply.totalProcessed >= run.state.processed) {
    const delta = reply.totalProcessed - run.state.processed;
    patch.processed = reply.totalProcessed;
    if (run.state.totalEstimateAvailable) {
      patch.remaining = Math.max(0, run.state.remaining - delta);
    }
  }
  // A busy server may still finish the already-started chunk. A server
  // error with an uncertain mutation must not be reported as confirmed.
  if (reply.busy === false && reply.lastChunkUnconfirmed === false &&
      (reply.phase === "stopped" || reply.phase === "finished")) {
    run.batchUnconfirmed = false;
  }
  if (reply.busy === false && reply.lastChunkUnconfirmed === true) run.batchUnconfirmed = true;
  const finished = reply.phase === "finished" && reply.remaining === 0;
  if (finished) Object.assign(patch, { remaining: 0, progressPct: 100 });
  if (run.state.active) await publish(run, patch);
  return finished;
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
      let total = status.unreadCount;
      let totalEstimateAvailable = total < 500;
      if (!run.stopRequested && status.supportsFullCount === true && total >= 500) {
        await publish(run, { phase: "counting", initialCount: total, remaining: total });
        if (!run.stopRequested) {
          try {
            const count = await request(run, "count", 20000);
            if (count.countComplete === true && Number.isSafeInteger(count.unreadCount) && count.unreadCount >= 0) {
              total = count.unreadCount;
              totalEstimateAvailable = true;
            }
          } catch (err) {
            if (run.stopRequested) throw err;
            // Full count is optional; don't prevent cleanup on old, slow, or
            // quota-limited deployments. Fall back to the legacy capped count.
          }
        }
      }
      completed = total === 0;
      if (!run.stopRequested && total > 0 && status.supportsRunProgress === true) {
        // Register an opaque run ID before any mutation. Never fall back to
        // untracked cleanup when a newer server rejects an overlapping run.
        run.serverStartDispatched = true;
        const started = await request(run, "startRun", 10000);
        if (started.runId !== run.state.runId || started.phase !== "running") {
          throw new Error("Google did not register this cleanup run.");
        }
        run.serverTracked = true;
      }
      await publish(run, {
        phase: "running", initialCount: total, remaining: total,
        totalEstimateAvailable, remainingEstimated: totalEstimateAvailable && total >= 500,
        chunkLimit: run.serverTracked ? 100 : 500
      });
    }
    if (!run.stopRequested && run.state.remaining > 0 && run.isGmailActive && run.tabId != null) {
      refreshInterval = setInterval(() => refreshGmail(run), 2500);
    }

    while (!run.stopRequested && run.state.remaining > 0) {
      if (run.startedAt === null) run.startedAt = Date.now();
      const data = await request(run, "clean");
      if (!Number.isSafeInteger(data.processed) || data.processed < 0 ||
          !Number.isSafeInteger(data.remaining) || data.remaining < 0 ||
          typeof data.hasMore !== "boolean") {
        throw new Error("Invalid batch response from Google Web App.");
      }
      if (run.serverTracked && (data.runId !== run.state.runId || !Number.isSafeInteger(data.totalProcessed) ||
          data.totalProcessed < run.state.processed || data.processed > 100)) {
        throw new Error("Invalid tracked cleanup progress.");
      }
      run.batchUnconfirmed = data.lastChunkUnconfirmed === true;
      const processed = run.serverTracked ? data.totalProcessed : run.state.processed + data.processed;
      let remaining = data.hasMore ? data.remaining : 0;
      let totalEstimateAvailable = !data.hasMore || data.remaining < 500;
      let remainingEstimated = false;
      if (data.hasMore && data.remaining >= 500 && run.state.totalEstimateAvailable) {
        const expected = run.state.initialCount - processed;
        if (expected >= data.remaining) {
          remaining = expected;
          totalEstimateAvailable = true;
          remainingEstimated = true;
        }
      }
      const initialCount = totalEstimateAvailable ? processed + remaining
        : Math.max(run.state.initialCount, processed + remaining);
      const progressPct = remaining > 0
        ? Math.min(99, Math.round(100 * processed / Math.max(1, initialCount)))
        : 100;
      // Estimate using the measured pace, including pauses between batches.
      // The existing Google script reports at most 500 remaining threads.
      const elapsedMs = Math.max(1, Date.now() - run.startedAt);
      const etaThreads = totalEstimateAvailable ? remaining : Math.min(remaining, 500);
      const etaSeconds = etaThreads > 0 && processed > 0
        ? Math.max(1, Math.ceil((elapsedMs / processed * etaThreads + (run.serverTracked ? 500 : 1500)) / 1000))
        : null;
      // Count the final batch too, including one that completes after Stop.
      await publish(run, { processed, remaining, initialCount, progressPct, etaSeconds,
        totalEstimateAvailable, remainingEstimated, etaIsNext500Only: !totalEstimateAvailable });

      if (!data.hasMore) { completed = true; break; }
      if (data.cancelled === true) {
        run.stopRequested = true;
        if (!run.state.stopDeadline) run.state.stopDeadline = Date.now() + STOP_GRACE_MS;
        break;
      }
      if (!data.processed || !remaining) {
        throw new Error("Google reported more unread threads but made no progress.");
      }
      if (run.stopRequested) break;
      await delayBetweenBatches(run);
    }

    if (run.stopRequested && run.serverStartDispatched) {
      completed = await reconcileServerStop(run) || completed;
    }
    const finished = completed;
    await publish(run, {
      active: false, phase: finished ? "finished" : "stopped",
      finished, stopped: !finished, lastBatchUnconfirmed: run.batchUnconfirmed,
      ...(finished ? { remaining: 0, progressPct: 100 } : {})
    });
    // A cancelled run does not hard-reload Gmail or pretend it completed.
    refreshGmail(run, finished ? "RELOAD_PAGE" : "REFRESH_GMAIL");
  } catch (err) {
    if (run.serverStartDispatched) await reconcileServerStop(run);
    if (run.stopRequested) {
      await publish(run, {
        active: false, phase: "stopped", finished: false, stopped: true, error: false,
        lastBatchUnconfirmed: run.batchUnconfirmed
      });
    } else {
      await publish(run, {
        active: false, phase: "error", finished: false, stopped: false, error: true,
        lastBatchUnconfirmed: run.batchUnconfirmed,
        errorMessage: run.batchUnconfirmed
          ? "Unable to confirm the last Google batch. Check Gmail before trying again."
          : "Unable to communicate with the Google Web App."
      });
    }
    refreshGmail(run);
  } finally {
    if (refreshInterval !== null) clearInterval(refreshInterval);
    if (activeRun === run) activeRun = null;
  }
}
