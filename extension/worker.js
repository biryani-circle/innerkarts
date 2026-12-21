const send = (type, data = {}) => chrome.runtime.sendMessage({ target: 'recorder', type, ...data });
const context = async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
const review = (error = '') => chrome.tabs.create({ url: chrome.runtime.getURL('review.html') +
  (error ? '?error=' + encodeURIComponent(error) : '') });

async function indicator(text) {
  await chrome.action.setBadgeBackgroundColor({ color: '#d22e48' });
  await chrome.action.setBadgeText({ text });
  await chrome.action.setTitle({ title: text ? 'Kart Scope • Stop recording' : 'Kart Scope • Start recording' });
}

async function cleanup(tabId) {
  await chrome.tabs.sendMessage(tabId, { type: 'detach' }).catch(() => {});
  await indicator('');
  if (await context()) await chrome.offscreen.closeDocument();
}

let busy = false;
chrome.action.onClicked.addListener(async tab => {
  if (busy) return;
  busy = true;
  try {
    if (await context()) {
      const status = await send('status');
      if (status.active) {
        await send('stop');
        return;
      }
    }
    const url = new URL(tab.url);
    if (url.protocol !== 'https:' || !/(^|\.)smashkarts\.io$/.test(url.hostname)) {
      await review('Open smashkarts.io in Chrome, then click Kart Scope to start.');
      return;
    }
    if (!(await context())) await chrome.offscreen.createDocument({
      url: 'capture.html', reasons: ['USER_MEDIA'],
      justification: 'Record the selected game tab and estimate motion from video frames.'
    });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['inputs.js'] });
    const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const result = await send('start', { tabId: tab.id, id });
    if (result.error) throw new Error(result.error);
    const input = await chrome.tabs.sendMessage(tab.id, { type: 'attach' });
    if (!input?.ready) throw new Error('Focus the game and try again.');
    await indicator('REC');
  } catch (error) {
    await cleanup(tab.id);
    await review('Capture failed. ' + error.message);
  } finally {
    busy = false;
  }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== 'finished' || sender.url !== chrome.runtime.getURL('capture.html')) return;
  respond({});
  busy = true;
  cleanup(message.tabId).then(() => review(message.error)).finally(() => { busy = false; });
});

async function endIfRecording(tabId) {
  if (await context()) await send('stop', { tabId }).catch(() => {});
}
chrome.tabs.onRemoved.addListener(endIfRecording);
chrome.tabs.onUpdated.addListener((id, changes) => {
  if (changes.status === 'loading') endIfRecording(id);
});
