let isCleaning = false;

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "START_CLEANING") {
    handleStartCleaning(message)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true; 
  }
});

async function handleStartCleaning(message) {
  if (isCleaning) return { success: false, error: "Cleaning is already actively running." };

  const { webAppUrl, initialCount, profileId, isGmailActive, tabId } = message;
  let totalUnread = initialCount;

  try {
    const testRes = await fetch(`${webAppUrl}?action=status&t=${Date.now()}`, { cache: 'no-store' });
    const text = await testRes.text();
    const testData = JSON.parse(text);

    if (testData.status !== "success") throw new Error("Web App returned an error.");
    if (typeof testData.unreadCount === "number" && testData.unreadCount > 0) {
      totalUnread = testData.unreadCount;
    }
  } catch (err) {
    return { success: false, error: "Failed to communicate with Google Web App." };
  }

  if (!totalUnread || totalUnread <= 0) totalUnread = 500;

  runCleaningLoop({ webAppUrl, totalUnread, profileId, isGmailActive, tabId });
  return { success: true };
}

async function runCleaningLoop({ webAppUrl, totalUnread, profileId, isGmailActive, tabId }) {
  isCleaning = true;
  let totalProcessed = 0;
  let initialTarget = totalUnread > 0 ? totalUnread : 500;
  let keepCleaning = true;
  let refreshInterval = null;

  await browser.storage.local.set({
    cleaningState: {
      active: true,
      profileId: profileId,
      initialCount: initialTarget,
      remaining: initialTarget,
      processed: 0,
      progressPct: 0,
      finished: false,
      notified: false,
      error: false,
      lastUpdated: Date.now()
    }
  });

  if (isGmailActive && tabId) {
    refreshInterval = setInterval(() => {
      browser.tabs.sendMessage(tabId, { type: "REFRESH_GMAIL" }).catch(() => {});
    }, 2500);
  }

  try {
    while (keepCleaning && isCleaning) {
      const res = await fetch(`${webAppUrl}?action=clean&t=${Date.now()}`, { cache: 'no-store' });
      const data = await res.json();

      if (data.status !== "success") throw new Error(data.message || "Batch operation failed.");

      const batchProcessed = typeof data.processed === "number" ? data.processed : 0;
      
      if (batchProcessed === 0 || data.hasMore === false) {
        keepCleaning = false;
      } else {
        totalProcessed += batchProcessed;
      }

      if (totalProcessed > initialTarget) {
        initialTarget = totalProcessed + (data.hasMore ? 500 : 0);
      }

      let remaining = keepCleaning ? Math.max(0, initialTarget - totalProcessed) : 0;
      let progressPct = keepCleaning ? Math.min(99, Math.round((totalProcessed / initialTarget) * 100)) : 100;

      await browser.storage.local.set({
        cleaningState: {
          active: keepCleaning,
          profileId: profileId,
          initialCount: initialTarget,
          remaining: remaining,
          processed: keepCleaning ? totalProcessed : initialTarget,
          progressPct: progressPct,
          finished: !keepCleaning,
          notified: false, // Will be set to true by popup once seen
          error: false,
          lastUpdated: Date.now()
        }
      });

      if (keepCleaning) {
        await new Promise(resolve => setTimeout(resolve, 1500));
      } else {
        if (refreshInterval) clearInterval(refreshInterval);
        
        // COMPLETION: Dispatch a Hard Reload to the Gmail tab
        if (isGmailActive && tabId) {
          setTimeout(() => browser.tabs.sendMessage(tabId, { type: "RELOAD_PAGE" }).catch(() => {}), 1000);
        }
      }
    }
  } catch (err) {
    if (refreshInterval) clearInterval(refreshInterval);
    await browser.storage.local.set({
      cleaningState: { active: false, finished: false, error: true, errorMessage: "Network error occurred." }
    });
  } finally {
    isCleaning = false;
  }
}