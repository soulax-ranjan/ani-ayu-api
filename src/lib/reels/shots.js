// Prompts for the reel generator. The admin uploads finished product photos; the video
// model only adds motion, so these prompts are about movement, not about the scene.
// Edit them here to change the feel of every reel.

// Product photos show the garment already on a hanger, and the video's first frame is the photo,
// so the motion is a hand settling the hanger on its hook and letting go, then the garment swaying.
// The motion must be clearly visible: an earlier "very slow, subtle" prompt gave clips that looked
// like stills, and the reel only shows a few seconds of each.
// REELS_MOTION_PROMPT / REELS_VIDEO_NEGATIVE override these without a code change.
const DEFAULT_MOTION_PROMPT =
  "A woman's elegant hand with a few bangles reaches in from the side of the frame, takes hold of the " +
  'hanger by its hook and gently settles it onto the wall hook, straightening the garment. The hand then ' +
  'lets go and moves out of the frame, and the garment sways naturally on the hanger as it comes to rest, ' +
  'loose fabric, scarf or dupatta swinging softly. Only the hand and forearm are visible, no face or body. ' +
  'The camera is steady with a slight slow push-in. Keep the garment, its colours, print, embroidery and ' +
  'shape exactly as in the photo. Realistic, smooth, continuous, no cuts.';

const DEFAULT_VIDEO_NEGATIVE =
  'face, full body, person standing in frame, extra fingers, deformed hands, more than one hand, text, ' +
  'watermark, product changing shape, garment changing colour or pattern, morphing, distortion, flicker, ' +
  'static image, frozen frame, jerky motion, camera shake, blur';

export const motionPrompt = () => process.env.REELS_MOTION_PROMPT?.trim() || DEFAULT_MOTION_PROMPT;
export const videoNegative = () => process.env.REELS_VIDEO_NEGATIVE?.trim() || DEFAULT_VIDEO_NEGATIVE;

export const MIN_IMAGES = 2;
export const MAX_IMAGES = 5;
