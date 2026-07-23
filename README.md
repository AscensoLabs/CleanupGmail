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

---

## Developer Setup (Building from Source)

If you'd like to inspect the code, modify the extension, or load it as a temporary add-on for testing:

1. **Clone the Repository**:
   ```bash
   git clone https://github.com/AscensoLabs/CleanupGmail.git