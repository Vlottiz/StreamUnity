<p align="center"><img src="public/logo.svg" width="96" alt="StreamUnity logo"></p>
<h1 align="center">StreamUnity</h1>
<p align="center">TikTok, Twitch and YouTube chat in one place, inside OBS.<br>Plus streaming to all of them at once, horizontal and vertical.</p>

![StreamUnity window: combined chat on the left, settings on the right](docs/window.png)

## What it does

- **One chat.** Messages from TikTok, Twitch and YouTube in a single feed, tagged **TT**, **TW** and **YT**. Use it as a private OBS dock, an on-stream overlay, or both.
- **Stream everywhere.** OBS sends one stream to StreamUnity, which passes it on to Twitch, YouTube, YouTube Shorts, TikTok or any other RTMP address. The video is not re-encoded, so quality stays the same.
- **Horizontal and vertical.** Send a vertical picture to TikTok and Shorts while Twitch and YouTube get the normal one, using the free [Aitum Vertical](https://github.com/Aitum/obs-vertical-canvas) plugin.
- **Twitch moderation.** Delete, time out and ban from the dock.
- **Problem alerts.** A red banner and a sound when a platform drops or your upload can't keep up.
- **Updates itself.** New releases install when you are not live, and the old version comes back if a new one doesn't start.
- **Keeps running.** Chat and streaming run separately, and a watchdog restarts either one if it freezes.

Every part is optional. Use only the chat, only the streaming, or just some of the platforms.

## Install (Windows)

1. Get `StreamUnity.exe` from the [latest release](https://github.com/Vlottiz/StreamUnity/releases/latest).
2. Put it somewhere permanent, such as Documents, and open it. It is not signed, so Windows may warn about it: choose **More info**, then **Run anyway**.
3. Type your channel names under **Channels** and press **Save**.

It updates itself from this page when you are not live. You can turn that off at the bottom of the settings.

## Set up OBS

| What | Where in OBS | Value |
| --- | --- | --- |
| Private chat dock | Docks, Custom Browser Docks | `http://localhost:4747/dock` |
| Chat on stream | Sources, +, Browser (500 x 700) | `http://localhost:4747/overlay` |
| Streaming | Settings, Stream, Service: Custom | Server `rtmp://127.0.0.1:1935/live`, key `main` |
| Encoder | Settings, Output, Mode: **Advanced** | CBR, 6000 Kbps, keyframe interval 2 s |
| Vertical picture | Aitum Vertical, Streaming | Same server, key `vertical`, 4000 Kbps |

Then add each platform's stream key under **Stream everywhere** in StreamUnity. When you press Start Streaming in OBS, every ticked platform goes live. You need about 6 Mbps of upload per platform.

More detail, including vertical video and Twitch bans, is in [README.txt](README.txt).

> Twitch's rules don't allow showing other platforms' chat on your Twitch stream while streaming to several places. The dock is private, so it is always fine.

## Privacy

- Settings, stream keys and the Twitch login are stored on your PC in `%APPDATA%\StreamUnity`. They are not encrypted, so don't share that folder.
- The app only accepts connections from your own computer.
- It checks GitHub for a new version when it starts and every six hours, unless you turn updates off.
- To connect to TikTok chat, it asks [Euler Stream](https://www.eulerstream.com) to set up the connection for that live.

## Good to know

TikTok and YouTube chat are read unofficially, so a change on their side can break them until the app is updated. If TikTok chat stops, open the TikFinity desktop app on the same PC and StreamUnity uses its chat feed instead. StreamUnity is not affiliated with TikTok, Twitch, YouTube or TikFinity.

## Build it yourself

You need [Node.js](https://nodejs.org) 24.

```bash
npm install
npm start
```

To make `dist/StreamUnity.exe`, on Windows:

```bash
node package.mjs
```

### Publishing a release

Everyone who has the app gets the new version automatically, so test it first.

1. Raise `version` in `package.json`, for example to `1.7.0`, and build the exe.
2. Create a GitHub release with the matching tag, `v1.7.0`.
3. Attach the file as `StreamUnity.exe`, with exactly that name and not zipped.

`npm test` runs the tests. They need ffmpeg, openssl and a global install of Playwright.

## License

[AGPL-3.0](LICENSE), the same as the [TikTok-Live-Connector](https://github.com/zerodytrash/TikTok-Live-Connector) library it uses.
