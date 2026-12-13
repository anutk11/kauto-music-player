/*
 * זיהוי יציב של שירים בטלפון.
 * המספר של שיר ב-MediaStore יכול להשתנות (העברת קובץ, סריקה מחדש של כרטיס זיכרון, מחיקת .nomedia), ולכן כל מה שקשור לשיר
 * (לייק, "פחות אהוב", סימון הופעה, העברה ידנית לאמן, למידה ממשוב, וההתאמה לניתוח מהמחשב) נשמר לפי מפתח "גודל|נתיב".
 * בזיכרון הכול נשאר לפי המספר (כך שאר הקוד לא משתנה): detach ממיר מספרים למפתחות לפני שמירה או סריקה מחדש,
 * ו-attach ממיר בחזרה אחרי הסריקה.
 * מפתח שלא נמצא (הקובץ הוזז או ששמו שונה): מחפשים קובץ באותו גודל עם אותה טביעת אצבע (אם נשמרה), ואם אין טביעה -
 * קובץ יחיד באותו גודל ובאותו שם. מה שלא נמצא נשמר בצד ("יתומים") ומנסים שוב בסריקה הבאה, למשל כשכרטיס הזיכרון חוזר.
 * מודול טהור (בלי אנדרואיד ובלי אחסון), כדי שאפשר יהיה לבדוק אותו לבד.
 */

export interface Pick { v: number; a: number; ts: number }
export interface Fb { p: 0 | 1; v: number; a: number; ts: number }

/** הנתונים לפי מספר השיר הנוכחי (כמו בזיכרון) */
export interface IdData {
  likes: number[]; disT: number[]
  liveMarks: Record<number, boolean>
  skips: Record<number, number[]>
  picks: Record<number, Pick>
  fb: Record<number, Fb>
  trackArtist: Record<number, string>
  rowOf: Record<number, number>
  markTs: Record<string, number>   // רק סימונים של שירים: "like:12", "dt:12", "lv:12", "nl:12"
}
/** אותם נתונים לפי מפתח "גודל|נתיב" (לשמירה) */
export interface KeyedData {
  likes: string[]; disT: string[]
  liveMarks: Record<string, boolean>
  skips: Record<string, number[]>
  picks: Record<string, Pick>
  fb: Record<string, Fb>
  trackArtist: Record<string, string>
  rowOf: Record<string, number>
  markTs: Record<string, number>   // "like:<מפתח>"
  fps: Record<string, string>      // טביעת אצבע לכל מפתח מסומן (לזיהוי קובץ שהוזז)
}
export interface TrackLite { id: number; key: string; size: number; path: string }

export const TRACK_MARK_KINDS = ['like', 'dt', 'lv', 'nl']
export const isTrackMarkTs = (k: string) => TRACK_MARK_KINDS.includes(k.slice(0, k.indexOf(':')))

export const emptyKeyed = (): KeyedData => ({ likes: [], disT: [], liveMarks: {}, skips: {}, picks: {}, fb: {}, trackArtist: {}, rowOf: {}, markTs: {}, fps: {} })
export const emptyIdData = (): IdData => ({ likes: [], disT: [], liveMarks: {}, skips: {}, picks: {}, fb: {}, trackArtist: {}, rowOf: {}, markTs: {} })

const keySize = (key: string) => Number(key.slice(0, key.indexOf('|')))
const baseOf = (pathOrKey: string) => { const p = pathOrKey.slice(pathOrKey.indexOf('|') + 1); return p.slice(p.lastIndexOf('/') + 1).toLowerCase() }

/** כל המפתחות שמופיעים בנתונים */
export function keysOf(k: KeyedData): Set<string> {
  const s = new Set<string>([...k.likes, ...k.disT])
  for (const m of [k.liveMarks, k.skips, k.picks, k.fb, k.trackArtist, k.rowOf]) for (const x of Object.keys(m)) s.add(x)
  for (const x of Object.keys(k.markTs)) s.add(x.slice(x.indexOf(':') + 1))
  return s
}
/** מפתחות של שירים מסומנים (שכדאי לשמור להם טביעת אצבע) */
export function markedKeys(k: KeyedData): Set<string> {
  return new Set<string>([...k.likes, ...k.disT, ...Object.keys(k.liveMarks), ...Object.keys(k.trackArtist)])
}

/** מספרים -> מפתחות. מספר שאין לו מפתח (השיר לא בספרייה) לא נשמר. orphans = מה שעוד לא נמצא, נשמר כמו שהוא */
export function detach(d: IdData, keyOf: (id: number) => string | undefined, orphans: KeyedData | null, fps: Record<string, string>): KeyedData {
  const out = emptyKeyed()
  const k = (id: number | string) => keyOf(Number(id))
  for (const id of d.likes) { const x = k(id); if (x) out.likes.push(x) }
  for (const id of d.disT) { const x = k(id); if (x) out.disT.push(x) }
  const map = <T,>(src: Record<number, T>, dst: Record<string, T>) => { for (const [id, v] of Object.entries(src)) { const x = k(id); if (x) dst[x] = v } }
  map(d.liveMarks, out.liveMarks); map(d.skips, out.skips); map(d.picks, out.picks); map(d.fb, out.fb); map(d.trackArtist, out.trackArtist); map(d.rowOf, out.rowOf)
  for (const [mk, ts] of Object.entries(d.markTs)) {
    const i = mk.indexOf(':'); if (i < 0) continue
    const x = k(mk.slice(i + 1)); if (x) out.markTs[mk.slice(0, i) + ':' + x] = ts
  }
  if (orphans) {
    const have = keysOf(out)
    const add = <T,>(src: Record<string, T>, dst: Record<string, T>) => { for (const [x, v] of Object.entries(src)) if (!have.has(x)) dst[x] = v }
    for (const x of orphans.likes) if (!have.has(x)) out.likes.push(x)
    for (const x of orphans.disT) if (!have.has(x)) out.disT.push(x)
    add(orphans.liveMarks, out.liveMarks); add(orphans.skips, out.skips); add(orphans.picks, out.picks); add(orphans.fb, out.fb); add(orphans.trackArtist, out.trackArtist); add(orphans.rowOf, out.rowOf)
    for (const [mk, ts] of Object.entries(orphans.markTs)) if (!have.has(mk.slice(mk.indexOf(':') + 1))) out.markTs[mk] = ts
  }
  // טביעות רק למפתחות שעדיין קיימים בנתונים
  const live = keysOf(out)
  for (const [x, f] of Object.entries(fps)) if (live.has(x)) out.fps[x] = f
  return out
}

/**
 * מפתחות -> מספרים לפי הספרייה הנוכחית.
 * fingerprint: טביעות אצבע לרשימת נתיבים (במכשיר: Native.fingerprints). נקרא רק לקבצים באותו גודל של מפתח שלא נמצא ושיש לו טביעה.
 * מחזיר את הנתונים לפי מספר, היתומים (כולל טביעותיהם), טביעות לפי המפתח החדש, וכמה מפתחות זוהו מחדש אחרי הזזה.
 */
export async function attach(k: KeyedData, tracks: TrackLite[], fingerprint: (paths: string[]) => Promise<Record<string, string>>): Promise<{ data: IdData; orphans: KeyedData; fps: Record<string, string>; moved: number; unresolved: number }> {
  const byKey = new Map<string, TrackLite>()
  for (const t of tracks) byKey.set(t.key, t)
  const all = keysOf(k)
  const resolved = new Map<string, number>()   // מפתח ישן -> מספר
  const newKey = new Map<string, string>()     // מפתח ישן -> מפתח נוכחי (כשהקובץ הוזז)
  const missing: string[] = []
  for (const x of all) { const t = byKey.get(x); if (t) resolved.set(x, t.id); else missing.push(x) }

  let moved = 0
  if (missing.length) {
    // קבצים שאינם "תפוסים" על ידי מפתח שנמצא כמו שהוא
    const claimed = new Set<number>(resolved.values())
    const bySize = new Map<number, TrackLite[]>()
    for (const t of tracks) { if (all.has(t.key)) continue; const a = bySize.get(t.size); if (a) a.push(t); else bySize.set(t.size, [t]) }
    // טביעות אצבע רק למועמדים של מפתחות שיש להם טביעה שמורה
    const needFp = new Set<string>()
    for (const x of missing) if (k.fps[x]) for (const t of bySize.get(keySize(x)) || []) needFp.add(t.path)
    let fpOf: Record<string, string> = {}
    if (needFp.size) { try { fpOf = await fingerprint([...needFp]) } catch { fpOf = {} } }
    for (const x of missing) {
      const cands = (bySize.get(keySize(x)) || []).filter((t) => !claimed.has(t.id))
      if (!cands.length) continue
      let hit: TrackLite | undefined
      const want = k.fps[x]
      if (want) hit = cands.find((t) => fpOf[t.path] === want)
      // בלי טביעה (או שהטביעה לא נקראה): רק אם יש בדיוק קובץ אחד באותו גודל ובאותו שם
      if (!hit && (!want || !Object.keys(fpOf).length)) { const same = cands.filter((t) => baseOf(t.path) === baseOf(x)); if (same.length === 1) hit = same[0] }
      if (hit) { resolved.set(x, hit.id); newKey.set(x, hit.key); claimed.add(hit.id); moved++ }
    }
  }

  const data = emptyIdData(), orphans = emptyKeyed()
  const id = (x: string) => resolved.get(x)
  for (const x of k.likes) { const i = id(x); if (i !== undefined) data.likes.push(i); else orphans.likes.push(x) }
  for (const x of k.disT) { const i = id(x); if (i !== undefined) data.disT.push(i); else orphans.disT.push(x) }
  const map = <T,>(src: Record<string, T>, dst: Record<number, T>, keep: Record<string, T> | null) => { for (const [x, v] of Object.entries(src)) { const i = id(x); if (i !== undefined) dst[i] = v; else if (keep) keep[x] = v } }
  map(k.liveMarks, data.liveMarks, orphans.liveMarks)
  map(k.fb, data.fb, orphans.fb)
  map(k.trackArtist, data.trackArtist, orphans.trackArtist)
  map(k.rowOf, data.rowOf, orphans.rowOf)
  map(k.picks, data.picks, null)   // הצעות ודילוגים הם נתונים זמניים: שיר שלא נמצא - לא נשמרים
  map(k.skips, data.skips, null)
  for (const [mk, ts] of Object.entries(k.markTs)) {
    const c = mk.indexOf(':'), x = mk.slice(c + 1), i = id(x)
    if (i !== undefined) data.markTs[mk.slice(0, c) + ':' + i] = ts; else orphans.markTs[mk] = ts
  }
  data.likes = [...new Set(data.likes)]; data.disT = [...new Set(data.disT)]
  const fps: Record<string, string> = {}
  for (const [x, f] of Object.entries(k.fps)) { const nk = newKey.get(x) ?? (resolved.has(x) ? x : null); if (nk) fps[nk] = f; else orphans.fps[x] = f }
  return { data, orphans, fps, moved, unresolved: keysOf(orphans).size }
}
