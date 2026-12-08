// Reel job state: kept in memory while the server runs, mirrored to S3 as reels/<id>/job.json
// so a finished job can still be read after a restart or redeploy.
import { GetObjectCommand } from '@aws-sdk/client-s3'
import { s3Client, BUCKET_NAME, uploadToS3 } from '../s3.js'

export const REELS_FOLDER = 'reels'
export const jobFolder = (id) => `${REELS_FOLDER}/${id}`

const jobs = new Map()
const saving = new Map()

export function createJobState(id) {
  const state = { id, status: 'running', step: 'Queued', progress: 0, log: [], outputs: {}, error: null, createdAt: Date.now() }
  jobs.set(id, state)
  return state
}

export const runningCount = () => [...jobs.values()].filter((j) => j.status === 'running').length

// Writes are chained per job so an older snapshot never lands after a newer one.
export function saveJob(state) {
  const body = JSON.stringify(state, null, 2)
  const prev = saving.get(state.id) || Promise.resolve()
  const next = prev
    .then(() => uploadToS3(Buffer.from(body), 'job.json', 'application/json', jobFolder(state.id), { cacheControl: 'no-store' }))
    .catch((e) => console.error(`[reel ${state.id}] could not save job.json:`, e.message))
  saving.set(state.id, next)
  return next
}

export async function getJob(id) {
  if (jobs.has(id)) return jobs.get(id)
  try {
    const res = await s3Client.send(new GetObjectCommand({ Bucket: BUCKET_NAME, Key: `${jobFolder(id)}/job.json` }))
    const state = JSON.parse(await res.Body.transformToString())
    // Not in memory but saved as running: the server stopped while it was working.
    if (state.status === 'running') {
      Object.assign(state, { status: 'error', error: 'The server restarted while this reel was being made. Please start it again.' })
    }
    return state
  } catch (e) {
    if (e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null
    throw e
  }
}
