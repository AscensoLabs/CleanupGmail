# CleanupGmail

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![Firefox Add-on](https://img.shields.io/badge/Firefox-Addon-FF7139?logo=firefox-browser&logoColor=white)](#)<!-- Pending Approval -->

> Sick of guessing if Gmail's bulk-read tool actually worked? Take back your inbox! Mark thousands of emails as read with a 1-click button and live progress bar. 100% private, zero telemetry, and powered by your own Google Script.

## The Problem
Marking thousands of emails as read in the default Gmail interface is surprisingly complicated. You have to navigate hidden menus to select all conversations, and when you finally click the button, there is almost no visual feedback. You are left staring at the screen, wondering if the action actually worked or if it is just stuck loading in the background.

## The Smart Solution
**CleanupGmail** takes the confusion out of the process. Instead of wrestling with Gmail's interface, you click a single button in the extension. It offloads the heavy lifting directly to Google's own cloud network, giving you a **real-time progress bar** so you know exactly how many emails are being processed at any given moment.

## Privacy First, Zero Telemetry
Your inbox is highly personal, and you shouldn't have to hand over access to a third-party server just to clean it up. Because this extension is built on a strict privacy-first architecture, there are:
- **No intermediary servers**
- **No analytics**
- **Absolutely zero telemetry**

It is fully open-source (**GPLv3**), completely transparent, and 100% controlled by you. 

## Key Features
- **One-Click Bulk Clear:** Instantly wipe out 99,999+ unread counts and silence those push notifications for good.
- **Stop a Running Cleanup:** Cancel further batches without undoing already-read emails, even after reopening the popup.
- **Real-Time Feedback:** Watch the progress bar update live as the cloud processes your emails. No more wondering if it actually worked!
- **Multi-Account Support:** Seamlessly switch between Personal, Work, or side-hustle Gmail profiles. 
- **Cross-Device Sync:** Native Firefox Sync securely backs up your profiles so they are ready on all your devices.

---

## Installation & One-Time Setup

Because we refuse to use third-party servers to process your private data, this add-on requires a brief, 2-minute initial setup. You will deploy a small, open-source backend script to your own Google Account. You only have to do this once per email address.

### Step 1: Install the Extension
Install the **CleanupGmail** extension from the official [Firefox Add-ons store](#).

### Step 2: Deploy Your Private Backend Engine
1. Open the extension popup and click **Copy Script to Clipboard**.
2. Go to [script.google.com](https://script.google.com/) and create a **New Project**.
3. Paste the copied script into the editor and click **Save**.
4. Click **Deploy > New deployment** and select **Web App** as the type.
5. Configure the deployment:
   - **Description**: Cleanup Gmail
   - **Execute as**: Me
   - **Who has access**: Anyone
6. Click **Deploy** and follow the prompts to **Authorize access** *(Review permissions > select your account > click Advanced > Go to project)*.
7. Copy the generated **Web App URL**.

> **Firefox Users Note:** If the Google authorization pop-up fails or hangs during Step 6, temporarily turn off **Enhanced Tracking Protection (ETP)** (the shield icon in the URL bar), or perform the deployment step in Chrome/Edge. You can turn ETP back on immediately after!

### Step 3: Link to the Extension
1. Open the CleanupGmail extension popup again.
2. Enter a label for your account (e.g., "Work Email").
3. Paste the **Web App URL** you just generated.
4. Click **Verify & Save Profile**. 

You're done! You can now clear thousands of unread emails with a single click.

### Stop an active cleanup

Open the extension popup on the Firefox installation that started the cleanup and click **Stop cleaning**. The button shows a countdown of up to five seconds while waiting for the current Google Apps Script response. If Google still has not replied, the extension stops waiting locally, returns to **Stopped locally**, and clearly marks the last batch as unconfirmed. A request already sent to Google may still mark up to 100 unread threads (or 500 with a legacy script) as read; stopping prevents any further cleanup requests. The newest script also records a cancellation flag on the server and checks it before each chunk. Already-read threads stay read, and the extension reports how many threads were confirmed processed. Once stopped, you can start a new cleanup if desired. If the last batch was unconfirmed, check Gmail first; the server may still be processing it.

Existing Apps Script deployments work with local Stop and estimated time for the next batch. For 100-thread progress updates and server-side cancellation, update your existing Apps Script deployment below. If the browser is closed or the last request fails, check Gmail before starting again, since Google may still finish processing that request.

### Estimated time remaining

The extension measures the time spent cleaning and uses confirmed processed threads and the estimated remaining thread count to calculate time remaining. Older Apps Script deployments report at most 500 unread threads. For those deployments, the extension estimates the next 500 threads until the remaining count drops below 500; it does not invent a full-inbox total.

For an estimated total and estimated overall time, update your Apps Script once: copy the new backend script from the extension or [scripts/backend-script.js](scripts/backend-script.js), paste it into the existing Apps Script project, save, select Deploy > Manage deployments > Edit, choose a new version, and deploy. Keep the existing Web App URL and permissions. The new read-only count action pages through unread threads before the first cleanup batch, with a 15-second/100,000-thread scan limit. The updated backend creates one opaque run ID and stores the latest confirmed thread count and cancellation flag in your Apps Script project's own script properties. Each request marks at most 100 threads, updates the cumulative count, and checks the run-specific cancellation flag before touching Gmail. No message contents are kept. The existing 500-thread endpoint remains compatible with older extensions. If a browser closes mid-run, a stale run reservation expires; an in-flight request can still finish. If the count is incomplete, unavailable, or too slow, the extension falls back to the next-batch estimate. A changing inbox means progress and time are approximate even with the new script.

---

## Developer Setup (Building from Source)

If you'd like to inspect the code, modify the extension, or load it as a temporary add-on for testing:

1. **Clone the Repository**:
   ```bash
   git clone https://github.com/AscensoLabs/CleanupGmail.git
   ```

### Automated tests

With Node.js 20 or later, run `node --test tests/*.test.cjs`. Tests simulate the extension and Google responses; they do not access a Gmail account.
