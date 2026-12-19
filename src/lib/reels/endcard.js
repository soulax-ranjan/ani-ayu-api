// The "Shop now" end card: a short animated clip that closes the reel, in an editorial style.
// The reel's last frame stays recognisable under a deep, warm fade; on it, one after another, fade
// in and drift up: the logo in ivory, a fine gold line, the website in serif italic and an
// underlined, letter-spaced "SHOP NOW". Layers are drawn with sharp (text as vector shapes via
// opentype.js, so the bundled fonts are used exactly) and animated with ffmpeg. No AI, no cost.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import opentype from 'opentype.js';
import { runFfmpeg, X264_LOW_MEMORY } from './ffmpeg.js';

const FONT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'assets', 'fonts');
let fonts;
const loadFonts = () =>
  (fonts ??= {
    sans: opentype.loadSync(path.join(FONT_DIR, 'Poppins-SemiBold.ttf')),
    serifItalic: opentype.loadSync(path.join(FONT_DIR, 'CormorantGaramond-MediumItalic.ttf')),
  });

const hex = (v, fallback) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : fallback);

export const END_CARD_DEFAULTS = {
  website: () => process.env.REELS_SHOP_WEBSITE || 'aniayu.in',
  label: 'Shop now',
  seconds: () => Math.min(4, Math.max(1.5, Number(process.env.REELS_END_CARD_SECONDS) || 2.5)),
  // The deep tone faded over the last frame, and the gold of the fine line.
  color: () => hex(process.env.REELS_END_CARD_COLOR, '#140e0a'),
  accent: () => hex(process.env.REELS_END_CARD_ACCENT, '#c9a46a'),
};
export const MAX_WEBSITE_CHARS = 40;
export const MAX_LABEL_CHARS = 20;

const W = 1080;
const H = 1920;
const IVORY = '#f8f2ea';
const CX = W / 2;
// Vertical layout (px of the 1080x1920 frame). Everything sits above y≈1540: Instagram covers the bottom ~20%.
const LOGO_BOTTOM = 960;
const LINE_Y = 1085;
const SITE_BASELINE = 1205;
const CTA_BASELINE = 1330;
// When each element starts to appear (s into the card), how long it takes, and how far it drifts up (px).
const REVEAL = { logo: 0.15, line: 0.45, site: 0.6, cta: 0.85 };
const FADE = 0.6;
const DRIFT = 18;

const svg = (body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${body}</svg>`);

/** Text as an SVG path centred on CX; letter spacing in em; set smaller until it fits maxWidth. */
function centredText(font, text, { baseline, size, spacing = 0, maxWidth, fill }) {
  const width = (s) => font.getAdvanceWidth(text, s, { letterSpacing: spacing }) - spacing * s; // no trailing space
  let s = size;
  while (s > 18 && width(s) > maxWidth) s -= 2;
  const w = width(s);
  return { svg: `<path d="${font.getPath(text, CX - w / 2, baseline, s, { letterSpacing: spacing }).toPathData(2)}" fill="${fill}"/>`, width: w };
}

/** The logo, trimmed of empty margins, fitted in maxW x maxH and recoloured in one flat colour. */
async function solidLogo(file, maxW, maxH, colour) {
  const trimmed = await sharp(file).rotate().trim().png().toBuffer().catch(() => sharp(file).rotate().png().toBuffer());
  const fitted = await sharp(trimmed).resize(maxW, maxH, { fit: 'inside' }).png().toBuffer();
  const { width, height } = await sharp(fitted).metadata();
  const img = await sharp({ create: { width, height, channels: 4, background: colour } })
    .composite([{ input: fitted, blend: 'dest-in' }])
    .png()
    .toBuffer();
  return { img, width, height };
}

const blank = () => sharp({ create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } });

/**
 * Renders the end card as an MP4 clip of `seconds` (outMp4) and its final frame as a still (outPng).
 * background: the reel's last frame (optional; without it the card is the plain tone).
 * logo: optional image file. website/label: plain text, already cleaned by the route.
 */
export async function makeEndCard({ background, logo, website, label, seconds, outMp4, outPng, workDir }) {
  const { sans, serifItalic } = loadFonts();
  const tone = END_CARD_DEFAULTS.color();
  const gold = END_CARD_DEFAULTS.accent();
  const file = (name) => path.join(workDir, `endcard_${name}.png`);

  // Background: the last frame, lightly blurred, under a fade that deepens towards the text.
  const shade = svg(`<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${tone}" stop-opacity="${background ? 0.15 : 1}"/>
      <stop offset="0.35" stop-color="${tone}" stop-opacity="${background ? 0.55 : 1}"/>
      <stop offset="0.75" stop-color="${tone}" stop-opacity="${background ? 0.72 : 1}"/>
      <stop offset="1" stop-color="${tone}" stop-opacity="${background ? 0.85 : 1}"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>`);
  await (background ? sharp(background).resize(W, H, { fit: 'cover' }).blur(5).composite([{ input: shade }]) : sharp(shade))
    .flatten({ background: tone }).png().toFile(file('base'));

  // Foreground layers, one per element, so each can be revealed on its own.
  const layers = [];
  if (logo) {
    const lg = await solidLogo(logo, 640, 230, IVORY);
    await blank().composite([{ input: lg.img, left: Math.round(CX - lg.width / 2), top: LOGO_BOTTOM - lg.height }]).png().toFile(file('logo'));
    layers.push({ png: file('logo'), at: REVEAL.logo });
  }
  // Without a logo, the website takes the logo's place, larger.
  const site = logo
    ? centredText(serifItalic, website, { baseline: SITE_BASELINE, size: 78, maxWidth: W - 200, fill: IVORY })
    : centredText(serifItalic, website, { baseline: LOGO_BOTTOM - 30, size: 104, maxWidth: W - 160, fill: IVORY });
  await sharp(svg(`<line x1="${CX - 70}" y1="${LINE_Y}" x2="${CX + 70}" y2="${LINE_Y}" stroke="${gold}" stroke-width="2"/>`)).png().toFile(file('line'));
  layers.push({ png: file('line'), at: REVEAL.line });
  await sharp(svg(site.svg)).png().toFile(file('site'));
  layers.push({ png: file('site'), at: logo ? REVEAL.site : REVEAL.logo });
  const ctaBaseline = logo ? CTA_BASELINE : SITE_BASELINE;
  const cta = centredText(sans, label.toUpperCase(), { baseline: ctaBaseline, size: 28, spacing: 0.45, maxWidth: W - 240, fill: IVORY });
  await sharp(svg(`${cta.svg}<line x1="${CX - cta.width / 2}" y1="${ctaBaseline + 26}" x2="${CX + cta.width / 2}" y2="${ctaBaseline + 26}" stroke="${IVORY}" stroke-width="1.5" opacity="0.8"/>`))
    .png().toFile(file('cta'));
  layers.push({ png: file('cta'), at: REVEAL.cta });

  // Still of the finished card (shown in the admin portal).
  await sharp(file('base')).composite(layers.map((l) => ({ input: l.png }))).png().toFile(outPng);

  // The clip: each layer fades in and eases up into place, one after another.
  const secs = seconds.toFixed(3);
  const inputs = ['-threads', '1', '-framerate', '30', '-loop', '1', '-t', secs, '-i', file('base')];
  const filters = [];
  let last = '0:v';
  layers.forEach((l, i) => {
    inputs.push('-threads', '1', '-framerate', '30', '-loop', '1', '-t', secs, '-i', l.png);
    const k = i + 1;
    filters.push(`[${k}:v]format=rgba,fade=t=in:st=${l.at}:d=${FADE}:alpha=1[l${k}]`);
    // Ease-out drift: DRIFT px below its place at the start of the reveal, in place FADE+0.2 s later.
    const y = `${DRIFT}*pow(max(0\\,1-(t-${l.at})/${FADE + 0.2})\\,2)`;
    filters.push(`[${last}][l${k}]overlay=x=0:y='${y}':eval=frame:format=auto[o${k}]`);
    last = `o${k}`;
  });
  filters.push(`[${last}]format=yuv420p[out]`);
  await runFfmpeg([
    ...inputs,
    '-filter_complex', filters.join(';'),
    '-map', '[out]', '-t', secs, '-r', '30',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', ...X264_LOW_MEMORY, outMp4,
  ]);
  return outMp4;
}
