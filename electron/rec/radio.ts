/*
 * תור חכם (רדיו): ליבה טהורה, בלי Electron ובלי מסד נתונים, כדי שאפשר יהיה להעתיק אותה כמו שהיא ל-Kotlin.
 * הקורא (scanner.ts) מכין את המועמדים: הציון הסופי שלהם (דמיון לשיר המקור פחות קנסות) והאמן של כל אחד.
 *
 * כללים:
 *  - סף: מועמד עם ציון סופי מתחת ל-minScore לא נכנס לתור בכלל.
 *  - נגד סחף: הבחירה משלבת את הדמיון למקור (משקל גבוה) עם הדמיון לשירים שנבחרו אחרונים (משקל נמוך), והסף נקבע תמיד מול המקור.
 *  - אמן: לא פעמיים ברצף, ולא יותר מ-maxPerArtist בכל חלון של windowSize שירים (כולל מה שכבר הושמע).
 *  - קבוצות סגנון (בהגדרת המשתמש, לפי אמנים): אם שיר המקור שייך לקבוצה, שירים ששייכים לקבוצה אחרת לא נכנסים. שירים בלי קבוצה מסווגים לפי הקרבה למרכזי הקבוצות, ואם הסיווג לא חד-משמעי הם מותרים.
 *  - שירים זהים (דמיון ≥ DUP) לשיר שכבר נבחר או לשיר המקור נחשבים אותו שיר ומדולגים.
 *  - הבחירה אקראית משוקללת מתוך הטובים ביותר, כדי שהתור לא יהיה צפוי.
 */
import { dot } from './core'
import type { SimSpace } from './blend'

export const DUP = 0.995

export interface RadioOpts {
  minScore: number        // סף ציון סופי
  maxPerArtist: number    // מקסימום שירים לאמן בתוך החלון
  windowSize: number      // גודל החלון (מספר שירים)
  recentWeight: number    // משקל הדמיון לשירים שנבחרו אחרונים (0..1); השאר = משקל המקור
  topN: number            // מתוך כמה מהטובים בוחרים אקראית
  clusterPenalty: number  // קנס מרבי על מעבר בין סגנונות שהתגלו אוטומטית (0 = כבוי)
  actWeight: number       // משקל 400 הסגנונות של דיסקוגס בדמיון המשולב (0 = הווקטור לבד); נבנה ב-blend.ts
}

export const RADIO_DEFAULTS: RadioOpts = { minScore: 0.85, maxPerArtist: 2, windowSize: 30, recentWeight: 0.3, topN: 15, clusterPenalty: 0.06, actWeight: 0.2 }

/**
 * קבוצת סגנון לכל שיר: ממוינים (labeled >= 0) נשארים כמו שהם; לשאר, הקבוצה הקרובה ביותר (לפי מרכז הקבוצה) אם היא מובילה על השנייה
 * בלפחות margin, אחרת -1. קבוצה שיש בה פחות מ-minPerGroup שירים מסומנים לא נחשבת (אין מספיק דוגמאות למרכז אמין).
 */
export function assignGroups(vecs: Float32Array, dims: number, n: number, labeled: Int16Array, nGroups: number, minPerGroup = 10, margin = 0.005): Int16Array {
  const cent: (Float32Array | null)[] = []
  for (let g = 0; g < nGroups; g++) {
    const c = new Float32Array(dims); let cnt = 0
    for (let i = 0; i < n; i++) if (labeled[i] === g) { const v = vecs.subarray(i * dims, (i + 1) * dims); for (let d = 0; d < dims; d++) c[d] += v[d]; cnt++ }
    if (cnt < minPerGroup) { cent.push(null); continue }
    let nn = 0; for (let d = 0; d < dims; d++) nn += c[d] * c[d]; nn = Math.sqrt(nn) || 1
    for (let d = 0; d < dims; d++) c[d] /= nn
    cent.push(c)
  }
  const out = new Int16Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    if (labeled[i] >= 0) { out[i] = cent[labeled[i]] ? labeled[i] : -1; continue }
    let best = -1, bs = -2, second = -2
    const v = vecs.subarray(i * dims, (i + 1) * dims)
    for (let g = 0; g < nGroups; g++) { const c = cent[g]; if (!c) continue; const s = dot(c, v); if (s > bs) { second = bs; bs = s; best = g } else if (s > second) second = s }
    if (best >= 0 && (second === -2 || bs - second >= margin)) out[i] = best
  }
  return out
}

export interface RadioCandidate { idx: number; artistId: number | null; score: number }

/**
 * @param vecs        כל הווקטורים (מנורמלים), שורה לכל שיר
 * @param dims        אורך וקטור
 * @param seedIdx     אינדקסי שירי המקור (נספרים כ"כבר נבחרו" לצורך כפילויות)
 * @param cands       מועמדים שכבר סוננו מעל הסף ושאינם מוחרגים
 * @param history     אמנים של השירים שהושמעו לאחרונה (מהישן לחדש), לחלון האמנים
 * @param count       כמה שירים לבחור
 * @param rand        מחולל אקראי (להזרקה בבדיקות)
 * @returns אינדקסי השירים שנבחרו, לפי הסדר (יכול להיות פחות מ-count אם נגמרו מועמדים כשירים)
 */
export function buildRadio(space: SimSpace, seedIdx: number[], cands: RadioCandidate[], history: (number | null)[], count: number, opts: RadioOpts, rand: () => number = Math.random, groupOf?: Int16Array): number[] {
  const picked: number[] = []
  // קבוצת הסגנון של המקור: הרוב בין שירי המקור שיש להם קבוצה
  let seedGroup = -1
  if (groupOf) { const cnt = new Map<number, number>(); for (const i of seedIdx) { const g = groupOf[i]; if (g >= 0) cnt.set(g, (cnt.get(g) || 0) + 1) } let m = 0; for (const [g, c] of cnt) if (c > m) { m = c; seedGroup = g } }
  const pool = cands.filter((c) => c.score >= opts.minScore && !(seedGroup >= 0 && groupOf![c.idx] >= 0 && groupOf![c.idx] !== seedGroup))
  const taken = new Set<number>(seedIdx)
  const win: (number | null)[] = history.slice(-opts.windowSize)

  while (picked.length < count && pool.length) {
    // הדמיון לשירים האחרונים שנבחרו (או למקור, אם עוד לא נבחר כלום)
    const recentIds = picked.length ? picked.slice(-3) : seedIdx.slice(-3)
    const rc = space.query(recentIds)

    const last = win.length ? win[win.length - 1] : undefined
    const perArtist = new Map<number, number>()
    for (const a of win) if (a != null) perArtist.set(a, (perArtist.get(a) || 0) + 1)

    const scored: { c: RadioCandidate; s: number }[] = []
    for (const c of pool) {
      if (taken.has(c.idx)) continue
      if (c.artistId != null && (c.artistId === last || (perArtist.get(c.artistId) || 0) >= opts.maxPerArtist)) continue
      let dup = false
      for (const t of taken) if (space.pair(c.idx, t) >= DUP) { dup = true; break }
      if (dup) { taken.add(c.idx); continue } // עותק של שיר שכבר נבחר: לא יחזור בכלל
      scored.push({ c, s: (1 - opts.recentWeight) * c.score + opts.recentWeight * space.score(rc, c.idx) })
    }
    if (!scored.length) break
    scored.sort((a, b) => b.s - a.s)
    const top = scored.slice(0, opts.topN)
    const floor = top[top.length - 1].s
    const w = top.map((t) => (t.s - floor + 0.02) ** 2)
    let r = rand() * w.reduce((a, b) => a + b, 0), k = 0
    while (k < w.length - 1 && (r -= w[k]) > 0) k++
    const pick = top[k].c
    picked.push(pick.idx); taken.add(pick.idx)
    win.push(pick.artistId); if (win.length > opts.windowSize) win.shift()
  }
  return picked
}

/**
 * כמו buildRadio, אבל אם מעל הסף יש מעט מדי שירים (למשל סגנון שקט שבו הציונים נמוכים, או אמן שכל הקרובים אליו הם שלו ומוגבלים במכסת האמן),
 * מורידים את הסף בהדרגה (עד RELAX_FLOOR) במקום לחזור לשירים אקראיים או לאותו אמן. מגבלות האמן וקבוצות הסגנון נשארות בכל שלב.
 * אם גם אחרי ההורדה אין מספיק, לוקחים את הקרובים ביותר מתוך המועמדים (שכבר ממוינים לפי דמיון למקור) בלי סף בכלל:
 * עדיף שיר קרוב-יחסית מאותו סגנון מאשר שיר אקראי מאמן אחר.
 * @returns minUsed: הסף שבו נבחרו השירים בפועל; mode: 'normal' | 'relaxed' (הסף הורד) | 'nearest' (בלי סף)
 */
export const RELAX_STEPS = [0, 0.03, 0.06, 0.09, 0.12]
export const RELAX_FLOOR = 0.65
export type RadioMode = 'normal' | 'relaxed' | 'nearest'
export function buildRadioAdaptive(space: SimSpace, seedIdx: number[], cands: RadioCandidate[], history: (number | null)[], count: number, opts: RadioOpts, rand: () => number = Math.random, groupOf?: Int16Array): { picked: number[]; minUsed: number; mode: RadioMode } {
  const need = Math.min(count, 10)
  let best: number[] = [], used = opts.minScore
  for (const d of RELAX_STEPS) {
    const min = Math.max(RELAX_FLOOR, opts.minScore - d)
    if (d > 0 && min >= used) break // הגענו לרצפה
    const r = buildRadio(space, seedIdx, cands, history, count, { ...opts, minScore: min }, rand, groupOf)
    if (r.length > best.length) { best = r; used = min }
    if (best.length >= need) break
  }
  if (best.length < need) {
    const r = buildRadio(space, seedIdx, cands, history, count, { ...opts, minScore: -Infinity }, rand, groupOf)
    if (r.length > best.length) return { picked: r, minUsed: -Infinity, mode: 'nearest' }
  }
  return { picked: best, minUsed: used, mode: used < opts.minScore ? 'relaxed' : 'normal' }
}
