(() => {
  'use strict';
  // Only this controller is replaced on Refresh. It has no observers,
  // prototype patches or audio connections of its own.
  const key = Symbol.for('mute-lock.transport.v2');
  const find = window[Symbol.for('mute-lock.target.v2')];
  const media = window[Symbol.for('mute-lock.media.v1')];
  const pip = window[Symbol.for('mute-lock.pip.v2')];
  const boost = window[Symbol.for('mute-lock.boost.v1')];
  if (typeof find !== 'function' || typeof media !== 'function' || !pip) return;
  let paused = window[key]?.lastPaused?.();
  let last = paused ? new WeakRef(paused) : null;
  paused = null;

  function ranges(m) {
    const ranges = [];
    const seekable = m.seekable;
    for (let i=0; i < (seekable?.length ?? 0); i++) {
      const start = seekable.start(i), end = seekable.end(i);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) ranges.push([start,end]);
    }
    // A finite video can expose its duration before the ranges are ready.
    // Infinite live streams require an actual seekable window.
    if (!ranges.length && Number.isFinite(m.duration) && m.duration > 0) ranges.push([0,m.duration]);
    return ranges;
  }

  const skips = new Set([
    5, 10, 20, 30, 40, 60,
    3*60, 10*60, 30*60, 60*60,
    3*3600, 6*3600, 10*3600
  ]);
  function seek(m, delta) {
    if (!skips.has(Math.abs(delta)) || !Number.isFinite(m.currentTime)) return false;
    const available = ranges(m);
    if (!available.length) return 'This stream has no seekable range.';
    const goal = m.currentTime + delta;
    let next = available[0][0];
    for (const [start, end] of available) {
      if (goal < start) { if (delta > 0) next = start; break; }
      next = Math.min(goal, end);
      if (goal <= end) break;
    }
    m.currentTime = next;
    return true;
  }

  function state() {
    const m = find();
    if (!m) return null;
    const level = media('state');
    // Old protected scripts may be unable to set volume while paused.
    // Playback still works without replacing those hooks.
    return {level: boost ? boost.level(m) : (m.muted ? 0 : Math.round(m.volume * 100)),
      volumeDisabled: level == null, paused: m.paused || m.ended,
      pip: pip.state(m), seekable: Number.isFinite(m.currentTime) && ranges(m).length > 0};
  }

  function volume(value) {
    const m = find();
    if (!m) return null;
    if (boost) return boost.set(m, value);
    if (value > 100) return 'Boost needs a compatible player. Reload once after upgrading Mute Lock.';
    return media(value);
  }

  async function run(action) {
    const m = find();
    if (!m) return 'Player changed. Click Refresh.';
    if (action === 'toggle') {
      if (m.paused || m.ended) {
        await m.play();
        last = null;
      } else {
        last = new WeakRef(m);
        m.pause();
      }
      return true;
    }
    if (action === 'pip') return pip.toggle(m, !pip.state(m));
    if (typeof action === 'number') return seek(m, action);
    return false;
  }

  Object.defineProperty(window, key, {configurable:true, value:Object.freeze({
    state, run, volume, skipIntervalCount:skips.size, lastPaused: () => last?.deref()
  })});
})();
