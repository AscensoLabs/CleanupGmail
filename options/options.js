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