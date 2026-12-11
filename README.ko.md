# Frame & Signal

[English](README.md) · 한국어

**VS Code를 벗어나지 않고 영상을 재생하면서 오디오를 확인하세요.** MP4, M4V, MOV 파일을 열면 영상 옆에서 파형, 스펙트로그램, 라우드니스, 채널별 레벨을 볼 수 있습니다.

## 빠른 시작

1. **확장을 설치합니다.** Marketplace에 등록되면 VS Code 확장 탭에서 **Frame & Signal**을 검색해 설치할 수 있습니다. `frame-and-signal-0.4.5.vsix` 파일을 가지고 있다면 명령 팔레트에서 **Extensions: Install from VSIX...**를 실행해 파일을 선택하세요.
2. **FFmpeg와 ffprobe를 설치합니다.** AAC 오디오 재생, 파형 분석, 구간 내보내기에 필요합니다. 아직 없다면 아래 설치 방법을 따라 하세요.
3. **VS Code 탐색기에서 영상을 엽니다.** 다른 편집기로 열리면 파일을 우클릭하고 **Open With... → Frame & Signal**을 선택하세요. 영상 아래에 파형이 보이지 않으면 `A`를 눌러 오디오 패널을 열어보세요.

FFmpeg가 없어도 VS Code가 기본 지원하는 영상과 오디오는 재생됩니다. 다만 일반적인 H.264 + AAC MP4는 영상만 나오고 소리가 안 날 수 있습니다. 확장은 FFmpeg를 포함하거나 대신 내려받지 않습니다.

### FFmpeg 설치

터미널에서 환경에 맞는 명령을 실행하세요. **Remote SSH, WSL, Dev Container**를 사용한다면 내 PC가 아닌 **확장이 실행되는 호스트**에 설치해야 합니다.

| 환경 | 명령 |
| --- | --- |
| Windows | `winget install Gyan.FFmpeg` |
| macOS (Homebrew) | `brew install ffmpeg` |
| Debian / Ubuntu | `sudo apt install ffmpeg` |

다른 환경은 [FFmpeg 다운로드 안내](https://ffmpeg.org/download.html)를 참고하세요. 설치 후 아래 두 명령이 모두 실행되는지 확인합니다.

```sh
ffmpeg -version
ffprobe -version
```

VS Code를 다시 시작하고 영상을 다시 열어보세요. 원격 환경이라면 호스트에 다시 연결하세요. 그래도 확장이 도구를 못 찾으면 **Frame & Signal** 설정에서 실행 파일의 전체 경로를 지정하세요. 원격 창에서는 설정의 **Remote** 탭에서 지정합니다.

## 영상 하나로 따라 하기

1. **소리의 모양을 확인합니다.** 타임라인 위의 **Waveform**, **Spectrogram**, **Loudness**를 켜고 끌 수 있습니다. **Tools**를 열면 스펙트로그램의 주파수 축, 선택 시간, 확대 배율을 바꿀 수 있습니다.
2. **확인할 구간을 고릅니다.** 파형 위를 드래그한 뒤 **Play selection**으로 재생하거나 **Loop selection**으로 반복하고, **Zoom to selection**으로 확대합니다. FFmpeg가 있으면 같은 메뉴에서 선택 구간을 24비트 WAV 또는 FLAC으로 내보낼 수 있습니다.
3. **채널별로 확인합니다.** 오른쪽의 **Levels**는 레벨과 파일 라우드니스, **Spectrum**은 실시간 스펙트럼, **Info**는 코덱 정보, **Mixer**는 채널별 음소거와 솔로를 제공합니다. 패널이 접혀 있으면 오른쪽 가장자리의 화살표로 다시 여세요.

| 단축키 | 동작 |
| --- | --- |
| `Space` / `K` | 재생 또는 일시정지 |
| `J` / `L` | 5초 뒤로 또는 앞으로 이동 |
| `,` / `.` | 이전 또는 다음 프레임 |
| `I` / `O` | 선택 구간의 시작 또는 끝 지정 |
| `Shift+R` | 선택 구간 반복 |
| `A` | 오디오 패널 표시 또는 숨기기 |
| `?` | 전체 단축키 보기 |

## 자주 쓰는 설정

| 설정 | 동작 |
| --- | --- |
| `videoPlayer.ffmpegPath` / `videoPlayer.ffprobePath` | 자동 탐색이 안 될 때 실행 파일의 전체 경로 지정 |
| `videoPlayer.transcode` | 지원하지 않는 오디오를 자동 처리(`auto`, 기본값)하거나, 먼저 묻거나, 처리하지 않음 |
| `videoPlayer.audioFormat` | 최대 8채널의 24비트 FLAC(기본값) 또는 파일이 작은 스테레오 MP3 |
| `videoPlayer.analysis` | 파형·스펙트로그램·라우드니스 분석 켜기 또는 끄기 |
| `videoPlayer.cacheSizeLimitMB` | 변환 오디오 캐시 한도. 기본값 4096 MB. |
| `videoPlayer.serveVideo` | 원격 세션에서 포워딩된 미디어 서버로 영상 전송. 기본값 켜짐. |

영상은 다시 인코딩하지 않습니다. VS Code가 재생할 수 없는 오디오만 설치된 FFmpeg로 따로 처리해 재생하고 캐시에 저장합니다. 원본 파일은 수정하지 않습니다. 캐시를 비우려면 명령 팔레트에서 **Frame & Signal: Clear Converted Audio Cache**를 실행하세요.

### 문제가 생기면

- **영상은 나오는데 소리가 없어요.** 확장이 실행되는 환경에서 `ffmpeg -version`과 `ffprobe -version`을 확인하고, `videoPlayer.transcode`가 `off`인지 확인하세요.
- **파형이 안 나와요.** 영상에 오디오 트랙이 있는지, 두 도구가 설치돼 있는지, `videoPlayer.analysis`가 켜져 있는지 확인하세요. 패널이 접혀 있으면 `A`를 누르세요.
- **영상 자체가 안 나와요.** 영상 디코딩은 VS Code 웹뷰가 담당합니다. 같은 MP4나 MOV라도 영상 코덱에 따라 재생되지 않을 수 있으니 H.264 영상으로 확인해 보세요. 오디오 트랙이 여러 개면 FFmpeg 경로에서는 첫 번째 트랙을 사용합니다.

## 소스에서 실행하기

이 저장소를 클론한 폴더에서 실행합니다.

```sh
npm ci
npm run compile
```

데스크톱 VS Code에서 프로젝트를 열고 `F5`를 누릅니다. 새로 뜬 Extension Development Host 창에서 MP4, M4V, MOV를 열어보세요. 설치용 패키지를 만들려면 아래 명령을 실행합니다.

```sh
npx @vscode/vsce package --no-dependencies --githubBranch main --out frame-and-signal-0.4.5.vsix
```

## 라이선스

확장 코드는 [MIT](LICENSE), 함께 제공하는 IBM Plex 폰트는 [SIL Open Font License 1.1](media/fonts/OFL.txt)을 따릅니다. [제3자 고지](THIRD_PARTY_NOTICES.md)도 참고하세요.
