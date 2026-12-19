// AI calls for the reel generator. Real mode uses fal.ai; mock mode uses ffmpeg only,
// so the whole flow can be tested without an API key or any cost.
// The admin uploads the photos, so the only paid AI step is turning a photo into a motion clip.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fal } from '@fal-ai/client';
import { runFfmpeg, X264_LOW_MEMORY } from './ffmpeg.js';
import { MOTION_PROMPT, VIDEO_NEGATIVE } from './shots.js';

export const isMock = () => process.env.REELS_MOCK === '1' || !process.env.FAL_KEY;

const videoModel = () => process.env.MODEL_VIDEO || 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video';

// Configured on first use: route modules are imported before server.js runs dotenv.config().
let falReady = false;
function ensureFal() {
  if (!falReady) {
    fal.config({ credentials: process.env.FAL_KEY });
    falReady = true;
  }
}

// ---------- helpers ----------
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' };

async function uploadFile(file) {
  ensureFal();
  const buf = await fs.readFile(file);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  return fal.storage.upload(new Blob([buf], { type }));
}

async function download(url, dest) {
  if (!url) throw new Error('The AI model returned no output.');
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed ${res.status} for ${url}`);
  await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

async function call(model, input, log) {
  ensureFal();
  const t = Date.now();
  const r = await fal.subscribe(model, { input, logs: false });
  log?.(`${model} done in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return r.data;
}

// ---------- 1. fit an uploaded photo to the 9:16 reel frame (free, ffmpeg) ----------
// The whole photo stays visible: it is scaled to fit and placed over a blurred, zoomed copy
// of itself, so landscape or square photos never get their product cropped off.
export async function fitToReel(input, outPng) {
  await runFfmpeg([
    '-i', input,
    '-filter_complex',
    '[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=40:2,eq=brightness=-0.04[bg];' +
      '[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];' +
      '[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1',
    '-frames:v', '1', outPng,
  ]);
  return outPng;
}

// ---------- 2. motion clip ----------
// How many photos get a paid AI video clip; the rest get a free ffmpeg zoom/pan.
// The first photos in the list are the ones animated with AI.
export const aiClipCount = () => Math.max(0, Number(process.env.REELS_AI_CLIPS ?? 1) || 0);
// Price of one AI clip, only used to show an estimate in the admin portal.
export const aiClipCostUsd = () => Number(process.env.REELS_AI_CLIP_COST_USD ?? 0.35) || 0;

// Free motion: a subtle Ken-Burns zoom/pan over the still, 5s at 30fps, made with ffmpeg on this server.
export async function kenBurns(stillPng, outMp4, variant = 0) {
  const moves = [
    "z='min(1+0.0006*on,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'",
    "z='1.08':x='(iw-iw/zoom)*on/150':y='ih/2-(ih/zoom/2)'",
    "z='max(1.09-0.0006*on,1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)+sin(on/18)*6'",
  ];
  await runFfmpeg([
    '-loop', '1', '-i', stillPng,
    '-vf', `scale=2160:3840,zoompan=${moves[variant % moves.length]}:d=150:s=1080x1920:fps=30,format=yuv420p`,
    '-t', '5', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', ...X264_LOW_MEMORY, outMp4,
  ]);
  return outMp4;
}

export async function animate(stillPng, outMp4, log, variant = 0) {
  if (isMock()) return kenBurns(stillPng, outMp4, variant);
  const url = await uploadFile(stillPng);
  const d = await call(
    videoModel(),
    {
      prompt: MOTION_PROMPT,
      image_url: url,
      duration: '5',
      negative_prompt: VIDEO_NEGATIVE,
      cfg_scale: 0.5,
    },
    log
  );
  return download(d?.video?.url, outMp4);
}
