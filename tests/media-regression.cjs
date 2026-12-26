'use strict';
// Run with node tests/media-regression.cjs [unpacked extension directory].
// A new mock DOM and new media prototype per page, with Web Audio absent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const scripts = manifest.content_scripts.flatMap(group => group.js || [])
  .map(filename => new vm.Script(read(filename), {filename}));
assert.ok(scripts.length);

function events() {
  const handlers = new Map();
  return {
    addEventListener(name, callback) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(callback);
    },
    removeEventListener(name, callback) {handlers.get(name)?.delete(callback);},
    emit(type, target, extra = {}) {
      const event = {type, target, composedPath: () => [target], preventDefault(){},
        stopImmediatePropagation(){}, isTrusted: true, ...extra};
      for (const fn of handlers.get(type) || []) fn(event);
    }
  };
}

function page(url = 'https://media.example.org/watch', storage = new Map()) {
  let now = 0;
  const media = [], appended = [];
  class Element {
    constructor(tag) {this.localName = tag; this.style = {}; this.classList = new Set();}
    setAttribute(key, value) {this[key] = value;}
    append(...nodes) {appended.push(...nodes);}
    appendChild(node) {this.append(node);return node;}
    remove() {}
    closest(sel) {
      if (this.preview && sel.includes('.preview-card')) return this;
      if (this.main && sel.includes('#movie_player')) return this;
      if (this.control && sel.includes('.ytp-mute-button')) return this;
      return null;
    }
    getBoundingClientRect() {return {width: 640, height: 360, bottom: 360};}
    checkVisibility() {return true;}
  }
  class MediaStream {}
  class HTMLMediaElement extends Element {
    constructor(type, options = {}) {
      super(type);
      Object.assign(this, {isConnected:true, paused:false, controls:true,
        _muted:false, _defaultMuted:false, _volume:0.37, srcObject:null}, options);
    }
    get muted() {return this._muted;}
    set muted(v) {this._muted = Boolean(v);}
    get defaultMuted() {return this._defaultMuted;}
    set defaultMuted(v) {this._defaultMuted = Boolean(v);}
    get volume() {return this._volume;}
    set volume(v) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1) throw new RangeError('Volume');
      this._volume = n;
    }
  }
  const native = Object.getOwnPropertyDescriptors(HTMLMediaElement.prototype);
  const document = Object.assign(events(), {hidden:false, visibilityState:'visible',
    body:new Element('body'), documentElement:new Element('html'),
    createElement:tag => new Element(tag),
    querySelectorAll:sel => media.filter(m => m.isConnected && sel.split(',').includes(m.localName))
  });
  const win = Object.assign(events(), {document, location:new URL(url), HTMLMediaElement, MediaStream, Element,
    innerWidth:1280, innerHeight:720,
    performance:{now:()=>now}, setTimeout:()=>0, clearTimeout(){},
    sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v))},
    MutationObserver:class { observe(){} disconnect(){} }
  });
  win.window = win.self = win.top = win;
  const context = vm.createContext(win);
  for (const script of scripts) script.runInContext(context);
  const mode = win[Symbol.for('mute-lock.panel.v1')];
  assert.equal(typeof mode, 'function');
  return {document,win,native,mode,storage,appended,
    expire(){now += 1000;},
    add(type, opts) {
      const m = new HTMLMediaElement(type, opts);
      media.push(m);
      document.emit(m.paused?'loadedmetadata':'playing',m);
      return m;
    },
    muteShortcut(m, trusted=true) {win.emit('keydown',m,{key:'m',code:'KeyM',isTrusted:trusted});}
  };
}
for (const type of ['audio','video']) {
  const page1 = page();
  const {document,win,native,mode}=page1;
  assert.equal(mode(),'auto');
  const player = page1.add(type);
  player.muted = true;
  player.defaultMuted = true;
  assert.equal(player.muted,false);
  assert.equal(player.defaultMuted,false);
  for (const zero of [0,'0',false,null]) {
    player.volume = zero;
    assert.equal(player.volume,.37);
  }
  player.volume = .14;
  assert.equal(player.volume,.14);
  assert.throws(()=>{player.volume=1.1;},RangeError);
  native.muted.set.call(player,true);
  native.volume.set.call(player,0);
  document.emit('volumechange',player);
  assert.equal(player.volume,.14);
  assert.equal(player.muted,false);

  page1.muteShortcut(player,false);
  player.muted=true;
  assert.equal(player.muted,false,'untrusted input was ignored');
  page1.muteShortcut(player);
  page1.expire();
  player.muted=true;
  assert.equal(player.muted,false,'expired gesture was ignored');
  page1.muteShortcut(player);
  player.muted=true;
  assert.equal(player.muted,true);
  page1.expire();
  player.muted=false;
  assert.equal(player.muted,true,'manual mute remains in effect');
  page1.muteShortcut(player);
  player.muted=false;
  assert.equal(player.muted,false);
  win.emit('pointerdown',player,{clientY:350});
  player.volume=0;
  assert.equal(player.volume,0,'manual zero level accepted');

  assert.equal(mode('strict'),'strict');
  const strictLevel = player.volume;
  assert.ok(strictLevel>0,'Strict restores a positive level after a manual zero');
  page1.muteShortcut(player);
  player.muted=true;
  win.emit('pointerdown',player,{clientY:350});
  player.volume=0;
  assert.equal(player.muted,false);
  assert.equal(player.volume,strictLevel);
  assert.equal(mode('off'),'off');
  player.muted=true;
  player.defaultMuted=true;
  player.volume=0;
  document.emit('volumechange',player);
  assert.equal(player.muted,true);
  assert.equal(player.defaultMuted,true);
  assert.equal(player.volume,0);
  assert.equal(page(undefined,page1.storage).mode(),'off','saved Off applies after reload');
  console.log('PASS',type,'automatic changes, saved setters, trusted/untrusted/expired input, Strict, Off, reload');
}
{
  const pg = page();
  const silent = pg.add('video',{_muted:true});
  const local = pg.add('video',{srcObject:new pg.win.MediaStream()});
  local.muted=true;
  assert.equal(silent.muted,true);
  assert.equal(local.muted,true);
  const ordinary=pg.add('audio');
  pg.win.emit('keydown',ordinary,{altKey:true,shiftKey:true,code:'KeyU'});
  assert.equal(pg.mode(),'strict');
  assert.equal(local.muted,true);
  pg.win.emit('keydown',ordinary,{altKey:true,shiftKey:true,code:'KeyL'});
  assert.equal(pg.mode(),'off');
  pg.win.emit('keydown',ordinary,{altKey:true,shiftKey:true,code:'KeyL'});
  assert.equal(pg.mode(),'auto');
  console.log('PASS muted autoplay, local MediaStream and mode shortcuts');
}
for (const site of ['https://www.youtube.com/watch?v=sample','https://www.twitch.tv/example']) {
  const pg=page(site);
  const preview=pg.add('video',{preview:true,_muted:true});
  const player=pg.add('video',{main:true});
  player.volume=.43;
  player.muted=true;
  player.volume=0;
  assert.equal(player.muted,false);
  assert.equal(player.volume,.43);
  assert.equal(preview.muted,true);
  player.isConnected=false;
  const replacement=pg.add('video',{main:true,_muted:true,_volume:1});
  assert.equal(replacement.muted,false);
  assert.equal(replacement.volume,.43);
  pg.muteShortcut(replacement);
  replacement.muted=true;
  assert.equal(replacement.muted,true);
  pg.expire();
  replacement.isConnected=false;
  const next=pg.add('video',{main:true,_volume:1});
  assert.equal(next.muted,true);
  assert.equal(next.volume,.43);
  pg.muteShortcut(next);
  next.muted=false;
  assert.equal(next.muted,false);
  assert.equal(preview.muted,true);
  console.log('PASS',new URL(site).hostname,'player replacement, saved level, manual mute and preview exclusion');
}
{
  const key = Symbol.for('mute-lock.media.v1');
  const targets = [
    ['https://media.example.org/watch', 'audio', false],
    ['https://media.example.org/watch', 'video', false],
    ['https://www.youtube.com/watch?v=sample', 'video', true],
    ['https://www.twitch.tv/example', 'video', true],
    ...['https://www.twitch.tv/twitch/clip/example','https://clips.twitch.tv/example']
      .flatMap(url => [[url,'video',true],[url,'video',false]])
  ];
  for (const [url, type, main] of targets) {
    const pg = page(url), slider = pg.win[key];
    assert.equal(typeof slider,'function');
    assert.equal(slider(null),null);
    const preview = pg.add('video',{preview:true,_muted:true,_volume:.12});
    const player = pg.add(type,{main,controls:false});
    assert.equal(slider(null),37);
    assert.equal(pg.appended.length,0,'loading a player must not add controls to the page');
    for (const mode of ['auto','strict']) {
      pg.mode(mode);
      // Strict can unmute previews on general sites.
      // Slider operations must leave this pre-existing state unchanged.
      const previewMuted = preview.muted;
      if (mode==='auto' || main || url.includes('twitch.tv/')) assert.equal(previewMuted,true);
      const initialCount = pg.appended.length;
      const oldLevel = player.volume;
      assert.equal(slider(0),0);
      assert.equal(slider(null),0);
      assert.equal(player.muted,true);
      assert.equal(player.volume,oldLevel,'mute preserves the last positive level');
      player.muted = false;
      player.volume = .91;
      assert.equal(player.muted,true,'automatic writes cannot clear popup silence');
      pg.native.muted.set.call(player,false);
      pg.document.emit('volumechange',player);
      assert.equal(player.muted,true,'volumechange recovery preserves popup silence');
      assert.equal(slider(null),0);
      for (const level of [1,45,100]) {
        assert.equal(slider(level),level);
        assert.equal(slider(null),level);
        assert.equal(player.muted,false);
        assert.equal(player.volume,level/100);
        pg.document.emit('volumechange',player);
        assert.equal(slider(null),level);
      }
      for (const bad of [null,undefined,NaN,1.5,-1,101,'0',false])
        assert.equal(slider(bad),100,'invalid slider input must be read-only');
      assert.equal(preview.muted,previewMuted);
      assert.equal(preview.volume,.12);
      assert.equal(player.controls,false);
      assert.equal(pg.appended.length,initialCount,'popup control must stay out of the page');
    }
    assert.ok(pg.appended.every(el=>el.localName==='div' && el.role==='status'),
      'only mode feedback can appear on the page');
    console.log('PASS media slider', url, type, main?'known player':'plain element');
  }
  for (const mode of ['auto','strict']) {
    for (const [url,type,main] of targets) {
      const pg=page(url), control=pg.win[key];
      pg.mode(mode);
      const player=pg.add(type,{main,controls:false});
      // The player can change its level after the popup last read it.
      assert.equal(control(null),37);
      player.volume=.63;
      pg.document.emit('volumechange',player);
      for (let i=0;i<2;i++) {
        assert.equal(control('mute'),0);
        assert.equal(control(null),0);
        assert.equal(player.muted,true);
        assert.equal(player.volume,.63,'repeated mute must leave the native level intact');
      }
      player.muted=false;
      assert.equal(player.muted,true,'a website cannot undo a popup mute');
      pg.native.muted.set.call(player,false);
      pg.document.emit('volumechange',player);
      assert.equal(control(null),0,'the native volumechange handler must also preserve silence');
      assert.equal(control('unmute'),63);
      assert.equal(player.muted,false);
      assert.equal(player.volume,.63);
      assert.equal(control('unmute'),63,'repeated unmute must leave the current level intact');

      assert.equal(control('mute'),0);
      assert.equal(control(19),19,'a positive popup slider change releases mute');
      assert.equal(player.muted,false);
      assert.equal(player.volume,.19);
      assert.equal(control('mute'),0);
      assert.equal(control('unmute'),19,'the new slider level replaces the old one');
      assert.equal(control(0),0);
      assert.equal(control('unmute'),19,'unmute also recovers from a slider zero');
    }
    const pg=page('https://www.twitch.tv/example'), control=pg.win[key];
    pg.mode(mode);
    const outgoing=pg.add('video',{main:true});
    assert.equal(control(26),26);
    assert.equal(control('mute'),0);
    outgoing.isConnected=false;
    const incoming=pg.add('video',{main:true,_volume:1});
    assert.equal(incoming.muted,true,'an incoming Twitch player stays silent during a popup mute');
    assert.equal(control(null),0);
    assert.equal(control('mute'),0);
    assert.equal(control('unmute'),26,'unmute after a player swap restores the previous level');
    assert.equal(incoming.volume,.26);
    assert.equal(incoming.muted,false);
    assert.equal(outgoing.muted,true,'the previous player remains untouched');
    console.log('PASS popup mute, unmute, slider recovery and Twitch player replacement in', mode);
  }
  {
    const pg = page(), slider = pg.win[key];
    const call = pg.add('video',{srcObject:new pg.win.MediaStream()});
    const paused = pg.add('audio',{paused:true});
    assert.equal(slider(0),null,'local calls and paused media are excluded');
    const a = pg.add('audio',{_volume:.84});
    const b = pg.add('video',{_volume:.56});
    assert.equal(slider(null),null,'no ambiguous slider target');
    assert.equal(slider('mute'),null);
    assert.equal(slider('unmute'),null);
    assert.equal(slider(0),null);
    assert.equal(slider(45),null);
    assert.deepEqual([a.volume,b.volume,a.muted,b.muted],[.84,.56,false,false]);
    b.paused=true;
    assert.equal(slider(null),84);
    assert.equal(slider(1),1);
    assert.deepEqual([a.volume,b.volume,call.volume,paused.volume],[.01,.56,.37,.37]);
    assert.equal(pg.appended.length,0);
    console.log('PASS ambiguous players, calls and paused media are excluded');
  }
}
{
  const pg = page('https://www.facebook.com/reel/example');
  const target = pg.win[Symbol.for('mute-lock.target.v2')];
  const transport = pg.win[Symbol.for('mute-lock.transport.v2')];
  function clip(top) {
    return pg.add('video', {controls:false, _muted:true, readyState:4, ended:false,
      getBoundingClientRect: () => ({left:0, right:640, top, bottom:top+360})});
  }
  const first = clip(0);
  clip(1000);
  assert.equal(target(),first);
  first.paused = true;
  assert.equal(transport.state().paused,true);
  first.paused = false;
  assert.equal(transport.state().paused,false);
  assert.equal(first.muted,true);
  const next = clip(360);
  assert.equal(target(),null,'avoid guessing between two equally visible clips');
  first.isConnected = false;
  assert.equal(target(),next);
  console.log('PASS muted Facebook Reel, pause, resume, offscreen clips and player replacement');
}
console.log('PASS HTML media regression checks for Mute Lock',manifest.version,'without Web Audio globals.');
