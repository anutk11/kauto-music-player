/*
 * "זרימה": מאפייני המעבר של שיר, מהשמע עצמו (בלי מודל, חלק משנייה):
 *  - איפה הצליל באמת מתחיל ונגמר (בלי שקט בהתחלה ובסוף)
 *  - איפה מתחילה הדעיכה בסוף (fade out), כדי שהמעבר הרך יתחיל שם
 *  - קצב (פעימות לדקה) וביטחון בו, ועוצמה (אנרגיה) של גוף השיר, של ההתחלה ושל הסוף
 * משמש למעבר רך חכם ולסידור התור כך שהמעברים יהיו חלקים (בלי קפיצה חדה בקצב או בעוצמה).
 * המימוש זהה בטלפון: AudioCore.flowFeatures.
 */
import { SAMPLE_RATE } from './core'

export const FLOW_DIMS = 8
export const FLOW_VERSION = 1
/** [0] התחלה (שניות) [1] סוף אמיתי [2] תחילת הדעיכה [3] קצב [4] ביטחון בקצב 0..1 [5] עוצמת הגוף (dB) [6] עוצמת ההתחלה ביחס לגוף [7] עוצמת הסוף ביחס לגוף */
export interface Flow { start: number; end: number; fade: number; bpm: number; conf: number; energy: number; introRel: number; outroRel: number }

const WIN = 800 // 50 מילישניות
const OHOP = 256, OWIN = 512 // מעטפת ההקשות: 62.5 פריימים בשנייה

function median(a: Float64Array, from: number, to: number): number {
  if (to <= from) return 0
  const s = Array.from(a.subarray(from, to)).sort((x, y) => x - y)
  return s[(s.length - 1) >> 1]
}
function pctl(a: Float64Array, q: number): number {
  const s = Array.from(a).sort((x, y) => x - y)
  return s.length ? s[Math.floor(q * (s.length - 1))] : 0
}

/** null לשיר קצר מ-8 שניות או שקט לגמרי */
export function flowFeatures(samples: Float32Array): Float32Array | null {
  const n = samples.length
  const W = Math.floor(n / WIN)
  if (W < 160) return null
  // עוצמה בחלונות של 50 מילישניות
  const db = new Float64Array(W)
  for (let w = 0; w < W; w++) {
    let e = 0
    const o = w * WIN
    for (let i = 0; i < WIN; i++) { const x = samples[o + i]; e += x * x }
    db[w] = 10 * Math.log10(e / WIN + 1e-10)
  }
  const ref = pctl(db, 0.95)
  if (ref < -70) return null
  const thr = Math.max(ref - 40, -70)
  let a = 0; while (a < W && db[a] < thr) a++
  let b = W - 1; while (b > a && db[b] < thr) b--
  if (b - a < 100) return null
  const start = a * WIN / SAMPLE_RATE, end = (b + 1) * WIN / SAMPLE_RATE
  const body = median(db, a, b + 1)
  // דעיכה: עוצמה מוחלקת (שנייה) מהסוף אחורה; תחילת הדעיכה = הנקודה האחרונה שבה העוצמה עוד ברמת הגוף (פחות 6 dB), עד 30 שניות מהסוף
  const S = 20
  const sm = new Float64Array(W)
  let acc = 0
  for (let w = 0; w < W; w++) { acc += db[w]; if (w >= S) acc -= db[w - S]; sm[w] = acc / Math.min(w + 1, S) }
  const lim = Math.max(a, b - 600)
  const bodyS = median(sm, Math.min(a + S, b), b + 1)
  let f = b
  while (f > lim && sm[f] < bodyS - 6) f--
  // תחילת הירידה (לא אמצעה): הנקודה האחרונה לפני כן שבה העוצמה עוד ממש ברמת הגוף, עד 12 שניות אחורה
  if (f < b) { const lim2 = Math.max(lim, f - 240); let g = f; while (g > lim2 && sm[g] < bodyS - 1.5) g--; f = g }
  // sm מאחר בחצי חלון; מתקנים
  f = Math.max(a, Math.min(b, f - (S >> 1)))
  let fade = f * WIN / SAMPLE_RATE
  if (end - fade < 1.5) fade = end
  const tenSec = 200
  const introRel = median(db, a, Math.min(b + 1, a + tenSec)) - body
  const fi = Math.round(fade * SAMPLE_RATE / WIN)
  const outroRel = median(db, Math.max(a, Math.min(fi, b + 1) - tenSec), Math.max(a + 1, Math.min(fi, b + 1))) - body
  const [bpm, conf] = tempo(samples, a * WIN, (b + 1) * WIN)
  return Float32Array.from([start, end, fade, bpm, conf, body, introRel, outroRel])
}

/** קצב: מעטפת הקשות (עלייה בעוצמה של הצליל אחרי הדגשת הגבוהים), אוטוקורלציה בטווח 60-200 לדקה, עם העדפה סביב 120 */
function tempo(samples: Float32Array, from: number, to: number): [number, number] {
  // עד 60 שניות מאמצע השיר
  const maxLen = 60 * SAMPLE_RATE
  if (to - from > maxLen) { const mid = (from + to) >> 1; from = mid - (maxLen >> 1); to = from + maxLen }
  const T = Math.floor((to - from - OWIN) / OHOP)
  if (T < 400) return [0, 0]
  const le = new Float64Array(T)
  for (let t = 0; t < T; t++) {
    const o = from + t * OHOP
    let e = 0
    for (let i = 1; i < OWIN; i++) { const d = samples[o + i] - samples[o + i - 1]; e += d * d }
    le[t] = Math.log(e + 1e-9)
  }
  const on = new Float64Array(T)
  for (let t = 1; t < T; t++) on[t] = Math.max(0, le[t] - le[t - 1])
  // הסרת המגמה המקומית (ממוצע נע של חצי שנייה)
  const M = 16
  const det = new Float64Array(T)
  let s = 0
  for (let t = 0; t < T; t++) { s += on[t]; if (t >= M) s -= on[t - M]; det[t] = on[t] - s / Math.min(t + 1, M) }
  let e0 = 0
  for (let t = 0; t < T; t++) e0 += det[t] * det[t]
  if (e0 <= 0) return [0, 0]
  const fps = SAMPLE_RATE / OHOP
  const lo = Math.floor(fps * 60 / 200), hi = Math.ceil(fps * 60 / 60)
  const ac = new Float64Array(hi + 2)
  for (let L = lo - 1; L <= hi + 1; L++) { let x = 0; for (let t = L; t < T; t++) x += det[t] * det[t - L]; ac[L] = x / e0 }
  let best = -1, bw = -Infinity
  for (let L = lo; L <= hi; L++) {
    const bpm = 60 * fps / L
    const w = ac[L] * Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 1.0, 2))
    if (w > bw && ac[L] >= ac[L - 1] && ac[L] >= ac[L + 1]) { bw = w; best = L }
  }
  if (best < 0) return [0, 0]
  // עידון בין הדגימות (פרבולה)
  const y0 = ac[best - 1], y1 = ac[best], y2 = ac[best + 1], den = y0 - 2 * y1 + y2
  const off = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0
  const bpm = 60 * fps / (best + off)
  return [Math.round(bpm * 10) / 10, Math.max(0, Math.min(1, y1))]
}

export function flowOf(f: Float32Array | ArrayLike<number> | null | undefined, o = 0): Flow | null {
  if (!f || f.length < o + FLOW_DIMS || !(f[o + 1] > 0)) return null
  return { start: f[o], end: f[o + 1], fade: f[o + 2], bpm: f[o + 3], conf: f[o + 4], energy: f[o + 5], introRel: f[o + 6], outroRel: f[o + 7] }
}

/** הפרש קצב "מוזיקלי": חצי/כפול נחשבים קרובים. 0 = זהה, 1 = הפרש של אוקטבה שלמה (או לא ידוע) */
export function tempoGap(a: Flow | null, b: Flow | null): number {
  if (!a || !b || a.bpm <= 0 || b.bpm <= 0 || a.conf < 0.1 || b.conf < 0.1) return 0.25
  const r = Math.abs(Math.log2(a.bpm / b.bpm))
  return Math.min(r, Math.abs(r - 1), Math.abs(r + 1)) * 2 // 0..1
}

/** כמה מחוספס המעבר מ-a ל-b: קפיצה בקצב, וקפיצה בעוצמה (סוף של a מול התחלה של b). 0 = חלק */
export function transitionCost(a: Flow | null, b: Flow | null): number {
  if (!a || !b) return 0.3
  const ea = a.energy + Math.max(-12, a.outroRel), eb = b.energy + Math.max(-12, b.introRel)
  const de = Math.min(1, Math.abs(ea - eb) / 12)
  return 0.6 * tempoGap(a, b) + 0.4 * de
}

/**
 * סידור מחדש של רשימת שירים לפי חלקות המעברים, בלי לשנות הרבה את הסדר המקורי (לפי ההתאמה):
 * בכל צעד בוחרים מבין `look` הבאים בתור את זה שהמעבר אליו הכי חלק, עם קנס קטן על דילוג קדימה.
 */
export function orderByFlow<T>(items: T[], prev: Flow | null, flowOfItem: (t: T) => Flow | null, look = 3): T[] {
  if (items.length < 3) return items.slice()
  const rest = items.slice(), out: T[] = []
  let last = prev
  while (rest.length) {
    let bi = 0, bc = Infinity
    for (let j = 0; j < Math.min(look, rest.length); j++) {
      const c = transitionCost(last, flowOfItem(rest[j])) + 0.08 * j
      if (c < bc) { bc = c; bi = j }
    }
    const [t] = rest.splice(bi, 1)
    out.push(t)
    last = flowOfItem(t) ?? last
  }
  return out
}

/** משקל הקצב בהתאמה (כמה "סטיות תקן" מקבל הפרש קצב מלא). קטן בכוונה: הצליל הוא העיקר, הקצב רק מכריע בין דומים */
export const RHYTHM_WEIGHT = 0.35
/** קנס קטן לשירים שהקצב שלהם רחוק מהקצב של השירים האחרונים (חצי/כפול נחשבים קרובים). רק כשהקצב ידוע בשניהם */
export function rhythmize(cands: { idx: number; score: number }[], seeds: (Flow | null)[], flowOfIdx: (i: number) => Flow | null, unit: number, weight = RHYTHM_WEIGHT) {
  const sf = seeds.filter((f): f is Flow => !!f && f.bpm > 0 && f.conf >= 0.15)
  if (!weight || !sf.length) return
  for (const c of cands) {
    const f = flowOfIdx(c.idx)
    if (!f || !(f.bpm > 0) || f.conf < 0.15) continue
    let g = 0
    for (const s of sf) g += tempoGap(s, f)
    c.score -= (g / sf.length) * weight * unit
  }
}
