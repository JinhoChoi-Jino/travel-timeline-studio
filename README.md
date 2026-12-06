# CHRONOCUT — Travel Timeline Video Studio

Google Photos와 로컬 여행 사진·동영상을 촬영 시간순으로 자동 정렬해, 화면 정중앙에 날짜·시간(`YYYY.MM.DD` / `HH:mm`), 우측 하단에 지명이 표시되는 **Shardee 스타일 여행 타임라인 MP4 동영상**을 제작하고 Google Drive에 직접 저장하는 순수 클라이언트 React(Vite + TypeScript + Tailwind CSS) 웹 앱입니다.

- **라이브 웹 앱 (GitHub Pages)**: https://jinhochoi-jino.github.io/travel-timeline-studio/

## 주요 기능

- **인증 및 Google API 연동 (백엔드 없는 순수 SPA)**
  - Google Identity Services(GIS) 토큰 클라이언트(`VITE_GOOGLE_CLIENT_ID`)
  - **Google Photos Picker API**: 세션 생성 → 선택 팝업 → 폴링(`mediaItemsSet`) → `Authorization: Bearer` Blob fetch로 CORS 없이 미디어 로드
  - **Google Drive API v3**: 루트의 `Travel_Timeline_Videos` 폴더 자동 확인/생성 후 `YYYYMMDD_여행타임라인.mp4` 멀티파트 업로드 및 바로 열기(`webViewLink`) 제공
  - Client ID 없이도 **로컬 파일 업로드 모드**로 전체 편집 및 MP4 내보내기 가능
- **미디어 포맷 & 메타데이터**
  - `.jpg`, `.png`, `.webp`, 아이폰 `.heic`(업로드 즉시 `heic2any`로 JPEG 자동 변환), `.mp4`, `.mov` 지원
  - `exifr`로 `DateTimeOriginal` 및 GPS 위도/경도 추출 (HEIC 변환 전 원본에서 추출)
  - BigDataCloud(Nominatim 폴백) 역지오코딩으로 우측 하단 지명 자동 매핑 + 인라인 지명/시간 수정
  - 촬영 시간 누락 파일은 `시간 미확인` 배지 표시 및 `YYYY-MM-DD HH:mm` 인라인 입력
- **Shardee 스타일 연출 & 오디오 · MP4 인코딩**
  - 화면 비율 실시간 전환: `9:16` (1080×1920), `1:1` (1080×1080), `16:9` (1920×1080)
  - 중앙 타임코드 전환 애니메이션: **페이드 전환 (Fade)** vs **카운트업 (Count-Up 롤링)**
  - 컷당 간격 원클릭 선택: `1.5초` / `3초` / `5초`
  - Web Audio API 내장 BGM 프리셋 3종(`잔잔한 여행`, `경쾌한 브이로그`, `감성 피아노`) + 사용자 MP3/M4A 업로드
  - 인스타그램 최적화 MP4 (H.264 + AAC + FastStart): `WebCodecs + mp4-muxer` 우선 사용, 미지원 브라우저 `@ffmpeg/ffmpeg`(FFmpeg.wasm) 자동 폴백

## Google Photos / Drive 연동 설정 방법

1. [Google Cloud Console](https://console.cloud.google.com/)에서 프로젝트 생성 후 아래 API 활성화:
   - **Google Photos Picker API**
   - **Google Drive API**
2. **OAuth 동의 화면** 구성 후 테스트 사용자에 본인 Google 계정 추가
3. **사용자 인증 정보 → OAuth 2.0 클라이언트 ID (웹 애플리케이션)** 생성:
   - **승인된 자바스크립트 원본 (Authorized JavaScript origins)** 에 아래 주소 등록:
     - `https://jinhochoi-jino.github.io`
     - `http://localhost:5173` (로컬 개발용)
4. 발급된 Client ID 적용 (2가지 중 선택):
   - **가장 간단한 방법**: 웹 앱 우측 상단 설정 아이콘(⚙) 클릭 → Client ID 붙여넣기 후 저장
   - **자동 빌드 적용**: GitHub 저장소 `Settings → Secrets and variables → Actions`에 `VITE_GOOGLE_CLIENT_ID` 시크릿 등록 후 재배포

## Google Photos 동영상 CORS 프록시 (Cloudflare Worker)

Google Photos Picker API 동영상(`=dv`)은 `video-downloads.googleusercontent.com` 리다이렉트 시 브라우저 CORS 헤더가 누락됩니다. 저장소에 포함된 초경량 프록시([worker/cors-proxy.js](./worker/cors-proxy.js))를 무료 Cloudflare Worker로 배포하면 Google Photos 동영상을 정지 프레임이 아닌 실제 움직이는 동영상 클립으로 바로 불러올 수 있습니다.

1. [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → Create Worker**
2. `worker/cors-proxy.js` 파일 내용을 붙여넣고 **Deploy** 클릭 (`*.googleusercontent.com` 도메인만 허용하는 화이트리스트 적용)
3. 발급된 주소(예: `https://chronocut-cors-proxy.your-name.workers.dev`)를 적용:
   - **웹 앱에서 바로 적용**: 상단 설정 아이콘(⚙) → `VITE_CORS_PROXY_URL` 입력 후 저장
   - **자동 빌드 영구 적용**: GitHub 저장소 `Actions Secrets`에 `VITE_CORS_PROXY_URL` 등록 후 재배포

## 로컬 개발 실행

```bash
npm install
cp .env.example .env
# .env 파일에 VITE_GOOGLE_CLIENT_ID 입력 (미입력 시 로컬/데모 모드로 동작)
npm run dev
```
