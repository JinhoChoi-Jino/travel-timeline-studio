import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ASPECT_RATIO_SPECS,
  getExportSpec,
  type AspectRatio,
  type ClipSegment,
  type TimelineSettings,
  type TransitionStyle,
} from '../types/timeline';
import { renderTimelineFrame } from '../services/canvasRenderer';
import { ensurePlaybackAudioSession, getPresetAudioUrl } from '../services/bgmEngine';
import { formatSeconds } from '../utils/dateTime';

interface PreviewStageProps {
  segments: ClipSegment[];
  totalDuration: number;
  settings: TimelineSettings;
  isPlaying: boolean;
  activeClipId: string | null;
  seekTrigger: { time: number; seq: number } | null;
  onTogglePlay: () => void;
  onPlayingChange: (playing: boolean) => void;
  onActiveClipChange: (clipId: string | null) => void;
  onChangeAspectRatio: (ratio: AspectRatio) => void;
  onChangeTransitionStyle: (style: TransitionStyle) => void;
}

const RATIOS: AspectRatio[] = ['9:16', '1:1', '16:9'];

export function PreviewStage({
  segments,
  totalDuration,
  settings,
  isPlaying,
  seekTrigger,
  onTogglePlay,
  onPlayingChange,
  onActiveClipChange,
  onChangeAspectRatio,
  onChangeTransitionStyle,
}: PreviewStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const currentTimeRef = useRef<number>(0);
  const lastFrameTsRef = useRef<number | null>(null);
  const activeClipIdRef = useRef<string | null>(null);

  // Native <audio> playback refs (uses iOS Media Playback channel so sound works on
  // both AirPods AND iPhone built-in speaker even in Silent Mode, and recovers on route change)
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const currentAudioUrlRef = useRef<string>('');
  const audioReqIdRef = useRef<number>(0);
  const intentionalPauseRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(isPlaying);

  const [displayTime, setDisplayTime] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(false);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const exportSpec = getExportSpec(settings.aspectRatio, settings.exportQuality);

  const stopLiveAudio = useCallback(() => {
    audioReqIdRef.current += 1;
    const audioEl = audioElRef.current;
    if (!audioEl) return;
    intentionalPauseRef.current = true;
    try {
      if (!audioEl.paused) {
        audioEl.pause();
      }
    } catch {
      // Ignore pause error
    }
  }, []);

  /** Resolve audio Blob URL for current BGM preset or uploaded custom track */
  const resolveCurrentAudioUrl = useCallback(async (): Promise<string | null> => {
    if (settings.bgmPreset === 'none') return null;
    if (settings.bgmPreset === 'custom') {
      return settings.customBgmUrl ?? null;
    }
    return getPresetAudioUrl(settings.bgmPreset);
  }, [settings.bgmPreset, settings.customBgmUrl]);

  // Pre-warm audio URL whenever BGM selection changes so tapping Play is instantaneous
  useEffect(() => {
    let cancelled = false;
    resolveCurrentAudioUrl()
      .then((url) => {
        if (cancelled) return;
        const audioEl = audioElRef.current;
        if (!audioEl) return;
        if (!url) {
          stopLiveAudio();
          currentAudioUrlRef.current = '';
          audioEl.removeAttribute('src');
          return;
        }
        if (currentAudioUrlRef.current !== url) {
          currentAudioUrlRef.current = url;
          audioEl.src = url;
          audioEl.load();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [resolveCurrentAudioUrl, stopLiveAudio]);

  // Start native <audio> playback synchronized to timelineSec
  const startLiveAudioAt = useCallback(
    async (timelineSec: number) => {
      audioReqIdRef.current += 1;
      const reqId = audioReqIdRef.current;
      const audioEl = audioElRef.current;
      if (!audioEl) return;

      if (isMuted || settings.bgmPreset === 'none' || settings.bgmVolume <= 0.001) {
        intentionalPauseRef.current = true;
        if (!audioEl.paused) audioEl.pause();
        return;
      }

      ensurePlaybackAudioSession();

      let url: string | null = null;
      try {
        url = await resolveCurrentAudioUrl();
      } catch {
        return;
      }
      if (!url || reqId !== audioReqIdRef.current) return;

      try {
        if (currentAudioUrlRef.current !== url || audioEl.src !== url) {
          currentAudioUrlRef.current = url;
          audioEl.src = url;
          audioEl.load();
        }

        audioEl.loop = true;
        audioEl.muted = false;
        // Note: on iOS Safari audioEl.volume is hardware-controlled (read-only), safe to wrap
        try {
          audioEl.volume = Math.max(0, Math.min(1, settings.bgmVolume));
        } catch {
          // Ignore on read-only platforms
        }

        const applyOffset = () => {
          if (Number.isFinite(audioEl.duration) && audioEl.duration > 0.1) {
            const targetOffset = timelineSec % audioEl.duration;
            if (Math.abs(audioEl.currentTime - targetOffset) > 0.25) {
              try {
                audioEl.currentTime = targetOffset;
              } catch {
                // Ignore seek while buffering
              }
            }
          }
        };

        if (audioEl.readyState >= 1) {
          applyOffset();
        } else {
          audioEl.addEventListener('loadedmetadata', applyOffset, { once: true });
        }

        intentionalPauseRef.current = false;
        await audioEl.play();
      } catch {
        // Browser autoplay policy before first user gesture: video preview still plays cleanly
      }
    },
    [isMuted, settings.bgmPreset, settings.bgmVolume, resolveCurrentAudioUrl]
  );

  // Sync mute & volume on <audio> without restarting playback
  useEffect(() => {
    const audioEl = audioElRef.current;
    if (!audioEl) return;
    const shouldMute = isMuted || settings.bgmPreset === 'none' || settings.bgmVolume <= 0.001;
    audioEl.muted = shouldMute;
    try {
      audioEl.volume = Math.max(0, Math.min(1, settings.bgmVolume));
    } catch {
      // Ignore on iOS read-only volume
    }
    if (!shouldMute && isPlaying && audioEl.paused && segments.length > 0) {
      startLiveAudioAt(currentTimeRef.current);
    } else if (shouldMute && !audioEl.paused) {
      intentionalPauseRef.current = true;
      audioEl.pause();
    }
  }, [isMuted, settings.bgmPreset, settings.bgmVolume, isPlaying, segments.length, startLiveAudioAt]);

  // Recover smoothly when AirPods / Bluetooth audio output disconnects or changes route
  useEffect(() => {
    const audioEl = audioElRef.current;
    if (!audioEl) return;

    const handleHardwarePause = () => {
      if (intentionalPauseRef.current || !isPlayingRef.current) return;
      // iOS pauses <audio> automatically when AirPods are removed/disconnected.
      // Try gentle handoff to the iPhone speaker; if OS blocks auto-resume, sync UI to paused
      // so a single tap immediately plays loudly on the speaker instead of silently advancing.
      setTimeout(() => {
        if (!isPlayingRef.current || intentionalPauseRef.current) return;
        ensurePlaybackAudioSession();
        audioEl.play().catch(() => {
          if (isPlayingRef.current) {
            onPlayingChange(false);
          }
        });
      }, 280);
    };

    const handleDeviceChange = () => {
      ensurePlaybackAudioSession();
      if (isPlayingRef.current && !isMuted && settings.bgmPreset !== 'none' && audioEl.paused) {
        audioEl.play().catch(() => {});
      }
    };

    audioEl.addEventListener('pause', handleHardwarePause);
    navigator.mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);

    return () => {
      audioEl.removeEventListener('pause', handleHardwarePause);
      navigator.mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
    };
  }, [isMuted, settings.bgmPreset, onPlayingChange]);

  // Start or stop audio when play state or BGM preset/custom URL changes
  useEffect(() => {
    if (isPlaying && segments.length > 0) {
      startLiveAudioAt(currentTimeRef.current);
    } else {
      stopLiveAudio();
    }
    return () => {
      stopLiveAudio();
    };
  }, [isPlaying, settings.bgmPreset, settings.customBgmUrl, segments.length, startLiveAudioAt, stopLiveAudio]);

  // Pause all HTMLVideoElements when paused or unmounted
  const pauseAllClipVideos = useCallback(() => {
    for (const seg of segments) {
      if (seg.clip.kind === 'video' && seg.clip.element instanceof HTMLVideoElement) {
        if (!seg.clip.element.paused) {
          seg.clip.element.pause();
        }
      }
    }
  }, [segments]);

  // Unlock all video clips inside a user gesture so iOS Safari allows smooth playback when playhead enters a video cut
  const unlockClipVideos = useCallback(() => {
    for (const seg of segments) {
      if (seg.clip.kind === 'video' && seg.clip.element instanceof HTMLVideoElement) {
        const vid = seg.clip.element;
        vid.muted = true;
        vid.playsInline = true;
        vid.dataset.playPending = '0';
        if (vid.preload !== 'auto') {
          vid.preload = 'auto';
        }
        if (vid.paused) {
          const p = vid.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              const t = currentTimeRef.current;
              if (t < seg.startTime || t >= seg.endTime) {
                vid.pause();
              }
            }).catch(() => {});
          }
        }
      }
    }
  }, [segments]);

  // Draw a single frame at currentTimeRef
  const drawAt = useCallback(
    (timeSec: number, playingVideos: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      // Sync video elements for active segment + look ahead 1.5s to preload upcoming video segments
      for (const seg of segments) {
        if (seg.clip.kind === 'video' && seg.clip.element instanceof HTMLVideoElement) {
          const vid = seg.clip.element;
          const isActive = timeSec >= seg.startTime && timeSec < seg.endTime;
          const isUpcoming = seg.startTime > timeSec && seg.startTime - timeSec <= 1.5;

          if (isActive) {
            const startOffset = seg.clip.clipStartTime ?? 0;
            const maxT = Math.max((vid.duration || 0.1) - 0.05, 0);
            const targetT = Math.min(startOffset + Math.max(0, timeSec - seg.startTime), maxT);

            if (playingVideos) {
              if (vid.preload !== 'auto') {
                vid.preload = 'auto';
              }
              if (vid.paused) {
                // Only attempt play() if not already blocked, otherwise smoothly step frames when not seeking
                if (vid.dataset.playPending !== '1') {
                  vid.dataset.playPending = '1';
                  vid.play()
                    .then(() => {
                      vid.dataset.playPending = '0';
                    })
                    .catch(() => {
                      vid.dataset.playPending = 'blocked';
                    });
                }
                if (!vid.seeking && Math.abs(vid.currentTime - targetT) > 0.07) {
                  try {
                    vid.currentTime = targetT;
                  } catch {
                    // Ignore seek error while loading
                  }
                }
              } else if (!vid.seeking && Math.abs(vid.currentTime - targetT) > 0.28) {
                try {
                  vid.currentTime = targetT;
                } catch {
                  // Ignore seek error
                }
              }
            } else {
              if (!vid.paused) vid.pause();
              if (!vid.seeking && Math.abs(vid.currentTime - targetT) > 0.05) {
                try {
                  vid.currentTime = targetT;
                } catch {
                  // Ignore seek error
                }
              }
            }
          } else if (isUpcoming && playingVideos) {
            if (!vid.paused) vid.pause();
            if (vid.preload !== 'auto') {
              vid.preload = 'auto';
            }
            const startOffset = seg.clip.clipStartTime ?? 0;
            if (!vid.seeking && Math.abs(vid.currentTime - startOffset) > 0.08) {
              try {
                vid.currentTime = startOffset;
              } catch {
                // Ignore preload seek error
              }
            }
          } else if (!vid.paused) {
            vid.pause();
          }
        }
      }

      const activeSeg = renderTimelineFrame(ctx, segments, settings, timeSec);
      if (activeSeg) {
        if (activeClipIdRef.current !== activeSeg.clip.id) {
          activeClipIdRef.current = activeSeg.clip.id;
          setActiveIndex(activeSeg.index);
          onActiveClipChange(activeSeg.clip.id);
        }
      }
    },
    [segments, settings, onActiveClipChange]
  );

  // Handle external seek requests (e.g. clicking a clip in the right panel)
  useEffect(() => {
    if (!seekTrigger) return;
    const clamped = Math.max(0, Math.min(seekTrigger.time, Math.max(totalDuration - 0.01, 0)));
    currentTimeRef.current = clamped;
    setDisplayTime(clamped);
    drawAt(clamped, isPlaying);
    if (isPlaying) {
      startLiveAudioAt(clamped);
    }
  }, [seekTrigger, totalDuration, drawAt, isPlaying, startLiveAudioAt]);

  // Clamp playhead if clips were deleted or cutDuration shrunk
  useEffect(() => {
    if (currentTimeRef.current >= totalDuration && totalDuration > 0) {
      currentTimeRef.current = 0;
      setDisplayTime(0);
    }
    drawAt(currentTimeRef.current, isPlaying);
  }, [segments, settings, totalDuration, drawAt, isPlaying]);

  // Main animation loop
  useEffect(() => {
    if (!isPlaying || totalDuration <= 0) {
      lastFrameTsRef.current = null;
      pauseAllClipVideos();
      drawAt(currentTimeRef.current, false);
      return;
    }

    let rafId = 0;
    let lastUiUpdate = 0;

    const tick = (now: number) => {
      if (lastFrameTsRef.current === null) {
        lastFrameTsRef.current = now;
      }
      const deltaSec = Math.min((now - lastFrameTsRef.current) / 1000, 0.1);
      lastFrameTsRef.current = now;

      let nextTime = currentTimeRef.current + deltaSec;
      if (nextTime >= totalDuration) {
        nextTime = 0;
        startLiveAudioAt(0);
      }
      currentTimeRef.current = nextTime;

      drawAt(nextTime, true);

      if (now - lastUiUpdate > 50) {
        lastUiUpdate = now;
        setDisplayTime(nextTime);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      pauseAllClipVideos();
    };
  }, [isPlaying, totalDuration, drawAt, pauseAllClipVideos, startLiveAudioAt]);

  const handleScrub = (nextTime: number) => {
    const clamped = Math.max(0, Math.min(nextTime, Math.max(totalDuration - 0.01, 0)));
    currentTimeRef.current = clamped;
    setDisplayTime(clamped);
    drawAt(clamped, isPlaying);
    if (isPlaying) {
      startLiveAudioAt(clamped);
    }
  };

  const handleTogglePlay = () => {
    if (!isPlaying) {
      ensurePlaybackAudioSession();
      unlockClipVideos();
      startLiveAudioAt(currentTimeRef.current);
    }
    onTogglePlay();
  };

  const handleRestart = () => {
    ensurePlaybackAudioSession();
    unlockClipVideos();
    handleScrub(0);
    startLiveAudioAt(0);
    if (!isPlaying) {
      onPlayingChange(true);
    }
  };

  const handleToggleMute = () => {
    ensurePlaybackAudioSession();
    setIsMuted((prev) => {
      const next = !prev;
      if (!next && isPlaying) {
        setTimeout(() => startLiveAudioAt(currentTimeRef.current), 0);
      }
      return next;
    });
  };

  const progressPct = totalDuration > 0 ? Math.min(100, (displayTime / totalDuration) * 100) : 0;

  return (
    <div className="w-full h-full flex flex-col justify-between p-2 sm:p-5 gap-1.5 sm:gap-3 overflow-hidden">
      {/* Mounted native <audio> element for iOS Media Playback channel (AirPods + built-in speaker) */}
      <audio ref={audioElRef} loop playsInline preload="auto" className="hidden" />

      {/* Top Floating Quick Controls: Single compact horizontal row on mobile */}
      <div className="flex flex-nowrap items-center justify-between gap-1.5 sm:gap-2 shrink-0 overflow-x-auto no-scrollbar">
        {/* Aspect Ratio Live Switcher */}
        <div
          className="inline-flex items-center p-0.5 sm:p-1 rounded-xl bg-zinc-900/90 border border-white/[0.08] shrink-0"
          role="group"
          aria-label="화면 비율 선택"
        >
          {RATIOS.map((ratio) => {
            const active = settings.aspectRatio === ratio;
            const rSpec = ASPECT_RATIO_SPECS[ratio];
            return (
              <button
                key={ratio}
                id={`stage-ratio-${ratio.replace(':', '-')}`}
                type="button"
                onClick={() => onChangeAspectRatio(ratio)}
                className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-medium transition-all cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                  active
                    ? 'bg-zinc-100 text-zinc-950 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <span className="font-mono font-semibold">{rSpec.label}</span>
                <span className={`hidden sm:inline text-[10px] ${active ? 'text-zinc-600' : 'text-zinc-500'}`}>
                  {rSpec.sublabel}
                </span>
              </button>
            );
          })}
        </div>

        {/* Center Overlay Transition Quick Toggle */}
        <div
          className="inline-flex items-center p-0.5 sm:p-1 rounded-xl bg-zinc-900/90 border border-white/[0.08] shrink-0"
          role="group"
          aria-label="날짜 시간 전환 효과"
        >
          <button
            id="stage-transition-fade"
            type="button"
            onClick={() => onChangeTransitionStyle('fade')}
            className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-medium transition-all cursor-pointer whitespace-nowrap ${
              settings.transitionStyle === 'fade'
                ? 'bg-zinc-800 text-zinc-100 border border-white/[0.1]'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
            }`}
          >
            <span className="sm:hidden">페이드</span>
            <span className="hidden sm:inline">페이드 전환</span>
          </button>
          <button
            id="stage-transition-countup"
            type="button"
            onClick={() => onChangeTransitionStyle('countup')}
            className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
              settings.transitionStyle === 'countup'
                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
            }`}
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>카운트업</span>
          </button>
        </div>
      </div>

      {/* Main Responsive Canvas Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center relative py-0.5 sm:py-1">
        <div
          onClick={handleTogglePlay}
          className="relative group cursor-pointer rounded-xl sm:rounded-2xl overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.75)] ring-1 ring-white/[0.12] bg-black transition-all duration-300 flex items-center justify-center"
          style={{
            aspectRatio: `${exportSpec.width} / ${exportSpec.height}`,
            maxHeight: '100%',
            maxWidth: '100%',
            height: settings.aspectRatio === '9:16' ? '100%' : settings.aspectRatio === '1:1' ? 'min(100%, 560px)' : 'auto',
            width: settings.aspectRatio === '16:9' ? 'min(100%, 880px)' : 'auto',
          }}
        >
          <canvas
            ref={canvasRef}
            width={exportSpec.width}
            height={exportSpec.height}
            className="w-full h-full object-contain block"
          />

          {/* Subtle center play indicator only when paused */}
          {!isPlaying && (
            <div className="absolute inset-0 bg-black/25 flex items-center justify-center transition-opacity">
              <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-zinc-950/75 backdrop-blur-md border border-white/20 flex items-center justify-center text-white shadow-xl group-hover:scale-105 transition-transform">
                <Play className="w-5 h-5 sm:w-6 sm:h-6 fill-white ml-0.5" />
              </div>
            </div>
          )}

          {/* Resolution corner tag on hover */}
          <div className="absolute top-3 left-3 px-2 py-0.5 rounded-md bg-black/55 backdrop-blur-sm border border-white/10 text-[10px] font-mono text-zinc-300 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
            {exportSpec.width} × {exportSpec.height} · {exportSpec.fps}fps · {exportSpec.label}
          </div>
        </div>
      </div>

      {/* Bottom Scrubber & Transport Controls */}
      <div className="shrink-0 studio-surface rounded-xl px-2.5 py-2 sm:px-3.5 sm:py-2.5 space-y-1.5 sm:space-y-2">
        {/* Interactive Scrubber with Cut Segment Dividers */}
        <div className="relative h-6 sm:h-5 flex items-center">
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden relative">
            <div
              className="h-full bg-zinc-100 rounded-full transition-[width] duration-75"
              style={{ width: `${progressPct}%` }}
            />
            {/* Segment tick boundaries */}
            {segments.slice(1).map((seg) => {
              const leftPct = totalDuration > 0 ? (seg.startTime / totalDuration) * 100 : 0;
              return (
                <div
                  key={seg.clip.id}
                  className="absolute top-0 bottom-0 w-[1.5px] bg-zinc-950/90 pointer-events-none"
                  style={{ left: `${leftPct}%` }}
                />
              );
            })}
          </div>
          <input
            id="timeline-scrubber"
            type="range"
            min={0}
            max={Math.max(totalDuration, 0.1)}
            step={0.02}
            value={displayTime}
            onChange={(e) => handleScrub(parseFloat(e.target.value))}
            aria-label="타임라인 재생 위치"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>

        {/* Transport Bar */}
        <div className="flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-1.5">
            <button
              id="transport-play-btn"
              type="button"
              onClick={handleTogglePlay}
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              aria-label={isPlaying ? '일시정지' : '재생'}
            >
              {isPlaying ? (
                <Pause className="w-3.5 h-3.5 fill-zinc-950" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-zinc-950 ml-0.5" />
              )}
            </button>

            <button
              id="transport-restart-btn"
              type="button"
              onClick={handleRestart}
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/[0.08] flex items-center justify-center transition-colors cursor-pointer shrink-0"
              title="처음부터 재생"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              id="transport-mute-btn"
              type="button"
              onClick={handleToggleMute}
              className="w-9 h-9 sm:w-8 sm:h-8 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/[0.08] flex items-center justify-center transition-colors cursor-pointer shrink-0"
              title={isMuted ? '음소거 해제' : '음소거'}
            >
              {isMuted || settings.bgmPreset === 'none' ? (
                <VolumeX className="w-3.5 h-3.5 text-zinc-500" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-amber-400" />
              )}
            </button>

            <div className="ml-1 sm:ml-2 font-mono text-[11px] sm:text-xs tabular-nums text-zinc-300 whitespace-nowrap">
              <span>{formatSeconds(displayTime)}</span>
              <span className="text-zinc-600 mx-0.5 sm:mx-1">/</span>
              <span className="text-zinc-500">{formatSeconds(totalDuration)}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[10px] sm:text-[11px] font-mono text-zinc-400 shrink-0">
            <span className="px-2 py-0.5 rounded bg-zinc-900 border border-white/[0.07] whitespace-nowrap">
              CUT {segments.length > 0 ? activeIndex + 1 : 0}/{segments.length}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
