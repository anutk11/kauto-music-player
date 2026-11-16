/*
 * למידת משקל הסגנונות (Discogs) ממשוב: לייק ו"פחות אהוב" על שירים שהתור החכם הציע. ליבה טהורה, בלי Electron ובלי מסד נתונים.
 *
 * לכל שיר שהוצע נשמרות שתי "דחיפות": כמה האות של הווקטור וכמה אות הסגנונות העלו אותו מעל המועמד הטיפוסי באותו מאגר (ראו scanner.radio).
 * share = actDev / (|vecDev| + |actDev|), בין -1 (הווקטור לבד דחף) ל-1 (הסגנונות לבד דחפו).
 * baseShare = ה-share הממוצע של כל ההצעות (בלי קשר למשוב), כדי לדעת מה "רגיל".
 * אות הלמידה: S = ממוצע של y·(share - baseShare), כש-y = +1 ללייק ו-(-1) ל"פחות אהוב".
 *   S > 0: שירים שהסגנונות דחפו אהבו יותר מהרגיל (או נדחו פחות)  => מעלים משקל.   S < 0: להפך => מורידים.
 * עד MIN_EVENTS סימונים לא משנים כלום. מעבר לזה ההתאמה מוקטנת בעדינות (n / (n + MIN_EVENTS)) ומוגבלת, כדי שמעט משוב לא ישבש את המודל.
 * זו היוריסטיקה פשוטה ולא אלגוריתם מוכח; התוצאה מוצגת למשתמש ואפשר לאפס אותה.
 */
export const MIN_EVENTS = 30
export const MAX_WEIGHT = 0.6
const GAMMA = 0.5       // כמה מזיזים את המשקל ליחידת אות
const MAX_DELTA = 0.3   // תקרה להזזה

export interface FeedbackEvent { positive: boolean; vecDev: number; actDev: number }

export const shareOf = (vecDev: number, actDev: number) => actDev / (Math.abs(vecDev) + Math.abs(actDev) + 1e-9)

export function learnWeight(base: number, events: FeedbackEvent[], baseShare: number): { weight: number; n: number; signal: number; learned: boolean } {
  const n = events.length
  if (n < MIN_EVENTS) return { weight: base, n, signal: 0, learned: false }
  let s = 0
  for (const e of events) s += (e.positive ? 1 : -1) * (shareOf(e.vecDev, e.actDev) - baseShare)
  const signal = s / n
  const delta = Math.max(-MAX_DELTA, Math.min(MAX_DELTA, GAMMA * signal * (n / (n + MIN_EVENTS))))
  return { weight: Math.max(0, Math.min(MAX_WEIGHT, base + delta)), n, signal, learned: true }
}
