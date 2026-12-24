document.addEventListener("DOMContentLoaded", async () => {
  const mainView = document.getElementById("mainView");
  const setupInlineView = document.getElementById("setupView");

  const profileSelect = document.getElementById("profileSelect");
  const editProfileNameInput = document.getElementById("editProfileNameInput");
  const urlEditorRow = document.getElementById("urlEditorRow");
  
  const activeUrlInput = document.getElementById("activeUrlInput");
  const saveUrlBtn = document.getElementById("saveUrlBtn");
  const urlSaveStatus = document.getElementById("urlSaveStatus");
  
  const addProfileBtn = document.getElementById("addProfileBtn");
  const editProfileBtn = document.getElementById("editProfileBtn");
  const deleteProfileBtn = document.getElementById("deleteProfileBtn");
  
  const createProfileLink = document.getElementById("createProfileLink");
  const unregisteredNotice = document.getElementById("unregisteredNotice");
  const unregisteredText = document.getElementById("unregisteredText");
  const sessionBadge = document.getElementById("sessionBadge");
  const unreadCountEl = document.getElementById("unreadCount");
  
  const startBtn = document.getElementById("startCleanBtn");
  const stopBtn = document.getElementById("stopCleanBtn");
  
  const progressContainer = document.getElementById("progressContainer");
  const progressFill = document.getElementById("progressFill");
  const progressText = document.getElementById("progressText");
  const successNotification = document.getElementById("successNotification");

  const backToMainBtn = document.getElementById("backToMainBtn");
  const whyLink = document.getElementById("whyLink");
  const whyBox = document.getElementById("whyBox");
  const copyScriptBtn = document.getElementById("copyScriptBtn");
  const newProfileName = document.getElementById("newProfileName");
  const newProfileUrl = document.getElementById("newProfileUrl");
  const saveNewProfileBtn = document.getElementById("saveNewProfileBtn");
  const setupStatus = document.getElementById("setupStatus");

  let activeWebUrl = null;
  let localProfiles = [];
  let currentUnreadCount = 0;
  
  let pollTimer = null;
  let currentPollIsActive = null;
  let currentState = null;
  let pendingStart = false;
  let pendingStop = false;
  let statusSequence = 0;
  let stopCountdownTimer = null;
  let stopDeadlineCheckedRunId = null;
  let isEditMode = false;

  whyLink.addEventListener("click", (e) => {
    e.preventDefault();
    whyBox.classList.toggle("hidden");
  });

  // --- STORAGE MIGRATION & SPLIT LOAD ---
  const localData = await browser.storage.local.get(["profiles", "activeProfileId", "cleaningState"]);
  let syncData = await browser.storage.sync.get(["profiles"]);

  // If upgrading from older local-only version, migrate profiles to Firefox Sync seamlessly
  if (localData.profiles && (!syncData.profiles || syncData.profiles.length === 0)) {
    await browser.storage.sync.set({ profiles: localData.profiles });
    await browser.storage.local.remove("profiles");
    syncData.profiles = localData.profiles;
  }

  localProfiles = syncData.profiles || [];
  let currentActiveId = localData.activeProfileId;
  // Ask the background page whether a run is still alive, rather than
  // guessing from the age of a progress update (Google batches can be slow).
  const initialState = await browser.runtime.sendMessage({ type: "GET_CLEANING_STATE" }).catch(() => null);
  currentState = initialState?.success ? initialState.state : localData.cleaningState;
  // --------------------------------------

  function exitEditMode() {
    isEditMode = false;
    profileSelect.classList.remove("hidden");
    editProfileNameInput.classList.add("hidden");
    urlEditorRow.classList.add("hidden");
  }

  function enterEditMode() {
    if (localProfiles.length === 0 || !currentActiveId) return;
    isEditMode = true;
    const p = localProfiles.find(p => p.id === currentActiveId);
    if (p) editProfileNameInput.value = p.name;
    
    profileSelect.classList.add("hidden");
    editProfileNameInput.classList.remove("hidden");
    urlEditorRow.classList.remove("hidden");
  }

  editProfileBtn.addEventListener("click", () => {
    if (isEditMode) exitEditMode();
    else enterEditMode();
  });

  function showSetupView() {
    exitEditMode();
    mainView.classList.add("hidden");
    setupInlineView.classList.remove("hidden");
    if (localProfiles.length === 0) {
      backToMainBtn.classList.add("hidden");
    } else {
      backToMainBtn.classList.remove("hidden");
    }
  }

  function showMainView() {
    setupInlineView.classList.add("hidden");
    mainView.classList.remove("hidden");
  }

  addProfileBtn.addEventListener("click", showSetupView);
  createProfileLink.addEventListener("click", (e) => { e.preventDefault(); showSetupView(); });
  backToMainBtn.addEventListener("click", showMainView);

  deleteProfileBtn.addEventListener("click", async () => {
    const selectedId = profileSelect.value;
    if (!selectedId || localProfiles.length === 0 || selectedId === "__NONE__") return;
    const profileToDelete = localProfiles.find(p => p.id === selectedId);
    if (!profileToDelete) return;
    if (!confirm(`Are you sure you want to delete the profile "${profileToDelete.name}"?`)) return;

    exitEditMode();
    localProfiles = localProfiles.filter(p => p.id !== selectedId);

    if (localProfiles.length > 0) {
      currentActiveId = localProfiles[0].id;
      await browser.storage.sync.set({ profiles: localProfiles }); // Save to cloud
      await browser.storage.local.set({ activeProfileId: currentActiveId }); // Save to this PC
      populateDropdown(currentActiveId);
      setActiveProfile(localProfiles[0]);
    } else {
      currentActiveId = null;
      await browser.storage.sync.set({ profiles: [] });
      await browser.storage.local.set({ activeProfileId: null });
      populateDropdown(null);
      showSetupView();
    }
  });

  copyScriptBtn.addEventListener("click", () => {
    const code = `// Paste this script into your own Google Apps Script project.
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
    navigator.clipboard.writeText(code);
    copyScriptBtn.textContent = "Copied Safe Script!";
    setTimeout(() => copyScriptBtn.textContent = "Copy Script to Clipboard", 2000);
  });

  function populateDropdown(selectedId) {
    profileSelect.replaceChildren();
    if (localProfiles.length === 0) {
      const opt = document.createElement("option");
      opt.value = "__NONE__";
      opt.textContent = "None";
      opt.disabled = true;
      opt.selected = true;
      profileSelect.appendChild(opt);
      deleteProfileBtn.classList.add("hidden");
      editProfileBtn.classList.add("hidden");
      activeUrlInput.value = "";
      unreadCountEl.textContent = "N/A";
      startBtn.classList.add("hidden");
      return;
    }
    deleteProfileBtn.classList.remove("hidden");
    editProfileBtn.classList.remove("hidden");
    
    localProfiles.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      if (p.id === selectedId) opt.selected = true;
      profileSelect.appendChild(opt);
    });
  }

  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];
  const isGmailActive = activeTab && activeTab.url && activeTab.url.includes("mail.google.com");

  if (localProfiles.length === 0) {
    populateDropdown(null);
    showSetupView();
  } else {
    showMainView();
  }

  if (isGmailActive) {
    sessionBadge.textContent = "Gmail Active";
    sessionBadge.className = "badge active";

    let detectedEmail = null;
    try {
      const response = await browser.tabs.sendMessage(activeTab.id, { type: "GET_GMAIL_EMAIL" });
      if (response && response.email) detectedEmail = response.email.toLowerCase();
    } catch (e) {}

    let matchedProfile = null;
    if (detectedEmail) {
      matchedProfile = localProfiles.find((p) => 
        p.name.toLowerCase().includes(detectedEmail) || detectedEmail.includes(p.name.toLowerCase())
      );
    }

    if (matchedProfile) {
      populateDropdown(matchedProfile.id);
      setActiveProfile(matchedProfile);
    } else if (detectedEmail) {
      populateDropdown(null);
      currentActiveId = null;
      
      unregisteredText.textContent = "This Add-on does not have a profile configured for ";
      const emailStrong = document.createElement("strong");
      emailStrong.textContent = detectedEmail;
      unregisteredText.appendChild(emailStrong);
      unregisteredText.appendChild(document.createTextNode("."));
      
      createProfileLink.classList.remove("hidden");
      unregisteredNotice.classList.remove("hidden");
      unreadCountEl.textContent = "N/A";
      startBtn.classList.add("hidden");
      activeUrlInput.value = "";
    } else if (localProfiles.length > 0) {
      const fallback = localProfiles.find(p => p.id === currentActiveId) || localProfiles[0];
      populateDropdown(fallback.id);
      setActiveProfile(fallback);
    }
  } else {
    sessionBadge.textContent = "Remote Mode";
    sessionBadge.className = "badge remote";
    if (localProfiles.length > 0) {
      const fallback = localProfiles.find(p => p.id === currentActiveId) || localProfiles[0];
      populateDropdown(fallback.id);
      setActiveProfile(fallback);
    }
  }

  function setActiveProfile(profile) {
    if (!profile) return;
    currentActiveId = profile.id;
    activeWebUrl = profile.url;
    activeUrlInput.value = profile.url;
    currentUnreadCount = 0;
    updateUIFromState(currentState);
    if (!currentState?.active) fetchStatus();
  }

  profileSelect.addEventListener("change", async (e) => {
    if (currentState?.active || pendingStart) return;
    const val = e.target.value;
    if (val === "__NONE__") return;
    const p = localProfiles.find((item) => item.id === val);
    if (p) {
      currentActiveId = p.id;
      await browser.storage.local.set({ activeProfileId: p.id });
      setActiveProfile(p);
    }
  });

  saveUrlBtn.addEventListener("click", async () => {
    const selectedId = currentActiveId;
    if (!selectedId) return;

    const newUrl = activeUrlInput.value.trim();
    const newName = editProfileNameInput.value.trim() || "Gmail Account";

    if (!newUrl.startsWith("https://script.google.com/")) {
      setUrlStatus("Invalid Google Script URL", "error");
      return;
    }

    const profileIndex = localProfiles.findIndex(p => p.id === selectedId);
    if (profileIndex !== -1) {
      const oldUrl = localProfiles[profileIndex].url;
      localProfiles[profileIndex].url = newUrl;
      localProfiles[profileIndex].name = newName;
      activeWebUrl = newUrl;
      
      await browser.storage.sync.set({ profiles: localProfiles }); // SYNC TO CLOUD
      
      exitEditMode();
      populateDropdown(selectedId);
      
      if (oldUrl !== newUrl) {
         fetchStatus(); 
      }
    }
  });

  function setUrlStatus(msg, type) {
    urlSaveStatus.textContent = msg;
    urlSaveStatus.className = `tiny-status ${type}`;
    setTimeout(() => urlSaveStatus.textContent = "", 3000);
  }

  saveNewProfileBtn.addEventListener("click", async () => {
    const name = newProfileName.value.trim() || "Gmail Account";
    const url = newProfileUrl.value.trim();
    if (!url.startsWith("https://script.google.com/")) {
      setSetupStatus("Please enter a valid Google Script Web App URL.", "error");
      return;
    }

    setSetupStatus("Verifying Web App connection...", "info");
    try {
      const res = await fetch(`${url}?action=status&t=${Date.now()}`, { cache: 'no-store' });
      const json = await res.json();
      if (json.status === "success") {
        const newProfile = { id: "profile_" + Date.now(), name: name, url: url };
        localProfiles.push(newProfile);
        currentActiveId = newProfile.id;
        
        await browser.storage.sync.set({ profiles: localProfiles }); // SYNC TO CLOUD
        await browser.storage.local.set({ activeProfileId: newProfile.id }); // LOCAL TO THIS PC
        
        newProfileName.value = "";
        newProfileUrl.value = "";
        setSetupStatus("", "");
        populateDropdown(newProfile.id);
        setActiveProfile(newProfile);
        showMainView();
      } else {
        setSetupStatus("Connected, but unexpected response from Web App.", "error");
      }
    } catch (err) {
      setSetupStatus("Failed to connect. Make sure 'Who has access' is set to 'Anyone'.", "error");
    }
  });

  function setSetupStatus(msg, type) {
    setupStatus.textContent = msg;
    setupStatus.className = `status-msg ${type}`;
  }

  function adjustPolling(isActive) {
    if (currentPollIsActive === isActive && pollTimer !== null) return;
    currentPollIsActive = isActive;
    
    if (pollTimer) clearInterval(pollTimer);
    const intervalTime = isActive ? 2500 : 300000;
    pollTimer = setInterval(() => fetchStatus(true), intervalTime);
  }

  // Only the background page can publish cleaning progress or terminal state.
  // Status requests from the popup are read-only and ignored during a run.
  async function fetchStatus(isPolling = false) {
    if (!activeWebUrl || currentState?.active || pendingStart) return;
    const sequence = ++statusSequence;
    const url = activeWebUrl;
    const profileId = currentActiveId;
    const isCurrent = () => sequence === statusSequence &&
      url === activeWebUrl && profileId === currentActiveId &&
      !currentState?.active && !pendingStart;
    if (!isPolling) unreadCountEl.textContent = "Checking...";

    try {
      const endpoint = new URL(url);
      endpoint.searchParams.set("action", "status");
      endpoint.searchParams.set("t", Date.now().toString());
      const res = await fetch(endpoint.toString(), { cache: "no-store" });
      const data = await res.json();
      if (!isCurrent()) return;
      if (!res.ok || data.status !== "success" || !Number.isSafeInteger(data.unreadCount) ||
          data.unreadCount < 0) throw new Error("Invalid response");
      currentUnreadCount = data.unreadCount;
      unreadCountEl.textContent = formatUnread(currentUnreadCount);
      unregisteredNotice.classList.add("hidden");
      createProfileLink.classList.remove("hidden");
      startBtn.classList.toggle("hidden", currentUnreadCount === 0);
      startBtn.disabled = false;
      startBtn.textContent = "Mark all emails as read";
      // Keep the stopped summary visible until a new run or profile change.
      if (currentUnreadCount > 0) successNotification.classList.add("hidden");
    } catch (err) {
      if (!isCurrent() || isPolling) return;
      unreadCountEl.textContent = "Error";
      unregisteredText.textContent = "Unable to retrieve information from Google. Check your Web App URL and Google account.";
      createProfileLink.classList.add("hidden");
      unregisteredNotice.classList.remove("hidden");
      startBtn.classList.add("hidden");
    }
  }

  function formatUnread(count) {
    return count >= 500 ? "500+" : count.toLocaleString();
  }

  // Use storage events for live progress. They continue to work when the popup
  // closes and reopens; the selected Gmail tab is not required for Stop.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.cleaningState) {
      applyState(changes.cleaningState.newValue);
    }
  });

  function applyState(state) {
    if (state && currentState && state.runId === currentState.runId &&
        (state.revision || 0) < (currentState.revision || 0)) return;
    const wasActive = currentState?.active;
    currentState = state;
    statusSequence++;
    if (state?.active && state.profileId !== currentActiveId) {
      const profile = localProfiles.find(p => p.id === state.profileId);
      if (profile) {
        populateDropdown(profile.id);
        currentActiveId = profile.id;
        activeWebUrl = profile.url;
        activeUrlInput.value = profile.url;
      }
    }
    updateUIFromState(state);
    if (wasActive && !state?.active && activeWebUrl) fetchStatus(true);
  }

  // Prefer the actual running profile when reopening the popup.
  // If its profile was removed in another window, Stop still remains available.
  if (currentState?.active) {
    const runningProfile = localProfiles.find(p => p.id === currentState.profileId);
    if (runningProfile) {
      populateDropdown(runningProfile.id);
      currentActiveId = runningProfile.id;
      activeWebUrl = runningProfile.url;
      activeUrlInput.value = runningProfile.url;
    }
    showMainView();
  }
  updateUIFromState(currentState);
  // Close the initialization race between the first read and the listener.
  browser.runtime.sendMessage({ type: "GET_CLEANING_STATE" })
    .then(response => {
      if (response?.success) applyState(response.state);
      if (!currentState?.active && activeWebUrl) fetchStatus(true);
    })
    .catch(() => {});

  function setProfileControlsLocked(locked) {
    profileSelect.disabled = locked;
    editProfileBtn.disabled = locked;
    deleteProfileBtn.disabled = locked;
    addProfileBtn.disabled = locked;
    saveUrlBtn.disabled = locked;
    createProfileLink.classList.toggle("hidden", locked);
  }

  function formatETA(seconds) {
    if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
    if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    return `${seconds}s`;
  }

  function showStopCountdown(state) {
    const tick = () => {
      if (!currentState?.active || currentState.runId !== state.runId) return;
      const seconds = Math.max(0, Math.ceil((state.stopDeadline - Date.now()) / 1000));
      progressText.textContent = seconds > 0
        ? `Stopping: waiting up to ${seconds}s for the last Google batch…`
        : "Stopping locally…";
      if (seconds === 0 && stopDeadlineCheckedRunId !== state.runId) {
        stopDeadlineCheckedRunId = state.runId;
        browser.runtime.sendMessage({ type: "GET_CLEANING_STATE" })
          .then(response => { if (response?.success) applyState(response.state); })
          .catch(() => {});
      }
    };
    tick();
    stopCountdownTimer = setInterval(tick, 250);
  }

  function updateUIFromState(state) {
    if (stopCountdownTimer !== null) clearInterval(stopCountdownTimer);
    stopCountdownTimer = null;
    const busy = Boolean(state?.active || pendingStart);
    adjustPolling(false);
    setProfileControlsLocked(busy);
    stopBtn.classList.toggle("hidden", !state?.active);
    stopBtn.disabled = !state?.active || state.phase === "stopping" || pendingStop;
    stopBtn.textContent = state?.phase === "stopping" || pendingStop ? "Stopping…" : "Stop cleaning";

    if (busy) {
      showMainView();
      exitEditMode();
      startBtn.classList.remove("hidden");
      startBtn.disabled = true;
      startBtn.textContent = state?.phase === "stopping" || pendingStop ? "Stopping…" : "Processing…";
      successNotification.classList.add("hidden");
      unregisteredNotice.classList.add("hidden");
      progressContainer.classList.remove("hidden");
      const pct = state?.active && state.totalEstimateAvailable ? state.progressPct || 0 : 0;
      const processed = state?.active ? state.processed || 0 : 0;
      progressFill.style.width = pct + "%";
      progressText.textContent = state?.phase === "stopping"
        ? "Stop requested. Waiting briefly for the current Google batch…"
        : state?.phase === "counting"
          ? "Counting unread threads to estimate total cleanup time…"
          : state?.phase === "starting" || !state?.active
            ? "Connecting to Google Cloud…"
            : state.totalEstimateAvailable
              ? `${processed.toLocaleString()} of ~${state.initialCount.toLocaleString()} threads marked as read (${pct}% estimated)…`
              : `${processed.toLocaleString()} threads marked as read (total unknown)…`;
      if (state?.phase === "stopping" && Number.isFinite(state.stopDeadline)) {
        showStopCountdown(state);
      } else if (state?.phase === "running" && !pendingStop) {
        if (Number.isFinite(state.etaSeconds)) {
          const estimate = formatETA(state.etaSeconds);
          progressText.textContent += state.etaIsNext500Only
            ? ` Next 500 threads: ~${estimate}; total time unknown.`
            : ` Estimated time left: ~${estimate}.`;
        } else {
          progressText.textContent += " Calculating estimated time…";
        }
      }
      if (state?.active && state.phase !== "starting") {
        unreadCountEl.textContent = state.remainingEstimated ? "~" + (state.remaining || 0).toLocaleString() : formatUnread(state.remaining || 0);
      }
      return;
    }

    startBtn.disabled = false;
    startBtn.textContent = "Mark all emails as read";
    startBtn.classList.toggle("hidden", !activeWebUrl || currentUnreadCount === 0);
    successNotification.classList.add("hidden");
    progressContainer.classList.add("hidden");
    if (!state || state.profileId !== currentActiveId) return;

    if (state.finished) {
      startBtn.classList.add("hidden");
      unreadCountEl.textContent = "0";
      successNotification.classList.remove("hidden");
    } else if (state.stopped) {
      currentUnreadCount = state.remaining || 0;
      startBtn.classList.toggle("hidden", !activeWebUrl || currentUnreadCount === 0);
      progressContainer.classList.remove("hidden");
      progressFill.style.width = (state.progressPct || 0) + "%";
      progressText.textContent = state.lastBatchUnconfirmed
        ? `Stopped locally. ${(state.processed || 0).toLocaleString()} threads confirmed read. ${state.serverCancelConfirmed ? "Google acknowledged cancellation; its current chunk may still finish" : "Google may still finish the last batch"} (up to ${state.chunkLimit || 500} threads). Check Gmail before restarting.`
        : `Stopped. ${(state.processed || 0).toLocaleString()} threads marked as read. ${state.serverCancelConfirmed ? "Google confirmed cancellation. " : ""}Already-read threads stay read.`;
      unreadCountEl.textContent = state.lastBatchUnconfirmed ? "Unknown" : formatUnread(state.remaining || 0);
    } else if (state.error) {
      unregisteredText.textContent = state.errorMessage || "Unable to process emails.";
      createProfileLink.classList.add("hidden");
      unregisteredNotice.classList.remove("hidden");
      progressContainer.classList.remove("hidden");
      progressFill.style.width = (state.progressPct || 0) + "%";
      progressText.textContent = `${(state.processed || 0).toLocaleString()} threads confirmed marked as read. The last batch may still finish.`;
    }
  }

  startBtn.addEventListener("click", async () => {
    if (!activeWebUrl || startBtn.disabled || currentState?.active || pendingStart) return;
    if (currentState?.lastBatchUnconfirmed && currentState.profileId === currentActiveId &&
        !confirm("Google may still be processing the previous batch. Have you checked Gmail and do you want to start a new cleanup?")) return;
    pendingStart = true;
    statusSequence++;
    exitEditMode();
    updateUIFromState(currentState);
    try {
      const response = await browser.runtime.sendMessage({
        type: "START_CLEANING",
        webAppUrl: activeWebUrl,
        initialCount: currentUnreadCount,
        profileId: currentActiveId,
        isGmailActive,
        tabId: activeTab ? activeTab.id : null
      });
      if (!response?.success) throw new Error(response?.error || "Unable to start cleaning.");
      pendingStart = false;
      const latest = await browser.runtime.sendMessage({ type: "GET_CLEANING_STATE" });
      if (latest?.success) applyState(latest.state);
    } catch (error) {
      pendingStart = false;
      updateUIFromState(currentState);
      unregisteredText.textContent = error.message || "Error communicating with the background page.";
      createProfileLink.classList.add("hidden");
      unregisteredNotice.classList.remove("hidden");
    } finally {
      pendingStart = false;
    }
  });

  stopBtn.addEventListener("click", async () => {
    if (!currentState?.active || stopBtn.disabled || pendingStop) return;
    pendingStop = true;
    updateUIFromState(currentState);
    try {
      const response = await browser.runtime.sendMessage({
        type: "STOP_CLEANING", runId: currentState.runId
      });
      const latest = await browser.runtime.sendMessage({ type: "GET_CLEANING_STATE" });
      pendingStop = false;
      if (latest?.success) applyState(latest.state);
      if (!response?.success && latest?.state?.active) throw new Error(response.error);
    } catch (error) {
      pendingStop = false;
      updateUIFromState(currentState);
      progressText.textContent = "Could not confirm the stop request. Try Stop again or reopen the popup.";
    } finally {
      pendingStop = false;
    }
  });
});
