/**
 * On-demand FFmpeg.wasm video transcoder for incompatible video formats
 * (e.g., iPhone .MOV / QuickTime HEVC H.265 / 10-bit HDR clips that Chrome/Firefox
 * cannot decode natively in <video>).
 *
 * For long videos (>3.5s), uses fast input seeking (-ss before -i) to transcode ONLY
 * a 3-second highlight window into an H.264 yuv420p MP4 so even large 4K .MOV files
 * convert quickly without exhausting browser memory.
 */

export interface TranscodeResult {
  blob: Blob;
  clipStartTime: number;
  isAutoHighlight: boolean;
  sourceDuration?: number;
}

const MAX_WASM_FILE_BYTES = 260 * 1024 * 1024; // 260 MB safety guard for WASM MEMFS

export async function transcodeVideoToH264Mp4(
  inputBlob: Blob,
  filename: string,
  options?: {
    durationHint?: number;
    highlightDuration?: number;
    onProgress?: (status: string) => void;
  }
): Promise<TranscodeResult> {
  const { durationHint, highlightDuration = 3.0, onProgress } = options ?? {};

  if (inputBlob.size > MAX_WASM_FILE_BYTES) {
    throw new Error(
      `동영상 용량(${Math.round(inputBlob.size / (1024 * 1024))}MB)이 브라우저 변환 한도(260MB)를 초과합니다.`
    );
  }

  onProgress?.(`.MOV/HEVC 호환 변환 엔진 로딩 중: ${filename}`);

  const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
    import('@ffmpeg/ffmpeg'),
    import('@ffmpeg/util'),
  ]);

  const ffmpeg = new FFmpeg();
  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm';

  try {
    await ffmpeg.load({
      coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
    });

    const extMatch = filename.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'mov';
    const inputName = `input.${ext}`;

    onProgress?.(`동영상 읽는 중 (${(inputBlob.size / (1024 * 1024)).toFixed(1)}MB): ${filename}`);
    const inputBytes = new Uint8Array(await inputBlob.arrayBuffer());
    await ffmpeg.writeFile(inputName, inputBytes);

    // If duration is known and longer than 3.5s, extract a 3s highlight at ~30% mark using fast seek
    const isLong = Boolean(durationHint && durationHint > 3.5);
    const seekStart = isLong && durationHint
      ? Number(Math.max(0, (durationHint - highlightDuration) * 0.3).toFixed(2))
      : 0;

    ffmpeg.on('progress', ({ progress }) => {
      const pct = Math.max(0, Math.min(99, Math.round(progress * 100)));
      onProgress?.(
        isLong
          ? `.MOV 하이라이트 3초 구간 변환 중 (${pct}%): ${filename}`
          : `.MOV → MP4 호환 변환 중 (${pct}%): ${filename}`
      );
    });

    const args: string[] = [];
    if (isLong && seekStart > 0) {
      args.push('-ss', String(seekStart));
    }
    args.push('-i', inputName);

    // Cap transcoded slice to 3.2s for long videos (or 6s max when duration unknown so huge files stay fast)
    if (isLong) {
      args.push('-t', String(highlightDuration + 0.15));
    } else if (!durationHint) {
      args.push('-t', '6');
    }

    args.push(
      '-vf',
      "scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-an', // Timeline uses BGM audio; omitting source audio avoids QuickTime/PCM audio mux errors
      '-movflags',
      '+faststart',
      'converted.mp4'
    );

    const exitCode = await ffmpeg.exec(args);
    if (exitCode !== 0) {
      throw new Error(`FFmpeg 동영상 변환 실패 (exit code ${exitCode})`);
    }

    const outData = await ffmpeg.readFile('converted.mp4');
    const mp4Bytes =
      outData instanceof Uint8Array
        ? new Uint8Array(outData)
        : new TextEncoder().encode(outData);

    if (mp4Bytes.byteLength < 1024) {
      throw new Error('변환된 MP4 영상 데이터가 비어 있습니다.');
    }

    return {
      blob: new Blob([mp4Bytes], { type: 'video/mp4' }),
      clipStartTime: 0, // Already trimmed to the highlight slice
      isAutoHighlight: isLong,
      sourceDuration: durationHint,
    };
  } finally {
    ffmpeg.terminate();
  }
}
