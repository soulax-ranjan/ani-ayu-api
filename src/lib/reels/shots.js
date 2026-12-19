// Prompts for the reel generator. The admin uploads finished product photos; the video
// model only adds motion, so these prompts are about movement, not about the scene.
// Edit them here to change the feel of every reel.

export const MOTION_PROMPT =
  'Subtle, smooth product video. The camera pushes in very slowly with a gentle drift; fabric moves ' +
  'softly as if from a light breeze. Keep the product, its colours, print and shape exactly as in the ' +
  'photo. Calm, elegant, no cuts.';

export const VIDEO_NEGATIVE =
  'person appearing, hands, text, watermark, product changing shape, colour shift, morphing, distortion, flicker, fast motion, blur';

export const MIN_IMAGES = 2;
export const MAX_IMAGES = 5;
