browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_GMAIL_EMAIL") {
    let detectedEmail = null;
    const titleMatch = document.title.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    if (titleMatch) {
      detectedEmail = titleMatch[1].toLowerCase();
    } else {
      const accountBtn = document.querySelector('a[aria-label*="@"]');
      if (accountBtn) {
        const label = accountBtn.getAttribute('aria-label') || '';
        const domMatch = label.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (domMatch) detectedEmail = domMatch[1].toLowerCase();
      }
    }
    return Promise.resolve({ email: detectedEmail });
  }

  // Soft refresh (pulsing during active loop)
  if (message.type === "REFRESH_GMAIL") {
    const buttons = document.querySelectorAll('div[role="button"]');
    let clicked = false;
    
    for (const btn of buttons) {
      const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
      const tooltip = (btn.getAttribute('data-tooltip') || '').toLowerCase();
      
      if (aria === 'refresh' || tooltip === 'refresh') {
        btn.click();
        clicked = true;
        break;
      }
    }

    if (!clicked) {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'u',
        code: 'KeyU',
        keyCode: 85,
        which: 85,
        bubbles: true
      }));
    }
  }

  // Hard reload on Gmail tab (triggered when completion hits 100%)
  if (message.type === "RELOAD_PAGE") {
    window.location.reload();
  }
});