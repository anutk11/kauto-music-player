/*
 * ליבת ההמלצות - TypeScript טהור.
 * חוק ברזל: אין כאן fs, אין electron, אין node:*. רק מתמטיקה על מערכים.
 * כך אפשר לתרגם את הקובץ הזה כמעט שורה-שורה ל-Kotlin (ראה SPEC.md ב-stage0).
 */

export const ALGO_VERSION = 'effnet-discogs-bsdynamic-1/mel-v1'
export const SAMPLE_RATE = 16000
export const FRAME = 512
export const HOP = 256
export const BANDS = 96
export const PATCH = 128
export const PATCH_HOP = 62
export const EMB_DIMS = 1280
export const ACT_DIMS = 400
export const DEFAULT_PATCHES = 40
export const DEFAULT_MAX_SECONDS = 480

/* ------------------------------- mel ------------------------------- */
const FMAX = 8000

function slaneyMel(f: number): number {
  const fsp = 200 / 3, minLogHz = 1000, minLogMel = minLogHz / fsp, logstep = Math.log(6.4) / 27
  return f >= minLogHz ? minLogMel + Math.log(f / minLogHz) / logstep : f / fsp
}
function slaneyInv(m: number): number {
  const fsp = 200 / 3, minLogHz = 1000, minLogMel = minLogHz / fsp, logstep = Math.log(6.4) / 27
  return m >= minLogMel ? minLogHz * Math.exp(logstep * (m - minLogMel)) : m * fsp
}

/** יוצר פונקציית mel: מקבלת פריים של 512 דגימות, מחזירה 96 ערכים. המערך המוחזר משותף - להעתיק לפני הקריאה הבאה. */
export function createMel(): (frame: Float32Array) => Float32Array {
  const N = FRAME
  const win = new Float64Array(N)
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)) // מכנה 511, לא 512

  const cosT = new Float64Array(N / 2), sinT = new Float64Array(N / 2)
  for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos((2 * Math.PI * i) / N); sinT[i] = -Math.sin((2 * Math.PI * i) / N) }
  const rev = new Uint16Array(N)
  for (let i = 0, bits = Math.log2(N); i < N; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b)
    rev[i] = r
  }
  const re = new Float64Array(N), im = new Float64Array(N)

  const nBins = N / 2 + 1, binHz = SAMPLE_RATE / N
  const lo = slaneyMel(0), hi = slaneyMel(FMAX), step = (hi - lo) / (BANDS + 1)
  const edges = Array.from({ length: BANDS + 2 }, (_, i) => slaneyInv(lo + i * step))
  const filt: { first: number; w: Float64Array }[] = []
  for (let b = 0; b < BANDS; b++) {
    const f0 = edges[b], f1 = edges[b + 1], f2 = edges[b + 2]
    let first = -1
    const w: number[] = []
    const area = 2 / (f2 - f0) // שטח 1 לכל משולש
    for (let j = 0; j < nBins; j++) {
      const f = j * binHz
      let v = 0
      if (f > f0 && f <= f1) v = (f - f0) / (f1 - f0)
      else if (f > f1 && f < f2) v = (f2 - f) / (f2 - f1)
      if (v > 0) { if (first < 0) first = j; w.push(v * area) }
    }
    filt.push({ first: Math.max(first, 0), w: Float64Array.from(w) })
  }

  const out = new Float32Array(BANDS)
  return (frame: Float32Array) => {
    for (let i = 0; i < N; i++) { const r = rev[i]; re[r] = frame[i] * win[i]; im[r] = 0 }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, stride = N / size
      for (let s = 0; s < N; s += size) for (let k = 0; k < half; k++) {
        const c = cosT[k * stride], sn = sinT[k * stride], a = s + k, bb = a + half
        const tr = re[bb] * c - im[bb] * sn, ti = re[bb] * sn + im[bb] * c
        re[bb] = re[a] - tr; im[bb] = im[a] - ti; re[a] += tr; im[a] += ti
      }
    }
    for (let b = 0; b < BANDS; b++) {
      const { first, w } = filt[b]
      let acc = 0
      for (let k = 0; k < w.length; k++) { const j = first + k; acc += w[k] * (re[j] * re[j] + im[j] * im[j]) }
      out[b] = Math.log10(10000 * acc + 1)
    }
    return out
  }
}

/* --------------------------- פריימים וקטעים --------------------------- */
/** מספר הפריימים (ממורכזים, ריפוד אפסים) לשיר באורך n דגימות */
export function frameCount(nSamples: number): number {
  return nSamples < HOP ? 0 : Math.floor((nSamples - HOP) / HOP) + 1
}

/** פריים i ממורכז: מתחיל בדגימה i*256-256, מחוץ לטווח = 0 */
export function frameAt(samples: Float32Array, i: number, buf: Float32Array): Float32Array {
  const start = i * HOP - FRAME / 2
  for (let j = 0; j < FRAME; j++) { const k = start + j; buf[j] = k >= 0 && k < samples.length ? samples[k] : 0 }
  return buf
}

/** נקודות ההתחלה (בפריימים) של count קטעים מפוזרים לאורך השיר. count=0 => כל השיר (קפיצה 62). */
export function patchStarts(nFrames: number, count: number): number[] {
  const last = nFrames - PATCH
  if (last < 0) return []
  if (count === 0) { const s: number[] = []; for (let k = 0; k * PATCH_HOP <= last; k++) s.push(k * PATCH_HOP); return s }
  if (count === 1) return [Math.round(last / 2)]
  const raw = Array.from({ length: count }, (_, i) => Math.round((i * last) / (count - 1)))
  return raw.filter((v, i) => i === 0 || v !== raw[i - 1]) // שיר קצר: בלי קטעים כפולים
}

/** בונה קטע mel בודד [128*96], מחשב רק את הפריימים שצריך */
export function buildPatch(samples: Float32Array, startFrame: number, mel: (f: Float32Array) => Float32Array): Float32Array {
  const out = new Float32Array(PATCH * BANDS)
  const fbuf = new Float32Array(FRAME)
  for (let f = 0; f < PATCH; f++) out.set(mel(frameAt(samples, startFrame + f, fbuf)), f * BANDS)
  return out
}

/* ------------------------------ ווקטורים ------------------------------ */
/** ממוצע embeddings של קטעים (סכום מצטבר) ונרמול L2. מחזיר ווקטור בעל אורך 1 */
export function finalizeEmbedding(sum: Float64Array, nPatches: number): Float32Array {
  const out = new Float32Array(sum.length)
  let norm = 0
  for (let d = 0; d < sum.length; d++) { out[d] = sum[d] / nPatches; norm += out[d] * out[d] }
  norm = Math.sqrt(norm) || 1
  for (let d = 0; d < out.length; d++) out[d] /= norm
  return out
}

/** דמיון קוסינוס. לווקטורים מנורמלים זו מכפלה פנימית. */
export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/* ----------------------- סריקה: כללי החלטה (טהורים) ----------------------- */
/** שיר שאורכו (לפי תגית) מעל הסף לא נסרק. משך חסר/0 = לא ידוע, ממשיכים עם הגנת -t */
export function isTooLong(durationSec: number | null | undefined, thresholdSec: number): boolean {
  return !!durationSec && durationSec > thresholdSec
}

const MIX_RE = /מחרוזת|מדלי|מיקס|\b(medley|mashup|mix|megamix|set|non-?stop)\b/i
/** שם שנראה כמחרוזת/מיקס: יוצא מהרדיו בלבד (עדיין נסרק) */
export function looksLikeMix(title: string): boolean {
  return MIX_RE.test(title)
}

/** ווקטור <-> בתים (little-endian, כמו הזיכרון ב-x64 ובאנדרואיד) לשמירה ב-DB ולייצוא */
export function f32ToBytes(v: Float32Array): Uint8Array {
  const out = new Uint8Array(v.length * 4)
  const dv = new DataView(out.buffer)
  for (let i = 0; i < v.length; i++) dv.setFloat32(i * 4, v[i], true)
  return out
}
export function bytesToF32(b: Uint8Array): Float32Array {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const out = new Float32Array(b.byteLength >> 2)
  for (let i = 0; i < out.length; i++) out[i] = dv.getFloat32(i * 4, true)
  return out
}

/** float32 -> float16 (IEEE 754 half), כבתים little-endian. עיגול לקרוב; ערכים בטווח הווקטורים (|x| < 1) לא גולשים */
export function f32ToF16Bytes(v: Float32Array): Uint8Array {
  const out = new Uint8Array(v.length * 2), f = new Float32Array(1), u = new Uint32Array(f.buffer)
  for (let i = 0; i < v.length; i++) {
    f[0] = v[i]; const x = u[0], sign = (x >>> 16) & 0x8000
    let exp = ((x >>> 23) & 0xff) - 127 + 15, man = x & 0x7fffff, h: number
    if (exp >= 31) h = sign | 0x7c00
    else if (exp <= 0) {
      if (exp < -10) h = sign
      else { man |= 0x800000; const shift = 14 - exp; h = sign | ((man + (1 << (shift - 1))) >> shift) }
    } else { h = sign | (exp << 10) | (man >> 13); if (man & 0x1000) h++ } // עיגול
    out[i * 2] = h & 0xff; out[i * 2 + 1] = (h >> 8) & 0xff
  }
  return out
}
export function f16ToF32(h: number): number {
  const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff
  if (e === 0) return s * m * 2 ** -24
  if (e === 31) return m ? NaN : s * Infinity
  return s * (1 + m / 1024) * 2 ** (e - 15)
}
