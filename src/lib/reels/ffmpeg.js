import { spawn } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';

// Prefer a system ffmpeg if FFMPEG_PATH is set, otherwise the bundled binary.
export const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic || 'ffmpeg';

// The API server is small (1 GB RAM), so keep ffmpeg to one thread: each extra thread
// holds its own frames in memory, and a 1080p reel with all threads ran the box out of RAM.
const LOW_MEMORY = ['-filter_threads', '1', '-filter_complex_threads', '1'];
// Encoder settings for libx264 outputs: one thread, short lookahead.
export const X264_LOW_MEMORY = ['-threads', '1', '-x264-params', 'rc-lookahead=10'];

// ffmpeg prints the reason for a failure first and its summaries ("Failed to configure…",
// "Error reinitializing filters!") after it, so look for a specific reason before a summary.
const REASON = /do not match|cannot allocate|out of memory|needs to be|must be|invalid|no such|not found|unable|cannot/i;
const SUMMARY = /error|failed/i;

function failureReason(stderr, code, signal) {
  if (signal) return `ffmpeg was stopped by ${signal}${signal === 'SIGKILL' ? ' (most likely the server ran out of memory)' : ''}`;
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  return `ffmpeg failed: ${lines.find((l) => REASON.test(l)) || lines.find((l) => SUMMARY.test(l)) || `exit code ${code}`}`;
}

// The error's first line is the reason; the lines after it are the end of ffmpeg's output.
export function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-y', ...LOW_MEMORY, ...args]);
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code, signal) =>
      code === 0 ? resolve(err) : reject(new Error(`${failureReason(err, code, signal)}\n${err.slice(-2000)}`))
    );
  });
}

let version;
/** The ffmpeg build in use, e.g. "6.1.1", for the job log. */
export function ffmpegVersion() {
  return (version ??= new Promise((resolve) => {
    const p = spawn(FFMPEG, ['-version']);
    let out = '';
    p.stdout.on('data', (d) => (out += d.toString()));
    p.on('error', () => resolve('unknown'));
    p.on('close', () => resolve(out.match(/ffmpeg version (\S+)/)?.[1] || 'unknown'));
  }));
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
