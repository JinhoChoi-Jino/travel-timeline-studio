import { Cloud, FolderUp, ImagePlus, MapPin, Music, Sparkles } from 'lucide-react';

interface EmptyWelcomeStageProps {
  isConfigured: boolean;
  isBusy: boolean;
  onLocalUploadClick: () => void;
  onGooglePhotosClick: () => void;
  onLoadDemo: () => void;
  onOpenGoogleConfig: () => void;
}

export function EmptyWelcomeStage({
  isConfigured,
  isBusy,
  onLocalUploadClick,
  onGooglePhotosClick,
  onLoadDemo,
  onOpenGoogleConfig,
}: EmptyWelcomeStageProps) {
  return (
    <div className="w-full h-full flex items-center justify-center p-6 lg:p-10">
      <div className="max-w-xl w-full studio-surface rounded-2xl p-7 sm:p-9 shadow-2xl">
        <div className="space-y-2.5 mb-7">
          <p className="text-[11px] font-mono uppercase tracking-[0.2em] text-amber-400/90">
            Auto-Sorted Travel Reel
          </p>
          <h2 className="font-display text-2xl sm:text-[28px] font-semibold tracking-tight text-zinc-50 leading-snug">
            여행의 시간과 장소를
            <br />
            하나의 타임라인 필름으로
          </h2>
          <p className="text-sm text-zinc-400 leading-relaxed">
            사진(.JPG, .PNG, .WEBP, 아이폰 .HEIC)과 짧은 동영상(.MP4, .MOV)을 불러오면 촬영 시간순으로
            자동 정렬하고, 중앙 타임코드와 우측 하단 지명이 담긴 인스타그램용 MP4 영상을 즉시 생성합니다.
          </p>
        </div>

        {/* Primary Drop / Action Area */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
          <button
            id="welcome-local-upload-btn"
            type="button"
            onClick={onLocalUploadClick}
            disabled={isBusy}
            className="group flex flex-col items-start gap-2.5 p-4 rounded-xl bg-zinc-100 hover:bg-white text-zinc-950 transition-all text-left cursor-pointer disabled:opacity-50"
          >
            <div className="w-9 h-9 rounded-lg bg-zinc-950/10 flex items-center justify-center">
              <FolderUp className="w-4.5 h-4.5 stroke-[2.1]" />
            </div>
            <div>
              <div className="text-sm font-semibold">로컬 사진 · 동영상 선택</div>
              <div className="text-[11px] text-zinc-600 mt-0.5">
                HEIC 자동 변환 · EXIF 시간 &amp; GPS 추출
              </div>
            </div>
          </button>

          <button
            id="welcome-gphotos-btn"
            type="button"
            onClick={onGooglePhotosClick}
            disabled={isBusy}
            className="group flex flex-col items-start gap-2.5 p-4 rounded-xl bg-zinc-900 hover:bg-zinc-800/90 text-zinc-100 border border-white/[0.1] transition-all text-left cursor-pointer disabled:opacity-50"
          >
            <div className="w-9 h-9 rounded-lg bg-amber-500/12 text-amber-400 flex items-center justify-center">
              <ImagePlus className="w-4.5 h-4.5" />
            </div>
            <div>
              <div className="text-sm font-semibold">구글 포토에서 불러오기</div>
              <div className="text-[11px] text-zinc-400 mt-0.5">
                {isConfigured ? 'Photos Picker API 연동 준비됨' : 'Client ID 연동 또는 설정 안내'}
              </div>
            </div>
          </button>
        </div>

        {/* Instant 1-Click Demo Mode */}
        <button
          id="welcome-demo-btn"
          type="button"
          onClick={onLoadDemo}
          disabled={isBusy}
          className="w-full flex items-center justify-between gap-3 px-4 py-3.5 rounded-xl bg-amber-500/[0.08] hover:bg-amber-500/[0.14] border border-amber-500/20 text-left transition-colors cursor-pointer disabled:opacity-50"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-300 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-semibold text-amber-100 truncate">
                도쿄 · 교토 여행 데모 샘플로 바로 체험하기
              </div>
              <div className="text-[11px] text-amber-200/70 truncate">
                Google 로그인 없이 5컷 자동 정렬 · BGM · MP4 인코딩 즉시 테스트
              </div>
            </div>
          </div>
          <span className="text-xs font-medium text-amber-300 shrink-0">시작 →</span>
        </button>

        {/* Subtle feature strip */}
        <div className="mt-6 pt-5 border-t border-white/[0.07] flex flex-wrap items-center justify-between gap-3 text-[11px] text-zinc-500">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-zinc-400" />
              GPS 자동 지명 매핑
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Music className="w-3.5 h-3.5 text-zinc-400" />
              내장 BGM 3종
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Cloud className="w-3.5 h-3.5 text-zinc-400" />
              Drive 직접 저장
            </span>
          </div>
          {!isConfigured && (
            <button
              type="button"
              onClick={onOpenGoogleConfig}
              className="text-zinc-400 hover:text-zinc-200 underline underline-offset-4 cursor-pointer"
            >
              Google Client ID 설정
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
