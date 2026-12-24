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
const transportButtons = ['playback','back','step','forward','pip'].map(get);
const step = get('step');
const intervals = ['5','10','20','30'];
function describeStep() {
  for (const [id, direction] of [['back','backward'],['forward','forward']]) {
    const label = 'Skip ' + direction + ' ' + step.value + ' seconds';
    get(id).title = label;
    get(id).setAttribute('aria-label', label);
  }
}
try {
  const last = localStorage.getItem('mute-lock.skip-seconds');
  if (intervals.includes(last)) step.value = last;
} catch { /* The HTML default works with storage disabled. */ }
describeStep();
step.onchange = () => {
  if (!intervals.includes(step.value)) step.value = '10';
  describeStep();
  try { localStorage.setItem('mute-lock.skip-seconds', step.value); } catch {}
};
let mainOnly = false;
let pending = {};
function display(id, value, mixed = false) {
  const slider = get(id);
  const text = mixed ? 'Mixed' : value + '%';
  slider.value = String(value);
  get(id+'-level').textContent = text;
  get(id+'-level').setAttribute('data-boost', String(!mixed && value > 100));
  slider.setAttribute('aria-valuetext', text);
  const button = get(id+'-mute');
  const muted = !mixed && value === 0;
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
  return { mode:current, ready:typeof controls?.volume === 'function', web:web ?? null,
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
    get('back').disabled = get('forward').disabled = step.disabled = !seekable;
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
    get('web-help').textContent = connected.length
      ? '100% keeps the site’s original level.'
      : 'Set a level before Web Audio starts.';
  }
  for (const button of buttons) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === main.result.mode));
    button.disabled = false;
  }
  const outputs = connected.reduce((n, item) => n + item.count, 0);
  const summary = [];
  if (selected) summary.push('Media player');
  if (outputs) summary.push(outputs + ' Web Audio ' + (outputs === 1 ? 'context' : 'contexts'));
  if (!summary.length) summary.push(media.length > 1 ? 'Multiple players detected' : 'No active player detected');
  if (mainOnly || results.some(r => r.error || !r.result?.ready)) summary.push('Limited frame access');
  statusLine.textContent = summary.join(' · ');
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
  if (changes.action != null && playerFrame !== null) {
    const [reply] = await exec({tabId, frameIds:[playerFrame]}, [null,null,null,changes.action]);
    if (reply?.result !== true) actionError = typeof reply?.result === 'string'
      ? reply.result : 'Player action failed. Click Refresh to reconnect.';
  }
  const args = [changes.mode ?? null, changes.web ?? null, null, null];
  const results = await acrossFrames(target => exec(target,args));
  if (changes.web > 100 && results.some(r => r.result?.web && r.result.web.percent !== changes.web))
    actionError = 'Reload once to enable Web Audio boost on a tab from an older build.';
  // A tab may predate an extension reload. Get the current controller
  // before exposing any buttons, even if an older volume hook survives.
  if (changes.initial && results.some(r => !r.error && !r.result?.ready)) return reconnect();
  return results;
}
// Coalesce rapid drag events without letting older replies move a slider back.
async function update(changes = {}) {
  Object.assign(pending, changes);
  if (busy) return;
  busy = true;
  actionError = null;
  refreshButton.disabled = true;
  if (changes.refresh) {
    for (const id of fields) get(id+'-native').disabled = get(id).disabled = get(id+'-mute').disabled = true;
  }
  for (const control of transportButtons) control.disabled = true;
  for (const button of buttons) button.disabled = true;
  try {
    if (tabId === undefined || changes.refresh) {
      const [tab] = await api.tabs.query({active:true, currentWindow:true});
      tabId = tab.id;
    }
    let results;
    do {
      const next = pending;
      pending = {};
      results = await send(next);
    } while (Object.keys(pending).length);
    render(results);
    if (actionError) statusLine.textContent = actionError;
    else if (changes.refresh) statusLine.textContent = 'Refreshed · ' + statusLine.textContent;
  } catch (error) {
    pending = {};
    unavailable(changes.refresh, error?.message === 'No controller'
      ? 'Could not attach the player controls. Check Mute Lock site access.' : '');
  } finally {
    busy = false;
    refreshButton.disabled = false;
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
  get(id).oninput = () => {
    if (get(id).disabled) return;
    const value = Number(get(id).value);
    if (!validLevel(value)) return;
    display(id, value);
    return update({[id]:value});
  };
}
get('playback').onclick = () => update({action:'toggle'});
get('pip').onclick = () => update({action:'pip'});
get('back').onclick = () => update({action:-Number(step.value)});
get('forward').onclick = () => update({action:Number(step.value)});
for (const button of buttons) button.onclick = () => update({mode:button.dataset.mode});
update({initial:true});
