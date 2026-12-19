// Stitches the shot clips into one 1080x1920 Instagram reel of exactly reelSeconds(),
// with crossfades, optional logo watermark and optional background music.
import { runFfmpeg, probeDuration, X264_LOW_MEMORY } from './ffmpeg.js';

const POSITIONS = {
  // Instagram covers the bottom ~20% and the right-edge buttons, so default to top-right.
  'top-right': 'W-w-60:150',
  'top-left': '60:150',
  'bottom-left': '60:H-h-420',
  center: '(W-w)/2:(H-h)/2',
};

// Length of every reel in seconds. Set REEL_SECONDS to change it.
export const reelSeconds = () => Number(process.env.REEL_SECONDS) || 11;

// endCard: optional { make(lastFramePng) -> mp4 path, seconds }, a clip shown as the last segment
// (the "Shop now" card). make() gets the last frame the viewer sees of the final clip, so the card
// can be built on top of it. The reel stays reelSeconds() long; with an end card the clips are shorter.
// An AI clip gets this much more screen time than a zoom/pan photo, so its motion has room to show.
const AI_SLOT_WEIGHT = 1.6;
// An AI clip is played whole, sped up to fit its slot, but never faster than this (beyond it, it is cut).
const AI_MAX_SPEED = 2;

// isAi: optional booleans, one per clip; true marks a paid AI motion clip.
export async function assembleReel({ clips, isAi = [], out, logo, music, logoPosition = 'top-right', logoScale = 0.2, endCard }) {
  const total = reelSeconds();
  const fade = Number(process.env.CROSSFADE_SECONDS || 0.5);
  const n = clips.length;
  const endSecs = endCard ? endCard.seconds : 0;
  // Total on-screen time of all shots, so that all segments minus their crossfade overlaps = total exactly,
  // split by weight: AI clips get a longer slot than zoom/pan photos.
  const shotsTotal = endCard ? total - endSecs + n * fade : total + (n - 1) * fade;
  const weights = clips.map((_, i) => (isAi[i] ? AI_SLOT_WEIGHT : 1));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const slots = weights.map((w) => (shotsTotal * w) / weightSum);

  const args = [];
  const filters = [];
  let endCardClip;

  for (let i = 0; i < n; i++) {
    const dur = await probeDuration(clips[i]);
    const slot = slots[i];
    // setpts multiplier (output time = stretch x source time). An AI clip is fitted to its slot whole, so
    // its full motion is seen (5s in a ~3.7s slot plays ~1.4x). Other clips only stretch (slow-mo) when
    // shorter than the slot: 5s -> 5.33s is invisible.
    const stretch = isAi[i] ? Math.max(slot / dur, 1 / AI_MAX_SPEED) : dur < slot ? slot / dur : 1;
    if (endCard && i === n - 1) {
      // The frame on screen when this clip is cut: the source time at the end of its slot, or its end.
      const at = Math.max(0, Math.min(slot / stretch, dur) - 0.05);
      const lastFrame = out.replace(/\.mp4$/, '') + '_last_frame.png';
      await runFfmpeg(['-ss', at.toFixed(3), '-i', clips[i], '-frames:v', '1',
        '-vf', 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920', lastFrame]);
      endCardClip = await endCard.make(lastFrame);
    }
    // One decoder thread per clip: all clips are open at once for the crossfades.
    args.push('-threads', '1', '-i', clips[i]);
    filters.push(
      `[${i}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,` +
        `setpts=${stretch.toFixed(4)}*(PTS-STARTPTS),trim=duration=${slot.toFixed(3)},` +
        // Keep fps after the last setpts (see the end card below).
        `setpts=PTS-STARTPTS,fps=30,settb=AVTB,setsar=1,format=yuv420p[v${i}]`
    );
  }

  let segments = n;
  if (endCard) {
    args.push('-threads', '1', '-i', endCardClip);
    // fps must come after setpts: from ffmpeg 7.0, setpts marks the frame rate unknown (1/0) and xfade then refuses the input.
    filters.push(`[${n}:v]scale=1080:1920,trim=duration=${endSecs.toFixed(3)},setpts=PTS-STARTPTS,fps=30,settb=AVTB,setsar=1,format=yuv420p[v${n}]`);
    segments = n + 1;
  }

  // Segment i starts when the ones before it have played, less one crossfade each.
  const startOf = (i) => slots.slice(0, i).reduce((a, b) => a + b, 0) - i * fade;
  let last = 'v0';
  for (let i = 1; i < segments; i++) {
    const offset = startOf(i).toFixed(3);
    filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${fade}:offset=${offset}[x${i}]`);
    last = `x${i}`;
  }
  // When the end card starts fading in; the corner logo is hidden from then on (the card has its own).
  const endStart = startOf(n);
  // Gentle fade in from black / out to black. An end card holds to the end instead of fading out.
  filters.push(`[${last}]fade=t=in:st=0:d=0.3${endCard ? '' : `,fade=t=out:st=${(total - 0.6).toFixed(2)}:d=0.6`}[base]`);
  last = 'base';

  let idx = segments;
  if (logo) {
    args.push('-i', logo);
    const w = Math.round(1080 * logoScale);
    filters.push(`[${idx}:v]scale=${w}:-1,format=rgba,colorchannelmixer=aa=0.9[lg]`);
    const enable = endCard ? `:enable='lt(t,${endStart.toFixed(3)})'` : '';
    filters.push(`[${last}][lg]overlay=${POSITIONS[logoPosition] || POSITIONS['top-right']}:format=auto${enable}[vl]`);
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
