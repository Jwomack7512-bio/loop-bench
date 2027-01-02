# Loop Bench 1.5

A practice player for training videos. Mark the few seconds (or few frames) you're learning and they loop until you stop them. Slow the video down, or go through it one frame at a time and stay on a frame as long as you like.

### ⬇ [Download Loop Bench for Windows](https://github.com/Jwomack7512-bio/loop-bench/releases/latest)

[Download the Windows installer](https://github.com/Jwomack7512-bio/loop-bench/releases/download/v1.5/LoopBench-1.5-Setup.exe) for 64-bit Windows 10 or 11. Double-click it to install Loop Bench.

Both Windows downloads include Python, the VLC playback engine, FFmpeg, FFprobe, yt-dlp and Deno. Open MKV and AVI files, convert videos and save clips offline. YouTube links require an internet connection.

### 📱 [Open Loop Bench on a phone](https://jwomack7512-bio.github.io/loop-bench/)

Then add it to your home screen. See [On a phone](#on-a-phone).

## Compare loops from one video

Mark at least two loops. In **Loops**, check the boxes beside two to six loops in the order you want them displayed, then choose **Play side by side**. Each pane repeats its own range using the original video. No library copy or export is needed.

Click **Change loops** to adjust the selection. Click **Clear selection** to uncheck them all. Clicking a loop name still opens it for editing. Use **Clip Library** when comparing saved clips from different videos.

## Clip Library on Windows

1. Mark a loop and click **Add to Library**. The original can keep playing. This saves just the selected section once, with audio when available. You can still use **Save as video** to export repetitions.
2. Wait for the confirmation before moving the original. Each clip has a separate MP4 in a unique folder under **Videos → Loop Bench → Clip Library**. Even if a video leaves **My videos**, its finished clips stay in the library. Moving or deleting a library MP4 makes that clip unavailable.
3. Open **Clip Library** and choose one to six thumbnails in playback order. Click **Play clip** or **Play together**. Each clip repeats at its own pace.
4. Use the controls under any clip or **Play All**, **Pause All** and **Restart All** for the group. Click the speaker on one clip to hear it. Selecting another speaker switches the sound. The grid starts muted.
5. Choose **Change clips** to change the selection or **Back to editor** to close the grid. If high-resolution videos stutter, try fewer clips.

## How to use it

1. **Open a video.** Drop it on the window, press *Open video*, or paste a YouTube link (Windows only).
2. **Mark the part.** Press **Start here** and **End here** while it plays. The part starts looping right away.
3. **Fine-tune it.** Drag either orange end on the timeline. The preview updates as you drag.
4. **Pick a speed.** 100, 75, 50, 25 or 10 %, or **Frame by frame**, which holds every frame for ¼, ½, 1 or 2 seconds.
5. **Step through it.** The two **Frame** buttons (or ← and →) step through the video. Hold one down to keep going.

Also there:

- **Several loops per video.** Give each one a name. They're remembered with their speed, and *My videos* brings them back.
- **Leave loop** carries on with the whole video. The loop stays in the list.
- **Mirror** swaps left and right.
- **Zoom** into the picture with the + button, by scrolling, or by pinching. Drag to move around.
- **Undo** takes back changes to your loops.

## Save a loop as a video

*Save as video…* makes an ordinary MP4 of the loop, at the speed you choose and repeated as often as you like, to play on a TV or send to someone.

- Slowed-down clips have no sound. Clips at 100 % keep it.
- If *Mirror* is on, the clip is mirrored too.
- On Windows it goes into `Videos\Loop Bench`. On a phone you choose where to share or save it.

## YouTube links (Windows)

Paste a link in the box at the top and press Enter. The Windows installer includes the downloader and its JavaScript runtime. Only download videos you have the right to use.

The video is saved as an MP4, up to 1080p, in `Videos\Loop Bench`. Change the folder under *☰ → Change the videos folder…*. When links stop working, use *☰ → Update YouTube downloader*: YouTube changes often, and yt-dlp keeps up with it.

## Direct playback with VLC on Windows

Choose **Open video** to play MKV, AVI and other formats directly in Loop Bench. The player reads the original in place. The usual controls work for looping, speed, sound, stepping, zoom and mirror. The status line says **Opened with VLC**. Edge handles compatible MP4 and WebM videos first and tries VLC if it cannot display the picture.

VLC uses the reported frame rate for stepping. Variable frame rates and long gaps between keyframes can make seeks approximate or introduce a pause at the loop boundary. Playback previews fit within 1920 × 1080. Saving a loop uses FFmpeg on the selected section and preserves the original resolution. The required tools are included in the Windows installer.

The Windows file picker remembers the paths of recently selected videos in `%LOCALAPPDATA%\Loop Bench\selected.json` for **My videos**. Dropping a file into the window can require a temporary local copy for VLC. Use **Open video** to avoid that copy. No video is uploaded to a remote service.

## Videos that won't play

When neither player can open a file, Loop Bench can offer to make a compatible copy. The included converter runs locally. Your original file stays unchanged.

Copy-protected videos from paid courses and streaming services can't be opened.

## On a phone

Open the [phone link](https://jwomack7512-bio.github.io/loop-bench/), then:

- **iPhone:** in Safari, tap *Share → Add to Home Screen*.
- **Android:** in Chrome, tap *⋮ → Add to Home screen*.

After that it opens like any other app and works without internet. Videos stay on the phone; nothing is uploaded.

What's different from the PC:

- **YouTube links don't work.** Get the video on the PC first, then send the file to the phone.
- **Videos that won't play can't be converted** there. Convert them on the PC.
- On iPhones before iOS 26, saved clips have no sound.

## Installing on a Windows PC

- **Setup.exe**: double-click it. Because it isn't code-signed, Windows may show *"Windows protected your PC"*. Click *More info → Run anyway*.
- **Zip**: right-click → *Extract All*, then double-click **`Install Loop Bench.cmd`** in the extracted folder.

It installs for the current user only, with no admin rights, into `%LOCALAPPDATA%\Programs\Loop Bench`. It adds Start menu and desktop shortcuts, and an entry under *Settings → Apps*, where you uninstall it. Uninstalling leaves your videos and saved clips alone. Reinstalling refreshes the bundled tools and keeps your folder setting and any newer yt-dlp release.

Setup includes Python and a private copy of [VideoLAN LibVLC 3.0.24 for Windows x64](https://www.nuget.org/packages/VideoLAN.LibVLC.Windows/3.0.24). It leaves any existing VLC installation and your default media player unchanged. The browser and mobile versions continue to use browser playback.

LibVLC is distributed under the GNU Lesser General Public License, version 2.1 or later. See `libvlc/NOTICE.txt`, `libvlc/AUTHORS.txt` and `libvlc/COPYING.LIB.txt` in the installation folder. The [matching source archive](https://github.com/Jwomack7512-bio/loop-bench/releases/download/v1.5/vlc-3.0.24.tar.xz) is available with the release. You can replace the `libvlc` folder with a compatible LibVLC 3 x64 build while Loop Bench is closed.

The Windows app runs these tools as separate programs in its private `tools` folder. Notices, build information and license texts are in `tools/NOTICE.txt` and `tools/licenses`.

- FFmpeg and FFprobe 9.1 (GPLv3). [Windows build](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) · [source](https://github.com/Jwomack7512-bio/loop-bench/releases/download/v1.5/ffmpeg-9.1.tar.xz).
- yt-dlp 2026.12.12, including its JavaScript components (Windows executable under GPLv3 or later). [Upstream release](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) · [source](https://github.com/Jwomack7512-bio/loop-bench/releases/download/v1.5/yt-dlp-2026.12.12.tar.gz).
- [Deno 2.9.10](https://github.com/denoland/deno/releases/tag/v2.9.10) (MIT).

## Keyboard

`Space` play/pause · `←/→` one frame (Shift: one second) · `Home/End` first/last frame · `[` `]` start/end the loop here · `L` leave the loop or go back to it · `↑/↓` previous/next loop · `1`–`5` speed · `F` frame by frame · `M` mirror · `+` `−` `0` zoom in/out/fit · `S` save as video · `Delete` remove the loop · `Ctrl+Z`/`Ctrl+Y` undo/redo · `Ctrl+O` open · `Ctrl+H` my videos · `?` all shortcuts. Shift+drag on the timeline marks a loop.

## For developers

Double-click **`Loop Bench.pyw`** to run from this folder. It needs Python 3.8 or newer. A small helper starts in the background and quits by itself soon after you close the window. It only listens on this computer (127.0.0.1) and only accepts requests from the Loop Bench window.

```
node tests/run.js              # all browser tests, in headless Edge
node tests/run.js steps loop   # just these
python tests/library_test.py   # standalone copies, duplicate names, missing files, cleanup
python tests/helper_test.py    # the helper
python tests/vlc_test.py       # direct playback with a generated AVI (Windows, VLC 3 and FFmpeg)
python tests/convert_test.py   # converting videos; needs an ffmpeg.exe, and never downloads one
python installer/build.py      # makes dist/LoopBench-<version>-Setup.exe and -Windows.zip
powershell -ExecutionPolicy Bypass -File tests/install_test.ps1   # installs, runs and uninstalls it in a temporary folder
```

The build caches dependencies in `installer/.cache`. It verifies the Python signature and checks the media tools and source archives against pinned hashes. Running from source uses a local `libvlc` folder or an existing VLC 3 installation.

To publish a new version, raise the version in `loop_bench.py`, `installer/build.py`, `installer/install.ps1`, `app/sw.js`, `app/app.js` and `app/index.html`. Then build, commit, attach the EXE, Windows ZIP and matching VLC, FFmpeg and yt-dlp source archives from `dist/` to a new GitHub Release, and publish `app/` to the `gh-pages` branch for phones.

| Path | What |
| --- | --- |
| `loop_bench.py`, `Loop Bench.pyw` | local helper and its launcher: serves the app, runs yt-dlp and FFmpeg, saves files (standard library only) |
| `vlc_player.py`, `vlc_bridge.py`, `app/vlc.js` | local VLC decoder, desktop sessions and playback controls |
| `app/player.js` | looping and stepping: two stacked players, and a check of every frame's own time |
| `app/frames.js` | reads the time of every frame in a video |
| `app/timeline.js`, `app/library.js`, `app/clip.js` | timeline, remembered videos and loops, saving clips |
| `app/sw.js`, `app/manifest.webmanifest` | phone install and offline use |
| `app/vendor/mediabunny.min.mjs` | [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.8 (MPL-2.0). See `MEDIABUNNY-LICENSE.txt` |
| `installer/` | installer scripts, icon and `build.py` |
| `tools/`, `config.json` | local tools and your folder setting (not committed) |
