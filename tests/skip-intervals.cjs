'use strict';
// node tests/skip-intervals.cjs [unpacked extension directory]
// Run panel.js and transport.js in separate contexts with a simulated browser.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(process.argv[2] || path.join(__dirname,'..'));
const load = file => fs.readFileSync(path.join(root,file),'utf8');
const html = load('panel.html');
const panel = new vm.Script(load('panel.js'), {filename:'panel.js'});
const transport = new vm.Script(load('transport.js'), {filename:'transport.js'});
const choices = {seconds:[5,10,20,30,40,60], minutes:[3,10,30,60], hours:[3,6,10]};
const factor = {seconds:1, minutes:60, hours:3600};
const key = 'mute-lock.skip-seconds';

class Option {
  constructor(text, value = text, defaultSelected = false, selected = false) {
    this.text = this.textContent = String(text);
    this.value = String(value);
    this.selected = selected;
    this.defaultSelected = defaultSelected;
  }
}
function element(tag) {
  const attrs = new Map(Array.from(tag.matchAll(/([\w-]+)="([^"]*)"/g),m=>[m[1],m[2]]));
  const node = {
    value:attrs.get('value') || '', disabled:/\bdisabled\b/.test(tag), hidden:/\bhidden\b/.test(tag),
    setAttribute(k,v){attrs.set(k,String(v))},
    getAttribute(k){return attrs.get(k)??null},
    removeAttribute(k){attrs.delete(k)}
  };
  if(tag.startsWith('<select')) {
    const content = html.split(tag)[1].split('</select>')[0];
    node.replaceChildren = function(...options){
      this.options = options;
      this.selectedIndex = Math.max(0,options.findIndex(o=>o.selected));
    };
    Object.defineProperty(node,'value',{
      get(){return this.options[this.selectedIndex]?.value ?? ''},
      set(v){this.selectedIndex=this.options.findIndex(o=>o.value===String(v))}
    });
    node.replaceChildren(...Array.from(content.matchAll(/<option([^>]*)>([^<]*)<\/option>/g),m=>{
      const selected=/\bselected\b/.test(m[1]);
      return new Option(m[2],m[1].match(/value="([^"]+)"/)?.[1],selected,selected);
    }));
  }
  return node;
}
function checkChoice(ui,unit,n) {
  assert.deepEqual(ui.unit.options.map(o=>o.value),Object.keys(choices));
  assert.equal(ui.unit.value,unit);
  assert.deepEqual(ui.step.options.map(o=>o.value),choices[unit].map(String));
  assert.deepEqual(ui.step.options.map(o=>o.text.trim()),choices[unit].map(String));
  assert.equal(ui.step.value,String(n));
  for(const [id,dir] of [['forward','forward'],['back','backward']]) {
    const label='Skip '+dir+' '+n+' '+unit;
    assert.equal(ui[id].title,label);
    assert.equal(ui[id].getAttribute('aria-label'),label);
  }
}
async function test(namespace) {
  const store = new Map();
  const localStorage = {getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v))};
  const actions=[];
  const video = {currentTime:40000.25,duration:86000,volume:0.7,muted:false,paused:true,ended:false};
  const window = {
    [Symbol.for('mute-lock.target.v2')]:()=>video,
    [Symbol.for('mute-lock.media.v1')]:()=>70,
    [Symbol.for('mute-lock.panel.v1')]:()=>'auto',
    [Symbol.for('mute-lock.pip.v2')]:{state:()=>false}
  };
  const page=vm.createContext({window});
  transport.runInContext(page);
  const control=window[Symbol.for('mute-lock.transport.v2')];
  const api={
    tabs:{query:async()=>[{id:42}]},
    runtime:{getManifest:()=>JSON.parse(load('manifest.json'))},
    scripting:{async executeScript({func,args,target,files}){
      assert.equal(target.tabId,42);
      if(files){ transport.runInContext(page);return [{frameId:0,result:null}]; }
      if(args[3]!=null){ assert.equal(target.frameIds[0],0);actions.push(args[3]); }
      const result=await vm.runInContext('('+func.toString()+')(...'+JSON.stringify(args)+')',page);
      return [{frameId:0,result:structuredClone(result)}];
    }}
  };
  async function open(storage=localStorage, enabled=true) {
    const nodes=Object.fromEntries(Array.from(html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g),m=>[m[1],element(m[0])]));
    const status=element('');
    const document={getElementById:id=>nodes[id],querySelector:()=>status,querySelectorAll:()=>[]};
    const before=actions.length;
    await panel.runInNewContext({document,Option,localStorage:storage,[namespace]:api,setTimeout});
    assert.equal(actions.length,before,'opening popup triggered a seek');
    for(const id of ['unit','step','back','forward'])assert.equal(nodes[id].disabled,!enabled,id+' disabled');
    return nodes;
  }
  async function change(node, value) {
    const start=video.currentTime, before=actions.length;
    node.value=String(value);
    assert.equal(node.value,String(value));
    await node.onchange();
    assert.equal(actions.length,before,'changing selector triggered a seek');
    assert.equal(video.currentTime,start);
  }
  checkChoice(await open(),'seconds',10);
  for(const bad of ['0','garbage','99','36001','-10']) {
    store.set(key,bad);
    checkChoice(await open(),'seconds',10);
  }
  for(const previous of [5,10,30,60]){
    store.set(key,String(previous));
    checkChoice(await open(),'seconds',previous);
  }
  store.clear();
  const ui=await open();
  for(const unit of Object.keys(choices)){
    await change(ui.unit,unit);
    checkChoice(ui,unit,unit==='seconds'?10:3);
    for(const n of choices[unit]){
      const delta=n*factor[unit];
      await change(ui.step,n);
      checkChoice(ui,unit,n);
      assert.equal(store.get(key),String(delta));
      const reopened=await open();
      checkChoice(reopened,unit,n);
      for(const [button,sign] of [['forward',1],['back',-1]]){
        const start=video.currentTime;
        const count=actions.length;
        await reopened[button].onclick();
        assert.equal(actions.length,count+1);
        assert.equal(actions.at(-1),sign*delta);
        assert.equal(video.currentTime,start+sign*delta);
        assert.equal(video.volume,0.7);
        assert.equal(video.paused,true);
        checkChoice(reopened,unit,n);
      }
    }
  }
  for(const [unit,value] of [['seconds',60],['minutes',60],['hours',10]]) {
    await change(ui.unit,unit);
    checkChoice(ui,unit,value);
    checkChoice(await open(),unit,value);
  }
  console.log('PASS '+namespace+' 13 intervals in both directions, labels, exact saved values, legacy defaults and no seeks on selection');
  await ui.refresh.onclick();
  checkChoice(ui,'hours',10);
  video.duration=125.5;video.currentTime=85;
  await ui.forward.onclick(); assert.equal(video.currentTime,125.5);
  await ui.back.onclick(); assert.equal(video.currentTime,0);
  video.duration=Infinity;
  video.seekable={length:1,start:()=>300,end:()=>515};
  video.currentTime=345;
  await ui.forward.onclick(); assert.equal(video.currentTime,515);
  await ui.back.onclick(); assert.equal(video.currentTime,300);
  video.seekable={length:2,start:i=>[300,370][i],end:i=>[350,410][i]};
  await change(ui.unit,'seconds');await change(ui.step,20);
  video.currentTime=340;
  await ui.forward.onclick();assert.equal(video.currentTime,370);
  video.currentTime=371;
  await ui.back.onclick();assert.equal(video.currentTime,350);
  for(const invalid of [0,3,120,6000,36001,-4500,NaN,Infinity])assert.equal(await control.run(invalid),false);
  assert.equal(video.currentTime,350);
  const noStorage=await open({getItem(){throw Error('disabled')},setItem(){throw Error('disabled')}});
  checkChoice(noStorage,'seconds',10);
  await change(noStorage.unit,'minutes');await change(noStorage.step,60);
  checkChoice(noStorage,'minutes',60);
  video.seekable={length:0};await open(localStorage,false);
  console.log('PASS '+namespace+' refresh, 10-hour jumps on short media and live windows, gaps, invalid deltas, no storage, unseekable player');
}
(async()=>{await test('browser');await test('chrome')})().catch(e=>{console.error(e);process.exitCode=1});
