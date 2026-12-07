import { ASPECT_RATIO_SPECS, type ClipSegment, type MediaClip, type TimelineSettings } from '../types/timeline';
import { formatOverlayDate, formatOverlayTime } from '../utils/dateTime';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}

function easeOutExpo(t: number): number {
  const c = clamp(t, 0, 1);
  return c === 1 ? 1 : 1 - Math.pow(2, -10 * c);
}

/**
 * Draw an image or video covering the target canvas cleanly, with optional gentle Ken Burns zoom.
 */
function drawCoverMedia(
  ctx: CanvasRenderingContext2D,
  clip: MediaClip,
  width: number,
  height: number,
  zoom: number,
  alpha: number,
  overrideSource?: CanvasImageSource
): void {
  const source: CanvasImageSource | undefined = overrideSource ?? clip.element;
  if (!source) return;

  let srcW = clip.width;
  let srcH = clip.height;
  if (source instanceof HTMLImageElement) {
    if (!source.complete || source.naturalWidth === 0) return;
    srcW = source.naturalWidth;
    srcH = source.naturalHeight;
  } else if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || source.videoWidth === 0) return;
    srcW = source.videoWidth;
    srcH = source.videoHeight;
  } else if (source instanceof HTMLCanvasElement) {
    if (source.width === 0 || source.height === 0) return;
    srcW = source.width;
    srcH = source.height;
  } else if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
    if (source.width === 0 || source.height === 0) return;
    srcW = source.width;
    srcH = source.height;
  }

  const targetRatio = width / height;
  const srcRatio = srcW / srcH;

  let drawW: number;
  let drawH: number;
  if (srcRatio > targetRatio) {
    drawH = height * zoom;
    drawW = drawH * srcRatio;
  } else {
    drawW = width * zoom;
    drawH = drawW / srcRatio;
  }

  const dx = (width - drawW) / 2;
  const dy = (height - drawH) / 2;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.drawImage(source, dx, dy, drawW, drawH);
  ctx.restore();
}

/**
 * Subtle editorial scrim/vignette so Shardee center typography and bottom-right location
 * remain crisp on bright clouds, snow, or dark night scenes alike.
 */
function drawEditorialScrim(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  // Soft center radial contrast lift
  const cx = width / 2;
  const cy = height / 2;
  const centerGrad = ctx.createRadialGradient(
    cx,
    cy,
    Math.min(width, height) * 0.05,
    cx,
    cy,
    Math.max(width, height) * 0.58
  );
  centerGrad.addColorStop(0, 'rgba(0, 0, 0, 0.24)');
  centerGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.10)');
  centerGrad.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
  ctx.fillStyle = centerGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle bottom gradient for bottom-right location readability
  const bottomGrad = ctx.createLinearGradient(0, height * 0.72, 0, height);
  bottomGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  bottomGrad.addColorStop(1, 'rgba(0, 0, 0, 0.42)');
  ctx.fillStyle = bottomGrad;
  ctx.fillRect(0, height * 0.72, width, height * 0.28);
}

/** Draw tracked monospace/tabular characters centered horizontally */
function drawTrackedCenteredText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  trackingPx: number
): void {
  const chars = Array.from(text);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const totalWidth =
    widths.reduce((acc, w) => acc + w, 0) + Math.max(0, chars.length - 1) * trackingPx;

  let x = cx - totalWidth / 2;
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], x + widths[i] / 2, cy);
    x += widths[i] + trackingPx;
  }
}

/**
 * Draw rolling odometer/slot-style digits during Count-Up transition.
 * Digits spin upward vertically with clipped line mask while settling cleanly on final timestamp.
 */
function drawRollingTimeText(
  ctx: CanvasRenderingContext2D,
  displayText: string,
  prevText: string,
  cx: number,
  cy: number,
  fontSize: number,
  trackingPx: number,
  rollVelocity: number // 0 = settled, >0 = actively rolling
): void {
  const chars = Array.from(displayText);
  const prevChars = Array.from(prevText);
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  const totalWidth =
    widths.reduce((acc, w) => acc + w, 0) + Math.max(0, chars.length - 1) * trackingPx;

  let x = cx - totalWidth / 2;
  const lineH = fontSize * 1.12;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const w = widths[i];
    const charCx = x + w / 2;
    const isDigit = ch >= '0' && ch <= '9';
    const changed = prevChars[i] !== ch;

    if (isDigit && rollVelocity > 0.015 && changed) {
      const digit = Number(ch);
      const nextDigit = (digit + 1) % 10;
      const frac = clamp(rollVelocity, 0, 0.88);
      const yOffset = -frac * lineH * 0.42;

      ctx.save();
      ctx.beginPath();
      ctx.rect(charCx - w * 0.8, cy - lineH * 0.56, w * 1.6, lineH * 1.12);
      ctx.clip();

      ctx.globalAlpha = clamp(1 - frac * 0.55, 0.35, 1);
      ctx.fillText(ch, charCx, cy + yOffset);
      ctx.globalAlpha = clamp(frac * 0.65, 0, 0.65);
      ctx.fillText(String(nextDigit), charCx, cy + yOffset + lineH * 0.86);
      ctx.restore();
    } else {
      ctx.fillText(ch, charCx, cy);
    }

    x += w + trackingPx;
  }
}

/**
 * Draw Shardee-style Center Overlay: strictly YYYY.MM.DD and HH:mm only.
 */
function drawCenterDateTimeOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  currentClip: MediaClip,
  prevClip: MediaClip | null,
  localTime: number,
  transitionStyle: TimelineSettings['transitionStyle']
): void {
  const currTs = currentClip.capturedAt;
  const cx = width / 2;
  const cy = height / 2;
  const minDim = Math.min(width, height);

  const dateFontSize = Math.round(minDim * 0.042); // ~45px on 1080
  const timeFontSize = Math.round(minDim * 0.122); // ~132px on 1080
  const dateTracking = Math.round(dateFontSize * 0.16);
  const timeTracking = Math.round(timeFontSize * 0.045);

  const dateY = cy - timeFontSize * 0.54;
  const timeY = cy + timeFontSize * 0.18;

  // Compute displayed date & time strings + animation parameters
  let dateStr = currTs !== null ? formatOverlayDate(currTs) : '----.--.--';
  let timeStr = currTs !== null ? formatOverlayTime(currTs) : '--:--';
  let prevDateStr = dateStr;
  let prevTimeStr = timeStr;
  let opacity = 1;
  let yShift = 0;
  let rollVelocity = 0;

  if (transitionStyle === 'fade') {
    const fadeWindow = 0.42;
    if (localTime < fadeWindow) {
      const p = easeOutCubic(localTime / fadeWindow);
      opacity = 0.22 + 0.78 * p;
      yShift = (1 - p) * (minDim * 0.014);
    }
  } else {
    // Count-Up rolling animation from previous timestamp to current timestamp
    const countWindow = 0.62;
    if (currTs !== null && localTime < countWindow) {
      const fromTs =
        prevClip && prevClip.capturedAt !== null
          ? prevClip.capturedAt
          : currTs - 45 * 60 * 1000; // First clip rolls up 45 min smoothly
      const rawP = clamp(localTime / countWindow, 0, 1);
      const eased = easeOutExpo(rawP);
      const interpTs = Math.round(fromTs + (currTs - fromTs) * eased);

      // Compute a slightly earlier step for subtle digit-change rolling detection
      const prevStepP = easeOutExpo(Math.max(0, rawP - 0.05));
      const prevStepTs = Math.round(fromTs + (currTs - fromTs) * prevStepP);

      dateStr = formatOverlayDate(interpTs);
      timeStr = formatOverlayTime(interpTs);
      prevDateStr = formatOverlayDate(prevStepTs);
      prevTimeStr = formatOverlayTime(prevStepTs);

      // Velocity peaks early and settles to 0
      rollVelocity = Math.pow(1 - rawP, 1.8) * 0.75;
    }
  }

  ctx.save();
  ctx.globalAlpha = clamp(opacity, 0, 1);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.48)';
  ctx.shadowBlur = Math.round(minDim * 0.022);
  ctx.shadowOffsetY = Math.round(minDim * 0.004);

  // Date: YYYY.MM.DD
  ctx.font = `500 ${dateFontSize}px "Outfit", "Inter", "Pretendard Variable", sans-serif`;
  if (transitionStyle === 'countup' && rollVelocity > 0.02 && dateStr !== prevDateStr) {
    drawRollingTimeText(ctx, dateStr, prevDateStr, cx, dateY + yShift, dateFontSize, dateTracking, rollVelocity * 0.6);
  } else {
    drawTrackedCenteredText(ctx, dateStr, cx, dateY + yShift, dateTracking);
  }

  // Time: HH:mm
  ctx.font = `600 ${timeFontSize}px "Outfit", "Inter", "Pretendard Variable", sans-serif`;
  if (transitionStyle === 'countup' && rollVelocity > 0.02) {
    drawRollingTimeText(ctx, timeStr, prevTimeStr, cx, timeY + yShift, timeFontSize, timeTracking, rollVelocity);
  } else {
    drawTrackedCenteredText(ctx, timeStr, cx, timeY + yShift, timeTracking);
  }

  ctx.restore();
}

/** Draw clean vector map pin icon centered at (x, y) */
function drawMapPinIcon(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number): void {
  ctx.save();
  ctx.translate(cx, cy);
  const s = size / 24;
  ctx.scale(s, s);
  ctx.translate(-12, -12);

  // Outer pin teardrop
  ctx.beginPath();
  ctx.moveTo(12, 2);
  ctx.bezierCurveTo(7.58, 2, 4, 5.58, 4, 10);
  ctx.bezierCurveTo(4, 15.25, 12, 22, 12, 22);
  ctx.bezierCurveTo(12, 22, 20, 15.25, 20, 10);
  ctx.bezierCurveTo(20, 5.58, 16.42, 2, 12, 2);
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  // Inner circle cutout
  ctx.beginPath();
  ctx.arc(12, 9.8, 3.1, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(18, 18, 22, 0.85)';
  ctx.fill();

  ctx.restore();
}

/**
 * Draw Bottom-Right Location Overlay with Map Pin icon.
 * Sized to match the center date (YYYY.MM.DD) typography and dynamically fitted
 * inside safe video margins across 9:16, 1:1, and 16:9 so it is never clipped.
 */
function drawBottomRightLocation(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  currentClip: MediaClip,
  prevClip: MediaClip | null,
  localTime: number,
  aspectRatio: TimelineSettings['aspectRatio']
): void {
  const locationText = currentClip.location.trim();
  if (!locationText) return;

  const minDim = Math.min(width, height);
  // Match date text size (~45px on 1080p)
  let fontSize = Math.round(minDim * 0.042);

  // Generous safe margins inside video dimensions (above mobile/Reels bottom UI)
  const padRight = Math.round(width * 0.06);
  const padBottom =
    aspectRatio === '9:16'
      ? Math.round(height * 0.115)
      : aspectRatio === '1:1'
        ? Math.round(height * 0.085)
        : Math.round(height * 0.09);

  const maxPillW = Math.round(width * 0.84);
  const sameAsPrev = prevClip && prevClip.location.trim() === locationText;
  const fadeAlpha =
    !prevClip || sameAsPrev ? 1 : 0.35 + 0.65 * easeOutCubic(localTime / 0.32);

  ctx.save();
  ctx.globalAlpha = clamp(fadeAlpha, 0, 1);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Auto-fit fontSize if location text is unusually long so it never overflows
  let pinSize = Math.round(fontSize * 0.94);
  let gap = Math.round(fontSize * 0.34);
  let pillPadX = Math.round(fontSize * 0.62);
  let pillPadY = Math.round(fontSize * 0.38);
  let textWidth = 0;
  let pillW = 0;

  for (let attempt = 0; attempt < 6; attempt++) {
    ctx.font = `600 ${fontSize}px "Pretendard Variable", "Pretendard", "Inter", sans-serif`;
    pinSize = Math.round(fontSize * 0.94);
    gap = Math.round(fontSize * 0.34);
    pillPadX = Math.round(fontSize * 0.62);
    pillPadY = Math.round(fontSize * 0.38);
    textWidth = ctx.measureText(locationText).width;
    pillW = pillPadX * 2 + pinSize + gap + textWidth;
    if (pillW <= maxPillW || fontSize <= Math.round(minDim * 0.026)) {
      break;
    }
    fontSize = Math.round(fontSize * 0.88);
  }

  const pillH = Math.round(fontSize + pillPadY * 2);
  const pillX = Math.max(Math.round(width * 0.06), width - padRight - pillW);
  const pillY = Math.max(Math.round(height * 0.06), height - padBottom - pillH);
  const radius = pillH / 2;

  // High-contrast frosted pill backdrop for universal readability
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, radius);
  ctx.fillStyle = 'rgba(10, 10, 14, 0.56)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = Math.max(1.5, Math.round(minDim * 0.0018));
  ctx.stroke();

  const contentCy = pillY + pillH / 2;
  const pinCx = pillX + pillPadX + pinSize / 2;
  drawMapPinIcon(ctx, pinCx, contentCy, pinSize);

  ctx.fillStyle = '#FFFFFF';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 10;
  ctx.fillText(locationText, pillX + pillPadX + pinSize + gap, contentCy + 1);

  ctx.restore();
}

/**
 * Compute exact crossfade duration for a clip segment (shared by renderer & smart keyframe encoder).
 */
export function getClipCrossfadeDuration(
  seg: ClipSegment,
  transitionStyle: TimelineSettings['transitionStyle']
): number {
  return transitionStyle === 'fade'
    ? Math.min(0.36, seg.duration * 0.3)
    : Math.min(0.16, seg.duration * 0.15);
}

/**
 * Find the active segment at `timeSec` and render the exact frame to the target 2D canvas.
 * Shared identically by live PreviewStage and offline MP4 Export (WebCodecs & FFmpeg).
 */
export function renderTimelineFrame(
  ctx: CanvasRenderingContext2D,
  segments: ClipSegment[],
  settings: TimelineSettings,
  timeSec: number,
  mediaOverrideMap?: ReadonlyMap<string, CanvasImageSource>
): ClipSegment | null {
  const spec = ASPECT_RATIO_SPECS[settings.aspectRatio];
  const width = ctx.canvas.width || spec.width;
  const height = ctx.canvas.height || spec.height;

  ctx.save();
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, width, height);

  if (segments.length === 0) {
    ctx.restore();
    return null;
  }

  const totalDuration = segments[segments.length - 1].endTime;
  const clampedTime = clamp(timeSec, 0, Math.max(totalDuration - 0.0001, 0));

  let activeIdx = segments.length - 1;
  for (let i = 0; i < segments.length; i++) {
    if (clampedTime >= segments[i].startTime && clampedTime < segments[i].endTime) {
      activeIdx = i;
      break;
    }
  }

  const seg = segments[activeIdx];
  const prevSeg = activeIdx > 0 ? segments[activeIdx - 1] : null;
  const localTime = clampedTime - seg.startTime;
  const progress = seg.duration > 0 ? clamp(localTime / seg.duration, 0, 1) : 0;

  // Subtle Ken Burns zoom on photos (1.0 -> 1.055); keep videos at 1.0
  const currZoom = seg.clip.kind === 'photo' ? 1.0 + progress * 0.055 : 1.0;

  // Smooth crossfade between consecutive clips
  const crossfadeSec = getClipCrossfadeDuration(seg, settings.transitionStyle);

  if (prevSeg && localTime < crossfadeSec) {
    const blend = easeOutCubic(localTime / crossfadeSec);
    const prevZoom = prevSeg.clip.kind === 'photo' ? 1.055 : 1.0;
    drawCoverMedia(
      ctx,
      prevSeg.clip,
      width,
      height,
      prevZoom,
      1,
      mediaOverrideMap?.get(prevSeg.clip.id)
    );
    drawCoverMedia(
      ctx,
      seg.clip,
      width,
      height,
      currZoom,
      blend,
      mediaOverrideMap?.get(seg.clip.id)
    );
  } else {
    drawCoverMedia(
      ctx,
      seg.clip,
      width,
      height,
      currZoom,
      1,
      mediaOverrideMap?.get(seg.clip.id)
    );
  }

  // Editorial vignette / contrast scrim
  drawEditorialScrim(ctx, width, height);

  // Center Overlay: YYYY.MM.DD & HH:mm
  drawCenterDateTimeOverlay(
    ctx,
    width,
    height,
    seg.clip,
    prevSeg?.clip ?? null,
    localTime,
    settings.transitionStyle
  );

  // Bottom-Right Overlay: Pin + Location
  drawBottomRightLocation(
    ctx,
    width,
    height,
    seg.clip,
    prevSeg?.clip ?? null,
    localTime,
    settings.aspectRatio
  );

  ctx.restore();
  return seg;
}
