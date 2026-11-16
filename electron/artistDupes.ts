/*
 * זיהוי אמנים כפולים. פונקציה טהורה (בלי electron / fs), נבדקת בנפרד.
 *
 * עקרונות נגד "קבוצות ענק" של אמנים לא קשורים:
 *  1. בלי שרשרת: כל קבוצה נבנית סביב "עוגן" (האמן עם הכי הרבה שירים), וחברים בה רק אמנים דומים לעוגן עצמו.
 *     (קודם: A~B ו-B~C חיברו גם A עם C, ושם ארוך אחד חיבר עשרות אמנים.)
 *  2. "השם הקצר כלול בארוך" נחשב רק אם בארוך יש לכל היותר 2 מילים נוספות ("עידן רייכל" / "הפרויקט של עידן רייכל"),
 *     ואף פעם לא כשהשם הארוך הוא רשימת אמנים (פסיק, &, /, feat).
 *  3. שגיאות כתיב (דמיון 0.82): רק לשמות עם אותו מספר מילים, ולא לרשימות אמנים.
 */

export interface ArtistRow { id: number; name: string; track_count: number }

export const normKey = (s: string): string => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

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

const LIST_RE = /[,;&+/]|\b(feat|ft|featuring|vs)\b/i
interface Item { row: ArtistRow; key: string; tokens: string[]; isList: boolean }

function isSimilar(a: Item, b: Item): boolean {
  if (!a.key || !b.key) return false
  if (a.key === b.key) return true
  const [sm, lg] = a.key.length <= b.key.length ? [a, b] : [b, a]
  // השם הקצר כלול בארוך, עם עד 2 מילים נוספות, והארוך אינו רשימת אמנים
  if (!lg.isList && sm.key.length >= 5 && lg.tokens.length - sm.tokens.length <= 2 && sm.tokens.every((t) => lg.tokens.includes(t))) return true
  // שגיאת כתיב
  if (!a.isList && !b.isList && a.tokens.length === b.tokens.length && Math.min(a.key.length, b.key.length) >= 4 && similarity(a.key, b.key) >= 0.82) return true
  return false
}

export interface DupOptions {
  /** האם המשתמש כבר קבע שהזוג הזה שונה */
  blocked?: (idA: number, idB: number) => boolean
  /** normal: בלי זוגות שהופרדו. separated: רק זוגות דומים שהמשתמש הפריד (לבדיקה חוזרת) */
  mode?: 'normal' | 'separated'
}

export function findDuplicateGroups(rows: ArtistRow[], opts: DupOptions = {}): ArtistRow[][] {
  const { blocked, mode = 'normal' } = opts
  const items: Item[] = rows.map((row) => ({ row, key: normKey(row.name), tokens: normKey(row.name).split(' '), isList: LIST_RE.test(row.name) }))

  // דליי חסינות: משווים רק זוגות שחולקים מילה, או 3 תווים ראשונים/אחרונים (במקום כל זוג: ריבועי ואיטי)
  const buckets = new Map<string, number[]>()
  const addTo = (k: string, i: number) => { let b = buckets.get(k); if (!b) buckets.set(k, (b = [])); b.push(i) }
  items.forEach((it, i) => {
    if (!it.key) return
    for (const t of new Set(it.tokens)) if (t.length >= 2) addTo('w:' + t, i)
    if (it.key.length >= 4) { addTo('p:' + it.key.slice(0, 3), i); addTo('s:' + it.key.slice(-3), i) }
  })

  const adj: Set<number>[] = items.map(() => new Set<number>())
  const seen = new Set<number>()
  for (const b of buckets.values()) {
    if (b.length < 2 || b.length > 400) continue // דלי ענק (מילה נפוצה כמו "בן") לא מועיל
    for (let x = 0; x < b.length; x++) for (let y = x + 1; y < b.length; y++) {
      const i = b[x], j = b[y]
      const pk = i < j ? i * 1e6 + j : j * 1e6 + i
      if (seen.has(pk)) continue
      seen.add(pk)
      const A = items[i], B = items[j]
      const mx = Math.max(A.key.length, B.key.length), mn = Math.min(A.key.length, B.key.length)
      if (mn < mx * 0.82 && A.key !== B.key) {
        // הפרש אורך גדול: דמיון כתיב בלתי אפשרי, נשארת רק בדיקת "כלול בשם הארוך"
        const [sm, lg] = A.key.length <= B.key.length ? [A, B] : [B, A]
        if (lg.isList || lg.tokens.length - sm.tokens.length > 2 || !(sm.key.length >= 5 && sm.tokens.every((t) => lg.tokens.includes(t)))) continue
      }
      if (!isSimilar(A, B)) continue
      const isBlocked = !!blocked && blocked(A.row.id, B.row.id)
      if (mode === 'normal' ? isBlocked : !isBlocked) continue
      adj[i].add(j); adj[j].add(i)
    }
  }

  // עוגנים: מהאמן עם הכי הרבה שירים. כל אמן שייך לכל היותר לקבוצה אחת, ורק אם דומה לעוגן עצמו
  const order = items.map((_, i) => i).sort((p, q) => items[q].row.track_count - items[p].row.track_count)
  const assigned = new Set<number>()
  const groups: ArtistRow[][] = []
  for (const i of order) {
    if (assigned.has(i)) continue
    const members = [...adj[i]].filter((j) => !assigned.has(j)).sort((p, q) => items[q].row.track_count - items[p].row.track_count)
    if (!members.length) continue
    assigned.add(i); members.forEach((j) => assigned.add(j))
    groups.push([items[i].row, ...members.map((j) => items[j].row)])
  }
  return groups
}
