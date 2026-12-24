(() => {
  'use strict';
  const key = Symbol.for('mute-lock.pip.v2');
  if (window[key]) return;
  let mirror = null;

  function stop(item = mirror, close = true) {
    if (!item || mirror !== item) return;
    mirror = null;
    try {
      item.win.cancelAnimationFrame(item.raf);
      if (item.host) item.host.remove();
      else if (close && !item.win.closed) item.win.close();
    } catch { /* The user closed or navigated the pop-out. */ }
  }
  function state(m) {
    if (mirror && (!mirror.video.isConnected || mirror.win.closed || !mirror.canvas.isConnected)) stop();
    if (m?.localName !== 'video') return null;
    return document.pictureInPictureElement === m || mirror?.video === m;
  }

  // Firefox versions without the standard PiP API can display a live mirror.
  // Never move the original player, read pixels or start another audio source.
  function show(video, separate) {
    let win, host;
    try {
      const height = Math.round(Math.min(640, Math.max(200, 420 * video.videoHeight / video.videoWidth)));
      win = separate ? window.open('', '_blank', 'popup,width=420,height=' + height) : window;
      if (!win || win.closed) return false;
      const doc = win.document;
      const canvas = doc.createElement('canvas');
      canvas.setAttribute('aria-label', 'Live video from the current tab');
      canvas.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;background:#000';
      const ctx = canvas.getContext('2d', {alpha:false});
      if (!ctx) throw Error('Canvas unavailable');
      if (separate) {
        win.opener = null;
        doc.title = 'Mute Lock — Mini-player';
        doc.body.style.cssText = 'margin:0;height:100vh;background:#000;overflow:hidden';
        doc.body.append(canvas);
      } else {
        host = document.createElement('div');
        host.style.cssText = 'all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;' +
          'width:min(380px,92vw);height:min(' + height + 'px,60vh);background:#10171c;' +
          'border-radius:8px;overflow:hidden;box-shadow:0 3px 22px #0009';
        const box = host.attachShadow({mode:'closed'});
        box.append(canvas);
        const controls = doc.createElement('div');
        controls.style.cssText = 'position:absolute;top:6px;right:6px;display:flex;gap:5px';
        const button = (label, click) => {
          const b = doc.createElement('button');
          b.type = 'button';
          b.textContent = label;
          b.style.cssText = 'font:600 12px system-ui;padding:5px 9px;border:1px solid #89979c;' +
            'border-radius:5px;background:#10171ce6;color:white;cursor:pointer';
          b.onclick = click;
          controls.append(b);
        };
        button('Pop out', e => {
          if (!show(video, true)) e.currentTarget.textContent = 'Allow pop-ups and retry';
        });
        button('Close', () => stop());
        box.append(controls);
        (document.fullscreenElement || document.documentElement).append(host);
      }

      let lastTime = -1, width, heightPx;
      function paint() {
        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
        if (width !== video.videoWidth || heightPx !== video.videoHeight) {
          width = video.videoWidth;
          heightPx = video.videoHeight;
          const scale = Math.min(1, 1280 / width, 900 / heightPx);
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(heightPx * scale));
        } else if (lastTime === video.currentTime) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        lastTime = video.currentTime;
      }
      paint();
      const item = {video, win, host, canvas};
      function frame() {
        if (mirror !== item) return;
        if (!video.isConnected || !canvas.isConnected || win.closed ||
            document.pictureInPictureElement === video) return stop(item);
        try {
          paint();
          item.raf = win.requestAnimationFrame(frame);
        } catch { stop(item); }
      }
      if (separate) win.addEventListener('pagehide', () => stop(item, false), {once:true});
      item.raf = win.requestAnimationFrame(frame);
      stop();
      mirror = item;
      return true;
    } catch {
      host?.remove();
      if (separate && win && win !== window) try { win.close(); } catch {}
      return false;
    }
  }

  async function toggle(m, enter) {
    if (m?.localName !== 'video') return 'Select a video first.';
    if (!enter) {
      if (mirror?.video === m) stop();
      if (document.pictureInPictureElement === m) {
        try { await document.exitPictureInPicture(); }
        catch { return 'Close the picture-in-picture window directly.'; }
      }
      return true;
    }
    if (state(m)) return true;
    if (!m.isConnected || !m.videoWidth || m.readyState < 2) return 'Start the video and try PiP again.';
    if (document.pictureInPictureEnabled !== false && !m.disablePictureInPicture &&
        typeof m.requestPictureInPicture === 'function') {
      try { await m.requestPictureInPicture(); stop(); return true; }
      catch { /* A toolbar click may not transfer activation to the page. */ }
    }
    if (!m.isConnected || m.mediaKeys || m.disablePictureInPicture)
      return 'Try the browser’s own picture-in-picture control.';
    return show(m, true) || show(m, false) || 'Use the browser’s picture-in-picture control.';
  }

  window.addEventListener('pagehide', () => stop());
  Object.defineProperty(window, key, {value: Object.freeze({state, toggle})});
})();
