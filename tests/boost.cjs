'use strict';
// node tests/boost.cjs [unpacked extension directory]
// Run the page script against a silent graph. Record connections and final gain targets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.resolve(process.argv[2] || path.join(__dirname, '..'), 'web-audio.js');
const script = new vm.Script(fs.readFileSync(file, 'utf8'), {filename:file});

function page({resume} = {}) {
  const contexts = [], sources = new Map();
  class AudioNode {
    constructor(context) { this.context = context; this.outputs = new Set(); }
    connect(node) {
      assert.equal(node.context, this.context);
      this.outputs.add(node);
      return node;
    }
    disconnect(node) { if (node) this.outputs.delete(node); else this.outputs.clear(); }
  }
  class AudioContext extends EventTarget {
    constructor() {
      super();
      contexts.push(this);
      this.destination = new AudioNode(this);
      this.currentTime = 1;
      this.state = 'suspended';
    }
    async resume() { if (resume) await resume(); this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
    createGain() {
      const node = new AudioNode(this);
      node.gain = {
        value: 1,
        cancelScheduledValues() { return this; },
        setValueAtTime(value) { this.value = value; return this; },
        setTargetAtTime(value) { return this.setValueAtTime(value); },
        linearRampToValueAtTime(value) { return this.setValueAtTime(value); }
      };
      return node;
    }
    createMediaElementSource(m) {
      if (sources.has(m)) throw new DOMException('Already connected', 'InvalidStateError');
      const source = new AudioNode(this);
      sources.set(m, source);
      return source;
    }
  }
  const location = new URL('https://media.example.test/watch');
  const m = Object.assign(new EventTarget(), {
    localName:'video', isConnected:true, readyState:4, volume:.38, muted:false,
    currentSrc:'blob:' + location.origin + '/movie', crossOrigin:null, mediaKeys:null, srcObject:null
  });
  let target = m, previous = m.volume;
  const win = {
    URL, location, AudioContext, AudioNode, DOMException, setTimeout, clearTimeout,
    document: Object.assign(new EventTarget(), {hidden:false, baseURI:location.href}),
    addEventListener() {},
    [Symbol.for('mute-lock.panel.v1')]: () => 'auto',
    [Symbol.for('mute-lock.target.v2')]: () => target,
    [Symbol.for('mute-lock.media.v1')](level) {
      if (level === 0 || level === 'mute') {
        if (!m.muted) previous = m.volume;
        m.muted = true;
      } else if (level === 'unmute') {
        m.volume = previous;
        m.muted = false;
      } else if (Number.isInteger(level)) {
        assert.ok(level > 0 && level <= 100, 'native volume cannot exceed 100%');
        m.volume = level / 100;
        m.muted = false;
      }
      return m.muted ? 0 : Math.round(m.volume * 100);
    }
  };
  win.window = win.self = win.top = win;
  const context = vm.createContext(win);
  const install = () => script.runInContext(context);
  install();
  const boost = win[Symbol.for('mute-lock.boost.v1')];
  assert.ok(boost, 'missing player gain controls');
  return {
    m, contexts, sources, install, AudioContext, boost,
    web: win[Symbol.for('mute-lock.web-audio.v1')],
    changePlayer() { target = null; },
    async set(value, expected = value) {
      assert.equal(await boost.set(m, value), expected);
      m.dispatchEvent(new Event('volumechange'));
      assert.equal(boost.level(m), expected);
    }
  };
}

function gainFor(source) {
  assert.equal(source.outputs.size, 1);
  const [node] = source.outputs;
  assert.ok(node.gain, 'missing gain node');
  assert.equal(node.outputs.size, 1);
  assert.ok(node.outputs.has(source.context.destination), 'unexpected second gain stage');
  return node.gain;
}

async function main() {
  const p = page();
  const {m, boost} = p;
  assert.equal(boost.level(m), 38);
  for (const level of [1, 50, 100, 0, 37]) await p.set(level);
  for (const invalid of [-1, 100.5, 201, Infinity, '150']) await p.set(invalid, 37);
  await p.set('mute', 0);
  await p.set('unmute', 37);
  assert.equal(p.contexts.length, 0, 'normal volume must not allocate an audio context');

  await p.set(101);
  const gain = gainFor(p.sources.get(m));
  assert.equal(p.web(null).count, 0, 'private player gain counted as site audio');
  assert.equal(p.contexts.length, 1);
  p.install();
  for (const level of [101, 150, 200, 100, 150]) {
    await p.set(level);
    assert.equal(m.volume, 1);
    assert.equal(gain.value, level / 100);
    assert.equal(p.contexts.length, 1);
  }
  await p.set('mute', 0);
  await p.set('unmute', 150);
  assert.equal(gain.value, 1.5);
  const site = new p.AudioContext();
  const bus = site.createGain();
  bus.connect(site.destination);
  assert.equal(p.web(0).count, 1);
  assert.equal(gainFor(bus).value, 0);
  assert.equal(gain.value, 1.5);
  await p.set(200);
  assert.equal(gainFor(bus).value, 0);
  p.web(200);
  assert.equal(gainFor(bus).value, 2);
  assert.equal(gain.value, 2);
  await p.set(0);
  await p.set('unmute', 200);
  assert.equal(gain.value, 2);
  m.volume = .41;
  m.dispatchEvent(new Event('volumechange'));
  assert.equal(boost.level(m), 41);
  assert.equal(gain.value, 1, 'site volume change must clear amplification');
  await p.set(150);
  m.dispatchEvent(new Event('loadstart'));
  assert.equal(boost.level(m), 100);
  assert.equal(gain.value, 1, 'a new source must start without the previous boost');
  await p.set(150);
  await p.set(49);
  assert.equal(gain.value, 1);
  assert.equal(m.volume, .49);
  console.log('PASS native levels, 101–200% gain, mute restore, independent Web Audio and site controls');

  for (const options of [{currentSrc:'https://cdn.example.org/video.mp4'}, {mediaKeys:{}},
      {readyState:0}, {isConnected:false}, {srcObject:{}}, {mozAudioCaptured:true}]) {
    const test = page();
    Object.assign(test.m, options);
    assert.equal(typeof await test.boost.set(test.m, 150), 'string');
    assert.equal(test.sources.size, 0, 'unsupported media must stay on its native route');
    assert.equal(test.boost.level(test.m), 38);
    await test.set(76);
  }
  const failed = page({resume() { throw new DOMException('Blocked', 'NotAllowedError'); }});
  assert.equal(typeof await failed.boost.set(failed.m, 200), 'string');
  assert.equal(failed.sources.size, 0, 'a blocked context must never take over playback');
  assert.equal(failed.boost.level(failed.m), 38);
  const changed = page();
  changed.changePlayer();
  assert.equal(await changed.boost.set(changed.m, 150), null);
  assert.equal(changed.sources.size, 0);
  assert.equal(changed.m.volume, .38);
  const swapped = page({resume() { swapped.changePlayer(); }});
  assert.equal(typeof await swapped.boost.set(swapped.m, 150), 'string');
  assert.equal(swapped.sources.size, 0, 'player changed while waiting for audio activation');
  assert.equal(swapped.m.volume, .38);
  console.log('PASS non-CORS, protected media, blocked activation and stale player safety');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
