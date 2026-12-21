// Runs only in the selected tab's isolated world during a capture.
(() => {
  if (location.protocol !== 'https:' || !/(^|\.)smashkarts\.io$/.test(location.hostname)) return;
  globalThis.detachKartScope?.();
  const allowed = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft',
    'ArrowDown', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space']);
  const held = new Set();
  const controller = new AbortController();
  const listen = (name, handler) => window.addEventListener(name, handler,
    { capture: true, passive: true, signal: controller.signal });
  function emit(type, data) {
    chrome.runtime.sendMessage({ target: 'recorder', type, at: performance.timeOrigin + performance.now(), ...data })
      .catch(detach);
  }
  function release(code) {
    if (held.delete(code)) emit('key', { code, down: false });
  }
  function attach({ type }, sender, respond) {
    if (type === 'detach') { respond({}); return detach(); }
    if (type !== 'attach') return;
    listen('keydown', e => {
      if (!e.isTrusted || e.repeat || e.altKey || e.metaKey || e.ctrlKey || !allowed.has(e.code) || held.has(e.code)) return;
      const el = e.composedPath()[0];
      if (el.isContentEditable || el.closest?.('input,textarea,select,[role="textbox"]')) return;
      held.add(e.code);
      emit('key', { code: e.code, down: true });
    });
    listen('keyup', e => { if (e.isTrusted) release(e.code); });
    listen('blur', () => held.forEach(release));
    listen('pagehide', () => emit('stop'));
    respond({ ready: true });
  }
  function detach() {
    controller.abort();
    chrome.runtime.onMessage.removeListener(attach);
    delete globalThis.detachKartScope;
  }
  globalThis.detachKartScope = detach;
  chrome.runtime.onMessage.addListener(attach);
})();
