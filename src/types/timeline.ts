export type MediaKind = 'photo' | 'video';
export type MediaSource = 'local' | 'google-photos';

export type AspectRatio = '9:16' | '1:1' | '16:9';
export type ExportQuality = '720p' | '1080p';
export type TransitionStyle = 'fade' | 'countup';
export type CutDuration = 1.5 | 3 | 5;
export type VideoDurationMode = 'match-cut' | 'original';

export type BgmPresetId = 'calm-travel' | 'upbeat-vlog' | 'emotional-piano' | 'custom' | 'none';

export interface AspectRatioSpec {
  id: AspectRatio;
  label: string;
  sublabel: string;
  width: number;
  height: number;
}

export const ASPECT_RATIO_SPECS: Record<AspectRatio, AspectRatioSpec> = {
  '9:16': {
    id: '9:16',
    label: '9:16',
    sublabel: '릴스 · 쇼츠',
    width: 1080,
    height: 1920,
  },
  '1:1': {
    id: '1:1',
    label: '1:1',
    sublabel: '인스타 피드',
    width: 1080,
    height: 1080,
  },
  '16:9': {
    id: '16:9',
    label: '16:9',
    sublabel: '가로형',
    width: 1920,
    height: 1080,
  },
};

export interface ExportSpec {
  width: number;
  height: number;
  bitrate: number;
  fps: number;
  label: string;
}

export function getExportSpec(aspectRatio: AspectRatio, quality: ExportQuality): ExportSpec {
  if (quality === '720p') {
    if (aspectRatio === '9:16') {
      return { width: 720, height: 1280, bitrate: 5_000_000, fps: 24, label: '720p 경량' };
    }
    if (aspectRatio === '1:1') {
      return { width: 720, height: 720, bitrate: 4_200_000, fps: 24, label: '720p 경량' };
    }
    return { width: 1280, height: 720, bitrate: 5_000_000, fps: 24, label: '720p 경량' };
  }

  // 1080p high quality (Instagram Reels / YouTube Shorts HD standard headroom)
  if (aspectRatio === '9:16') {
    return { width: 1080, height: 1920, bitrate: 8_500_000, fps: 24, label: '1080p 고화질' };
  }
  if (aspectRatio === '1:1') {
    return { width: 1080, height: 1080, bitrate: 7_200_000, fps: 24, label: '1080p 고화질' };
  }
  return { width: 1920, height: 1080, bitrate: 8_500_000, fps: 24, label: '1080p 고화질' };
}

export interface MediaClip {
  id: string;
  kind: MediaKind;
  source: MediaSource;
  filename: string;
  objectUrl: string;
  thumbnailUrl: string;
  mimeType: string;
  width: number;
  height: number;
  /** Video natural duration in seconds (for video clips) */
  naturalDuration?: number;
  /** Start offset in seconds for video clips (auto-extracted 3s highlight start) */
  clipStartTime?: number;
  /** True when a 3-second highlight was automatically extracted from a longer video */
  isAutoHighlight?: boolean;
  /** True when a Google Photos video fell back to a high-res still frame due to Google's CORS redirect block */
  isCorsVideoFallback?: boolean;
  /** Capture timestamp in epoch milliseconds. Null/undefined if unknown, fallback used for sorting */
  capturedAt: number | null;
  /** True when original EXIF/metadata lacked a capture timestamp */
  isTimeUnknown: boolean;
  /** GPS coordinates if present */
  latitude?: number;
  longitude?: number;
  /** Display location name for bottom-right overlay */
  location: string;
  /** True while reverse geocoding is in flight */
  isGeocoding?: boolean;
  /** True while thumbnail / EXIF / resized bitmap is being hydrated in background */
  isLoading?: boolean;
  /** Loaded HTMLImageElement, HTMLVideoElement, or resized ImageBitmap (<=1920px) for fast canvas drawing */
  element?: HTMLImageElement | HTMLVideoElement | ImageBitmap;
}

export interface TimelineSettings {
  aspectRatio: AspectRatio;
  exportQuality: ExportQuality;
  cutDuration: CutDuration;
  videoDurationMode: VideoDurationMode;
  transitionStyle: TransitionStyle;
  bgmPreset: BgmPresetId;
  bgmVolume: number; // 0..1
  customBgmName?: string;
  customBgmBuffer?: AudioBuffer;
  customBgmUrl?: string;
}

export interface ClipSegment {
  clip: MediaClip;
  index: number;
  startTime: number;
  endTime: number;
  duration: number;
}

export interface GoogleAuthState {
  isConfigured: boolean;
  clientId: string;
  accessToken: string | null;
  expiresAt: number | null;
  userEmail?: string;
  userName?: string;
  userPicture?: string;
}

export type ExportEngine = 'webcodecs' | 'webcodecs-ffmpeg-audio' | 'ffmpeg';

export interface ExportProgress {
  stage: 'preparing' | 'audio' | 'encoding' | 'muxing' | 'done' | 'error' | 'cancelled';
  percent: number; // 0..100
  message: string;
  engine: ExportEngine;
  currentFrame?: number;
  totalFrames?: number;
}

export interface DriveUploadResult {
  fileId: string;
  fileName: string;
  webViewLink: string;
  folderId: string;
}
