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
  type AspectRatio,
  type ClipSegment,
  type TimelineSettings,
  type TransitionStyle,
} from '../types/timeline';
import { renderTimelineFrame } from '../services/canvasRenderer';
import { getPresetAudioBuffer } from '../services/bgmEngine';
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

  // Web Audio live playback refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const audioGainRef = useRef<GainNode | null>(null);
  const audioReqIdRef = useRef<number>(0);

  const [displayTime, setDisplayTime] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [isMuted, setIsMuted] = useState(false);

  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];

  const stopLiveAudio = useCallback(() => {
    audioReqIdRef.current += 1;
    try {
      audioSourceRef.current?.stop();
    } catch {
      // Ignore already stopped
    }
    audioSourceRef.current?.disconnect();
    audioSourceRef.current = null;
  }, []);

  // Start or stop live Web Audio BGM in sync with playhead & CURRENT preset
  const startLiveAudioAt = useCallback(
    async (timelineSec: number) => {
      stopLiveAudio();
      const reqId = audioReqIdRef.current;

      if (isMuted || settings.bgmPreset === 'none' || settings.bgmVolume <= 0.001) return;

      let buf: AudioBuffer | null = null;
      if (settings.bgmPreset === 'custom') {
        buf = settings.customBgmBuffer ?? null;
      } else {
        try {
          buf = await getPresetAudioBuffer(settings.bgmPreset);
        } catch {
          return;
        }
      }

      // Abort if another start/stop occurred while rendering the preset buffer
      if (!buf || reqId !== audioReqIdRef.current) return;

      try {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }

        if (reqId !== audioReqIdRef.current) return;

        const source = ctx.createBufferSource();
        source.buffer = buf;
        source.loop = true;

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(isMuted ? 0 : settings.bgmVolume, ctx.currentTime);

        source.connect(gain);
        gain.connect(ctx.destination);

        const offset = buf.duration > 0 ? timelineSec % buf.duration : 0;
        source.start(0, offset);

        audioSourceRef.current = source;
        audioGainRef.current = gain;
      } catch {
        // Browser autoplay policy before first user gesture: video preview still plays cleanly
      }
    },
    [isMuted, settings.bgmPreset, settings.bgmVolume, settings.customBgmBuffer, stopLiveAudio]
  );

  // Sync live audio gain on mute or volume change
  useEffect(() => {
    if (audioGainRef.current && audioCtxRef.current) {
      audioGainRef.current.gain.setTargetAtTime(
        isMuted ? 0 : settings.bgmVolume,
        audioCtxRef.current.currentTime,
        0.04
      );
    }
  }, [isMuted, settings.bgmVolume]);

  // Restart audio immediately whenever play state or BGM preset/custom buffer changes
  useEffect(() => {
    if (isPlaying && segments.length > 0) {
      startLiveAudioAt(currentTimeRef.current);
    } else {
      stopLiveAudio();
    }
    return () => {
      stopLiveAudio();
    };
  }, [isPlaying, settings.bgmPreset, settings.customBgmBuffer, segments.length, startLiveAudioAt, stopLiveAudio]);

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
        if (vid.paused) {
          const p = vid.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              // Pause inactive clips after unlocking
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

      // Sync video elements for active segment (respecting auto-extracted 3s highlight offset)
      for (const seg of segments) {
        if (seg.clip.kind === 'video' && seg.clip.element instanceof HTMLVideoElement) {
          const vid = seg.clip.element;
          const isActive = timeSec >= seg.startTime && timeSec < seg.endTime;
          if (isActive) {
            const startOffset = seg.clip.clipStartTime ?? 0;
            const maxT = Math.max((vid.duration || 0.1) - 0.05, 0);
            const targetT = Math.min(startOffset + Math.max(0, timeSec - seg.startTime), maxT);

            if (playingVideos) {
              if (vid.paused) {
                // Attempt native playback first
                vid.play().catch(() => {});
                // Fallback frame stepping if autoplay is still suspended (never freeze on frame 0!)
                if (!vid.seeking && Math.abs(vid.currentTime - targetT) > 0.06) {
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

  // Cleanup audio context on unmount
  useEffect(() => {
    return () => {
      stopLiveAudio();
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [stopLiveAudio]);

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
      unlockClipVideos();
    }
    onTogglePlay();
  };

  const handleRestart = () => {
    unlockClipVideos();
    handleScrub(0);
    if (!isPlaying) {
      onPlayingChange(true);
    }
  };

  const progressPct = totalDuration > 0 ? Math.min(100, (displayTime / totalDuration) * 100) : 0;

  return (
    <div className="w-full h-full flex flex-col justify-between p-3 sm:p-5 gap-3 overflow-hidden">
      {/* Top Floating Quick Controls: Aspect Ratio + Overlay Transition */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        {/* Aspect Ratio Live Switcher */}
        <div
          className="inline-flex items-center p-1 rounded-xl bg-zinc-900/90 border border-white/[0.08]"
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
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer flex items-center gap-1.5 ${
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
          className="inline-flex items-center p-1 rounded-xl bg-zinc-900/90 border border-white/[0.08]"
          role="group"
          aria-label="날짜 시간 전환 효과"
        >
          <button
            id="stage-transition-fade"
            type="button"
            onClick={() => onChangeTransitionStyle('fade')}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
              settings.transitionStyle === 'fade'
                ? 'bg-zinc-800 text-zinc-100 border border-white/[0.1]'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
            }`}
          >
            페이드 전환
          </button>
          <button
            id="stage-transition-countup"
            type="button"
            onClick={() => onChangeTransitionStyle('countup')}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer inline-flex items-center gap-1 ${
              settings.transitionStyle === 'countup'
                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
            }`}
          >
            <Sparkles className="w-3 h-3" />
            <span>카운트업</span>
          </button>
        </div>
      </div>

      {/* Main Responsive Canvas Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center relative py-1">
        <div
          onClick={handleTogglePlay}
          className="relative group cursor-pointer rounded-2xl overflow-hidden shadow-[0_24px_70px_rgba(0,0,0,0.75)] ring-1 ring-white/[0.12] bg-black transition-all duration-300 flex items-center justify-center"
          style={{
            aspectRatio: `${spec.width} / ${spec.height}`,
            maxHeight: '100%',
            maxWidth: '100%',
            height: settings.aspectRatio === '9:16' ? '100%' : settings.aspectRatio === '1:1' ? 'min(100%, 560px)' : 'auto',
            width: settings.aspectRatio === '16:9' ? 'min(100%, 880px)' : 'auto',
          }}
        >
          <canvas
            ref={canvasRef}
            width={spec.width}
            height={spec.height}
            className="w-full h-full object-contain block"
          />

          {/* Subtle center play indicator only when paused */}
          {!isPlaying && (
            <div className="absolute inset-0 bg-black/25 flex items-center justify-center transition-opacity">
              <div className="w-14 h-14 rounded-full bg-zinc-950/75 backdrop-blur-md border border-white/20 flex items-center justify-center text-white shadow-xl group-hover:scale-105 transition-transform">
                <Play className="w-6 h-6 fill-white ml-0.5" />
              </div>
            </div>
          )}

          {/* Resolution corner tag on hover */}
          <div className="absolute top-3 left-3 px-2 py-0.5 rounded-md bg-black/55 backdrop-blur-sm border border-white/10 text-[10px] font-mono text-zinc-300 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
            {spec.width} × {spec.height} · 30fps
          </div>
        </div>
      </div>

      {/* Bottom Scrubber & Transport Controls */}
      <div className="shrink-0 studio-surface rounded-xl px-3.5 py-2.5 space-y-2">
        {/* Interactive Scrubber with Cut Segment Dividers */}
        <div className="relative h-5 flex items-center">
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
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <button
              id="transport-play-btn"
              type="button"
              onClick={handleTogglePlay}
              className="w-8 h-8 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 flex items-center justify-center transition-colors cursor-pointer"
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
              className="w-8 h-8 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/[0.08] flex items-center justify-center transition-colors cursor-pointer"
              title="처음부터 재생"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              id="transport-mute-btn"
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              className="w-8 h-8 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-white/[0.08] flex items-center justify-center transition-colors cursor-pointer"
              title={isMuted ? '음소거 해제' : '음소거'}
            >
              {isMuted || settings.bgmPreset === 'none' ? (
                <VolumeX className="w-3.5 h-3.5 text-zinc-500" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-amber-400" />
              )}
            </button>

            <div className="ml-2 font-mono text-xs tabular-nums text-zinc-300">
              <span>{formatSeconds(displayTime)}</span>
              <span className="text-zinc-600 mx-1">/</span>
              <span className="text-zinc-500">{formatSeconds(totalDuration)}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-400">
            <span className="px-2 py-0.5 rounded bg-zinc-900 border border-white/[0.07]">
              CUT {segments.length > 0 ? activeIndex + 1 : 0} / {segments.length}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
