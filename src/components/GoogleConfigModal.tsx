import { useEffect, useState } from 'react';
import { Check, Globe, KeyRound, ShieldCheck, X } from 'lucide-react';

interface GoogleConfigModalProps {
  isOpen: boolean;
  currentClientId: string;
  currentCorsProxyUrl: string;
  onSaveConfig: (clientId: string, corsProxyUrl: string) => void;
  onClose: () => void;
}

export function GoogleConfigModal({
  isOpen,
  currentClientId,
  currentCorsProxyUrl,
  onSaveConfig,
  onClose,
}: GoogleConfigModalProps) {
  const [clientIdInput, setClientIdInput] = useState(currentClientId);
  const [proxyUrlInput, setProxyUrlInput] = useState(currentCorsProxyUrl);

  useEffect(() => {
    if (isOpen) {
      setClientIdInput(currentClientId);
      setProxyUrlInput(currentCorsProxyUrl);
    }
  }, [isOpen, currentClientId, currentCorsProxyUrl]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveConfig(clientIdInput.trim(), proxyUrlInput.trim());
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto studio-surface rounded-2xl shadow-2xl border border-white/[0.1]">
        <div className="px-4 py-3.5 sm:px-5 sm:py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Google API &amp; 프록시 설정</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="google-client-id-input" className="text-xs font-medium text-zinc-300 block">
              Google OAuth Client ID (<code className="font-mono text-zinc-400">VITE_GOOGLE_CLIENT_ID</code>)
            </label>
            <input
              id="google-client-id-input"
              type="text"
              value={clientIdInput}
              onChange={(e) => setClientIdInput(e.target.value)}
              placeholder="1234567890-abcdefg.apps.googleusercontent.com"
              className="w-full px-3 py-2.5 sm:py-2 rounded-xl text-base sm:text-xs font-mono bg-zinc-950 border border-white/[0.1] focus:border-amber-400/60 text-zinc-100 placeholder:text-zinc-600 outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cors-proxy-url-input" className="text-xs font-medium text-zinc-300 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>Cloudflare Worker 프록시 (<code className="font-mono text-zinc-400">VITE_CORS_PROXY_URL</code>)</span>
            </label>
            <input
              id="cors-proxy-url-input"
              type="url"
              value={proxyUrlInput}
              onChange={(e) => setProxyUrlInput(e.target.value)}
              placeholder="https://chronocut-cors-proxy.your-name.workers.dev"
              className="w-full px-3 py-2.5 sm:py-2 rounded-xl text-base sm:text-xs font-mono bg-zinc-950 border border-white/[0.1] focus:border-amber-400/60 text-zinc-100 placeholder:text-zinc-600 outline-none"
            />
            <p className="text-[11px] text-zinc-500 leading-relaxed">
              선택 사항: 저장소의 <code className="font-mono text-zinc-400">worker/cors-proxy.js</code>를 Cloudflare Worker로 배포한 주소를 입력하면 Google Photos 동영상(<code className="font-mono text-zinc-400">=dv</code>)도 CORS 제한 없이 원본 영상 클립으로 바로 불러옵니다.
            </p>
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
