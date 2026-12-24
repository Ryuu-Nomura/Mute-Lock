# <img src="icons/mute-lock.svg" width="32" height="32" align="middle" alt=""> Mute Lock

A standalone Chrome and Edge extension that blocks automatic muting and zero-volume changes on HTML audio and video players. It follows the main player across Twitch raids and YouTube navigation.

## Install

Open the browser extensions page, enable Developer mode, choose **Load unpacked** and select the folder containing manifest.json. Reload open media tabs.

## Controls

Auto protects media after audible playback starts on general sites and recognizes the main player on Twitch and YouTube. It allows recognized manual mute controls.

Press Alt + Shift + U for Strict mode. This can make initially muted previews audible and blocks manual mute attempts. Press again for Auto. Alt + Shift + L turns protection off or back on.

The extension runs in HTTP and HTTPS pages and frames. It stores tab settings in session storage and makes no network requests. Browser autoplay policy, tab mute, Web Audio gain and missing source audio remain outside its control.

## Test

With Node, Playwright and Chromium installed, run `node tests/browser.cjs chromium`. Set CHROMIUM_PATH to use a system browser. The suite uses local player simulations.
