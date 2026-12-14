/*
 * חיפוש סלחני (משותף למחשב ולטלפון):
 *  - מתעלם מניקוד, מגרש/גרשיים ופיסוק, מאותיות סופיות (ם=מ), מכתיב מלא/חסר (וו/יי כפולים) ומאותיות גדולות/קטנות
 *  - מזהה הקלדה בשפה הלא נכונה במקלדת (למשל "תםמש" במקום "omer", או "ugkho" במקום "עגלי")
 *  - סלחן לשגיאות הקלדה: אות חסרה, מיותרת, מוחלפת או שתי אותיות בסדר הפוך
 * הדירוג: התאמה מדויקת > תחילת מילה > בתוך מילה > עם שגיאת הקלדה.
 */

const NIQQUD = /[֑-ׇ]/g
const FINALS: Record<string, string> = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' }

/** נרמול לחיפוש */
export function norm(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(NIQQUD, '')
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .replace(/["'`׳״’‘“”]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/וו/g, 'ו').replace(/יי/g, 'י')
    .trim()
}

// מקלדת עברית תקנית מול אנגלית
const EN = "qwertyuiopasdfghjkl;'zxcvbnm,./"
const HE = "/'קראטוןםפשדגכעיחלךף,זסבהנמצתץ."
const toHe = new Map<string, string>(), toEn = new Map<string, string>()
for (let i = 0; i < EN.length; i++) { toHe.set(EN[i], HE[i]); toEn.set(HE[i], EN[i]) }
// "w" ו-"," באנגלית הם גרש ופסיק בעברית - לא אותיות; ההמרה ההפוכה לאותיות עבריות בלבד
const swap = (q: string, m: Map<string, string>) => [...q.toLowerCase()].map((c) => m.get(c) ?? c).join('')

/** גרסאות של השאילתה: כמו שהיא, וכאילו הוקלדה בשפה השנייה של המקלדת (רק אם רובה אותיות של השפה הראשונה) */
export function queryVariants(q: string): string[] {
  const out = [norm(q)]
  const letters = [...q.toLowerCase()].filter((c) => /\p{L}/u.test(c))
  const latin = letters.filter((c) => /[a-z]/.test(c)).length, heb = letters.filter((c) => /[א-ת]/.test(c)).length
  if (latin >= 2 && latin >= letters.length * 0.8) out.push(norm(swap(q, toHe)))
  if (heb >= 2 && heb >= letters.length * 0.8) out.push(norm(swap(q, toEn)))
  return [...new Set(out.filter(Boolean))]
}

/** מרחק עריכה (כולל החלפת שתי אותיות סמוכות), עם עצירה מוקדמת מעל max */
export function editDistance(a: string, b: string, max: number): number {
  const n = a.length, m = b.length
  if (Math.abs(n - m) > max) return max + 1
  let p2 = new Array(m + 1).fill(0), p1 = Array.from({ length: m + 1 }, (_, j) => j), cur = new Array(m + 1).fill(0)
  for (let i = 1; i <= n; i++) {
    cur[0] = i
    let rowMin = cur[0]
    for (let j = 1; j <= m; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + c)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1)
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    const t = p2; p2 = p1; p1 = cur; cur = t
  }
  return p1[m]
}

const allowedTypos = (len: number) => (len <= 2 ? 0 : len <= 5 ? 1 : 2)

/** כמה מילה מהשאילתה מתאימה לשדה (מנורמל, מפוצל למילים). 0 = לא */
function tokenScore(tok: string, field: string, words: string[], typos: boolean): number {
  if (!tok) return 0
  for (const w of words) { if (w === tok) return 10; }
  for (const w of words) { if (w.startsWith(tok)) return 8 }
  if (field.includes(tok)) return 6
  const k = typos ? allowedTypos(tok.length) : 0
  if (!k) return 0
  let best = 0
  for (const w of words) {
    if (w.length < 2) continue
    // מילה שלמה עם שגיאה, או תחילת מילה עם שגיאה (בזמן הקלדה)
    const d = editDistance(tok, w, k)
    if (d <= k) best = Math.max(best, 5 - d)
    else if (w.length > tok.length) { const dp = editDistance(tok, w.slice(0, tok.length), k); if (dp <= k) best = Math.max(best, 4 - dp) }
  }
  return best
}

export interface Prepared { text: string; words: string[] }
export const prep = (s: string): Prepared => { const text = norm(s); return { text, words: text.split(' ').filter(Boolean) } }

/** ציון התאמה של שאילתה (מגרסאותיה) לכמה שדות של פריט. 0 = לא מתאים. כל מילה בשאילתה צריכה להתאים לאחד השדות */
export function matchScore(variants: string[], fields: Prepared[], typos = true): number {
  let best = 0
  for (const v of variants) {
    const toks = v.split(' ').filter(Boolean)
    if (!toks.length) continue
    let sum = 0, okAll = true
    for (const t of toks) {
      let s = 0
      for (const f of fields) { const x = tokenScore(t, f.text, f.words, typos); if (x > s) s = x }
      if (!s) { okAll = false; break }
      sum += s
    }
    if (!okAll) continue
    let score = sum / toks.length
    // בונוס: כל השאילתה כרצף אחד בשדה (ובמיוחד בתחילתו / שוויון מלא)
    for (const f of fields) { if (f.text === v) score += 6; else if (f.text.startsWith(v)) score += 4; else if (f.text.includes(v)) score += 2 }
    // גרסה מהמקלדת השנייה: מעט פחות מהשאילתה כמו שהיא
    if (v !== variants[0]) score -= 0.5
    if (score > best) best = score
  }
  return best
}

/** סינון ודירוג רשימה */
export function fuzzyFilter<T>(query: string, items: T[], fieldsOf: (t: T) => Prepared[], limit: number): T[] {
  const variants = queryVariants(query)
  if (!variants.length) return []
  // קודם בלי שגיאות הקלדה (מהיר); רק אם יש מעט תוצאות - גם עם שגיאות
  let scored: { t: T; s: number; i: number }[] = []
  items.forEach((t, i) => { const s = matchScore(variants, fieldsOf(t), false); if (s > 0) scored.push({ t, s, i }) })
  if (scored.length < Math.min(limit, 12)) {
    scored = []
    items.forEach((t, i) => { const s = matchScore(variants, fieldsOf(t), true); if (s > 0) scored.push({ t, s, i }) })
  }
  scored.sort((a, b) => b.s - a.s || a.i - b.i)
  return scored.slice(0, limit).map((x) => x.t)
}

/** מטמון של שדות מנורמלים לפי מחרוזת (נבנה פעם אחת לכל שם) */
export function prepCache() {
  const m = new Map<string, Prepared>()
  return (s: string | null | undefined): Prepared => {
    const k = s || ''
    let p = m.get(k)
    if (!p) { p = prep(k); if (m.size > 200000) m.clear(); m.set(k, p) }
    return p
  }
}
