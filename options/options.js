document.addEventListener("DOMContentLoaded", async () => {
  const profileNameInput = document.getElementById("profileName");
  const webAppInput = document.getElementById("webAppUrl");
  const addProfileBtn = document.getElementById("addProfileBtn");
  const copyBtn = document.getElementById("copyScriptBtn");
  const statusMessage = document.getElementById("statusMessage");
  const profilesList = document.getElementById("profilesList");

  // Render saved profiles list
  await renderProfiles();

  // Copy Template Code
  copyBtn.addEventListener("click", () => {
    const safeCode = `// Paste this script into your own Google Apps Script project.
// Keep the existing web app URL by editing the current deployment to a new version.
function doGet(e) {
  if (!e || !e.parameter) {
    var count = getUnreadBatchCount();
    Logger.log("TEST SUCCESSFUL: Authorized! Found " + count + " unread threads.");
    return response({ status: "success", message: "Test successful!", unreadCount: count });
  }

  var action = e.parameter.action;
  if (action === "status") {
    return response({ status: "success", unreadCount: getUnreadBatchCount(), supportsFullCount: true, supportsRunProgress: true, chunkLimit: 100 });
  }

  if (action === "count") {
    return response(countUnreadThreads());
  }

  try {
    if (action === "startRun") return response(startTrackedRun(e.parameter.runId));
    if (action === "progress") return response(trackedProgress(e.parameter.runId));
    if (action === "cancel") return response(cancelTrackedRun(e.parameter.runId));
    if (action === "clean") {
      // Old extensions do not supply a run ID and retain the 500-thread protocol.
      return response(e.parameter.runId
        ? cleanTrackedChunk(e.parameter.runId)
        : cleanLegacyBatch());
    }
  } catch (error) {
    return response({ status: "error", message: String(error.message || error) });
  }

  return response({ status: "error", message: "Invalid action" });
}

function safeTestRun() {
  var count = getUnreadBatchCount();
  Logger.log("SUCCESS: Authorized! Unread threads (up to 500): " + count);
}

function getUnreadBatchCount() {
  return GmailApp.search('is:unread', 0, 500).length;
}

// Count *threads*, not individual messages. Stop scanning after 15 seconds
// or 100,000 threads to avoid excessive quota use. An incomplete count is
// deliberately labeled as such; paging a live inbox is always an estimate.
function countUnreadThreads() {
  var total = 0;
  var deadline = Date.now() + 15000;
  while (total < 100000 && Date.now() < deadline) {
    var page = GmailApp.search('is:unread', total, 500);
    total += page.length;
    if (page.length < 500) {
      return { status: "success", unreadCount: total, countComplete: true };
    }
  }
  return { status: "success", unreadCount: total, countComplete: false };
}

function response(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// Store only the latest run's counters and cancellation flag in the user's
// own Apps Script project. No email contents or identities are recorded.
var RUN_KEY = "CleanupGmail.latestRun.v2";
var CHUNK_LIMIT = 100;
var IDLE_LEASE_MS = 60000;
var BUSY_LEASE_MS = 7 * 60 * 1000;

function withRunLock(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) throw new Error("Another cleanup operation is updating progress. Please retry.");
  try { return fn(); } finally { lock.releaseLock(); }
}

function readRun() {
  var value = PropertiesService.getScriptProperties().getProperty(RUN_KEY);
  return value ? JSON.parse(value) : null;
}

function writeRun(run) {
  run.updatedAt = Date.now();
  PropertiesService.getScriptProperties().setProperty(RUN_KEY, JSON.stringify(run));
  return run;
}

function validRunId(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) throw new Error("Invalid cleanup run ID.");
  return id;
}

function isRunActive(run) {
  if (!run) return false;
  if (run.busy) return Date.now() - run.updatedAt < BUSY_LEASE_MS;
  return run.phase === "running" && Date.now() - run.updatedAt < IDLE_LEASE_MS;
}

function newRun(id) {
  return { runId: id, phase: "running", busy: false, stopRequested: false,
    totalProcessed: 0, remaining: null, hasMore: true, lastChunkUnconfirmed: false, updatedAt: Date.now() };
}

function result(run, processed) {
  return { status: "success", runId: run.runId, phase: run.phase,
    busy: run.busy, cancelled: run.stopRequested, totalProcessed: run.totalProcessed,
    lastChunkUnconfirmed: run.lastChunkUnconfirmed,
    processed: processed || 0, remaining: run.remaining, hasMore: run.hasMore,
    chunkLimit: CHUNK_LIMIT };
}

function startTrackedRun(id) {
  validRunId(id);
  return withRunLock(function() {
    var run = readRun();
    if (run && run.runId === id) {
      if (run.stopRequested || run.phase !== "running") throw new Error("This cleanup run already ended.");
      return result(run);
    }
    if (isRunActive(run)) throw new Error("Another cleanup is active or finishing. Wait for it to stop.");
    return result(writeRun(newRun(id)));
  });
}

function trackedProgress(id) {
  validRunId(id);
  var run = readRun();
  if (!run || run.runId !== id) throw new Error("Cleanup run no longer exists.");
  return result(run);
}

function cancelTrackedRun(id) {
  validRunId(id);
  return withRunLock(function() {
    var run = readRun();
    if (!run || run.runId !== id) {
      if (isRunActive(run)) throw new Error("This is not the active cleanup run.");
      // A cancellation can arrive before startRun. Keep a tombstone so the
      // late start cannot start this cancelled run.
      run = newRun(id);
    }
    if (run.phase === "finished") return result(run);
    run.stopRequested = true;
    run.phase = run.busy ? "stopping" : "stopped";
    return result(writeRun(run));
  });
}

function claimTrackedChunk(id) {
  return withRunLock(function() {
    var run = readRun();
    if (!run || run.runId !== id) throw new Error("Cleanup run no longer exists.");
    if (run.stopRequested || run.phase === "stopped" || run.phase === "finished") return { run: run, claimed: false };
    if (run.phase !== "running" || run.busy) throw new Error("Cleanup run is not ready for another chunk.");
    if (!isRunActive(run)) throw new Error("Cleanup run expired. Start a new run.");
    run.busy = true;
    return { run: writeRun(run), claimed: true };
  });
}

function cleanTrackedChunk(id) {
  validRunId(id);
  var claim = claimTrackedChunk(id);
  if (!claim.claimed) {
    // A cancelled run may not have queried Gmail yet. Use a conservative
    // nonzero capped count so clients never mistake cancellation for completion.
    if (claim.run.remaining === null) claim.run.remaining = 500;
    return result(claim.run);
  }

  var processed = 0;
  try {
    var threads = GmailApp.search('is:unread', 0, CHUNK_LIMIT);
    // Recheck the server-side flag immediately before every Gmail mutation.
    // If cancellation arrives just after this check, at most this 100-thread
    // chunk can finish; the next request will be rejected.
    var mayMark = withRunLock(function() {
      var latest = readRun();
      if (!latest || latest.runId !== id) throw new Error("Cleanup run changed.");
      if (latest.stopRequested || threads.length === 0) return false;
      latest.lastChunkUnconfirmed = true;
      writeRun(latest);
      return true;
    });
    if (mayMark) {
      GmailApp.markThreadsRead(threads);
      processed = threads.length;
      withRunLock(function() {
        var run = readRun();
        if (!run || run.runId !== id) throw new Error("Cleanup run changed.");
        run.totalProcessed += processed;
        run.lastChunkUnconfirmed = false;
        writeRun(run);
      });
    }
    var remaining = getUnreadBatchCount();
    return withRunLock(function() {
      var run = readRun();
      if (!run || run.runId !== id) throw new Error("Cleanup run changed.");
      run.busy = false;
      run.remaining = remaining;
      run.hasMore = remaining > 0;
      run.phase = !run.hasMore ? "finished" : run.stopRequested ? "stopped" : "running";
      return result(writeRun(run), processed);
    });
  } catch (error) {
    withRunLock(function() {
      var run = readRun();
      if (run && run.runId === id) {
        run.busy = false;
        run.phase = "error";
        writeRun(run);
      }
    });
    throw error;
  }
}

function cleanLegacyBatch() {
  // Reserve the same slot for an old extension's one 500-thread request so
  // it cannot overlap a modern tracked run. Old clients need no redeployment.
  var id = "legacy-" + Utilities.getUuid();
  withRunLock(function() {
    if (isRunActive(readRun())) throw new Error("Another cleanup is active or finishing.");
    var run = newRun(id);
    run.busy = true;
    writeRun(run);
  });
  try {
    var threads = GmailApp.search('is:unread', 0, 500);
    var processed = 0;
    for (var i = 0; i < threads.length; i += 100) {
      var chunk = threads.slice(i, i + 100);
      GmailApp.markThreadsRead(chunk);
      processed += chunk.length;
    }
    var remaining = getUnreadBatchCount();
    return { status: "success", processed: processed, remaining: remaining, hasMore: remaining > 0 };
  } finally {
    withRunLock(function() {
      var run = readRun();
      if (run && run.runId === id) {
        run.busy = false;
        run.phase = "finished";
        writeRun(run);
      }
    });
  }
}`;
    navigator.clipboard.writeText(safeCode);
    copyBtn.textContent = "Copied Safe Script!";
    setTimeout(() => copyBtn.textContent = "Copy Script to Clipboard", 2000);
  });

  // Verify and Save New Profile
  addProfileBtn.addEventListener("click", async () => {
    const name = profileNameInput.value.trim() || "Gmail Account";
    const url = webAppInput.value.trim();

    if (!url.startsWith("https://script.google.com/")) {
      showStatus("Please enter a valid Google Script Web App URL.", "error");
      return;
    }

    showStatus("Testing Web App connection...", "info");

    try {
      const res = await fetch(`${url}?action=status`);
      const json = await res.json();
      if (json.status === "success") {
        const { profiles = [] } = await browser.storage.local.get("profiles");
        
        const newProfile = {
          id: "profile_" + Date.now(),
          name: name,
          url: url
        };

        profiles.push(newProfile);
        
        // Save profiles list & set active profile ID
        await browser.storage.local.set({ 
          profiles: profiles,
          activeProfileId: newProfile.id 
        });

        profileNameInput.value = "";
        webAppInput.value = "";
        showStatus(`Saved "${name}"! Unread count: ${json.unreadCount}`, "success");
        await renderProfiles();
      } else {
        showStatus("Connected, but unexpected response from Web App.", "error");
      }
    } catch (err) {
      showStatus("Failed to connect. Check 'Who has access' setting on Web App.", "error");
    }
  });

  async function renderProfiles() {
    const { profiles = [], activeProfileId } = await browser.storage.local.get(["profiles", "activeProfileId"]);
    profilesList.replaceChildren();

    if (profiles.length === 0) {
      const pText = document.createElement("p");
      pText.className = "empty-text";
      pText.textContent = "No accounts configured yet.";
      profilesList.appendChild(pText);
      return;
    }

    profiles.forEach((p) => {
      const item = document.createElement("div");
      item.className = `profile-item ${p.id === activeProfileId ? "active" : ""}`;

      const infoContainer = document.createElement("div");
      infoContainer.className = "profile-info";

      const nameStrong = document.createElement("strong");
      nameStrong.textContent = p.name;

      const urlSpan = document.createElement("span");
      urlSpan.className = "url-text";
      urlSpan.textContent = p.url.substring(0, 45) + "...";

      infoContainer.appendChild(nameStrong);
      infoContainer.appendChild(urlSpan);

      const delBtn = document.createElement("button");
      delBtn.className = "delete-btn";
      delBtn.setAttribute("data-id", p.id);
      delBtn.textContent = "Delete";

      item.appendChild(infoContainer);
      item.appendChild(delBtn);

      profilesList.appendChild(item);
    });

    // Delete handler
    document.querySelectorAll(".delete-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        const idToDelete = e.target.getAttribute("data-id");
        const updatedProfiles = profiles.filter((p) => p.id !== idToDelete);
        let newActiveId = activeProfileId;
        
        if (activeProfileId === idToDelete) {
          newActiveId = updatedProfiles.length > 0 ? updatedProfiles[0].id : null;
        }

        await browser.storage.local.set({ profiles: updatedProfiles, activeProfileId: newActiveId });
        await renderProfiles();
      });
    });
  }

  function showStatus(msg, type) {
    statusMessage.textContent = msg;
    statusMessage.className = `status ${type}`;
  }
});