import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Loader2, SlidersHorizontal, Upload, X } from 'lucide-react';
import type {
  AspectRatio,
  GoogleAuthState,
  MediaClip,
  TimelineSettings,
  TransitionStyle,
} from './types/timeline';
import {
  getCorsProxyUrl,
  getGoogleClientId,
  requestGoogleAccessToken,
  revokeGoogleToken,
  saveRuntimeCorsProxyUrl,
  saveRuntimeGoogleClientId,
} from './services/googleAuth';
import { pickFromGooglePhotos } from './services/googlePhotos';
import {
  disposeClipMedia,
  processLocalFiles,
  processLocalFilesStreaming,
  unlockVideosForExport,
} from './services/mediaProcessor';
import { decodeUploadedAudioFile } from './services/bgmEngine';
import { computeTimelineSegments, sortClipsChronologically } from './utils/dateTime';
import { Header } from './components/Header';
import { EmptyWelcomeStage } from './components/EmptyWelcomeStage';
import { PreviewStage } from './components/PreviewStage';
import { ClipListPanel } from './components/ClipListPanel';
import { StyleAudioPanel } from './components/StyleAudioPanel';
import { ExportModal } from './components/ExportModal';
import { GoogleConfigModal } from './components/GoogleConfigModal';

type InspectorTab = 'clips' | 'style';

interface ToastState {
  type: 'info' | 'success' | 'error';
  message: string;
}

export function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const photosAbortRef = useRef<AbortController | null>(null);

  // Google Auth State
  const [auth, setAuth] = useState<GoogleAuthState>(() => {
    const cid = getGoogleClientId();
    return {
      isConfigured: Boolean(cid),
      clientId: cid,
      accessToken: null,
      expiresAt: null,
    };
  });
  const [corsProxyUrl, setCorsProxyUrl] = useState<string>(() => getCorsProxyUrl());

  // Timeline Clips & Settings
  const [clips, setClips] = useState<MediaClip[]>([]);
  const [settings, setSettings] = useState<TimelineSettings>({
    aspectRatio: '9:16',
    exportQuality: '720p',
    cutDuration: 1.5,
    videoDurationMode: 'match-cut',
    transitionStyle: 'countup',
    bgmPreset: 'calm-travel',
    bgmVolume: 0.72,
  });

  // UI & Playback State
  const [isPlaying, setIsPlaying] = useState(false);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [seekTrigger, setSeekTrigger] = useState<{ time: number; seq: number } | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('clips');
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [isGooglePhotosPolling, setIsGooglePhotosPolling] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isGoogleConfigOpen, setIsGoogleConfigOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((type: ToastState['type'], message: string) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(timer);
  }, [toast]);

  const { segments, totalDuration } = useMemo(
    () => computeTimelineSegments(clips, settings),
    [clips, settings]
  );

  const hasVideoClips = useMemo(() => clips.some((c) => c.kind === 'video'), [clips]);

  // Propagate known GPS locations to nearby clips within ±2h that lack GPS
  const propagateNearbyLocations = useCallback((list: MediaClip[]): MediaClip[] => {
    const withLoc = list.filter((c) => c.location.trim().length > 0 && c.capturedAt !== null);
    if (withLoc.length === 0) return list;

    const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
    return list.map((clip) => {
      if (clip.location.trim().length > 0 || clip.capturedAt === null) return clip;
      let closest: MediaClip | null = null;
      let minDiff = TWO_HOURS_MS;
      for (const donor of withLoc) {
        const diff = Math.abs((donor.capturedAt as number) - clip.capturedAt);
        if (diff <= minDiff) {
          minDiff = diff;
          closest = donor;
        }
      }
      return closest ? { ...clip, location: closest.location } : clip;
    });
  }, []);

  // Append newly imported clips, auto-sort chronologically, propagate nearby GPS locations (±2h), and auto-play
  const ingestClips = useCallback(
    (newClips: MediaClip[], sourceLabel: string) => {
      if (newClips.length === 0) return;
      setClips((prev) => propagateNearbyLocations(sortClipsChronologically([...prev, ...newClips])));
      setSeekTrigger((prev) => ({ time: 0, seq: (prev?.seq ?? 0) + 1 }));
      setIsPlaying(true);
      setInspectorTab('clips');
      const unknownCount = newClips.filter((c) => c.isTimeUnknown).length;
      const highlightCount = newClips.filter((c) => c.isAutoHighlight).length;
      if (highlightCount > 0) {
        showToast(
          'success',
          `${sourceLabel} ${newClips.length}개 불러옴 · 긴 동영상 ${highlightCount}건의 하이라이트 3초 구간을 자동 설정했습니다.`
        );
      } else if (unknownCount > 0) {
        showToast(
          'info',
          `${sourceLabel} ${newClips.length}개 불러옴 · 시간 미확인 ${unknownCount}건은 우측에서 입력할 수 있어요.`
        );
      } else {
        showToast('success', `${sourceLabel} ${newClips.length}개를 촬영 시간순으로 정렬했습니다.`);
      }
    },
    [propagateNearbyLocations, showToast]
  );

  // Ensure a valid Google OAuth token (prompts sign-in if needed)
  const ensureGoogleToken = useCallback(async (): Promise<string> => {
    if (auth.accessToken && auth.expiresAt && auth.expiresAt > Date.now() + 15_000) {
      return auth.accessToken;
    }
    if (!auth.clientId) {
      setIsGoogleConfigOpen(true);
      throw new Error('먼저 Google OAuth Client ID를 설정해주세요.');
    }
    const { accessToken, expiresAt } = await requestGoogleAccessToken(auth.clientId);
    setAuth((prev) => ({ ...prev, accessToken, expiresAt }));
    return accessToken;
  }, [auth.accessToken, auth.clientId, auth.expiresAt]);

  const handleGoogleSignIn = async () => {
    try {
      await ensureGoogleToken();
      showToast('success', 'Google 계정이 연결되었습니다.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Google 로그인에 실패했습니다.');
    }
  };

  const handleGoogleSignOut = () => {
    if (auth.accessToken) {
      revokeGoogleToken(auth.accessToken);
    }
    setAuth((prev) => ({ ...prev, accessToken: null, expiresAt: null }));
    showToast('info', 'Google 계정 연결이 해제되었습니다.');
  };

  const handleSaveGoogleConfig = (newClientId: string, newProxyUrl: string) => {
    const clientChanged = newClientId !== auth.clientId;
    saveRuntimeGoogleClientId(newClientId);
    saveRuntimeCorsProxyUrl(newProxyUrl);
    setCorsProxyUrl(newProxyUrl);
    if (clientChanged) {
      setAuth({
        isConfigured: Boolean(newClientId),
        clientId: newClientId,
        accessToken: null,
        expiresAt: null,
      });
    }
    showToast(
      'success',
      newProxyUrl
        ? 'Google API 및 Cloudflare Worker 프록시 설정이 저장되었습니다.'
        : newClientId
          ? 'Google Client ID가 저장되었습니다.'
          : '설정이 초기화되었습니다 (로컬 업로드 모드).'
    );
  };

  // Google Photos Picker API flow
  const handleGooglePhotosPick = async () => {
    if (!auth.isConfigured) {
      setIsGoogleConfigOpen(true);
      return;
    }

    const controller = new AbortController();
    photosAbortRef.current = controller;
    setIsGooglePhotosPolling(true);
    setBusyMessage('Google 계정 인증 확인 중...');

    try {
      const token = await ensureGoogleToken();
      const { clips: pickedClips, corsFallbackVideoCount, failedCount } =
        await pickFromGooglePhotos(token, {
          onStatus: (msg) => setBusyMessage(msg),
          signal: controller.signal,
        });

      if (pickedClips.length === 0) {
        showToast(
          failedCount > 0 ? 'error' : 'info',
          failedCount > 0
            ? '선택한 미디어를 불러오지 못했습니다. 기기에 저장된 .mov/.mp4는 [로컬 추가]로 업로드해 보세요.'
            : '선택된 사진이나 동영상이 없습니다.'
        );
      } else {
        ingestClips(pickedClips, 'Google Photos');
        if (corsFallbackVideoCount > 0) {
          showToast(
            'info',
            `Google Photos 동영상 ${corsFallbackVideoCount}건은 브라우저 CORS 제한으로 고화질 대표 프레임으로 추가되었습니다. 움직이는 .mov 클립은 [로컬 추가]를 이용해 주세요.`
          );
        }
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Google Photos 불러오기 실패');
    } finally {
      photosAbortRef.current = null;
      setIsGooglePhotosPolling(false);
      setBusyMessage(null);
    }
  };

  // Local file upload: instant placeholder render + full Promise.all background hydration
  const handleLocalFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const arr = Array.from(fileList);
      if (arr.length === 0) return;

      let startedAutoPlay = false;
      setBusyMessage(`파일 ${arr.length}개 병렬 로딩 중...`);

      try {
        const summary = await processLocalFilesStreaming(arr, {
          onPlaceholdersReady: (placeholders) => {
            setClips((prev) => sortClipsChronologically([...prev, ...placeholders]));
            setSeekTrigger((prev) => ({ time: 0, seq: (prev?.seq ?? 0) + 1 }));
            setInspectorTab('clips');
          },
          onClipPatched: (clipId, patch) => {
            setClips((prev) => {
              const updated = prev.map((c) => {
                if (c.id !== clipId) return c;
                // Preserve manual location if user already edited it while geocoding was in flight
                const nextLocation =
                  patch.location !== undefined && c.location.trim().length === 0
                    ? patch.location
                    : c.location;
                return { ...c, ...patch, location: nextLocation };
              });
              return patch.location ? propagateNearbyLocations(updated) : updated;
            });

            if (patch.element && !startedAutoPlay) {
              startedAutoPlay = true;
              setIsPlaying(true);
            }
          },
          onClipFailed: (clipId) => {
            setClips((prev) => prev.filter((c) => c.id !== clipId));
          },
          onStatus: (status) => setBusyMessage(status),
        });

        if (summary.totalSupported === 0) {
          showToast(
            'error',
            '지원하는 사진(.jpg, .png, .webp, .heic) 또는 동영상(.mp4, .mov) 파일이 없습니다.'
          );
          return;
        }

        if (summary.succeededCount === 0) {
          if (summary.failedFiles.length > 0) {
            showToast(
              'error',
              `파일 로드 실패 (${summary.failedFiles[0].name}): ${summary.failedFiles[0].reason}`
            );
          }
          return;
        }

        // Final chronological sort + GPS propagation once all parallel EXIF slices settle
        setClips((prev) => propagateNearbyLocations(sortClipsChronologically(prev)));
        setSeekTrigger((prev) => ({ time: 0, seq: (prev?.seq ?? 0) + 1 }));
        setIsPlaying(true);

        if (summary.failedFiles.length > 0) {
          showToast(
            'info',
            `${summary.succeededCount}개 로드 완료 · ${summary.failedFiles.length}개 실패 (${summary.failedFiles[0].name})`
          );
        } else if (summary.highlightCount > 0) {
          showToast(
            'success',
            `로컬 파일 ${summary.succeededCount}개 병렬 로드 완료 · 긴 동영상 ${summary.highlightCount}건 하이라이트 3초 자동 설정`
          );
        } else if (summary.unknownTimeCount > 0) {
          showToast(
            'info',
            `로컬 파일 ${summary.succeededCount}개 불러옴 · 시간 미확인 ${summary.unknownTimeCount}건은 우측에서 입력할 수 있어요.`
          );
        } else {
          showToast('success', `로컬 파일 ${summary.succeededCount}개를 촬영 시간순으로 정렬했습니다.`);
        }
      } catch (err) {
        showToast('error', err instanceof Error ? err.message : '파일 처리 중 오류가 발생했습니다.');
      } finally {
        setBusyMessage(null);
      }
    },
    [propagateNearbyLocations, showToast]
  );

  // Custom MP3/M4A BGM upload
  const handleUploadCustomBgm = async (file: File) => {
    setBusyMessage(`배경음악 디코딩 중: ${file.name}`);
    try {
      const buffer = await decodeUploadedAudioFile(file);
      const nextUrl = URL.createObjectURL(file);
      setSettings((prev) => {
        if (prev.customBgmUrl?.startsWith('blob:')) {
          URL.revokeObjectURL(prev.customBgmUrl);
        }
        return {
          ...prev,
          bgmPreset: 'custom',
          customBgmName: file.name,
          customBgmBuffer: buffer,
          customBgmUrl: nextUrl,
        };
      });
      setIsPlaying(true);
      showToast('success', `배경음악 '${file.name}'이 적용되었습니다.`);
    } catch {
      showToast('error', '오디오 파일을 디코딩할 수 없습니다. MP3, M4A, WAV 파일을 사용해주세요.');
    } finally {
      setBusyMessage(null);
    }
  };

  // Clip metadata mutations
  const handleUpdateTimestamp = useCallback((clipId: string, newTs: number) => {
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId ? { ...c, capturedAt: newTs, isTimeUnknown: false } : c
      )
    );
  }, []);

  const handleUpdateLocation = useCallback((clipId: string, newLocation: string) => {
    setClips((prev) =>
      prev.map((c) => (c.id === clipId ? { ...c, location: newLocation } : c))
    );
  }, []);

  const handleBulkFillLocations = useCallback(
    (locationText: string, onlyEmpty: boolean) => {
      const trimmed = locationText.trim();
      if (!trimmed) return;
      setClips((prev) =>
        prev.map((c) => {
          if (onlyEmpty && c.location.trim().length > 0) return c;
          return { ...c, location: trimmed };
        })
      );
      showToast(
        'success',
        onlyEmpty
          ? `지명이 비어있는 컷에 '${trimmed}'을 일괄 적용했습니다.`
          : `전체 컷의 지명을 '${trimmed}'으로 변경했습니다.`
      );
    },
    [showToast]
  );

  const handleReplaceClipWithVideo = useCallback(
    async (clipId: string, file: File) => {
      setBusyMessage(`동영상 교체 및 분석 중: ${file.name}`);
      try {
        const { clips: processed, failedFiles } = await processLocalFiles([file], (status) =>
          setBusyMessage(status)
        );
        if (processed.length === 0) {
          showToast(
            'error',
            failedFiles[0]
              ? `동영상 교체 실패 (${failedFiles[0].name}): ${failedFiles[0].reason}`
              : '선택한 파일을 동영상으로 불러올 수 없습니다.'
          );
          return;
        }
        const replacement = processed[0];
        setClips((prev) =>
          prev.map((existing) => {
            if (existing.id !== clipId) return existing;
            disposeClipMedia(existing);
            return {
              ...replacement,
              id: existing.id,
              capturedAt: existing.capturedAt ?? replacement.capturedAt,
              isTimeUnknown:
                existing.capturedAt !== null ? false : replacement.isTimeUnknown,
              location: existing.location.trim() || replacement.location,
              isCorsVideoFallback: false,
            };
          })
        );
        setIsPlaying(true);
        showToast(
          'success',
          replacement.isAutoHighlight
            ? `'${file.name}' 동영상(하이라이트 3초 자동 추출)으로 교체되었습니다.`
            : `'${file.name}' 동영상으로 교체되었습니다.`
        );
      } catch (err) {
        showToast(
          'error',
          err instanceof Error ? err.message : '동영상 교체 중 오류가 발생했습니다.'
        );
      } finally {
        setBusyMessage(null);
      }
    },
    [showToast]
  );

  const handleUpdateClipStart = useCallback((clipId: string, newStartSec: number) => {
    setClips((prev) =>
      prev.map((c) => (c.id === clipId ? { ...c, clipStartTime: newStartSec } : c))
    );
  }, []);

  const handleReorderClips = useCallback((fromIndex: number, toIndex: number) => {
    setClips((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return prev;
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const handleDeleteClip = useCallback((clipId: string) => {
    setClips((prev) => {
      const target = prev.find((c) => c.id === clipId);
      if (target) {
        disposeClipMedia(target);
      }
      return prev.filter((c) => c.id !== clipId);
    });
  }, []);

  const handleAutoSort = useCallback(() => {
    setClips((prev) => sortClipsChronologically(prev));
    setSeekTrigger((prev) => ({ time: 0, seq: (prev?.seq ?? 0) + 1 }));
    showToast('success', '촬영 시간순으로 재정렬했습니다.');
  }, [showToast]);

  const handleUpdateSettings = useCallback((patch: Partial<TimelineSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    if (patch.bgmPreset && patch.bgmPreset !== 'none') {
      setIsPlaying(true);
    }
  }, []);

  const handleSelectClip = useCallback((clipId: string, startTime: number) => {
    setActiveClipId(clipId);
    setSeekTrigger((prev) => ({ time: startTime + 0.01, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  // Global drag-and-drop file handlers
  const handleDragOverWindow = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      setIsDraggingFiles(true);
    }
  };

  const handleDropWindow = (e: React.DragEvent) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      setIsDraggingFiles(false);
      handleLocalFiles(e.dataTransfer.files);
    } else {
      setIsDraggingFiles(false);
    }
  };

  const handleOpenExport = () => {
    setIsPlaying(false);
    unlockVideosForExport(clips);
    setIsExportOpen(true);
  };

  return (
    <div
      className="h-[100dvh] w-screen flex flex-col bg-[#09090b] text-zinc-100 overflow-hidden select-none"
      onDragOver={handleDragOverWindow}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFiles(false);
      }}
      onDrop={handleDropWindow}
    >
      {/* Hidden local file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,video/*,.heic,.heif,.mov,.mp4,.webp,.jpg,.jpeg,.png"
        className="hidden"
        onChange={(e) => {
          if (e.target.files) handleLocalFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Top Studio Header */}
      <Header
        auth={auth}
        clipCount={clips.length}
        isBusy={Boolean(busyMessage)}
        onLocalUploadClick={() => fileInputRef.current?.click()}
        onGooglePhotosClick={handleGooglePhotosPick}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleGoogleSignOut}
        onOpenGoogleConfig={() => setIsGoogleConfigOpen(true)}
        onOpenExport={handleOpenExport}
      />

      {/* Main Split Workspace: Full Welcome on Mobile when empty, CapCut-style 46/54 Split when editing */}
      <main className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left / Top: Preview Stage */}
        <section
          className={`studio-stage-backdrop relative min-h-0 ${
            clips.length === 0
              ? 'flex-1 overflow-y-auto lg:overflow-hidden'
              : 'h-[46%] shrink-0 lg:h-full lg:flex-1 overflow-hidden'
          }`}
        >
          {clips.length === 0 ? (
            <EmptyWelcomeStage
              isConfigured={auth.isConfigured}
              isBusy={Boolean(busyMessage)}
              onLocalUploadClick={() => fileInputRef.current?.click()}
              onGooglePhotosClick={handleGooglePhotosPick}
              onOpenGoogleConfig={() => setIsGoogleConfigOpen(true)}
            />
          ) : (
            <PreviewStage
              segments={segments}
              totalDuration={totalDuration}
              settings={settings}
              isPlaying={isPlaying}
              activeClipId={activeClipId}
              seekTrigger={seekTrigger}
              onTogglePlay={() => setIsPlaying((p) => !p)}
              onPlayingChange={setIsPlaying}
              onActiveClipChange={setActiveClipId}
              onChangeAspectRatio={(aspectRatio: AspectRatio) =>
                handleUpdateSettings({ aspectRatio })
              }
              onChangeTransitionStyle={(transitionStyle: TransitionStyle) =>
                handleUpdateSettings({ transitionStyle })
              }
            />
          )}
        </section>

        {/* Right (Bottom on Mobile): Studio Editor Inspector — hidden on mobile until media is added */}
        <aside
          className={`${
            clips.length === 0 ? 'hidden lg:flex' : 'flex flex-1 lg:flex-none'
          } w-full lg:w-[390px] xl:w-[420px] lg:h-full shrink-0 border-t lg:border-t-0 lg:border-l border-white/[0.08] bg-[#0e0e11] flex-col min-h-0 pb-[env(safe-area-inset-bottom)]`}
        >
          {/* Inspector Tabs */}
          <div className="grid grid-cols-2 border-b border-white/[0.08] p-1.5 gap-1 shrink-0 bg-[#0c0c0f]">
            <button
              id="tab-clips"
              type="button"
              onClick={() => setInspectorTab('clips')}
              className={`flex items-center justify-center gap-1.5 py-2.5 lg:py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                inspectorTab === 'clips'
                  ? 'bg-zinc-800/90 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>타임라인 컷</span>
              {clips.length > 0 && (
                <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-zinc-950 text-[10px] font-mono text-zinc-400">
                  {clips.length}
                </span>
              )}
            </button>

            <button
              id="tab-style"
              type="button"
              onClick={() => setInspectorTab('style')}
              className={`flex items-center justify-center gap-1.5 py-2.5 lg:py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                inspectorTab === 'style'
                  ? 'bg-zinc-800/90 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>스타일 · BGM</span>
            </button>
          </div>

          {/* Active Inspector Tab Body */}
          <div className="flex-1 min-h-0 overflow-hidden">
            {inspectorTab === 'clips' ? (
              <ClipListPanel
                clips={clips}
                segments={segments}
                activeClipId={activeClipId}
                onSelectClip={handleSelectClip}
                onUpdateTimestamp={handleUpdateTimestamp}
                onUpdateLocation={handleUpdateLocation}
                onBulkFillLocations={handleBulkFillLocations}
                onUpdateClipStart={handleUpdateClipStart}
                onReplaceClipWithVideo={handleReplaceClipWithVideo}
                onReorderClips={handleReorderClips}
                onDeleteClip={handleDeleteClip}
                onAutoSortChronological={handleAutoSort}
                onAddMoreClick={() => fileInputRef.current?.click()}
              />
            ) : (
              <StyleAudioPanel
                settings={settings}
                hasVideoClips={hasVideoClips}
                onUpdateSettings={handleUpdateSettings}
                onUploadCustomBgm={handleUploadCustomBgm}
              />
            )}
          </div>
        </aside>
      </main>

      {/* Global File Drag-and-Drop Overlay */}
      {isDraggingFiles && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/85 backdrop-blur-md flex items-center justify-center p-6"
          onDragLeave={() => setIsDraggingFiles(false)}
        >
          <div className="max-w-md w-full rounded-2xl border-2 border-dashed border-amber-400/60 bg-zinc-900/80 p-10 text-center space-y-3">
            <div className="w-12 h-12 rounded-xl bg-amber-500/15 text-amber-300 flex items-center justify-center mx-auto">
              <Upload className="w-6 h-6" />
            </div>
            <h3 className="text-base font-semibold text-zinc-100">
              여기에 사진과 동영상을 놓으세요
            </h3>
            <p className="text-xs text-zinc-400">
              .JPG · .PNG · .WEBP · .HEIC · .MP4 · .MOV 자동 정렬 및 지명 추출
            </p>
          </div>
        </div>
      )}

      {/* Busy / Polling Floating Status Pill */}
      {busyMessage && (
        <div className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 rounded-full bg-zinc-900/95 border border-white/[0.14] shadow-2xl flex items-center gap-3 max-w-[92vw]">
          <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
          <span className="text-xs font-medium text-zinc-100 truncate">{busyMessage}</span>
          {isGooglePhotosPolling && (
            <button
              type="button"
              onClick={() => photosAbortRef.current?.abort()}
              className="text-[11px] font-medium text-zinc-400 hover:text-zinc-100 pl-2 border-l border-white/10 cursor-pointer shrink-0"
            >
              취소
            </button>
          )}
        </div>
      )}

      {/* Toast Notification */}
      {toast && !busyMessage && (
        <div className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-40 px-4 py-2.5 rounded-full bg-zinc-900/95 border border-white/[0.12] shadow-2xl flex items-center gap-2.5 max-w-[92vw]">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              toast.type === 'success'
                ? 'bg-emerald-400'
                : toast.type === 'error'
                  ? 'bg-red-400'
                  : 'bg-amber-400'
            }`}
          />
          <span className="text-xs font-medium text-zinc-100">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-zinc-500 hover:text-zinc-200 cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* MP4 Export & Google Drive Upload Modal */}
      <ExportModal
        isOpen={isExportOpen}
        segments={segments}
        settings={settings}
        auth={auth}
        onClose={() => setIsExportOpen(false)}
        onEnsureGoogleToken={ensureGoogleToken}
        onChangeExportQuality={(exportQuality) => handleUpdateSettings({ exportQuality })}
      />

      {/* Google OAuth & Cloudflare CORS Proxy Config Modal */}
      <GoogleConfigModal
        isOpen={isGoogleConfigOpen}
        currentClientId={auth.clientId}
        currentCorsProxyUrl={corsProxyUrl}
        onSaveConfig={handleSaveGoogleConfig}
        onClose={() => setIsGoogleConfigOpen(false)}
      />
    </div>
  );
}

export default App;
