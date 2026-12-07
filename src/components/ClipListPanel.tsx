import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  Calendar,
  ChevronDown,
  ChevronUp,
  Film,
  GripVertical,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Plus,
  Scissors,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ClipSegment, MediaClip } from '../types/timeline';
import {
  formatDatetimeLocalValue,
  formatInlineDateTime,
  formatSeconds,
  parseInlineDateTime,
} from '../utils/dateTime';

interface ClipListPanelProps {
  clips: MediaClip[];
  segments: ClipSegment[];
  activeClipId: string | null;
  onSelectClip: (clipId: string, startTime: number) => void;
  onUpdateTimestamp: (clipId: string, newTimestamp: number) => void;
  onUpdateLocation: (clipId: string, newLocation: string) => void;
  onBulkFillLocations: (locationText: string, onlyEmpty: boolean) => void;
  onUpdateClipStart: (clipId: string, newStartSec: number) => void;
  onReplaceClipWithVideo: (clipId: string, file: File) => void;
  onReorderClips: (fromIndex: number, toIndex: number) => void;
  onDeleteClip: (clipId: string) => void;
  onAutoSortChronological: () => void;
  onAddMoreClick: () => void;
}

interface ClipRowProps {
  clip: MediaClip;
  segment?: ClipSegment;
  index: number;
  totalCount: number;
  isActive: boolean;
  isDragOver: boolean;
  onSelect: () => void;
  onUpdateTimestamp: (ts: number) => void;
  onUpdateLocation: (loc: string) => void;
  onUpdateClipStart: (startSec: number) => void;
  onReplaceWithVideo: (file: File) => void;
  onDelete: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}

function ClipRow({
  clip,
  segment,
  index,
  totalCount,
  isActive,
  isDragOver,
  onSelect,
  onUpdateTimestamp,
  onUpdateLocation,
  onUpdateClipStart,
  onReplaceWithVideo,
  onDelete,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: ClipRowProps) {
  const [dateInput, setDateInput] = useState(() => formatInlineDateTime(clip.capturedAt));
  const [dateError, setDateError] = useState(false);
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDateInput(formatInlineDateTime(clip.capturedAt));
    setDateError(false);
  }, [clip.capturedAt]);

  const commitDateText = () => {
    const trimmed = dateInput.trim();
    if (!trimmed) {
      setDateError(false);
      return;
    }
    const parsed = parseInlineDateTime(trimmed);
    if (parsed !== null) {
      setDateError(false);
      onUpdateTimestamp(parsed);
      setDateInput(formatInlineDateTime(parsed));
    } else {
      setDateError(true);
    }
  };

  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`group rounded-xl p-2.5 transition-all border ${
        isDragOver
          ? 'border-amber-400/70 bg-amber-500/[0.08]'
          : isActive
            ? 'border-white/25 bg-zinc-800/75'
            : 'border-white/[0.07] bg-zinc-900/65 hover:bg-zinc-900 hover:border-white/[0.12]'
      }`}
    >
      <div className="flex items-start gap-2 lg:gap-2.5">
        {/* Desktop Drag Handle */}
        <div
          className="hidden lg:block pt-4 text-zinc-600 group-hover:text-zinc-400 cursor-grab active:cursor-grabbing shrink-0"
          title="드래그하여 순서 변경"
        >
          <GripVertical className="w-4 h-4" />
        </div>

        {/* Mobile Touch Reorder Controls (HTML5 drag does not work on iOS touch) */}
        <div className="flex flex-col items-center justify-center gap-1 pt-0.5 lg:hidden shrink-0">
          <button
            type="button"
            onClick={onMoveUp}
            disabled={index === 0}
            className="w-7 h-7 rounded-md bg-zinc-950/85 border border-white/[0.08] text-zinc-300 active:bg-zinc-800 disabled:opacity-25 flex items-center justify-center transition-colors cursor-pointer"
            title="위로 이동"
            aria-label={`${clip.filename} 위로 이동`}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onMoveDown}
            disabled={index >= totalCount - 1}
            className="w-7 h-7 rounded-md bg-zinc-950/85 border border-white/[0.08] text-zinc-300 active:bg-zinc-800 disabled:opacity-25 flex items-center justify-center transition-colors cursor-pointer"
            title="아래로 이동"
            aria-label={`${clip.filename} 아래로 이동`}
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Thumbnail */}
        <button
          type="button"
          onClick={onSelect}
          className="relative w-14 h-20 rounded-lg overflow-hidden bg-zinc-950 border border-white/[0.08] shrink-0 cursor-pointer group/thumb"
          title="이 컷으로 이동"
        >
          {clip.thumbnailUrl ? (
            <img
              src={clip.thumbnailUrl}
              alt={clip.filename}
              className="w-full h-full object-cover group-hover/thumb:scale-105 transition-transform duration-200"
            />
          ) : clip.isLoading ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1 text-zinc-500">
              <Loader2 className="w-4 h-4 animate-spin text-amber-400/80" />
            </div>
          ) : (
            <div className="w-full h-full flex items-center justify-center text-zinc-600">
              {clip.kind === 'video' ? <Film className="w-5 h-5" /> : <ImageIcon className="w-5 h-5" />}
            </div>
          )}

          {/* Cut index badge */}
          <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-mono font-semibold text-zinc-100 leading-none">
            {String(index + 1).padStart(2, '0')}
          </span>

          {/* Video / duration pill */}
          {clip.kind === 'video' && (
            <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/75 text-[9px] font-mono text-amber-300 flex items-center gap-0.5 leading-none">
              <Film className="w-2.5 h-2.5" />
              {segment ? `${segment.duration.toFixed(1)}s` : ''}
            </span>
          )}
        </button>

        {/* Editable Metadata Fields */}
        <div className="flex-1 min-w-0 space-y-1.5">
          {/* Top row: filename + badges + delete */}
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs lg:text-[11px] font-medium text-zinc-400 truncate" title={clip.filename}>
                {clip.filename}
              </span>
              {clip.isTimeUnknown && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px] font-medium text-amber-300 shrink-0">
                  <AlertCircle className="w-2.5 h-2.5" />
                  시간 미확인
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={onDelete}
              className="p-1.5 lg:p-1 rounded-md text-zinc-500 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer shrink-0"
              title="컷 삭제"
              aria-label={`${clip.filename} 삭제`}
            >
              <Trash2 className="w-4 h-4 lg:w-3.5 lg:h-3.5" />
            </button>
          </div>

          {/* Google Photos CORS Video Fallback Banner + 1-tap Local Video Swap */}
          {clip.isCorsVideoFallback && (
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-2 py-1.5 flex items-center justify-between gap-2">
              <span className="text-[10px] text-amber-200/90 leading-tight">
                구글 포토 CORS 제한으로 정지 프레임 적용됨
              </span>
              <button
                type="button"
                onClick={() => replaceInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-400 hover:bg-amber-300 text-zinc-950 text-[10px] font-semibold shrink-0 cursor-pointer transition-colors whitespace-nowrap"
              >
                <Upload className="w-2.5 h-2.5" />
                <span>동영상 교체</span>
              </button>
              <input
                ref={replaceInputRef}
                type="file"
                accept="video/*,.mov,.mp4,.m4v"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onReplaceWithVideo(f);
                  e.target.value = '';
                }}
              />
            </div>
          )}

          {/* Inline Date & Time Editor (YYYY-MM-DD HH:mm) */}
          <div className="relative flex items-center gap-1">
            <input
              type="text"
              value={dateInput}
              onChange={(e) => {
                setDateInput(e.target.value);
                if (dateError) setDateError(false);
              }}
              onBlur={commitDateText}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              placeholder="YYYY-MM-DD HH:mm"
              aria-label="촬영 날짜 및 시간"
              className={`w-full px-2 py-1.5 lg:py-1 rounded-md text-base lg:text-[11px] font-mono tabular-nums bg-zinc-950/90 border transition-colors outline-none ${
                dateError
                  ? 'border-red-500/70 text-red-200'
                  : clip.isTimeUnknown
                    ? 'border-amber-500/40 text-amber-100 placeholder:text-amber-300/50 focus:border-amber-400'
                    : 'border-white/[0.08] text-zinc-200 focus:border-white/30'
              }`}
            />
            <button
              type="button"
              onClick={() => pickerRef.current?.showPicker?.()}
              className="p-2 lg:p-1.5 rounded-md bg-zinc-950/90 border border-white/[0.08] text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer shrink-0"
              title="달력에서 날짜/시간 선택"
            >
              <Calendar className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
            </button>
            <input
              ref={pickerRef}
              type="datetime-local"
              value={formatDatetimeLocalValue(clip.capturedAt)}
              onChange={(e) => {
                if (!e.target.value) return;
                const ts = new Date(e.target.value).getTime();
                if (!Number.isNaN(ts)) {
                  onUpdateTimestamp(ts);
                }
              }}
              className="sr-only"
              tabIndex={-1}
            />
          </div>
          {dateError && (
            <p className="text-[10px] text-red-400">형식: YYYY-MM-DD HH:mm (예: 2026-12-05 14:30)</p>
          )}

          {/* Inline Bottom-Right Location Editor */}
          <div className="relative flex items-center">
            <MapPin className="w-3.5 h-3.5 lg:w-3 lg:h-3 text-zinc-500 absolute left-2 pointer-events-none" />
            <input
              type="text"
              value={clip.location}
              onChange={(e) => onUpdateLocation(e.target.value)}
              placeholder="우측 하단 지명 입력 (예: 도쿄 다이칸야마)"
              aria-label="우측 하단 표시 지명"
              className="w-full pl-7 lg:pl-6 pr-2 py-1.5 lg:py-1 rounded-md text-base lg:text-[11px] bg-zinc-950/90 border border-white/[0.08] focus:border-white/30 text-zinc-200 placeholder:text-zinc-600 outline-none transition-colors"
            />
          </div>

          {/* Auto-Extracted 3s Highlight Control for Long Videos */}
          {clip.kind === 'video' && clip.isAutoHighlight && clip.naturalDuration && clip.naturalDuration > 3.5 && (
            <div className="pt-1 space-y-1">
              <div className="flex items-center justify-between text-[10px]">
                <span className="inline-flex items-center gap-1 text-amber-300 font-medium">
                  <Scissors className="w-2.5 h-2.5" />
                  하이라이트 3초 자동 추출
                </span>
                <span className="font-mono tabular-nums text-zinc-400">
                  {formatSeconds(clip.clipStartTime ?? 0)}–{formatSeconds((clip.clipStartTime ?? 0) + 3)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(0.1, Number((clip.naturalDuration - 3).toFixed(1)))}
                step={0.1}
                value={clip.clipStartTime ?? 0}
                onChange={(e) => onUpdateClipStart(parseFloat(e.target.value))}
                className="studio-slider w-full"
                aria-label="하이라이트 시작 시점 조절"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ClipListPanel({
  clips,
  segments,
  activeClipId,
  onSelectClip,
  onUpdateTimestamp,
  onUpdateLocation,
  onBulkFillLocations,
  onUpdateClipStart,
  onReplaceClipWithVideo,
  onReorderClips,
  onDeleteClip,
  onAutoSortChronological,
  onAddMoreClick,
}: ClipListPanelProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [bulkLoc, setBulkLoc] = useState('');

  const unknownCount = clips.filter((c) => c.isTimeUnknown).length;
  const emptyLocCount = clips.filter((c) => c.location.trim().length === 0).length;
  const hasGooglePhotosMissingGps = clips.some(
    (c) => c.source === 'google-photos' && c.location.trim().length === 0
  );

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="px-3.5 lg:px-4 py-2.5 lg:py-3 border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-semibold text-zinc-200 whitespace-nowrap">
            타임라인 컷 ({clips.length})
          </span>
          {unknownCount > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-[10px] font-medium text-amber-300 whitespace-nowrap">
              시간 미확인 {unknownCount}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            id="clips-autosort-btn"
            type="button"
            onClick={onAutoSortChronological}
            disabled={clips.length < 2}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 lg:px-2 lg:py-1 rounded-md text-xs lg:text-[11px] font-medium text-zinc-300 hover:text-zinc-100 bg-zinc-900 hover:bg-zinc-800 border border-white/[0.08] transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap"
            title="촬영 시간순으로 다시 정렬"
          >
            <ArrowUpDown className="w-3 h-3" />
            <span>시간순 정렬</span>
          </button>

          <button
            id="clips-add-btn"
            type="button"
            onClick={onAddMoreClick}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 lg:px-2 lg:py-1 rounded-md text-xs lg:text-[11px] font-medium text-zinc-950 bg-zinc-100 hover:bg-white transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3 h-3 stroke-[2.5]" />
            <span>추가</span>
          </button>
        </div>
      </div>

      {/* Bulk Location Helper (shown only when cuts have missing GPS locations) */}
      {clips.length > 0 && emptyLocCount > 0 && (
        <div className="px-3 py-2.5 border-b border-white/[0.07] bg-zinc-950/60 space-y-1.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-zinc-300 inline-flex items-center gap-1">
              <MapPin className="w-3 h-3 text-amber-400" />
              지명 미입력 컷 {emptyLocCount}개 일괄 입력
            </span>
          </div>
          {hasGooglePhotosMissingGps && (
            <p className="text-[10px] text-zinc-400 leading-relaxed">
              Google Photos Picker API는 개인정보 정책상 GPS를 제거해 전달합니다. 기기 사진첩에서 <strong className="text-zinc-200">로컬 추가</strong>로 올리면 GPS 지명이 자동 추출되며, 아래에서 빈 컷에 한 번에 입력할 수도 있습니다.
            </p>
          )}
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!bulkLoc.trim()) return;
              onBulkFillLocations(bulkLoc, true);
              setBulkLoc('');
            }}
          >
            <input
              type="text"
              value={bulkLoc}
              onChange={(e) => setBulkLoc(e.target.value)}
              placeholder="예: 도쿄 시부야, 제주 애월읍"
              className="flex-1 min-w-0 px-2.5 py-1.5 lg:py-1 rounded-lg text-base lg:text-[11px] bg-zinc-900 border border-white/[0.1] focus:border-amber-400/60 text-zinc-100 placeholder:text-zinc-500 outline-none"
            />
            <button
              type="submit"
              disabled={!bulkLoc.trim()}
              className="px-3 py-1.5 lg:px-2.5 lg:py-1 rounded-lg text-xs lg:text-[11px] font-semibold bg-zinc-100 hover:bg-white text-zinc-950 transition-colors cursor-pointer disabled:opacity-40 shrink-0 whitespace-nowrap"
            >
              빈 컷 적용
            </button>
          </form>
        </div>
      )}

      {/* Scrollable Clips */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {clips.length === 0 ? (
          <div className="h-44 rounded-xl border border-dashed border-white/[0.1] flex flex-col items-center justify-center text-center p-4 text-zinc-500">
            <ImageIcon className="w-6 h-6 mb-2 text-zinc-600" />
            <p className="text-xs text-zinc-400">아직 불러온 사진이나 동영상이 없습니다.</p>
            <p className="text-[11px] text-zinc-600 mt-1">파일을 드래그하거나 상단 버튼을 눌러 추가하세요.</p>
          </div>
        ) : (
          clips.map((clip, idx) => {
            const seg = segments[idx];
            return (
              <ClipRow
                key={clip.id}
                clip={clip}
                segment={seg}
                index={idx}
                totalCount={clips.length}
                isActive={clip.id === activeClipId}
                isDragOver={overIndex === idx && dragIndex !== null && dragIndex !== idx}
                onSelect={() => onSelectClip(clip.id, seg?.startTime ?? 0)}
                onUpdateTimestamp={(ts) => onUpdateTimestamp(clip.id, ts)}
                onUpdateLocation={(loc) => onUpdateLocation(clip.id, loc)}
                onUpdateClipStart={(sec) => onUpdateClipStart(clip.id, sec)}
                onReplaceWithVideo={(file) => onReplaceClipWithVideo(clip.id, file)}
                onDelete={() => onDeleteClip(clip.id)}
                onMoveUp={() => {
                  if (idx > 0) onReorderClips(idx, idx - 1);
                }}
                onMoveDown={() => {
                  if (idx < clips.length - 1) onReorderClips(idx, idx + 1);
                }}
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (overIndex !== idx) setOverIndex(idx);
                }}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== idx) {
                    onReorderClips(dragIndex, idx);
                  }
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setOverIndex(null);
                }}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
