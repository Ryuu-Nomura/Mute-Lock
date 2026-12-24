'use strict';
// node tests/popup-check.cjs [unpacked extension directory]
// Simulate the popup separately from each frame. Run the actual serialized
// executeScript function in those frames, without access to popup globals.
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || path.resolve(__dirname, '..'));
const html = fs.readFileSync(path.join(root, 'panel.html'), 'utf8');
const script = new vm.Script(fs.readFileSync(path.join(root, 'panel.js'), 'utf8'), {filename: 'panel.js'});
const modes = ['auto', 'strict', 'off'];
function element(tag = '') {
  return {
    disabled: /\bdisabled\b/.test(tag), hidden: /\bhidden\b/.test(tag),
    value: tag.match(/value="(\d+)"/)?.[1] ?? '', textContent: '',
    setAttribute(key, value) { this[key] = String(value); },
    removeAttribute(key) { delete this[key]; }
  };
}
function frame(frameId, init = {}) {
  const state = {frameId, mode: 'auto', percent: null, count: 0, player: null, ...init};
  const window = {};
  if (!state.missing) {
    window[Symbol.for('mute-lock.panel.v1')] = mode => {
      if (modes.includes(mode)) state.mode = mode;
      return state.mode;
    };
    if (state.percent !== null) window[Symbol.for('mute-lock.web-audio.v1')] = percent => {
      if (percent !== null) state.percent = percent;
      return {percent: state.percent, count: state.count};
    };
    window[Symbol.for('mute-lock.media.v1')] = level => {
      if (level !== null && state.player !== null) state.player = level;
      return state.player;
    };
  }
  state.context = vm.createContext({window});
  return state;
}

async function popup(namespace, frames, flags = {}) {
  const nodes = Object.fromEntries(Array.from(html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g),
    m => [m[1], element(m[0])]));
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
    tabs: {async query(opts) {
      queries++;
      return opts.active && opts.currentWindow ? [{id:77}] : [];
    }},
    scripting: {async executeScript({target, func, args, world}) {
      calls.push({target:structuredClone(target), args:structuredClone(args), world});
      if (flags.denied || (target.allFrames && flags.rejectAllFrames)) throw Error('No permission');
      // Permit several input events to arrive while the first reply is pending.
      await new Promise(resolve => setImmediate(resolve));
      const selected = frames.filter(f => target.allFrames || (target.frameIds ?? [0]).includes(f.frameId));
      return selected.map(f => {
        const frameId = f.frameId;
        if (f.denied) return {frameId, error: {message:'No permission'}};
        const result = vm.runInContext('('+func.toString()+')(...'+JSON.stringify(args)+')', f.context);
        return {frameId, result:structuredClone(result)};
      });
    }}
  };
  await script.runInNewContext({document, [namespace]:api});
  return {
    nodes, status, buttons, calls,
    mode(name) { return buttons.find(b => b.dataset.mode === name).onclick(); },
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
      if (value === null) return;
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
  assert.deepEqual(mixed.calls.filter(c=>c.args[2]!==null).map(c=>c.target),[{tabId:77,frameIds:[9]}]);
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

  const mainMedia = frame(0,{player:40,percent:100}), other = frame(8,{player:91});
  const media = await popup(namespace,[other,mainMedia]);
  media.checkSlider('player',40);
  media.checkSlider('web',null);
  await media.drag('player',0);
  assert.deepEqual([mainMedia.player,other.player],[0,91]);
  media.checkSlider('player',0);
  assert.deepEqual(media.calls[1].target.frameIds,[0]);
  const ambiguous = await popup(namespace,[frame(2,{player:75}),frame(0),frame(5,{player:70})]);
  ambiguous.checkSlider('player',null);
  ambiguous.checkSlider('web',null);
  ambiguous.checkMode('auto');
  const unavailable = await popup(namespace,[frame(0,{player:120, percent:80, count:-1})]);
  unavailable.checkSlider('player',null);
  unavailable.checkSlider('web',null);

  const fallback = await popup(namespace,[top,sub],{rejectAllFrames:true});
  assert.match(fallback.status.textContent,/Limited frame access/i);
  fallback.checkSlider('web',100);
  fallback.checkSlider('player',null);
  await fallback.drag('web',77);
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
  console.log('PASS mocked '+namespace+' popup, unordered frames, preselection, rapid input, player targeting, modes, denied access and fallback');
}
(async () => { await test('browser'); await test('chrome'); })().catch(e => {console.error(e);process.exitCode=1;});
