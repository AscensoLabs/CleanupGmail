// Paste this script into your own Google Apps Script project.
// Keep the existing web app URL by editing the current deployment to a new version.
function doGet(e) {
  if (!e || !e.parameter) {
    var count = getUnreadBatchCount();
    Logger.log("TEST SUCCESSFUL: Authorized! Found " + count + " unread threads.");
    return response({ status: "success", message: "Test successful!", unreadCount: count });
  }

  var action = e.parameter.action;
  if (action === "status") {
    return response({ status: "success", unreadCount: getUnreadBatchCount(), supportsFullCount: true });
  }

  if (action === "count") {
    return response(countUnreadThreads());
  }

  if (action === "clean") {
    var threads = GmailApp.search('is:unread', 0, 500);
    var processed = 0;
    for (var i = 0; i < threads.length; i += 100) {
      var chunk = threads.slice(i, i + 100);
      GmailApp.markThreadsRead(chunk);
      processed += chunk.length;
    }
    var remainingThreads = GmailApp.search('is:unread', 0, 500);
    return response({ status: "success", processed: processed, remaining: remainingThreads.length, hasMore: remainingThreads.length > 0 });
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
