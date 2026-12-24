'use strict';
// Run with Node and Playwright, for example: node tests/browser.cjs chromium
// All pages are local fixtures served by request interception. No real streams.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const playwright = require('playwright');
const engine = process.argv[2] || 'chromium';
const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../manifest.json')));
assert.equal(manifest.content_scripts[0].run_at, 'document_start');
assert.equal(manifest.content_scripts[0].world, 'MAIN');
assert.deepEqual(manifest.content_scripts[0].js, ['player.js', 'web-audio.js', 'pip.js', 'transport.js']);
const code = manifest.content_scripts[0].js
  .map(file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8')).join('\n');
assert.equal(manifest.content_scripts[0].all_frames, true);

// A quiet, local PCM tone gives the real media pipeline an audio track.
function wave() {
  const length = 16000;
  const b = Buffer.alloc(44 + length);
  b.write('RIFF'); b.writeUInt32LE(length + 36, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(length, 40);
  for (let i = 0; i < length; i++) b[44 + i] = Math.round(128 + 2 * Math.sin(i * Math.PI / 10));
  return 'data:audio/wav;base64,' + b.toString('base64');
}
const audio = wave();
const TW = 'https://www.twitch.tv/';
const YT = 'https://www.youtube.com/';
const host = 'https://media.example.test/';
const testPage = (url) => {
  const u = new URL(url);
  const yt = u.host.includes('youtube');
  const muted = u.searchParams.has('muted') ? 'muted' : '';
  const chrome = yt ? 'id="movie_player" class="html5-video-player"' :
    'class="video-player" data-a-target="video-player"';
  if (u.pathname === '/embeds') return '<iframe src="https://player.twitch.tv/?muted"></iframe>';
  if (u.pathname === '/shorts/a') return `
    <ytd-reel-video-renderer is-active><video id="v" muted></video></ytd-reel-video-renderer>
    <ytd-reel-video-renderer><video id="other" muted></video></ytd-reel-video-renderer>`;
  return `<!doctype html><meta charset="utf-8">
    <script>window.early = !!window[Symbol.for('mute-lock.installed.v1')];</script>
    <div ${chrome}>
      <video id="v" ${muted} loop></video>
      <button id="mute" ${yt ? 'class="ytp-mute-button"' : 'data-a-target="player-mute-unmute-button"'}>Mute</button>
      <input id="slider" type="range" min="0" max="100" value="23" aria-label="Volume"
       ${yt ? 'class="ytp-volume-slider"' : 'data-a-target="player-volume-slider"'}>
      <button id="play">Play</button>
    </div>
    <div ${yt ? 'id="inline-preview-player"' : 'class="preview-card"'}><video id="other" muted></video></div>
    <input id="chat"><button id="raid">Raid</button><audio id="a" loop></audio>
    <script>
    const current = () => document.querySelector('#v');
    window.toggle = () => current().muted = !current().muted;
    document.querySelector('#mute').onclick = toggle;
    document.querySelector('#raid').onclick = () => current().muted = true;
    document.querySelector('#slider').oninput = e => current().volume = Number(e.target.value) / 100;
    document.querySelector('#play').onclick = () => current().play();
    document.addEventListener('keydown', e => {
      if (e.key.toLowerCase() === 'm') toggle(); // deliberately ignores chat
    });
    window.swap = (loud = false) => {
      const replacement = document.createElement('video');
      replacement.id = 'v';
      replacement.muted = !loud;
      replacement.defaultMuted = !loud;
      replacement.volume = loud ? 1 : 0;
      current().replaceWith(replacement);
    };
    if (location.search.includes('autoplay')) {
      current().src = '${audio}';
      current().muted = true;
      current().play().then(() => window.result = 'played', e => window.result = e.name);
    }
    </script>`;
};

async function run() {
  const options = { headless: true };
  if (engine === 'chromium') {
    if (process.env.CHROMIUM_PATH) options.executablePath = process.env.CHROMIUM_PATH;
    options.args = ['--autoplay-policy=user-gesture-required'];
  }
  const browser = await playwright[engine].launch(options);
  const context = await browser.newContext({serviceWorkers:'block'});
  const errors = [];
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(String(e)));
  page.setDefaultTimeout(5000);
  await context.route('**/*', r => r.fulfill({contentType: 'text/html', body: testPage(r.request().url())}));
  await context.addInitScript({content: `
    window.before = Object.getOwnPropertyDescriptors(HTMLMediaElement.prototype);
    window.plays = 0;
    const originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() { window.plays++; return originalPlay.call(this); };
    if (location.pathname === '/fallback') {
      Object.defineProperty(HTMLMediaElement.prototype, 'muted', { configurable: false });
      Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('disabled'); } });
    }
    ${code}
    ${code}
  `});
  let count = 0;
  const ok = (s) => { assert.deepEqual(errors, []); console.log(engine, ++count, s); };
  const go = async url => { await page.goto(url); assert.equal(await page.evaluate(() => window.early), true); };
  const inspect = m => [m.muted, m.defaultMuted, Math.round(m.volume * 100)];
  const check = async (tuple, selector = '#v', frame = page) =>
    assert.deepEqual(await frame.locator(selector).evaluate(inspect), tuple, selector + ' in ' + frame.url());
  const sound = n => [false, false, n];
  const delay = ms => page.waitForTimeout(ms);
  try {
    await go('https://m.twitch.tv/start');
    await page.evaluate(() => { document.querySelector('#v').muted = true; });
    await check(sound(25));
    ok('a blocked first mute on an unconfigured player avoids full volume');

    await go(TW + 'start?muted');
    await check(sound(25));
    await check([true,true,100], '#other');
    assert.equal(await page.evaluate(() => window.plays), 0);
    ok('document-start, duplicate install, muted player, silent preview, no forced play');

    const level = await page.evaluate(() => {
      const m = document.querySelector('#v');
      m.volume = 0.23;
      m.muted = true;
      m.defaultMuted = true;
      for (const n of [0, '0', null, false, -0, { valueOf() { return 0; } }]) m.volume = n;
      return [m.muted, m.defaultMuted, Math.round(m.volume * 100)];
    });
    assert.deepEqual(level, sound(23));
    const nativeErrors = await page.evaluate(() => [1.1, -0.01, NaN].map(n => {
      try { document.querySelector('#v').volume = n; } catch (err) { return err.name; }
    }));
    assert.deepEqual(nativeErrors, ['IndexSizeError', 'IndexSizeError', 'TypeError']);
    ok('synchronous guard, numeric coercion and native errors');

    await page.evaluate(() => {
      const m = document.querySelector('#v');
      m.setAttribute('muted','');
      window.before.muted.set.call(m, true);
      window.before.volume.set.call(m, 0);
    });
    await delay(150);
    await check(sound(23));
    await page.evaluate(() => {
      const v = document.getElementById('v');
      window.changes = 0;
      v.addEventListener('volumechange', () => window.changes++);
      for (let i=0; i<200; i++) { v.muted = true; v.volume = 0; }
    });
    await delay(80);
    assert.equal(await page.evaluate(() => window.changes), 0);
    ok('attribute, saved native setters and 200 repeated attempts without an event loop');

    await page.evaluate(src => { document.getElementById('v').src = src; }, audio);
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('v').currentTime > 0);
    await page.evaluate(() => {
      history.pushState({}, '', '/next?referrer=raid');
      const m = document.getElementById('v');
      m.muted = true; m.volume = 0;
    });
    await check(sound(23));
    assert.equal(await page.evaluate(() => document.getElementById('v').paused), false);
    ok('real PCM playback continues through a reused Twitch player');

    await page.evaluate(() => {
      swap();
      history.pushState({}, '', '/third?referrer=raid');
      for (const ms of [20, 500, 3000]) setTimeout(() => {
        const m = document.getElementById('v');
        m.volume = 0; m.muted = true;
      }, ms);
    });
    await check(sound(23)); await delay(3100);
    await check(sound(23)); await check([true,true,100], '#other');
    ok('detached replacement and delayed remutes at 20, 500 and 3000 ms');

    await page.click('#raid');
    await page.evaluate(() => document.getElementById('mute').click());
    await page.focus('#chat'); await page.keyboard.press('m'); await page.keyboard.press('Alt+Shift+KeyU');
    await check(sound(23));
    assert.equal(await page.locator('[role=status]').count(), 0);
    ok('synthetic mute, raid click and typing in chat cannot authorize mute');

    await page.click('#mute');
    await delay(400);
    await check([true,false,23]);
    await page.evaluate(() => swap(true)); await delay(50);
    assert.equal(await page.locator('#v').evaluate(m => m.muted), true);
    await go(TW + 'fourth?referrer=raid');
    assert.equal(await page.locator('#v').evaluate(m => m.muted), true);
    await page.keyboard.press('m');
    await delay(400); await page.evaluate(() => { document.querySelector('#v').muted = true; });
    await check(sound(23));
    ok('manual mute survives player swap and full navigation, M re-arms protection');

    await page.focus('#slider');
    await page.keyboard.press('Home'); await delay(400);
    await check(sound(0));
    await page.keyboard.press('ArrowRight'); await delay(400);
    await page.evaluate(() => { document.querySelector('#v').volume = 0; });
    await check(sound(1));
    ok('an intentional zero on the volume slider is reversible');

    await page.keyboard.press('Alt+Shift+KeyU'); await page.click('#mute');
    await check(sound(1));
    await page.keyboard.press('Alt+Shift+KeyL'); await page.click('#mute');
    await check([true,false,1]);
    await page.reload();
    await page.evaluate(() => { document.querySelector('#v').muted = true; });
    assert.equal(await page.locator('#v').evaluate(m => m.muted), true);
    await page.keyboard.press('Alt+Shift+KeyL');
    await check(sound(1));
    ok('strict blocks user mute, off persists across reload, auto restores volume');

    await go(TW + 'overlap');
    await page.evaluate(async src => {
      const first = document.querySelector('#v');
      first.volume = 0.27; first.src = src;
      await first.play();
      first.muted = true;
      const second = document.createElement('video');
      second.id = 'incoming'; second.loop = true;
      second.defaultMuted = true; second.muted = true; second.volume = 0;
      second.style.visibility = 'hidden';
      second.src = src;
      first.after(second);
      await second.play();
    }, audio);
    await check(sound(27)); await check([true,true,0], '#incoming');
    await page.evaluate(() => {
      history.pushState({}, '', '/second?referrer=raid');
      document.querySelector('#v').style.visibility = 'hidden';
      document.querySelector('#incoming').style.visibility = 'visible';
    });
    await delay(100);
    await check(sound(27), '#incoming');
    await check([true,false,27]);
    assert.ok(await page.evaluate(() => ['#v','#incoming'].every(s => !document.querySelector(s).paused)));
    ok('overlapping live players hand off audio on a CSS visibility change');

    await go(TW + 'attribute');
    await page.evaluate(() => {
      const m = document.querySelector('#v');
      window.reapplied = 0;
      const persistent = new MutationObserver(() => {
        if (m.defaultMuted) return;
        if (++window.reapplied > 10) return persistent.disconnect();
        m.setAttribute('muted','');
      });
      persistent.observe(m, {attributes:true, attributeFilter:['muted']});
      m.setAttribute('muted','');
    });
    await delay(100);
    assert.ok(await page.evaluate(() => window.reapplied > 0 && window.reapplied <= 3));
    await page.evaluate(() => { document.querySelector('#v').muted = true; });
    assert.equal(await page.locator('#v').evaluate(m => m.muted), false);
    ok('a competing attribute observer cannot generate endless DOM mutations');

    await go(YT + 'watch?v=local');
    await page.evaluate(() => {
      document.querySelector('#v').volume = 0.41;
      history.pushState({}, '', '/watch?v=next');
      swap();
      window.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await check(sound(41)); await check([true,true,100], '#other');
    await page.click('#mute'); await delay(400); await check([true,false,41]);
    await page.click('#mute'); await delay(400); await check(sound(41));
    ok('YouTube navigation, preview exclusion and genuine player controls');

    await page.evaluate(async src => {
      const aux = document.createElement('video');
      aux.id = 'aux'; aux.muted = true;
      document.body.append(aux); aux.src = src;
      await aux.play();
      document.querySelector('#v').muted = true;
    }, audio);
    await check(sound(41));
    await check([true,false,100], '#aux');
    ok('an ancillary playing video cannot displace the paused YouTube main player');

    await page.goto(YT + 'shorts/a');
    await check(sound(41)); await check([true,true,100], '#other');
    await page.evaluate(() => {
      const [a,b] = document.querySelectorAll('ytd-reel-video-renderer');
      a.removeAttribute('is-active'); b.setAttribute('is-active','');
      a.querySelector('video').muted = true;
    });
    await check(sound(41), '#other');
    assert.equal(await page.locator('#v').evaluate(m => m.muted), true);
    ok('only the active Short is protected');
    await page.evaluate(() => {
      const [a,b] = document.querySelectorAll('ytd-reel-video-renderer');
      a.setAttribute('aria-hidden','true');
      b.setAttribute('aria-hidden','false');
      b.removeAttribute('is-active');
    });
    await delay(50);
    await page.evaluate(() => {
      const [a,b] = document.querySelectorAll('ytd-reel-video-renderer');
      a.setAttribute('aria-hidden','false');
      b.setAttribute('aria-hidden','true');
    });
    await check(sound(41));
    ok('an aria-hidden-only Short change updates the protected video');

    await go(host + 'generic?muted');
    await check([true,true,100]);
    await page.evaluate(async src => {
      const a = document.querySelector('#a');
      a.volume = 0.34; a.src = src; await a.play();
      a.volume = 0; a.muted = true;
    }, audio);
    await check(sound(34), '#a');
    await page.keyboard.press('Alt+Shift+KeyU');
    await check(sound(25)); await check(sound(34), '#a');
    await page.evaluate(() => {
      const camera = document.createElement('video');
      camera.id = 'camera'; camera.muted = true;
      camera.srcObject = new MediaStream();
      document.body.append(camera);
    });
    await check([true,false,100], '#camera');
    ok('strict leaves a detached-then-attached camera stream muted');
    await page.keyboard.press('Alt+Shift+KeyU');
    ok('ordinary audio is protected after playing, strict restores muted starts');

    await page.goto(host + 'embeds');
    const frame = page.frames().find(f => f.url().startsWith('https://player.twitch.tv/'));
    assert.ok(frame); await check(sound(25), '#v', frame);
    ok('separate-origin Twitch player frame');

    await go(TW + 'fallback');
    await page.evaluate(() => { document.querySelector('#v').muted = true; });
    await page.waitForFunction(() => !document.querySelector('#v').muted);
    ok('locked descriptor and inaccessible session storage');

    await go(YT + 'watch?autoplay');
    await page.waitForFunction(() => window.result);
    const result = await page.evaluate(() => window.result);
    assert.ok(['NotAllowedError', 'played'].includes(result), result);
    await delay(200);
    assert.equal(await page.evaluate(() => window.plays), 1);
    if (result === 'NotAllowedError') await page.click('#play');
    await page.waitForFunction(() => document.getElementById('v').currentTime > 0);
    assert.equal(await page.locator('#v').evaluate(m => m.muted), false);
    ok('autoplay policy (' + result + '), no automatic retries, real playback after click');
    console.log(engine, browser.version(), count + ' checks passed');
  } finally {
    await browser.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
