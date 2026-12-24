# <img src="icons/mute-lock.svg" width="32" height="32" align="middle" alt=""> Mute Lock

Mute Lock protects HTML audio, video and Web Audio from automatic muting. It follows the main player through Twitch raids, clips and YouTube navigation. The toolbar popup offers separate volume controls for media players and Web Audio.

## Install

[Download Mute-Lock-1.1.2.zip](https://github.com/Ryuu-Nomura/Mute-Lock/releases/download/v1.1.2/Mute-Lock-1.1.2.zip) and extract it. Disable older copies before loading this one, then reload open media tabs.

- **Firefox** — Open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on** and choose the extracted `manifest.json`. Firefox removes temporary add-ons on restart.
- **Chrome and Edge** — Open the extensions page, enable **Developer mode**, choose **Load unpacked** and select the extracted folder.

## Volume controls

Open the toolbar popup after playback starts. Reopen it if the site creates a new player.

Each slider has its own **Mute** button. Select **Unmute** to restore that control’s previous level, even after closing and reopening the popup. Moving a muted slider above zero turns the sound back on at the chosen level.

- **Player volume** adjusts the selected audio or video element in 1% steps. Zero mutes it. A positive value sets the level and unmutes it. On general sites the slider appears when a single eligible player is playing.
- **Web Audio volume** adjusts the final output of real-time Web Audio contexts in accessible frames. The range is 0–100%. At 100% the original mix is unchanged. At 50% the signal amplitude is halved. The setting also applies to new contexts in the same document.

Both sliders can appear together. If a page routes its video through Web Audio, the two levels multiply. Leave Web Audio at 100% to use only the player slider.

## Mute protection

| Mode | Behavior |
| --- | --- |
| Auto | Blocks automatic media mutes and allows recognized manual controls. Protects running Web Audio outputs against page requests to suspend while hidden. |
| Strict | Also blocks manual HTML player mutes. Initially muted previews can become audible. |
| Off | Allows the site to mute or suspend playback. The volume controls stay available. |

Zero selected in the popup is respected in Auto and Strict. **Alt + Shift + U** toggles Strict and Auto. **Alt + Shift + L** toggles Off and Auto.

## Scope and privacy

The extension runs on HTTP and HTTPS pages and frames with browser-granted access. It uses session storage for site settings in the tab and makes no network requests. It requires `activeTab` and `scripting`.

Background protection intercepts page requests to suspend running Web Audio contexts connected to the audio destination. It leaves offline rendering and detected live-stream processing free to suspend. It does not start playback, override a browser tab mute or change the site's own audio fades. Site code can still pause media, stop sources, silence its own mix or close the context. Browser autoplay and tab-discard policies still apply.

## Tests

Run these checks from the repository root with Node.js 20 or newer. The regression tests simulate browser and extension APIs.

```sh
node tests/media-regression.cjs
node tests/audio-regression.cjs
node tests/popup-check.cjs
```

With Playwright and a matching browser installed, run `node tests/browser.cjs chromium` or `node tests/browser.cjs firefox`. The browser suite uses local fixtures. Set `CHROMIUM_PATH` to select a system Chromium binary.
