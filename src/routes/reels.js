// Instagram reel generator for the admin portal: 2–5 product photos uploaded by the admin ->
// 11s (REEL_SECONDS) 1080x1920 reel with AI motion, logo, music and an optional "Shop now" end card.
// Jobs run in the background (1–3 min);
// the CMS polls GET /reels/jobs/:id. Every output is stored in S3 under reels/<id>/.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { runPipeline, savedInputs, NotReusable } from '../lib/reels/pipeline.js'
import { MIN_IMAGES, MAX_IMAGES } from '../lib/reels/shots.js'
import { isMock, aiClipCount, aiClipCostUsd } from '../lib/reels/ai.js'
import { createJobState, saveJob, getJob, runningCount } from '../lib/reels/store.js'
import { reelSeconds } from '../lib/reels/reel.js'
import { END_CARD_DEFAULTS, MAX_WEBSITE_CHARS, MAX_LABEL_CHARS } from '../lib/reels/endcard.js'

const MUSIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'reel-music')
const AUDIO_EXT = /^\.(mp3|m4a|wav|aac|ogg)$/i
const IMAGE_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp' }
const AUDIO_TYPES = { 'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/aac': '.aac', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/ogg': '.ogg' }
const MAX_RUNNING = Number(process.env.REELS_MAX_RUNNING || 1)

// Saved extension comes from this allow-list, never from the client's filename as-is.
function fileExtension(field, mimetype, filename) {
  const ext = path.extname(filename || '').toLowerCase()
  if (field === 'images' || field === 'logo') {
    return IMAGE_TYPES[mimetype] || ({ '.png': '.png', '.jpg': '.jpg', '.jpeg': '.jpg', '.webp': '.webp' })[ext] || null
  }
  if (field === 'music') return AUDIO_TYPES[mimetype] || (AUDIO_EXT.test(ext) ? ext : null)
  return null
}

const listTracks = () => {
  try {
    return fs.readdirSync(MUSIC_DIR).filter((f) => AUDIO_EXT.test(f))
  } catch {
    return []
  }
}

// One line of plain text for the end card: no control characters, trimmed, capped.
const cleanText = (v, max, fallback) => {
  const t = String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  return t || fallback
}

class BadRequest extends Error {
  constructor(message, statusCode = 400) {
    super(message)
    this.statusCode = statusCode
  }
}

export default async function reelRoutes(fastify) {
  // Reels cost real money per job, so only admins may use them.
  async function requireAdmin(request, reply) {
    try {
      await request.jwtVerify()
    } catch {
      return reply.status(401).send({ error: 'Unauthorized', message: 'Please log in to the admin portal again.' })
    }
    if (request.user?.role !== 'admin') {
      return reply.status(403).send({ error: 'Forbidden', message: 'Admin privileges required.' })
    }
  }

  // GET /reels/config - photo limits, reel length, how many photos get AI motion, end card defaults,
  // music library, mock mode
  fastify.get('/reels/config', {
    onRequest: [requireAdmin],
    schema: { tags: ['Reels'], description: 'Options for the reel generator', security: [{ bearerAuth: [] }] },
  }, async () => {
    const mock = isMock()
    const aiClips = mock ? 0 : aiClipCount()
    return {
      mock,
      minImages: MIN_IMAGES,
      maxImages: MAX_IMAGES,
      aiClips,
      // Most a reel can cost: every AI clip used. Fewer photos than aiClips costs less.
      maxCostUsd: Math.round(Math.min(aiClips, MAX_IMAGES) * aiClipCostUsd() * 100) / 100,
      aiClipCostUsd: mock ? 0 : aiClipCostUsd(),
      reelSeconds: reelSeconds(),
      endCard: {
        website: END_CARD_DEFAULTS.website(),
        label: END_CARD_DEFAULTS.label,
        seconds: END_CARD_DEFAULTS.seconds(),
        maxWebsiteChars: MAX_WEBSITE_CHARS,
        maxLabelChars: MAX_LABEL_CHARS,
      },
      tracks: listTracks(),
    }
  })

  const busyMessage = () =>
    MAX_RUNNING === 1 ? 'A reel is already being made. Try again in a few minutes.' : `${MAX_RUNNING} reels are already being made. Try again in a few minutes.`

  // Saves the multipart files into `dir` and collects the text fields. Photos are taken only when
  // `photos` is true (a retry reuses the saved ones).
  async function readReelForm(request, dir, { photos }) {
    const files = { images: [] }
    const fields = {}
    const fileFields = photos ? ['images', 'logo', 'music'] : ['logo', 'music']
    for await (const part of request.parts()) {
      if (part.type !== 'file') {
        fields[part.fieldname] = part.value
        continue
      }
      const field = part.fieldname
      if (!fileFields.includes(field)) {
        part.file.resume()
        continue
      }
      const ext = fileExtension(field, part.mimetype, part.filename)
      if (!ext) {
        part.file.resume()
        throw new BadRequest(`Unsupported file for ${field}: ${part.mimetype}`)
      }
      if (field === 'images' && files.images.length >= MAX_IMAGES) {
        part.file.resume()
        throw new BadRequest(`Upload at most ${MAX_IMAGES} photos.`)
      }
      // images may repeat (kept in upload order); every other file field is taken once.
      if (field !== 'images' && files[field]) {
        part.file.resume()
        continue
      }
      const name = field === 'images' ? `00_images_${files.images.length + 1}${ext}` : `00_${field}${ext}`
      const dest = path.join(dir, name)
      await pipeline(part.file, fs.createWriteStream(dest))
      if (part.file.truncated) throw new BadRequest(`${part.filename || field} is larger than the upload limit.`, 413)
      if (field === 'images') files.images.push(dest)
      else files[field] = dest
    }
    if (photos && files.images.length < MIN_IMAGES) throw new BadRequest(`Upload at least ${MIN_IMAGES} photos.`)
    return { files, fields }
  }

  // Reads the form into a new temp dir. Returns { dir, files, fields }, or sends the error reply and returns null.
  async function receiveForm(request, reply, id, { photos }) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `reel-${id.slice(0, 8)}-`))
    try {
      return { dir, ...(await readReelForm(request, dir, { photos })) }
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true })
      const status = e.statusCode || (e.code === 'FST_REQ_FILE_TOO_LARGE' ? 413 : 400)
      reply.status(status).send({ error: status === 413 ? 'Payload Too Large' : 'Bad Request', message: e.message })
      return null
    }
  }

  // Starts the pipeline in the background; the CMS polls GET /reels/jobs/:id for progress.
  function startJob({ id, dir, files, fields, reuse }) {
    let music = files.music
    const track = fields.track && path.basename(fields.track)
    if (!music && track && AUDIO_EXT.test(track) && fs.existsSync(path.join(MUSIC_DIR, track))) {
      music = path.join(MUSIC_DIR, track)
    }

    const state = createJobState(id)
    if (reuse) state.retryOf = reuse.sourceId
    const job = {
      id,
      dir,
      reuse,
      files: { images: files.images, logo: files.logo, music },
      options: {
        logoPosition: fields.logoPosition,
        endCard: fields.endCard !== 'false',
        endCardWebsite: cleanText(fields.endCardWebsite, MAX_WEBSITE_CHARS, END_CARD_DEFAULTS.website()),
        endCardLabel: cleanText(fields.endCardLabel, MAX_LABEL_CHARS, END_CARD_DEFAULTS.label),
        logoScale: fields.logoScale,
      },
      update(fn) {
        fn(state)
        saveJob(state)
      },
    }
    saveJob(state)

    runPipeline(job)
      .then(() => job.update((s) => (s.status = 'done')))
      .catch((e) => {
        console.error(`[reel ${id}]`, e)
        // The first line is shown as the error; the rest (e.g. ffmpeg's last output) goes in the job's
        // technical log, so the reason can be read in the admin portal without the server logs.
        const [summary, ...details] = String(e.message).split('\n')
        const tail = details.map((l) => l.trim()).filter(Boolean).slice(-15)
        job.update((s) => {
          if (tail.length) s.log.push('Details:', ...tail)
          Object.assign(s, { status: 'error', error: summary })
        })
      })
      .finally(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}))
  }

  // POST /reels/jobs - multipart: images (2–5 files, repeated field, in play order), logo, music,
  // track, logoPosition, logoScale, endCard ('true'/'false', default true), endCardWebsite,
  // endCardLabel. Returns 202 { id }.
  fastify.post('/reels/jobs', {
    onRequest: [requireAdmin],
    schema: {
      tags: ['Reels'],
      description: 'Start a reel job from 2–5 product photos',
      consumes: ['multipart/form-data'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    if (!request.isMultipart()) {
      return reply.status(400).send({ error: 'Bad Request', message: 'Request must be multipart/form-data' })
    }
    if (runningCount() >= MAX_RUNNING) {
      return reply.status(429).send({ error: 'Too Many Requests', message: busyMessage() })
    }

    const id = crypto.randomUUID()
    const form = await receiveForm(request, reply, id, { photos: true })
    if (!form) return reply
    startJob({ id, ...form })
    return reply.status(202).send({ id })
  })

  // POST /reels/jobs/:id/retry - makes an earlier reel again from its saved photos and AI clips, so
  // no AI clip is paid for again (photos without a saved clip get the free zoom/pan). Multipart with
  // the same settings as POST /reels/jobs (logo, music, track, logoPosition, logoScale, endCard,
  // endCardWebsite, endCardLabel) but no images. Returns 202 { id } of the new job.
  fastify.post('/reels/jobs/:id/retry', {
    onRequest: [requireAdmin],
    schema: {
      tags: ['Reels'],
      description: "Make a reel again from an earlier job's saved photos and AI clips (no AI cost)",
      consumes: ['multipart/form-data'],
      security: [{ bearerAuth: [] }],
      params: { type: 'object', properties: { id: { type: 'string', pattern: '^[0-9a-f-]{36}$' } } },
    },
  }, async (request, reply) => {
    if (!request.isMultipart()) {
      return reply.status(400).send({ error: 'Bad Request', message: 'Request must be multipart/form-data' })
    }
    if (runningCount() >= MAX_RUNNING) {
      return reply.status(429).send({ error: 'Too Many Requests', message: busyMessage() })
    }
    const source = await getJob(request.params.id)
    if (!source) return reply.status(404).send({ error: 'Not Found', message: 'Reel job not found.' })
    let reuse
    try {
      reuse = savedInputs(source)
    } catch (e) {
      if (!(e instanceof NotReusable)) throw e
      return reply.status(409).send({ error: 'Conflict', message: e.message })
    }

    const id = crypto.randomUUID()
    const form = await receiveForm(request, reply, id, { photos: false })
    if (!form) return reply
    startJob({ id, ...form, reuse })
    return reply.status(202).send({ id })
  })

  // GET /reels/jobs/:id - { status, step, progress, retryOf?, outputs: { scenes[] (the fitted photos), aiClips[] (saved as soon as made), endCard, reel }, log, error }
  fastify.get('/reels/jobs/:id', {
    onRequest: [requireAdmin],
    schema: {
      tags: ['Reels'],
      description: 'Status and outputs of a reel job',
      security: [{ bearerAuth: [] }],
      params: { type: 'object', properties: { id: { type: 'string', pattern: '^[0-9a-f-]{36}$' } } },
    },
  }, async (request, reply) => {
    const state = await getJob(request.params.id)
    if (!state) return reply.status(404).send({ error: 'Not Found', message: 'Reel job not found.' })
    return state
  })
}
