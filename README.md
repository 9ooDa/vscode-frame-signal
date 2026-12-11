# Frame & Signal

English · [한국어](README.ko.md)

**Play a video and inspect its audio without leaving VS Code.** Open an MP4, M4V, or MOV file to see its waveform, spectrogram, loudness, and channel levels alongside the picture.

## Quick start

1. **Install the extension.** In the VS Code Extensions view, search for **Frame & Signal** once it is listed in the Marketplace. If you already have the `frame-and-signal-0.4.5.vsix` file, open the Command Palette and run **Extensions: Install from VSIX...**, then select the file.
2. **Install FFmpeg and ffprobe** for AAC sound, audio analysis, and export. Use the steps below if you don't have them yet.
3. **Open a video** from the VS Code Explorer. If it opens in a different editor, right-click the file and choose **Open With... → Frame & Signal**. Look for the waveform below the video, or press `A` if the audio panel is hidden.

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

## Try it on a clip

1. **Inspect the sound.** Toggle **Waveform**, **Spectrogram**, or **Loudness** above the timeline. Open **Tools** to change the spectrogram scale, enter a time range, or adjust zoom.
2. **Review a section.** Drag across the waveform and choose **Play selection**, **Loop selection**, or **Zoom to selection**. The same menu lets you export the range as 24-bit WAV or FLAC when FFmpeg is available.
3. **Check individual channels.** Use **Levels** for meters and file loudness, **Spectrum** for a live spectrum, **Info** for codec details, or **Mixer** to mute or solo a channel. If the right panel is folded, use the chevron on its edge to reopen it.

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
