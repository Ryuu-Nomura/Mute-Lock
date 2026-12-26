# <img src="icons/mute-lock.svg" width="32" height="32" align="middle" alt=""> Mute Lock

Mute Lock protects HTML media and Web Audio from automatic muting. It follows the main player through Twitch raids, clips and YouTube navigation. The toolbar popup controls playback and adjusts player and Web Audio volume separately.

## Install

[Download Mute-Lock-1.2.1.zip](https://github.com/Ryuu-Nomura/Mute-Lock/releases/download/v1.2.1/Mute-Lock-1.2.1.zip) and extract the ZIP. Disable older copies before loading this one.

- **Firefox** — Open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on** and choose the extracted `manifest.json`. Mute Lock requests a toolbar button on first installation. Firefox remembers previous toolbar placement and removes temporary add-ons on restart.
- **Chrome and Edge** — Open the extensions page, enable **Developer mode**, choose **Load unpacked** and select the extracted folder.

Open Mute Lock on the media tab. **Refresh** reconnects the controls and looks for players in accessible frames without reloading the page. A tab running an older audio hook or a Web Audio graph connected before installation may need one page reload for gain control.

## Playback

- Play or pause the selected media player. A single loaded, paused player can be resumed. On Facebook, Mute Lock follows the visible Reel or picture-in-picture video, even when the clip starts muted.
- Choose a unit and an interval between `<<` and `>>`, then press either button to skip backward or forward. Changing a selector leaves playback in place. The popup remembers the last selection and defaults to 10 seconds. Live streams need a seekable window.
  - **Seconds** (5, 10, 20, 30, 40 or 60)
  - **Minutes** (3, 10, 30 or 60)
  - **Hours** (3, 6 or 10)
- **PiP** uses native picture-in-picture when available. On compatible videos without native support, Mute Lock opens a mini-player that displays the original video without a second audio stream. If pop-ups are blocked, use **Pop out** on the in-page player. The fallback window may sit behind other windows.

## Volume controls

Both sliders run from **0% to 200%** in 1% steps. The percentage follows the slider while dragging. Refresh and playback controls stay available during volume changes. Select **100% native** under a slider to return to its original maximum without extra gain. Each mute button restores the previous level when unmuted. Moving a muted slider above zero also restores sound at the selected level.

- **Player volume** uses the media element's normal volume up to 100%. The first request above 100% connects an eligible player to a dedicated Web Audio gain node. Returning to 100% sets the gain to 1. The node stays connected for the lifetime of the element. Lowering the site's own volume clears the boost.
- **Web Audio volume** adjusts the final output of real-time Web Audio contexts in accessible frames. The setting applies to new connections too. The player's dedicated amplifier is excluded from this slider.

At 200%, the signal amplitude doubles (about +6 dB). Loud material can clip. Start with a small increase. Protected media, live capture and cross-origin sources without appropriate access can prevent player amplification. When the site already routes media through Web Audio, use the Web Audio slider if available.

## Mute protection

| Mode | Behavior |
| --- | --- |
| Auto | Blocks automatic media mutes and allows recognized manual controls. Protects running Web Audio outputs against page requests to suspend while hidden. |
| Strict | Also blocks manual HTML player mutes. Initially muted previews can become audible. |
| Off | Allows the site to mute or suspend playback. The volume controls stay available. |

Zero selected in the popup is respected in Auto and Strict. **Alt + Shift + U** toggles Strict and Auto. **Alt + Shift + L** toggles Off and Auto.

## Scope and privacy

The extension runs on HTTP and HTTPS pages and frames with browser-granted access. It keeps site volume and protection settings in session storage and the skip interval in extension local storage. It makes no network requests. It requires `activeTab` and `scripting`.

Background protection intercepts page requests to suspend running Web Audio contexts connected to the audio destination. It leaves offline rendering and detected live-stream processing free to suspend. Playback starts only on request. Browser tab mutes, autoplay rules and site audio fades still apply. Site code can still pause media, stop sources, silence its own mix or close the context.

## Tests

Run these checks from the repository root with Node.js 20 or newer. The regression tests simulate browser and extension APIs.

```sh
node tests/media-regression.cjs
node tests/audio-regression.cjs
node tests/boost.cjs
node tests/popup-check.cjs
node tests/skip-intervals.cjs
```

With Playwright and a matching browser installed, run `node tests/browser.cjs chromium` or `node tests/browser.cjs firefox`. The browser suite uses local fixtures. Set `CHROMIUM_PATH` to select a system Chromium binary.
