// Stitches the shot clips into one 1080x1920 Instagram reel of exactly REEL_SECONDS,
// with crossfades, optional logo watermark and optional background music.
import { runFfmpeg, probeDuration, X264_LOW_MEMORY } from './ffmpeg.js';

const POSITIONS = {
  // Instagram covers the bottom ~20% and the right-edge buttons, so default to top-right.
  'top-right': 'W-w-60:150',
  'top-left': '60:150',
  'bottom-left': '60:H-h-420',
  center: '(W-w)/2:(H-h)/2',
};

export async function assembleReel({ clips, out, logo, music, logoPosition = 'top-right', logoScale = 0.2 }) {
  const total = Number(process.env.REEL_SECONDS || 15);
  const fade = Number(process.env.CROSSFADE_SECONDS || 0.5);
  const n = clips.length;
  // Each shot's on-screen length, so that n shots minus overlaps = total exactly.
  const per = (total + (n - 1) * fade) / n;

  const args = [];
  const filters = [];

  for (let i = 0; i < n; i++) {
    const dur = await probeDuration(clips[i]);
    // Stretch slightly (slow-mo) if the AI clip is shorter than needed: 5s -> 5.33s is invisible.
    const stretch = dur < per ? per / dur : 1;
    // One decoder thread per clip: all clips are open at once for the crossfades.
    args.push('-threads', '1', '-i', clips[i]);
    filters.push(
      `[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,` +
        `setpts=${stretch.toFixed(4)}*(PTS-STARTPTS),trim=duration=${per.toFixed(3)},` +
        `setpts=PTS-STARTPTS,fps=30,settb=AVTB,setsar=1,format=yuv420p[v${i}]`
    );
  }

  let last = 'v0';
  for (let i = 1; i < n; i++) {
    const offset = (i * (per - fade)).toFixed(3);
    filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${fade}:offset=${offset}[x${i}]`);
    last = `x${i}`;
  }
  // Gentle fade in from black / out to black.
  filters.push(`[${last}]fade=t=in:st=0:d=0.3,fade=t=out:st=${(total - 0.6).toFixed(2)}:d=0.6[base]`);
  last = 'base';

  let idx = n;
  if (logo) {
    args.push('-i', logo);
    const w = Math.round(1080 * logoScale);
    filters.push(`[${idx}:v]scale=${w}:-1,format=rgba,colorchannelmixer=aa=0.9[lg]`);
    filters.push(`[${last}][lg]overlay=${POSITIONS[logoPosition] || POSITIONS['top-right']}:format=auto[vl]`);
    last = 'vl';
    idx++;
  }

  const map = ['-map', `[${last}]`];
  if (music) {
    args.push('-stream_loop', '-1', '-i', music);
    filters.push(
      `[${idx}:a]atrim=0:${total},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.8,` +
        `afade=t=out:st=${total - 1.5}:d=1.5,volume=0.9[a]`
    );
    map.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '2');
  }

  await runFfmpeg([
    ...args,
    '-filter_complex', filters.join(';'),
    ...map,
    '-t', String(total),
    '-r', '30',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-profile:v', 'high',
    ...X264_LOW_MEMORY,
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    out,
  ]);
  return out;
}
