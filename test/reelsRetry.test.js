import { test } from 'node:test'
import assert from 'node:assert/strict'
import { savedInputs, NotReusable } from '../src/lib/reels/pipeline.js'

const base = 'https://bucket.s3.ap-south-1.amazonaws.com/reels/job1'
const photo = (n) => ({ id: `photo_${n}`, label: `Photo ${n}`, url: `${base}/01_photo_${n}.png` })
const clip = (n) => ({ id: `clip_${n}`, label: `AI clip ${n}`, url: `${base}/02_clip_${n}.mp4` })
const failed = (outputs) => ({ id: 'job1', status: 'error', outputs })

test('a failed reel with saved photos and an AI clip can be retried', () => {
    const r = savedInputs(failed({ scenes: [1, 2, 3, 4].map(photo), aiClips: [clip(1)] }))
    assert.equal(r.sourceId, 'job1')
    assert.deepEqual(r.photos, ['01_photo_1.png', '01_photo_2.png', '01_photo_3.png', '01_photo_4.png'])
    assert.deepEqual(r.clips, [{ file: '02_clip_1.mp4', index: 0 }])
})

test('saved AI clips keep the photo they belong to', () => {
    const r = savedInputs(failed({ scenes: [1, 2, 3].map(photo), aiClips: [clip(1), clip(3)] }))
    assert.deepEqual(r.clips.map((c) => c.index), [0, 2])
})

test('a finished reel can be made again too', () => {
    const r = savedInputs({ ...failed({ scenes: [1, 2].map(photo), aiClips: [clip(1)] }), status: 'done' })
    assert.equal(r.photos.length, 2)
})

test('a retry is refused while the reel is running, or without what it needs', () => {
    const refused = (state, message) => assert.throws(() => savedInputs(state), (e) => e instanceof NotReusable && message.test(e.message))
    refused({ ...failed({ scenes: [1, 2].map(photo), aiClips: [clip(1)] }), status: 'running' }, /still being made/)
    refused(failed({ scenes: [1, 2].map(photo) }), /no saved AI clip/)
    refused(failed({ scenes: [photo(1)], aiClips: [clip(1)] }), /photos were not all saved/)
    refused(failed({ scenes: [photo(1), photo(3)], aiClips: [clip(1)] }), /photos were not all saved/)
    refused(failed({ scenes: [1, 2].map(photo), aiClips: [clip(3)] }), /AI clip was not saved properly/)
    refused(failed({ scenes: [1, 2].map(photo), aiClips: [{ id: 'clip_1', url: `${base}/../../etc/passwd` }] }), /AI clip was not saved properly/)
    refused(failed({ scenes: [1, 2].map(photo), aiClips: [{ id: 'clip_1', url: 'not a url' }] }), /AI clip was not saved properly/)
})
