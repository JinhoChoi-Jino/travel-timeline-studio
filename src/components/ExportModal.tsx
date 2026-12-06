import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Cpu,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  getExportSpec,
  type ClipSegment,
  type DriveUploadResult,
  type ExportEngine,
  type ExportProgress,
  type ExportQuality,
  type GoogleAuthState,
  type TimelineSettings,
} from '../types/timeline';
import { exportTimelineToMp4 } from '../services/mp4Encoder';
import { ensurePlaybackAudioSession } from '../services/bgmEngine';
import { uploadMp4ToGoogleDrive } from '../services/googleDrive';
import { buildExportFileName } from '../utils/dateTime';

interface ExportModalProps {
  isOpen: boolean;
  segments: ClipSegment[];
  settings: TimelineSettings;
  auth: GoogleAuthState;
  onClose: () => void;
  onEnsureGoogleToken: () => Promise<string>;
  onChangeExportQuality: (quality: ExportQuality) => void;
}

export function ExportModal({
  isOpen,
  segments,
  settings,
  auth,
  onClose,
  onEnsureGoogleToken,
  onChangeExportQuality,
}: ExportModalProps) {
  const abortRef = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<ExportProgress>({
    stage: 'preparing',
    percent: 0,
    message: '인코딩 준비 중...',
    engine: 'webcodecs',
  });
  const [resultBlob, setResultBlob] = useState<Blob | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [usedEngine, setUsedEngine] = useState<ExportEngine>('webcodecs');
  const [hasAudioTrack, setHasAudioTrack] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Google Drive upload state
  const [isUploadingDrive, setIsUploadingDrive] = useState(false);
  const [driveStatus, setDriveStatus] = useState<string>('');
  const [driveResult, setDriveResult] = useState<DriveUploadResult | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);

  const fileName = buildExportFileName(segments.map((s) => s.clip));
  const exportSpec = getExportSpec(settings.aspectRatio, settings.exportQuality);

  const startEncoding = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (resultUrl) {
      URL.revokeObjectURL(resultUrl);
      setResultUrl(null);
    }
    setResultBlob(null);
    setHasAudioTrack(false);
    setErrorMsg(null);
    setDriveResult(null);
    setDriveError(null);
    setProgress({
      stage: 'preparing',
      percent: 1,
      message: `${exportSpec.label} (${exportSpec.width}×${exportSpec.height} · ${exportSpec.fps}fps) 인코딩 준비 중...`,
      engine: 'webcodecs',
    });

    try {
      const { blob, engine, hasAudioTrack: audioIncluded } = await exportTimelineToMp4(
        segments,
        settings,
        (p) => setProgress(p),
        controller.signal
      );
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      setResultBlob(blob);
      setResultUrl(url);
      setUsedEngine(engine);
      setHasAudioTrack(audioIncluded);
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') {
        setProgress((prev) => ({ ...prev, stage: 'cancelled', message: '인코딩이 취소되었습니다.' }));
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : 'MP4 인코딩 중 오류가 발생했습니다.');
      setProgress((prev) => ({ ...prev, stage: 'error', message: '인코딩 실패' }));
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    startEncoding();
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, settings.exportQuality]);

  useEffect(() => {
    return () => {
      if (resultUrl) URL.revokeObjectURL(resultUrl);
    };
  }, [resultUrl]);

  if (!isOpen) return null;

  const isEncoding =
    progress.stage === 'preparing' ||
    progress.stage === 'audio' ||
    progress.stage === 'encoding' ||
    progress.stage === 'muxing';

  const handleLocalDownload = () => {
    if (!resultUrl) return;
    const a = document.createElement('a');
    a.href = resultUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDriveUpload = async () => {
    if (!resultBlob) return;
    setIsUploadingDrive(true);
    setDriveError(null);
    setDriveStatus('Google 계정 인증 확인 중...');

    try {
      const token = await onEnsureGoogleToken();
      const uploaded = await uploadMp4ToGoogleDrive(token, resultBlob, fileName, (msg) =>
        setDriveStatus(msg)
      );
      setDriveResult(uploaded);
      setDriveStatus('');
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Google Drive 업로드 중 오류가 발생했습니다.');
    } finally {
      setIsUploadingDrive(false);
    }
  };

  const handleClose = () => {
    abortRef.current?.abort();
    onClose();
  };

  const sizeMb = resultBlob ? (resultBlob.size / (1024 * 1024)).toFixed(2) : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg studio-surface rounded-2xl overflow-hidden shadow-2xl border border-white/[0.1]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-100">인스타그램 최적화 MP4 내보내기</h2>
            <p className="text-[11px] font-mono text-zinc-500 mt-0.5 truncate">
              {fileName} · {exportSpec.width}×{exportSpec.height} · {exportSpec.fps}fps · H.264 + AAC
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div
              className="inline-flex items-center p-0.5 rounded-lg bg-zinc-900 border border-white/[0.08]"
              role="group"
              aria-label="내보내기 화질 전환"
            >
              {(
                [
                  { id: '720p', label: '720p 경량' },
                  { id: '1080p', label: '1080p HD' },
                ] as Array<{ id: ExportQuality; label: string }>
              ).map((q) => {
                const active = settings.exportQuality === q.id;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      if (!active) onChangeExportQuality(q.id);
                    }}
                    className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'bg-emerald-400 text-zinc-950'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {q.label}
                  </button>
                );
              })}
            </div>
            <button
              id="export-close-btn"
              type="button"
              onClick={handleClose}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* Encoding Progress State */}
          {isEncoding && (
            <div className="space-y-4 py-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                  <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                  <span>{progress.message}</span>
                </div>
                <span className="font-mono text-sm font-semibold tabular-nums text-zinc-100">
                  {progress.percent}%
                </span>
              </div>

              <div className="w-full h-2.5 rounded-full bg-zinc-900 overflow-hidden border border-white/[0.06]">
                <div
                  className="h-full bg-zinc-100 rounded-full transition-all duration-150"
                  style={{ width: `${Math.max(2, progress.percent)}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <Cpu className="w-3.5 h-3.5" />
                  {progress.engine === 'webcodecs'
                    ? 'WebCodecs (H.264 + AAC) 고속 인코더'
                    : progress.engine === 'webcodecs-ffmpeg-audio'
                      ? 'WebCodecs H.264 + FFmpeg AAC 합성'
                      : 'FFmpeg.wasm 폴백 인코더'}
                </span>
                <button
                  type="button"
                  onClick={handleClose}
                  className="text-zinc-400 hover:text-zinc-200 underline underline-offset-4 cursor-pointer"
                >
                  취소
                </button>
              </div>
            </div>
          )}

          {/* Error State */}
          {errorMsg && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-4 space-y-3">
              <p className="text-xs text-red-200 leading-relaxed">{errorMsg}</p>
              <button
                type="button"
                onClick={startEncoding}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-100 text-zinc-950 hover:bg-white cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>다시 시도</span>
              </button>
            </div>
          )}

          {/* Done State */}
          {resultBlob && resultUrl && (
            <div className="space-y-4">
              <div className="rounded-xl overflow-hidden bg-black border border-white/[0.08] flex items-center justify-center max-h-72">
                <video
                  src={resultUrl}
                  controls
                  playsInline
                  onPlay={() => ensurePlaybackAudioSession()}
                  className="max-h-72 w-auto object-contain"
                />
              </div>

              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-900/80 border border-white/[0.07] text-[11px] text-zinc-400">
                <span className="inline-flex items-center gap-1.5 text-emerald-300 font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {usedEngine === 'webcodecs'
                    ? 'WebCodecs 완료'
                    : usedEngine === 'webcodecs-ffmpeg-audio'
                      ? 'WebCodecs + FFmpeg AAC 완료'
                      : 'FFmpeg.wasm 완료'}
                  {hasAudioTrack ? ' · BGM 포함' : ' · 무음'}
                </span>
                <span className="font-mono text-zinc-300 shrink-0">{sizeMb} MB · MP4</span>
              </div>

              {/* Action Buttons: Local Download + Google Drive Upload */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  id="export-local-download-btn"
                  type="button"
                  onClick={handleLocalDownload}
                  className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4 stroke-[2.2]" />
                  <span>로컬 MP4 다운로드</span>
                </button>

                <button
                  id="export-gdrive-upload-btn"
                  type="button"
                  onClick={handleDriveUpload}
                  disabled={isUploadingDrive}
                  className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-100 border border-white/[0.12] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isUploadingDrive ? (
                    <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                  ) : (
                    <CloudUpload className="w-4 h-4 text-amber-400" />
                  )}
                  <span>{isUploadingDrive ? '업로드 중...' : '구글 드라이브에 저장'}</span>
                </button>
              </div>

              {!auth.isConfigured && !driveResult && (
                <p className="text-[11px] text-zinc-500 text-center">
                  Google Drive 직접 저장은 <code className="font-mono text-zinc-400">VITE_GOOGLE_CLIENT_ID</code> 설정 후 이용할 수 있습니다.
                </p>
              )}

              {isUploadingDrive && driveStatus && (
                <p className="text-xs text-amber-300/90 text-center">{driveStatus}</p>
              )}

              {driveError && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/25 px-3.5 py-2.5 text-xs text-red-200">
                  {driveError}
                </div>
              )}

              {driveResult && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-emerald-200">
                      Google Drive 저장 완료
                    </div>
                    <div className="text-[11px] text-emerald-300/75 truncate mt-0.5">
                      Travel_Timeline_Videos / {driveResult.fileName}
                    </div>
                  </div>
                  <a
                    href={driveResult.webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-zinc-950 text-xs font-semibold shrink-0 transition-colors"
                  >
                    <span>바로 열기</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
