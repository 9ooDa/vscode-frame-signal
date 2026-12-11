# Frame & Signal

[English](README.md) · 한국어

**Frame & Signal은 영상 재생과 오디오 분석을 위한 VS Code 확장(VS Code extension)입니다.** MP4, M4V, MOV를 열면 한 편집기에서 영상, 파형, 스펙트로그램, 채널별 레벨을 확인할 수 있습니다.

![샘플 영상, 스테레오 파형, 스펙트로그램, 라우드니스 타임라인과 오른쪽 Levels 패널이 표시된 Frame & Signal 화면](docs/images/player-overview.png)

*타임라인 위의 **Tools**에서 분석과 확대 설정을, 오른쪽의 **Levels**에서 채널별 레벨과 파일 라우드니스를 확인합니다.*

## 빠른 시작

1. **확장을 설치합니다.** Marketplace에 등록되면 VS Code 확장 탭에서 **Frame & Signal**을 검색해 설치할 수 있습니다. `frame-and-signal-0.4.5.vsix` 파일을 가지고 있다면 명령 팔레트에서 **Extensions: Install from VSIX...**를 실행해 파일을 선택하세요.
2. **FFmpeg와 ffprobe를 설치합니다.** AAC 오디오 재생, 파형 분석, 구간 내보내기에 필요합니다. 아직 없다면 아래 설치 방법을 따라 하세요.
3. **영상을 엽니다.** 탐색기에서 MP4, M4V, MOV를 열거나 [아래 샘플](#샘플로-따라-하기)로 시작하세요. 다른 편집기로 열리면 영상 탭을 우클릭하고 **Reopen Editor With… → Frame & Signal**을 선택합니다. 오디오 패널이 숨겨져 있으면 `A`를 누르세요.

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

## 샘플로 따라 하기

[8초짜리 샘플 MP4 다운로드](https://raw.githubusercontent.com/9ooDa/vscode-frame-signal/main/docs/demo/frame-and-signal-demo.mp4)에서 예제 파일을 받으세요. 직접 만든 스테레오 테스트 음이 AAC로 들어 있어 FFmpeg 오디오가 제대로 재생되는지도 확인할 수 있습니다.

1. **샘플을 재생합니다.** 받은 파일을 열고 `Space`를 누르세요. FFmpeg가 연결되어 있으면 화면 위에 **AAC**와 **ffmpeg** 배지가 표시됩니다. 영상 아래에 파형과 스펙트로그램이 나타날 때까지 기다립니다.
2. **구간을 선택합니다.** 파형 위에서 **00:02**부터 **00:04**까지 드래그하세요. 마우스를 놓으면 선택 메뉴가 뜹니다. **Loop selection**으로 구간을 반복해서 듣거나, **Export as WAV…**로 24비트 오디오 파일을 저장합니다.
3. **분석 화면을 바꿔봅니다.** **Tools**에서 **Mel**을 **Linear**로 바꿔 주파수 축을 비교하세요. 오른쪽의 **Levels**에서 라우드니스를 확인하고 **Mixer**에서 채널을 음소거하거나 솔로로 들을 수 있습니다. 패널이 접혀 있으면 가장자리 화살표로 다시 여세요.

![Tools가 열린 타임라인에서 2초부터 4초까지 선택되어 있고 재생·반복·확대·오디오 내보내기 메뉴가 열린 화면](docs/images/timeline-selection.png)

*파형 위를 드래그하고 마우스를 놓으면 선택 메뉴가 열립니다.*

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
