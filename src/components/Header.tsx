import {
  Cloud,
  Download,
  Film,
  ImagePlus,
  LogIn,
  LogOut,
  Settings2,
  Upload,
} from 'lucide-react';
import type { GoogleAuthState } from '../types/timeline';

interface HeaderProps {
  auth: GoogleAuthState;
  clipCount: number;
  isBusy: boolean;
  onLocalUploadClick: () => void;
  onGooglePhotosClick: () => void;
  onGoogleSignIn: () => void;
  onGoogleSignOut: () => void;
  onOpenGoogleConfig: () => void;
  onOpenExport: () => void;
}

export function Header({
  auth,
  clipCount,
  isBusy,
  onLocalUploadClick,
  onGooglePhotosClick,
  onGoogleSignIn,
  onGoogleSignOut,
  onOpenGoogleConfig,
  onOpenExport,
}: HeaderProps) {
  const isSignedIn = Boolean(auth.accessToken && auth.expiresAt && auth.expiresAt > Date.now());

  return (
    <header className="shrink-0 border-b border-white/[0.08] bg-[#0c0c0f]/95 backdrop-blur-md pt-[env(safe-area-inset-top)] z-30">
      <div className="h-14 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2">
        {/* Brand */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
          <div className="w-8 h-8 rounded-lg bg-zinc-100 text-zinc-950 flex items-center justify-center shrink-0 shadow-sm">
            <Film className="w-4 h-4 stroke-[2.2]" />
          </div>
          <div className="flex items-baseline gap-2.5 min-w-0">
            <h1 className="font-display font-semibold tracking-tight text-sm sm:text-[15px] text-zinc-100 whitespace-nowrap">
              CHRONOCUT
            </h1>
            <span className="hidden md:inline-block text-[11px] font-medium text-zinc-500 tracking-wide uppercase whitespace-nowrap">
              Travel Timeline Studio
            </span>
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            id="header-local-upload-btn"
            type="button"
            onClick={onLocalUploadClick}
            disabled={isBusy}
            aria-label="로컬 사진·동영상 추가"
            title="로컬 사진·동영상 추가"
            className="inline-flex items-center justify-center gap-1.5 h-9 w-9 sm:w-auto sm:px-3 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-900 hover:bg-zinc-800 border border-white/[0.09] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Upload className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-zinc-300 sm:text-zinc-400" />
            <span className="hidden sm:inline">로컬 추가</span>
          </button>

          <button
            id="header-gphotos-btn"
            type="button"
            onClick={onGooglePhotosClick}
            disabled={isBusy}
            aria-label="구글 포토에서 불러오기"
            title="Google Photos Picker API로 사진/동영상 선택"
            className="inline-flex items-center justify-center gap-1.5 h-9 w-9 sm:w-auto sm:px-3 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-900 hover:bg-zinc-800 border border-white/[0.09] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <ImagePlus className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-amber-400" />
            <span className="hidden md:inline">구글 포토에서 불러오기</span>
            <span className="hidden sm:inline md:hidden">구글 포토</span>
          </button>

          {/* Google Auth Status */}
          {isSignedIn ? (
            <div className="hidden sm:flex items-center gap-1.5 h-9 pl-2.5 pr-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300 whitespace-nowrap shrink-0">
              <Cloud className="w-3.5 h-3.5" />
              <span className="font-medium">Google 연결됨</span>
              <button
                id="header-google-signout-btn"
                type="button"
                onClick={onGoogleSignOut}
                className="p-1 rounded hover:bg-emerald-500/20 text-emerald-200 transition-colors cursor-pointer"
                title="로그아웃"
              >
                <LogOut className="w-3 h-3" />
              </button>
            </div>
          ) : auth.isConfigured ? (
            <button
              id="header-google-signin-btn"
              type="button"
              onClick={onGoogleSignIn}
              disabled={isBusy}
              className="hidden sm:inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 bg-zinc-900/70 hover:bg-zinc-800 border border-white/[0.08] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <LogIn className="w-3.5 h-3.5 text-zinc-400" />
              <span>Google 로그인</span>
            </button>
          ) : null}

          <button
            id="header-google-config-btn"
            type="button"
            onClick={onOpenGoogleConfig}
            aria-label="Google API 및 프록시 설정"
            title="Google Client ID 및 Cloudflare Worker CORS 프록시 설정"
            className="inline-flex items-center justify-center gap-1.5 h-9 w-9 sm:w-auto sm:px-2.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-200 bg-zinc-900/60 hover:bg-zinc-800 border border-white/[0.07] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Settings2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
            {!auth.isConfigured && <span className="hidden lg:inline">API 설정</span>}
          </button>

          <div className="w-px h-5 bg-white/[0.08] mx-0.5 hidden sm:block shrink-0" />

          <button
            id="header-export-btn"
            type="button"
            onClick={onOpenExport}
            disabled={clipCount === 0 || isBusy}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3 sm:px-3.5 rounded-lg text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-white transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shadow-sm whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 stroke-[2.2] shrink-0" />
            <span className="sm:hidden">내보내기</span>
            <span className="hidden sm:inline">MP4 내보내기</span>
          </button>
        </div>
      </div>
    </header>
  );
}
