import type { ClipSegment, MediaClip, TimelineSettings } from '../types/timeline';

function pad2(n: number): string {
  return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

/** Format timestamp as YYYY.MM.DD for Shardee center overlay */
export function formatOverlayDate(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())}`;
}

/** Format timestamp as HH:mm for Shardee center overlay */
export function formatOverlayTime(epochMs: number): string {
  const d = new Date(epochMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Format timestamp as YYYY-MM-DD HH:mm for inline editing */
export function formatInlineDateTime(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return '';
  const d = new Date(epochMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Format for <input type="datetime-local"> value: YYYY-MM-DDTHH:mm */
export function formatDatetimeLocalValue(epochMs: number | null): string {
  if (epochMs === null || !Number.isFinite(epochMs)) return '';
  const d = new Date(epochMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Parse inline YYYY-MM-DD HH:mm (also accepts YYYY.MM.DD HH:mm or YYYY/MM/DD HH:mm or ISO) */
export function parseInlineDateTime(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const match = trimmed.match(
    /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 12;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;

  if (
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const date = new Date(year, month - 1, day, hour, minute, second);
  if (date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date.getTime();
}

/** Build Drive/Download filename: YYYYMMDD_여행타임라인.mp4 */
export function buildExportFileName(clips: MediaClip[]): string {
  const firstKnown = clips.find((c) => c.capturedAt !== null)?.capturedAt ?? Date.now();
  const d = new Date(firstKnown);
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
  return `${stamp}_여행타임라인.mp4`;
}

/** Format seconds as MM:SS.t */
export function formatSeconds(sec: number): string {
  const clamped = Math.max(0, sec);
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  const wholeSecs = Math.floor(rem);
  const tenths = Math.floor((rem - wholeSecs) * 10);
  return `${pad2(mins)}:${pad2(wholeSecs)}.${tenths}`;
}

/** Sort clips chronologically; unknown timestamps go to the end preserving order */
export function sortClipsChronologically(clips: MediaClip[]): MediaClip[] {
  return [...clips].sort((a, b) => {
    const aKnown = a.capturedAt !== null && !a.isTimeUnknown;
    const bKnown = b.capturedAt !== null && !b.isTimeUnknown;
    if (aKnown && bKnown) {
      return (a.capturedAt as number) - (b.capturedAt as number);
    }
    if (aKnown && !bKnown) return -1;
    if (!aKnown && bKnown) return 1;
    // Both unknown or fallback timestamps
    if (a.capturedAt !== null && b.capturedAt !== null) {
      return a.capturedAt - b.capturedAt;
    }
    return 0;
  });
}

/** Compute timeline segments for all clips based on settings */
export function computeTimelineSegments(
  clips: MediaClip[],
  settings: TimelineSettings
): { segments: ClipSegment[]; totalDuration: number } {
  const segments: ClipSegment[] = [];
  let cursor = 0;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    let duration: number = settings.cutDuration;

    if (clip.kind === 'video' && clip.naturalDuration && clip.naturalDuration > 0.2) {
      const startOff = clip.clipStartTime ?? 0;
      const available = Math.max(0.8, clip.naturalDuration - startOff);
      if (clip.isAutoHighlight) {
        // Automatically extracted 3-second highlight from a longer video
        duration = Math.min(3.0, available);
      } else if (settings.videoDurationMode === 'original') {
        duration = Math.min(available, 15);
      } else {
        duration = Math.min(settings.cutDuration, available);
      }
    }

    segments.push({
      clip,
      index: i,
      startTime: cursor,
      endTime: cursor + duration,
      duration,
    });
    cursor += duration;
  }

  return { segments, totalDuration: cursor };
}
