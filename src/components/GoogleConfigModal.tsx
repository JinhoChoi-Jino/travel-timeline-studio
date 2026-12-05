import { useState } from 'react';
import { Check, KeyRound, ShieldCheck, X } from 'lucide-react';

interface GoogleConfigModalProps {
  isOpen: boolean;
  currentClientId: string;
  onSaveClientId: (clientId: string) => void;
  onClose: () => void;
}

export function GoogleConfigModal({
  isOpen,
  currentClientId,
  onSaveClientId,
  onClose,
}: GoogleConfigModalProps) {
  const [inputVal, setInputVal] = useState(currentClientId);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveClientId(inputVal.trim());
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-md studio-surface rounded-2xl overflow-hidden shadow-2xl border border-white/[0.1]">
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Google OAuth Client ID 설정</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs text-zinc-400 leading-relaxed">
            Google Photos 불러오기 및 Google Drive 직접 저장을 사용하려면 Google Cloud Console에서 발급한
            웹 애플리케이션 OAuth 2.0 Client ID가 필요합니다.
          </p>

          <div className="space-y-1.5">
            <label htmlFor="google-client-id-input" className="text-xs font-medium text-zinc-300 block">
              Client ID (<code className="font-mono text-zinc-400">VITE_GOOGLE_CLIENT_ID</code>)
            </label>
            <input
              id="google-client-id-input"
              type="text"
              value={inputVal}
              onChange={(e) => setInputVal(e.target.value)}
              placeholder="1234567890-abcdefg.apps.googleusercontent.com"
              className="w-full px-3 py-2 rounded-xl text-xs font-mono bg-zinc-950 border border-white/[0.1] focus:border-amber-400/60 text-zinc-100 placeholder:text-zinc-600 outline-none"
            />
          </div>

          <div className="rounded-xl bg-zinc-900/90 border border-white/[0.07] p-3.5 space-y-1.5 text-[11px] text-zinc-400">
            <div className="flex items-center gap-1.5 text-zinc-200 font-medium">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>필요한 OAuth Scope 및 API</span>
            </div>
            <ul className="list-disc pl-4 space-y-1 text-zinc-400">
              <li>Google Photos Picker API (<code className="font-mono text-[10px]">photospicker.mediaitems.readonly</code>)</li>
              <li>Google Drive API v3 (<code className="font-mono text-[10px]">drive.file</code>)</li>
              <li>Authorized JavaScript origins에 현재 도메인 등록 (<code className="font-mono text-[10px]">{window.location.origin}</code>)</li>
            </ul>
          </div>

          <p className="text-[11px] text-zinc-500">
            Client ID를 비워두어도 로컬 사진/동영상 업로드, HEIC 변환, 데모 체험, MP4 로컬 다운로드는 제한 없이 동작합니다.
          </p>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              닫기
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-zinc-100 hover:bg-white text-zinc-950 transition-colors cursor-pointer"
            >
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>저장</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
