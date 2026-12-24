(() => {
  'use strict';
  const key = Symbol.for('mute-lock.web-audio.v1');
  const mode = window[Symbol.for('mute-lock.panel.v1')];
  const Audio = window.AudioContext || window.webkitAudioContext;
  const nodes = window.AudioNode?.prototype;
  if (window[key] || !Audio || !nodes || typeof mode !== 'function' ||
      typeof WeakRef === 'undefined' || typeof FinalizationRegistry === 'undefined') return;

  // Keep the browser's methods for all other overloads and for our own
  // gain -> destination edge. Never intercept page AudioParam automation.
  const proto = Audio.prototype;
  const connect = nodes.connect;
  const disconnect = nodes.disconnect;
  const suspend = proto.suspend;
  if (![connect, disconnect, suspend].every(fn => typeof fn === 'function')) return;

  const storageKey = 'mute-lock:web-audio:v1';
  const restoreKey = storageKey + ':restore';
  const valid = value => Number.isInteger(value) && value >= 0 && value <= 200;
  let percent = 100, lastPositive = 25;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey));
    if (valid(saved)) percent = saved;
    const restore = JSON.parse(sessionStorage.getItem(restoreKey));
    if (valid(restore) && restore > 0) lastPositive = restore;
  } catch { /* Storage is optional, including in embedded frames. */ }

  // Only the graph owns a strong reference to its master. A page can
  // create and discard many contexts without calling close().
  const masters = new WeakMap();
  const live = new Set();
  const cleanup = new FinalizationRegistry(ref => live.delete(ref));
  const streams = new WeakSet();
  const edges = new WeakMap();
  const isStreamNode = (value, Type) => typeof Type === 'function' && value instanceof Type;
  let leaving = false;
  window.addEventListener('pagehide', () => { leaving = true; }, true);
  window.addEventListener('pageshow', () => { leaving = false; }, true);

  function masterFor(ctx) {
    const old = masters.get(ctx);
    if (old) return old;
    const out = ctx.createGain();
    out.gain.value = percent / 100;
    if (ctx.destination.channelInterpretation === 'discrete') out.channelInterpretation = 'discrete';
    connect.call(out, ctx.destination);
    const state = { out, connections: 0 };
    masters.set(ctx, state);
    const ref = new WeakRef(ctx);
    live.add(ref);
    cleanup.register(ctx, ref, ref);
    ctx.addEventListener?.('statechange', () => {
      if (ctx.state !== 'closed') return;
      live.delete(ref);
      cleanup.unregister(ref);
    });
    return state;
  }

  function patchedConnect(destination, ...indices) {
    const ctx = this?.context;
    if (!(ctx instanceof Audio) || !arguments.length) return connect.apply(this, arguments);
    if (destination !== ctx.destination) {
      const result = connect.call(this, destination, ...indices);
      // Let pages manage live capture, calls and stream processing themselves.
      if (isStreamNode(this, window.MediaStreamAudioSourceNode) ||
          isStreamNode(this, window.MediaStreamTrackAudioSourceNode) ||
          isStreamNode(destination, window.MediaStreamAudioDestinationNode))
        streams.add(ctx);
      return result;
    }

    let state;
    try { state = masterFor(ctx); }
    catch { return connect.call(this, destination, ...indices); }
    // Let native Web Audio check output and input indices before recording
    // the connection. A repeated connect to the same port is idempotent.
    connect.call(this, state.out, ...indices);
    const port = typeof indices[0] === 'number' ? indices[0] >>> 0 : 0;
    let ports = edges.get(this);
    if (!ports) edges.set(this, ports = new Set());
    if (!ports.has(port)) { ports.add(port); state.connections++; }
    if (isStreamNode(this, window.MediaStreamAudioSourceNode) ||
        isStreamNode(this, window.MediaStreamTrackAudioSourceNode)) streams.add(ctx);
    return destination;
  }

  function patchedDisconnect(...args) {
    const ctx = this?.context;
    const state = masters.get(ctx);
    const ports = edges.get(this);
    if (!state || !ports) return disconnect.apply(this, args);
    const explicit = args.length > 0 && args[0] === ctx.destination;
    if (explicit) args[0] = state.out;
    const result = disconnect.apply(this, args);
    // disconnect(otherNode) and disconnect(audioParam) never remove a
    // speaker edge. disconnect(output) and disconnect() can remove it.
    if (explicit || !args.length || typeof args[0] === 'number') {
      const index = explicit ? 1 : 0;
      const before = ports.size;
      if (args.length <= index) ports.clear();
      else ports.delete(typeof args[index] === 'number' ? args[index] >>> 0 : 0);
      state.connections -= before - ports.size;
      if (!ports.size) edges.delete(this);
    }
    return result;
  }

  function patchedSuspend(...args) {
    // A page may ask for suspension when the tab is hidden. Do not resume a
    // stopped context, defeat autoplay policy, or affect explicit close().
    const state = masters.get(this);
    if (state?.connections && document.hidden && !leaving && this.state === 'running' &&
        !streams.has(this) && mode() !== 'off') return Promise.resolve();
    return suspend.apply(this, args);
  }

  function adjust(next) {
    if (next === 'mute') next = 0;
    if (next === 'unmute' && percent === 0) next = lastPositive;
    const update = valid(next) && next !== percent;
    if (update) {
      if (next === 0) {
        lastPositive = percent;
        try { sessionStorage.setItem(restoreKey, JSON.stringify(lastPositive)); } catch { /* in memory */ }
      }
      percent = next;
      try { sessionStorage.setItem(storageKey, JSON.stringify(percent)); } catch { /* in memory */ }
    }
    let count = 0;
    for (const ref of live) {
      const ctx = ref.deref();
      if (!ctx || ctx.state === 'closed') { live.delete(ref); continue; }
      const state = masters.get(ctx);
      if (state.connections) count++;
      if (!update) continue;
      const g = state.out.gain, time = ctx.currentTime, target = percent / 100;
      const current = g.value;
      g.cancelScheduledValues(time);
      if (ctx.state === 'running') {
        g.setValueAtTime(current, time);
        g.linearRampToValueAtTime(target, time + 0.015);
      } else g.setValueAtTime(target, time);
    }
    return { percent, count };
  }

  // No audio graph for an ordinary HTML player until the first deliberate
  // request above 100%. Once attached, the browser binds the source to this
  // element for its lifetime. Return to gain 1 rather than disconnecting it.
  const boosted = new WeakMap();
  const findPlayer = window[Symbol.for('mute-lock.target.v2')];
  const mediaVolume = window[Symbol.for('mute-lock.media.v1')];
  let amplifier;

  function eligible(m) {
    if (!m.isConnected || m.srcObject || m.mediaKeys || m.readyState < 1 || !m.currentSrc) return false;
    if (!boosted.has(m) && m.mozAudioCaptured) return false;
    // A cross-origin source without CORS approval would become silent.
    try {
      const url = new URL(m.currentSrc);
      return (url.origin !== 'null' && url.origin === location.origin) ||
        url.protocol === 'data:' ||
        (['http:','https:'].includes(url.protocol) && typeof m.crossOrigin === 'string');
    } catch { return false; }
  }

  function applyGain(info, percent) {
    if (info.percent === percent) return;
    const param = info.gain.gain;
    const now = info.gain.context.currentTime;
    const current = param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(current, now);
    param.linearRampToValueAtTime(percent / 100, now + 0.015);
    info.percent = percent;
  }

  function attach(m) {
    if (boosted.has(m)) return boosted.get(m);
    const gain = amplifier.createGain();
    gain.gain.value = 1;
    // Use the original connect method. The site's Web Audio master must
    // never multiply the same player's gain a second time.
    connect.call(gain, amplifier.destination);
    let source;
    try {
      source = amplifier.createMediaElementSource(m);
      connect.call(source, gain);
    } catch (e) {
      if (source) connect.call(source, amplifier.destination);
      disconnect.call(gain);
      throw e;
    }
    const info = {source, gain, percent:100};
    boosted.set(m, info);
    const reset = () => applyGain(info, 100);
    m.addEventListener('volumechange', () => { if (m.volume < 1) reset(); });
    m.addEventListener('emptied', reset);
    m.addEventListener('loadstart', reset);
    return info;
  }

  function playerLevel(m) {
    if (m.muted) return 0;
    const info = boosted.get(m);
    if (info && m.volume < 1) applyGain(info, 100);
    return m.volume === 1 && info ? info.percent : Math.round(m.volume * 100);
  }

  async function setPlayer(m, value) {
    if (!m || findPlayer() !== m) return null;
    const info = boosted.get(m);
    if (!valid(value) || value <= 100) {
      if (!valid(value) && value !== 'mute' && value !== 'unmute') return playerLevel(m);
      if (info && value > 0) applyGain(info, 100);
      if (mediaVolume(value) == null) return null;
      return playerLevel(m);
    }
    if (!eligible(m)) return 'This source cannot be boosted safely. Native volume is unchanged.';
    try {
      if (!amplifier) amplifier = new Audio();
      if (amplifier.state !== 'running') {
        let timer;
        try {
          await Promise.race([amplifier.resume(), new Promise(resolve => {
            timer = setTimeout(resolve, 650);
          })]);
        } finally { clearTimeout(timer); }
        if (amplifier.state !== 'running') return 'Start playback on the page, then try boosting again.';
      }
      if (findPlayer() !== m || !eligible(m)) return 'Player changed. Click Refresh.';
      const route = attach(m);
      if (mediaVolume(100) !== 100) return 'The player did not accept full volume.';
      applyGain(route, value);
      return playerLevel(m);
    } catch {
      return 'Boost unavailable for this player. Use Web Audio volume if available.';
    }
  }

  // Leave all three methods alone if another extension has locked one.
  const hooks = [[nodes, 'connect', patchedConnect], [nodes, 'disconnect', patchedDisconnect],
                 [proto, 'suspend', patchedSuspend]];
  const originals = hooks.map(([obj, name]) => Object.getOwnPropertyDescriptor(obj, name));
  if (!originals.every(desc => desc?.writable && desc.configurable)) return;
  try {
    for (const [obj, name, fn] of hooks) {
      Object.defineProperty(fn, 'name', { value: name });
      Object.defineProperty(fn, 'length', { value: obj[name].length });
      obj[name] = fn;
    }
    Object.defineProperty(window, key, { value: adjust });
  } catch {
    hooks.forEach(([obj, name], i) => {
      try { Object.defineProperty(obj, name, originals[i]); } catch { /* already locked */ }
    });
    return;
  }
  if (typeof findPlayer === 'function' && typeof mediaVolume === 'function') {
    Object.defineProperty(window, Symbol.for('mute-lock.boost.v1'), {
      value: Object.freeze({level: playerLevel, set: setPlayer})
    });
  }
})();
