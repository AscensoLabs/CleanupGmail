let isCleaning = false;

// Handle messages from popup without dropping execution thread
browser.runtime.onMessage.addListener((message) => {
  if (message.type === "START_CLEANING") {
    runCleaningProcess(message);
  }
});

async function runCleaningProcess(message) {
  if (isCleaning) return;
  isCleaning = true;

  const { webAppUrl, initialCount, profileId, isGmailActive, tabId } = message;

  try {
    // 1. Fetch live unread count to establish accurate baseline
    let totalUnread = initialCount;
    try {
      const statusRes = await fetch(`${webAppUrl}?action=status`);
      const statusData = await statusRes.json();
      if (statusData.status === "success" && typeof statusData.unreadCount === "number") {
        totalUnread = statusData.unreadCount;
      }
    } catch (e) {
      console.warn("Using passed initial count:", e);
    }

    if (!totalUnread || totalUnread <= 0) totalUnread = 500; // Baseline fallback

    let totalProcessed = 0;
    let keepCleaning = true;
    let refreshInterval = null;

    // Save initial active state to local storage
    await browser.storage.local.set({
      cleaningState: {
        active: true,
        profileId: profileId,
        initialCount: totalUnread,
        remaining: totalUnread,
        progressPct: 0,
        finished: false,
        error: false
      }
    });

    // Start Gmail DOM refresh pulse if active on Gmail tab
    if (isGmailActive && tabId) {
      refreshInterval = setInterval(() => {
        browser.tabs.sendMessage(tabId, { type: "REFRESH_GMAIL" }).catch(() => {});
      }, 2000);
    }

    // 2. Execution Loop
    while (keepCleaning) {
      const res = await fetch(`${webAppUrl}?action=clean`);
      const data = await res.json();

      if (data.status !== "success") {
        throw new Error(data.message || "Failed batch execution");
      }

      const batchProcessed = typeof data.processed === "number" ? data.processed : 0;
      totalProcessed += batchProcessed;

      // Estimate remaining count
      const remaining = Math.max(0, totalUnread - totalProcessed);
      keepCleaning = data.hasMore && remaining > 0 && batchProcessed > 0;

      const progressPct = keepCleaning
        ? Math.min(99, Math.round((totalProcessed / totalUnread) * 100))
        : 100;

      // Broadcast progress state to popup
      await browser.storage.local.set({
        cleaningState: {
          active: keepCleaning,
          profileId: profileId,
          initialCount: totalUnread,
          remaining: keepCleaning ? remaining : 0,
          progressPct: progressPct,
          finished: !keepCleaning,
          error: false
        }
      });

      if (!keepCleaning) {
        if (refreshInterval) clearInterval(refreshInterval);
        if (isGmailActive && tabId) {
          setTimeout(() => {
            browser.tabs.sendMessage(tabId, { type: "REFRESH_GMAIL" }).catch(() => {});
          }, 1000);
        }
      }
    }
  } catch (err) {
    console.error("Cleaning error:", err);
    await browser.storage.local.set({
      cleaningState: {
        active: false,
        finished: false,
        error: true,
        errorMessage: err.message || "Network error"
      }
    });
  } finally {
    isCleaning = false;
  }
}