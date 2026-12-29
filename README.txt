STREAMUNITY
Twitch, YouTube and TikTok chat in one place, inside OBS,
plus streaming to all of them at once.
Every message is tagged: TW = Twitch, YT = YouTube, TT = TikTok.

START
1. Put "StreamUnity.exe" somewhere permanent, such as Documents, and double-click it.
   If Windows warns about it, choose More info, Run anyway.
2. One window opens with your chat and the settings. Type your TikTok, Twitch and
   YouTube names under Channels and press Save.
3. You can close that window. StreamUnity keeps running in the background.
   Double-click StreamUnity.exe to see it again.
- At the bottom of the settings, tick "Start with Windows" and you only ever open OBS.
- To close StreamUnity fully, use "Close StreamUnity" at the bottom of the settings.
- Coming from All Chat? Close it fully, then open StreamUnity.exe. Settings, keys and
  logins move over. You can delete All Chat.exe. OBS needs no changes.
- It updates itself when you are not live. You can turn that off next to "Start with Windows".

ADD TO OBS (once)
- Chat on stream: Sources, +, Browser.
  URL http://localhost:4747/overlay   Width 500   Height 700
- Chat for you to read and ban from: Docks menu, Custom Browser Docks.
  Name StreamUnity   URL http://localhost:4747/dock
"Send test messages" on the settings page lets you check it without going live.

  Twitch's rules say not to show other platforms' chat on your Twitch stream while
  streaming to several places. The dock is private, so it is always fine.

STREAM EVERYWHERE
1. On the settings page, under "Stream everywhere", tick the platforms, paste each
   stream key, and press Save platforms.
2. In OBS (once): Settings, Stream. Service Custom,
   Server rtmp://127.0.0.1:1935/live   Stream Key main
3. In OBS (once): Settings, Output. Output Mode ADVANCED, then CBR,
   Bitrate 6000, Keyframe Interval 2 s. (Simple mode has no keyframe setting.)
4. Start StreamUnity first, then press Start Streaming. ALL ticked platforms go live.
   Closing StreamUnity ends the stream everywhere.
- TikTok usually gives a new address and key for each stream. Paste them in before going live.
- Upload needed: about 6 Mbps per platform, plus some spare. Use a cable if you can.
- Never show the settings page or your stream keys on stream.

VERTICAL FOR TIKTOK AND YOUTUBE SHORTS (once)
1. Close OBS. Install Aitum Vertical (not Aitum Multistream), the Windows installer from
   https://github.com/Aitum/obs-vertical-canvas/releases/latest
2. Open OBS. In the new Vertical panel, open its settings (gear).
   General:   Resolution 1080x1920
   Streaming: Server rtmp://127.0.0.1:1935/live   Key vertical   Video Bitrate 4000
              Tick "Start and stop streaming when main OBS starts and stops streaming"
3. Build the vertical scene in that panel: face cam on top, gameplay below.
4. In StreamUnity, tick TikTok and YouTube vertical, both with Picture set to Vertical.
   YouTube vertical needs its own second stream key from YouTube's Live Control Room.
5. Now OBS's normal Start Streaming button starts all of it.
No vertical picture yet? Set Picture to Horizontal for TikTok in the meantime.

BANS (once, Twitch only)
Follow "Twitch bans" on the settings page (http://localhost:4747).
Then point at a Twitch message in the dock: Delete, 10 min, Ban.
Ban asks for a second click, and there is an Undo.

PROBLEM ALERTS
If a platform drops or your upload can't keep up while you are live, the chat dock shows a
red banner and plays a sound. It repeats each minute until it is fixed or you press Got it.
Set the volume, or turn it off, in the settings. If your desktop audio is on stream, viewers
can hear it.

IF SOMETHING IS MISSING
- The settings page shows the state of each platform.
- Still stuck? Settings page, Show log. It has no keys in it, so it is safe to send for help.
- TikTok chat stops working one day: open the free TikFinity desktop app on the same PC,
  connected to the TikTok account. StreamUnity picks its chat up by itself.
- TikTok says Connected but no chat shows: wait two minutes, then send the Show log text.
  The [TT] lines say what TikTok is sending.
- A YouTube stream not picked up: paste its watch link under "Extra YouTube stream links".
- TikTok and YouTube have no official way to do this for free, so this reads them unofficially.
  If one of them changes something, that chat can stop until the app is updated.

Your settings, stream keys and Twitch login are stored in %APPDATA%\StreamUnity, not in the exe.
