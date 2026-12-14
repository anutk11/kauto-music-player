/*
 * ליבת ההמלצות - TypeScript טהור.
 * חוק ברזל: אין כאן fs, אין electron, אין node:*. רק מתמטיקה על מערכים.
 * כך אפשר לתרגם את הקובץ הזה כמעט שורה-שורה ל-Kotlin (ראה SPEC.md ב-stage0).
 */

// v2: בחירת קטעים חכמה (patchStartsSmart). v1: קטעים במרווחים שווים לאורך כל הקובץ.
// ניתוח מגרסה קודמת עדיין שמיש (התור החכם משתמש בשתיהן יחד) ומשודרג רק כשמבקשים
export const ALGO_VERSION = 'effnet-discogs-bsdynamic-1/mel-v2'
export const LEGACY_ALGOS = ['effnet-discogs-bsdynamic-1/mel-v1']
export const USABLE_ALGOS = [ALGO_VERSION, ...LEGACY_ALGOS]
/** "?, ?" לשאילתות IN על הגרסאות השמישות */
export const USABLE_IN = USABLE_ALGOS.map(() => '?').join(', ')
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

/**
 * בחירת קטעים חכמה (גרסה 2): רק מהחלק שבו יש צליל (בלי שקט בהתחלה ובסוף), בלי 5% הראשונים והאחרונים שלו (עד 10 שניות:
 * פתיחה ודעיכה), ומתוך 25% יותר מועמדים במרווחים שווים - בלי השקטים ביותר (הפסקות, דיבור, מעברים).
 * כך הווקטור מייצג את גוף השיר. לשיר קצר או שקט - כמו patchStarts. המימוש זהה בטלפון: AudioCore.patchStartsSmart.
 */
export function patchStartsSmart(samples: Float32Array, count: number): number[] {
  const n = samples.length, nFrames = frameCount(n), last = nFrames - PATCH
  if (last < 0) return []
  const W = Math.floor(n / 800)
  if (count <= 1 || W < 160) return patchStarts(nFrames, count)
  const db = new Float64Array(W)
  for (let w = 0; w < W; w++) { let e = 0; const o = w * 800; for (let i = 0; i < 800; i++) { const x = samples[o + i]; e += x * x } db[w] = 10 * Math.log10(e / 800 + 1e-10) }
  const sorted = Array.from(db).sort((x, y) => x - y), ref = sorted[Math.floor(0.95 * (W - 1))]
  if (ref < -70) return patchStarts(nFrames, count)
  const thr = Math.max(ref - 40, -70)
  let a = 0; while (a < W && db[a] < thr) a++
  let b = W - 1; while (b > a && db[b] < thr) b--
  const aS = a * 800, bS = (b + 1) * 800, trim = Math.min(Math.floor(0.05 * (bS - aS)), 10 * SAMPLE_RATE)
  const lo = Math.floor((aS + trim) / HOP), hi = Math.min(last, Math.floor((bS - trim) / HOP) - PATCH)
  if (hi - lo < PATCH * 2) return patchStarts(nFrames, count)
  const m = Math.round(count * 1.25)
  const cand: { s: number; e: number; k: number }[] = []
  for (let k = 0; k < m; k++) {
    const s = lo + Math.round((k * (hi - lo)) / (m - 1))
    const w0 = Math.floor((s * HOP) / 800), w1 = Math.min(W - 1, Math.floor(((s + PATCH) * HOP) / 800))
    let e = 0; for (let w = w0; w <= w1; w++) e += db[w]
    cand.push({ s, e: e / (w1 - w0 + 1), k })
  }
  const drop = new Set(cand.slice().sort((x, y) => x.e - y.e || x.k - y.k).slice(0, m - count).map((c) => c.k))
  const kept = cand.filter((c) => !drop.has(c.k)).map((c) => c.s)
  return kept.filter((v, i) => i === 0 || v !== kept[i - 1])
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

// "set" ו-"mix" לבד הם מילים נפוצות בשירים רגילים ("Set Fire to the Rain", "(Radio Mix)"), לכן רק בצירופים שמעידים על מחרוזת/סט
// "מיקס" אבל לא "רמיקס" (רמיקס הוא שיר בודד)
const MIX_RE = /מחרוזת|מדלי|(?<!ר)מיקס|\b(medley|mashup|megamix|mixtape|non-?stop|(?:dj|live|full|continuous) (?:set|mix)|mixed by)\b/i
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

/* ------------------------ פרופיל הרמוני (רבעי טונים) ------------------------
 * 24 תאים לאוקטבה (כל תא = רבע טון), מחושב מאותם 40 קטעים של הניתוח, בחלונות של 4096 דגימות (256ms, הפרדה של ~4Hz).
 * כל חלון מנורמל לסכום 1 (כך ששירים חזקים לא שולטים), ממוצע על כל החלונות, ואז הפחתת הממוצע ונרמול.
 * הדמיון בין שני שירים: ההתאמה הטובה ביותר מבין 24 ההזזות, כלומר לא תלוי בסולם (טוניקה) אלא בסוג הסולם/המקאם,
 * כולל רבעי הטונים של המוזיקה המזרחית. מימוש זהה בטלפון: AudioCore.harmonyProfile (חובה לשמור על זהות).
 */
export const HARM_DIMS = 24
export const HARMONY_VERSION = 1
const HN = 4096, HHOP = 2048, HFMIN = 200, HFMAX = 4000
let harmTables: { win: Float64Array; cos: Float64Array; sin: Float64Array; rev: Uint32Array; k0: number; k1: number; b0: Int32Array; b1: Int32Array; fr: Float64Array } | null = null
function harmonyTables() {
  if (harmTables) return harmTables
  const win = new Float64Array(HN), cos = new Float64Array(HN / 2), sin = new Float64Array(HN / 2), rev = new Uint32Array(HN)
  for (let i = 0; i < HN; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (HN - 1))
  for (let i = 0; i < HN / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / HN); sin[i] = -Math.sin((2 * Math.PI * i) / HN) }
  const bits = Math.log2(HN)
  for (let i = 0; i < HN; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r }
  const k0 = Math.ceil((HFMIN * HN) / SAMPLE_RATE), k1 = Math.floor((HFMAX * HN) / SAMPLE_RATE)
  const b0 = new Int32Array(k1 + 1), b1 = new Int32Array(k1 + 1), fr = new Float64Array(k1 + 1)
  for (let k = k0; k <= k1; k++) {
    const f = (k * SAMPLE_RATE) / HN
    let p = (24 * Math.log2(f / 440)) % 24; if (p < 0) p += 24
    const lo = Math.floor(p)
    b0[k] = lo % 24; b1[k] = (lo + 1) % 24; fr[k] = p - lo
  }
  return (harmTables = { win, cos, sin, rev, k0, k1, b0, b1, fr })
}
/** פרופיל הרמוני מהקטעים של הניתוח (starts = מיקומי הקטעים בפריימים). null אם אין מספיק צליל */
export function harmonyProfile(samples: Float32Array, starts: number[]): Float32Array | null {
  const T = harmonyTables(), n = samples.length
  const re = new Float64Array(HN), im = new Float64Array(HN), acc = new Float64Array(24), v = new Float64Array(24)
  let frames = 0
  for (const s of starts) {
    const a = Math.max(0, s * HOP - FRAME / 2), b = Math.min(n, (s + PATCH) * HOP)
    for (let t = a; t + HN <= b; t += HHOP) {
      for (let i = 0; i < HN; i++) { const r = T.rev[i]; re[r] = samples[t + i] * T.win[i]; im[r] = 0 }
      for (let size = 2; size <= HN; size <<= 1) {
        const half = size >> 1, stride = HN / size
        for (let st = 0; st < HN; st += size) for (let k = 0; k < half; k++) {
          const c = T.cos[k * stride], sn = T.sin[k * stride], x = st + k, y = x + half
          const tr = re[y] * c - im[y] * sn, ti = re[y] * sn + im[y] * c
          re[y] = re[x] - tr; im[y] = im[x] - ti; re[x] += tr; im[x] += ti
        }
      }
      v.fill(0)
      for (let k = T.k0; k <= T.k1; k++) { const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); v[T.b0[k]] += m * (1 - T.fr[k]); v[T.b1[k]] += m * T.fr[k] }
      let sum = 0; for (let i = 0; i < 24; i++) sum += v[i]
      if (sum > 1e-6) { for (let i = 0; i < 24; i++) acc[i] += v[i] / sum; frames++ }
    }
  }
  if (!frames) return null
  const out = new Float32Array(24)
  let mean = 0; for (let i = 0; i < 24; i++) mean += acc[i] / frames; mean /= 24
  let nrm = 0; for (let i = 0; i < 24; i++) { const x = acc[i] / frames - mean; out[i] = x; nrm += x * x }
  nrm = Math.sqrt(nrm); if (nrm < 1e-9) return null
  for (let i = 0; i < 24; i++) out[i] /= nrm
  return out
}
/** דמיון הרמוני: ההתאמה הטובה ביותר מבין 24 ההזזות (בין -1 ל-1) */
export function harmonySim(a: Float32Array, ao: number, b: Float32Array, bo: number): number {
  let best = -Infinity
  for (let r = 0; r < 24; r++) { let s = 0; for (let i = 0; i < 24; i++) s += a[ao + i] * b[bo + ((i + r) % 24)]; if (s > best) best = s }
  return best
}
