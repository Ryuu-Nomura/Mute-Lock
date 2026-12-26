(() => {
  'use strict';
  const key = Symbol.for('mute-lock.installed.v1');
  const mediaKey = Symbol.for('mute-lock.media.v1');
  const targetKey = Symbol.for('mute-lock.target.v2');
  const attached = !!window[key];
  if (!window.HTMLMediaElement || window[targetKey]) return;

  // Use 'strict' here to start in strict mode everywhere. See the notes about previews.
  const DEFAULT_MODE = 'auto';
  const FALLBACK_VOLUME = 0.25;
  const host = location.hostname;
  const twitch = /(^|\.)twitch\.tv$/.test(host);
  const youtube = /(^|\.)youtube(?:-nocookie)?\.com$/.test(host);
  const facebook = /(^|\.)facebook\.com$/.test(host);
  const dedicated = twitch || youtube;
  const storageKey = 'mute-lock:tab:v1';
  const mediaSelector = 'video,audio';
  const playerSelector = [
    '#movie_player', '.html5-video-player', 'ytm-player', '#player-container-id',
    '[data-a-target="video-player"]', '[data-a-target="video-player-container"]',
    '[data-test-selector="video-player__video-container"]', '.video-player'
  ].join(',');
  const previewSelector = [
    '[hidden]', '[inert]', 'ytd-video-preview', '#video-preview', '#inline-preview-player',
    'ytd-moving-thumbnail-renderer', 'ytd-rich-item-renderer', '.ytp-inline-preview-ui',
    '[data-a-target*="preview" i]', '.preview-card', '.tw-tower'
  ].join(',');

  const controls = [
    '.ytp-mute-button', '.ytp-volume-panel', '.ytp-volume-slider',
    '[data-a-target="player-mute-unmute-button"]', '[data-a-target="player-volume-slider"]',
    '[data-a-target="player-volume-slider-container"]', 'button[aria-label^="mute" i]',
    'button[aria-label^="unmute" i]', '[role="slider"][aria-label*="volume" i]',
    'input[type="range"][aria-label*="volume" i]'
  ].join(',');

  const proto = HTMLMediaElement.prototype;
  const native = Object.getOwnPropertyDescriptors(proto);
  const local = new WeakMap();
  const panelMutes = new WeakMap();
  const attributeChanges = new WeakMap();
  const shared = { level: 0, manual: false };
  let mode = DEFAULT_MODE;
  let primary = null;
  let heldMute = false;
  let gesture = null;
  let notice;
  let lastSaved = '';

  // Each popup action asks for a fresh target. Tabs from previous builds
  // can share this selector without installing the mute hooks a second time.
  function target() {
    if (dedicated) {
      const m = selectPlayer();
      if (!attached && mode !== 'off' && m !== primary) refresh();
      return m;
    }
    const all = Array.from(document.querySelectorAll(mediaSelector)).filter(el =>
      el.isConnected && !liveStream(el) && !el.closest(previewSelector));
    if (!facebook) return genericTarget(all);
    return facebookTarget(all);
  }

  function genericTarget(all) {
    const active = all.filter(el => !el.paused && !el.ended);
    const playing = active.filter(el =>
      !el.muted || local.has(el) || panelMutes.has(el) || el.controls);
    if (playing.length) return playing.length === 1 ? playing[0] : null;
    // Only the original controller knows about a deliberate popup mute on
    // players with custom controls. Don't mistake that player for a preview.
    if (attached && active.length === 1 && window[mediaKey]?.('state') != null) return active[0];
    const last = window[Symbol.for('mute-lock.transport.v2')]?.lastPaused?.();
    if (last && last.paused && all.includes(last)) return last;
    // An externally paused player can be resumed too. Ignore unloaded
    // placeholders, silent autoplay previews, calls and ambiguous choices.
    const paused = all.filter(el => (el.paused || el.ended) &&
      (el.readyState >= 1 || el.currentSrc) && (el.controls || !el.muted || el.played?.length));
    return paused.length === 1 ? paused[0] : null;
  }
  // Only called on popup reads/actions, never on a feed mutation or timer.
  function facebookTarget(all) {
    const old = genericTarget(all);
    const videos = all.filter(m => m.localName === 'video');
    const active = videos.filter(m => !m.paused && !m.ended);
    const pip = window[Symbol.for('mute-lock.pip.v2')];
    const floating = videos.find(m => pip?.state(m));
    if (floating) return floating;
    if (!videos.length || all.some(m => m.localName === 'audio' && !m.paused && !m.ended && !m.muted))
      return old;
    const visible = [];
    for (const m of videos) {
      if (m.closest('[aria-hidden="true"]') || m.error ||
          (m.paused && !m.readyState && !m.currentSrc) ||
          m.checkVisibility?.({opacityProperty:true, visibilityProperty:true}) === false) continue;
      const r = m.getBoundingClientRect();
      const w = Math.min(innerWidth,r.right) - Math.max(0,r.left);
      const h = Math.min(innerHeight,r.bottom) - Math.max(0,r.top);
      if (w < 96 || h < 54) continue;
      // Avoid picking an underlying feed item when a reel is open over it.
      const modal = m.closest('[role="dialog"],dialog[open]');
      visible.push({m,area:w*h,front:!!modal || !!document.fullscreenElement?.contains(m)});
    }
    let pool = visible.some(v=>v.front) ? visible.filter(v=>v.front) : visible;
    const playing = pool.filter(v=>active.includes(v.m));
    if (playing.length) pool = playing;
    pool.sort((a,b)=>b.area-a.area);
    if (!pool.length) return old?.localName === 'audio' || document.hidden ? old : null;
    if (pool.length > 1 && pool[0].area < 2*pool[1].area)
      return pool.some(v=>v.m===old) ? old : null;
    return pool[0].m;
  }

  Object.defineProperty(window, targetKey, {value:target});
  if (attached) return;
  Object.defineProperty(window, key, { value: true });

  // Only the selected YouTube/Twitch player shares settings across player swaps.
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey));
    if (['off', 'auto', 'strict'].includes(saved?.mode)) mode = saved.mode;
    if (dedicated && saved) {
      if (Number.isFinite(saved.level) && saved.level > 0 && saved.level <= 1)
        shared.level = saved.level;
      shared.manual = mode === 'auto' && saved.manual === true;
      if (saved.panelMute === true) shared.panelMute = true;
    }
  } catch { /* Blocked or unavailable storage. Use memory for this document. */ }

  function save() {
    const data = JSON.stringify(dedicated ? { mode, ...shared } : { mode });
    if (data === lastSaved) return;
    lastSaved = data;
    try { sessionStorage.setItem(storageKey, data); } catch { /* optional */ }
  }

  function liveStream(m) {
    return !!m.srcObject && typeof MediaStream !== 'undefined' && m.srcObject instanceof MediaStream;
  }

  function candidate(m) {
    if (liveStream(m) || m.localName !== 'video' || !m.isConnected || m.closest(previewSelector)) return false;
    if (youtube) {
      const reel = m.closest('ytd-reel-video-renderer,ytm-reel-item-renderer');
      if (reel) return reel.getAttribute('aria-hidden') !== 'true' &&
        (reel.hasAttribute('is-active') || reel.getAttribute('aria-hidden') === 'false');
      return !!m.closest(playerSelector) || m.classList.contains('html5-main-video') ||
        /^\/(watch|embed|live|clip)(\/|$)/.test(location.pathname);
    }
    // Twitch may replace the video or keep it and change the source during a raid.
    if (m.closest(playerSelector)) return true;
    return host === 'player.twitch.tv' || host === 'clips.twitch.tv' ||
      !/^\/(?:$|directory(?:\/|$)|search(?:\/|$)|downloads(?:\/|$))/.test(location.pathname);
  }

  // Only watch CSS changes on the relevant ancestors while players overlap.
  const overlap = new MutationObserver(() => refresh());
  function selectPlayer() {
    if (!attached) overlap.disconnect();
    const players = Array.from(document.querySelectorAll('video')).filter(candidate);
    if (players.length < 2) return players[0] || null;
    // Prefer the visible, recognized player, then playback, with a stable tie.
    function score(m) {
      for (let el = m; !attached && el && el !== document.body; el = el.parentElement)
        overlap.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
      const rect = m.getBoundingClientRect();
      const visible = rect.width && rect.height &&
        (m.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ??
         getComputedStyle(m).visibility !== 'hidden');
      const known = youtube
        ? m.closest('#movie_player,ytm-player,ytd-reel-video-renderer') || m.classList.contains('html5-main-video')
        : m.closest(playerSelector);
      return (document.pictureInPictureElement === m ? 32 : 0) +
        (visible ? 16 : 0) + (known ? 8 : 0) + (!m.paused && !m.ended ? 4 : 0) +
        (m === primary ? 1 : 0);
    }
    const scores = players.map(score);
    return players[scores.indexOf(Math.max(...scores))];
  }

  function userAction(m) {
    return mode === 'auto' && gesture?.target === m && performance.now() <= gesture.until;
  }

  function profile(m) {
    if (mode === 'off') return null;
    if (dedicated) {
      if (!candidate(m)) return null;
      if (primary !== m && (!primary || !candidate(primary))) refresh();
      return m === primary ? shared : null;
    }
    // Leave initially silent autoplay and local call previews alone on other sites.
    if (liveStream(m))
      return null;
    if (!m.isConnected && !m.currentSrc && !m.src && m.paused) return null;
    if (!local.has(m) && (mode === 'strict' || panelMutes.has(m) || (!m.paused && !m.muted && m.volume > 0)))
      local.set(m, { level: m.muted && m.volume === 1 ? 0 : m.volume, manual: false });
    return local.get(m);
  }

  function write(m, prop, value) {
    if (m[prop] === value) return;
    try { native[prop].set.call(m, value); } catch { /* read-only on some devices */ }
  }

  function clearDefaultMute(m) {
    if (!m.defaultMuted) return;
    // A page observer can keep re-adding this attribute. Bound DOM churn even
    // then. The live muted property remains protected independently.
    const now = performance.now();
    let recent = attributeChanges.get(m);
    if (!recent || now - recent.start > 1000) {
      recent = { start: now, count: 0 };
      attributeChanges.set(m, recent);
    }
    if (++recent.count <= 3) write(m, 'defaultMuted', false);
  }

  function sync(m, state, fresh = false, blocked = false) {
    if (!state || mode === 'off') return;
    const silent = m.muted || m.volume === 0;
    const intentional = userAction(m);
    // A zero chosen in the extension is deliberate even in Strict. Use
    // the native mute to keep the player's last non-zero volume intact.
    if (state.panelMute || panelMutes.has(m)) {
      if (!intentional || silent) {
        write(m, 'muted', true);
        return;
      }
      panelMutes.delete(m);
      delete state.panelMute;
    }
    if (intentional) {
      if (m === primary) heldMute = false;
      if (silent !== state.manual) gesture = null;
      state.manual = silent;
    } else if (state.manual && mode === 'auto') {
      // Keep an explicit mute through a raid, including a new, initially loud node.
      if (!silent || fresh) write(m, 'muted', true);
      if (fresh && (m.volume === 0 || m.volume === 1))
        write(m, 'volume', state.level || FALLBACK_VOLUME);
      return;
    } else {
      state.manual = false;
      if (m === primary && (silent || blocked)) heldMute = true;
      // Restore the level before unmuting. Never raise an existing positive level.
      if (m.volume === 0) write(m, 'volume', state.level || FALLBACK_VOLUME);
      else if ((fresh || silent || blocked) && m.volume === 1) {
        if (state.level) write(m, 'volume', state.level);
        else if (silent || blocked) write(m, 'volume', FALLBACK_VOLUME);
      }
      clearDefaultMute(m);
      if (m.muted) write(m, 'muted', false);
    }
    if (m.volume > 0 && (m.volume < 1 || !m.paused || intentional)) state.level = m.volume;
    if (state === shared) save();
  }

  function refresh() {
    if (mode === 'off') return;
    if (dedicated) {
      const next = selectPlayer();
      const fresh = next !== primary;
      // Release a suppressed mute on the outgoing stream before enabling the
      // incoming one. Never mute an unrelated player just because it lost focus.
      if (fresh && next && primary && heldMute && !primary.paused) write(primary, 'muted', true);
      if (fresh) heldMute = false;
      primary = next;
      if (primary) sync(primary, shared, fresh);
    } else {
      for (const m of document.querySelectorAll(mediaSelector)) sync(m, profile(m));
    }
  }

  // A synchronous guard covers normal player writes. Keep native getters, descriptor
  // flags, type conversion and errors. Events below also handle saved native setters.
  for (const prop of ['muted', 'defaultMuted', 'volume']) {
    const original = native[prop];
    if (!original?.configurable || !original.set) continue;
    try {
      Object.defineProperty(proto, prop, {
        ...original,
        set(value) {
          if (mode === 'off' || !(this instanceof HTMLMediaElement))
            return original.set.call(this, value);
          const state = profile(this);
          if (!state) return original.set.call(this, value);
          const silences = prop === 'volume'
            ? value === 0 || value === false || value === null ||
              (typeof value === 'string' && Number(value) === 0)
            : !!value;
          if (silences && !userAction(this) && !(mode === 'auto' && state.manual)) {
            sync(this, state, false, prop !== 'defaultMuted');
            return;
          }
          if (this === primary && prop === 'muted' && !value) heldMute = false;
          original.set.call(this, value);
          sync(this, state);
        }
      });
    } catch { /* Use event-based recovery if another script locked this property. */ }
  }

  function mediaEvent(event) {
    const m = event.target;
    if (!(m instanceof HTMLMediaElement)) return;
    if (dedicated && event.type !== 'volumechange') refresh();
    else sync(m, profile(m));
  }
  for (const name of ['play', 'playing', 'loadedmetadata', 'volumechange', 'pause', 'emptied'])
    document.addEventListener(name, mediaEvent, true);

  // Look only for media changes. Twitch chat can produce many unrelated mutations.
  const observer = new MutationObserver(records => {
    if (mode === 'off') return;
    if (dedicated && primary && !primary.isConnected) return refresh();
    for (const r of records) {
      if (r.type === 'attributes') {
        if (r.attributeName === 'muted' && r.target instanceof HTMLMediaElement)
          sync(r.target, profile(r.target));
        else if (dedicated && (r.target.matches('video') || r.target.querySelector('video')))
          return refresh();
      } else if (dedicated || mode === 'strict') {
        if (dedicated && r.removedNodes.length && primary && !candidate(primary)) return refresh();
        for (const node of r.addedNodes) {
          if (node.nodeType === 1 && (node.matches(mediaSelector) || node.querySelector(mediaSelector)))
            return refresh();
        }
      }
    }
  });
  function watchMedia() {
    observer.disconnect();
    overlap.disconnect();
    if (mode !== 'off') observer.observe(document, {
      subtree: true, childList: dedicated || mode === 'strict', attributes: true,
      attributeFilter: dedicated ? ['muted', 'hidden', 'inert', 'is-active', 'aria-hidden'] : ['muted']
    });
  }
  watchMedia();
  for (const name of ['pageshow', 'popstate', 'yt-navigate-finish'])
    window.addEventListener(name, refresh, true);

  function feedback(label) {
    notice?.remove();
    const box = document.createElement('div');
    notice = box;
    box.setAttribute('role', 'status');
    box.textContent = 'Mute Lock · ' + label;
    box.style.cssText = 'all:initial;position:fixed;top:18px;left:50%;transform:translateX(-50%);' +
      'z-index:2147483647;background:#12212e;color:white;font:600 15px/1.4 system-ui;' +
      'border:1px solid #6cdac6;padding:10px 18px;border-radius:10px;pointer-events:none';
    (document.fullscreenElement || document.documentElement).append(box);
    setTimeout(() => box.remove(), 2200);
  }

  function setMode(next) {
    mode = next;
    gesture = null;
    heldMute = false;
    shared.manual = false;
    for (const m of document.querySelectorAll(mediaSelector)) local.delete(m);
    watchMedia();
    save();
    refresh();
    if (window === window.top) feedback({ off: 'Off', auto: 'Auto', strict: 'Strict · mute blocked' }[mode]);
  }

  function controlTarget(target) {
    if (target instanceof HTMLMediaElement) return target;
    if (dedicated) {
      const player = target.closest(playerSelector);
      return !player || player.contains(primary) ? primary : null;
    }
    const nearby = target.closest(playerSelector) || target.parentElement;
    const media = nearby?.querySelectorAll(mediaSelector);
    if (media?.length === 1) return media[0];
    const active = Array.from(document.querySelectorAll(mediaSelector)).filter(m => !m.paused);
    return active.length === 1 ? active[0] : null;
  }

  function allow(m, duration = 350) {
    if (m) gesture = { target: m, until: performance.now() + duration };
  }

  // volumechange.isTrusted is also true for JS writes. Only real input on a
  // sound control or the player's M shortcut should authorize a manual mute.
  function controlInput(e) {
    if (!e.isTrusted || mode !== 'auto') return;
    const target = e.composedPath()[0];
    if (!(target instanceof Element)) return;
    if (target instanceof HTMLMediaElement && target.controls) {
      const rect = target.getBoundingClientRect();
      if (e.clientY >= rect.bottom - 54) allow(target);
    } else if (target.closest(controls)) {
      allow(controlTarget(target));
    }
  }
  for (const name of ['pointerdown', 'pointerup', 'click', 'input', 'change', 'wheel'])
    window.addEventListener(name, controlInput, { capture: true, passive: true });

  window.addEventListener('keydown', e => {
    if (!e.isTrusted || e.isComposing || e.repeat || e.metaKey || e.ctrlKey) return;
    const t = e.composedPath()[0];
    if (!(t instanceof Element) || t.isContentEditable || t.closest('textarea,[role="textbox"]') ||
        (t.localName === 'input' && !['button', 'range'].includes(t.type))) return;
    if (e.altKey && e.shiftKey && (e.code === 'KeyL' || e.code === 'KeyU')) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code === 'KeyL') setMode(mode === 'off' ? 'auto' : 'off');
      else setMode(mode === 'strict' ? 'auto' : 'strict');
    } else if (mode === 'auto' && !e.altKey && !e.shiftKey &&
               (e.key.toLowerCase() === 'm' || (t.closest(controls) &&
               ['Enter', ' ', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)))) {
      allow(controlTarget(t));
    }
  }, true);

  // Offer a separate player control only where the target is unambiguous.
  // Never convert media elements to Web Audio, which can silence CORS media.
  Object.defineProperty(window, mediaKey, {
    value(percent) {
      const m = target();
      if (!m || liveStream(m)) return null;
      // Save the exact native level, including adjustments made outside
      // the popup. Twitch and YouTube can swap elements while muted.
      const remembered = dedicated ? shared.level : panelMutes.get(m) || local.get(m)?.level;
      const panelMuted = dedicated ? shared.panelMute : panelMutes.has(m);
      const previous = (panelMuted && remembered) || m.volume || remembered || FALLBACK_VOLUME;
      const restoring = percent === 'unmute';
      if (percent === 'mute') percent = 0;
      if (restoring) percent = Math.max(1, Math.round(previous * 100));
      if (Number.isInteger(percent) && percent >= 0 && percent <= 100) {
        gesture = null;
        heldMute = false;
        if (dedicated) {
          shared.manual = false;
          if (percent === 0) {
            shared.panelMute = true;
            shared.level = previous;
          }
          else delete shared.panelMute;
        } else {
          if (percent === 0) panelMutes.set(m, previous);
          else panelMutes.delete(m);
          local.delete(m);
        }
        if (percent === 0) write(m, 'muted', true);
        else {
          write(m, 'volume', restoring ? previous : percent / 100);
          write(m, 'muted', false);
          if (dedicated) shared.level = m.volume;
        }
        if (dedicated) save();
        sync(m, profile(m));
      }
      return m.muted ? 0 : Math.round(m.volume * 100);
    }
  });

  // The toolbar reads and changes the mode in this document only.
  Object.defineProperty(window, Symbol.for('mute-lock.panel.v1'), {
    value(next) {
      if (['auto','strict','off'].includes(next) && next !== mode) setMode(next);
      return mode;
    }
  });
  // A manual Refresh can attach to an already playing YouTube/Twitch tab.
  // Treat its current mute and level as deliberate, not a fresh autoplay.
  if (dedicated && mode === 'auto' && document.readyState && document.readyState !== 'loading') {
    primary = selectPlayer();
    if (primary) {
      if (primary.volume > 0) shared.level = primary.volume;
      if (!primary.muted && primary.volume > 0) delete shared.panelMute;
      shared.manual = !shared.panelMute && (primary.muted || primary.volume === 0);
      save();
      return;
    }
  }
  refresh();
})();
