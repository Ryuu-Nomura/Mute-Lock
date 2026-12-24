'use strict';
const api = globalThis.browser ?? chrome;
const buttons = [...document.querySelectorAll('button[data-mode]')];
const statusLine = document.querySelector('[role=status]');
const get = id => document.getElementById(id);
const validLevel = v => Number.isInteger(v) && v >= 0 && v <= 100;
const fields = ['player', 'web'];
let tabId, playerFrame = null;
let busy = false;
let mainOnly = false;
let pending = {};
function display(id, value, mixed = false) {
  const slider = get(id);
  const text = mixed ? 'Mixed' : value + '%';
  slider.value = String(value);
  get(id+'-level').textContent = text;
  slider.setAttribute('aria-valuetext', text);
  const button = get(id+'-mute');
  const muted = !mixed && value === 0;
  button.textContent = muted ? 'Unmute' : 'Mute';
  button.setAttribute('data-muted', String(muted));
  button.setAttribute('aria-label', button.textContent + (id === 'web' ? ' Web Audio' : ' player'));
}
function unavailable() {
  statusLine.textContent = 'Check site access and reload the page to enable Mute Lock.';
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
function inPage(mode, webLevel, playerLevel) {
  const panel = window[Symbol.for('mute-lock.panel.v1')];
  if (typeof panel !== 'function') return null;
  const current = panel(mode);
  const web = window[Symbol.for('mute-lock.web-audio.v1')]?.(webLevel);
  const player = window[Symbol.for('mute-lock.media.v1')]?.(playerLevel);
  return { mode: current, web: web ?? null, player: player ?? null };
}
function render(results) {
  // Firefox can return only the permitted frames and in any order.
  const frames = results.filter(r => ['auto','strict','off'].includes(r.result?.mode));
  const main = frames.find(r => r.frameId === 0);
  if (!main) throw Error('No access to main frame');
  const media = frames.filter(r => validLevel(r.result.player));
  const selected = media.includes(main) ? main : media.length === 1 ? media[0] : null;
  playerFrame = selected?.frameId ?? null;
  get('player-controls').hidden = !selected;
  get('player').disabled = get('player-mute').disabled = !selected;
  if (selected) display('player', selected.result.player);
  const audio = frames.map(r => r.result.web).filter(w =>
    validLevel(w?.percent) && Number.isSafeInteger(w.count) && w.count >= 0);
  const connected = audio.filter(w => w.count > 0);
  const showWeb = !!audio.length && (connected.length > 0 || !selected);
  get('web-controls').hidden = !showWeb;
  get('web').disabled = get('web-mute').disabled = !showWeb;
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
  if (mainOnly || results.some(r => r.error)) summary.push('Limited frame access');
  statusLine.textContent = summary.join(' · ');
}
async function send(changes) {
  const exec = (target, args) => api.scripting.executeScript({ target, world: 'MAIN', func: inPage, args });
  // Only the selected frame may change an HTML media element. Web Audio
  // levels and protection settings apply across the permitted frames.
  if (validLevel(changes.player) || ['mute','unmute'].includes(changes.player)) {
    if (playerFrame === null) throw Error('No player');
    await exec({tabId, frameIds:[playerFrame]}, [null, null, changes.player]);
  }
  const args = [changes.mode ?? null, changes.web ?? null, null];
  if (!mainOnly) {
    try { return await exec({tabId, allFrames:true}, args); }
    catch { mainOnly = true; } // Some browsers reject a whole mixed-origin request.
  }
  return exec({tabId}, args);
}
// Coalesce rapid drag events without letting older replies move a slider back.
async function update(changes = {}) {
  Object.assign(pending, changes);
  if (busy) return;
  busy = true;
  for (const button of buttons) button.disabled = true;
  try {
    if (tabId === undefined) {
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
  } catch {
    pending = {};
    unavailable();
  } finally { busy = false; }
}
for (const id of fields) {
  const button = get(id+'-mute');
  button.onclick = () => {
    if (button.disabled) return;
    return update({[id]: button.textContent === 'Mute' ? 'mute' : 'unmute'});
  };
  get(id).oninput = () => {
    if (get(id).disabled) return;
    const value = Number(get(id).value);
    if (!validLevel(value)) return;
    display(id, value);
    return update({[id]:value});
  };
}
for (const button of buttons) button.onclick = () => update({mode:button.dataset.mode});
update();
