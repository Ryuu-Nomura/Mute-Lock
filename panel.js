'use strict';
const buttons = [...document.querySelectorAll('button')];
const statusLine = document.querySelector('[role=status]');
async function update(next = null) {
  for (const button of buttons) button.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [response] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: mode => window[Symbol.for('mute-lock.panel.v1')]?.(mode),
      args: [next]
    });
    const mode = response?.result;
    if (!['auto','strict','off'].includes(mode)) throw Error('Unavailable');
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
      button.disabled = false;
    }
    statusLine.textContent = 'Applies to this site in the current tab.';
  } catch {
    statusLine.textContent = 'Open a regular web page, check site access and reload the page.';
    for (const button of buttons) button.removeAttribute('aria-pressed');
  }
}
for (const button of buttons) button.onclick = () => update(button.dataset.mode);
update();
