import {
  Cloud,
  Download,
  Film,
  ImagePlus,
  LogIn,
  LogOut,
  Settings2,
  Sparkles,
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
  onLoadDemo: () => void;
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
  onLoadDemo,
  onOpenExport,
}: HeaderProps) {
  const isSignedIn = Boolean(auth.accessToken && auth.expiresAt && auth.expiresAt > Date.now());

  return (
    <header className="h-14 shrink-0 border-b border-white/[0.08] bg-[#0c0c0f]/95 backdrop-blur-md px-4 lg:px-6 flex items-center justify-between gap-3 z-30">
      {/* Brand */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-8 h-8 rounded-lg bg-zinc-100 text-zinc-950 flex items-center justify-center shrink-0 shadow-sm">
          <Film className="w-4 h-4 stroke-[2.2]" />
        </div>
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="font-display font-semibold tracking-tight text-[15px] text-zinc-100 truncate">
            CHRONOCUT
          </h1>
          <span className="hidden sm:inline-block text-[11px] font-medium text-zinc-500 tracking-wide uppercase">
            Travel Timeline Studio
          </span>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2">
        {clipCount === 0 && (
          <button
            id="header-demo-btn"
            type="button"
            onClick={onLoadDemo}
            disabled={isBusy}
            className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/20 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>데모 체험</span>
          </button>
        )}

        <button
          id="header-local-upload-btn"
          type="button"
          onClick={onLocalUploadClick}
          disabled={isBusy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-900 hover:bg-zinc-800 border border-white/[0.09] transition-colors cursor-pointer disabled:opacity-50"
        >
          <Upload className="w-3.5 h-3.5 text-zinc-400" />
          <span className="hidden sm:inline">로컬 추가</span>
        </button>

        <button
          id="header-gphotos-btn"
          type="button"
          onClick={onGooglePhotosClick}
          disabled={isBusy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-200 bg-zinc-900 hover:bg-zinc-800 border border-white/[0.09] transition-colors cursor-pointer disabled:opacity-50"
          title="Google Photos Picker API로 사진/동영상 선택"
        >
          <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden md:inline">구글 포토에서 불러오기</span>
          <span className="md:hidden">구글 포토</span>
        </button>

        {/* Google Auth Status */}
        {isSignedIn ? (
          <div className="hidden sm:flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300">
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
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-zinc-100 bg-zinc-900/70 hover:bg-zinc-800 border border-white/[0.08] transition-colors cursor-pointer"
          >
            <LogIn className="w-3.5 h-3.5 text-zinc-400" />
            <span>Google 로그인</span>
          </button>
        ) : (
          <button
            id="header-google-config-btn"
            type="button"
            onClick={onOpenGoogleConfig}
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-zinc-200 bg-zinc-900/60 hover:bg-zinc-800 border border-white/[0.07] transition-colors cursor-pointer"
            title="Google OAuth Client ID 설정 (미설정 시 데모/로컬 모드 사용 가능)"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">로컬 · 데모 모드</span>
          </button>
        )}

        <div className="w-px h-5 bg-white/[0.08] mx-0.5 hidden sm:block" />

        <button
          id="header-export-btn"
          type="button"
          onClick={onOpenExport}
          disabled={clipCount === 0 || isBusy}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-white transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shadow-sm"
        >
          <Download className="w-3.5 h-3.5 stroke-[2.2]" />
          <span>MP4 내보내기</span>
        </button>
      </div>
    </header>
  );
}
