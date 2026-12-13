/*
 * התאמה בין השירים שנותחו במחשב (הייצוא) לשירים בטלפון. מודול טהור (בלי אנדרואיד), כדי שאפשר יהיה לבדוק אותו לבד.
 *
 * כל השירים במכשיר נבדקים (לא רק התיקיות שנבחרו לספרייה), כך שהוספת תיקייה אחר כך לא דורשת ייבוא חוזר.
 * שלבים, מהבטוח לפחות בטוח (שיר שהותאם לא נבדק שוב):
 *  1. טביעת אצבע (גודל + תוכן): לקבצים באותו גודל או באותו שם כמו בייצוא. הגודל נקרא מהקובץ עצמו, לא מהרשומה של אנדרואיד
 *  2. אותו נתיב בכרטיס (תיקייה + שם קובץ), אם הייצוא כולל נתיבים, ואורך דומה או אותו גודל
 *  3. אותו שם קובץ ואותו גודל
 *  4. אותו שם קובץ ואורך דומה (עד 3 שניות), כשהשם יחיד בשני הצדדים - למשל קובץ שהתגיות שלו נערכו במחשב (הגודל השתנה)
 *  5. שם שיר + אמן + אורך, אחרי ניקוי השמות בדיוק כמו במחשב (כולל "אמן - שיר" משם הקובץ, ושם התיקייה כאמן)
 *  6. שם שיר + אורך (עד 2 שניות), כשהשילוב יחיד בשני הצדדים
 * שיר שאותו קובץ שלו נמצא במחשב בכמה תיקיות (עותקים) נספר כמותאם פעם אחת, ושאר העותקים מדווחים בנפרד.
 */
import { cleanName, normName } from '../../electron/rec/marks'

export interface ExportRow { fp: string | null; file?: string | null; path?: string | null; title: string; artist: string; durationSec: number | null }
export interface PhoneTrack { id: number; path: string; size: number; title: string; artist: string; durationSec: number }
export interface MatchResult {
  rowOf: Record<number, number>
  byFp: number; byPath: number; byFile: number; byName: number
  claimedRows: number      // שורות בייצוא שהותאמו לשיר בטלפון
  dupOnPc: number          // שורות שהן עותק של קובץ אחר בייצוא (אותה טביעה) - לא חסרות באמת
  missingOnPhone: number   // אין בטלפון קובץ באותו שם או באותו גודל
  other: number            // יש קובץ דומה, אבל לא הותאם בוודאות
  sample: string[]
}

const low = (s: string) => (s || '').normalize('NFC').toLowerCase()
const baseOf = (p: string) => { const s = low(p).replace(/\\/g, '/'); return s.slice(s.lastIndexOf('/') + 1) }
const tail2 = (p: string) => { const parts = low(p).replace(/\\/g, '/').split('/').filter(Boolean); return parts.length >= 2 ? parts.slice(-2).join('/') : '' }
const stem = (file: string) => file.replace(/\.[^.]+$/, '')
const sizeOfFp = (fp: string | null) => (fp ? Number(fp.split('-')[0]) : -1)

/** השמות של שיר בטלפון, כמו שהמחשב היה קורא אותם: ניקוי, "אמן - שיר" משם הקובץ, ושם התיקייה כאמן אם אין */
export function phoneNames(t: PhoneTrack): { title: string; artist: string } {
  const file = t.path.slice(t.path.lastIndexOf('/') + 1), dir = t.path.slice(0, t.path.lastIndexOf('/'))
  let title = cleanName(t.title || ''), artist = cleanName(t.artist || '')
  if (!title || !artist) {
    const parsed = cleanName(stem(file)), parts = parsed.split(/\s+[-–—]\s+/)
    const p = parts.length >= 2 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { title: parsed, artist: '' }
    if (!title) title = p.title
    if (!artist && p.artist) artist = p.artist
  }
  // שם השיר עצמו בצורה "אמן - שיר" (תגית שם בלי תגית אמן)
  if (!artist) { const parts = title.split(/\s+[-–—]\s+/); if (parts.length >= 2) { artist = parts[0].trim(); title = parts.slice(1).join(' - ').trim() } }
  if (!artist) artist = cleanName(dir.slice(dir.lastIndexOf('/') + 1))
  return { title: title || stem(file), artist }
}

export async function matchImport(rows: ExportRow[], phone: PhoneTrack[], fingerprint: (paths: string[]) => Promise<Record<string, string>>, onStep: (m: string) => void = () => {}): Promise<MatchResult> {
  const rowOf: Record<number, number> = {}
  const claimed = new Set<number>()
  const assign = (t: PhoneTrack, r: number) => { rowOf[t.id] = r; claimed.add(r) }
  const free = () => phone.filter((t) => rowOf[t.id] === undefined)

  // 1. טביעת אצבע
  const rowsByFp = new Map<string, number[]>()
  rows.forEach((r, i) => { if (r.fp) { const a = rowsByFp.get(r.fp); if (a) a.push(i); else rowsByFp.set(r.fp, [i]) } })
  const sizes = new Set(rows.map((r) => sizeOfFp(r.fp)).filter((x) => x > 0))
  const names = new Set(rows.map((r) => baseOf(r.file || r.path || '')).filter(Boolean))
  const cand = phone.filter((t) => sizes.has(t.size) || names.has(baseOf(t.path)))
  let byFp = 0
  for (let i = 0; i < cand.length; i += 100) {
    onStep(`מתאים לפי טביעת אצבע ${Math.min(i + 100, cand.length)}/${cand.length}`)
    const part = cand.slice(i, i + 100)
    let fp: Record<string, string> = {}
    try { fp = await fingerprint(part.map((t) => t.path)) } catch { fp = {} }
    for (const t of part) {
      const rs = fp[t.path] ? rowsByFp.get(fp[t.path]) : undefined
      if (rs) { assign(t, rs[0]); for (const r of rs) claimed.add(r); byFp++ }
    }
  }

  onStep('מתאים לפי נתיב ושם קובץ...')
  const durOk = (r: ExportRow, t: PhoneTrack, tol: number) => r.durationSec != null && t.durationSec > 0 && Math.abs(r.durationSec - t.durationSec) <= tol
  const uniqueIndex = <T,>(items: T[], key: (x: T) => string) => { const m = new Map<string, T | null>(); for (const x of items) { const k = key(x); if (!k) continue; m.set(k, m.has(k) ? null : x) } return m }
  const freeRows = () => rows.map((r, i) => ({ r, i })).filter((x) => !claimed.has(x.i))

  // 2. אותו נתיב (תיקייה + קובץ)
  let byPath = 0
  {
    const rmap = uniqueIndex(freeRows().filter((x) => x.r.path), (x) => tail2(x.r.path!))
    const pmap = uniqueIndex(free(), (t) => tail2(t.path))
    for (const [k, x] of rmap) { const t = pmap.get(k); if (x && t && (t.size === sizeOfFp(x.r.fp) || durOk(x.r, t, 3))) { assign(t, x.i); byPath++ } }
  }
  // 3. אותו שם קובץ ואותו גודל
  let byFile = 0
  {
    const rmap = new Map<string, number>()
    for (const x of freeRows()) { const f = baseOf(x.r.file || x.r.path || ''); if (f && x.r.fp) rmap.set(sizeOfFp(x.r.fp) + '|' + f, x.i) }
    for (const t of free()) { const i = rmap.get(t.size + '|' + baseOf(t.path)); if (i !== undefined) { assign(t, i); byFile++ } }
  }
  // 4. אותו שם קובץ ואורך דומה, כשהשם יחיד בשני הצדדים
  {
    const rmap = uniqueIndex(freeRows(), (x) => baseOf(x.r.file || x.r.path || ''))
    const pmap = uniqueIndex(free(), (t) => baseOf(t.path))
    for (const [k, x] of rmap) { const t = pmap.get(k); if (x && t && durOk(x.r, t, 3)) { assign(t, x.i); byFile++ } }
  }

  onStep('מתאים לפי שם שיר...')
  const pn = new Map(phone.map((t) => [t.id, phoneNames(t)]))
  // 5. שם שיר + אמן + אורך
  let byName = 0
  {
    const byKey = new Map<string, number[]>()
    for (const x of freeRows()) { const k = normName(cleanName(x.r.title)) + '|' + normName(cleanName(x.r.artist)); const a = byKey.get(k); if (a) a.push(x.i); else byKey.set(k, [x.i]) }
    for (const t of free()) {
      const n = pn.get(t.id)!, k = normName(n.title) + '|' + normName(n.artist)
      const hit = byKey.get(k)?.find((i) => !claimed.has(i) && durOk(rows[i], t, 3))
      if (hit !== undefined) { assign(t, hit); byName++ }
    }
  }
  // 6. שם שיר + אורך, כשהשילוב יחיד בשני הצדדים
  {
    const key = (title: string, d: number | null) => (d ? normName(cleanName(title)) + '|' + Math.round(d / 2) : '')
    const rmap = uniqueIndex(freeRows(), (x) => (normName(cleanName(x.r.title)).length >= 3 ? key(x.r.title, x.r.durationSec) : ''))
    const pmap = uniqueIndex(free(), (t) => (normName(pn.get(t.id)!.title).length >= 3 ? key(pn.get(t.id)!.title, t.durationSec) : ''))
    for (const [k, x] of rmap) { const t = pmap.get(k); if (x && t && durOk(x.r, t, 2)) { assign(t, x.i); byName++ } }
  }

  // אבחון של מה שלא הותאם
  const claimedFps = new Set<string>()
  for (const i of claimed) { const f = rows[i].fp; if (f) claimedFps.add(f) }
  const fpCount = new Map<string, number>(); for (const r of rows) if (r.fp) fpCount.set(r.fp, (fpCount.get(r.fp) || 0) + 1)
  const phoneNamesSet = new Set(phone.map((t) => baseOf(t.path))), phoneSizes = new Set(phone.map((t) => t.size))
  let dupOnPc = 0, missingOnPhone = 0, other = 0
  const sample: string[] = []
  rows.forEach((r, i) => {
    if (claimed.has(i)) return
    if (r.fp && (fpCount.get(r.fp) || 0) > 1 && claimedFps.has(r.fp)) { dupOnPc++; return }
    const f = baseOf(r.file || r.path || '')
    const similar = (f && phoneNamesSet.has(f)) || phoneSizes.has(sizeOfFp(r.fp))
    if (similar) other++; else missingOnPhone++
    if (sample.length < 12) sample.push(`${r.title} · ${r.artist}${r.path ? ` (${r.path.split(/[\\/]/).slice(-2).join('/')})` : ''}${similar ? ' (יש בטלפון קובץ דומה)' : ''}`)
  })
  return { rowOf, byFp, byPath, byFile, byName, claimedRows: claimed.size, dupOnPc, missingOnPhone, other, sample }
}
