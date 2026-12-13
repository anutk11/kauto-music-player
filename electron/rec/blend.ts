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
/** ממוצע הסגנונות (אחרי שורש) על השירים שיש להם סגנונות. null אם אין אף אחד */
export function actsMean(raw: Float32Array, n: number, has: Uint8Array): Float64Array | null {
  const D = ACT_DIMS_N, mean = new Float64Array(D); let m = 0
  for (let i = 0; i < n; i++) if (has[i]) { for (let d = 0; d < D; d++) mean[d] += Math.sqrt(Math.max(0, raw[i * D + d])); m++ }
  if (!m) return null
  for (let d = 0; d < D; d++) mean[d] /= m
  return mean
}
/** הכנת הסגנונות עם ממוצע נתון: שורש, הפחתת הממוצע, נרמול. כך הטלפון מכין שירים שניתחו אצלו בדיוק כמו המחשב (עם הממוצע שלו) */
export function prepareActsWith(raw: Float32Array, n: number, has: Uint8Array, mean: ArrayLike<number> | null): Float32Array {
  const D = ACT_DIMS_N
  const out = new Float32Array(n * D)
  for (let i = 0; i < n; i++) if (has[i]) for (let d = 0; d < D; d++) out[i * D + d] = Math.sqrt(Math.max(0, raw[i * D + d]))
  if (!mean) return out
  for (let i = 0; i < n; i++) {
    if (!has[i]) continue
    let s = 0
    for (let d = 0; d < D; d++) { const v = out[i * D + d] - mean[d]; out[i * D + d] = v; s += v * v }
    s = Math.sqrt(s) || 1
    for (let d = 0; d < D; d++) out[i * D + d] /= s
  }
  return out
}
export function prepareActs(raw: Float32Array, n: number, has: Uint8Array): Float32Array {
  return prepareActsWith(raw, n, has, actsMean(raw, n, has))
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

/**
 * מרחב דמיון משולב בלי לבנות עותק: נותן בדיוק את אותם ציונים כמו dot על הווקטורים של buildCombined,
 * אבל מחשב אותם ישירות משני המערכים (וקטור + סגנונות). חוסך את העותק המשולב (1681 ממדים לשיר):
 * כ-270MB ל-40 אלף שירים במחשב, וכ-170MB ל-25 אלף בטלפון.
 * שורה משולבת i = [α·e_i, β·a_i, γ], α=√(1-w), β=√(w·k), γ=√(w·(1-k)).
 */
export interface SimQuery { e: Float32Array; a: Float32Array | null; c: number; em: number }
export interface SimSpace {
  n: number
  centered: boolean
  /** שאילתה מכמה שורות: ממוצע השורות המשולבות, מנורמל (כמו סכום + נרמול על buildCombined). weights = משקל לכל שורה (ברירת מחדל: 1) */
  query(rows: number[], weights?: number[]): SimQuery
  /** ציון של שורה מול שאילתה = dot(שאילתה, שורה משולבת) */
  score(q: SimQuery, i: number): number
  /** דמיון בין שתי שורות = dot(שורה משולבת i, שורה משולבת j) */
  pair(i: number, j: number): number
  /** דמיון הווקטור הגולמי בלבד (לא ממורכז, בלי סגנונות), לזיהוי עותקים של אותו שיר (>= DUP).
   *  לא pair: לשיר בלי סגנונות pair של עותק זהה יוצא 1-w·k ולא 1, והעותק לא היה מזוהה */
  same(i: number, j: number): number
}
/** ממוצע הווקטורים בספרייה (למרכוז) */
export function meanVector(vecs: Float32Array, dims: number, n: number): Float32Array {
  const m = new Float64Array(dims)
  for (let i = 0; i < n; i++) { const o = i * dims; for (let d = 0; d < dims; d++) m[d] += vecs[o + d] }
  const out = new Float32Array(dims); if (n) for (let d = 0; d < dims; d++) out[d] = m[d] / n
  return out
}
/**
 * מרחב משולב. center = ממוצע הספרייה: כשנותנים אותו, הווקטור "ממורכז" (מפחיתים את המרכיב המשותף לכל השירים ומנרמלים מחדש),
 * בלי לבנות עותק: x̂ = (x - m) / |x - m|, וכל המכפלות מחושבות אלגברית מ-x·m ומהנורמה של כל שורה.
 * בלי center: בדיוק כמו קודם (בדיקת זהות ב-test).
 */
export function createSimSpace(vecs: Float32Array, dims: number, ac: Float32Array | null, n: number, w: number, k: number, center: Float32Array | null = null): SimSpace {
  const on = !!ac && w > 0 && k > 0 // כמו buildCombined: בלי סגנונות או בלי כיול, הווקטור לבד
  const A = ACT_DIMS_N
  const a2 = on ? 1 - w : 1, b2 = on ? w * k : 0, c2 = on ? w * (1 - k) : 0
  // מרכוז: x·m ו-|x-m| לכל שורה
  let md: Float32Array | null = null, nr: Float32Array | null = null, mm = 0
  if (center) {
    md = new Float32Array(n); nr = new Float32Array(n)
    for (let d = 0; d < dims; d++) mm += center[d] * center[d]
    for (let i = 0; i < n; i++) {
      let xm = 0, xx = 0; const o = i * dims
      for (let d = 0; d < dims; d++) { const v = vecs[o + d]; xm += v * center[d]; xx += v * v }
      md[i] = xm; nr[i] = Math.sqrt(Math.max(1e-12, xx - 2 * xm + mm))
    }
  }
  const dotE = (x: Float32Array, i: number) => { let s = 0; const o = i * dims; for (let d = 0; d < dims; d++) s += x[d] * vecs[o + d]; return s }
  const dotA = (x: Float32Array, i: number) => { let s = 0; const o = i * A; for (let d = 0; d < A; d++) s += x[d] * ac![o + d]; return s }
  return {
    n, centered: !!center,
    query(rows, weights) {
      const se = new Float64Array(dims), sa = on ? new Float64Array(A) : null
      let m = 0
      rows.forEach((i, k) => {
        const wt = weights ? weights[k] : 1
        m += wt
        const o = i * dims
        if (center) { const inv = wt / nr![i]; for (let d = 0; d < dims; d++) se[d] += (vecs[o + d] - center[d]) * inv }
        else for (let d = 0; d < dims; d++) se[d] += wt * vecs[o + d]
        if (sa) { const p = i * A; for (let d = 0; d < A; d++) sa[d] += wt * ac![p + d] }
      })
      let ee = 0; for (let d = 0; d < dims; d++) ee += se[d] * se[d]
      let aa = 0; if (sa) for (let d = 0; d < A; d++) aa += sa[d] * sa[d]
      const norm = Math.sqrt(a2 * ee + b2 * aa + c2 * m * m) || 1
      const e = new Float32Array(dims); for (let d = 0; d < dims; d++) e[d] = (a2 * se[d]) / norm
      let a: Float32Array | null = null
      if (sa) { a = new Float32Array(A); for (let d = 0; d < A; d++) a[d] = (b2 * sa[d]) / norm }
      let em = 0; if (center) for (let d = 0; d < dims; d++) em += e[d] * center[d]
      return { e, a, c: (c2 * m) / norm, em }
    },
    score(q, i) {
      const es = center ? (dotE(q.e, i) - q.em) / nr![i] : dotE(q.e, i)
      return es + (q.a ? dotA(q.a, i) : 0) + q.c
    },
    pair(i, j) {
      let se = 0; const oi = i * dims, oj = j * dims
      for (let d = 0; d < dims; d++) se += vecs[oi + d] * vecs[oj + d]
      if (center) se = (se - md![i] - md![j] + mm) / (nr![i] * nr![j])
      if (!on) return se
      let sa = 0; const pi = i * A, pj = j * A
      for (let d = 0; d < A; d++) sa += ac![pi + d] * ac![pj + d]
      return a2 * se + b2 * sa + c2
    },
    same(i, j) {
      let s = 0; const oi = i * dims, oj = j * dims
      for (let d = 0; d < dims; d++) s += vecs[oi + d] * vecs[oj + d]
      return s
    },
  }
}

/** ממוצע וסטיית תקן של הדמיון בין זוגות אקראיים: "כמה דומים שני שירים סתם". הבסיס לספים יחסיים */
export function spaceStats(space: SimSpace, pairs = 4000, seed = 777): { mean: number; std: number } {
  const n = space.n
  if (n < 3) return { mean: 0, std: 0 }
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let s1 = 0, s2 = 0, c = 0
  for (let t = 0; t < pairs * 3 && c < pairs; t++) {
    const a = Math.floor(rnd() * n), b = Math.floor(rnd() * n)
    if (a === b) continue
    const x = space.pair(a, b); s1 += x; s2 += x * x; c++
  }
  const mean = c ? s1 / c : 0
  return { mean, std: c ? Math.sqrt(Math.max(0, s2 / c - mean * mean)) : 0 }
}

/** כיול במרחב ממורכז: כמו calibrate, אבל פיזור הווקטור נמדד אחרי המרכוז */
export function calibrateCentered(vecs: Float32Array, dims: number, ac: Float32Array, n: number, has: Uint8Array, center: Float32Array, pairs = 3000): number {
  const ok = new Uint8Array(n); let cnt = 0
  for (let i = 0; i < n; i++) if (has[i]) { ok[i] = 1; cnt++ }
  if (cnt < 20) return 0
  const e = createSimSpace(vecs, dims, null, n, 0, 0, center)
  let seed = 12345
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let s1 = 0, s2 = 0, c = 0
  for (let t = 0; t < pairs * 4 && c < pairs; t++) {
    const a = Math.floor(rnd() * n), b = Math.floor(rnd() * n)
    if (a === b || !ok[a] || !ok[b]) continue
    const x = e.pair(a, b); s1 += x; s2 += x * x; c++
  }
  if (c < 20) return 0
  const mu = s1 / c, se = Math.sqrt(Math.max(0, s2 / c - mu * mu))
  const sa = pairSpread(ac, ACT_DIMS_N, n, has, pairs)
  if (!se || !sa) return 0
  return Math.max(0, Math.min(1, se / sa))
}

/** הווקטור המשולב: [√(1-w)·וקטור, √(w·k)·סגנונות, √(w·(1-k))]. w=0 מחזיר את הווקטור המקורי כמו שהוא.
 *  לא בשימוש בזמן ריצה (createSimSpace נותן אותם ציונים בלי העותק); נשאר כהגדרה ולבדיקות. */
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
