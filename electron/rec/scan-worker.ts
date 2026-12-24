/*
 * תהליך סריקה (utilityProcess): מפענח שיר עם ffmpeg, בונה mel ל-~40 קטעים, מריץ את EffNet ומחזיר ווקטור.
 * רץ בתהליך נפרד כדי שהסריקה (CPU כבד) לא תקפיץ את הניגון ולא תקפיא את האפליקציה.
 * אין כאן גישה ל-DB: התהליך הראשי כותב את התוצאות.
 */
import { flowFeatures } from './flow'
import { spawn } from 'node:child_process'
import os from 'node:os'
import fs from 'node:fs'
import {
  SAMPLE_RATE, BANDS, PATCH, EMB_DIMS, ACT_DIMS,
  createMel, frameCount, patchStarts, patchStartsSmart, buildPatch, finalizeEmbedding, harmonyProfile,
} from './core'
import { liveFeatures } from './live'
import { loadHead, headMean, headKey, type Head } from './heads'
import path from 'node:path'

const port = (process as any).parentPort as { on: (e: 'message', cb: (m: { data: any }) => void) => void; postMessage: (m: any) => void }
const BATCH = 8
const low = () => os.constants.priority.PRIORITY_BELOW_NORMAL

let ort: any
let session: any
let ffmpegPath = ''
const mel = createMel()
// ראשי סיווג (מצב רוח, קול וכו'), מתיקיית models/heads אם יש
let heads: Head[] = []

/** פענוח ל-PCM מונו 16kHz. limitSec: הגנה (-t) כדי שקובץ ענק/תגית שגויה לא יפוצצו זיכרון */
function decode(file: string, limitSec: number, hintSec: number): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-t', String(limitSec), '-f', 'f32le', 'pipe:1']
    const p = spawn(ffmpegPath, args, { windowsHide: true })
    try { if (p.pid) os.setPriority(p.pid, low()) } catch { /* לא קריטי */ }
    let cap = Math.ceil((Math.min(hintSec > 0 ? hintSec * 1.05 + 5 : 240, limitSec)) * SAMPLE_RATE)
    let out = new Float32Array(cap), n = 0
    let carry = Buffer.alloc(0), err = ''
    p.stdout.on('data', (chunk: Buffer) => {
      let b = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const usable = b.length - (b.length % 4)
      carry = usable < b.length ? Buffer.from(b.subarray(usable)) : Buffer.alloc(0)
      const cnt = usable >> 2
      if (n + cnt > out.length) {
        cap = Math.max(out.length * 2, n + cnt)
        const bigger = new Float32Array(cap); bigger.set(out.subarray(0, n)); out = bigger
      }
      // עותק מיושר: ל-Buffer יש offset שאינו בהכרח כפולה של 4
      new Uint8Array(out.buffer, n * 4, cnt * 4).set(b.subarray(0, usable))
      n += cnt
    })
    p.stderr.on('data', (c) => { if (err.length < 400) err += c })
    p.on('error', reject)
    p.on('close', (code) => code === 0 || n > 0 ? resolve(out.subarray(0, n)) : reject(new Error(`ffmpeg יצא עם קוד ${code}: ${err.slice(0, 300)}`)))
  })
}

async function embed(batches: Float32Array[]) {
  const embSum = new Float64Array(EMB_DIMS), actSum = new Float64Array(ACT_DIMS)
  let count = 0
  const all = heads.length ? new Float32Array(batches.length * EMB_DIMS) : null // וקטור לכל קטע, לסיווגים
  for (let o = 0; o < batches.length; o += BATCH) {
    const chunk = batches.slice(o, o + BATCH)
    const data = new Float32Array(chunk.length * PATCH * BANDS)
    chunk.forEach((p, i) => data.set(p, i * PATCH * BANDS))
    const res = await session.run({ melspectrogram: new ort.Tensor('float32', data, [chunk.length, PATCH, BANDS]) })
    const e = res.embeddings.data, a = res.activations.data
    for (let i = 0; i < chunk.length; i++) {
      for (let d = 0; d < EMB_DIMS; d++) embSum[d] += e[i * EMB_DIMS + d]
      if (all) all.set(e.subarray ? e.subarray(i * EMB_DIMS, (i + 1) * EMB_DIMS) : Array.prototype.slice.call(e, i * EMB_DIMS, (i + 1) * EMB_DIMS), (count + i) * EMB_DIMS)
      for (let d = 0; d < ACT_DIMS; d++) actSum[d] += a[i * ACT_DIMS + d]
    }
    count += chunk.length
  }
  let tags: Record<string, number[]> | undefined
  if (all && count) { tags = {}; for (const h of heads) { try { tags[h.name] = headMean(h, all.subarray(0, count * EMB_DIMS), count) } catch { /* ראש שנכשל: בלי */ } } }
  return { vector: finalizeEmbedding(embSum, count), activations: Float32Array.from(actSum, (v) => v / count), count, tags }
}

async function handleJob(job: { trackId: number; filePath: string; limitSec: number; rejectLonger: boolean; hintSec: number; patches: number; extras?: { harmony: boolean; live: boolean; flow?: boolean } }) {
  const t0 = Date.now()
  try {
    const samples = await decode(job.filePath, job.limitSec + (job.rejectLonger ? 1 : 0), job.hintSec)
    const decodeMs = Date.now() - t0
    const seconds = samples.length / SAMPLE_RATE
    // תגית המשך חסרה/שגויה: הפענוח הוגבל ב--t, ואם יצא ארוך מהסף - השיר ארוך מדי
    if (job.rejectLonger && seconds > job.limitSec) {
      return port.postMessage({ type: 'result', trackId: job.trackId, status: 'skipped_long', durationSec: seconds, decodeMs })
    }
    const starts = patchStartsSmart(samples, job.patches) // גרסה 2: בחירת קטעים חכמה
    if (!starts.length) return port.postMessage({ type: 'result', trackId: job.trackId, status: 'skipped_short', durationSec: seconds, decodeMs })
    // פרופיל הרמוני מאותם קטעים (זול: בלי המודל). השלמה לשירים שכבר נותחו = רק זה
    // ומאפייני הופעה חיה (רעש קהל בקצוות וכו'). השלמה לשירים שכבר נותחו = רק מה שחסר, בלי המודל
    let harmony: Float32Array | null | undefined, live: Float32Array | null | undefined
    if (!job.extras || job.extras.harmony) { harmony = null; try { harmony = harmonyProfile(samples, starts) } catch { /* לא קריטי */ } }
    if (!job.extras || job.extras.live) { live = null; try { live = liveFeatures(samples) } catch { /* לא קריטי */ } }
    let flow: Float32Array | null | undefined
    if (!job.extras || job.extras.flow) { flow = null; try { flow = flowFeatures(samples) } catch { /* לא קריטי */ } }
    if (job.extras) return port.postMessage({ type: 'result', trackId: job.trackId, status: 'extras', harmony, live, flow, durationSec: seconds, decodeMs })
    const t1 = Date.now()
    const patches = starts.map((s) => buildPatch(samples, s, mel))
    const melMs = Date.now() - t1
    const t2 = Date.now()
    const { vector, activations, count, tags } = await embed(patches)
    port.postMessage({
      type: 'result', trackId: job.trackId, status: 'done', durationSec: seconds, patches: count,
      vector, activations, harmony, live, flow, tags, decodeMs, melMs, inferMs: Date.now() - t2,
    })
  } catch (e: any) {
    port.postMessage({ type: 'result', trackId: job.trackId, status: 'error', error: String(e?.message || e).slice(0, 300) })
  }
}

// תור פנימי: עובדים על שיר אחד בכל פעם, הודעות נוספות ממתינות
let chain: Promise<void> = Promise.resolve()

port.on('message', ({ data }) => {
  if (data.type === 'init') {
    chain = chain.then(async () => {
      try {
        ffmpegPath = data.ffmpegPath
        ort = require('onnxruntime-node')
        session = await ort.InferenceSession.create(data.modelPath, { executionProviders: ['cpu'], intraOpNumThreads: data.threads || 1, interOpNumThreads: 1 })
        await session.run({ melspectrogram: new ort.Tensor('float32', new Float32Array(PATCH * BANDS), [1, PATCH, BANDS]) }) // חימום
        // ראשי הסיווג: כל קובץ .pb בתיקייה (וה-.json שלידו, לשמות הקטגוריות)
        heads = []
        const loaded: { key: string; file: string; classes: string[] }[] = [], failed: { file: string; error: string }[] = []
        if (data.headsDir && fs.existsSync(data.headsDir)) {
          for (const f of fs.readdirSync(data.headsDir).filter((x: string) => /\.pb$/i.test(x)).sort()) {
            try {
              const jf = path.join(data.headsDir, f.replace(/\.pb$/i, '.json'))
              const meta = fs.existsSync(jf) ? JSON.parse(fs.readFileSync(jf, 'utf8')) : null
              const h = loadHead(headKey(f), new Uint8Array(fs.readFileSync(path.join(data.headsDir, f))), meta)
              heads.push(h); loaded.push({ key: h.name, file: f, classes: h.classes })
            } catch (e: any) { failed.push({ file: f, error: String(e?.message || e).slice(0, 200) }) }
          }
        }
        port.postMessage({ type: 'ready', heads: loaded, headErrors: failed })
      } catch (e: any) {
        port.postMessage({ type: 'init-error', error: String(e?.message || e).slice(0, 400) })
      }
    })
  } else if (data.type === 'job') {
    chain = chain.then(() => handleJob(data))
  } else if (data.type === 'smoke') {
    // בדיקת עשן: מוכיחה שהמודל וה-ffmpeg נטענים מתוך האפליקציה (גם הארוזה)
    chain = chain.then(async () => {
      const r: any = { type: 'smoke-result', ffmpegPath, ffmpegExists: fs.existsSync(ffmpegPath) }
      try {
        const o = await session.run({ melspectrogram: new ort.Tensor('float32', new Float32Array(PATCH * BANDS), [1, PATCH, BANDS]) })
        r.onnx = `ok, embeddings ${o.embeddings.dims.join('x')}`
      } catch (e: any) { r.onnx = `שגיאה: ${e?.message}` }
      await new Promise<void>((res) => {
        const p = spawn(ffmpegPath, ['-version'], { windowsHide: true }); let s = ''
        p.stdout.on('data', (c) => (s += c)); p.on('error', (e) => { r.ffmpeg = `שגיאה: ${e.message}`; res() })
        p.on('close', () => { r.ffmpeg = r.ffmpeg || s.split('\n')[0]; res() })
      })
      port.postMessage(r)
    })
  }
})
