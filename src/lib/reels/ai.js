// All AI calls for the reel generator. Real mode uses fal.ai; mock mode uses ffmpeg only,
// so the whole flow can be tested without an API key or any cost.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fal } from '@fal-ai/client';
import { runFfmpeg, X264_LOW_MEMORY } from './ffmpeg.js';
import { ENHANCE_PROMPT, GARMENT_LOCK, VIDEO_NEGATIVE } from './shots.js';

export const isMock = () => process.env.REELS_MOCK === '1' || !process.env.FAL_KEY;

const M = () => ({
  bg: process.env.MODEL_BG_REMOVE || 'fal-ai/bria/background/remove',
  // Regular Nano Banana is ~$0.04/image vs ~$0.15 for nano-banana-pro.
  edit: process.env.MODEL_IMAGE_EDIT || 'fal-ai/nano-banana/edit',
  video: process.env.MODEL_VIDEO || 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video',
});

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

const firstImage = (d) => d?.image?.url || d?.images?.[0]?.url;

// ---------- 1. background removal ----------
export async function removeBackground(input, outPng, log) {
  if (isMock()) {
    // Mock: just normalise to PNG.
    await runFfmpeg(['-i', input, outPng]);
    return outPng;
  }
  const url = await uploadFile(input);
  const d = await call(M().bg, { image_url: url }, log);
  return download(firstImage(d), outPng);
}

// ---------- 2. enhance / retouch ----------
// AI enhance costs one image edit and adds little (the scene step redraws the garment anyway),
// so by default a free ffmpeg retouch is used. Set REELS_AI_ENHANCE=1 to use the AI model.
export const useAiEnhance = () => process.env.REELS_AI_ENHANCE === '1';

export async function enhance(input, outPng, log) {
  if (isMock() || !useAiEnhance()) {
    await runFfmpeg(['-i', input, '-vf', 'eq=contrast=1.06:saturation=1.08,unsharp=5:5:0.8', outPng]);
    return outPng;
  }
  const url = await uploadFile(input);
  const d = await call(M().edit, { prompt: ENHANCE_PROMPT, image_urls: [url], num_images: 1, output_format: 'png' }, log);
  return download(firstImage(d), outPng);
}

// ---------- 3. scene still (tabletop / hanging) ----------
export async function makeScene(garmentPng, scenePrompt, outPng, log, mockColor = '#efe9e1') {
  if (isMock()) {
    // Mock: garment centred on a coloured 1080x1920 backdrop.
    await runFfmpeg([
      '-f', 'lavfi', '-i', `color=c=${mockColor}:s=1080x1920`,
      '-i', garmentPng,
      '-filter_complex', '[1:v]scale=900:1500:force_original_aspect_ratio=decrease[g];[0:v][g]overlay=(W-w)/2:(H-h)/2',
      '-frames:v', '1', outPng,
    ]);
    return outPng;
  }
  const url = await uploadFile(garmentPng);
  const d = await call(
    M().edit,
    {
      prompt: `${scenePrompt} ${GARMENT_LOCK}`,
      image_urls: [url],
      num_images: 1,
      aspect_ratio: '9:16',
      output_format: 'png',
    },
    log
  );
  return download(firstImage(d), outPng);
}

// ---------- 4. motion clip ----------
// How many shots get a paid AI video clip (~$0.35 each); the rest get a free ffmpeg zoom/pan.
// The first shots in the list are the ones animated with AI.
export const aiClipCount = () => Math.max(0, Number(process.env.REELS_AI_CLIPS ?? 1) || 0);

// Free motion: a subtle Ken-Burns zoom/pan over the still, 5s at 30fps, made with ffmpeg on this server.
export async function kenBurns(scenePng, outMp4, variant = 0) {
  const moves = [
    "z='min(1+0.0006*on,1.09)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'",
    "z='1.08':x='(iw-iw/zoom)*on/150':y='ih/2-(ih/zoom/2)'",
    "z='max(1.09-0.0006*on,1)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)+sin(on/18)*6'",
  ];
  await runFfmpeg([
    '-loop', '1', '-i', scenePng,
    '-vf', `scale=2160:3840,zoompan=${moves[variant % moves.length]}:d=150:s=1080x1920:fps=30,format=yuv420p`,
    '-t', '5', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', ...X264_LOW_MEMORY, outMp4,
  ]);
  return outMp4;
}

export async function animate(scenePng, motionPrompt, outMp4, log, variant = 0) {
  if (isMock()) return kenBurns(scenePng, outMp4, variant);
  const url = await uploadFile(scenePng);
  const d = await call(
    M().video,
    {
      prompt: motionPrompt,
      image_url: url,
      duration: '5',
      negative_prompt: VIDEO_NEGATIVE,
      cfg_scale: 0.5,
    },
    log
  );
  return download(d?.video?.url, outMp4);
}
