# Video Player (with sound)

VS Code에서 MP4·M4V·MOV를 재생하면서 파형, 스펙트로그램, 라우드니스와 채널별 레벨을 확인하는 확장입니다.

## 설치

1. VS Code Extensions (`Ctrl+Shift+X`)에서 **Video Player (with sound)**를 검색해 설치합니다. VSIX 파일이 있다면 **Install from VSIX...**로도 설치할 수 있습니다.
2. AAC 등 VS Code가 지원하지 않는 오디오 재생, 파일 분석 및 구간 내보내기에는 **FFmpeg와 ffprobe**가 필요합니다. Windows에서는 `winget install Gyan.FFmpeg`로 설치할 수 있습니다. Remote SSH·WSL·Dev Container에서는 확장이 실행되는 호스트에 설치하세요.
3. VS Code를 다시 열고 MP4·M4V·MOV 파일을 엽니다. FFmpeg를 찾지 못하면 `videoPlayer.ffmpegPath`와 `videoPlayer.ffprobePath`를 확인하세요.

FFmpeg는 확장에 포함되지 않으며 확장이 대신 내려받지 않습니다. FFmpeg가 없어도 VS Code webview가 지원하는 영상과 소리는 그대로 재생됩니다. H.264 + AAC 파일의 경우 영상만 나올 수 있습니다. [VS Code Webview 코덱 안내](https://code.visualstudio.com/api/extension-guides/webview)

## 화면 (0.3)

Linear 디자인 시스템(4단계 표면, hairline 테두리, 라벤더 강조색 하나)을 따른 플레이어 UI입니다.
**다크/라이트 테마**: 기본은 VS Code 테마를 따라가고(Auto), 트랜스포트의 테마 버튼으로 Auto → Dark → Light를 바꿉니다.
켜진 버튼(레인, Lin/dB, 탭, 반복 등)은 강조색으로 채워져 표시됩니다.
글꼴은 IBM Plex Sans / Plex Mono(OFL, 확장에 포함)를 쓰고, 숫자는 고정폭으로 맞춥니다.
**팔레트**: 테마 버튼을 누르면 모드(Auto/Dark/Light)와 팔레트를 고릅니다 —
Tide(`#021F28` `#01FFC3` `#00B5B5` `#FF4D78`), Twilight(`#0D1E4C` `#C48CB3` `#E5C9D7` `#83A6CE` `#26415E` `#0B1B32`),
Ember(`#181A2F` `#242E49` `#37415C` `#FDA481` `#B4182D` `#54162B`), Supernova(`#111111` `#FFC700` `#FFDE69` `#FFFFFF`),
Deep Matrix(`#0B1A12` `#B4FF00`), Synthwave(`#3B0855` `#852467` `#FD9083` `#EE3270` `#498095` `#30C0B7`).
각 팔레트에서 배경 사다리·글자 단계·강조색·데이터 색(파형/스펙트럼, 라우드니스/선택, 미터)과 스펙트로그램 색상표(`Palette`)를
만들고(`media/palettes.js`), 다크·라이트 모두 데이터 색 대비 3:1 이상, 본문 글자 7:1 이상, 강조색 위 글자 4.5:1 이상,
색상표 밝기 단조 증가를 확인했습니다. 스펙트로그램은 Magma, Inferno, Viridis, Cividis, Gray도 고를 수 있습니다.
오른쪽 패널은 `›`로 접고 `‹`로 다시 엽니다. 창이 좁으면 처음에는 접혀 있고, 열면 타임라인 위에 겹쳐 표시됩니다. 타임라인에는 레인 켜기/끄기만 표시하고, 파형 스케일·스펙트로그램·선택·확대 설정은 **Tools**에서 펼칩니다.

- **타임라인** (아래 패널, 위 경계를 끌어 크기 조절)
  - 채널별 **파형**(픽셀마다 최소/최대 + RMS — Audacity·Audition과 같은 방식, 왼쪽에 dBFS 눈금, Lin/dB 스케일, 클리핑 표시)
  - **스펙트로그램**: `Mel`(128 밴드, torchaudio `MelSpectrogram` 기본값과 동일: HTK mel, 정점 1인 삼각 필터, 정규화 없음,
    Hann 창, 파워 → dB — numpy 참조 구현과 비교해 차이 0 dB), `Linear`(STFT 파워, 선형 주파수 축, 최대 1024 bin),
    `Log`(같은 STFT를 로그 주파수 축으로). 단축키 `S`로 전환. 0 dB = 풀스케일 사인파.
  - **라우드니스**
    (EBU R128 momentary/short-term 곡선, integrated 기준선, −14/−23 LUFS 참조선, 범례)
  - 클릭: 이동 · 드래그: 구간 선택 · Shift-클릭: 선택 확장 · 더블클릭: 선택 구간 확대
  - **샘플 단위 확대**(Audition처럼): 휠로 샘플 24개가 화면을 채울 때까지(48 kHz에서 0.5 ms) 확대됩니다. 분석 버킷보다 세밀해지면
    보이는 구간의 원본 샘플을 ffmpeg로 읽어 그리고(픽셀당 여러 샘플 → 최소/최대/RMS, 샘플이 픽셀보다 적으면 → 샘플 점과 선),
    마우스를 올리면 가장 가까운 샘플의 번호·값(±1.0 / 16-bit smpl / dBFS)이 보입니다. 눈금자는 10 µs 단위(소수 5자리)까지 내려갑니다.
    이때 Lin 스케일의 세로 눈금은 Audition처럼 **샘플 값(±32768)** 으로 바뀝니다(dB 스케일은 dBFS 그대로).
    최대 배율에서 더 확대해도 화면이 움직이지 않습니다.
  - 휠: 시간 확대/축소 · Shift-휠/가로 스크롤/**눈금자 드래그: 화면 이동**(눈금자 클릭: 그 시간으로 이동) · **재생 헤드 드래그: 스크럽** · 아래 개요 막대로 전체 탐색
  - **세로 확대**: Alt-휠 또는 왼쪽 눈금 위에서 휠 → 파형은 게인(최대 +36 dB), 스펙트로그램은 마우스 위치 주파수 대역 확대.
    눈금 더블클릭으로 원래대로, 레인 바의 ↕ 버튼으로 둘 다 조절, 맞춤 버튼(`0`)은 시간·세로 모두 초기화
  - 마우스 위치의 시간, 채널 피크/RMS와 커서 높이의 dBFS, 주파수와 dB, LUFS를 바로 표시
  - 레인 바는 역할별 묶음(레인 / Wave / Spectrogram / Selection / Time / Height)으로 나뉘고, 창이 좁아지면 묶음 단위로 줄바꿈
  - **시간 직접 입력**: Selection 칸에 시작·끝을 `12.5`, `12.5s`, `1:02.5`, `00:01:02.500` 형식 아무거나로 넣고 Enter.
    트랜스포트의 현재 시간을 클릭하면 같은 형식으로 원하는 시간으로 이동 (입력칸에 예시가 들어 있고, 입력 중에는 형식 안내가 뜸)
  - Time: `−` / 배율 / `+`, To selection, Fit, Follow(재생 중 확대된 화면을 재생 위치에 맞춰 스크롤) ·
    Height: 파형 게인·스펙트로그램 대역 `−` / `+` (가운데 숫자 클릭하면 초기화)
  - 구간을 드래그해 선택하면 바로 **메뉴**가 뜹니다: 구간 재생 / **구간 반복**(Shift+R) / 구간 확대 / **WAV·FLAC 24bit 내보내기**(ffmpeg 필요) / 선택 해제.
    타임라인을 우클릭해도 같은 메뉴(선택이 없으면 여기서 재생 / 여기서 선택 시작 / 전체 보기)
- **Levels**: 입력 채널별(5.1/7.1이면 채널마다) 피크/RMS 미터와 피크 홀드, 클립 표시, 출력 L/R, 위상 상관계수,
  파일 전체 통계(Integrated LUFS, LRA, 최대 momentary/short-term, 샘플 피크, 클리핑 샘플 수)
- **Spectrum**: 실시간 스펙트럼(로그 주파수, FFT 2048~32768, 피크 홀드, 최대 주파수, 커서 값), 위상 스코프(벡터스코프)
- **Info**: 컨테이너, 영상(코덱/해상도/fps/픽셀 형식/비트레이트/색공간), 오디오(코덱/프로파일/샘플레이트/채널 배치/
  비트 깊이/비트레이트), 재생 경로(네이티브 / ffmpeg 스트림 / 캐시), 출력 장치, 채널별 피크·RMS·DC·클리핑
- **Mixer**: 채널별 Mute / Solo / 위상 반전 / 트림(−24~+12 dB), 모노 합산, L/R 교체. 재생에만 적용(파일은 그대로)
- **트랜스포트**: 재생, ±5초, 프레임 단위 이동, 처음/끝, 반복, 속도(0.25~4×), 볼륨 +12 dB까지,
  배속을 바꾸면 `Natural pitch`(목소리 높이 그대로) / `Tape pitch`(빠르면 높게, 느리면 낮게) 버튼이 나타남, 현재 프레임을 이미지로 복사, 타임코드 복사, 에디터 최대화(webview는 전체 화면이 막혀 있어 VS Code 에디터 그룹을 최대화)
- 다채널 출력: 장치 채널이 충분하면 그대로, 아니면 ITU 방식(센터·서라운드 −3 dB, LFE 제외)으로 스테레오 다운믹스
- 단축키: `?`로 목록 (Space/K 재생, J/L ±5초, ←/→ ±1초, `,` `.` 프레임, I/O 선택, R 반복, Shift+R 선택 구간 반복, M 음소거, ↑/↓ 볼륨,
  `[` `]` 속도, `+` `-` `0` `Z` 확대, 1/2/3 레인, A 패널, F 에디터 최대화)

분석 데이터는 ffmpeg가 있으면 확장 쪽 worker thread에서 만들고(5분 7.1 영상 약 3초), 캐시합니다.
Integrated loudness와 LRA는 ffmpeg `ebur128` 필터와 0.1 LU 이내로 일치합니다.

## 동작 방식

1. 원본 파일을 바로 재생합니다. 영상은 원본 그대로이고, 복사하거나 다시 인코딩하지 않습니다.
2. **ffmpeg가 있으면**: `ffprobe`로 오디오 코덱과 채널 수를 확인하고, 재생 불가 코덱이면 소리만 따로 재생합니다.
   - 기본은 **FLAC 24bit (무손실)**: 디코딩된 소리를 그대로 담고, **채널도 원본 그대로**(5.1, 7.1 등, 최대 8채널) 유지합니다.
     스테레오 스피커/헤드폰에서는 Chromium이 알아서 다운믹스합니다. `videoPlayer.audioFormat: "mp3"`로 바꾸면 작은 스테레오 MP3를 씁니다.
   - 확장이 `127.0.0.1`에 로컬 오디오 서버를 띄우고, webview의 숨은 `<audio>`가 거기서 소리를 받습니다.
   - **처음에는 스트리밍**: ffmpeg가 현재 위치부터 바로 흘려보내서 열자마자 소리가 납니다.
     ```
     ffmpeg -ss <t> -i in.mp4 -vn -map 0:a:0 -af asetnsamples=n=4096:p=0 \
            -c:a flac -sample_fmt s32 -bits_per_raw_sample 24 -f flac pipe:1
     ```
     (`asetnsamples`: 탐색 직후 첫 프레임이 몇 샘플뿐이면 FLAC 인코더가 거부하므로 고정 크기로 다시 묶습니다. 샘플은 그대로입니다.)
   - **동시에 뒤에서 파일 추출**: 끝나면 그 파일(Range 지원, 탐색 가능)로 자연스럽게 바꿉니다.
     다음에 열면 캐시 파일로 바로 재생합니다. 캐시 크기: FLAC 스테레오 분당 약 5~10MB, 7.1 분당 약 25MB, MP3 분당 약 1.5MB.
     `videoPlayer.cacheSizeLimitMB`(기본 4096)를 넘으면 오래 안 쓴 것부터 지웁니다.
   - 검증: AAC(모노/스테레오 96k/쿼드/5.1/7.1), AC-3, E-AC-3, DTS, TrueHD, Opus 5.1, ALAC 24bit, MP2 모두
     원본 디코딩 결과와 비트 단위로 같고(24bit 기준) 채널 배치도 맞았습니다.
3. **동기화** (`media/player.js`)
   - 재생/일시정지/속도/볼륨은 video를 따라갑니다.
   - 탐색: 파일 모드는 audio를 같은 위치로 이동, 스트림 모드는 새 위치부터 ffmpeg를 다시 시작합니다.
     audio가 준비될 때까지 video를 잠깐 멈췄다가 같이 시작합니다.
   - 200ms마다 어긋남을 확인해서 20ms 이상이면 audio 속도를 최대 ±5% 조정하고, 300ms 이상이면 다시 맞춥니다.
   - headless Chrome 테스트(7.1 FLAC)에서 스트리밍, 탐색, 1.5배속, 파일 전환 모두 어긋남 약 30ms 이내였습니다.
4. **ffmpeg 또는 ffprobe가 없으면** VS Code가 자체적으로 지원하는 재생만 사용합니다. 오디오 분석과 내보내기는 사용할 수 없습니다.

## 원격 (Remote-SSH, WSL, Dev Container)

확장은 **서버 쪽**에서 실행됩니다 (`extensionKind: ["workspace"]`). 그래서 서버마다 확장이 설치되어 있어야 하고,
ffmpeg도 **서버에** 있어야 합니다. 서버 파일을 서버의 ffmpeg가 바로 읽으므로 영상 전체를 PC로 옮기지 않습니다.

- 오디오 서버는 서버의 `127.0.0.1`에 뜨고, `vscode.env.asExternalUri`가 VS Code 원격 연결로 그 포트를 PC에 포워딩합니다.
  webview는 포워딩된 주소로 소리를 받습니다. (webview `portMapping`도 같은 목적이지만 VS Code 1.147에서는 원격 터널을
  만들고 버리는 버그가 있어 쓰지 않습니다.)
- **영상도 같은 포워딩 포트로** 받습니다(`/video`, Range 지원). VS Code의 webview 리소스 로더는 원격에서 요청마다
  확장 호스트 연결을 거쳐 큰 영상이 느리기 때문입니다. 포트에 닿지 못하면 자동으로 리소스 로더로 돌아갑니다.
  끄려면 `videoPlayer.serveVideo: false`.
- **서버에 설치**: 서버에 연결된 창에서 확장 화면(Ctrl+Shift+X) → Video Player → **"Install in SSH: <host>"**.
  서버마다 한 번이면 되고, 이후 버전을 올리면 같은 버튼(또는 서버 터미널에서 `code --install-extension <vsix>`)으로 갱신합니다.
  (`remote.SSH.defaultExtensions`는 마켓플레이스 확장만 자동 설치하므로 vsix로 만든 이 확장에는 안 됩니다.)
- **FFmpeg와 ffprobe는 서버에 직접 설치**합니다. 예를 들어 Debian/Ubuntu에서는 `sudo apt install ffmpeg`, Conda 환경에서는 `conda install -c conda-forge ffmpeg`를 사용할 수 있습니다.
- 원격 호스트의 PATH에 잡히지 않으면 설정의 **Remote [SSH: 호스트]** 탭에서 `videoPlayer.ffmpegPath`와 필요 시 `videoPlayer.ffprobePath`를 지정하세요.

## 구조

```
src/extension.ts            확장 진입점, 캐시 삭제 명령
src/videoEditorProvider.ts  커스텀 에디터: webview 생성, 코덱 확인, 스트림/파일 오디오 연결
src/audioServer.ts          로컬 미디어 서버: /stream?t= (ffmpeg 실시간), /file (캐시 FLAC/MP3, Range), /video (원격용 영상, Range)
src/media.ts                ffprobe 미디어 정보 요약, 선택 구간 내보내기
src/analysisWorker.ts       worker thread: ffmpeg로 디코딩해서 analysis.js 실행
src/ffmpeg.ts               ffmpeg/ffprobe 탐색, 코덱·채널 확인, 오디오 추출, 스트림 프로세스, 캐시 정리
media/player.js             webview 재생 엔진: audio 동기화, 무음 감지
media/ui.js                 webview UI: 트랜스포트, 타임라인(파형/스펙트로그램/라우드니스), 미터, 스펙트럼, 정보, 믹서
media/audioGraph.js         WebAudio 라우팅: 채널 스트립, 다운믹스 행렬, 마스터 게인, 미터/스펙트럼 탭
media/analysis.js           파형 피크, mel 스펙트로그램, EBU R128 라우드니스 (확장 worker 및 webview UI에서 사용)
media/player.css
```

디버깅: webview DevTools(`Developer: Open Webview Developer Tools`)에서 `window.__videoPlayer`로
audio/video 상태와 현재 모드를 볼 수 있습니다.

## 설정

| 설정 | 기본값 | 설명 |
| --- | --- | --- |
| `videoPlayer.ffmpegPath` | `""` | ffmpeg 경로. 비우면 PATH에서 찾음 |
| `videoPlayer.ffprobePath` | `""` | ffprobe 경로. 비우면 ffmpeg 옆, 그다음 PATH |
| `videoPlayer.transcode` | `auto` | `auto` / `ask` / `off` |
| `videoPlayer.audioFormat` | `flac` | `flac`: 무손실, 원본 채널 유지 / `mp3`: 작은 스테레오 |
| `videoPlayer.mp3Bitrate` | `192k` | `audioFormat: mp3`일 때 비트레이트 (ffmpeg 경로) |
| `videoPlayer.analysis` | `true` | 파형/스펙트로그램/라우드니스 분석 (결과는 캐시) |
| `videoPlayer.cacheSizeLimitMB` | `4096` | 오디오 캐시 최대 크기. 넘으면 오래 안 쓴 것부터 삭제. `0`은 제한 없음 |
| `videoPlayer.serveVideo` | `true` | 원격에서 영상을 포워딩 포트로 받음(빠름). 실패하면 자동으로 VS Code 리소스 로더 |

테마·팔레트·컬러맵·스펙트로그램 방식·dB 범위·FFT 크기·레인 구성·패널 크기 같은 화면 설정은 모든 플레이어가 공유합니다.
마지막으로 바꾼 값이 다음에 여는 파일에 적용되고, 테마와 팔레트는 이미 열린 다른 플레이어에도 바로 반영됩니다.
확대 위치·볼륨·반복 같은 보기 상태는 파일마다 따로입니다.

명령: **Video Player: Clear Converted Audio Cache**

## 개발

```bash
npm ci
npm run compile
```

VS Code에서 F5 → Extension Development Host에서 mp4/mov 파일을 열면 됩니다.
Windows에서 ffmpeg 설치: `winget install Gyan.FFmpeg`

## TODO

- [ ] HEVC / ProRes 영상 프록시
- [ ] 9채널 이상 원본은 7.1로 다운믹스합니다 (FLAC 한도 8채널).
- [ ] 오디오 트랙 선택 (지금은 첫 번째 트랙만)

## 라이선스

확장 자체 코드는 [MIT](LICENSE), 포함된 IBM Plex 폰트는 [SIL Open Font License 1.1](media/fonts/OFL.txt)을 따릅니다. [제3자 고지](THIRD_PARTY_NOTICES.md)를 참고하세요.
