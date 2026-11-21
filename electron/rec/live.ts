/*
 * זיהוי הופעות חיות. שלושה מקורות:
 *  1. שם: "Live", "הופעה", "גרסה חיה" וכו' בשם השיר, האלבום או התיקייה (בטוח, משמש גם כ"תוויות" ללימוד)
 *  2. סימון ידני: "זו הופעה" / "זו לא הופעה" (גובר על הכול)
 *  3. מודל שלומד מהספרייה עצמה: רגרסיה לוגיסטית על ווקטור הצליל (1280) + 16 מאפייני "הופעה" מהשמע
 *     (רעש קהל ומחיאות כפיים בהתחלה ובסוף, רצפת רעש, הד). מתאמן על השירים שזוהו לפי שם/ידנית,
 *     ומזהה גם הופעות שלא כתוב עליהן כלום. מאפייני השמע אופציונליים: בלעדיהם המודל משתמש רק בווקטור הצליל.
 * המימוש של liveFeatures זהה בטלפון: AudioCore.liveFeatures.
 */
import { SAMPLE_RATE } from './core'

export const LIVE_DIMS = 16
export const LIVE_VERSION = 1

/* ------------------------------- 1. שם ------------------------------- */
// באנגלית "live" רק בסוגריים, אחרי מקף או "Live at/from/in" - לא שירים כמו "Live Your Life"
const LIVE_RE = /[(\[][^)\]]*\blive\b|[-–]\s*live\b|\blive (?:at|from|in|on|session)\b|\bunplugged\b|\bin concert\b|לייב|הופעה|הופעות|גרסה חיה|גרסא חיה|הקלטה חיה|בשידור חי|קונצרט|מופע חי|מתוך המופע/i
// "חי" לבד הוא מילה נפוצה ("עם ישראל חי"), לכן רק בסוגריים או אחרי מקף: "(חי)", "(חי בקיסריה)", "- חי מהבריכה"
const CHAI_RE = /[(\[](?:[^)\]]*\s)?חי(?:[\s)\]]|$)|[-–]\s*חי(?:\s|$)/
const FOLDER_RE = /(^|[\\/])[^\\/]*(\blive\b|הופעה|הופעות|לייב|קונצרט|unplugged)[^\\/]*[\\/]/i

/** האם השם מעיד על הופעה (שם שיר, אלבום, או תיקייה בנתיב) */
export function nameLooksLive(title: string | null | undefined, album?: string | null, filePath?: string | null): boolean {
  for (const s of [title || '', album || '']) if (s && (LIVE_RE.test(s) || CHAI_RE.test(s))) return true
  return !!filePath && FOLDER_RE.test(filePath)
}

/* --------------------------- 2. מאפייני שמע --------------------------- */
const FN = 1024, FH = 512
let fftT: { win: Float64Array; cos: Float64Array; sin: Float64Array; rev: Uint32Array } | null = null
function tables() {
  if (fftT) return fftT
  const win = new Float64Array(FN), cos = new Float64Array(FN / 2), sin = new Float64Array(FN / 2), rev = new Uint32Array(FN)
  for (let i = 0; i < FN; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FN - 1))
  for (let i = 0; i < FN / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / FN); sin[i] = -Math.sin((2 * Math.PI * i) / FN) }
  const bits = Math.log2(FN)
  for (let i = 0; i < FN; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r }
  return (fftT = { win, cos, sin, rev })
}
const K0 = Math.ceil((1000 * FN) / SAMPLE_RATE), K1 = Math.floor((7000 * FN) / SAMPLE_RATE)

function pct(a: number[], q: number): number {
  if (!a.length) return 0
  const s = a.slice().sort((x, y) => x - y)
  return s[Math.floor(q * (s.length - 1))]
}

/**
 * 16 מאפיינים: [0,1] חלק הפריימים "רעש קהל" בהתחלה/בסוף, [2,3,4] שטיחות ספקטרלית בהתחלה/בסוף/בגוף,
 * [5,6] הפרש התחלה/סוף מול הגוף, [7] רצפת רעש בקצוות (אולפן = שקט מוחלט; הופעה = קהל), [8] רצפת רעש בגוף,
 * [9,10,11] יחס אנרגיה גבוהה, [12,13,14] צפיפות "הקשות" (מחיאות כפיים), [15] אורך השיר.
 * null לשיר קצר מ-4 שניות.
 */
export function liveFeatures(samples: Float32Array): Float32Array | null {
  const n = samples.length
  const T = n >= FN ? Math.floor((n - FN) / FH) + 1 : 0
  if (T < 125) return null
  const { win, cos, sin, rev } = tables()
  const re = new Float64Array(FN), im = new Float64Array(FN)
  const db = new Float64Array(T), flat = new Float64Array(T), high = new Float64Array(T), flux = new Float64Array(T)
  const introEnd = Math.min(Math.floor(T / 3), Math.round((20 * SAMPLE_RATE) / FH))
  const outroStart = T - Math.min(Math.floor(T / 3), Math.round((25 * SAMPLE_RATE) / FH))
  // ההתחלה והסוף במלואם; בגוף השיר זוג פריימים מכל 8 (מספיק לממוצעים, ופי 3 מהר יותר)
  const use = (t: number) => t < introEnd || t >= outroStart || (t - introEnd) % 8 < 2
  const has = new Uint8Array(T)
  let prev = new Float64Array(K1 + 1), cur = new Float64Array(K1 + 1), prevT = -2
  for (let t = 0; t < T; t++) {
    if (!use(t)) continue
    has[t] = 1
    const o = t * FH
    for (let i = 0; i < FN; i++) { const r = rev[i]; re[r] = samples[o + i] * win[i]; im[r] = 0 }
    for (let size = 2; size <= FN; size <<= 1) {
      const half = size >> 1, stride = FN / size
      for (let st = 0; st < FN; st += size) for (let k = 0; k < half; k++) {
        const c = cos[k * stride], sn = sin[k * stride], x = st + k, y = x + half
        const tr = re[y] * c - im[y] * sn, ti = re[y] * sn + im[y] * c
        re[y] = re[x] - tr; im[y] = im[x] - ti; re[x] += tr; im[x] += ti
      }
    }
    let e = 0, eb = 0, lg = 0, sm = 0, fl = 0
    for (let k = 2; k < FN / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k]
      e += p
      if (k >= K0 && k <= K1) {
        eb += p; lg += Math.log(p + 1e-12)
        const m = Math.sqrt(p); cur[k] = m; sm += m
        const d = m - prev[k]; if (d > 0) fl += d
      }
    }
    const nb = K1 - K0 + 1
    db[t] = 10 * Math.log10(e / (FN * FN) + 1e-12)
    flat[t] = Math.exp(lg / nb) / (eb / nb + 1e-12)
    high[t] = eb / (e + 1e-12)
    flux[t] = prevT === t - 1 ? fl / (sm + 1e-9) : -1 // -1 = אין פריים קודם
    prevT = t
    const sw = prev; prev = cur; cur = sw
  }
  const dbs: number[] = []
  for (let t = 0; t < T; t++) if (has[t]) dbs.push(db[t])
  const peak = pct(dbs, 0.95)
  const rel = (t: number) => db[t] - peak
  const region = (a: number, b: number) => {
    let noise = 0, cnt = 0, f = 0, h = 0, x = 0, xc = 0, act = 0
    for (let t = a; t < b; t++) {
      if (!has[t]) continue
      cnt++
      if (rel(t) <= -60) continue
      act++; f += flat[t]; h += high[t]
      if (flux[t] >= 0) { x += flux[t]; xc++ }
      if (flat[t] > 0.3 && rel(t) > -40) noise++
    }
    return { noise: cnt ? noise / cnt : 0, flat: act ? f / act : 0, high: act ? h / act : 0, flux: xc ? x / xc : 0 }
  }
  const I = region(0, introEnd), O = region(outroStart, T), B = outroStart > introEnd ? region(introEnd, outroStart) : region(0, T)
  const edge = Math.round((3 * SAMPLE_RATE) / FH)
  const relArr = (a: number, b: number) => { const r: number[] = []; for (let t = a; t < b; t++) if (has[t]) r.push(rel(t)); return r }
  const clipF = (v: number) => Math.max(-1.5, Math.min(0, v / 60))
  const edgeFloor = Math.min(pct(relArr(0, Math.min(edge, T)), 0.05), pct(relArr(Math.max(0, T - edge), T), 0.05))
  const bodyFloor = pct(relArr(introEnd, Math.max(introEnd + 1, outroStart)), 0.05)
  const out = new Float32Array(LIVE_DIMS)
  out[0] = I.noise; out[1] = O.noise; out[2] = I.flat; out[3] = O.flat; out[4] = B.flat
  out[5] = I.flat - B.flat; out[6] = O.flat - B.flat
  out[7] = clipF(edgeFloor); out[8] = clipF(bodyFloor)
  out[9] = I.high; out[10] = O.high; out[11] = B.high
  out[12] = I.flux; out[13] = O.flux; out[14] = B.flux
  out[15] = Math.min(n / SAMPLE_RATE, 600) / 600
  return out
}

/** ניחוש בלי לימוד (כשאין מספיק הופעות מסומנות בספרייה): רעש קהל בקצוות ורצפת רעש גבוהה */
export function heuristicLive(f: Float32Array, o = 0): number {
  const crowd = Math.max(f[o + 0], f[o + 1]), floorUp = f[o + 7] > -0.6 ? 1 : 0
  return Math.min(1, crowd * 1.6 * (0.5 + 0.5 * floorUp) + (f[o + 5] > 0.08 || f[o + 6] > 0.08 ? 0.15 : 0))
}

/* ------------------------------ 3. מודל ------------------------------ */
export interface LiveModel {
  version: 1
  dims: number          // מימד הווקטור (1280)
  mu: number[]          // ממוצע הווקטורים (מרכוז)
  fm: number[]; fs: number[]  // נרמול מאפייני השמע
  w: number[]           // dims + LIVE_DIMS + 1 (מציין "יש מאפייני שמע")
  b: number
  nPos: number; nNeg: number; withFeats: number
  trainedAt: number
}

const sig = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))))

/** הסתברות הופעה לשורה אחת */
export function liveProb(m: LiveModel, emb: Float32Array, eo: number, feats: Float32Array | null, fo: number, hasF: boolean): number {
  let z = m.b
  const D = m.dims
  for (let d = 0; d < D; d++) z += (emb[eo + d] - m.mu[d]) * m.w[d]
  if (hasF && feats) { for (let j = 0; j < LIVE_DIMS; j++) z += ((feats[fo + j] - m.fm[j]) / m.fs[j]) * m.w[D + j]; z += m.w[D + LIVE_DIMS] }
  return sig(z)
}

/**
 * לימוד: labels[i] = 1 הופעה (שם/ידני), 0 לא ידוע (נחשב "לא הופעה" במשקל רגיל), -1 "לא הופעה" ידני (משקל גבוה).
 * משקלי מחלקות מאוזנים, Adam במנות, L2. tick = הפסקה לתהליך (כדי לא לתקוע). מחזיר null אם יש פחות מ-12 הופעות מסומנות.
 */
export async function trainLive(n: number, emb: Float32Array, D: number, feats: Float32Array, hasF: Uint8Array, labels: Int8Array, tick: () => Promise<void> = async () => {}, epochs = 6): Promise<LiveModel | null> {
  let nPos = 0, withFeats = 0
  for (let i = 0; i < n; i++) { if (labels[i] === 1) nPos++; if (hasF[i]) withFeats++ }
  const nNeg = n - nPos
  if (nPos < 12 || nNeg < 50) return null
  const mu = new Float64Array(D)
  for (let i = 0; i < n; i++) for (let d = 0; d < D; d++) mu[d] += emb[i * D + d]
  for (let d = 0; d < D; d++) mu[d] /= n
  const fm = new Float64Array(LIVE_DIMS), fs = new Float64Array(LIVE_DIMS)
  if (withFeats) {
    for (let i = 0; i < n; i++) if (hasF[i]) for (let j = 0; j < LIVE_DIMS; j++) fm[j] += feats[i * LIVE_DIMS + j]
    for (let j = 0; j < LIVE_DIMS; j++) fm[j] /= withFeats
    for (let i = 0; i < n; i++) if (hasF[i]) for (let j = 0; j < LIVE_DIMS; j++) { const x = feats[i * LIVE_DIMS + j] - fm[j]; fs[j] += x * x }
  }
  for (let j = 0; j < LIVE_DIMS; j++) fs[j] = Math.sqrt(fs[j] / Math.max(1, withFeats)) || 1
  // מאפייני השמע מקבלים משקל גדול (קנה מידה x8) מול 1280 ממדי הווקטור הקטנים, כדי שלא ייבלעו
  const FS = 8
  const P = D + LIVE_DIMS + 1
  const w = new Float64Array(P), mA = new Float64Array(P), vA = new Float64Array(P), g = new Float64Array(P)
  let b = Math.log(nPos / nNeg), mb = 0, vb = 0
  const wPos = n / (2 * nPos), wNeg = n / (2 * nNeg)
  const lr = 0.01, l2 = 1e-4, b1 = 0.9, b2 = 0.999, BS = 256
  const order = Array.from({ length: n }, (_, i) => i)
  let seed = 12345
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const x = new Float64Array(P)
  let step = 0
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = order[i]; order[i] = order[j]; order[j] = t }
    for (let s0 = 0; s0 < n; s0 += BS) {
      g.fill(0); let gb = 0, wsum = 0
      for (let s = s0; s < Math.min(n, s0 + BS); s++) {
        const i = order[s]
        for (let d = 0; d < D; d++) x[d] = emb[i * D + d] - mu[d]
        if (hasF[i]) { for (let j = 0; j < LIVE_DIMS; j++) x[D + j] = (FS * (feats[i * LIVE_DIMS + j] - fm[j])) / fs[j]; x[D + LIVE_DIMS] = 1 }
        else { for (let j = 0; j <= LIVE_DIMS; j++) x[D + j] = 0 }
        let z = b; for (let k = 0; k < P; k++) z += x[k] * w[k]
        const y = labels[i] === 1 ? 1 : 0, sw = labels[i] === 1 ? wPos : labels[i] === -1 ? wNeg * 4 : wNeg
        const e = (sig(z) - y) * sw
        for (let k = 0; k < P; k++) g[k] += e * x[k]
        gb += e; wsum += sw
      }
      step++
      const c1 = 1 - Math.pow(b1, step), c2 = 1 - Math.pow(b2, step)
      for (let k = 0; k < P; k++) {
        const gk = g[k] / wsum + l2 * w[k]
        mA[k] = b1 * mA[k] + (1 - b1) * gk; vA[k] = b2 * vA[k] + (1 - b2) * gk * gk
        w[k] -= (lr * (mA[k] / c1)) / (Math.sqrt(vA[k] / c2) + 1e-8)
      }
      const gbn = gb / wsum
      mb = b1 * mb + (1 - b1) * gbn; vb = b2 * vb + (1 - b2) * gbn * gbn
      b -= (lr * (mb / c1)) / (Math.sqrt(vb / c2) + 1e-8)
      if (step % 8 === 0) await tick()
    }
  }
  // קנה המידה של מאפייני השמע מוטמע במשקלים, כך ש-liveProb משתמש בנרמול הרגיל
  const wOut = Array.from(w)
  for (let j = 0; j < LIVE_DIMS; j++) wOut[D + j] *= FS
  return { version: 1, dims: D, mu: Array.from(mu), fm: Array.from(fm), fs: Array.from(fs), w: wOut, b, nPos, nNeg, withFeats, trainedAt: Date.now() }
}

/** ההחלטה הסופית: ידני גובר; אחרת שם, ואחרת המודל (או הניחוש) מעל הסף */
export function isLiveDecision(manual: boolean | null | undefined, named: boolean, prob: number | null, thr: number): boolean {
  if (manual === true || manual === false) return manual
  return named || (prob != null && prob >= thr)
}
