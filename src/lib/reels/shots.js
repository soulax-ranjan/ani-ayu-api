// Shot presets. Each shot = one AI still (scene) + one short motion clip.
// Edit prompts here to change the look of every reel.

export const GARMENT_LOCK =
  'Keep the garment EXACTLY identical to the reference: same colour, print, pattern, logo, embroidery, ' +
  'buttons, collar, fabric texture and proportions. Do not redesign it. No person, no model, no mannequin, ' +
  'no text, no watermark. Photorealistic e-commerce product photography, sharp focus on the fabric, ' +
  'vertical 9:16 composition with the garment centred and fully visible.';

export const STYLES = {
  minimal: {
    label: 'Minimal studio',
    wall: 'a seamless warm off-white studio wall',
    table: 'a pale oak tabletop',
    light: 'soft diffused daylight from a large window, gentle natural shadows',
  },
  boutique: {
    label: 'Warm boutique',
    wall: 'a textured beige limewash plaster wall with a thin brass clothing rail',
    table: 'a light travertine stone table with a small ceramic vase and dried pampas grass at the edge',
    light: 'warm golden-hour sunlight with soft leaf shadows',
  },
  luxury: {
    label: 'Luxury dark',
    wall: 'a deep charcoal wall with a polished black metal rail',
    table: 'a dark walnut table',
    light: 'moody directional spotlight, rich contrast, premium fashion-brand look',
  },
};

export const SHOTS = {
  hanging_front: {
    label: 'Hanging – front',
    scene: (s) =>
      `The garment hanging neatly on a natural wooden hanger in front of ${s.wall}, seen straight from the front. ${s.light}.`,
    motion:
      'The garment sways very gently on the hanger, the fabric ripples subtly as if from a soft breeze. Camera static with a very slow push-in. Calm, smooth, no cuts.',
  },
  hanging_angle: {
    label: 'Hanging – 3/4 angle',
    scene: (s) =>
      `The garment on a wooden hanger in front of ${s.wall}, photographed from a three-quarter side angle showing depth and drape. ${s.light}.`,
    motion:
      'Slow, smooth camera arc around the hanging garment, the fabric swings slightly. Gentle and elegant, no cuts.',
  },
  tabletop_flatlay: {
    label: 'Tabletop – flat lay (top-down)',
    scene: (s) =>
      `A neat top-down flat lay of the garment laid out on ${s.table}, shot from directly overhead. ${s.light}.`,
    motion:
      'Slow overhead camera rotation and gentle zoom-in on the flat-laid garment. Light shifts softly. Smooth, calm, no cuts.',
  },
  tabletop_folded: {
    label: 'Tabletop – folded, 45°',
    scene: (s) =>
      `The garment neatly folded and stacked on ${s.table}, photographed from a 45 degree angle. ${s.light}.`,
    motion:
      'Slow lateral dolly past the folded garment with shallow depth of field. Smooth and calm, no cuts.',
  },
  detail_closeup: {
    label: 'Detail close-up',
    scene: (s) =>
      `A macro close-up of the garment's fabric texture, stitching and key detail (collar, print or buttons), resting on ${s.table}. ${s.light}.`,
    motion:
      'Very slow pan across the fabric detail, subtle focus pull. Smooth, no cuts.',
  },
};

export const DEFAULT_SHOTS = ['hanging_front', 'tabletop_flatlay', 'hanging_angle'];

export const ENHANCE_PROMPT =
  'Retouch this apparel product photo for e-commerce: remove lint, dust, creases and wrinkles, ' +
  'correct white balance to true-to-life colours, increase clarity of fabric texture, even soft studio lighting, ' +
  'pure white background. ' + GARMENT_LOCK.replace('vertical 9:16 composition', 'composition');

export const VIDEO_NEGATIVE =
  'person, hands, model, mannequin, text, watermark, garment changing shape, colour shift, morphing, distortion, flicker, fast motion, blur';
