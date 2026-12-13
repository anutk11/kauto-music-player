/*
 * סנכרון סימונים (לייק / פחות אהוב / קבוצות סגנון) בין המחשב לטלפון.
 * כל צד שומר לכל סימון את זמן השינוי האחרון שלו (כולל ביטול), והשינוי המאוחר מנצח.
 * סימון ישן שנעשה לפני שהיה תיעוד זמנים (ts = 0) מצטרף כאיחוד: מוסיפים אותו אם בצד השני לא שינו את אותו שיר מעולם.
 * השיר מזוהה בין המכשירים לפי טביעת אצבע, אחר כך שם קובץ + גודל, ולבסוף כותרת + אמן + משך.
 */

export type MarkKind = 'like' | 'dt' | 'da' | 'lv' | 'nl' // לייק לשיר | פחות אהוב לשיר | פחות אהוב לאמן | הופעה | לא הופעה (ידני)

export interface TrackRef { fp: string | null; file: string | null; title: string; artist: string; dur: number | null }
export interface MarkItem { k: MarkKind; on: boolean; ts: number; t?: TrackRef; a?: string }
export interface MarksPayload { format: 'kauto-marks'; version: 1; from: 'pc' | 'phone'; createdAt: number; items: MarkItem[]; styles: { a: string; g: string }[] }

/** האם להחיל סימון שהגיע מהצד השני, לפי המצב המקומי (on, ts; ts=0 = לא שונה מעולם מאז שיש תיעוד) */
export function shouldApply(item: { on: boolean; ts: number }, local: { on: boolean; ts: number }): boolean {
  if (item.on === local.on) return false
  if (item.ts > local.ts) return true
  return item.on && local.ts === 0 && item.ts === 0 // איחוד של סימונים ישנים
}

/** מפתח השוואה לשמות (כמו בייבוא הניתוח): בלי ניקוד, סימנים ורווחים כפולים */
export const normName = (s: string) => (s || '').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
/** ניקוי "Official Video", "Lyrics", מספרי רצועה וכו' משמות (משותף למחשב ולטלפון, כדי ששמות יושוו באותו אופן) */
export function cleanName(s: string): string {
  return (s || '')
    .replace(/_+/g, ' ')
    .replace(/[\(\[\{][^\)\]\}]*(official|lyrics?|video|audio|clip|visuali[sz]er|hd|hq|4k|remaster|מילים|קליפ|רשמי)[^\)\]\}]*[\)\]\}]/gi, '')
    .replace(/^\s*\d{1,3}\s*[-_.)]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
}
/** מפתח "אותו שיר" לפי שם ואמן (לזיהוי אותו שיר בקובץ אחר). ריק לשיר בלי שם אמיתי, כמו "Track 01" של אמן לא ידוע, כדי שלא יחסום שירים אחרים */
export const songKey = (title: string | null | undefined, artist: string | null | undefined) => {
  const t = normName(title || ''), a = normName(artist || '')
  return t.length >= 2 && a && a !== normName('אמן לא ידוע') ? t + '|' + a : ''
}

/** מחזיק את שלוש שיטות ההתאמה. sizeOf/fpOf אופציונליים (בצד שאין לו גישה מהירה) */
export function refIndex<T extends { id: number; title: string; artist: string; dur: number | null; file: string | null; size?: number | null }>(tracks: T[]) {
  const byFile = new Map<string, T[]>(), byName = new Map<string, T[]>()
  const push = (m: Map<string, T[]>, k: string, t: T) => { const a = m.get(k); if (a) a.push(t); else m.set(k, [t]) }
  for (const t of tracks) {
    if (t.file) push(byFile, t.file.toLowerCase(), t)
    push(byName, normName(t.title) + '|' + normName(t.artist), t)
  }
  return {
    /** שירים מקומיים באותו שם קובץ (לבדיקת גודל/טביעה) */
    fileCands: (r: TrackRef) => (r.file ? byFile.get(r.file.toLowerCase()) || [] : []),
    byName: (r: TrackRef) => (byName.get(normName(r.title) + '|' + normName(r.artist)) || []).find((t) => r.dur == null || t.dur == null || Math.abs(t.dur - r.dur) <= 3),
  }
}

export const fpSize = (fp: string | null) => (fp ? Number(fp.split('-')[0]) : -1)
