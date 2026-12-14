/*
 * זיהוי אמנים כפולים. פונקציה טהורה (בלי electron / fs), משותפת למחשב ולטלפון ונבדקת בנפרד.
 *
 * סוגי הצעות:
 *  - similar: אותו אמן בכתיב אחר - שגיאת כתיב, שם חלקי ("עידן רייכל" / "הפרויקט של עידן רייכל"), תואר ("הרב X" / "X"),
 *    ניקוד, אותיות סופיות וגרשיים, או אותה רשימת זמרים בסדר/סימן אחר ("א & ב" / "ב, א")
 *  - translit: אותו שם בעברית ובאנגלית ("ישי ריבו" / "Ishay Ribo"), לפי שלד העיצורים
 *  - duet: שם של 2-3 זמרים יחד ("א & ב", "א feat. ב", "א עם ב", "א ו-ב") שבו לפחות אחד הזמרים קיים כאמן בספרייה:
 *    מוצע לצרף את השירים לזמר הראשון שקיים (ואפשר לבחור זמר אחר מהרשימה). 4 זמרים ומעלה (מקהלה, אוסף) - לא מוצע.
 *
 * עקרונות נגד "קבוצות ענק" של אמנים לא קשורים:
 *  1. בלי שרשרת: כל קבוצה נבנית סביב "עוגן" (האמן עם הכי הרבה שירים), וחברים בה רק אמנים דומים לעוגן עצמו.
 *  2. "השם הקצר כלול בארוך" רק אם בארוך יש לכל היותר 2 מילים נוספות, ואף פעם לא כשהשם הארוך הוא רשימת זמרים.
 *  3. שגיאות כתיב (דמיון 0.82) ושם בשתי שפות: רק לשמות עם אותו מספר מילים, ולא לרשימות.
 */
import { norm } from './rec/fuzzy'

export interface ArtistRow { id: number; name: string; track_count: number }
export type DupKind = 'similar' | 'translit' | 'duet'
export interface DupResult { artists: ArtistRow[]; kind: DupKind; alts?: ArtistRow[] }

/** מפתח השוואה (תאימות לאחור) */
export const normKey = (s: string): string => norm(s)

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
const similarity = (a: string, b: string) => { const m = Math.max(a.length, b.length); return m === 0 ? 1 : 1 - levenshtein(a, b) / m }

/* ----------------------------- תארים ----------------------------- */
// תארים שלא משנים את זהות האמן. "מקהלת" ו"להקת" לא כאן: "מקהלת X" זה לא X
const TITLES = new Set(['הרב', 'רבי', 'ר', 'הרר', 'הגאון', 'האדמור', 'אדמור', 'החזן', 'חזן', 'הזמר', 'הזמרת', 'הפייטן', 'פייטן', 'המנצח', 'דר', 'פרופ',
  'rabbi', 'rav', 'reb', 'r', 'cantor', 'chazzan', 'chazan', 'hazzan', 'the', 'dj', 'mc', 'dr', 'prof'])
const stripTitles = (tokens: string[]) => { let i = 0; while (i < tokens.length - 1 && TITLES.has(tokens[i])) i++; return tokens.slice(i) }

/* ----------------------------- רשימת זמרים ----------------------------- */
// מפרידים בטוחים (בשם עצמו, לפני נרמול). " x " רק באנגלית ורק כמילה נפרדת
// (ב-JavaScript \b לא עובד עם אותיות עבריות, לכן המילים העבריות מוקפות ברווחים)
const SPLIT_RE = /\s*(?:,|;|&|\+|\/|\||\s[xX×]\s|\bfeat\b\.?|\bft\b\.?|\bfeaturing\b|\bvs\b\.?|\bwith\b|\s(?:מארחת? את|מארחת?|בהשתתפות|בשיתוף|עם)\s|\sו[-־])\s*/i
// סוגריים: "שיר (feat. X)" מופיע לפעמים גם בשם האמן
const PAREN_FEAT_RE = /[(\[]\s*(?:feat\.?|ft\.?|featuring|עם|בהשתתפות)\s*([^)\]]+)[)\]]/i
export function splitArtists(name: string): string[] {
  let s = name || ''
  const extra: string[] = []
  const m = PAREN_FEAT_RE.exec(s)
  if (m) { extra.push(m[1]); s = s.replace(m[0], ' ') }
  return [...s.split(SPLIT_RE), ...extra.flatMap((x) => x.split(SPLIT_RE))].map((x) => x.trim()).filter((x) => norm(x).length > 0)
}

/* ----------------------------- שלד עיצורים (עברית/אנגלית) ----------------------------- */
const HE: Record<string, string> = { 'ב': 'B', 'ג': 'G', 'ד': 'D', 'ז': 'Z', 'ח': 'K', 'ט': 'T', 'כ': 'K', 'ל': 'L', 'מ': 'M', 'נ': 'N', 'ס': 'S', 'פ': 'P', 'צ': 'Z', 'ק': 'K', 'ר': 'R', 'ש': 'S', 'ת': 'T' }
const EN: Record<string, string> = { b: 'B', v: 'B', c: 'K', d: 'D', f: 'P', p: 'P', g: 'G', j: 'G', k: 'K', q: 'K', l: 'L', m: 'M', n: 'N', r: 'R', s: 'S', t: 'T', z: 'Z', x: 'KS' }
/** שלד העיצורים של שם (אחרי נרמול), כך ש"ישי ריבו" ו-"ishay ribo" נותנים אותו שלד (SRB). א, ה, ו, י, ע ותנועות לא נספרים */
export function skeleton(key: string): string {
  let out = ''
  if (/[א-ת]/.test(key)) { for (const c of key) out += HE[c] ?? '' }
  else {
    const s = key.replace(/sch/g, 'S').replace(/sh/g, 'S').replace(/[ck]h/g, 'K').replace(/ck/g, 'K').replace(/t[zs]/g, 'Z').replace(/ph/g, 'P').replace(/th/g, 'T').replace(/gh/g, 'G')
    for (const c of s) out += c === 'S' || c === 'K' || c === 'Z' || c === 'P' || c === 'T' || c === 'G' ? c : (EN[c] ?? '')
  }
  return out.replace(/(.)\1+/g, '$1')
}
const scriptOf = (key: string): 'he' | 'lat' | '' => { const he = /[א-ת]/.test(key), lat = /[a-z]/.test(key); return he && !lat ? 'he' : lat && !he ? 'lat' : '' }
/** אותו שם בשתי שפות: שלד העיצורים זהה מילה במילה, או קרוב מספיק בסך הכול */
function translitMatch(a: string[], b: string[]): boolean {
  if (a.length !== b.length || a.some((x) => !x) || b.some((x) => !x)) return false
  const A = a.join(''), B = b.join('')
  if (A.length < 3 || B.length < 3) return false
  if (A === B) return A.length >= 4 || a.length >= 2 // 3 עיצורים: רק בשם של שתי מילים לפחות ("ישי ריבו")
  const d = levenshtein(A, B), L = Math.min(A.length, B.length)
  return L <= 4 ? false : L <= 6 ? d <= 1 : d <= 2
}

/* ----------------------------- השוואה ----------------------------- */
interface Item { row: ArtistRow; key: string; tokens: string[]; core: string; coreTokens: string[]; isList: boolean; parts: string[]; skel: string[]; script: 'he' | 'lat' | '' }

function prepItem(row: ArtistRow): Item {
  const key = norm(row.name)
  const tokens = key.split(' ').filter(Boolean)
  const coreTokens = stripTitles(tokens)
  const parts = splitArtists(row.name)
  const core = coreTokens.join(' ')
  return { row, key, tokens, core, coreTokens, isList: parts.length >= 2, parts, skel: coreTokens.map(skeleton), script: scriptOf(core) }
}

function isSimilar(a: Item, b: Item): boolean {
  if (!a.key || !b.key) return false
  if (a.key === b.key || (a.core && a.core === b.core)) return true
  if (a.isList || b.isList) {
    // אותה רשימת זמרים בסדר או בסימן אחר
    if (a.isList && b.isList && a.parts.length === b.parts.length) {
      const k = (it: Item) => it.parts.map((p) => stripTitles(norm(p).split(' ')).join(' ')).sort().join('|')
      return k(a) === k(b)
    }
    return false
  }
  const [sm, lg] = a.core.length <= b.core.length ? [a, b] : [b, a]
  // השם הקצר כלול בארוך, עם עד 2 מילים נוספות
  if (sm.core.length >= 5 && lg.coreTokens.length - sm.coreTokens.length <= 2 && sm.coreTokens.every((t) => lg.coreTokens.includes(t))) return true
  // שגיאת כתיב
  if (a.coreTokens.length === b.coreTokens.length && Math.min(a.core.length, b.core.length) >= 4 && similarity(a.core, b.core) >= 0.82) return true
  return false
}

export interface DupOptions {
  /** האם המשתמש כבר קבע שהזוג הזה שונה */
  blocked?: (idA: number, idB: number) => boolean
  /** normal: בלי זוגות שהופרדו. separated: רק זוגות דומים שהמשתמש הפריד (לבדיקה חוזרת) */
  mode?: 'normal' | 'separated'
  /** מספר הזמרים המרבי בשם משותף שעוד מוצע לצירוף (ברירת מחדל 3) */
  maxSingers?: number
}

export function findDuplicateArtists(rows: ArtistRow[], opts: DupOptions = {}): DupResult[] {
  const { blocked, mode = 'normal', maxSingers = 3 } = opts
  const items: Item[] = rows.map(prepItem)
  const pass = (A: Item, B: Item) => { const isBlocked = !!blocked && blocked(A.row.id, B.row.id); return mode === 'normal' ? !isBlocked : isBlocked }

  // אמנים "בודדים" (לא רשימה) לפי השם המנורמל, לחיפוש הזמרים שבשמות משותפים
  let byCore = new Map<string, number>()
  const indexSingles = () => {
    byCore = new Map()
    items.forEach((it, i) => { if (it.isList || !it.core) return; const prev = byCore.get(it.core); if (prev === undefined || items[prev].row.track_count < it.row.track_count) byCore.set(it.core, i) })
  }
  indexSingles()
  // "א ו-ב" בלי מקף ("ישי ריבו ומוטי שטיינמץ"): רשימה רק אם שני הצדדים הם אמנים קיימים
  let vav = false
  for (const it of items) {
    if (it.isList) continue
    for (let k = 1; k < it.tokens.length; k++) {
      const t = it.tokens[k]
      if (t.length < 3 || t[0] !== 'ו') continue
      const left = it.tokens.slice(0, k).join(' '), right = [t.slice(1), ...it.tokens.slice(k + 1)].join(' ')
      if (byCore.has(stripTitles(left.split(' ')).join(' ')) && byCore.has(stripTitles(right.split(' ')).join(' '))) { it.isList = true; it.parts = [left, right]; vav = true; break }
    }
  }
  if (vav) indexSingles()
  const singles = items.map((it, i) => ({ it, i })).filter((x) => !x.it.isList && x.it.core)
  const byPre = new Map<string, number[]>(), bySk = new Map<string, number[]>()
  const push = (m: Map<string, number[]>, k: string, i: number) => { const a = m.get(k); if (a) a.push(i); else m.set(k, [i]) }
  for (const { it, i } of singles) { push(byPre, it.coreTokens.length + ':' + it.core.slice(0, 2), i); if (it.script) push(bySk, it.coreTokens.length + ':' + it.skel.join('').slice(0, 2), i) }
  /** זמר מתוך שם משותף -> אמן קיים (אותו שם, תואר, שגיאת כתיב קטנה, או השם בשפה השנייה) */
  const resolveCache = new Map<string, number | undefined>()
  const resolve = (part: string): number | undefined => {
    if (resolveCache.has(part)) return resolveCache.get(part)
    const p = prepItem({ id: -1, name: part, track_count: 0 })
    let best: number | undefined = p.core ? byCore.get(p.core) : undefined
    if (best === undefined && p.core) {
      let bs = 0
      const cands = byPre.get(p.coreTokens.length + ':' + p.core.slice(0, 2)) || []
      if (cands.length <= 300) for (const i of cands) { // קבוצה ענקית (תחילית נפוצה): לא מועיל ואיטי
        const c = items[i].core
        if (Math.min(c.length, p.core.length) < 4) continue
        if (Math.abs(c.length - p.core.length) > c.length * 0.15) continue
        const sim = similarity(c, p.core); if (sim >= 0.86 && sim > bs) { bs = sim; best = i }
      }
      const sk = bySk.get(p.coreTokens.length + ':' + p.skel.join('').slice(0, 2)) || []
      if (best === undefined && p.script && sk.length <= 300) for (const i of sk) {
        if (items[i].script && items[i].script !== p.script && translitMatch(p.skel, items[i].skel)) { best = i; break }
      }
    }
    resolveCache.set(part, best)
    return best
  }
  // לכל רשימה (2 עד maxSingers זמרים): הזמרים שנמצאו בספרייה, לפי הסדר בשם
  const listRes = new Map<number, number[]>()
  items.forEach((it, i) => {
    if (!it.isList || it.parts.length > maxSingers) return
    const r: number[] = []
    for (const p of it.parts) { const x = resolve(p); if (x !== undefined && x !== i && !r.includes(x)) r.push(x) }
    if (r.length) listRes.set(i, r)
  })

  // דליים: משווים רק זוגות שחולקים מילה, או 3 תווים ראשונים/אחרונים, או שלד עיצורים דומה (במקום כל זוג: ריבועי ואיטי)
  const buckets = new Map<string, number[]>()
  const addTo = (k: string, i: number) => { let b = buckets.get(k); if (!b) buckets.set(k, (b = [])); b.push(i) }
  items.forEach((it, i) => {
    if (!it.key) return
    if (it.isList) { addTo('l:' + it.parts.length + ':' + it.parts.map((p) => norm(p)).sort()[0], i); return }
    for (const t of new Set(it.coreTokens)) if (t.length >= 2) addTo('w:' + t, i)
    if (it.core.length >= 4) { addTo('p:' + it.core.slice(0, 3), i); addTo('s:' + it.core.slice(-3), i) }
    if (it.script) addTo('k:' + it.coreTokens.length + ':' + it.skel.join('').slice(0, 2), i)
  })

  const adj: Map<number, DupKind>[] = items.map(() => new Map())
  const seen = new Set<number>()
  for (const b of buckets.values()) {
    if (b.length < 2 || b.length > 400) continue // דלי ענק (מילה נפוצה כמו "בן") לא מועיל
    for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
      const i = b[x], j = b[y]
      const pk = i < j ? i * 1e6 + j : j * 1e6 + i
      if (seen.has(pk)) continue
      seen.add(pk)
      const A = items[i], B = items[j]
      // שתי רשימות של אותם זמרים: אם יש מהם אמן קיים, שתיהן יוצעו לצירוף אליו (למטה), לא זו לזו
      if (A.isList && B.isList && (listRes.has(i) || listRes.has(j))) continue
      let kind: DupKind | null = null
      if (isSimilar(A, B)) kind = 'similar'
      else if (!A.isList && !B.isList && A.script && B.script && A.script !== B.script && translitMatch(A.skel, B.skel)) kind = 'translit'
      if (!kind || !pass(A, B)) continue
      adj[i].set(j, kind); adj[j].set(i, kind)
    }
  }

  // עוגנים: מהאמן עם הכי הרבה שירים. כל אמן שייך לכל היותר לקבוצה אחת, ורק אם דומה לעוגן עצמו
  const order = items.map((_, i) => i).sort((p, q) => items[q].row.track_count - items[p].row.track_count)
  const assigned = new Set<number>()
  const out: DupResult[] = []
  for (const i of order) {
    if (assigned.has(i)) continue
    const members = [...adj[i].keys()].filter((j) => !assigned.has(j)).sort((p, q) => items[q].row.track_count - items[p].row.track_count)
    if (!members.length) continue
    assigned.add(i); members.forEach((j) => assigned.add(j))
    const kind: DupKind = members.every((j) => adj[i].get(j) === 'translit') ? 'translit' : 'similar'
    out.push({ artists: [items[i].row, ...members.map((j) => items[j].row)], kind })
  }

  // שירים משותפים: מוצע לצרף לזמר הראשון שקיים בספרייה (שאר הזמרים - כאפשרות בחירה)
  const duets = new Map<number, { members: number[]; alts: Set<number> }>()
  for (const [i, resolved] of listRes) {
    if (assigned.has(i)) continue
    const usable = resolved.filter((r) => pass(items[r], items[i]))
    if (!usable.length) continue
    const d = duets.get(usable[0]) || { members: [], alts: new Set<number>() }
    d.members.push(i)
    for (const r of usable.slice(1)) d.alts.add(r)
    duets.set(usable[0], d)
  }
  for (const [anchor, d] of duets) {
    out.push({
      artists: [items[anchor].row, ...d.members.sort((p, q) => items[q].row.track_count - items[p].row.track_count).map((j) => items[j].row)],
      kind: 'duet',
      alts: [...d.alts].map((j) => items[j].row),
    })
  }
  return out
}

/** תאימות לאחור: רק רשימות האמנים */
export function findDuplicateGroups(rows: ArtistRow[], opts: DupOptions = {}): ArtistRow[][] {
  return findDuplicateArtists(rows, opts).map((g) => g.artists)
}
