import fs from 'node:fs/promises'
import path from 'node:path'
import { removeBackground, enhance, makeScene, animate, kenBurns, aiClipCount, isMock } from './ai.js'
import { assembleReel } from './reel.js'
import { SHOTS, STYLES, DEFAULT_SHOTS } from './shots.js'
import { jobFolder } from './store.js'
import { uploadToS3 } from '../s3.js'
import { IMMUTABLE_CACHE_CONTROL } from '../imageProcessing.js'

const MOCK_COLORS = { minimal: '#efe9e1', boutique: '#e3d3bd', luxury: '#2b2b2e' }
const TYPES = { '.png': 'image/png', '.mp4': 'video/mp4' }

/**
 * job: { id, dir, files: { garment, logo?, music? }, options, update(fn) }
 * Steps: remove bg -> enhance -> N scene stills (parallel) -> motion clips (AI for the first
 * REELS_AI_CLIPS shots, free zoom/pan for the rest) -> assemble.
 * Work happens in the local temp dir `dir`; every output shown to the user is uploaded to S3 under reels/<id>/.
 */
export async function runPipeline(job) {
  const { dir, files, options } = job
  const style = STYLES[options.style] || STYLES.minimal
  const shotIds = (options.shots?.length ? options.shots : DEFAULT_SHOTS).filter((s) => SHOTS[s]).slice(0, 5)
  if (shotIds.length < 2) throw new Error('Pick at least 2 shots.')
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

  let garment = files.garment
  if (options.removeBg !== false) {
    step('Removing background', 5)
    garment = await removeBackground(garment, p('01_cutout.png'), log)
    const url = await publish('01_cutout.png')
    job.update((j) => (j.outputs.cutout = url))
  }

  step('Enhancing garment', 15)
  const enhanced = await enhance(garment, p('02_enhanced.png'), log)
  const enhancedUrl = await publish('02_enhanced.png')
  job.update((j) => (j.outputs.enhanced = enhancedUrl))

  step(`Creating ${shotIds.length} scenes (tabletop / hanging)`, 30)
  const sceneFiles = shotIds.map((id, i) => `03_scene_${i + 1}_${id}.png`)
  const scenes = await Promise.all(
    shotIds.map((id, i) => makeScene(enhanced, SHOTS[id].scene(style), p(sceneFiles[i]), log, MOCK_COLORS[options.style]))
  )
  const sceneUrls = await Promise.all(sceneFiles.map(publish))
  job.update((j) => (j.outputs.scenes = shotIds.map((id, i) => ({ id, label: SHOTS[id].label, url: sceneUrls[i] }))))

  step('Animating shots (this is the slow part, ~1–3 min)', 50)
  // The first aiClipCount() shots get a paid AI clip (in parallel, the work is on fal.ai);
  // the rest get a free ffmpeg zoom/pan, one at a time so this small server isn't overloaded.
  const clipFile = (id, i) => p(`04_clip_${i + 1}_${id}.mp4`)
  const aiClips = isMock() ? 0 : aiClipCount()
  const clips = await Promise.all(
    shotIds.slice(0, aiClips).map((id, i) => animate(scenes[i], SHOTS[id].motion, clipFile(id, i), log, i))
  )
  for (let i = clips.length; i < shotIds.length; i++) {
    clips.push(await kenBurns(scenes[i], clipFile(shotIds[i], i), i))
  }
  log(`${aiClips ? Math.min(aiClips, shotIds.length) : 0} AI clip(s), ${shotIds.length - Math.min(aiClips, shotIds.length)} zoom/pan clip(s).`)

  step(`Editing the ${Number(process.env.REEL_SECONDS || 9)}s reel`, 85)
  await assembleReel({
    clips,
    out: p('reel.mp4'),
    logo: files.logo,
    music: files.music,
    logoPosition: options.logoPosition,
    logoScale: Math.min(0.4, Math.max(0.08, Number(options.logoScale) || 0.2)),
  })
  const reelUrl = await publish('reel.mp4')
  job.update((j) => (j.outputs.reel = reelUrl))
  step('Done', 100)
  log('Reel ready.')
}
