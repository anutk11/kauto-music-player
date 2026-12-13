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
import { harmonySim, HARM_DIMS } from './core'

export const DUP = 0.995

export interface RadioOpts {
  minScore: number        // סף ציון סופי
  maxPerArtist: number    // מקסימום שירים לאמן בתוך החלון
  windowSize: number      // גודל החלון (מספר שירים)
  recentWeight: number    // משקל הדמיון לשירים שנבחרו אחרונים (0..1); השאר = משקל המקור
  topN: number            // מתוך כמה מהטובים בוחרים אקראית
  clusterPenalty: number  // קנס מרבי על מעבר בין סגנונות שהתגלו אוטומטית (0 = כבוי)
  actWeight: number       // משקל 400 הסגנונות של דיסקוגס בדמיון המשולב (0 = הווקטור לבד); נבנה ב-blend.ts
  // מצב 'relative' (ברירת מחדל): ווקטור ממורכז, והסף נמדד בסטיות תקן מעל הדמיון של שני שירים אקראיים בספרייה.
  // כך הסף לא תלוי ב"כמה הכול נראה דומה" (בסגנון שקט כל הציונים נמוכים). 'legacy' = ההתנהגות הקודמת בדיוק, להשוואה
  simMode: 'relative' | 'legacy'
  minZ: number            // הסף במצב יחסי: כמה סטיות תקן מעל זוג אקראי (2 ≈ 2.3% הקרובים ביותר בספרייה)
  tasteWeight: number     // משקל הטעם האישי (קרוב למה שאהבת, רחוק ממה שלא), בסטיות תקן. 0 = כבוי
  skipPenalty: number     // קנס על שיר שדילגת עליו מהר כשהתור הציע אותו (לכל דילוג, עד 2), בסטיות תקן. 0 = כבוי
  harmonyWeight: number   // משקל ההתאמה ההרמונית (סוג סולם/מקאם, כולל רבעי טונים), בסטיות תקן. 0 = כבוי
  liveFilter: boolean     // לא להציע הופעות חיות, אלא אם השיר שהתחלת ממנו הוא הופעה
  liveThr: number         // סף הזיהוי האוטומטי של הופעה (הסתברות). נמוך = מסנן יותר
}
export const RADIO_DEFAULTS: RadioOpts = { minScore: 0.85, maxPerArtist: 2, windowSize: 30, recentWeight: 0.3, topN: 15, clusterPenalty: 0.06, actWeight: 0.2, simMode: 'relative', minZ: 2, tasteWeight: 0.6, skipPenalty: 0.5, harmonyWeight: 0.35, liveFilter: true, liveThr: 0.5 }
/** הגדרות שמורות ישנות (בלי השדות החדשים) מקבלות את ברירות המחדל */
export function normalizeRadioOpts(o: Partial<RadioOpts> | null | undefined): RadioOpts {
  const r = { ...RADIO_DEFAULTS, ...(o || {}) } as RadioOpts
  if (r.simMode !== 'legacy' && r.simMode !== 'relative') r.simMode = 'relative'
  r.liveFilter = (r.liveFilter as any) !== false && (r.liveFilter as any) !== 0 && (r.liveFilter as any) !== '0'
  for (const k of ['minScore', 'maxPerArtist', 'windowSize', 'recentWeight', 'topN', 'clusterPenalty', 'actWeight', 'minZ', 'tasteWeight', 'skipPenalty', 'harmonyWeight', 'liveThr'] as const) if (!Number.isFinite(Number(r[k]))) (r as any)[k] = RADIO_DEFAULTS[k]
  return r
}

/**
 * הספים בפועל. במצב יחסי: סף = ממוצע זוג אקראי + minZ סטיות תקן; ההורדה ההדרגתית ב-0.3 סטיות תקן עד רצפה של +0.8;
 * הקנסות (אותו אמן, פחות אהוב, אשכולות) מוכפלים ביחס הפיזור החדש/הישן, כדי שישפיעו באותה מידה כמו קודם.
 * stats = במרחב שבשימוש; legacyStd = פיזור המרחב הישן (לא ממורכז), לחישוב היחס.
 */
export interface Thresholds { minScore: number; relax: { steps: number[]; floor: number }; penaltyScale: number; unit: number; relative: boolean }
export function thresholdsFor(opts: RadioOpts, stats: { mean: number; std: number } | null, legacyStd: number): Thresholds {
  if (opts.simMode === 'legacy' || !stats || !(stats.std > 0)) return { minScore: opts.minScore, relax: { steps: RELAX_STEPS, floor: RELAX_FLOOR }, penaltyScale: 1, unit: legacyStd || 0.05, relative: false }
  const { mean, std } = stats
  return {
    minScore: mean + opts.minZ * std,
    relax: { steps: [0, 0.3, 0.6, 0.9, 1.2].map((z) => z * std), floor: mean + 0.8 * std },
    penaltyScale: legacyStd > 0 ? std / legacyStd : 1,
    unit: std,
    relative: true,
  }
}

/**
 * התאמה הרמונית: דמיון סוג הסולם/המקאם (לא תלוי בטוניקה) בין שירי המקור לכל מועמד, מנורמל בין המועמדים,
 * כפול harmonyWeight סטיות תקן (עד ±2). רק לשירים שיש להם פרופיל; אחרים לא מושפעים
 */
export function harmonize(cands: RadioCandidate[], seedIdx: number[], harm: Float32Array | null, hasHarm: Uint8Array | null, opts: RadioOpts, unit: number): boolean {
  if (!harm || !hasHarm || opts.harmonyWeight <= 0) return false
  const seeds = seedIdx.filter((i) => hasHarm[i])
  if (!seeds.length) return false
  const H = HARM_DIMS, vals: number[] = [], ks: number[] = []
  cands.forEach((c, k) => {
    if (!hasHarm[c.idx]) return
    let s = 0; for (const si of seeds) s += harmonySim(harm, si * H, harm, c.idx * H)
    vals.push(s / seeds.length); ks.push(k)
  })
  if (vals.length < 6) return false
  let m = 0; for (const v of vals) m += v; m /= vals.length
  let sd = 0; for (const v of vals) sd += (v - m) ** 2; sd = Math.sqrt(sd / vals.length)
  if (sd < 1e-9) return false
  ks.forEach((k, j) => { cands[k].score += Math.max(-2, Math.min(2, (vals[j] - m) / sd)) * opts.harmonyWeight * unit })
  return true
}

/**
 * טעם אישי ודילוגים, על מועמדים שכבר קיבלו ציון:
 * טעם = (דמיון לממוצע מה שאהבת) פחות (דמיון לממוצע מה שסימנת "פחות אהוב"), מנורמל בין המועמדים, כפול tasteWeight סטיות תקן.
 * מתחיל רק מ-5 סימונים, ומקבל משקל מלא ב-20. דילוג מהיר על שיר שהתור הציע: קנס skipPenalty סטיות תקן לכל דילוג (עד 2).
 */
export function personalize(cands: RadioCandidate[], space: SimSpace, likeIdx: number[], disIdx: number[], skipsOf: (idx: number) => number, opts: RadioOpts, unit: number): { taste: boolean } {
  let taste = false
  const nEv = likeIdx.length + disIdx.length
  if (opts.tasteWeight > 0 && nEv >= 5 && cands.length > 5) {
    const ql = likeIdx.length ? space.query(likeIdx.slice(-300)) : null, qd = disIdx.length ? space.query(disIdx.slice(-300)) : null
    const t = cands.map((c) => (ql ? space.score(ql, c.idx) : 0) - (qd ? space.score(qd, c.idx) : 0))
    let m = 0; for (const v of t) m += v; m /= t.length
    let sd = 0; for (const v of t) sd += (v - m) ** 2; sd = Math.sqrt(sd / t.length)
    if (sd > 1e-9) {
      const ramp = Math.min(1, nEv / 20)
      cands.forEach((c, k) => { c.score += Math.max(-2, Math.min(2, (t[k] - m) / sd)) * opts.tasteWeight * ramp * unit })
      taste = true
    }
  }
  if (opts.skipPenalty > 0) for (const c of cands) { const n = skipsOf(c.idx); if (n > 0) c.score -= Math.min(2, n) * opts.skipPenalty * unit }
  return { taste }
}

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

/*
 * זיכרון של כל התור: הציון של מועמד הוא הדמיון לשירים האחרונים (כמו קודם: 5 האחרונים), ועליו תוספת או הורדה לפי הקרבה לפרופיל
 * של כל מה שהושמע בתור הזה (עד 60 שירים, חדש = משקל מלא, ישן דועך בחצי כל 12 שירים; שירי ההתחלה של הרדיו לא יורדים מתחת ל-0.6).
 * הקרבה לפרופיל נמדדת בסטיות תקן מול כל הספרייה (חסום ב-±2), כפול SESSION_WEIGHT סטיות תקן של זוג אקראי, כמו הטעם האישי וההתאמה ההרמונית.
 * כך הספים נשארים באותה משמעות (ממוצע של הרבה שירים "שטוח" ולא היה עובר אותם), והפרופיל רק מעדיף שירים שמתאימים לכל התור.
 * עם 5 שירי מקור או פחות - בדיוק כמו קודם.
 */
export const RECENT_SEEDS = 5
export const SESSION_MAX = 60
export const SESSION_HALF_LIFE = 12
export const SESSION_WEIGHT = 0.4
export function sessionWeights(seedIdx: number[], anchors: Set<number>): number[] {
  const L = seedIdx.length
  return seedIdx.map((i, j) => { const w = Math.pow(0.5, (L - 1 - j) / SESSION_HALF_LIFE); return anchors.has(i) ? Math.max(w, 0.6) : w })
}
/**
 * ציון לכל שיר בספרייה מול שירי המקור (מהישן לחדש). skip(i) = לא לחשב (מוחרג). stats = הדמיון של זוג אקראי במרחב (ממוצע, פיזור)
 * מחזיר את כל השירים שלא דולגו עם הציון שלהם, לא ממוינים
 */
export function scoreBySession(space: SimSpace, seedIdx: number[], anchors: Set<number>, stats: { mean: number; std: number }, skip: (i: number) => boolean): { i: number; s: number }[] {
  const recent = seedIdx.slice(-RECENT_SEEDS)
  const qr = space.query(recent)
  const out: { i: number; s: number }[] = []
  if (seedIdx.length <= RECENT_SEEDS || !(stats.std > 0)) {
    for (let i = 0; i < space.n; i++) if (!skip(i)) out.push({ i, s: space.score(qr, i) })
    return out
  }
  const session = seedIdx.slice(-SESSION_MAX)
  const qs = space.query(session, sessionWeights(session, anchors))
  const ss: number[] = []
  let mu = 0
  for (let i = 0; i < space.n; i++) {
    if (skip(i)) continue
    const a = space.score(qr, i), b = space.score(qs, i)
    out.push({ i, s: a }); ss.push(b); mu += b
  }
  if (!out.length) return out
  mu /= ss.length
  let sd = 0; for (const b of ss) sd += (b - mu) ** 2
  sd = Math.sqrt(sd / ss.length)
  if (!(sd > 1e-9)) return out
  out.forEach((o, k) => { o.s += Math.max(-2, Math.min(2, (ss[k] - mu) / sd)) * SESSION_WEIGHT * stats.std })
  return out
}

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
/**
 * מוציא מהמועמדים עותקים (וקטור זהה) של שירים שכבר בתור או הושמעו לאחרונה. recentIdx = האחרונים בלבד (עד 40), כדי שהבדיקה תהיה זולה;
 * עותקים ישנים יותר נתפסים לפי השם (keyOf)
 */
export function dropCopies<T extends { idx: number }>(space: SimSpace, cands: T[], recentIdx: number[]): T[] {
  const last = recentIdx.slice(-40)
  if (!last.length) return cands
  return cands.filter((c) => !last.some((j) => j !== c.idx && space.same(c.idx, j) >= DUP))
}

/** האם שתי שורות הן עותקים של אותו שיר. dupCache (אופציונלי) שומר תוצאות בין הרצות של אותה בנייה */
function isDupPair(space: SimSpace, a: number, b: number, dupCache?: Map<number, boolean>): boolean {
  const key = a < b ? a * space.n + b : b * space.n + a
  let v = dupCache?.get(key)
  if (v === undefined) { v = space.same(a, b) >= DUP; dupCache?.set(key, v) }
  return v
}

export function buildRadio(space: SimSpace, seedIdx: number[], cands: RadioCandidate[], history: (number | null)[], count: number, opts: RadioOpts, rand: () => number = Math.random, groupOf?: Int16Array, dupCache?: Map<number, boolean>, keyOf?: (idx: number) => string | null): number[] {
  const picked: number[] = []
  // קבוצת הסגנון של המקור: הרוב בין שירי המקור שיש להם קבוצה
  let seedGroup = -1
  if (groupOf) { const cnt = new Map<number, number>(); for (const i of seedIdx) { const g = groupOf[i]; if (g >= 0) cnt.set(g, (cnt.get(g) || 0) + 1) } let m = 0; for (const [g, c] of cnt) if (c > m) { m = c; seedGroup = g } }
  const pool = cands.filter((c) => c.score >= opts.minScore && !(seedGroup >= 0 && groupOf![c.idx] >= 0 && groupOf![c.idx] !== seedGroup))
  const taken = new Set<number>(seedIdx)
  // רשימת "נלקחו" לפי הסדר, ולכל מועמד כמה מהם כבר נבדקו מולו: בכל סבב בודקים רק את מה שנוסף מאז (בלי לחשב שוב את אותם זוגות)
  const takenList = [...taken]
  const checked = new Map<number, number>()
  // אותו שיר בקובץ אחר (קידוד אחר, ולכן וקטור קצת שונה): לפי שם השיר והאמן
  const takenKeys = new Set<string>()
  if (keyOf) for (const i of taken) { const k = keyOf(i); if (k) takenKeys.add(k) }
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
      const ck = keyOf ? keyOf(c.idx) : null
      if (ck && takenKeys.has(ck)) { taken.add(c.idx); takenList.push(c.idx); continue }
      for (let j = checked.get(c.idx) ?? 0; j < takenList.length; j++) if (isDupPair(space, c.idx, takenList[j], dupCache)) { dup = true; break }
      if (dup) { taken.add(c.idx); takenList.push(c.idx); continue } // עותק של שיר שכבר נבחר: לא יחזור בכלל
      checked.set(c.idx, takenList.length)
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
    picked.push(pick.idx); taken.add(pick.idx); takenList.push(pick.idx)
    if (keyOf) { const k = keyOf(pick.idx); if (k) takenKeys.add(k) }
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
export function buildRadioAdaptive(space: SimSpace, seedIdx: number[], cands: RadioCandidate[], history: (number | null)[], count: number, opts: RadioOpts, rand: () => number = Math.random, groupOf?: Int16Array, relax: { steps: number[]; floor: number } = { steps: RELAX_STEPS, floor: RELAX_FLOOR }, keyOf?: (idx: number) => string | null): { picked: number[]; minUsed: number; mode: RadioMode } {
  const need = Math.min(count, 10)
  let best: number[] = [], used = opts.minScore
  const dupCache = new Map<number, boolean>() // זוגות שכבר נבדקו, משותפים לכל שלבי הורדת הסף
  for (const d of relax.steps) {
    const min = Math.max(relax.floor, opts.minScore - d)
    if (d > 0 && min >= used) break // הגענו לרצפה
    const r = buildRadio(space, seedIdx, cands, history, count, { ...opts, minScore: min }, rand, groupOf, dupCache, keyOf)
    if (r.length > best.length) { best = r; used = min }
    if (best.length >= need) break
  }
  if (best.length < need) {
    const r = buildRadio(space, seedIdx, cands, history, count, { ...opts, minScore: -Infinity }, rand, groupOf, dupCache, keyOf)
    if (r.length > best.length) return { picked: r, minUsed: -Infinity, mode: 'nearest' }
  }
  return { picked: best, minUsed: used, mode: used < opts.minScore ? 'relaxed' : 'normal' }
}
