# Frame & Signal

English · [한국어](README.ko.md)

**Frame & Signal is a VS Code extension for video playback and audio inspection.** Open an MP4, M4V, or MOV to see the picture, waveform, spectrogram, and channel levels in the same editor.

![Frame & Signal showing the demo clip, a stereo waveform, a spectrogram, a loudness timeline, and the Levels panel](docs/images/player-overview.png)

*Above the timeline, **Tools** opens analysis and zoom settings. On the right, **Levels** shows channel meters and file loudness.*

## Quick start

1. **Install the extension.** In the VS Code Extensions view, search for **Frame & Signal** once it is listed in the Marketplace. If you already have the `frame-and-signal-0.4.5.vsix` file, open the Command Palette and run **Extensions: Install from VSIX...**, then select the file.
2. **Install FFmpeg and ffprobe** for AAC sound, audio analysis, and export. Use the steps below if you don't have them yet.
3. **Open a video.** Open an MP4, M4V, or MOV from the Explorer, or [try the demo below](#try-the-demo). If it opens in a different editor, right-click the video tab and choose **Reopen Editor With… → Frame & Signal**. Press `A` if the audio panel is hidden.

Without FFmpeg, you can still play video and audio formats that VS Code supports natively. A common H.264 + AAC MP4 can show the picture without sound. Frame & Signal does not bundle or download FFmpeg.

### Install FFmpeg

Run the command for your system in a terminal. If you use **Remote SSH, WSL, or a Dev Container**, install FFmpeg on that host, not just on your desktop.

| System | Command |
| --- | --- |
| Windows | `winget install Gyan.FFmpeg` |
| macOS with Homebrew | `brew install ffmpeg` |
| Debian / Ubuntu | `sudo apt install ffmpeg` |

For other platforms, see [FFmpeg downloads](https://ffmpeg.org/download.html). Check both commands after installation:

```sh
ffmpeg -version
ffprobe -version
```

Restart VS Code and reopen the video. For remote development, reconnect to the host. If the extension still can't find the tools, set their full executable paths in **Frame & Signal** settings. In a remote window, use the **Remote** settings tab.

## Try the demo

[Download the 8-second demo MP4](https://raw.githubusercontent.com/9ooDa/vscode-frame-signal/main/docs/demo/frame-and-signal-demo.mp4). It uses generated stereo tones with AAC audio, so you can also check that FFmpeg audio is working.

1. **Play the sample.** Open the downloaded file and press `Space`. With FFmpeg available, the top of the player shows **AAC** and an **ffmpeg** badge. Wait for the waveform and spectrogram to appear below the video.
2. **Select a range.** Drag on the waveform from **00:02** to **00:04**. Release the mouse to open the selection menu. Choose **Loop selection** to hear the segment repeatedly, or **Export as WAV…** to save a 24-bit audio file.
3. **Change the view.** Click **Tools** and switch **Mel** to **Linear** to compare frequency scales. Click **Levels** on the right to check loudness, or **Mixer** to mute or solo a channel. If the panel is folded, click the chevron to reopen it.

![Timeline Tools open with a highlighted 2–4 second range and the menu for playback, looping, zoom, and audio export](docs/images/timeline-selection.png)

*Drag on the waveform and release the mouse to open the selection menu.*

| Shortcut | Action |
| --- | --- |
| `Space` / `K` | Play or pause |
| `J` / `L` | Go back or forward 5 seconds |
| `,` / `.` | Previous or next frame |
| `I` / `O` | Set the selection start or end |
| `Shift+R` | Loop the selection |
| `A` | Show or hide the audio panel |
| `?` | Show all shortcuts |

## Settings you might need

| Setting | What it controls |
| --- | --- |
| `videoPlayer.ffmpegPath` / `videoPlayer.ffprobePath` | Full paths if automatic detection fails |
| `videoPlayer.transcode` | Automatically handle unsupported audio (`auto`, default), ask first, or turn the fallback off |
| `videoPlayer.audioFormat` | Use 24-bit FLAC with up to eight channels (default), or smaller stereo MP3 |
| `videoPlayer.analysis` | Turn waveform, spectrogram, and loudness analysis on or off |
| `videoPlayer.cacheSizeLimitMB` | Converted-audio cache limit. Defaults to 4096 MB. |
| `videoPlayer.serveVideo` | Use the forwarded media server for video in remote sessions (on by default) |

Frame & Signal plays the original video without re-encoding it. For unsupported audio it uses your installed FFmpeg to play a separate converted audio stream and cache it. It never changes the original file. To remove cached results, run **Frame & Signal: Clear Converted Audio Cache** from the Command Palette.

### Troubleshooting

- **Picture but no sound.** Verify `ffmpeg -version` and `ffprobe -version` where the extension is running. Make sure `videoPlayer.transcode` is not `off`.
- **No waveform.** Check that the file has an audio track, both tools are available, and `videoPlayer.analysis` is enabled. Press `A` if the panel is hidden.
- **The picture itself won't play.** Video decoding is handled by the VS Code webview. Not every codec works, even inside an MP4 or MOV container. Try an H.264 copy. If a file has multiple audio tracks, the FFmpeg path uses the first one.

## Build from source

From a clone of this repository, run:

```sh
npm ci
npm run compile
```

Open the project in desktop VS Code and press `F5` to launch the Extension Development Host. Open an MP4, M4V, or MOV in the new window. To package an installable file, run:

```sh
npx @vscode/vsce package --no-dependencies --githubBranch main --out frame-and-signal-0.4.5.vsix
```

## License

[MIT](LICENSE) for the extension code. The bundled IBM Plex fonts use the [SIL Open Font License 1.1](media/fonts/OFL.txt). See [third-party notices](THIRD_PARTY_NOTICES.md).
