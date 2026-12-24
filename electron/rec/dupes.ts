/*
 * מציאת כפילויות בספרייה (משותף למחשב ולטלפון). שני שירים הם אותו שיר אם:
 *  - שם: אותו שם שיר ואותו אמן (אחרי ניקוי סימנים ותוספות כמו "Official"; רמיקס נשאר שיר שונה), ובאותו אורך בערך (עד 3 שניות)
 *  - צליל: שניהם נותחו, הצליל כמעט זהה (אותה הקלטה בקידוד אחר) ובאותו אורך (עד 2 שניות), גם אם השם שונה
 * הקבוצות נבנות בשרשור (א=ב, ב=ג => א,ב,ג). השוואת הצליל רק בין שירים באורך דומה, כדי שגם ספרייה גדולה תיבדק מהר.
 */
import { DUP } from './radio'

const MAX_D2 = 2 * (1 - DUP) + 1e-6
export interface DupItem { id: number; key: string; dur: number | null; row: number } // row = שורת הווקטור, -1 = לא נותח
export interface DupGroup { ids: number[]; reason: 'name' | 'sound' | 'both' }

export function findDuplicates(items: DupItem[], vecs: Float32Array | null, dims: number): DupGroup[] {
  const n = items.length
  const parent = Int32Array.from({ length: n }, (_, i) => i)
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const why = new Map<string, Set<'name' | 'sound'>>()
  const join = (a: number, b: number, r: 'name' | 'sound') => {
    const k = a < b ? a + ':' + b : b + ':' + a
    ;(why.get(k) || why.set(k, new Set()).get(k)!).add(r)
    const ra = find(a), rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  const close = (a: DupItem, b: DupItem, tol: number) => a.dur == null || b.dur == null || !(a.dur > 0) || !(b.dur > 0) || Math.abs(a.dur - b.dur) <= tol
  // 1. לפי שם
  const byKey = new Map<string, number[]>()
  items.forEach((it, i) => { if (it.key) (byKey.get(it.key) || byKey.set(it.key, []).get(it.key)!).push(i) })
  for (const list of byKey.values()) {
    if (list.length < 2 || list.length > 50) continue // אותו שם ב-50 קבצים: כנראה שם כללי ("Track 01"), לא כפילות
    for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) if (close(items[list[x]], items[list[y]], 3)) join(list[x], list[y], 'name')
  }
  // 2. לפי צליל: ממוינים לפי אורך, משווים רק בחלון של 2 שניות
  if (vecs) {
    const an = items.map((it, i) => ({ i, d: it.dur ?? 0, row: it.row })).filter((x) => x.row >= 0 && x.d > 0).sort((a, b) => a.d - b.d)
    for (let x = 0; x < an.length; x++) {
      const A = an[x], oa = A.row * dims
      for (let y = x + 1; y < an.length && an[y].d - A.d <= 2; y++) {
        const B = an[y], ob = B.row * dims
        // וקטורים מנורמלים: דמיון >= DUP שקול למרחק בריבוע <= 2(1-DUP). המרחק רק גדל עם כל מימד, לכן עוצרים ברגע שעבר את הסף
        let d2 = 0, d = 0
        for (; d < dims; d++) { const x = vecs[oa + d] - vecs[ob + d]; d2 += x * x; if ((d & 31) === 31 && d2 > MAX_D2) break }
        if (d === dims && d2 <= MAX_D2) join(A.i, B.i, 'sound')
      }
    }
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)!).push(i) }
  const out: DupGroup[] = []
  for (const g of groups.values()) {
    if (g.length < 2) continue
    const rs = new Set<string>()
    for (let x = 0; x < g.length; x++) for (let y = x + 1; y < g.length; y++) { const k = g[x] < g[y] ? g[x] + ':' + g[y] : g[y] + ':' + g[x]; why.get(k)?.forEach((r) => rs.add(r)) }
    out.push({ ids: g.map((i) => items[i].id), reason: rs.has('name') && rs.has('sound') ? 'both' : rs.has('sound') ? 'sound' : 'name' })
  }
  return out
}
