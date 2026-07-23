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
  let localNotified = false;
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
    const code = `function doGet(e) {
  if (!e || !e.parameter) {
    var count = getUnreadBatchCount();
    Logger.log("TEST SUCCESSFUL: Authorized! Found " + count + " unread emails.");
    return response({ status: "success", message: "Test successful!", unreadCount: count });
  }

  var action = e.parameter.action;

  if (action === "status") {
    return response({ status: "success", unreadCount: getUnreadBatchCount() });
  }

  if (action === "clean") {
    var threads = GmailApp.search('is:unread', 0, 500);
    var processed = 0;
    if (threads.length > 0) {
      for (var i = 0; i < threads.length; i += 100) {
        var chunk = threads.slice(i, i + 100);
        GmailApp.markThreadsRead(chunk);
        processed += chunk.length;
      }
    }
    var remainingThreads = GmailApp.search('is:unread', 0, 500);
    return response({ status: "success", processed: processed, remaining: remainingThreads.length, hasMore: remainingThreads.length > 0 });
  }

  return response({ status: "error", message: "Invalid action" });
}

function safeTestRun() {
  var count = getUnreadBatchCount();
  Logger.log("SUCCESS: Authorized! Unread threads: " + count);
}

function getUnreadBatchCount() {
  return GmailApp.search('is:unread', 0, 500).length;
}

function response(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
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
    activeWebUrl = profile.url;
    activeUrlInput.value = profile.url;
    fetchStatus();
  }

  profileSelect.addEventListener("change", async (e) => {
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

  async function fetchStatus(isPolling = false) {
    if (!activeWebUrl) return;

    const currentStorage = await browser.storage.local.get("cleaningState");
    const isActivelyCleaning = currentStorage.cleaningState && currentStorage.cleaningState.active;

    if (!isActivelyCleaning && !isPolling) {
      unreadCountEl.textContent = "Checking...";
    }

    try {
      const res = await fetch(`${activeWebUrl}?action=status&t=${Date.now()}`, { cache: 'no-store' });
      const data = await res.json();
      
      if (data.status === "success") {
        currentUnreadCount = typeof data.unreadCount === "number" ? data.unreadCount : 0;
        
        if (isActivelyCleaning) {
          let state = currentStorage.cleaningState;
          let initial = state.initialCount || currentUnreadCount;
          if (currentUnreadCount > initial) initial = currentUnreadCount;
          
          let actualProcessed = initial - currentUnreadCount;
          let keepCleaning = currentUnreadCount > 0;
          let progressPct = keepCleaning ? Math.min(99, Math.round((actualProcessed / initial) * 100)) : 100;

          const updatedState = {
            ...state,
            initialCount: initial,
            remaining: currentUnreadCount,
            processed: actualProcessed,
            progressPct: progressPct,
            active: keepCleaning,
            finished: !keepCleaning,
            lastUpdated: Date.now()
          };

          await browser.storage.local.set({ cleaningState: updatedState });
        } else {
          if (currentUnreadCount > 0 && currentStorage.cleaningState && currentStorage.cleaningState.finished) {
             await browser.storage.local.remove("cleaningState");
          }

          unreadCountEl.textContent = currentUnreadCount.toLocaleString();
          unregisteredNotice.classList.add("hidden");
          createProfileLink.classList.remove("hidden");
          
          if (currentUnreadCount === 0) {
            startBtn.classList.add("hidden");
          } else {
            startBtn.classList.remove("hidden");
            startBtn.disabled = false;
            startBtn.textContent = "Mark all emails as read";
            successNotification.classList.add("hidden");
          }
        }
      } else {
        throw new Error("Invalid response");
      }
    } catch (err) {
      if (!isActivelyCleaning && !isPolling) {
        unreadCountEl.textContent = "Error";
        unregisteredText.textContent = "Unable to retrieve information from Google. Your current session is not logged into the Google account you have specified, or the Web App URL may be invalid.";
        createProfileLink.classList.add("hidden");
        unregisteredNotice.classList.remove("hidden");
        startBtn.classList.add("hidden");
      }
    }
  }

  // Sync UI state from background worker (always pulled from local storage)
  updateUIFromState(localData.cleaningState);
  browser.storage.onChanged.addListener((changes, area) => {
    // React to Background Job changes (Local Storage)
    if (area === "local" && changes.cleaningState) {
      updateUIFromState(changes.cleaningState.newValue);
    }
  });

  function updateUIFromState(state) {
    if (!state) {
      adjustPolling(false);
      successNotification.classList.add("hidden");
      progressContainer.classList.add("hidden");
      editProfileBtn.disabled = false;
      return;
    }
    
    adjustPolling(state.active);
    
    if (state.active && state.lastUpdated && (Date.now() - state.lastUpdated > 45000)) {
      browser.storage.local.remove("cleaningState");
      startBtn.classList.remove("hidden");
      startBtn.disabled = false;
      startBtn.textContent = "Mark all emails as read";
      profileSelect.disabled = false;
      editProfileBtn.disabled = false;
      progressContainer.classList.add("hidden");
      unregisteredText.textContent = "Previous cleaning operation timed out. Please try again.";
      createProfileLink.classList.add("hidden");
      unregisteredNotice.classList.remove("hidden");
      return;
    }

    if (state.active) {
      startBtn.classList.remove("hidden");
      startBtn.disabled = true;
      startBtn.textContent = "";
      const processingSpan = document.createElement("span");
      processingSpan.className = "processing-text";
      processingSpan.textContent = "Processing...";
      startBtn.appendChild(processingSpan);

      profileSelect.disabled = true;
      editProfileBtn.disabled = true;
      successNotification.classList.add("hidden");
      progressContainer.classList.remove("hidden");
      
      const pct = typeof state.progressPct === "number" ? state.progressPct : 0;
      const processed = typeof state.processed === "number" ? state.processed : 0;
      const initial = typeof state.initialCount === "number" ? state.initialCount : 0;
      const remaining = typeof state.remaining === "number" ? state.remaining : 0;

      progressFill.style.width = pct + "%";
      progressText.textContent = `${pct}% complete (${processed.toLocaleString()} of ${initial.toLocaleString()} marked as read)...`;
      unreadCountEl.textContent = remaining.toLocaleString();

    } else if (state.finished) {
      startBtn.classList.add("hidden");
      startBtn.textContent = "Mark all emails as read";
      profileSelect.disabled = false;
      editProfileBtn.disabled = false;
      progressContainer.classList.add("hidden");
      unreadCountEl.textContent = "0";

      if (state.notified && !localNotified) {
         successNotification.classList.add("hidden");
      } else {
         successNotification.classList.remove("hidden");
         if (!state.notified) {
            localNotified = true; 
            browser.storage.local.set({ cleaningState: { ...state, notified: true } });
         }
      }

    } else if (state.error) {
      startBtn.classList.remove("hidden");
      startBtn.disabled = false;
      startBtn.textContent = "Mark all emails as read";
      profileSelect.disabled = false;
      editProfileBtn.disabled = false;
      progressContainer.classList.add("hidden");
      successNotification.classList.add("hidden");
      unregisteredText.textContent = state.errorMessage || "Unable to process emails. Please check your Web App URL.";
      createProfileLink.classList.add("hidden");
      unregisteredNotice.classList.remove("hidden");
    }
  }

  startBtn.addEventListener("click", async () => {
    if (!activeWebUrl || startBtn.disabled) return;
    if (isEditMode) exitEditMode();

    startBtn.disabled = true;
    startBtn.textContent = "";
    const processingSpan = document.createElement("span");
    processingSpan.className = "processing-text";
    processingSpan.textContent = "Processing...";
    startBtn.appendChild(processingSpan);

    profileSelect.disabled = true;
    editProfileBtn.disabled = true;
    successNotification.classList.add("hidden");
    progressContainer.classList.remove("hidden");
    progressFill.style.width = "0%";
    progressText.textContent = "Connecting to Google Cloud...";

    try {
      const response = await browser.runtime.sendMessage({
        type: "START_CLEANING",
        webAppUrl: activeWebUrl,
        initialCount: currentUnreadCount,
        profileId: profileSelect.value,
        isGmailActive: isGmailActive,
        tabId: activeTab ? activeTab.id : null
      });

      if (response && !response.success) {
        startBtn.classList.remove("hidden");
        startBtn.disabled = false;
        startBtn.textContent = "Mark all emails as read";
        profileSelect.disabled = false;
        editProfileBtn.disabled = false;
        progressContainer.classList.add("hidden");
        unregisteredText.textContent = response.error || "Unable to start cleaning process.";
        createProfileLink.classList.add("hidden");
        unregisteredNotice.classList.remove("hidden");
      }
    } catch (e) {
      startBtn.classList.remove("hidden");
      startBtn.disabled = false;
      startBtn.textContent = "Mark all emails as read";
      profileSelect.disabled = false;
      editProfileBtn.disabled = false;
      progressContainer.classList.add("hidden");
      unregisteredText.textContent = "Error communicating with extension background worker.";
      createProfileLink.classList.add("hidden");
      unregisteredNotice.classList.remove("hidden");
    }
  });
});