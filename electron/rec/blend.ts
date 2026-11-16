/*
 * שילוב של שני אותות דמיון לווקטור אחד: הווקטור (1280) ו-400 הפעילויות של דיסקוגס (סגנונות).
 * ליבה טהורה, בלי Electron ובלי מסד נתונים, כדי שתעבוד אותו דבר במחשב ובטלפון (ואפשר להעתיק ל-Kotlin).
 *
 * הרעיון: במקום לשנות את כל מנוע התור החכם, בונים לכל שיר וקטור משולב אחד, שהמכפלה הסקלרית שלו היא בדיוק הציון המשולב:
 *   sim = (1-w)·cos_וקטור + w·k·cos_סגנונות + w·(1-k)
 * כשהסגנונות עוברים הכנה (ראו prepareActs), k מכוייל כך שפיזור הדמיונות שלהם יהיה כמו של הווקטור, והמרכיב הקבוע
 * w·(1-k) שומר שציון של שיר מול עצמו הוא בדיוק 1 ושהרמה הטיפוסית של הציונים נשארת קרובה למה שהיה (כדי שהספים לא יזוזו הרבה).
 * הווקטור המשולב מנורמל (אורך 1), ולכן כל מה שמסתמך על "דמיון >= 0.995 = אותו שיר" ממשיך לעבוד.
 */
import { dot } from './core'

export const ACT_DIMS_N = 400

/**
 * הכנת הפעילויות: שורש (מרסן תוויות דומיננטיות), חיסור ממוצע הספרייה (כדי שהדמיון ימדוד הבדל ולא "כולם קצת דומים"), נרמול.
 * @param raw  n*400 פעילויות גולמיות (0..1); שורה שאין לה פעילויות כלל (has[i]=0) נשארת אפס
 */
export function prepareActs(raw: Float32Array, n: number, has: Uint8Array): Float32Array {
  const D = ACT_DIMS_N
  const out = new Float32Array(n * D)
  const mean = new Float64Array(D); let m = 0
  for (let i = 0; i < n; i++) if (has[i]) { for (let d = 0; d < D; d++) { const v = Math.sqrt(Math.max(0, raw[i * D + d])); out[i * D + d] = v; mean[d] += v } m++ }
  if (!m) return out
  for (let d = 0; d < D; d++) mean[d] /= m
  for (let i = 0; i < n; i++) {
    if (!has[i]) continue
    let s = 0
    for (let d = 0; d < D; d++) { const v = out[i * D + d] - mean[d]; out[i * D + d] = v; s += v * v }
    s = Math.sqrt(s) || 1
    for (let d = 0; d < D; d++) out[i * D + d] /= s
  }
  return out
}

/** שונות (סטיית תקן) של הדמיון בין זוגות אקראיים (דטרמיניסטי), לכיול */
function pairSpread(vecs: Float32Array, dims: number, n: number, ok: Uint8Array | null, pairs: number): number {
  let seed = 12345
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let s1 = 0, s2 = 0, c = 0
  for (let t = 0; t < pairs * 4 && c < pairs; t++) {
    const a = Math.floor(rnd() * n), b = Math.floor(rnd() * n)
    if (a === b || (ok && (!ok[a] || !ok[b]))) continue
    let x = 0; const ao = a * dims, bo = b * dims
    for (let d = 0; d < dims; d++) x += vecs[ao + d] * vecs[bo + d]
    s1 += x; s2 += x * x; c++
  }
  if (c < 20) return 0
  const mu = s1 / c
  return Math.sqrt(Math.max(0, s2 / c - mu * mu))
}

/** מקדם כיול k = סטיית תקן של דמיון הווקטור / סטיית תקן של דמיון הסגנונות (מוגבל ל-0..1). 0 = אין מספיק נתונים */
export function calibrate(vecs: Float32Array, dims: number, ac: Float32Array, n: number, has: Uint8Array, pairs = 3000): number {
  const se = pairSpread(vecs, dims, n, has, pairs), sa = pairSpread(ac, ACT_DIMS_N, n, has, pairs)
  if (!se || !sa) return 0
  return Math.max(0, Math.min(1, se / sa))
}

/** הווקטור המשולב: [√(1-w)·וקטור, √(w·k)·סגנונות, √(w·(1-k))]. w=0 מחזיר את הווקטור המקורי כמו שהוא. */
export function buildCombined(vecs: Float32Array, dims: number, ac: Float32Array, n: number, w: number, k: number): { vecs: Float32Array; dims: number } {
  if (w <= 0 || k <= 0) return { vecs, dims }
  const D = ACT_DIMS_N, nd = dims + D + 1
  const a = Math.sqrt(1 - w), b = Math.sqrt(w * k), c = Math.sqrt(w * (1 - k))
  const out = new Float32Array(n * nd)
  for (let i = 0; i < n; i++) {
    const o = i * nd
    for (let d = 0; d < dims; d++) out[o + d] = vecs[i * dims + d] * a
    for (let d = 0; d < D; d++) out[o + dims + d] = ac[i * D + d] * b
    out[o + dims + D] = c
  }
  return { vecs: out, dims: nd }
}
