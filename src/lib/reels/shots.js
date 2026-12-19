// Prompts for the reel generator. The admin uploads finished product photos; the video
// model only adds motion, so these prompts are about movement, not about the scene.
// Edit them here to change the feel of every reel.

// The motion must be clearly visible: an earlier "very slow, subtle" prompt gave clips that looked
// like stills, and the reel only shows a few seconds of each.
export const MOTION_PROMPT =
  'Elegant fashion product video with clearly visible, natural motion. A soft breeze blows through the ' +
  'scene: the garment sways gently on its hanger and loose fabric, scarf or dupatta flutters and ripples. ' +
  'The camera glides smoothly forward and slightly to the side. Keep the product, its colours, print, ' +
  'embroidery and shape exactly as in the photo. Smooth, continuous, no cuts.';

export const VIDEO_NEGATIVE =
  'person appearing, hands, text, watermark, product changing shape, colour shift, morphing, distortion, ' +
  'flicker, static image, frozen frame, jerky motion, camera shake, blur';

export const MIN_IMAGES = 2;
export const MAX_IMAGES = 5;
