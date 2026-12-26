'use strict';
const api = globalThis.browser ?? chrome;
const buttons = [...document.querySelectorAll('button[data-mode]')];
const statusLine = document.querySelector('[role=status]');
const get = id => document.getElementById(id);
const refreshButton = get('refresh');
const validLevel = v => Number.isInteger(v) && v >= 0 && v <= 200;
const fields = ['player', 'web'];
let tabId, playerFrame = null;
let busy = false;
let actionError;
const transportButtons = ['playback','back','step','unit','forward','pip'].map(get);
const step = get('step');
const unit = get('unit');
const intervals = {
  seconds: {scale:1, values:[5,10,20,30,40,60], selected:10},
  minutes: {scale:60, values:[3,10,30,60], selected:3},
  hours: {scale:3600, values:[3,6,10], selected:3}
};
const skipKey = 'mute-lock.skip-seconds';
// All thirteen intervals have unique second counts, including 60 s and 60 min.
// The existing setting can restore both selectors without a storage migration.
unit.value = 'seconds';
try {
  const saved = localStorage.getItem(skipKey);
  for (const [name, group] of Object.entries(intervals)) {
    const match = group.values.find(value => String(value * group.scale) === saved);
    if (match !== undefined) {
      unit.value = name;
      group.selected = match;
      break;
    }
  }
} catch { /* Use 10 seconds if storage is disabled. */ }
function setStepOptions() {
  const group = intervals[unit.value];
  step.replaceChildren(...group.values.map(n => new Option(String(n), String(n))));
  step.value = String(group.selected);
}
function skipSeconds() {
  return Number(step.value) * intervals[unit.value].scale;
}
function describeStep() {
  for (const [id, direction] of [['back','backward'],['forward','forward']]) {
    const label = 'Skip ' + direction + ' ' + step.value + ' ' + unit.value;
    get(id).title = label;
    get(id).setAttribute('aria-label', label);
  }
}
function rememberStep() {
  intervals[unit.value].selected = Number(step.value);
  describeStep();
  try { localStorage.setItem(skipKey, String(skipSeconds())); } catch {}
}
setStepOptions();
describeStep();
unit.onchange = () => {
  setStepOptions();
  rememberStep();
};
step.onchange = rememberStep;
let mainOnly = false;
const pending = [];
let drag = null;

// Keep native range geometry and 1% steps. The thumb and label follow the
// pointer immediately, with at most one new write per display frame.
function beginDrag(id, event) {
  if (event.button !== 0 || event.isPrimary === false || drag || get(id).disabled) return;
  drag = {id, pointer:event.pointerId, frame:null, value:null, sent:null};
}
function writeDrag(d) {
  d.frame = null;
  if (drag !== d || d.value === d.sent) return;
  d.sent = d.value;
  return update({[d.id]:d.value});
}
function endDrag(event) {
  const d = drag;
  if (!d || (event.pointerId != null && d.pointer !== event.pointerId)) return;
  if (d.frame !== null) cancelAnimationFrame(d.frame);
  drag = null;
  // Flush an unsent final step immediately, even on a very short click.
  // The same serial queue puts the readback after all earlier writes.
  if (d.value !== null && d.sent !== d.value) return update({[d.id]:d.value});
  return update({settle:true});
}
for (const type of ['pointerup','pointercancel','lostpointercapture','blur'])
  globalThis.addEventListener?.(type, endDrag);

// Avoid restarting text, focus and style updates when only the number changed.
function label(node, text) {
  if (node.textContent !== text) node.textContent = text;
}
function attr(node, name, value) {
  if (node.getAttribute(name) !== String(value)) node.setAttribute(name, String(value));
}
function display(id, value, mixed = false) {
  const slider = get(id);
  const text = mixed ? 'Mixed' : value + '%';
  if (slider.value !== String(value)) slider.value = String(value);
  label(get(id+'-level'), text);
  attr(get(id+'-level'), 'data-boost', !mixed && value > 100);
  attr(slider, 'aria-valuetext', text);
  const button = get(id+'-mute');
  const muted = !mixed && value === 0;
  if (button.getAttribute('data-muted') === String(muted)) return;
  button.title = (muted ? 'Unmute' : 'Mute') + (id === 'web' ? ' Web Audio' : ' player');
  button.setAttribute('data-muted', String(muted));
  button.setAttribute('aria-label', button.title);
}
function unavailable(retried, detail) {
  playerFrame = null;
  statusLine.textContent = detail || (retried
    ? 'Cannot connect. Check site access for Mute Lock on this tab.'
    : 'Click Refresh to connect to this tab. Check site access if needed.');
  for (const id of fields) {
    get(id+'-controls').hidden = true;
    get(id).disabled = true;
    get(id+'-mute').disabled = true;
  }
  for (const button of buttons) {
    button.disabled = true;
    button.removeAttribute('aria-pressed');
  }
}
// This function is serialized by scripting.executeScript. Do not capture
// popup state here. The page keeps each restore level across popup opens.
function inPage(mode, webLevel, playerLevel, action) {
  const panel = window[Symbol.for('mute-lock.panel.v1')];
  const controls = window[Symbol.for('mute-lock.transport.v2')];
  if (typeof panel !== 'function') return null;
  if (action != null) {
    if (!controls) return 'Click Refresh to reconnect the controls.';
    return controls.run(action).catch(() => false);
  }
  if (playerLevel != null) return controls?.volume(playerLevel) ?? null;
  const current = panel(mode);
  const web = window[Symbol.for('mute-lock.web-audio.v1')]?.(webLevel);
  const state = controls?.state();
  const fb = /(^|\.)facebook\.com$/.test(window.location?.hostname);
  // Reconnect tabs that still have the older controller without 6-hour skips.
  const ready = typeof controls?.volume === 'function' && controls.skipIntervalCount >= 13;
  return { fb, mode:current, ready, web:web ?? null,
    paused:state?.paused, pip:state?.pip, player:state?.level ?? null,
    volumeDisabled:!!state?.volumeDisabled, seekable:!!state?.seekable };
}
function render(results) {
  // Firefox can return only the permitted frames and in any order.
  const frames = results.filter(r => ['auto','strict','off'].includes(r.result?.mode));
  const main = frames.find(r => r.frameId === 0);
  if (!main) throw Error('No access to main frame');
  if (!main.result.ready) throw Error('No controller');
  const media = frames.filter(r => validLevel(r.result.player));
  const active = media.filter(frame => frame.result.paused === false);
  const pool = active.length ? active : media;
  const selected = pool.includes(main) ? main : pool.length === 1 ? pool[0] : null;
  playerFrame = selected?.frameId ?? null;
  get('player-controls').hidden = !selected;
  get('player-native').disabled = get('player').disabled = get('player-mute').disabled = !selected || selected.result.volumeDisabled;
  if (selected) {
    const {player, paused, pip, seekable} = selected.result;
    display('player', player);
    const play = get('playback');
    play.title = paused ? 'Play' : 'Pause';
    play.setAttribute('aria-label', play.title);
    play.setAttribute('data-action', paused ? 'play' : 'pause');
    play.disabled = typeof paused !== 'boolean';
    get('back').disabled = get('forward').disabled = step.disabled = unit.disabled = !seekable;
    const picture = get('pip');
    picture.hidden = picture.disabled = typeof pip !== 'boolean';
    picture.setAttribute('aria-pressed', String(pip === true));
    picture.title = pip ? 'Exit picture-in-picture' : 'Enter picture-in-picture';
    picture.setAttribute('aria-label', picture.title);
  }
  const audio = frames.map(r => r.result.web).filter(w =>
    validLevel(w?.percent) && Number.isSafeInteger(w.count) && w.count >= 0);
  const connected = audio.filter(w => w.count > 0);
  const showWeb = !!audio.length && (connected.length > 0 || !selected);
  get('web-controls').hidden = !showWeb;
  get('web-native').disabled = get('web').disabled = get('web-mute').disabled = !showWeb;
  if (showWeb) {
    const level = connected[0]?.percent ?? main.result.web?.percent ?? audio[0].percent;
    display('web', level, connected.some(w => w.percent !== level));
    label(get('web-help'), connected.length
      ? '100% keeps the site’s original level.'
      : 'Set a level before Web Audio starts.');
  }
  for (const button of buttons) {
    attr(button, 'aria-pressed', button.dataset.mode === main.result.mode);
    button.disabled = false;
  }
  const outputs = connected.reduce((n, item) => n + item.count, 0);
  const summary = [];
  if (selected) summary.push('Media player');
  if (outputs) summary.push(outputs + ' Web Audio ' + (outputs === 1 ? 'context' : 'contexts'));
  if (!summary.length) summary.push(media.length > 1 ? 'Multiple players detected' : 'No active player detected');
  if (mainOnly || results.some(r => r.error || !r.result?.ready)) summary.push('Limited frame access');
  label(statusLine, summary.join(' · '));
}
const exec = (target, args) => api.scripting.executeScript({target, world:'MAIN', func:inPage, args});

// Firefox can resolve a scripting call with per-frame errors. Validate the
// main frame and fall back to it if mixed-origin injection is rejected.
async function acrossFrames(operation) {
  if (!mainOnly) {
    try {
      const all = await operation({tabId, allFrames:true});
      if (all.some(frame => frame.frameId === 0 && !frame.error)) return all;
    } catch { /* The active tab can still allow its main frame. */ }
    mainOnly = true;
  }
  const top = await operation({tabId});
  if (!top.some(frame => frame.frameId === 0 && !frame.error)) throw Error('No access');
  return top;
}
async function reconnect() {
  statusLine.textContent = 'Connecting to this tab…';
  mainOnly = false;
  const files = api.runtime.getManifest().content_scripts[0].js;
  await acrossFrames(target =>
    api.scripting.executeScript({target, world:'MAIN', files}));
  const results = await acrossFrames(target => exec(target, [null,null,null,null]));
  if (!results.some(r => r.frameId === 0 && r.result?.ready)) throw Error('No controller');
  return results;
}
async function send(changes) {
  if (changes.refresh) return reconnect();
  if (validLevel(changes.player) || ['mute','unmute'].includes(changes.player)) {
    if (playerFrame === null) throw Error('No player');
    const [r] = await exec({tabId, frameIds:[playerFrame]}, [null,null,changes.player,null]);
    actionError = typeof r?.result === 'string' ? r.result :
      (r?.result == null ? 'Player changed. Click Refresh.' : null);
  }
  // An intermediate player write needs no additional all-frame query.
  if (validLevel(changes.player) && !actionError &&
      (drag?.id === 'player' || pending.length)) return null;
  if (changes.action != null && playerFrame !== null) {
    const [reply] = await exec({tabId, frameIds:[playerFrame]}, [null,null,null,changes.action]);
    if (reply?.result !== true) actionError = typeof reply?.result === 'string'
      ? reply.result : 'Player action failed. Click Refresh to reconnect.';
  }
  const args = [changes.mode ?? null, changes.web ?? null, null, null];
  let results = await acrossFrames(target => exec(target,args));
  // A Reel can disappear briefly when Facebook swaps its video element.
  // Retry the final read once, without repeating the action or volume write.
  if (!drag && !pending.length && results.some(r => r.result?.fb) &&
      !results.some(r => validLevel(r.result?.player))) {
    await new Promise(resolve => setTimeout(resolve, 250));
    results = await acrossFrames(target => exec(target,[null,null,null,null]));
  }
  if (changes.web > 100 && results.some(r => r.result?.web && r.result.web.percent !== changes.web))
    actionError = 'Reload once to enable Web Audio boost on a tab from an older build.';
  // A tab may predate an extension reload. Get the current controller
  // before exposing any buttons, even if an older volume hook survives.
  if (changes.initial && results.some(r => !r.error && !r.result?.ready)) return reconnect();
  return results;
}
// Numeric slider writes can supersede one another. Actions (especially
// Refresh) must wait behind the last write rather than swallowing it.
async function update(changes = {}) {
  const tail = pending[pending.length - 1];
  if (tail && fields.some(id => validLevel(changes[id]) && validLevel(tail[id]))) {
    pending[pending.length - 1] = changes;
  } else {
    pending.push(changes);
  }
  const reconnecting = changes.initial || changes.refresh;
  if (reconnecting) {
    refreshButton.disabled = true;
    for (const control of transportButtons) control.disabled = true;
    for (const button of buttons) button.disabled = true;
    for (const id of fields) {
      get(id+'-native').disabled = get(id).disabled = get(id+'-mute').disabled = true;
    }
  }
  if (busy) return;
  busy = true;
  let refreshed = false;
  try {
    let results;
    while (pending.length) {
      const next = pending.shift();
      if (!next.settle) actionError = null;
      if (next.refresh) refreshed = true;
      if (tabId === undefined || next.refresh) {
        const [tab] = await api.tabs.query({active:true, currentWindow:true});
        tabId = tab.id;
      }
      results = await send(next);
    }
    // During a drag the range itself owns the visible percentage. Sync once
    // on release. Ordinary writes never toggle unrelated controls.
    if (drag) return;
    render(results);
    if (actionError) statusLine.textContent = actionError;
    else if (refreshed) statusLine.textContent = 'Refreshed · ' + statusLine.textContent;
  } catch (error) {
    if (drag?.frame != null) cancelAnimationFrame(drag.frame);
    drag = null;
    pending.length = 0;
    unavailable(refreshed, error?.message === 'No controller'
      ? 'Could not attach the player controls. Check Mute Lock site access.' : '');
  } finally {
    busy = false;
    if (refreshButton.disabled) refreshButton.disabled = false;
  }
}
refreshButton.onclick = () => update({refresh:true});
for (const id of fields) {
  const button = get(id+'-mute');
  button.onclick = () => {
    if (button.disabled) return;
    return update({[id]: button.getAttribute('data-muted') === 'true' ? 'unmute' : 'mute'});
  };
  get(id+'-native').onclick = () => update({[id]:100});
  const slider = get(id);
  slider.onpointerdown = event => beginDrag(id, event);
  // A native range can commit a change outside the popup window.
  slider.onchange = () => {
    if (drag?.id === id) return endDrag({pointerId:drag.pointer});
  };
  slider.oninput = () => {
    if (slider.disabled) return;
    const value = Number(slider.value);
    if (!validLevel(value)) return;
    display(id, value);
    const d = drag;
    if (d?.id !== id) return update({[id]:value});
    d.value = value;
    if (d.sent === null) return writeDrag(d);
    if (d.frame === null && d.sent !== value)
      d.frame = requestAnimationFrame(() => writeDrag(d));
  };
}
get('playback').onclick = () => update({action:'toggle'});
get('pip').onclick = () => update({action:'pip'});
get('back').onclick = () => update({action:-skipSeconds()});
get('forward').onclick = () => update({action:skipSeconds()});
for (const button of buttons) button.onclick = () => update({mode:button.dataset.mode});
update({initial:true});
