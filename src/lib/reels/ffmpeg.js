import { spawn } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';

// Prefer a system ffmpeg if FFMPEG_PATH is set, otherwise the bundled binary.
export const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg';

// The API server is small (1 GB RAM), so keep ffmpeg to one thread: each extra thread
// holds its own frames in memory, and a 1080p reel with all threads ran the box out of RAM.
const LOW_MEMORY = ['-filter_threads', '1', '-filter_complex_threads', '1'];
// Encoder settings for libx264 outputs: one thread, short lookahead.
export const X264_LOW_MEMORY = ['-threads', '1', '-x264-params', 'rc-lookahead=10'];

export function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-y', ...LOW_MEMORY, ...args]);
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) =>
      code === 0
        ? resolve(err)
        : reject(
            new Error(
              `ffmpeg failed: ${err.split('\n').find((l) => /error|invalid|failed/i.test(l))?.trim() || code}\n${err.slice(-2000)}`
            )
          )
    );
  });
}

// Duration in seconds, parsed from ffmpeg's own probe output (no ffprobe needed).
export async function probeDuration(file) {
  const out = await new Promise((resolve) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-i', file]);
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('close', () => resolve(err));
  });
  const m = out.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  if (!m) throw new Error(`Could not read duration of ${file}`);
  return +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]);
}
