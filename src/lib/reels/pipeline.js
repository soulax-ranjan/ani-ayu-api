import fs from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { pipeline as streamToFile } from 'node:stream/promises'
import { GetObjectCommand } from '@aws-sdk/client-s3'
import { fitToReel, animate, kenBurns, aiClipCount, isMock } from './ai.js'
import { assembleReel, reelSeconds } from './reel.js'
import { MIN_IMAGES, MAX_IMAGES } from './shots.js'
import { makeEndCard, END_CARD_DEFAULTS } from './endcard.js'
import { jobFolder } from './store.js'
import { ffmpegVersion } from './ffmpeg.js'
import { s3Client, BUCKET_NAME, uploadToS3 } from '../s3.js'
import { IMMUTABLE_CACHE_CONTROL } from '../imageProcessing.js'

const TYPES = { '.png': 'image/png', '.mp4': 'video/mp4' }
const photoName = (i) => `01_photo_${i + 1}.png`
const clipName = (i) => `02_clip_${i + 1}.mp4`
const SAVED_CLIP = /^02_clip_(\d+)\.mp4$/

export class NotReusable extends Error {}

/**
 * What a retry can reuse from an earlier job (its job.json state): the fitted photos and the paid
 * AI clips, already in S3 under reels/<id>/. Throws NotReusable with a message for the admin if
 * the job is still running or something it needs was not saved.
 * Returns { sourceId, scenes, aiClips, photos: [file], clips: [{ file, index }] }.
 */
export function savedInputs(state) {
  if (state.status === 'running') throw new NotReusable('This reel is still being made.')
  const fileOf = (url) => {
    try {
      return path.posix.basename(new URL(url).pathname)
    } catch {
      return ''
    }
  }
  const scenes = state.outputs?.scenes || []
  const aiClips = state.outputs?.aiClips || []
  if (!aiClips.length) throw new NotReusable('This reel has no saved AI clip to reuse.')
  const photos = scenes.map((s) => fileOf(s.url))
  if (photos.length < MIN_IMAGES || photos.length > MAX_IMAGES || photos.some((f, i) => f !== photoName(i))) {
    throw new NotReusable("This reel's photos were not all saved, so it can't be made again.")
  }
  const clips = aiClips.map((c) => {
    const file = fileOf(c.url)
    const index = Number(SAVED_CLIP.exec(file)?.[1]) - 1
    if (!(index >= 0 && index < photos.length)) throw new NotReusable("This reel's AI clip was not saved properly, so it can't be reused.")
    return { file, index }
  })
  return { sourceId: state.id, scenes, aiClips, photos, clips }
}

/**
 * job: { id, dir, files: { images[], logo?, music? }, options, reuse?, update(fn) }
 * Steps: fit each uploaded photo to 9:16 (free) -> motion clips (AI for the first
 * REELS_AI_CLIPS photos, free zoom/pan for the rest) -> assemble.
 * With `reuse` (from savedInputs) it is a retry: the photos and AI clips of an earlier job are
 * downloaded from S3 instead, so no AI clip is paid for; photos without a saved clip get a zoom/pan.
 * Work happens in the local temp dir `dir`; every output shown to the user is uploaded to S3 under reels/<id>/.
 */
export async function runPipeline(job) {
  const { dir, files, options, reuse } = job
  const images = (files.images || []).slice(0, MAX_IMAGES)
  if (!reuse && images.length < MIN_IMAGES) throw new Error(`Upload at least ${MIN_IMAGES} photos.`)
  const p = (f) => path.join(dir, f)
  const log = (m) => job.update((j) => j.log.push(`[${new Date().toISOString().slice(11, 19)}] ${m}`))
  const step = (name, progress) => job.update((j) => Object.assign(j, { step: name, progress }))
  const publish = async (f) => {
    const { url } = await uploadToS3(await fs.readFile(p(f)), f, TYPES[path.extname(f)], jobFolder(job.id), {
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    })
    return url
  }
  const fetchSaved = async (f) => {
    const res = await s3Client.send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: `${jobFolder(reuse.sourceId)}/${f}` }))
    await streamToFile(res.Body, createWriteStream(p(f)))
    return p(f)
  }

  if (reuse) {
    log(`Making reel ${reuse.sourceId.slice(0, 8)} again from its saved photos and AI clip(s): no AI cost.`)
  } else {
    log(isMock() ? 'Running in MOCK mode (no AI calls, no cost).' : 'Running with fal.ai models.')
  }
  log(`ffmpeg ${await ffmpegVersion()}`)

  const stills = []
  if (reuse) {
    step(`Getting the ${reuse.photos.length} saved photos`, 10)
    for (const f of reuse.photos) stills.push(await fetchSaved(f))
    job.update((j) => (j.outputs.scenes = reuse.scenes))
  } else {
    step(`Preparing ${images.length} photos`, 10)
    // One at a time: ffmpeg on this small server is memory-bound.
    for (let i = 0; i < images.length; i++) stills.push(await fitToReel(images[i], p(photoName(i))))
    const stillUrls = await Promise.all(stills.map((_, i) => publish(photoName(i))))
    job.update((j) => (j.outputs.scenes = stillUrls.map((url, i) => ({ id: `photo_${i + 1}`, label: `Photo ${i + 1}`, url }))))
  }

  // clips[i] is photo i's motion clip; photos left without one get a free zoom/pan below.
  const clips = new Array(stills.length).fill(null)
  let aiClips
  if (reuse) {
    step('Getting the saved AI clip(s)', 30)
    for (const c of reuse.clips) clips[c.index] = await fetchSaved(c.file)
    job.update((j) => (j.outputs.aiClips = reuse.aiClips))
    aiClips = reuse.clips.length
  } else {
    step('Animating photos (this is the slow part, ~1–3 min)', 30)
    // The first aiClipCount() photos get a paid AI clip (in parallel, the work is on fal.ai);
    // the rest get a free ffmpeg zoom/pan, one at a time so this small server isn't overloaded.
    aiClips = isMock() ? 0 : Math.min(aiClipCount(), stills.length)
    // Paid AI clips go to S3 as soon as each one arrives, so a failure later in the edit doesn't lose them
    // (and a retry can reuse them). A failed upload is logged, not fatal: the reel can still be made from the local copy.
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
    await Promise.all(
      stills.slice(0, aiClips).map(async (s, i) => {
        clips[i] = await animate(s, p(clipName(i)), log, i)
        await saveAiClip(i)
      })
    )
  }
  // Which photos have an AI clip, before the rest are filled with zoom/pans (the edit gives these more time).
  const isAi = clips.map(Boolean)
  for (let i = 0; i < stills.length; i++) {
    if (!clips[i]) clips[i] = await kenBurns(stills[i], p(clipName(i)), i)
  }
  log(`${aiClips} AI clip(s)${reuse ? ' (reused)' : ''}, ${stills.length - aiClips} zoom/pan clip(s).`)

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
    isAi,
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
