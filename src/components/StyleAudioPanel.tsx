import { useRef } from 'react';
import {
  Clock,
  Film,
  Gauge,
  Maximize2,
  Music,
  Sparkles,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ASPECT_RATIO_SPECS,
  getExportSpec,
  type AspectRatio,
  type BgmPresetId,
  type CutDuration,
  type ExportQuality,
  type TimelineSettings,
  type TransitionStyle,
  type VideoDurationMode,
} from '../types/timeline';
import { BGM_PRESETS } from '../services/bgmEngine';

interface StyleAudioPanelProps {
  settings: TimelineSettings;
  hasVideoClips: boolean;
  onUpdateSettings: (patch: Partial<TimelineSettings>) => void;
  onUploadCustomBgm: (file: File) => void;
}

const RATIOS: AspectRatio[] = ['9:16', '1:1', '16:9'];
const DURATIONS: CutDuration[] = [1.5, 3, 5];

export function StyleAudioPanel({
  settings,
  hasVideoClips,
  onUpdateSettings,
  onUploadCustomBgm,
}: StyleAudioPanelProps) {
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const spec720 = getExportSpec(settings.aspectRatio, '720p');
  const spec1080 = getExportSpec(settings.aspectRatio, '1080p');

  return (
    <div className="h-full overflow-y-auto p-4 space-y-6">
      {/* 1. Aspect Ratio */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <Maximize2 className="w-3.5 h-3.5 text-zinc-400" />
          <span>화면 비율</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {RATIOS.map((ratio) => {
            const spec = ASPECT_RATIO_SPECS[ratio];
            const exportSpec = getExportSpec(ratio, settings.exportQuality);
            const active = settings.aspectRatio === ratio;
            return (
              <button
                key={ratio}
                id={`panel-ratio-${ratio.replace(':', '-')}`}
                type="button"
                onClick={() => onUpdateSettings({ aspectRatio: ratio })}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                    : 'bg-zinc-900/70 text-zinc-300 border-white/[0.08] hover:border-white/[0.16]'
                }`}
              >
                <div className="font-mono text-sm font-semibold">{spec.label}</div>
                <div className={`text-[10px] mt-0.5 ${active ? 'text-zinc-600' : 'text-zinc-500'}`}>
                  {spec.sublabel}
                </div>
                <div className={`text-[9px] font-mono mt-1 ${active ? 'text-zinc-500' : 'text-zinc-600'}`}>
                  {exportSpec.width}×{exportSpec.height}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 1.5 Export Quality & Frame Rate */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Gauge className="w-3.5 h-3.5 text-emerald-400" />
            <span>출력 화질 · 용량</span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500">24fps 시네마</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              {
                id: '720p',
                title: '720p 경량',
                badge: '추천',
                meta: `${spec720.width}×${spec720.height} · 24fps`,
                desc: '빠른 인코딩 · 가벼운 용량',
              },
              {
                id: '1080p',
                title: '1080p 고화질',
                badge: 'HD',
                meta: `${spec1080.width}×${spec1080.height} · 24fps`,
                desc: 'Full HD 선명한 화질',
              },
            ] as Array<{
              id: ExportQuality;
              title: string;
              badge: string;
              meta: string;
              desc: string;
            }>
          ).map((opt) => {
            const active = settings.exportQuality === opt.id;
            return (
              <button
                key={opt.id}
                id={`panel-quality-${opt.id}`}
                type="button"
                onClick={() => onUpdateSettings({ exportQuality: opt.id })}
                className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-emerald-500/[0.12] border-emerald-400/50 text-zinc-100'
                    : 'bg-zinc-900/70 border-white/[0.08] text-zinc-300 hover:border-white/[0.16]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold">{opt.title}</span>
                  <span
                    className={`text-[9px] font-semibold px-1.5 py-0.5 rounded-md ${
                      active
                        ? 'bg-emerald-400 text-zinc-950'
                        : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    {opt.badge}
                  </span>
                </div>
                <div className="text-[10px] font-mono text-zinc-400 mt-1">{opt.meta}</div>
                <div className="text-[10px] text-zinc-500 mt-0.5">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Cut Duration */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Clock className="w-3.5 h-3.5 text-zinc-400" />
            <span>컷당 전환 간격</span>
          </div>
          <span className="text-[10px] text-zinc-500">사진 1장 유지 시간</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {DURATIONS.map((sec) => {
            const active = settings.cutDuration === sec;
            return (
              <button
                key={sec}
                id={`panel-duration-${String(sec).replace('.', '_')}`}
                type="button"
                onClick={() => onUpdateSettings({ cutDuration: sec })}
                className={`py-2.5 px-3 rounded-xl border font-mono text-sm font-semibold transition-all cursor-pointer ${
                  active
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                    : 'bg-zinc-900/70 text-zinc-300 border-white/[0.08] hover:border-white/[0.16]'
                }`}
              >
                {sec}초
              </button>
            );
          })}
        </div>

        {/* Video Clip Length Mode */}
        {hasVideoClips && (
          <div className="pt-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 mb-1.5">
              <Film className="w-3 h-3" />
              <span>동영상 클립 길이 처리</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'match-cut', label: '설정 컷 길이 맞춤' },
                  { id: 'original', label: '원본 클립 길이 유지' },
                ] as Array<{ id: VideoDurationMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ videoDurationMode: opt.id })}
                  className={`py-1.5 px-2.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                    settings.videoDurationMode === opt.id
                      ? 'bg-zinc-800 text-zinc-100 border-white/20'
                      : 'bg-zinc-950/60 text-zinc-400 border-white/[0.06] hover:text-zinc-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 3. Center Overlay Transition Style */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
          <span>중앙 날짜·시간 전환 애니메이션</span>
        </div>
        <div className="grid grid-cols-1 gap-2">
          {(
            [
              {
                id: 'fade',
                title: '페이드 전환 (Fade)',
                desc: '사진과 중앙 YYYY.MM.DD / HH:mm이 부드럽게 교차 페이드됩니다.',
              },
              {
                id: 'countup',
                title: '카운트업 애니메이션 (Count-Up)',
                desc: '이전 촬영 시간에서 다음 시간으로 숫자가 빠르게 롤링되며 올라갑니다.',
              },
            ] as Array<{ id: TransitionStyle; title: string; desc: string }>
          ).map((item) => {
            const active = settings.transitionStyle === item.id;
            return (
              <button
                key={item.id}
                id={`panel-transition-${item.id}`}
                type="button"
                onClick={() => onUpdateSettings({ transitionStyle: item.id })}
                className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-amber-500/[0.1] border-amber-500/40 text-zinc-100'
                    : 'bg-zinc-900/70 border-white/[0.08] text-zinc-300 hover:border-white/[0.15]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">{item.title}</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      active ? 'bg-amber-400' : 'bg-zinc-700'
                    }`}
                  />
                </div>
                <p className="text-[11px] text-zinc-400 mt-1 leading-relaxed">{item.desc}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4. Background Music (BGM) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <Music className="w-3.5 h-3.5 text-zinc-400" />
            <span>배경음악 (BGM)</span>
          </div>
          <button
            id="upload-custom-bgm-btn"
            type="button"
            onClick={() => audioInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-300 hover:text-zinc-100 bg-zinc-900 hover:bg-zinc-800 border border-white/[0.08] transition-colors cursor-pointer"
          >
            <Upload className="w-3 h-3" />
            <span>MP3 / M4A 추가</span>
          </button>
          <input
            ref={audioInputRef}
            type="file"
            accept="audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,.mp3,.m4a,.wav"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadCustomBgm(file);
              e.target.value = '';
            }}
          />
        </div>

        <div className="space-y-1.5">
          {BGM_PRESETS.map((preset) => {
            const active = settings.bgmPreset === preset.id;
            return (
              <button
                key={preset.id}
                id={`bgm-preset-${preset.id}`}
                type="button"
                onClick={() => onUpdateSettings({ bgmPreset: preset.id as BgmPresetId })}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                    : 'bg-zinc-900/70 text-zinc-200 border-white/[0.08] hover:border-white/[0.16]'
                }`}
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold truncate">{preset.name}</div>
                  <div className={`text-[10px] truncate ${active ? 'text-zinc-600' : 'text-zinc-500'}`}>
                    {preset.subtitle}
                  </div>
                </div>
                <span
                  className={`text-[10px] font-mono shrink-0 ml-2 px-1.5 py-0.5 rounded ${
                    active ? 'bg-zinc-950/10 text-zinc-800' : 'bg-zinc-950 text-zinc-500'
                  }`}
                >
                  {preset.bpm} BPM
                </span>
              </button>
            );
          })}

          {settings.customBgmName && (
            <button
              id="bgm-preset-custom"
              type="button"
              onClick={() => onUpdateSettings({ bgmPreset: 'custom' })}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                settings.bgmPreset === 'custom'
                  ? 'bg-amber-500/15 text-amber-100 border-amber-500/40'
                  : 'bg-zinc-900/70 text-zinc-200 border-white/[0.08] hover:border-white/[0.16]'
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold truncate">{settings.customBgmName}</div>
                <div className="text-[10px] text-zinc-400">내 업로드 음원</div>
              </div>
              <span className="text-[10px] font-mono text-amber-300 shrink-0 ml-2">CUSTOM</span>
            </button>
          )}

          <button
            id="bgm-preset-none"
            type="button"
            onClick={() => onUpdateSettings({ bgmPreset: 'none' })}
            className={`w-full flex items-center gap-2 px-3 py-2 rounded-xl border text-left transition-all cursor-pointer ${
              settings.bgmPreset === 'none'
                ? 'bg-zinc-800 text-zinc-100 border-white/20'
                : 'bg-zinc-950/50 text-zinc-400 border-white/[0.06] hover:text-zinc-200'
            }`}
          >
            <VolumeX className="w-3.5 h-3.5" />
            <span className="text-xs font-medium">배경음악 없음 (무음)</span>
          </button>
        </div>

        {/* Volume Slider */}
        {settings.bgmPreset !== 'none' && (
          <div className="pt-1 flex items-center gap-3">
            <Volume2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <input
              id="bgm-volume-slider"
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={settings.bgmVolume}
              onChange={(e) => onUpdateSettings({ bgmVolume: parseFloat(e.target.value) })}
              className="studio-slider w-full"
              aria-label="배경음악 볼륨"
            />
            <span className="text-[11px] font-mono tabular-nums text-zinc-400 w-8 text-right">
              {Math.round(settings.bgmVolume * 100)}%
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
