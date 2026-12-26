'use strict';
// node tests/popup-check.cjs [unpacked extension directory]
// Simulate the popup separately from each frame. Run the actual serialized
// executeScript function in those frames, without access to popup globals.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || path.resolve(__dirname, '..'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const transport = new vm.Script(fs.readFileSync(path.join(root, 'transport.js'), 'utf8'), {filename: 'transport.js'});
const html = fs.readFileSync(path.join(root, 'panel.html'), 'utf8');
const script = new vm.Script(fs.readFileSync(path.join(root, 'panel.js'), 'utf8'), {filename: 'panel.js'});
const modes = ['auto', 'strict', 'off'];
function element(tag = '') {
  return {
    disabled: /\bdisabled\b/.test(tag), hidden: /\bhidden\b/.test(tag),
    value: tag.match(/value="(\d+)"/)?.[1] ?? '', textContent: '',
    setAttribute(key, value) { this[key] = String(value); },
    getAttribute(key) { return this[key] ?? null; },
    removeAttribute(key) { delete this[key]; }
  };
}
function frame(frameId, init = {}) {
  const state = {frameId, mode: 'auto', percent: null, count: 0, player: null, ...init};
  // The page owns each restore level, so a newly opened popup must send
  // an unmute command rather than guessing the previous numeric setting.
  const remembered = {};
  function adjust(field, command) {
    if (state[field] === null || command === null) return;
    if (state[field] > 0) remembered[field] = state[field];
    if (command === 'mute') state[field] = 0;
    else if (command === 'unmute') state[field] = remembered[field] ?? 100;
    else state[field] = command;
  }
  const window = {};
  state.context = vm.createContext({window});
  // Use the real transport controller with a single simulated player per frame.
  const video = {
    get volume() { return state.player / 100; },
    paused: false, ended: false, currentTime: 25, duration: 60,
    pause() { this.paused = true; },
    async play() { this.paused = false; }
  };
  state.video = video;
  window[Symbol.for('mute-lock.target.v2')] = () => state.player === null ? null : video;
  window[Symbol.for('mute-lock.pip.v2')] = {
    state: () => !!state.pip,
    toggle(m, enter) { state.pip = enter; return true; }
  };
  state.install = () => {
    window[Symbol.for('mute-lock.panel.v1')] = mode => {
      if (modes.includes(mode)) state.mode = mode;
      return state.mode;
    };
    if (state.percent !== null) window[Symbol.for('mute-lock.web-audio.v1')] = percent => {
      adjust('percent', percent);
      return {percent: state.percent, count: state.count};
    };
    window[Symbol.for('mute-lock.media.v1')] = level => {
      if (level !== 'state') adjust('player', level);
      return state.player;
    };
    transport.runInContext(state.context);
  };
  if (!state.missing) state.install();
  return state;
}

async function popup(namespace, frames, flags = {}) {
  const nodes = Object.fromEntries(Array.from(html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g),
    m => [m[1], element(m[0])]));
  class Option {constructor(text,value){this.text=text;this.value=value;}}
  nodes.step.replaceChildren = function(...opts){this.options=opts;};
  nodes.step.value = html.match(/<option value="(\d+)" selected>/)[1];
  for (const id of ['player','web']) {
    const section = html.split('<section id="'+id+'-controls"')[1]?.split('</section>')[0];
    assert.ok(section?.includes('id="'+id+'-mute"'), id+' mute must be inside its slider section');
  }
  const buttons = Array.from(html.matchAll(/<button[^>]*data-mode="([^"]+)"[^>]*>/g),
    m => Object.assign(element(m[0]), {dataset: {mode:m[1]}}));
  assert.deepEqual(buttons.map(b => b.dataset.mode), modes);
  const status = element(), calls = [];
  const document = {
    querySelectorAll(sel) { return sel === 'button[data-mode]' ? buttons : []; },
    querySelector(sel) { return sel === '[role=status]' ? status : null; },
    getElementById(id) { return nodes[id]; }
  };
  let queries = 0;
  const api = {
    runtime: {getManifest: () => manifest},
    tabs: {async query(opts) {
      queries++;
      return opts.active && opts.currentWindow ? [{id:77}] : [];
    }},
    scripting: {async executeScript({target, func, files, args = [], world}) {
      calls.push({target:structuredClone(target), args:structuredClone(args), world});
      if (flags.denied || (target.allFrames && flags.rejectAllFrames)) throw Error('No permission');
      // Permit several input events to arrive while the first reply is pending.
      await new Promise(resolve => setImmediate(resolve));
      const selected = frames.filter(f => target.allFrames || (target.frameIds ?? [0]).includes(f.frameId));
      return Promise.all(selected.map(async f => {
        const frameId = f.frameId;
        if (f.denied) return {frameId, error: {message:'No permission'}};
        if (files) {
          assert.deepEqual(files, manifest.content_scripts[0].js);
          f.install();
          return {frameId, result:null};
        }
        const result = await vm.runInContext('('+func.toString()+')(...'+JSON.stringify(args)+')', f.context);
        return {frameId, result:structuredClone(result)};
      }));
    }}
  };
  const animationFrames = new Set();
  await script.runInNewContext({document,Option, [namespace]:api, setTimeout,
    requestAnimationFrame(fn) { animationFrames.add(fn); return fn; },
    cancelAnimationFrame(fn) { animationFrames.delete(fn); }
  });
  return {
    nodes, status, buttons, calls, animationFrames,
    mode(name) { return buttons.find(b => b.dataset.mode === name).onclick(); },
    toggle(id) {
      const button = nodes[id+'-mute'];
      assert.equal(button.disabled,false);
      return button.onclick();
    },
    drag(id, ...values) {
      return Promise.all(values.map(value => {
        nodes[id].value = String(value);
        return nodes[id].oninput();
      }));
    },
    checkMode(name) {
      assert.deepEqual(buttons.filter(b => b['aria-pressed'] === 'true').map(b => b.dataset.mode), name ? [name] : []);
      assert.ok(buttons.every(b => b.disabled === !name));
    },
    checkSlider(id, value) {
      assert.equal(nodes[id+'-controls'].hidden, value === null, id+' visibility');
      assert.equal(nodes[id].disabled, value === null, id+' disabled');
      const mute = nodes[id+'-mute'];
      assert.equal(mute.disabled, value === null, id+' mute availability');
      if (value === null) return;
      assert.equal(mute.hidden,false);
      assert.equal(mute.title, (value === 0 ? 'Unmute' : 'Mute') + (id === 'web' ? ' Web Audio' : ' player'));
      assert.equal(mute['aria-label'], mute.title);
      assert.equal(mute['data-muted'], String(value === 0));
      if (value !== 'Mixed') assert.equal(nodes[id].value, String(value));
      const label = value === 'Mixed' ? 'Mixed' : value+'%';
      assert.equal(nodes[id+'-level'].textContent, label);
      assert.equal(nodes[id]['aria-valuetext'], label);
    },
    checkTargets() {
      assert.equal(queries, 1);
      assert.ok(calls.length);
      for (const {target,world} of calls) {
        assert.equal(target.tabId,77);
        assert.equal(world,'MAIN');
      }
    }
  };
}

async function test(namespace) {
  const source = frame(0,{player:40,percent:40,count:1});
  const panel = await popup(namespace,[source]);
  for (const id of ['player','web']) {
    for (const value of [41,21,31,73,61]) {
      const slider = panel.nodes[id];
      slider.onpointerdown({button:0, pointerId:1, isPrimary:true});
      const writing = panel.drag(id,value-1,value);
      panel.checkSlider(id,value);
      assert.equal(panel.nodes.refresh.disabled,false);
      assert.equal(panel.nodes.playback.disabled,false);
      panel.checkMode('auto');
      await Promise.all([writing,slider.onchange()]);
      assert.equal(panel.animationFrames.size,0);
      assert.equal(id === 'player' ? source.player : source.percent,value);
      panel.checkSlider(id,value);
    }
  }
  console.log('PASS '+namespace+' one-percent release with stable Refresh and playback controls');
  const empty = frame(0, {percent:100});
  const ready = await popup(namespace, [empty]);
  ready.checkMode('auto');
  ready.checkSlider('web',100);
  ready.checkSlider('player',null);
  assert.match(ready.nodes['web-help'].textContent,/before/i);
  await ready.drag('web',71,38,19,0);
  assert.equal(empty.percent,0);
  ready.checkSlider('web',0);
  await ready.drag('web',51,73,100);
  assert.equal(empty.percent,100);
  ready.checkSlider('web',100);
  assert.deepEqual(ready.calls.map(c => c.args[1]),[null,71,0,51,100]);
  ready.checkTargets();
  for (const id of ['web','player']) {
    const tag = html.split('<input id="'+id+'"')[1].split('>')[0];
    assert.match(tag, /min="0" max="200" step="1" value="100"/);
  }
  await ready.drag('web',200);
  ready.checkSlider('web',200);
  await ready.nodes['web-native'].onclick();
  ready.checkSlider('web',100);
  const reset = await popup(namespace,[frame(0,{player:30})]);
  await reset.nodes['player-native'].onclick();
  reset.checkSlider('player',100);

  const top = frame(0,{percent:56, count:1}), sub = frame(9,{mode:'strict', percent:92, count:2, player:18});
  const mixed = await popup(namespace, [sub, frame(12,{missing:true}), top, frame(4,{denied:true})]);
  mixed.checkMode('auto');
  mixed.checkSlider('web','Mixed');
  mixed.checkSlider('player',18);
  assert.match(mixed.status.textContent,/3 Web Audio contexts/);
  assert.match(mixed.status.textContent,/Limited frame access/i);
  await mixed.drag('web',35,20,0);
  mixed.checkSlider('web',0);
  assert.deepEqual([top.percent,sub.percent,sub.player],[0,0,18]);
  await mixed.drag('player',64);
  assert.deepEqual([top.player,sub.player],[null,64]);
  assert.deepEqual(mixed.calls.filter(c=>c.args[2]!=null).map(c=>c.target),[{tabId:77,frameIds:[9]}]);
  for (const mode of ['strict','off','auto']) {
    await mixed.mode(mode);
    mixed.checkMode(mode);
    assert.deepEqual([top.mode,sub.mode],[mode,mode]);
    mixed.checkSlider('web',0);
    mixed.checkSlider('player',64);
  }
  await mixed.drag('web',36,52,100);
  assert.deepEqual([top.percent,sub.percent],[100,100]);
  mixed.checkSlider('web',100);
  mixed.checkTargets();

  // Two Web Audio levels and one embedded media player. Muting either
  // control must leave the other untouched, even under Strict protection.
  const host = frame(0,{percent:29,count:1});
  const embedded = frame(6,{player:37,percent:81,count:1});
  const pages = [embedded,host];
  const both = await popup(namespace,pages);
  await both.mode('strict');
  await both.toggle('player');
  both.checkSlider('player',0);
  both.checkSlider('web','Mixed');
  assert.deepEqual([embedded.player,embedded.percent,host.percent],[0,81,29]);
  await both.toggle('web');
  both.checkSlider('web',0);
  both.checkSlider('player',0);
  assert.deepEqual([embedded.player,embedded.percent,host.percent],[0,0,0]);
  const reopened = await popup(namespace,pages);
  reopened.checkMode('strict');
  reopened.checkSlider('player',0);
  reopened.checkSlider('web',0);
  await reopened.toggle('player');
  reopened.checkSlider('player',37);
  reopened.checkSlider('web',0);
  await reopened.toggle('web');
  reopened.checkSlider('player',37);
  reopened.checkSlider('web','Mixed');
  assert.deepEqual([embedded.player,embedded.percent,host.percent],[37,81,29]);
  for (const [panel,command] of [[both,'mute'],[reopened,'unmute']]) {
    assert.deepEqual(panel.calls.filter(c=>c.args[2]!==null),[
      {target:{tabId:77,frameIds:[6]},args:[null,null,command,null],world:'MAIN'}
    ]);
    assert.deepEqual(panel.calls.filter(c=>c.args[1]!==null),[
      {target:{tabId:77,allFrames:true},args:[null,command,null,null],world:'MAIN'}
    ]);
    panel.checkTargets();
  }

  const mainMedia = frame(0,{player:40,percent:100}), other = frame(8,{player:91});
  const media = await popup(namespace,[other,mainMedia]);
  media.checkSlider('player',40);
  media.checkSlider('web',null);
  await media.drag('player',0);
  assert.deepEqual([mainMedia.player,other.player],[0,91]);
  media.checkSlider('player',0);
  assert.deepEqual(media.calls[1].target.frameIds,[0]);
  await media.toggle('player');
  media.checkSlider('player',40);
  assert.deepEqual([mainMedia.player,other.player],[40,91]);
  await media.toggle('player');
  assert.deepEqual([mainMedia.player,other.player],[0,91]);
  const ambiguous = await popup(namespace,[frame(2,{player:75}),frame(0),frame(5,{player:70})]);
  ambiguous.checkSlider('player',null);
  ambiguous.checkSlider('web',null);
  ambiguous.checkMode('auto');
  const unavailable = await popup(namespace,[frame(0,{player:220, percent:80, count:-1})]);
  unavailable.checkSlider('player',null);
  unavailable.checkSlider('web',null);

  const fallback = await popup(namespace,[top,sub],{rejectAllFrames:true});
  assert.match(fallback.status.textContent,/Limited frame access/i);
  fallback.checkSlider('web',100);
  fallback.checkSlider('player',null);
  await fallback.drag('web',77);
  await fallback.toggle('web');
  fallback.checkSlider('web',0);
  assert.deepEqual([top.percent,sub.percent],[0,100]);
  await fallback.toggle('web');
  fallback.checkSlider('web',77);
  await fallback.mode('strict');
  assert.deepEqual([top.percent,sub.percent,top.mode,sub.mode],[77,100,'strict','auto']);
  assert.equal(fallback.calls.filter(c=>c.target.allFrames).length,1);
  fallback.checkTargets();
  for (const denied of [await popup(namespace,[top],{denied:true}),await popup(namespace,[sub])]) {
    denied.checkMode(null);
    denied.checkSlider('player',null);
    denied.checkSlider('web',null);
    assert.match(denied.status.textContent,/site access/i);
  }
  // A denied frame must not hide a permitted player after Refresh or seeking.
  const frames = [frame(0),frame(4,{denied:true})];
  const controls = await popup(namespace,frames);
  controls.checkSlider('player',null);
  const late = frame(3,{missing:true,player:43});
  late.video.paused = true;
  frames.push(late);
  const {refresh,playback,step,back,forward,pip} = controls.nodes;
  await refresh.onclick();
  controls.checkSlider('player',43);
  assert.equal(playback['data-action'],'play');
  assert.equal(step.disabled,false);
  await forward.onclick();
  assert.equal(late.video.currentTime,35);
  step.value = '30';
  step.onchange();
  await forward.onclick();
  assert.equal(late.video.currentTime,60);
  await back.onclick();
  await back.onclick();
  assert.equal(late.video.currentTime,0);
  assert.deepEqual(step.options.map(o=>o.value),['5','10','20','30','40','60']);
  late.video.duration = 180;
  step.value = '60';
  step.onchange();
  await forward.onclick();
  assert.equal(late.video.currentTime,60);
  await back.onclick();
  assert.equal(late.video.currentTime,0);
  assert.equal(late.video.paused,true);
  await playback.onclick();
  assert.equal(playback['data-action'],'pause');
  await pip.onclick();
  assert.equal(pip['aria-pressed'],'true');
  await refresh.onclick();
  assert.equal(late.video.paused,false);
  controls.checkSlider('player',43);
  console.log('PASS mocked '+namespace+' popup, refresh, playback, seek, PiP, independent mute and restore after reopening, unordered frames, preselection, rapid input, player targeting, modes, denied access and fallback');
}
(async () => { await test('browser'); await test('chrome'); })().catch(e => {console.error(e);process.exitCode=1;});
