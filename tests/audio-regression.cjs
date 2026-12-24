'use strict';
// node tests/audio-regression.cjs [unpacked extension directory]
// Emulate the Web Audio graph and record the final target of each ramp.
// No game-specific API, browser automation, or audio synthesis is involved.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || path.resolve(__dirname, '..'));
const filename = path.join(root, 'web-audio.js');
const script = new vm.Script(fs.readFileSync(filename, 'utf8'), { filename });
const panelKey = Symbol.for('mute-lock.panel.v1');
const audioKey = Symbol.for('mute-lock.web-audio.v1');

function page(storage = new Map()) {
  let mode = 'auto';
  class AudioParam {
    constructor(context) { this.context = context; this.value = 1; }
    setValueAtTime(value, time) {
      assert.ok(Number.isFinite(value) && Number.isFinite(time));
      this.value = value;
      return this;
    }
    setTargetAtTime(value, time) { return this.setValueAtTime(value, time); }
    linearRampToValueAtTime(value, time) { return this.setValueAtTime(value, time); }
    cancelScheduledValues() { return this; }
    cancelAndHoldAtTime() { return this; }
  }
  class AudioNode {
    constructor(context, outputs = 1) {
      this.context = context;
      this.numberOfInputs = 1;
      this.numberOfOutputs = outputs;
      this.links = [];
      this.calls = [];
    }
    validate(dst, output, input) {
      if (!(dst instanceof AudioNode || dst instanceof AudioParam)) throw new TypeError('Bad destination');
      if (dst.context !== this.context) throw new DOMException('Mixed contexts', 'InvalidAccessError');
      if (output >= this.numberOfOutputs || input >= dst.numberOfInputs)
        throw new DOMException('Index out of range', 'IndexSizeError');
    }
    connect(dst, output = 0, input = 0) {
      this.calls.push(['connect', ...arguments]);
      this.validate(dst, output, input);
      if (!this.links.some(e => e.dst === dst && e.output === output && e.input === input))
        this.links.push({dst, output, input});
      return dst instanceof AudioNode ? dst : undefined;
    }
    disconnect(dst, output, input) {
      this.calls.push(['disconnect', ...arguments]);
      if (!arguments.length) { this.links = []; return; }
      if (typeof dst === 'number') {
        if (dst >= this.numberOfOutputs) throw new DOMException('Invalid output', 'IndexSizeError');
        this.links = this.links.filter(e => e.output !== dst);
        return;
      }
      this.validate(dst, output, input);
      const filtered = this.links.filter(e => e.dst !== dst ||
        (output !== undefined && output !== e.output) || (input !== undefined && input !== e.input));
      if (filtered.length === this.links.length) throw new DOMException('No matching connection', 'InvalidAccessError');
      this.links = filtered;
    }
  }
  class GainNode extends AudioNode {
    constructor(context) { super(context); this.gain = new AudioParam(context); }
  }
  class AudioDestinationNode extends AudioNode {
    constructor(context) { super(context, 0); this.channelCount = 2; }
  }
  class BaseAudioContext extends EventTarget {
    constructor() {
      super();
      this.currentTime = 3.4;
      this._state = 'running';
      this.suspensions = 0;
      this.destination = new AudioDestinationNode(this);
    }
    get state() { return this._state; }
    createGain() { return new GainNode(this); }
    change(state) { this._state = state; this.dispatchEvent(new Event('statechange')); }
  }
  class AudioContext extends BaseAudioContext {
    async suspend() {
      if (this.state === 'closed') throw new DOMException('Already closed', 'InvalidStateError');
      this.suspensions++;
      this.change('suspended');
    }
    async resume() { this.change('running'); }
    async close() { this.change('closed'); }
  }
  class OfflineAudioContext extends BaseAudioContext {
    async suspend(when) { this.when = when; this.suspensions++; }
  }
  const document = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  const events = new EventTarget();
  const win = {
    document, location: new URL('https://generic.example.test/listen'),
    dispatchEvent: events.dispatchEvent.bind(events),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    Event, performance, DOMException, AudioNode, AudioParam, GainNode, AudioDestinationNode,
    AudioContext, BaseAudioContext, OfflineAudioContext,
    MediaStreamAudioSourceNode: class extends AudioNode {},
    MediaStreamTrackAudioSourceNode: class extends AudioNode {},
    MediaStreamAudioDestinationNode: class extends AudioNode {},
    sessionStorage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, String(value)); }
    },
    [panelKey]: () => mode
  };
  win.self = win.window = win.top = win;
  const context = vm.createContext(win);
  const run = () => script.runInContext(context);
  run();
  const control = win[audioKey];
  assert.equal(typeof control, 'function', 'Missing generic Web Audio control');
  return {
    win, run, control, storage, mode(value) { mode = value; },
    hide(hidden) {
      document.hidden = hidden;
      document.visibilityState = hidden ? 'hidden' : 'visible';
      events.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('visibilitychange'));
    }
  };
}

function masterFor(source, level) {
  const {context} = source;
  const master = source.links[0]?.dst;
  assert.notEqual(master, context.destination, 'no direct bypass');
  assert.ok(master?.gain, 'master GainNode missing');
  assert.equal(master.context, context);
  assert.equal(master.links.length, 1);
  assert.equal(master.links[0].dst, context.destination);
  assert.ok(Math.abs(master.gain.value - level / 100) < 1e-6, 'unexpected master level');
  return master;
}

async function main() {
  const p = page();
  const {AudioContext, AudioNode, OfflineAudioContext} = p.win;
  const {connect, disconnect} = AudioNode.prototype;
  const {suspend} = AudioContext.prototype;
  p.run();
  assert.equal(p.win[audioKey], p.control);
  assert.equal(AudioNode.prototype.connect, connect);
  assert.equal(AudioNode.prototype.disconnect, disconnect);
  assert.equal(AudioContext.prototype.suspend, suspend);
  assert.equal(p.control(null).count, 0);
  assert.equal(p.control(null).percent, 100);
  p.control(31);
  const first = new AudioContext(), second = new AudioContext();
  const source = new AudioNode(first, 2), bus = first.createGain();
  bus.gain.value = .47;
  assert.equal(source.connect(bus), bus);
  assert.equal(source.connect(bus.gain, 1), undefined);
  assert.equal(source.links[1].dst, bus.gain);
  assert.equal(p.control(null).count, 0);
  source.disconnect(bus.gain, 1);
  assert.equal(source.links.length, 1);
  assert.equal(bus.connect(first.destination), first.destination);
  const master = masterFor(bus, 31);
  assert.equal(p.control(null).count, 1);
  assert.equal(source.connect(first.destination, 1, 0), first.destination);
  assert.deepEqual(source.calls.at(-1), ['connect', master, 1, 0]);
  source.connect(first.destination, 1, 0);
  assert.equal(source.links.length, 2);
  assert.equal(source.links[1].dst, master);
  assert.equal(source.disconnect(first.destination, 1, 0), undefined);
  assert.deepEqual(source.calls.at(-1), ['disconnect', master, 1, 0]);
  assert.equal(source.links.length, 1);
  assert.equal(source.links[0].dst, bus);
  assert.throws(() => source.disconnect(first.destination, 1), {name:'InvalidAccessError'});
  assert.throws(() => source.connect(second.destination), {name:'InvalidAccessError'});
  assert.throws(() => source.connect(first.destination, 2), {name:'IndexSizeError'});
  assert.throws(() => source.connect(first.destination, 0, 1), {name:'IndexSizeError'});
  assert.throws(() => source.connect(null), {name:'TypeError'});
  source.disconnect(0);
  assert.equal(source.links.length, 0);
  source.connect(bus);
  source.disconnect();
  assert.equal(source.links.length, 0);
  assert.equal(p.control(null).count, 1);
  console.log('PASS native return values, indexes, overloads, errors, repeated injection and master sharing');

  p.control(0);
  const late = second.createGain();
  late.connect(second.destination);
  assert.notEqual(masterFor(late, 0), masterFor(bus, 0));
  assert.equal(p.control(null).count, 2);
  assert.equal(bus.gain.value, .47);
  for (const bad of [null, undefined, -1, 201, 31.2, NaN, Infinity, false, '65', {}])
    assert.equal(p.control(bad).percent, 0, 'invalid volume must leave zero intact');
  assert.equal(page(p.storage).control(null).percent, 0);
  assert.equal(page().control(null).percent, 100);
  assert.equal(page(p.storage).control('unmute').percent, 31, 'recover the last nonzero level after reload');
  for (const level of [1, 49, 100, 101, 150, 200]) {
    p.control(level);
    assert.equal(p.control('mute').percent, 0);
    assert.equal(p.control('mute').percent, 0);
    masterFor(bus, 0);
    masterFor(late, 0);
    assert.equal(p.control('unmute').percent, level);
    masterFor(bus, level);
    masterFor(late, level);
    assert.equal(bus.gain.value, .47, 'the site mix stays independent');
  }
  p.control('mute');
  p.control(18);
  assert.equal(p.control('unmute').percent, 18, 'a positive slider change replaces the muted level');
  console.log('PASS Web Audio mute and restore across contexts, reload, and slider changes');
  const blocked = page({get(){throw Error('denied');}, set(){throw Error('denied');}});
  assert.equal(blocked.control(42).percent, 42);
  assert.equal(blocked.control(null).percent, 42);
  assert.equal(blocked.control('mute').percent, 0);
  assert.equal(blocked.control('unmute').percent, 42);
  for (const mode of ['off', 'auto', 'strict']) {
    p.mode(mode);
    const chosen = {off: 58, auto: 35, strict: 82}[mode];
    assert.equal(p.control(chosen).percent, chosen);
    masterFor(late, chosen);
    masterFor(bus, chosen);
    assert.equal(page(p.storage).control(null).percent, chosen);
    await first.suspend();
    assert.equal(first.state, 'suspended', mode+' visible suspend');
    await first.resume();
    const prior = first.suspensions;
    p.hide(true);
    const result = first.suspend();
    assert.equal(typeof result.then, 'function');
    assert.equal(await result, undefined);
    assert.equal(first.state, mode === 'off' ? 'suspended' : 'running');
    assert.equal(first.suspensions, prior + Number(mode === 'off'));
    const noSpeaker = new AudioContext();
    const internal = noSpeaker.createGain();
    internal.connect(noSpeaker.createGain());
    await noSpeaker.suspend();
    assert.equal(noSpeaker.state, 'suspended');
    p.hide(false);
    if (mode === 'off') await first.resume();
  }
  console.log('PASS multiple contexts, zero and invalid input, storage, visible pauses and hidden Auto, Strict and Off');

  const offline = new OfflineAudioContext();
  const offlineNode = offline.createGain();
  offlineNode.connect(offline.destination);
  assert.equal(offlineNode.links[0].dst, offline.destination);
  p.hide(true);
  await offline.suspend(6.2);
  assert.equal(offline.when, 6.2);
  assert.equal(p.control(null).count, 2);
  await first.close();
  assert.equal(p.control(null).count, 1);
  await assert.rejects(first.suspend(), {name:'InvalidStateError'});
  p.control(12);
  masterFor(late, 12);
  await second.close();
  assert.equal(p.control(null).count, 0);
  console.log('PASS offline rendering and closed-context cleanup');

  const split = new AudioContext(), src = new AudioNode(split, 2);
  src.connect(split.destination, 0);
  src.connect(split.destination, 1);
  src.connect(split.destination, 1);
  src.disconnect(0);
  await split.suspend();
  assert.equal(split.state, 'running', 'one speaker connection remains');
  src.disconnect(split.destination, 1);
  assert.equal(p.control(null).count, 0, 'duplicate connections have no effect');
  await split.suspend();
  assert.equal(split.state, 'suspended', 'no remaining speaker connection');
  p.control(75);
  await split.resume();
  src.connect(split.destination);
  masterFor(src, 75);
  p.win.dispatchEvent(new Event('pagehide'));
  await split.suspend();
  assert.equal(split.state, 'suspended', 'allow page teardown');
  p.win.dispatchEvent(new Event('pageshow'));
  await split.suspend();
  assert.equal(split.state, 'suspended', 'do not revive suspended contexts');
  await split.resume();
  await split.suspend();
  assert.equal(split.state, 'running', 'protection restored after pageshow');
  src.disconnect();
  assert.equal(p.control(null).count, 0);
  console.log('PASS partial disconnects, duplicate calls, all-output disconnects, reconnect and navigation');

  for (const name of ['MediaStreamAudioSourceNode', 'MediaStreamTrackAudioSourceNode',
    'MediaStreamAudioDestinationNode']) {
    const ctx = new AudioContext(), monitor = ctx.createGain(), live = new p.win[name](ctx);
    if (name === 'MediaStreamAudioDestinationNode') {
      assert.equal(monitor.connect(live), live);
      assert.equal(monitor.links[0].dst, live);
    } else {
      assert.equal(live.connect(monitor), monitor);
      assert.equal(live.links[0].dst, monitor);
    }
    monitor.connect(ctx.destination);
    await ctx.suspend();
    assert.equal(ctx.state, 'suspended', 'allow suspension for ' + name);
    await ctx.close();
  }
  console.log('PASS stream inputs and recording destinations retain native suspension');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
