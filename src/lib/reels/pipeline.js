import fs from 'node:fs/promises'
import path from 'node:path'
import { fitToReel, animate, kenBurns, aiClipCount, isMock } from './ai.js'
import { assembleReel, reelSeconds } from './reel.js'
import { MIN_IMAGES, MAX_IMAGES } from './shots.js'
import { makeEndCard, END_CARD_DEFAULTS } from './endcard.js'
import { jobFolder } from './store.js'
import { ffmpegVersion } from './ffmpeg.js'
import { uploadToS3 } from '../s3.js'
import { IMMUTABLE_CACHE_CONTROL } from '../imageProcessing.js'

const TYPES = { '.png': 'image/png', '.mp4': 'video/mp4' }

/**
 * job: { id, dir, files: { images[], logo?, music? }, options, update(fn) }
 * Steps: fit each uploaded photo to 9:16 (free) -> motion clips (AI for the first
 * REELS_AI_CLIPS photos, free zoom/pan for the rest) -> assemble.
 * Work happens in the local temp dir `dir`; every output shown to the user is uploaded to S3 under reels/<id>/.
 */
export async function runPipeline(job) {
  const { dir, files, options } = job
  const images = (files.images || []).slice(0, MAX_IMAGES)
  if (images.length < MIN_IMAGES) throw new Error(`Upload at least ${MIN_IMAGES} photos.`)
  const p = (f) => path.join(dir, f)
  const log = (m) => job.update((j) => j.log.push(`[${new Date().toISOString().slice(11, 19)}] ${m}`))
  const step = (name, progress) => job.update((j) => Object.assign(j, { step: name, progress }))
  const publish = async (f) => {
    const { url } = await uploadToS3(await fs.readFile(p(f)), f, TYPES[path.extname(f)], jobFolder(job.id), {
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    })
    return url
  }

  log(isMock() ? 'Running in MOCK mode (no AI calls, no cost).' : 'Running with fal.ai models.')
  log(`ffmpeg ${await ffmpegVersion()}`)

  step(`Preparing ${images.length} photos`, 10)
  const stillFiles = images.map((_, i) => `01_photo_${i + 1}.png`)
  // One at a time: ffmpeg on this small server is memory-bound.
  const stills = []
  for (let i = 0; i < images.length; i++) stills.push(await fitToReel(images[i], p(stillFiles[i])))
  const stillUrls = await Promise.all(stillFiles.map(publish))
  job.update((j) => (j.outputs.scenes = stillUrls.map((url, i) => ({ id: `photo_${i + 1}`, label: `Photo ${i + 1}`, url }))))

  step('Animating photos (this is the slow part, ~1–3 min)', 30)
  // The first aiClipCount() photos get a paid AI clip (in parallel, the work is on fal.ai);
  // the rest get a free ffmpeg zoom/pan, one at a time so this small server isn't overloaded.
  const clipName = (i) => `02_clip_${i + 1}.mp4`
  const aiClips = isMock() ? 0 : Math.min(aiClipCount(), stills.length)
  // Paid AI clips go to S3 as soon as each one arrives, so a failure later in the edit doesn't lose them.
  // A failed upload is logged, not fatal: the reel can still be made from the local copy.
  const saveAiClip = async (i) => {
    try {
      const url = await publish(clipName(i))
      job.update((j) => {
        const saved = (j.outputs.aiClips || []).concat({ id: `clip_${i + 1}`, label: `AI clip ${i + 1}`, url })
        j.outputs.aiClips = saved.sort((a, b) => a.id.localeCompare(b.id))
      })
      log(`Saved AI clip ${i + 1} to S3.`)
    } catch (e) {
      log(`Could not save AI clip ${i + 1} to S3: ${e.message}`)
    }
  }
  const clips = await Promise.all(
    stills.slice(0, aiClips).map(async (s, i) => {
      const clip = await animate(s, p(clipName(i)), log, i)
      await saveAiClip(i)
      return clip
    })
  )
  for (let i = clips.length; i < stills.length; i++) {
    clips.push(await kenBurns(stills[i], p(clipName(i)), i))
  }
  log(`${aiClips} AI clip(s), ${stills.length - aiClips} zoom/pan clip(s).`)

  step(`Editing the ${reelSeconds()}s reel`, 85)
  // The end card is drawn over the reel's last frame, so assembleReel builds it once it knows that frame.
  const endCard = options.endCard && {
    seconds: END_CARD_DEFAULTS.seconds(),
    make: (lastFrame) =>
      makeEndCard({
        background: lastFrame,
        logo: files.logo,
        website: options.endCardWebsite,
        label: options.endCardLabel,
        seconds: END_CARD_DEFAULTS.seconds(),
        outMp4: p('03_end_card.mp4'),
        outPng: p('03_end_card.png'),
        workDir: dir,
      }),
  }
  await assembleReel({
    endCard,
    clips,
    out: p('reel.mp4'),
    logo: files.logo,
    music: files.music,
    logoPosition: options.logoPosition,
    logoScale: Math.min(0.4, Math.max(0.08, Number(options.logoScale) || 0.2)),
  })
  if (endCard) {
    const url = await publish('03_end_card.png')
    job.update((j) => (j.outputs.endCard = url))
  }
  const reelUrl = await publish('reel.mp4')
  job.update((j) => (j.outputs.reel = reelUrl))
  step('Done', 100)
  log('Reel ready.')
}
