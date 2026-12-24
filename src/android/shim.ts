/*
 * ה-API של אפליקציית הטלפון: ממלא את window.electronAPI באותה צורה שבה Electron עושה במחשב, כך שכל הממשק (App.tsx) זהה.
 * במקום SQLite יש כאן ספרייה בזיכרון שנטענת מ-MediaStore של אנדרואיד (דרך התוסף MediaLibrary), ומצב מקומי ב-localStorage
 * (פלייליסטים, "פחות אהוב", מיזוגי אמנים). הניתוח (וקטורים) מיובא מהמחשב ומאוחסן ב-IndexedDB.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { createSimSpace, prepareActsWith, actsMean, calibrate, calibrateCentered, meanVector, spaceStats, type SimSpace } from '../../electron/rec/blend'
import { buildRadioAdaptive, assignGroups, RADIO_DEFAULTS, normalizeRadioOpts, thresholdsFor, personalize, harmonize, scoreBySession, dropCopies, RECENT_SEEDS, SESSION_MAX, type RadioOpts, type RadioCandidate } from '../../electron/rec/radio'
import { shouldApply, refIndex, fpSize, songKey, cleanName, type MarkItem, type MarksPayload, type MarkKind, type TrackRef } from '../../electron/rec/marks'
import { fuzzyFilter, prepCache, queryVariants, matchScore } from '../../electron/rec/fuzzy'
import { findDuplicates } from '../../electron/rec/dupes'
import { findDuplicateArtists } from '../../electron/artistDupes'
import { describeTags, moodStations } from '../../electron/rec/heads'
import { FLOW_DIMS, flowOf, orderByFlow, rhythmize, type Flow } from '../../electron/rec/flow'
import { LIVE_DIMS, nameLooksLive, trainLive, liveProb, heuristicLive, isLiveDecision, type LiveModel } from '../../electron/rec/live'
import { f16ToF32, looksLikeMix, DEFAULT_MAX_SECONDS, DEFAULT_PATCHES } from '../../electron/rec/core'
import { clusterPenalty, kmeansSpherical, chooseK } from '../../electron/rec/cluster'
import { learnWeight, MIN_EVENTS, type FeedbackEvent } from '../../electron/rec/feedback'
import { attach, detach, keysOf, isTrackMarkTs, type IdData, type KeyedData } from './keyed'
import { pack, unpack, writeBytes, readBytes, readLines, bytesToB64, f32ToF16, type BackupIO } from './backup'
import { matchImport, type ExportRow } from './match'

/* ----------------------------- תוסף אנדרואיד ----------------------------- */
interface RawTrack { id: number; title: string; artist: string; album: string; durationSec: number; path: string; size: number; trackNo: number; addedAt: number; _k?: string }
interface MediaLibraryPlugin {
  ensurePermission(): Promise<{ granted: boolean }>
  scan(): Promise<{ tracks: RawTrack[] }>
  pickFolder(): Promise<{ path?: string; uri?: string; cancelled?: boolean }>
  indexFolder(o: { uri: string; deleteNomedia?: boolean }): Promise<{ found: number; alreadyIndexed: number; requested: number; indexedNow: number; dirs: number; nomedia: number; nomediaDeleted: number; sampleMissing?: string }>
  fingerprints(o: { paths: string[] }): Promise<{ fp: Record<string, string> }>
  setPlaying(o: { on: boolean; playing?: boolean; title?: string; artist?: string; art?: string | null; duration?: number; position?: number }): Promise<void>
  addListener(name: 'media', cb: (e: { action: 'play' | 'pause' | 'next' | 'prev' }) => void): Promise<unknown>
  addListener(name: 'analysis', cb: (e: NativeAnalysis) => void): Promise<unknown>
  addListener(name: 'openFile', cb: (e: OpenedFile) => void): Promise<unknown>
  // ניתוח בטלפון (AnalysisService)
  analysisStatus(): Promise<NativeAnalysis>
  startAnalysis(o: { tracks: { id: number; key: string; path: string; title: string; flowOnly?: boolean }[]; maxSeconds: number; patches: number; threads?: number }): Promise<NativeAnalysis>
  stopAnalysis(): Promise<NativeAnalysis>
  drainAnalysis(): Promise<{ lines: string[] }>
  pickModel(): Promise<{ ok?: boolean; cancelled?: boolean; size?: number; error?: string; activations?: boolean }>
  setVolumeSkip(o: { on: boolean }): Promise<{ on: boolean }>
  getVolumeSkip(): Promise<{ on: boolean }>
  saveDownload(o: { name: string; text: string }): Promise<{ path: string }>
  artistImages(o: { items: { key: string; name: string; paths: string[] }[] }): Promise<{ img: Record<string, string> }>
  ensureImagePermission(): Promise<{ granted: boolean }>
  setAutoAnalyze(o: { on: boolean; tracks?: { id: number; key: string; path: string; title: string }[]; maxSeconds?: number; patches?: number }): Promise<{ on: boolean }>
  openWith(o: { id?: number; path?: string; share?: boolean }): Promise<{ ok: boolean }>
  backupWrite(o: { name: string; data: string; append?: boolean }): Promise<{ size: number }>
  backupRead(o: { name: string; offset?: number; length?: number }): Promise<{ exists: boolean; size: number; data: string }>
  backupDelete(o: { name: string }): Promise<void>
  deleteTrack(o: { id?: number; path?: string }): Promise<{ deleted: boolean; cancelled?: boolean }>
  trackArt?(o: { paths: string[] }): Promise<{ art: Record<string, string> }>
  syncSetup(o: { uri: string }): Promise<{ dirId: string; path: string }>
  syncStat(o: { uri: string; dirId: string; name: string }): Promise<{ exists: boolean; size?: number; modified?: number }>
  syncRead(o: { uri: string; dirId: string; name: string; offset?: number; length?: number }): Promise<{ exists: boolean; size: number; data: string }>
  syncWrite(o: { uri: string; dirId: string; name: string; data: string; append?: boolean }): Promise<void>
  syncCopy(o: { uri: string; dirId: string; name: string; backup: string; toCard: boolean }): Promise<{ copied: boolean; bytes?: number }>
  openFolder(o: { path: string }): Promise<{ ok: boolean; error?: string }>
}
/** קובץ שנפתח מבחוץ ("פתח באמצעות"): מספר ב-MediaStore, נתיב, או עותק זמני */
interface OpenedFile { uri: string; path: string | null; cachePath?: string; name: string | null; size: number; mediaId: number; error?: string }
interface NativeAnalysis { auto?: boolean; running: boolean; state: string; done: number; total: number; failed: number; current: string; error: string; model: boolean; modelSize: number }
// __kautoMockNative: רק לבדיקות בדפדפן (בלי מכשיר)
const Native: MediaLibraryPlugin = (window as any).__kautoMockNative || registerPlugin<MediaLibraryPlugin>('MediaLibrary')

/* --------------------------------- טיפוסים -------------------------------- */
interface Track { id: number; title: string; artist_id: number; artist_name: string; album: string; file_path: string; duration: number; replay_gain: number | null; track_no: number | null; added_at: number }
interface ArtistRow { id: number; name: string; image_path: string | null; image_source: null; track_count: number }
interface State {
  nextArtistId: number; artistIds: Record<string, number>
  names: Record<string, string>              // שם תצוגה שנקבע ידנית (שינוי שם/מיזוג), לפי מפתח אמן
  merge: Record<string, string>              // מפתח אמן -> מפתח היעד
  trackArtist: Record<number, string>        // שיר שהועבר ידנית לאמן אחר
  excluded: string[]                         // תיקיות שהוסרו מהספרייה
  included?: string[] | null                 // תיקיות שנבחרו מהסייר; ריק/חסר (null) = כל המוזיקה במכשיר
  playlists: { id: number; name: string; artist_ids: number[]; created: number }[]; nextPl: number
  disT: number[]; disA: number[]; likes?: number[]   // "פחות אהוב" ולייק
  styles: Record<number, string>             // קבוצת סגנון לכל אמן (מזהה אמן -> שם קבוצה)
  radio: Pick<RadioOpts, "minScore" | "maxPerArtist" | "windowSize" | "clusterPenalty" | "actWeight" | "simMode" | "minZ" | "tasteWeight" | "skipPenalty" | "harmonyWeight" | "liveFilter" | "liveThr">
  liveMarks?: Record<number, boolean>       // סימון ידני: true = הופעה, false = לא הופעה (גובר על הזיהוי האוטומטי)
  vec: null | { count: number; dtype: 'f16' | 'f32'; importedAt: number; byFp: number; byName: number; unmatched: number; algo: string; rowOf: Record<number, number>; clusterCos: number[][] | null }
  weights?: { sameArtist: number; dislikeTrack: number; dislikeArtist: number }  // קנסות הניקוד, מיובאים מהמחשב
  voiceMaleOnly?: boolean                    // התור החכם: בלי שירים בקול אישה (לפי סיווג הקול מהמחשב)
  notSame?: string[]                         // זוגות אמנים שסומנו "שונים" בזיהוי האמנים: "מפתח1|מפתח2" (ממוין)
  stylesLocal?: boolean                      // סומנה קבוצת סגנון בטלפון אחרי הייבוא: מחשבים קבוצות כאן במקום להשתמש בקבוצות של המחשב
  // למידה ממשוב, כמו במחשב (rec_picks / rec_feedback): v/a = כמה הווקטור וכמה הסגנונות דחפו את השיר מעל המועמד הטיפוסי
  picks?: Record<number, { v: number; a: number; ts: number }>
  fb?: Record<number, { p: 0 | 1; v: number; a: number; ts: number }>
  actAuto?: boolean                          // התאמה אוטומטית של משקל הסגנונות (ברירת מחדל: פעילה, כמו במחשב)
  // ניתוח בטלפון: שירים שדולגו (לפי מפתח "גודל|נתיב"): l = ארוך מהסף, s = קצר מדי, e = שגיאה
  localSkip?: Record<string, 'l' | 's' | 'e'>
  localErr?: Record<string, string>         // הודעת השגיאה האחרונה לשיר (לתצוגה), עד 200
  pcAnalysis?: { maxSeconds: number; patches: number; actsMean: number[] | null } // מהייצוא של המחשב: אותם כללים בדיוק
  pcSpace?: { center: number[]; kc: number; mean: number; std: number; legacyStd: number } | null // מרחב הדמיון של המחשב (מרכז, כיול, פיזור)
  skips?: Record<number, number[]>          // דילוגים מהירים על שירים שהתור הציע (זמנים), 60 יום
  artImg?: Record<string, string>           // תמונת אמן שנמצאה (לפי מפתח אמן): נתיב באחסון האפליקציה, "" = חיפשנו ואין
  artImgPerm?: boolean                       // האם החיפוש נעשה עם הרשאה לתמונות (folder.jpg וכו'); undefined = עוד לא ביקשנו
  showImg?: boolean                          // הצגת תמונות אמנים (ברירת מחדל: כן)
  markTs?: Record<string, number>           // זמן השינוי האחרון של כל סימון ("like:12", "dt:12", "da:3"), לסנכרון עם המחשב
  backupHalf?: boolean                       // הגיבוי של הניתוח מהמחשב כבר נכתב מחדש בחצי דיוק
  imagesShrunk?: boolean                     // התמונות השמורות כבר הוקטנו לגודל החדש
  archiveSeeded?: boolean                    // הניתוח שנעשה בטלפון לפני שהיה קובץ גיבוי קבוע כבר נכתב אליו
  // סנכרון דרך כרטיס הזיכרון: התיקייה kauto-sync (הרשאה קבועה), ומה כבר נקלט ממנה / נכתב אליה
  cardSync?: { uri: string; dirId: string; path?: string; pcAt?: number; pcMarksMtime?: number; phoneMarksSig?: string; archiveSize?: number; lastCheck?: number; lastMsg?: string; lastError?: string }
}
const UNKNOWN = 'אמן לא ידוע'
const KEY = 'kauto_state_v1'
const defaults = (): State => ({
  nextArtistId: 1, artistIds: {}, names: {}, merge: {}, trackArtist: {}, excluded: [], playlists: [], nextPl: 1, disT: [], disA: [], styles: {},
  radio: { minScore: RADIO_DEFAULTS.minScore, maxPerArtist: RADIO_DEFAULTS.maxPerArtist, windowSize: RADIO_DEFAULTS.windowSize, clusterPenalty: RADIO_DEFAULTS.clusterPenalty, actWeight: RADIO_DEFAULTS.actWeight, simMode: RADIO_DEFAULTS.simMode, minZ: RADIO_DEFAULTS.minZ, tasteWeight: RADIO_DEFAULTS.tasteWeight, skipPenalty: RADIO_DEFAULTS.skipPenalty, harmonyWeight: RADIO_DEFAULTS.harmonyWeight, liveFilter: RADIO_DEFAULTS.liveFilter, liveThr: RADIO_DEFAULTS.liveThr }, vec: null,
})
let st: State = defaults()
const loadState = () => { try { st = { ...defaults(), ...JSON.parse(localStorage.getItem(KEY) || '{}') } } catch { st = defaults() } }

/*
 * שמירה: הגדרות קטנות ב-localStorage, והנתונים הגדולים (כל מה שקשור לשירים, תמונות אמנים, שירים שדולגו בניתוח) ב-IndexedDB.
 * הנתונים של השירים נשמרים לפי "גודל|נתיב" ולא לפי המספר ב-MediaStore (ראו keyed.ts).
 * legacyIds: נתונים מגרסה קודמת (הכול ב-localStorage לפי מספר), עד הסריקה הראשונה שממירה אותם.
 * pendingKeyed: נתונים שנטענו מ-IndexedDB ועוד לא הותאמו לספרייה (לפני הסריקה הראשונה).
 * כשהשמירה נכשלת (למשל אין מקום) נשלח אירוע kauto-save-error, והממשק מציג אזהרה.
 */
const BIG = 'state-big'
/** השמעות לפי מפתח "גודל|נתיב": [השמעות, עד הסוף, דילוגים מהירים, מתי לאחרונה] */
let plays: Record<string, [number, number, number, number]> = {}
let legacyIds = false
let pendingKeyed: KeyedData | null = null
let orphans: KeyedData | null = null            // נתונים של שירים שלא נמצאו בספרייה כרגע (למשל כרטיס זיכרון שהוצא)
let fpByKey: Record<string, string> = {}         // טביעת אצבע לשירים מסומנים, לזיהוי קובץ שהוזז
const idData = (): IdData => ({
  likes: st.likes || [], disT: st.disT, liveMarks: st.liveMarks || {}, skips: st.skips || {}, picks: st.picks || {}, fb: st.fb || {},
  trackArtist: st.trackArtist, rowOf: st.vec?.rowOf || {}, markTs: Object.fromEntries(Object.entries(st.markTs || {}).filter(([k]) => isTrackMarkTs(k))),
})
const applyIdData = (d: IdData) => {
  st.likes = d.likes; st.disT = d.disT; st.liveMarks = d.liveMarks; st.skips = d.skips; st.picks = d.picks; st.fb = d.fb; st.trackArtist = d.trackArtist
  if (st.vec) st.vec.rowOf = d.rowOf
  st.markTs = { ...Object.fromEntries(Object.entries(st.markTs || {}).filter(([k]) => !isTrackMarkTs(k))), ...d.markTs }
}
const keyOfIdIn = (list: RawTrack[]) => { const m = new Map(list.map((r) => [r.id, localKey(r)])); return (id: number) => m.get(id) }
const currentKeyed = (list: RawTrack[]) => detach(idData(), keyOfIdIn(list), orphans, { ...(orphans?.fps || {}), ...fpByKey })
/** החלק הקטן (ל-localStorage): בלי נתוני השירים ובלי הרשימות הגדולות */
const smallState = () => {
  const { likes, disT, liveMarks, skips, picks, fb, trackArtist, artImg, localSkip, localErr, ...rest } = st
  void likes; void disT; void liveMarks; void skips; void picks; void fb; void trackArtist; void artImg; void localSkip; void localErr
  return { ...rest, disT: [], trackArtist: {}, vec: st.vec ? { ...st.vec, rowOf: {} } : null, markTs: Object.fromEntries(Object.entries(st.markTs || {}).filter(([k]) => !isTrackMarkTs(k))) }
}
const saveError = (e: any) => window.dispatchEvent(new CustomEvent('kauto-save-error', { detail: String(e?.name || e?.message || e || '') }))
let saveT: number | undefined
let persisting: Promise<void> = Promise.resolve()
const save = () => { window.clearTimeout(saveT); saveT = window.setTimeout(() => { persisting = persisting.then(persist) }, 400) }
async function persist() {
  try {
    if (legacyIds) { localStorage.setItem(KEY, JSON.stringify(st)); return } // עוד לא הומר: נשמר כמו בגרסה הקודמת
    const keyed = pendingKeyed ?? currentKeyed(raw)
    // קודם IndexedDB, ורק אם הצליח - localStorage (שלא יימחקו הנתונים מהישן לפני שנשמרו בחדש)
    await idbSet(BIG, { v: 2, keyed, artImg: st.artImg || {}, localSkip: st.localSkip || {}, localErr: st.localErr || {}, plays })
    localStorage.setItem(KEY, JSON.stringify(smallState()))
    scheduleFps()
    scheduleStateBackup()
    scheduleCardMarks()
  } catch (e) { saveError(e) }
}
/** בפתיחה: הנתונים הגדולים מ-IndexedDB (אם כבר הומרו), אחרת מצב "ישן" עד הסריקה הראשונה */
async function loadBig(pre?: any) {
  let big: any = null
  if (pre !== undefined) big = pre
  else try { big = await idbGet(BIG) } catch { big = null }
  if (big?.v === 2 && big.keyed) {
    pendingKeyed = big.keyed
    st.artImg = big.artImg || {}; st.localSkip = big.localSkip || {}; st.localErr = big.localErr || {}; plays = big.plays || {}
    applyIdData({ likes: [], disT: [], liveMarks: {}, skips: {}, picks: {}, fb: {}, trackArtist: {}, rowOf: {}, markTs: {} })
  } else legacyIds = true
}
/** טביעות אצבע לשירים מסומנים שעוד אין להם (ברקע), כדי שיזוהו גם אם הקובץ יוזז */
let fpT: number | undefined
const scheduleFps = () => { window.clearTimeout(fpT); fpT = window.setTimeout(() => { void fillFps().catch(() => {}) }, 5000) }
async function fillFps() {
  if (pendingKeyed || legacyIds || !Native.fingerprints) return
  const keyOf = keyOfIdIn(raw), pathById = new Map(raw.map((r) => [r.id, r.path]))
  const ids = new Set<number>([...(st.likes || []), ...st.disT, ...Object.keys(st.liveMarks || {}).map(Number), ...Object.keys(st.trackArtist).map(Number)])
  const need: { key: string; path: string }[] = []
  for (const id of ids) { const k = keyOf(id), p = pathById.get(id); if (k && p && !fpByKey[k]) need.push({ key: k, path: p }) }
  if (!need.length) return
  for (let i = 0; i < need.length; i += 100) {
    const part = need.slice(i, i + 100)
    const { fp } = await Native.fingerprints({ paths: part.map((x) => x.path) })
    for (const x of part) if (fp[x.path]) fpByKey[x.key] = fp[x.path]
  }
  save()
}

const normKey = (s: string) => (s || '').normalize('NFKC').toLowerCase().replace(/[֑-ׇ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const collator = new Intl.Collator('he', { numeric: true, sensitivity: 'base' })

/* ----------------------------- גיבוי באחסון של האפליקציה ----------------------------- */
// האחסון של הדפדפן הפנימי יכול להימחק במערכת (למשל בעדכון), ואז היה נמחק כל הניתוח. לכן נשמר עותק בתיקייה הפרטית של האפליקציה
// (נשמרת בעדכונים, נמחקת רק בהסרת האפליקציה), ומשוחזר ממנו אוטומטית בפתיחה:
//  - הניתוח שיובא מהמחשב: רשומות ה-IndexedDB שלו (idb-*.bin), נכתבות בסוף כל ייבוא
//  - הניתוח שנעשה בטלפון: השירות כותב כל תוצאה גם לקובץ קבוע (analysis-archive.jsonl)
//  - ההגדרות, הסימונים וההתאמה לניתוח מהמחשב: state.bin, רבע דקה אחרי כל שינוי וכשהאפליקציה יוצאת לרקע
const io: BackupIO = {
  write: (name, data, append) => Native.backupWrite({ name, data, append }),
  read: (name, offset, length) => Native.backupRead({ name, offset, length }),
}
const hasBackup = () => typeof (Native as any).backupRead === 'function'
const PC_KEYS = ['vectors', 'acts', 'harmony', 'live', 'flow', 'tags']
const ARCHIVE = 'analysis-archive.jsonl'
let restoredMsg = ''
const exists = async (name: string) => { try { return (await Native.backupRead({ name, offset: 0, length: 0 })).exists } catch { return false } }
/** שלב א (לפני טעינת המצב): הגדרות וסימונים, והניתוח מהמחשב */
/** מחזיר את המצב הגדול שנקרא (כדי לא לקרוא אותו שוב מיד אחר כך), או undefined אם צריך לקרוא */
async function restoreStateAndPc(): Promise<any> {
  if (!hasBackup()) return undefined
  const parts: string[] = []
  let big: any = undefined
  try {
    big = await idbGet(BIG).catch(() => null)
    // אנדרואיד יכול למחוק רק את המאגר (IndexedDB, למשל אחרי סגירה בכוח באמצע כתיבה) ולהשאיר את ההגדרות הקטנות.
    // במאגר נמצאים הסימונים והקישור בין שירי המחשב לשירי הטלפון, לכן משחזרים אותו בכל פעם שהוא חסר,
    // גם כשההגדרות הקטנות קיימות (ואותן משחזרים רק אם גם הן נמחקו)
    if (!big) {
      const b = await readBytes(io, 'state.bin'), o = b && unpack(b)
      if (o?.big) {
        const hadSmall = !!localStorage.getItem(KEY)
        if (!hadSmall && o.small) localStorage.setItem(KEY, JSON.stringify(o.small))
        else if (hadSmall && o.small?.vec) {
          // ההגדרות הקטנות נשארו, אבל אם בינתיים נעלם מהן פרט הייבוא - לוקחים אותו מהגיבוי
          try { const cur = JSON.parse(localStorage.getItem(KEY) || '{}'); if (!cur.vec) { cur.vec = o.small.vec; localStorage.setItem(KEY, JSON.stringify(cur)) } } catch { /* */ }
        }
        await idbSet(BIG, o.big); big = o.big; loadState()
        parts.push(hadSmall ? 'הסימונים והקישור לניתוח מהמחשב' : 'הסימונים וההגדרות')
        await restoreLog(`שחזור מצב: המאגר היה חסר (ההגדרות הקטנות ${hadSmall ? 'נשארו' : 'נמחקו גם הן'})`)
      } else await restoreLog('המאגר חסר, ואין גיבוי מצב תקין')
    } else if (!localStorage.getItem(KEY)) {
      // המקרה ההפוך: המאגר נשאר, ההגדרות הקטנות (כולל פרטי הייבוא מהמחשב) נמחקו
      const b = await readBytes(io, 'state.bin'), o = b && unpack(b)
      if (o?.small) { localStorage.setItem(KEY, JSON.stringify(o.small)); loadState(); parts.push('ההגדרות'); await restoreLog('שחזור הגדרות: ההגדרות הקטנות היו חסרות') }
    }
    let pc = false
    for (const k of PC_KEYS) {
      if (await idbHas(k).catch(() => false)) continue
      const b = await readBytes(io, `idb-${k}.bin`), o = b && unpack(b)
      if (o && 'v' in o) { await idbSet(k, o.v); if (o.v) pc = true }
    }
    if (pc) parts.push('הניתוח שיובא מהמחשב')
  } catch (e: any) { await restoreLog('שגיאה בשחזור: ' + String(e?.message || e)) }
  if (parts.length) await restoreLog('שוחזר: ' + parts.join(', '))
  restoredMsg = parts.join(', ')
  return big
}
/** יומן שחזורים קבוע (בתיקייה של האפליקציה), כדי שאפשר יהיה לדעת מה קרה אם הנתונים ייעלמו שוב */
async function restoreLog(msg: string) {
  try { await io.write('restore-log.txt', bytesToB64(new TextEncoder().encode(`${new Date().toISOString()} ${msg}\n`)), true) } catch { /* לא קריטי */ }
}
/** שלב ב (אחרי סריקת הספרייה): הניתוח שנעשה בטלפון, אם הוא נמחק */
async function restorePhoneAnalysis() {
  if (!hasBackup()) return
  try {
    const meta = await idbGet('local-meta').catch(() => null)
    if (meta?.chunks) return
    let n = 0
    await readLines(io, ARCHIVE, async (lines) => { n += await storeResults(lines) })
    if (n) { restoredMsg = [restoredMsg, `הניתוח שנעשה בטלפון (${n} שירים)`].filter(Boolean).join(', '); await restoreLog(`שוחזר ניתוח הטלפון: ${n} שירים`) }
  } catch (e: any) { await restoreLog('שגיאה בשחזור ניתוח הטלפון: ' + String(e?.message || e)) }
}
/** גיבוי הניתוח מהמחשב (אחרי ייבוא, או בפעם הראשונה לניתוח שיובא לפני שהיה גיבוי) */
async function backupPc(onlyMissing = false) {
  if (!hasBackup()) return
  for (const k of PC_KEYS) {
    if (onlyMissing && await exists(`idb-${k}.bin`)) continue
    let v = await idbGet(k).catch(() => null)
    if (onlyMissing && v == null) continue
    // הווקטורים בגיבוי בחצי דיוק (חצי מקום). בשחזור הם נקראים כמו ייבוא בחצי דיוק (כמו מהסנכרון בכרטיס)
    if ((k === 'vectors' || k === 'acts') && v?.buf && v.dtype !== 'f16') v = { ...v, buf: f32ToF16(v.buf), dtype: 'f16' }
    await writeBytes(io, `idb-${k}.bin`, pack({ v: v ?? null }))
  }
}
/** פעם אחת: הניתוח שנעשה בטלפון לפני שהיה קובץ קבוע נכתב אליו */
async function seedArchive() {
  if (!hasBackup() || st.archiveSeeded) return
  const lm = await ensureLocal()
  if (lm.size) {
    let batch: string[] = []
    const flush = async () => { if (!batch.length) return; await Native.backupWrite({ name: ARCHIVE, data: bytesToB64(new TextEncoder().encode(batch.join('\n') + '\n')), append: true }); batch = []; await new Promise((r) => setTimeout(r, 0)) }
    const f32 = (buf: ArrayBuffer, r: number, n: number) => bytesToB64(new Uint8Array(buf, r * n * 4, n * 4))
    for (let c = 0; c < localChunkCount; c++) {
      const ch: LocalChunk | undefined = lastChunk?.c === c ? lastChunk.data : await idbGet('local-' + c)
      if (!ch) continue
      for (let r = 0; r < ch.n; r++) {
        if (!ch.keys[r]) continue
        const o: any = { key: ch.keys[r], status: 'done', fp: ch.fps[r] ?? null, vec: f32(ch.vec, r, DIMS) }
        if (ch.has[r]) o.act = f32(ch.act, r, ACTS)
        if (ch.harm && ch.hh?.[r]) o.harm = f32(ch.harm, r, HARM)
        if (ch.lf && ch.lh?.[r]) o.live = f32(ch.lf, r, LIVE_DIMS)
        batch.push(JSON.stringify(o))
        if (batch.length >= 250) await flush()
      }
    }
    await flush()
  }
  st.archiveSeeded = true; save()
}
let stateT: number | undefined
const scheduleStateBackup = () => { window.clearTimeout(stateT); stateT = window.setTimeout(() => { void backupState() }, 15000) }
async function backupState() {
  window.clearTimeout(stateT)
  if (!hasBackup() || legacyIds) return
  try {
    const big = { v: 2, keyed: pendingKeyed ?? currentKeyed(raw), artImg: st.artImg || {}, localSkip: st.localSkip || {}, localErr: st.localErr || {} }
    await writeBytes(io, 'state.bin', pack({ small: smallState(), big }))
  } catch (e) { saveError(e) }
}

/** שירים בקול אישה לפי סיווג הקול מהמחשב (לסינון מהתור החכם, אם בחרת) */
function femaleIds(ix: Index): Set<number> {
  const out = new Set<number>(), g = ix.tagClasses.gender, v = ix.tagClasses.voice_instrumental
  const fi = g ? g.indexOf('female') : -1, vi = v ? v.indexOf('voice') : -1
  if (fi < 0) return out
  for (const [id, t] of ix.tags) if (t.gender && t.gender[fi] >= 0.6 && (vi < 0 || !t.voice_instrumental || t.voice_instrumental[vi] >= 0.5)) out.add(id)
  return out
}

/* ----------------------------- השמעות ודף הבית ----------------------------- */
function recordPlay(trackId: number, secs: number, frac: number) {
  const r = raw.find((x) => x.id === trackId); if (!r || !(secs >= 0)) return false
  const played = secs >= 30 || frac >= 0.5, full = frac >= 0.8, quick = !played && secs < 30
  if (!played && !quick) return false
  const k = localKey(r), p = plays[k] || [0, 0, 0, 0]
  if (played) { p[0]++; p[3] = Date.now() }
  if (full) p[1]++
  if (quick) p[2]++
  plays[k] = p; save()
  return true
}
const playsById = () => { const m = new Map<number, [number, number, number, number]>(); for (const r of raw) { const p = plays[localKey(r)]; if (p && byId.has(r.id)) m.set(r.id, p) } return m }
async function homeData() {
  const pm = [...playsById().entries()]
  const T = (id: number) => byId.get(id)!
  const recent = pm.filter(([, p]) => p[0] > 0 && p[3]).sort((a, b) => b[1][3] - a[1][3]).slice(0, 16).map(([id]) => T(id))
  const most = pm.filter(([, p]) => p[0] >= 2).sort((a, b) => b[1][0] - a[1][0] || b[1][3] - a[1][3]).slice(0, 16).map(([id]) => T(id))
  const old = pm.filter(([, p]) => p[0] >= 3 && p[3] < Date.now() - 30 * 86400e3).sort((a, b) => b[1][0] - a[1][0]).slice(0, 60)
  const forgotten = shuffled(old).slice(0, 16).map(([id]) => T(id))
  // תחנות לפי קבוצות הסגנון של האמנים
  const ix = await getIndex()
  const groups = new Map<string, number[]>()
  for (const [aid, g] of Object.entries(st.styles)) if (g) (groups.get(g) || groups.set(g, []).get(g)!).push(Number(aid))
  const stations = [...groups.entries()].map(([name, aids]) => {
    const set = new Set(aids)
    const ok = tracks.filter((t) => set.has(t.artist_id) && ix?.rowOfId.has(t.id) && !ix.excl[ix.rowOfId.get(t.id)!])
    return ok.length >= 5 ? { name, count: ok.length, artists: aids.length, seeds: shuffled(ok).slice(0, 5) } : null
  }).filter(Boolean).sort((a: any, b: any) => b.count - a.count).slice(0, 12)
  // תחנות לפי מצב רוח (סיווגים מהמחשב)
  const fem = ix && st.voiceMaleOnly ? femaleIds(ix) : null
  const moods = ix ? moodStations(ix.tags, ix.tagClasses, (id) => byId.has(id) && ix.rowOfId.has(id) && !ix.excl[ix.rowOfId.get(id)!] && !(fem && fem.has(id)))
    .map((m) => ({ name: m.name, count: m.count, artists: 0, mood: true, seeds: m.ids.map((id) => byId.get(id)!).filter(Boolean) })) : []
  return { recent, most, forgotten, stations: [...moods, ...stations] }
}

/* ----------------------------- סנכרון דרך כרטיס הזיכרון ----------------------------- */
// המחשב כותב לתיקייה kauto-sync בכרטיס את הניתוח (manifest.json, vectors.bin, acts.bin), את הסימונים (pc-marks.json),
// ובסוף sync.json עם הגדלים. הטלפון קולט לבד כשיש ייצוא חדש יותר (בפתיחה ובחזרה לאפליקציה), כותב לשם את הסימונים שלו
// (phone-marks.json, המחשב קולט), ומגבה לשם את הניתוח שלו ואת ההגדרות (שורדים גם הסרה של האפליקציה)
let cardBusy = false
const cardIO = (): BackupIO | null => {
  const cs = st.cardSync; if (!cs) return null
  return { write: (name, data, append) => Native.syncWrite({ uri: cs.uri, dirId: cs.dirId, name, data, append }), read: (name, offset, length) => Native.syncRead({ uri: cs.uri, dirId: cs.dirId, name, offset, length }) }
}
const cardStat = async (name: string) => { const cs = st.cardSync; if (!cs) return { exists: false } as { exists: boolean; size?: number; modified?: number }; try { return await Native.syncStat({ uri: cs.uri, dirId: cs.dirId, name }) } catch { return { exists: false } } }
const utf8 = (u: Uint8Array) => new TextDecoder().decode(u)
const fileLike = (name: string, u: Uint8Array) => ({ name, text: async () => utf8(u), arrayBuffer: async () => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) }) as unknown as File
const emitSync = (msg: string) => window.dispatchEvent(new CustomEvent('kauto-sync', { detail: msg }))
function cardStatus() {
  const cs = st.cardSync
  return cs ? { configured: true, path: cs.path || null, pcAt: cs.pcAt || null, lastCheck: cs.lastCheck || null, lastMsg: cs.lastMsg || '', lastError: cs.lastError || '' } : { configured: false }
}
/** בחירת התיקייה בכרטיס (פעם אחת). אחרי התקנה מחדש: משחזר מהכרטיס את הניתוח וההגדרות של הטלפון */
async function setupCardSync() {
  const r = await Native.pickFolder()
  if (r.cancelled || !r.uri) return cardStatus()
  const s0 = await Native.syncSetup({ uri: r.uri })
  st.cardSync = { uri: r.uri, dirId: s0.dirId, path: s0.path }
  save()
  await restoreFromCard()
  await checkCardSync(true)
  return cardStatus()
}
async function restoreFromCard() {
  const cs = st.cardSync; if (!cs) return
  const meta = await idbGet('local-meta').catch(() => null)
  if (!meta?.chunks) {
    const c = await Native.syncCopy({ uri: cs.uri, dirId: cs.dirId, name: 'phone-analysis.jsonl', backup: ARCHIVE, toCard: false }).catch(() => null)
    if (c?.copied) { await restorePhoneAnalysis(); if (restoredMsg) emitSync(`שוחזר מהכרטיס: ${restoredMsg}`); restoredMsg = '' }
  }
  // התקנה חדשה (אין סימונים ואין ייבוא): ההגדרות והסימונים מהגיבוי בכרטיס, ופתיחה מחדש של הממשק
  const fresh = !((st.likes || []).length || st.disT.length || st.disA.length || st.vec || Object.keys(st.styles).length || Object.keys(st.liveMarks || {}).length)
  if (fresh) {
    const b = await readBytes(cardIO()!, 'phone-state.bin').catch(() => null), o = b && unpack(b)
    if (o?.small && o?.big) { localStorage.setItem(KEY, JSON.stringify({ ...o.small, cardSync: st.cardSync })); await idbSet(BIG, o.big); location.reload() }
  }
}
/** בדיקה: ייצוא חדש מהמחשב, סימונים מהמחשב, כתיבת הסימונים של הטלפון, וגיבוי לכרטיס */
async function checkCardSync(force = false) {
  const cs = st.cardSync, io = cardIO()
  if (!cs || !io || cardBusy) return cardStatus()
  cardBusy = true
  const msgs: string[] = []
  try {
    // 1. ניתוח מהמחשב: רק כש-sync.json חדש יותר והגדלים של כל הקבצים תואמים (ייצוא שלם)
    if ((await cardStat('sync.json')).exists) {
      const sb = await readBytes(io, 'sync.json'), meta = sb ? JSON.parse(utf8(sb)) : null
      if (meta?.createdAt && meta.createdAt !== cs.pcAt) {
        let whole = true
        for (const [f, sz] of Object.entries(meta.files || {})) { const x = await cardStat(f); if (!x.exists || x.size !== sz) whole = false }
        if (whole) {
          const man = await readBytes(io, 'manifest.json'), vec = await readBytes(io, 'vectors.bin'), acts = meta.files?.['acts.bin'] ? await readBytes(io, 'acts.bin') : null
          if (man && vec) {
            const r = await importAnalysis(fileLike('manifest.json', man), fileLike('vectors.bin', vec), () => {}, acts ? fileLike('acts.bin', acts) : undefined)
            cs.pcAt = meta.createdAt
            msgs.push(`ניתוח מהמחשב (${r.claimed} שירים)`)
          }
        }
      }
    }
    // 2. סימונים מהמחשב
    const pm = await cardStat('pc-marks.json')
    if (pm.exists && pm.modified !== cs.pcMarksMtime) {
      const b = await readBytes(io, 'pc-marks.json')
      if (b) { const r = await applyMarks(JSON.parse(utf8(b))); cs.pcMarksMtime = pm.modified; if (r.applied) msgs.push(`${r.applied} סימונים מהמחשב`) }
    }
    // 3-4. הסימונים של הטלפון והגיבוי
    await writePhoneMarksToCard()
    await backupToCard()
    cs.lastCheck = Date.now(); cs.lastError = ''
    if (msgs.length) cs.lastMsg = msgs.join(', ')
  } catch (e: any) { cs.lastError = String(e?.message || e) } finally { cardBusy = false; save() }
  if (msgs.length) emitSync(`סונכרן מהכרטיס: ${msgs.join(', ')}`)
  return cardStatus()
}
const phoneMarksSig = () => `${Object.values(st.markTs || {}).reduce((a, b) => Math.max(a, b), 0)}|${(st.likes || []).length}|${st.disT.length}|${st.disA.length}|${Object.keys(st.liveMarks || {}).length}|${Object.keys(st.styles).length}`
async function writePhoneMarksToCard() {
  const cs = st.cardSync, io = cardIO(); if (!cs || !io || legacyIds || pendingKeyed) return
  const sig = phoneMarksSig(); if (sig === cs.phoneMarksSig) return
  await writeBytes(io, 'phone-marks.json', new TextEncoder().encode(JSON.stringify(await marksPayload())))
  cs.phoneMarksSig = sig; save()
}
async function backupToCard() {
  const cs = st.cardSync; if (!cs || !hasBackup()) return
  await backupState()
  await Native.syncCopy({ uri: cs.uri, dirId: cs.dirId, name: 'phone-state.bin', backup: 'state.bin', toCard: true }).catch(() => null)
  const size = (await Native.backupRead({ name: ARCHIVE, offset: 0, length: 0 }).catch(() => null))?.size ?? 0
  if (size && size !== cs.archiveSize) {
    const c = await Native.syncCopy({ uri: cs.uri, dirId: cs.dirId, name: 'phone-analysis.jsonl', backup: ARCHIVE, toCard: true }).catch(() => null)
    if (c?.copied) cs.archiveSize = size
  }
}
let cardMarksT: number | undefined
const scheduleCardMarks = () => { if (!st.cardSync) return; window.clearTimeout(cardMarksT); cardMarksT = window.setTimeout(() => { void writePhoneMarksToCard().catch(() => {}) }, 20000) }

/* --------------------------------- ספרייה --------------------------------- */
const P = prepCache() // שדות מנורמלים לחיפוש
let raw: RawTrack[] = []
let tracks: Track[] = []
let byId = new Map<number, Track>()
let artists: ArtistRow[] = []
let keyOfId = new Map<number, string>()

const resolve = (key: string) => { let k = key, n = 0; while (st.merge[k] && n++ < 20) k = st.merge[k]; return k }
const incl = () => st.included ?? null
const rootOf = (p: string) => {
  const inc = incl(); if (inc) { const f = inc.filter((d) => under(p, d)).sort((a, b) => b.length - a.length)[0]; if (f) return f }
  const m = /^(\/storage\/emulated\/\d+\/[^/]+)\//.exec(p) || /^(\/storage\/(?!emulated)[^/]+\/[^/]+)\//.exec(p)
  return m ? m[1] : p.slice(0, p.lastIndexOf('/'))
}
/** נרמול נתיב להשוואה: NFC, אותיות קטנות, וצורות שונות של אותו נפח אחסון (sdcard, self/primary, media_rw) */
const npCache = new Map<string, string>()
const np = (p: string) => {
  let v = npCache.get(p); if (v !== undefined) return v
  v = p.normalize('NFC').replace(/\\/g, '/').replace(/\/+$/, '').replace(/^\/sdcard(?=\/|$)/i, '/storage/emulated/0').replace(/^\/storage\/self\/primary(?=\/|$)/i, '/storage/emulated/0').replace(/^\/mnt\/media_rw\//i, '/storage/').replace(/^\/mnt\/user\/\d+\/primary(?=\/|$)/i, '/storage/emulated/0').toLowerCase()
  if (npCache.size > 200000) npCache.clear()
  npCache.set(p, v); return v
}
const under = (p: string, dir: string) => { const a = np(p), b = np(dir); return a === b || a.startsWith(b + '/') }

function rebuild() {
  const display = new Map<string, string>(), nkCache = new Map<string, string>() // שם אמן -> מפתח (פעם אחת לכל שם, לא לכל שיר)
  const list: Track[] = []
  // תיקיות שמסוננות/נכללות: מנורמלות פעם אחת (ולא בכל שיר)
  const exc = st.excluded.map((d) => np(d)), inc = incl()?.map((d) => np(d)) ?? null
  const inDir = (p: string, d: string) => p === d || p.startsWith(d + '/')
  for (const r of raw) {
    if (exc.length || inc) {
      const p = np(r.path)
      if (exc.some((d) => inDir(p, d))) continue
      if (inc && !inc.some((d) => inDir(p, d))) continue
    }
    const nm = (st.trackArtist[r.id] ?? r.artist ?? '').trim() || UNKNOWN
    let nk = nkCache.get(nm); if (nk === undefined) { nk = normKey(nm) || normKey(UNKNOWN); nkCache.set(nm, nk) }
    const key = resolve(nk)
    if (!display.has(key)) display.set(key, nm)
    if (!st.artistIds[key]) st.artistIds[key] = st.nextArtistId++
    list.push({ id: r.id, title: (r.title || '').trim() || r.path.slice(r.path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''), artist_id: st.artistIds[key], artist_name: '', album: r.album || 'סינגל/לא ידוע', file_path: r.path, duration: r.durationSec || 0, replay_gain: null, track_no: r.trackNo || null, added_at: r.addedAt })
  }
  bootSub(`  לולאת שירים (${raw.length})`)
  keyOfId = new Map(Object.entries(st.artistIds).map(([k, id]) => [id, k]))
  const nameCache = new Map<number, string>()
  const nameOf = (id: number) => { let v = nameCache.get(id); if (v === undefined) { const k = keyOfId.get(id)!; v = st.names[k] || display.get(k) || UNKNOWN; nameCache.set(id, v) } return v }
  const counts = new Map<number, number>()
  for (const t of list) { t.artist_name = nameOf(t.artist_id); counts.set(t.artist_id, (counts.get(t.artist_id) || 0) + 1) }
  tracks = list; byId = new Map(list.map((t) => [t.id, t]))
  bootSub('  שמות ומונים')
  artists = [...counts.entries()].map(([id, c]) => ({ id, name: nameOf(id), image_path: imgPathOf(id), image_source: null, track_count: c })).sort((a, b) => collator.compare(a.name, b.name))
  bootSub(`  מיון אמנים (${artists.length})`)
  dirIdx = null
  // פלייליסטים שהצביעו על אמן שמוזג: מעבירים ליעד
  for (const p of st.playlists) p.artist_ids = [...new Set(p.artist_ids.map((a) => { const k = keyOfId.get(a); const t = k ? st.artistIds[resolve(k)] : a; return t ?? a }))]
  save()
}

/** סריקת המכשיר. לפני החלפת הספרייה הנתונים מומרים למפתחות (לפי הספרייה הקודמת), ואחריה בחזרה למספרים (לפי החדשה),
 *  כך ששיר שהמספר שלו ב-MediaStore השתנה שומר על הלייקים, הסימונים וההתאמה לניתוח מהמחשב. סריקות לא רצות במקביל */
let scanChain: Promise<unknown> = Promise.resolve()
function scanDevice(): Promise<boolean> {
  const p = scanChain.then(doScanDevice, doScanDevice)
  scanChain = p.catch(() => false)
  return p
}
async function doScanDevice(): Promise<boolean> {
  const perm = await Native.ensurePermission()
  if (!perm.granted) return false
  const fresh = (await Native.scan()).tracks
  const sig = scanSig(fresh)
  // אותה ספרייה בדיוק כמו מה שכבר מוצג (מהרשימה השמורה): אין מה לעדכן
  if (sig === shownSig && raw.length) { lastScanChanged = false; return true }
  await applyScan(fresh)
  shownSig = sig; lastScanChanged = true
  // הרשימה נשמרת לפתיחה הבאה (המסך יופיע מיד ממנה, והסריקה תרוץ ברקע)
  void saveScanCache(sig, fresh)
  return true
}
/* רשימת השירים מהסריקה האחרונה: הפתיחה מציגה אותה מיד, והסריקה החדשה רצה ברקע ומעדכנת רק אם משהו השתנה */
const SCAN_CACHE = 'scan-cache'
let shownSig = '', lastScanChanged = false
/** חתימה של הספרייה (מספר, גודל, נתיב, שם, אמן וכו' של כל שיר): שינוי בכל אחד מהם משנה אותה */
function scanSig(list: RawTrack[]): string {
  let h = 2166136261 >>> 0
  const add = (x: string) => { for (let i = 0; i < x.length; i++) { h ^= x.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 } }
  for (const t of list) add(`${t.id}|${t.size}|${t.path}|${t.title}|${t.artist}|${t.album}|${t.durationSec}|${t.trackNo}\n`)
  return list.length + ':' + h.toString(36)
}
// נשמרת כמחרוזת אחת (מהיר בהרבה לקרוא מהמאגר מאשר אלפי אובייקטים נפרדים), עם המפתחות שכבר חושבו
const SCAN_FIELDS = ['id', 'title', 'artist', 'album', 'durationSec', 'path', 'size', 'trackNo', 'addedAt', '_k'] as const
async function saveScanCache(sig: string, list: RawTrack[]) {
  try {
    for (const t of list) localKey(t)
    const rows = list.map((t) => SCAN_FIELDS.map((f) => (t as any)[f]))
    await idbSet(SCAN_CACHE, { v: 2, sig, json: JSON.stringify(rows) })
  } catch { /* לא קריטי: בפעם הבאה תהיה סריקה רגילה */ }
}
async function loadScanCache(): Promise<boolean> {
  try {
    const c = await idbGet(SCAN_CACHE)
    bootSub('קריאת הרשימה')
    if (!c || c.v !== 2 || !c.json) return false
    const rows: any[][] = JSON.parse(c.json)
    if (!rows.length) return false
    const list = rows.map((r) => {
      const o: any = {}; SCAN_FIELDS.forEach((f, i) => { o[f] = r[i] })
      // הנתיב המנורמל כבר נמצא בתוך המפתח השמור ("גודל|נתיב"), כך שלא צריך לחשב אותו שוב (זה יקר בפתיחה)
      if (o._k) { const j = o._k.indexOf('|'); if (j > 0 && !npCache.has(o.path)) npCache.set(o.path, o._k.slice(j + 1)) }
      return o as RawTrack
    })
    bootSub('פענוח הרשימה')
    await applyScan(list)
    shownSig = c.sig
    return true
  } catch { return false }
}
async function applyScan(fresh: RawTrack[]) {
  // נתונים מגרסה קודמת (לפי מספר): המספרים שלהם שייכים לספרייה הנוכחית, לכן מומרים לפי הסריקה החדשה
  const keyed = pendingKeyed ?? currentKeyed(legacyIds ? fresh : raw)
  const fps = async (paths: string[]) => {
    const out: Record<string, string> = {}
    for (let i = 0; i < paths.length; i += 100) Object.assign(out, (await Native.fingerprints({ paths: paths.slice(i, i + 100) })).fp)
    return out
  }
  const r = await attach(keyed, fresh.map((t) => ({ id: t.id, key: localKey(t), size: t.size, path: t.path })), fps)
  bootSub('שיוך הנתונים')
  raw = fresh
  applyIdData(r.data)
  orphans = keysOf(r.orphans).size || Object.keys(r.orphans.fps).length ? r.orphans : null
  fpByKey = r.fps
  pendingKeyed = null; legacyIds = false
  rebuild()
  bootSub('בניית אמנים')
  invalidateIndex(true) // מספרי השירים יכלו להשתנות: האינדקס של התור החכם נבנה מחדש
  save()
  // תמונות האמנים נאספות אחרי שהמסך הראשון מוצג (לא מעכבות את הפתיחה)
  if (bootFinished || !bootT.length) loadArtistImages().catch(() => {})
  else imgAfterBoot = true
}
let imgAfterBoot = false

/* ----------------------------- תמונות אמנים ----------------------------- */
// נאספות ברקע: תמונה בתיקיית השירים (בשם האמן, folder, cover...) או התמונה שבתוך קובץ השיר. נשמרות מוקטנות ונזכרות
const imgPathOf = (id: number) => (st.showImg !== false && st.artImg?.[keyOfId.get(id) || ''] ? st.artImg![keyOfId.get(id)!] : null)
const applyImages = () => { artists = artists.map((a) => ({ ...a, image_path: imgPathOf(a.id) })) }
const emitArtists = () => window.dispatchEvent(new CustomEvent('kauto-artists', { detail: null }))
let imgRunning = false
async function loadArtistImages() {
  if (imgRunning || st.showImg === false || !Native.artistImages) return
  imgRunning = true
  try {
    if (st.artImgPerm === undefined && Native.ensureImagePermission) {
      try { st.artImgPerm = (await Native.ensureImagePermission()).granted } catch { st.artImgPerm = false }
      save()
    }
    const m = (st.artImg ||= {})
    const pathsOf = new Map<number, string[]>()
    for (const t of tracks) { const a = pathsOf.get(t.artist_id); if (!a) pathsOf.set(t.artist_id, [t.file_path]); else if (a.length < 4) a.push(t.file_path) }
    const todo = artists.filter((a) => a.name !== UNKNOWN && m[keyOfId.get(a.id) || ''] === undefined).sort((x, y) => y.track_count - x.track_count)
    let lastEmit = Date.now()
    for (let i = 0; i < todo.length; i += 20) {
      if ((st.showImg as boolean | undefined) === false) break
      const items = todo.slice(i, i + 20).map((a) => ({ key: keyOfId.get(a.id)!, name: a.name, paths: pathsOf.get(a.id) || [] })).filter((x) => x.key)
      const { img } = await Native.artistImages({ items })
      for (const it of items) m[it.key] = img?.[it.key] ?? ''
      applyImages(); save()
      if (Date.now() - lastEmit > 1500 || i + 20 >= todo.length) { lastEmit = Date.now(); emitArtists() }
    }
  } catch { /* ננסה בפעם הבאה */ } finally { imgRunning = false }
}
async function setShowArtistImages(on: boolean) {
  st.showImg = !!on
  if (on && Native.ensureImagePermission) {
    // הפעלה ידנית: מבקשים שוב הרשאה לתמונות; אם ניתנה עכשיו, מחפשים שוב אצל מי שלא נמצאה לו תמונה
    try { const g = (await Native.ensureImagePermission()).granted; if (g && !st.artImgPerm) { for (const [k, v] of Object.entries(st.artImg || {})) if (!v) delete st.artImg![k] } st.artImgPerm = g } catch { /* ignore */ }
  }
  save(); applyImages(); emitArtists()
  if (on) loadArtistImages().catch(() => {})
  return st.showImg
}

/* --------------------------------- תיקיות --------------------------------- */
let dirIdx: Map<string, number> | null = null
const getDirIndex = () => {
  if (dirIdx) return dirIdx
  const m = new Map<string, number>()
  for (const t of tracks) {
    const root = rootOf(t.file_path)
    let d = t.file_path.slice(0, t.file_path.lastIndexOf('/'))
    for (;;) { m.set(d, (m.get(d) || 0) + 1); if (d === root || d.length <= 1) break; d = d.slice(0, d.lastIndexOf('/')) }
  }
  return (dirIdx = m)
}
const roots = () => [...new Set(tracks.map((t) => rootOf(t.file_path)))].sort((a, b) => collator.compare(a, b))
const baseName = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const tracksUnder = (dir: string) => tracks.filter((t) => under(t.file_path, dir) && np(t.file_path) !== np(dir))
const byName = (a: Track, b: Track) => collator.compare(baseName(a.file_path), baseName(b.file_path))

/* ---------------------------- ניתוח מיובא (וקטורים) ---------------------------- */
const IDB = 'kauto_vectors'
const idb = (): Promise<IDBDatabase> => new Promise((res, rej) => { const r = indexedDB.open(IDB, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
const idbGet = async (k: string) => { const d = await idb(); return new Promise<any>((res, rej) => { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error) }) }
/** האם מפתח קיים, בלי לקרוא את התוכן (הניתוח מהמחשב הוא עשרות מגה: קריאה שלו רק כדי לבדוק קיום מאטה את הפתיחה) */
const idbHas = async (k: string) => { const d = await idb(); return new Promise<boolean>((res, rej) => { const q = d.transaction('kv').objectStore('kv').count(k); q.onsuccess = () => res(q.result > 0); q.onerror = () => rej(q.error) }) }
const idbSet = async (k: string, v: any) => { const d = await idb(); return new Promise<void>((res, rej) => { const q = d.transaction('kv', 'readwrite').objectStore('kv').put(v, k); q.onsuccess = () => res(); q.onerror = () => rej(q.error) }) }

const DIMS = 1280, ACTS = 400, HARM = 24
let LUT: Float32Array | null = null
const lut = () => { if (!LUT) { LUT = new Float32Array(65536); for (let i = 0; i < 65536; i++) LUT[i] = f16ToF32(i) } return LUT }

interface Index { ids: number[]; rowOfId: Map<number, number>; vecs: Float32Array; excl: Uint8Array; cluster: Int16Array; ac: Float32Array | null; k: number
  pcArtist: Int32Array | null   // מזהה האמן במחשב לכל שיר (אחרי מיזוגי אמנים שנעשו שם), -1 = לא ידוע
  grp: Int16Array | null; grpNames: string[]  // קבוצת הסגנון שהמחשב חישב לכל שיר, -1 = בלי קבוצה (וכל שיר שנותח בטלפון)
  nPc: number                   // השורות 0..nPc-1 מהמחשב, השאר נותחו בטלפון
  harm: Float32Array | null; hasHarm: Uint8Array | null  // פרופיל הרמוני (24 רבעי טון) לכל שיר
  clusterCos: number[][] | null
  named: Uint8Array                // השם מעיד על הופעה
  liveP: Float32Array | null       // הסתברות הופעה (מהמחשב, או מהמודל של המחשב/הטלפון); null = עוד לא חושב
  liveF: Float32Array; hasLF: Uint8Array // מאפייני השמע (לשירים שנותחו בטלפון)
  flow: Float32Array; hasFlow: Uint8Array // זרימה: התחלה/סוף, דעיכה, קצב ועוצמה
  tags: Map<number, Record<string, number[]>>; tagClasses: Record<string, string[]> // סיווגים נוספים (מהמחשב)
}

/* ----------------------------- ניתוח בטלפון: אחסון ----------------------------- */
// כל שיר שנותח בטלפון נשמר ב-IndexedDB בגושים של 512 שירים (וקטור f32 + סגנונות גולמיים), לפי מפתח "גודל|נתיב".
// כך אין צורך לכתוב מחדש את כל הנתונים אחרי כל שיר, ושיר שעבר מספר ב-MediaStore עדיין מזוהה.
const CHUNK = 512
interface LocalChunk { keys: string[]; fps: (string | null)[]; vec: ArrayBuffer; act: ArrayBuffer; has: Uint8Array; n: number; harm?: ArrayBuffer; hh?: Uint8Array; lf?: ArrayBuffer; lh?: Uint8Array; ff?: ArrayBuffer; fh?: Uint8Array }
let localIdx: Map<string, { c: number; r: number }> | null = null
let localChunkCount = 0
let lastChunk: { c: number; data: LocalChunk } | null = null
/** מפתח יציב של שיר ("גודל|נתיב"). נשמר על האובייקט, כי הוא מחושב הרבה פעמים (ונשמר גם ברשימה השמורה) */
const localKey = (r: { size: number; path: string; _k?: string }) => r._k ?? (r._k = r.size + '|' + np(r.path))
const emptyChunk = (): LocalChunk => ({ keys: [], fps: [], vec: new ArrayBuffer(CHUNK * DIMS * 4), act: new ArrayBuffer(CHUNK * ACTS * 4), has: new Uint8Array(CHUNK), n: 0, harm: new ArrayBuffer(CHUNK * HARM * 4), hh: new Uint8Array(CHUNK) })
async function ensureLocal() {
  if (localIdx) return localIdx
  const m = new Map<string, { c: number; r: number }>()
  const meta = await idbGet('local-meta').catch(() => null)
  localChunkCount = meta?.chunks ?? 0
  for (let c = 0; c < localChunkCount; c++) {
    const ch: LocalChunk | undefined = await idbGet('local-' + c)
    if (!ch) continue
    ch.keys.forEach((k, r) => { if (k) m.set(k, { c, r }) })
    if (c === localChunkCount - 1) lastChunk = { c, data: ch }
  }
  return (localIdx = m)
}
const b64ToF32 = (b: string) => { const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer) }
/** זרימה בגוש: fh = 1 יש, 2 = נבדק ואין (שיר קצר/שקט), 0 = עוד לא נבדק */
function setFlow(ch: LocalChunk, r: number, b64: string | undefined) {
  if (!ch.ff || !ch.fh) { ch.ff = new ArrayBuffer(CHUNK * FLOW_DIMS * 4); ch.fh = new Uint8Array(CHUNK) }
  const fv = b64 ? b64ToF32(b64) : null
  if (fv && fv.length === FLOW_DIMS) { new Float32Array(ch.ff, r * FLOW_DIMS * 4, FLOW_DIMS).set(fv); ch.fh[r] = 1 } else ch.fh[r] = 2
}
/** שירים שנותחו בטלפון לפני שהייתה "זרימה": מפתח -> נשלחים להשלמה (בסוף תור הניתוח) */
const flowTodo = new Set<string>()
/** שומר תוצאות ניתוח מהשירות. תוצאות של בדיקת התאמה למחשב ("cmp:") לא נשמרות, רק נמדדות */
async function storeResults(lines: string[]) {
  if (!lines.length) return 0
  const m = await ensureLocal()
  const dirty = new Map<number, LocalChunk>()
  let stored = 0
  st.localSkip ||= {}; st.localErr ||= {}
  for (const line of lines) {
    let r: any; try { r = JSON.parse(line) } catch { continue }
    const key: string = r.key || ''
    if (key.startsWith('cmp:')) { compareResult(r); continue }
    // השלמת זרימה לשיר שכבר נותח בטלפון (רק פענוח, בלי המודל)
    if (r.status === 'flow') {
      const p0 = m.get(key); flowTodo.delete(key); if (!p0) continue
      const c0: LocalChunk = dirty.get(p0.c) || (lastChunk?.c === p0.c ? lastChunk.data : await idbGet('local-' + p0.c))
      if (!c0) continue
      setFlow(c0, p0.r, r.flow); dirty.set(p0.c, c0); stored++
      continue
    }
    if (r.status !== 'done') {
      st.localSkip[key] = r.status === 'skipped_long' ? 'l' : r.status === 'skipped_short' ? 's' : 'e'
      if (r.status === 'error') { st.localErr[key] = String(r.error || '').slice(0, 200); const ks = Object.keys(st.localErr); if (ks.length > 200) delete st.localErr[ks[0]] }
      continue
    }
    if (!r.vec) continue
    delete st.localSkip[key]; delete st.localErr[key]
    let pos = m.get(key)
    let ch: LocalChunk
    if (pos) {
      ch = dirty.get(pos.c) || (lastChunk?.c === pos.c ? lastChunk.data : await idbGet('local-' + pos.c))
    } else {
      if (!lastChunk || lastChunk.data.n >= CHUNK) { lastChunk = { c: localChunkCount++, data: emptyChunk() } }
      ch = lastChunk.data
      pos = { c: lastChunk.c, r: ch.n++ }
      m.set(key, pos)
    }
    ch.keys[pos.r] = key; ch.fps[pos.r] = r.fp ?? null
    new Float32Array(ch.vec, pos.r * DIMS * 4, DIMS).set(b64ToF32(r.vec))
    const act = r.act ? b64ToF32(r.act) : null
    if (act && act.length === ACTS) { new Float32Array(ch.act, pos.r * ACTS * 4, ACTS).set(act); ch.has[pos.r] = 1 } else ch.has[pos.r] = 0
    if (!ch.harm || !ch.hh) { ch.harm = new ArrayBuffer(CHUNK * HARM * 4); ch.hh = new Uint8Array(CHUNK) } // גוש ישן, מלפני ההרמוניה
    const hv = r.harm ? b64ToF32(r.harm) : null
    if (hv && hv.length === HARM) { new Float32Array(ch.harm, pos.r * HARM * 4, HARM).set(hv); ch.hh[pos.r] = 1 } else ch.hh[pos.r] = 0
    if (!ch.lf || !ch.lh) { ch.lf = new ArrayBuffer(CHUNK * LIVE_DIMS * 4); ch.lh = new Uint8Array(CHUNK) } // גוש ישן, מלפני זיהוי ההופעות
    const lv = r.live ? b64ToF32(r.live) : null
    if (lv && lv.length === LIVE_DIMS) { new Float32Array(ch.lf, pos.r * LIVE_DIMS * 4, LIVE_DIMS).set(lv); ch.lh[pos.r] = 1 } else ch.lh[pos.r] = 0
    // בלי זרימה בשורה = גרסה ישנה של האפליקציה: נשאר "לא נבדק" ויושלם
    if (r.flow) { setFlow(ch, pos.r, r.flow); flowTodo.delete(key) } else if (ch.fh) ch.fh[pos.r] = 0
    dirty.set(pos.c, ch)
    stored++
  }
  for (const [c, ch] of dirty) await idbSet('local-' + c, ch)
  await idbSet('local-meta', { chunks: localChunkCount, version: 1 })
  save()
  if (stored) invalidateIndex()
  return stored
}

/* ----------------------------- האינדקס: מחשב + טלפון ----------------------------- */
let index: Index | null = null
let indexLoading: Promise<Index | null> | null = null
// בזמן ניתוח לא בונים את האינדקס מחדש אחרי כל קבוצת תוצאות (כמו במחשב): לכל היותר פעם ב-10 דקות, ובסוף הניתוח
let indexDirty = false, indexBuiltAt = 0
const RELOAD_EVERY_MS = 10 * 60 * 1000
function invalidateIndex(force = false) {
  if (!force && nativeState.running && index) { indexDirty = true; return }
  index = null; indexLoading = null; indexDirty = false; combined = null; groupCache = null
}
async function getIndex(): Promise<Index | null> {
  if (index && indexDirty && Date.now() - indexBuiltAt > RELOAD_EVERY_MS) invalidateIndex(true)
  if (index) return index
  if (!indexLoading) indexLoading = buildIndex().then((ix) => { index = ix; indexBuiltAt = Date.now(); indexLoading = null; if (ix && !ix.liveP) void liveTrainPhone(ix); return ix })
  return indexLoading
}
async function buildIndex(): Promise<Index | null> {
  const lm = await ensureLocal()
  // שורות מהמחשב (מיובאות)
  const rec = st.vec ? await idbGet('vectors') : null
  const pcIds: number[] = [], pcRows: number[] = []
  if (rec && st.vec) for (const [tid, row] of Object.entries(st.vec.rowOf)) { if (byId.has(Number(tid))) { pcIds.push(Number(tid)); pcRows.push(row) } }
  // שורות שנותחו בטלפון: רק לשירים שלא הגיעו מהמחשב (המחשב קובע, כדי ששני המכשירים יתנהגו אותו דבר)
  const pcSet = new Set(pcIds)
  const loc: { id: number; c: number; r: number }[] = []
  for (const r of raw) {
    if (pcSet.has(r.id) || !byId.has(r.id)) continue
    const p = lm.get(localKey(r)); if (p) loc.push({ id: r.id, c: p.c, r: p.r })
  }
  const nPc = pcIds.length, n = nPc + loc.length
  if (!n) return null
  const ids = [...pcIds, ...loc.map((x) => x.id)]
  const vecs = new Float32Array(n * DIMS), excl = new Uint8Array(n), cluster = new Int16Array(n).fill(-1)
  const half = rec?.dtype === 'f16', L = lut()
  const src16 = rec && half ? new Uint16Array(rec.buf) : null, src32 = rec && !half ? new Float32Array(rec.buf) : null
  const arec = rec ? await idbGet('acts') : null, ahalf = arec?.dtype === 'f16'
  const a16 = arec && ahalf ? new Uint16Array(arec.buf) : null, a32 = arec && !ahalf ? new Float32Array(arec.buf) : null
  const pcArtist = rec?.pcArtist ? new Int32Array(n).fill(-1) : null
  const grpNames: string[] = rec?.grpNames || [], grp = rec?.grp ? new Int16Array(n).fill(-1) : null
  // סגנונות: שורות המחשב כבר מוכנות; שורות הטלפון גולמיות, ומוכנות כאן עם ממוצע המחשב (או של הטלפון, אם אין)
  const rawLocAct = new Float32Array(loc.length * ACTS), hasLoc = new Uint8Array(loc.length)
  // פרופילים הרמוניים: מהמחשב (בייבוא) ומהטלפון (בניתוח)
  const hrec = rec ? await idbGet('harmony').catch(() => null) : null
  const harm = new Float32Array(n * HARM), hasHarm = new Uint8Array(n)
  const hsrc = hrec ? new Float32Array(hrec.buf) : null
  // הופעות: הסתברות מהמחשב לשורות שלו; לשורות הטלפון - מאפייני השמע, והמודל יחשב
  const lrec = rec ? await idbGet('live').catch(() => null) : null
  const lsrc: Float32Array | null = lrec?.prob ? new Float32Array(lrec.prob) : null
  const liveF = new Float32Array(n * LIVE_DIMS), hasLF = new Uint8Array(n)
  const liveP = new Float32Array(n)
  // זרימה: מהמחשב (בייבוא) ומהטלפון (בניתוח)
  const frec = rec ? await idbGet('flow').catch(() => null) : null
  const fsrc: Float32Array | null = frec?.buf ? new Float32Array(frec.buf) : null
  const flow = new Float32Array(n * FLOW_DIMS), hasFlow = new Uint8Array(n)
  const trec = rec ? await idbGet('tags').catch(() => null) : null
  const tags = new Map<number, Record<string, number[]>>()
  let anyAct = !!arec
  pcRows.forEach((row, i) => {
    const o = i * DIMS, s0 = row * DIMS
    if (half) for (let d = 0; d < DIMS; d++) vecs[o + d] = L[src16![s0 + d]]
    else vecs.set(src32!.subarray(s0, s0 + DIMS), o)
    excl[i] = rec.excl[row]; cluster[i] = rec.cluster ? rec.cluster[row] : -1
    if (pcArtist) pcArtist[i] = rec.pcArtist[row]
    if (grp) grp[i] = rec.grp[row]
    if (hsrc && hrec.has[row]) { harm.set(hsrc.subarray(row * HARM, (row + 1) * HARM), i * HARM); hasHarm[i] = 1 }
    if (lsrc) liveP[i] = lsrc[row] ?? 0
    if (trec?.rows?.[row]) tags.set(ids[i], trec.rows[row])
    if (fsrc && fsrc[row * FLOW_DIMS + 1] > 0) { flow.set(fsrc.subarray(row * FLOW_DIMS, (row + 1) * FLOW_DIMS), i * FLOW_DIMS); hasFlow[i] = 1 }
  })
  // גושי הטלפון: טוענים אחד אחד ומעתיקים
  const byChunk = new Map<number, number[]>()
  loc.forEach((x, j) => { (byChunk.get(x.c) || byChunk.set(x.c, []).get(x.c)!).push(j) })
  for (const [c, js] of byChunk) {
    const ch: LocalChunk | undefined = lastChunk?.c === c ? lastChunk.data : await idbGet('local-' + c)
    if (!ch) continue
    const cv = new Float32Array(ch.vec), ca = new Float32Array(ch.act)
    for (const j of js) {
      const r = loc[j].r, i = nPc + j
      vecs.set(cv.subarray(r * DIMS, (r + 1) * DIMS), i * DIMS)
      if (ch.has[r]) { rawLocAct.set(ca.subarray(r * ACTS, (r + 1) * ACTS), j * ACTS); hasLoc[j] = 1; anyAct = true }
      if (ch.harm && ch.hh?.[r]) { harm.set(new Float32Array(ch.harm, r * HARM * 4, HARM), i * HARM); hasHarm[i] = 1 }
      if (ch.lf && ch.lh?.[r]) { liveF.set(new Float32Array(ch.lf, r * LIVE_DIMS * 4, LIVE_DIMS), i * LIVE_DIMS); hasLF[i] = 1 }
      if (ch.ff && ch.fh?.[r] === 1) { flow.set(new Float32Array(ch.ff, r * FLOW_DIMS * 4, FLOW_DIMS), i * FLOW_DIMS); hasFlow[i] = 1 }
      else if (!ch.fh?.[r] && ch.keys[r]) flowTodo.add(ch.keys[r])
      excl[i] = looksLikeMix(byId.get(loc[j].id)?.title || '') ? 1 : 0
    }
  }
  let ac: Float32Array | null = null, k = arec?.k ?? 0
  if (anyAct) {
    ac = new Float32Array(n * ACTS)
    pcRows.forEach((row, i) => { if (!arec) return; const so = row * ACTS; if (a16) for (let d = 0; d < ACTS; d++) ac![i * ACTS + d] = L[a16[so + d]]; else ac!.set(a32!.subarray(so, so + ACTS), i * ACTS) })
    const mean = st.pcAnalysis?.actsMean ?? actsMean(rawLocAct, loc.length, hasLoc)
    ac.set(prepareActsWith(rawLocAct, loc.length, hasLoc, mean), nPc * ACTS)
    if (!k) { const has = new Uint8Array(n); for (let i = 0; i < n; i++) { if (i >= nPc) has[i] = hasLoc[i - nPc]; else { for (let d = 0; d < ACTS; d++) if (ac[i * ACTS + d] !== 0) { has[i] = 1; break } } } k = calibrate(vecs, DIMS, ac, n, has) }
  }
  // אשכולות לשירים שנותחו בטלפון: המרכז הקרוב מבין אשכולות המחשב; בלי ייבוא - האשכולות של הטלפון עצמו
  let clusterCos: number[][] | null = st.vec?.clusterCos ?? null
  if (loc.length) {
    if (clusterCos && nPc) assignToPcClusters(vecs, nPc, n, cluster, clusterCos.length)
    else {
      const lc = await idbGet('local-clusters').catch(() => null)
      if (lc?.assign) { clusterCos = lc.cos; const rawById = new Map(raw.map((x) => [x.id, x])); for (let j = 0; j < loc.length; j++) { const raw0 = rawById.get(loc[j].id); const a = raw0 ? lc.assign[localKey(raw0)] : undefined; if (a !== undefined) cluster[nPc + j] = a } }
    }
  }
  const named = new Uint8Array(n)
  for (let i = 0; i < n; i++) { const t = byId.get(ids[i]); if (t && nameLooksLive(t.title, t.album, t.file_path)) named[i] = 1 }
  // שורות הטלפון: עם המודל של המחשב (אם יובא). בלי ייבוא בכלל - הטלפון לומד לבד אחרי הבנייה (liveTrainPhone)
  const pcModel: LiveModel | null = lrec?.model || null
  liveFromPc = !!(lsrc || pcModel)
  let ready = !!lsrc || !loc.length
  if (pcModel && loc.length) { for (let i = nPc; i < n; i++) liveP[i] = liveProb(pcModel, vecs, i * DIMS, liveF, i * LIVE_DIMS, !!hasLF[i]); ready = true }
  else if (lrec?.heuristic && loc.length) { for (let i = nPc; i < n; i++) liveP[i] = hasLF[i] ? heuristicLive(liveF, i * LIVE_DIMS) : 0; ready = true }
  return { ids, rowOfId: new Map(ids.map((id, i) => [id, i])), vecs, excl, cluster, ac, k, pcArtist, grp, grpNames, nPc, clusterCos, harm, hasHarm, named, liveP: ready && (lsrc || pcModel || lrec?.heuristic) ? liveP : null, liveF, hasLF, flow, hasFlow, tags, tagClasses: trec?.classes || {} }
}

/* ----------------------------- הופעות ----------------------------- */
/** בלי מודל מהמחשב: לומדים בטלפון מהשירים שהשם או הסימון הידני מעידים שהם הופעה (ברקע, בהפסקות) */
let liveTraining: Index | null = null, liveAgain = false, liveFromPc = false
let liveRetrainT: ReturnType<typeof setTimeout> | null = null
async function liveTrainPhone(ix: Index, force = false) {
  if (!force && ix.liveP) return
  if (liveTraining === ix) { liveAgain = true; return }
  liveTraining = ix
  try {
   do {
    liveAgain = false
    const n = ix.ids.length, labels = new Int8Array(n)
    for (let i = 0; i < n; i++) { const m = st.liveMarks?.[ix.ids[i]]; labels[i] = m === true ? 1 : m === false ? -1 : ix.named[i] ? 1 : 0 }
    const tick = () => new Promise<void>((r) => setTimeout(r, 0))
    const model = await trainLive(n, ix.vecs, DIMS, ix.liveF, ix.hasLF, labels, tick, 4)
    const p = new Float32Array(n)
    for (let i = 0; i < n; i++) p[i] = model ? liveProb(model, ix.vecs, i * DIMS, ix.liveF, i * LIVE_DIMS, !!ix.hasLF[i]) : ix.hasLF[i] ? heuristicLive(ix.liveF, i * LIVE_DIMS) : 0
    ix.liveP = p
   } while (liveAgain)
  } catch { /* בלי מודל: רק שם וסימון ידני */ } finally { if (liveTraining === ix) liveTraining = null }
}
const liveAt = (ix: Index, i: number, thr: number) => isLiveDecision(st.liveMarks?.[ix.ids[i]], !!ix.named[i], ix.liveP ? ix.liveP[i] : null, thr)
/** הקצאה לאשכול: argmax_c (x·c - mean·c) במרחב המרוכז, כמו ב-cluster.ts. המרכזים מחושבים משירי המחשב לפי ההקצאה שלו */
function assignToPcClusters(vecs: Float32Array, nPc: number, n: number, cluster: Int16Array, K: number) {
  const mean = new Float64Array(DIMS)
  for (let i = 0; i < nPc; i++) for (let d = 0; d < DIMS; d++) mean[d] += vecs[i * DIMS + d]
  for (let d = 0; d < DIMS; d++) mean[d] /= nPc
  const cent = new Float32Array(K * DIMS), cnt = new Int32Array(K)
  for (let i = 0; i < nPc; i++) { const c = cluster[i]; if (c < 0 || c >= K) continue; cnt[c]++; for (let d = 0; d < DIMS; d++) cent[c * DIMS + d] += vecs[i * DIMS + d] - mean[d] }
  const cm = new Float64Array(K)
  for (let c = 0; c < K; c++) { let s = 0; for (let d = 0; d < DIMS; d++) s += cent[c * DIMS + d] ** 2; s = Math.sqrt(s) || 1; for (let d = 0; d < DIMS; d++) cent[c * DIMS + d] /= s; let m = 0; for (let d = 0; d < DIMS; d++) m += mean[d] * cent[c * DIMS + d]; cm[c] = m }
  for (let i = nPc; i < n; i++) {
    let best = -1, bs = -Infinity
    for (let c = 0; c < K; c++) { if (!cnt[c]) continue; let s = 0; const o = c * DIMS, p = i * DIMS; for (let d = 0; d < DIMS; d++) s += vecs[p + d] * cent[o + d]; s -= cm[c]; if (s > bs) { bs = s; best = c } }
    cluster[i] = best
  }
}
/** בלי ייבוא מהמחשב: אשכולות סגנון מהשירים שנותחו בטלפון (אותו אלגוריתם כמו במחשב), אחרי ניתוח של 200 שירים ומעלה */
async function computeLocalClusters() {
  const ix = await getIndex()
  if (!ix || ix.nPc > 0 || ix.ids.length < 200) return
  const r = await kmeansSpherical(ix.vecs, DIMS, ix.ids.length, chooseK(ix.ids.length), {}, () => new Promise((res) => setTimeout(res, 0)))
  const assign: Record<string, number> = {}, rawById = new Map(raw.map((x) => [x.id, x]))
  ix.ids.forEach((id, i) => { const x = rawById.get(id); if (x) assign[localKey(x)] = r.assign[i] })
  await idbSet('local-clusters', { assign, cos: r.cos, at: Date.now(), n: ix.ids.length })
  invalidateIndex(true)
}

/* ----------------------------- ניתוח בטלפון: בקרה ----------------------------- */
let nativeState: NativeAnalysis = { running: false, state: 'idle', done: 0, total: 0, failed: 0, current: '', error: '', model: false, modelSize: 0 }
let compare: { pending: Set<string>; cos: number[]; errors: number; at: number } | null = null
function compareResult(r: any) {
  if (!compare) return
  const id = Number(String(r.key).slice(4)); compare.pending.delete(r.key)
  const ix = index; const i = ix?.rowOfId.get(id)
  if (r.status !== 'done' || !r.vec || !ix || i === undefined || i >= ix.nPc) { compare.errors++; return }
  const v = b64ToF32(r.vec); let s = 0; for (let d = 0; d < DIMS; d++) s += v[d] * ix.vecs[i * DIMS + d]
  compare.cos.push(s)
}
const emitAnalysis = () => window.dispatchEvent(new CustomEvent('kauto-analysis', { detail: null }))
let draining = false
async function drainNow() {
  if (draining) return
  draining = true
  try { const { lines } = await Native.drainAnalysis(); if (lines.length) await storeResults(lines) } catch { /* ננסה שוב בפעם הבאה */ } finally { draining = false }
}
let drainT: number | undefined
async function onNativeAnalysis(e: NativeAnalysis) {
  const wasRunning = nativeState.running
  nativeState = e
  window.clearTimeout(drainT)
  drainT = window.setTimeout(drainNow, e.running ? 2500 : 0)
  if (wasRunning && !e.running) {
    await drainNow()
    invalidateIndex(true)
    try { await computeLocalClusters() } catch { /* לא קריטי */ }
    pushAutoTodo().catch(() => {})
  }
  emitAnalysis()
}
/** השירים שעוד צריך לנתח בטלפון: לא הגיעו מהמחשב, לא נותחו כאן, לא דולגו, ולא ארוכים מהסף */
function phoneTodo(maxSec: number) {
  const lm = localIdx!, pc = st.vec?.rowOf || {}, skip = st.localSkip || {}
  const todo: { id: number; key: string; path: string; title: string }[] = []
  let long = 0
  for (const r of raw) {
    if (!byId.has(r.id) || pc[r.id] !== undefined) continue
    const key = localKey(r)
    if (lm.has(key) || skip[key]) continue
    if (r.durationSec && r.durationSec > maxSec) { long++; continue }
    todo.push({ id: r.id, key, path: r.path, title: byId.get(r.id)!.title })
  }
  return { todo, long }
}
/** השלמות "זרימה" לשירים שנותחו בטלפון לפני שהייתה (רק פענוח, מהיר), בסוף התור */
function flowJobs() {
  if (!flowTodo.size) return []
  const out: { id: number; key: string; path: string; title: string; flowOnly: boolean }[] = []
  for (const r of raw) { const k = localKey(r); if (flowTodo.has(k) && byId.has(r.id)) out.push({ id: r.id, key: k, path: r.path, title: byId.get(r.id)!.title, flowOnly: true }) }
  return out
}
async function phoneStatus() {
  const lm = await ensureLocal()
  try { nativeState = await Native.analysisStatus() } catch { /* ignore */ }
  const maxSec = st.pcAnalysis?.maxSeconds ?? DEFAULT_MAX_SECONDS
  const { todo, long } = phoneTodo(maxSec)
  const skip = Object.values(st.localSkip || {})
  let phone = 0; for (const r of raw) if (byId.has(r.id) && (st.vec?.rowOf?.[r.id] === undefined) && lm.has(localKey(r))) phone++
  const pc = st.vec ? Object.keys(st.vec.rowOf).filter((id) => byId.has(Number(id))).length : 0
  const cmp = compare ? { n: compare.cos.length, pending: compare.pending.size, errors: compare.errors, avg: compare.cos.length ? compare.cos.reduce((a, b) => a + b, 0) / compare.cos.length : null, min: compare.cos.length ? Math.min(...compare.cos) : null } : null
  // total/done = התקדמות הריצה הנוכחית; library = כל השירים בספרייה
  return { ...nativeState, phone, pc, todo: todo.length, long: long + skip.filter((x) => x === 'l').length, errors: skip.filter((x) => x === 'e').length, library: tracks.length, compare: cmp, maxSeconds: maxSec }
}
/** ניתוח אוטומטי בזמן טעינה: השירות של המערכת מקבל את רשימת השירים שנשארו (מתעדכנת אחרי כל איסוף תוצאות) */
let autoSig = ''
async function pushAutoTodo(force = false) {
  if (!nativeState.auto || !Native.setAutoAnalyze) return
  await ensureLocal()
  const maxSec = st.pcAnalysis?.maxSeconds ?? DEFAULT_MAX_SECONDS
  const { todo } = phoneTodo(maxSec)
  const sig = todo.length + '|' + flowTodo.size + '|' + (todo[0]?.key || '') + '|' + (todo[todo.length - 1]?.key || '')
  if (!force && sig === autoSig) return
  autoSig = sig
  try { await Native.setAutoAnalyze({ on: true, tracks: [...shuffled(todo), ...flowJobs()], maxSeconds: maxSec, patches: st.pcAnalysis?.patches ?? DEFAULT_PATCHES }) } catch { autoSig = '' }
}
async function phoneSetAuto(on: boolean) {
  if (on) { nativeState = { ...nativeState, auto: true }; await drainNow(); await pushAutoTodo(true) }
  else await Native.setAutoAnalyze({ on: false })
  try { nativeState = await Native.analysisStatus() } catch { /* ignore */ }
  return phoneStatus()
}
async function phoneStart() {
  await ensureLocal(); await drainNow()
  const maxSec = st.pcAnalysis?.maxSeconds ?? DEFAULT_MAX_SECONDS
  const { todo } = phoneTodo(maxSec)
  await getIndex() // ממלא את רשימת ההשלמות
  const extra = flowJobs()
  if (!todo.length && !extra.length) return { ...(await phoneStatus()), message: 'כל השירים כבר נותחו' }
  // סדר אקראי, כמו במחשב: התור החכם משתפר בכל הספרייה במקביל
  nativeState = await Native.startAnalysis({ tracks: [...shuffled(todo), ...extra], maxSeconds: maxSec, patches: st.pcAnalysis?.patches ?? DEFAULT_PATCHES, threads: 2 })
  emitAnalysis()
  return phoneStatus()
}
/* ----------------------------- "פתח באמצעות" ----------------------------- */
// הקובץ שנפתח מתורגם לשיר: מהספרייה אם הוא שם (כך עובדים התור החכם, האמן והתמונה), אחרת שיר זמני שמתנגן מהקובץ עצמו
let openedPending: Track | null = null
function trackForOpened(o: OpenedFile): Track | null {
  const base = (p: string) => p.slice(p.lastIndexOf('/') + 1).toLowerCase()
  let t = o.mediaId >= 0 ? byId.get(o.mediaId) : undefined
  if (!t && o.path) { const k = np(o.path); t = tracks.find((x) => np(x.file_path) === k) }
  if (!t && o.name) { const n = o.name.toLowerCase(), sz = new Map(raw.map((r) => [r.id, r.size])); t = tracks.find((x) => base(x.file_path) === n && (o.size < 0 || sz.get(x.id) === o.size)) }
  if (t) return t
  // קובץ במכשיר שלא בספרייה (תיקייה שלא נבחרה), או קובץ שהועתק זמנית
  const r = (o.mediaId >= 0 ? raw.find((x) => x.id === o.mediaId) : undefined) || (o.path ? raw.find((x) => np(x.path) === np(o.path!)) : undefined)
  const file = r?.path || o.path || o.cachePath
  if (!file) return null
  const name = o.name || file.slice(file.lastIndexOf('/') + 1)
  return { id: r?.id ?? -Date.now(), title: (r?.title || '').trim() || name.replace(/\.[^.]+$/, ''), artist_id: -1, artist_name: r?.artist || 'קובץ שנפתח', album: r?.album || '', file_path: file, duration: r?.durationSec || 0, replay_gain: null, track_no: null, added_at: Date.now() }
}
function onOpenedFile(o: OpenedFile) {
  openedPending = trackForOpened(o)
  window.dispatchEvent(new CustomEvent('kauto-open', { detail: openedPending ? null : (o.error || 'לא ניתן לפתוח את הקובץ') }))
}

/** ניתוח של שיר אחד מהתפריט שלו. שיר ארוך מהסף מנותח בכל זאת (עד 20 דקות, כדי לא למלא את הזיכרון) */
async function analyzeOnePhone(trackId: number): Promise<{ ok: boolean; message: string }> {
  const r = raw.find((x) => x.id === trackId), t = byId.get(trackId)
  if (!r || !t) return { ok: false, message: 'השיר לא נמצא' }
  if (st.vec?.rowOf?.[trackId] !== undefined) return { ok: true, message: 'השיר כבר נותח במחשב' }
  const lm = await ensureLocal(), key = localKey(r)
  if (lm.has(key)) return { ok: true, message: 'השיר כבר נותח' }
  try { nativeState = await Native.analysisStatus() } catch { /* ignore */ }
  if (!nativeState.model) return { ok: false, message: 'קודם צריך לבחור את קובץ המודל (בהגדרות, ניתוח שירים)' }
  if (nativeState.running && nativeState.state !== 'auto') return { ok: false, message: 'ניתוח אחר רץ עכשיו. נסה שוב כשהוא יסתיים' }
  if (st.localSkip) delete st.localSkip[key]
  if (st.localErr) delete st.localErr[key]
  save()
  const maxSec = Math.max(st.pcAnalysis?.maxSeconds ?? DEFAULT_MAX_SECONDS, 1200)
  nativeState = await Native.startAnalysis({ tracks: [{ id: r.id, key, path: r.path, title: t.title }], maxSeconds: maxSec, patches: st.pcAnalysis?.patches ?? DEFAULT_PATCHES, threads: 2 })
  emitAnalysis()
  return { ok: true, message: 'מנתח את השיר… הוא יסומן כמנותח בסיום' }
}

/** בדיקת התאמה: מנתח בטלפון עד 12 שירים שכבר יובאו מהמחשב ומשווה את הווקטורים (1.0 = זהה) */
async function phoneCompare() {
  const ix = await getIndex()
  if (!ix || !ix.nPc) return { error: 'צריך קודם לייבא ניתוח מהמחשב' }
  const pick = shuffled(ix.ids.slice(0, ix.nPc).map((id) => byId.get(id)!).filter((t) => t && t.duration > 30 && t.duration < 480)).slice(0, 12)
  if (!pick.length) return { error: 'אין שירים מתאימים לבדיקה' }
  compare = { pending: new Set(pick.map((t) => 'cmp:' + t.id)), cos: [], errors: 0, at: Date.now() }
  nativeState = await Native.startAnalysis({ tracks: pick.map((t) => ({ id: t.id, key: 'cmp:' + t.id, path: t.file_path, title: t.title })), maxSeconds: 480, patches: DEFAULT_PATCHES, threads: 2 })
  emitAnalysis()
  return phoneStatus()
}
/** מצב הניתוח של שיר, לתפריט השיר */
/** לתפריט השיר: האם זוהה כהופעה ולמה */
async function liveOfTrack(trackId: number) {
  const manual = st.liveMarks?.[trackId] ?? null
  const t = byId.get(trackId)
  const named = t ? nameLooksLive(t.title, t.album, t.file_path) : false
  const ix = await getIndex().catch(() => null)
  const i = ix?.rowOfId.get(trackId)
  const prob = ix?.liveP && i !== undefined ? ix.liveP[i] : null
  const thr = normalizeRadioOpts(st.radio).liveThr
  return { manual, named, prob, auto: named || (prob != null && prob >= thr), live: isLiveDecision(manual, named, prob, thr) }
}
async function analysisOf(trackId: number) {
  const r = raw.find((x) => x.id === trackId); if (!r) return { status: 'none', mix: false }
  const t = byId.get(trackId), mix = looksLikeMix(t?.title || '')
  if (st.vec?.rowOf?.[trackId] !== undefined) { const ix = index, tg = ix?.tags.get(trackId); return { status: 'done', where: 'pc', mix, tags: tg && ix ? describeTags(tg, ix.tagClasses) : [] } }
  const lm = await ensureLocal(), key = localKey(r)
  if (lm.has(key)) return { status: 'done', where: 'phone', mix }
  const sk = st.localSkip?.[key]
  if (sk) return { status: sk === 'l' ? 'long' : sk === 's' ? 'short' : 'error', where: 'phone', mix, error: st.localErr?.[key] }
  if (r.durationSec && r.durationSec > (st.pcAnalysis?.maxSeconds ?? DEFAULT_MAX_SECONDS)) return { status: 'long', where: 'phone', mix }
  return { status: 'none', mix }
}

let lastPickedUri: string | null = null
let combined: { ix: Index; key: string; space: SimSpace; stats: { mean: number; std: number }; legacyStd: number } | null = null
/**
 * מרחב הדמיון: משולב עם סגנונות דיסקוגס לפי המשקל, בלי עותק בזיכרון. במצב יחסי הווקטור ממורכז.
 * כשיש ייבוא מהמחשב משתמשים במרכז, בכיול ובפיזור של המחשב, כדי ששני המכשירים יבחרו אותו דבר; בלי ייבוא - מחשבים כאן.
 */
function simCtx(ix: Index, w: number) {
  const mode = normalizeRadioOpts(st.radio).simMode
  const key = w.toFixed(3) + mode
  if (combined && combined.ix === ix && combined.key === key) return combined
  const n = ix.ids.length, pcs = ix.nPc > 0 ? st.pcSpace : null
  const legacy = createSimSpace(ix.vecs, DIMS, ix.ac, n, w, ix.k)
  const legacyStd = pcs?.legacyStd ?? spaceStats(legacy).std
  let space = legacy, stats = spaceStats(legacy)
  if (mode === 'relative') {
    const center = pcs?.center?.length === DIMS ? Float32Array.from(pcs.center) : meanVector(ix.vecs, DIMS, n)
    let kc = pcs?.kc ?? 0
    if (!pcs && ix.ac) { const has = new Uint8Array(n); for (let i = 0; i < n; i++) for (let d = 0; d < ACTS; d++) if (ix.ac[i * ACTS + d] !== 0) { has[i] = 1; break } kc = calibrateCentered(ix.vecs, DIMS, ix.ac, n, has, center) }
    space = createSimSpace(ix.vecs, DIMS, ix.ac, n, w, kc, center)
    stats = pcs && pcs.std > 0 ? { mean: pcs.mean, std: pcs.std } : spaceStats(space)
  }
  combined = { ix, key, space, stats, legacyStd }
  return combined
}
function simIndex(ix: Index, w: number): SimSpace { return simCtx(ix, w).space }
/** דילוג מהיר על שיר שהתור הציע: אות שלילי חלש (כמו במחשב), נשמר 60 יום */
function recordSkip(trackId: number) {
  if (!st.picks?.[trackId]) return false
  const now = Date.now(), sk = (st.skips ||= {})
  sk[trackId] = [...(sk[trackId] || []).filter((t) => now - t < 60 * 86400e3), now]
  for (const [k, v] of Object.entries(sk)) { const f = v.filter((t) => now - t < 60 * 86400e3); if (f.length) sk[Number(k)] = f; else delete sk[Number(k)] }
  save(); return true
}

/* ------------------------- סימונים: מצב וסנכרון עם המחשב ------------------------- */
const markArr = (k: MarkKind) => (k === 'like' ? (st.likes ||= []) : k === 'dt' ? st.disT : st.disA)
const markOn = (k: MarkKind, id: number) => (k === 'lv' ? st.liveMarks?.[id] === true : k === 'nl' ? st.liveMarks?.[id] === false : markArr(k).includes(id))
const noteMark = (k: MarkKind, id: number, ts: number) => { (st.markTs ||= {})[k + ':' + id] = ts }
/** קובע מצב סימון, עם אותם כללים כמו במחשב: לייק מבטל "פחות אהוב" לאותו שיר ולהפך. לא שומר (save) */
function setMark(k: MarkKind, id: number, on: boolean, ts = Date.now()): boolean {
  if (markOn(k, id) === on) return false
  if (k === 'lv' || k === 'nl') {
    const m = (st.liveMarks ||= {})
    const other: MarkKind = k === 'lv' ? 'nl' : 'lv'
    if (on) { if (markOn(other, id)) noteMark(other, id, ts); m[id] = k === 'lv' } else delete m[id]
    noteMark(k, id, ts)
    // כשהמודל נלמד בטלפון (בלי ייבוא מהמחשב): לומדים מחדש כמה שניות אחרי הסימון האחרון
    if (index && !liveFromPc) { if (liveRetrainT) clearTimeout(liveRetrainT); const ix = index; liveRetrainT = setTimeout(() => { liveRetrainT = null; void liveTrainPhone(ix, true) }, 3000) }
    return true
  }
  const a = markArr(k)
  if (on) a.push(id); else a.splice(a.indexOf(id), 1)
  noteMark(k, id, ts)
  if (k !== 'da') {
    const other: MarkKind = k === 'like' ? 'dt' : 'like'
    if (on && markOn(other, id)) { const b = markArr(other); b.splice(b.indexOf(id), 1); noteMark(other, id, ts) }
    setFeedback(id, on ? k === 'like' : null)
  }
  return true
}
async function marksPayload(): Promise<MarksPayload> {
  const ts = st.markTs || {}
  const all: { k: MarkKind; id: number; on: boolean }[] = []
  for (const k of ['like', 'dt', 'da'] as MarkKind[]) for (const id of markArr(k)) all.push({ k, id, on: true })
  for (const [id, v] of Object.entries(st.liveMarks || {})) all.push({ k: v ? 'lv' : 'nl', id: Number(id), on: true })
  const yearAgo = Date.now() - 365 * 86400e3
  for (const [key, t] of Object.entries(ts)) { const [k, id] = key.split(':'); if (t > yearAgo && !markOn(k as MarkKind, Number(id))) all.push({ k: k as MarkKind, id: Number(id), on: false }) }
  const ids = [...new Set(all.filter((m) => m.k !== 'da').map((m) => m.id))].filter((id) => byId.has(id))
  const fps: Record<string, string> = {}
  for (let i = 0; i < ids.length; i += 100) { try { Object.assign(fps, (await Native.fingerprints({ paths: ids.slice(i, i + 100).map((id) => byId.get(id)!.file_path) })).fp) } catch { /* בלי טביעה: יותאם לפי שם */ } }
  const ref = (id: number): TrackRef | null => { const t = byId.get(id); if (!t) return null; return { fp: fps[t.file_path] || null, file: t.file_path.slice(t.file_path.lastIndexOf('/') + 1), title: t.title, artist: t.artist_name, dur: t.duration ?? null } }
  const nameOfArtist = new Map(artists.map((a) => [a.id, a.name]))
  const items: MarkItem[] = []
  for (const m of all) {
    const t = ts[m.k + ':' + m.id] ?? 0
    if (m.k === 'da') { const a = nameOfArtist.get(m.id); if (a) items.push({ k: m.k, on: m.on, ts: t, a }) }
    else { const r = ref(m.id); if (r) items.push({ k: m.k, on: m.on, ts: t, t: r }) }
  }
  const styles = Object.entries(st.styles).map(([id, g]) => ({ a: nameOfArtist.get(Number(id)) || '', g })).filter((x) => x.a && x.g)
  return { format: 'kauto-marks', version: 1, from: 'phone', createdAt: Date.now(), items, styles }
}
/** קליטת סימונים מהמחשב: השינוי המאוחר מנצח; קבוצת סגנון רק לאמן שאין לו קבוצה כאן */
async function applyMarks(p: MarksPayload) {
  if (!p || p.format !== 'kauto-marks' || !Array.isArray(p.items)) throw new Error('קובץ סימונים לא תקין')
  const sizeOf = new Map(raw.map((r) => [r.id, r.size]))
  const ix = refIndex(tracks.map((t) => ({ id: t.id, title: t.title, artist: t.artist_name, dur: t.duration ?? null, file: t.file_path.slice(t.file_path.lastIndexOf('/') + 1), size: sizeOf.get(t.id) ?? null })))
  // טביעות אצבע רק לשירים בטלפון שגודלם תואם לאחד הסימונים
  const want = new Set(p.items.map((it) => fpSize(it.t?.fp ?? null)).filter((x) => x > 0))
  const cand = tracks.filter((t) => want.has(sizeOf.get(t.id) ?? -1))
  const byFp = new Map<string, number>()
  for (let i = 0; i < cand.length; i += 100) {
    try { const { fp } = await Native.fingerprints({ paths: cand.slice(i, i + 100).map((t) => t.file_path) }); for (const t of cand.slice(i, i + 100)) if (fp[t.file_path]) byFp.set(fp[t.file_path], t.id) } catch { /* נמשיך לפי שם */ }
  }
  const resolveTrack = (r: TrackRef): number | null => {
    if (r.fp && byFp.has(r.fp)) return byFp.get(r.fp)!
    const f = ix.fileCands(r).find((c) => !r.fp || c.size === fpSize(r.fp)); if (f) return f.id
    return ix.byName(r)?.id ?? null
  }
  // לייק ו"פחות אהוב" לשיר סותרים זה את זה: שינוי מקומי באחד מהם נחשב שינוי של השיר
  const tsOf = (k: MarkKind, id: number) => st.markTs?.[k + ':' + id] ?? 0
  const localTs = (k: MarkKind, id: number) => (k === 'da' ? tsOf(k, id) : k === 'lv' || k === 'nl' ? Math.max(tsOf('lv', id), tsOf('nl', id)) : Math.max(tsOf('like', id), tsOf('dt', id)))
  const artistByName = new Map(artists.map((a) => [a.name.trim().toLowerCase(), a.id]))
  let applied = 0, unmatched = 0, styles = 0
  for (const it of [...p.items].sort((x, y) => x.ts - y.ts)) {
    const id = it.k === 'da' ? artistByName.get(String(it.a || '').trim().toLowerCase()) ?? null : it.t ? resolveTrack(it.t) : null
    if (id == null) { unmatched++; continue }
    if (shouldApply(it, { on: markOn(it.k, id), ts: localTs(it.k, id) }) && setMark(it.k, id, it.on, it.ts || Date.now())) applied++
  }
  for (const s of p.styles || []) { const id = artistByName.get(String(s.a || '').trim().toLowerCase()); if (id != null && s.g && st.styles[id] === undefined) { st.styles[id] = s.g; styles++ } }
  if (styles) { st.stylesLocal = true; groupCache = null }
  save()
  return { applied, unmatched, styles, total: p.items.length }
}

async function importAnalysis(manifestFile: File, vectorsFile: File, onStep: (m: string) => void, actsFile?: File) {
  onStep('קורא קבצים...')
  const man = JSON.parse(await manifestFile.text())
  if (man.format !== 'kauto-analysis' || man.dims !== DIMS) throw new Error('קובץ manifest לא תקין')
  const buf = await vectorsFile.arrayBuffer()
  const bpv = man.dtype === 'f16' ? 2 : 4
  if (buf.byteLength !== man.count * DIMS * bpv) throw new Error('גודל vectors.bin לא תואם ל-manifest')
  const mt: { fp: string | null; title: string; artist: string; durationSec: number | null; excludeRadio: boolean; styleGroup?: string | null; cluster?: number }[] = man.tracks

  // התאמה לכל השירים במכשיר (לא רק לתיקיות שבספרייה), בכמה שלבים: טביעת אצבע, נתיב, שם קובץ, שם שיר (ראו match.ts)
  const fpFn = async (paths: string[]) => (await Native.fingerprints({ paths })).fp
  const m = await matchImport(mt as ExportRow[], raw.map((r) => ({ id: r.id, path: r.path, size: r.size, title: r.title, artist: r.artist, durationSec: r.durationSec })), fpFn, onStep)
  const rowOf = m.rowOf
  const byFp = m.byFp, byFile = m.byPath + m.byFile, byName = m.byName
  const unmatched = tracks.filter((t) => rowOf[t.id] === undefined).length
  // קבוצות סגנון שסומנו במחשב: מועתקות לאמנים בטלפון (בלי לדרוס סימון שנעשה כאן)
  for (const t of tracks) { const row = rowOf[t.id]; const g = row !== undefined ? mt[row].styleGroup : null; if (g && st.styles[t.artist_id] === undefined) st.styles[t.artist_id] = g }
  onStep('שומר...')
  if (actsFile && man.acts) {
    const abuf = await actsFile.arrayBuffer()
    if (abuf.byteLength !== man.count * 400 * bpv) throw new Error('גודל acts.bin לא תואם ל-manifest')
    await idbSet('acts', { buf: abuf, dtype: man.dtype, k: man.acts.k ?? 0 })
  } else await idbSet('acts', null)
  // מזהה האמן במחשב וקבוצת הסגנון שהמחשב חישב: כך "אותו אמן" וחסימת סגנונות זהים בשני המכשירים
  const hasPcArtist = mt.some((t: any) => t.artistId != null), hasGrp = mt.some((t: any) => t.group !== undefined)
  const grpNames = [...new Set(mt.map((t: any) => t.group).filter(Boolean))] as string[]
  const gIdx = new Map(grpNames.map((g, i) => [g, i]))
  await idbSet('vectors', {
    buf, dtype: man.dtype, excl: Uint8Array.from(mt.map((t) => (t.excludeRadio ? 1 : 0))), cluster: Int16Array.from(mt.map((t) => t.cluster ?? -1)),
    pcArtist: hasPcArtist ? Int32Array.from(mt.map((t: any) => t.artistId ?? -1)) : null,
    grp: hasGrp ? Int16Array.from(mt.map((t: any) => (t.group ? gIdx.get(t.group)! : -1))) : null, grpNames,
  })
  // הגדרות התור של המחשב (כולל משקל הסגנונות שנלמד שם): הטלפון מתנהג אותו דבר. ייבוא חוזר מעדכן אותן
  if (man.radio) {
    st.radio = { ...defaults().radio, ...st.radio }
    for (const k of ['minScore', 'maxPerArtist', 'windowSize', 'clusterPenalty', 'actWeight', 'minZ', 'tasteWeight', 'skipPenalty', 'harmonyWeight', 'liveThr'] as const) { const v = Number(man.radio[k]); if (Number.isFinite(v)) (st.radio as any)[k] = v }
    if (typeof man.radio.liveFilter === 'boolean') st.radio.liveFilter = man.radio.liveFilter
    if (man.radio.simMode === 'legacy' || man.radio.simMode === 'relative') st.radio.simMode = man.radio.simMode
  }
  st.pcSpace = man.space && Array.isArray(man.space.center) ? man.space : null
  // פרופילים הרמוניים של המחשב (בתוך manifest, חצי דיוק): נשמרים כ-f32 לפי סדר השורות
  // סיווגים נוספים (מצב רוח, קול) מהמחשב, לפי שורות הייבוא
  if (man.tags?.rows) { await idbSet('tags', { classes: man.tags.classes || {}, rows: man.tags.rows }); if (typeof man.tags.maleOnly === 'boolean') st.voiceMaleOnly = man.tags.maleOnly }
  else await idbSet('tags', null)
  if (man.flow?.b64 && man.flow.dims === FLOW_DIMS) await idbSet('flow', { buf: b64ToF32(man.flow.b64).slice().buffer })
  else await idbSet('flow', null)
  if (man.harmony?.b64 && man.harmony.dims === HARM) {
    const hb = Uint8Array.from(atob(man.harmony.b64), (c) => c.charCodeAt(0)), h16 = new Uint16Array(hb.buffer), L2 = lut()
    const hf = new Float32Array(man.count * HARM); for (let i = 0; i < hf.length && i < h16.length; i++) hf[i] = L2[h16[i]]
    const has = Uint8Array.from(atob(man.harmony.has || ''), (c) => c.charCodeAt(0))
    await idbSet('harmony', { buf: hf.buffer, has })
  } else await idbSet('harmony', null)
  // זיהוי הופעות מהמחשב: הסתברות לכל שורה + המודל (לשירים שהטלפון ניתח לבד)
  if (man.live?.prob) {
    const lb = Uint8Array.from(atob(man.live.prob), (c) => c.charCodeAt(0)), l16 = new Uint16Array(lb.buffer), L3 = lut()
    const lf = new Float32Array(man.count); for (let i = 0; i < lf.length && i < l16.length; i++) lf[i] = L3[l16[i]]
    await idbSet('live', { prob: lf.buffer, model: man.live.model || null, heuristic: !!man.live.heuristic })
  } else await idbSet('live', null)
  if (man.weights) st.weights = { ...W, ...man.weights }
  st.stylesLocal = false
  st.vec = { count: man.count, dtype: man.dtype, importedAt: Date.now(), byFp, byName, unmatched, algo: man.algo, rowOf, clusterCos: man.clusterCos ?? null }
  // כללי הניתוח של המחשב: הטלפון מנתח בדיוק באותו אופן (סף אורך, מספר קטעים, ממוצע הסגנונות)
  st.pcAnalysis = { maxSeconds: Number(man.maxSeconds) || DEFAULT_MAX_SECONDS, patches: Number(man.patches) || DEFAULT_PATCHES, actsMean: Array.isArray(man.acts?.mean) && man.acts.mean.length === ACTS ? man.acts.mean : null }
  invalidateIndex(true)
  save()
  onStep('שומר גיבוי…')
  try { await backupPc() } catch { /* הגיבוי לא קריטי לייבוא עצמו */ }
  await getIndex()
  let marks: Awaited<ReturnType<typeof applyMarks>> | null = null
  if (man.marks) { onStep('מסנכרן סימונים...'); try { marks = await applyMarks(man.marks) } catch { marks = null } }
  return { marks, exported: man.count, claimed: m.claimedRows, dupOnPc: m.dupOnPc, missingOnPhone: m.missingOnPhone, other: m.other, sample: m.sample, byFp, byPath: m.byPath, byFile: m.byFile, byName, unmatched, total: tracks.length, phoneTotal: raw.length, outsideLibrary: Object.keys(rowOf).filter((id) => !byId.has(Number(id))).length }
}

/* ---------------------------------- רדיו ---------------------------------- */
const W = { sameArtist: 0.05, dislikeTrack: 0.15, dislikeArtist: 0.1 }
const weights = () => ({ ...W, ...(st.weights || {}) })

/* ------------------------- למידה ממשוב (כמו scanner.ts במחשב) ------------------------- */
const MAX_PICKS = 3000
const fbEvents = (): FeedbackEvent[] => Object.values(st.fb || {}).map((e) => ({ positive: e.p === 1, vecDev: e.v, actDev: e.a }))
/** ה-share הממוצע של כל ההצעות, בלי קשר למשוב (מה "רגיל") */
const baseShare = () => { const ps = Object.values(st.picks || {}); if (!ps.length) return 0; let s = 0; for (const p of ps) s += p.a / (Math.abs(p.v) + Math.abs(p.a) + 1e-9); return s / ps.length }
/** המשקל שבשימוש: הנלמד (אם הלמידה האוטומטית פעילה ויש מספיק משוב), אחרת הידני / המיובא מהמחשב */
function effectiveActWeight(): number {
  const base = st.radio.actWeight
  if (st.actAuto === false) return base
  const ev = fbEvents(); if (ev.length < MIN_EVENTS) return base
  return learnWeight(base, ev, baseShare()).weight
}
/** משוב על שיר שהוצע: נשמר רק אם התור החכם הציע אותו (אז יודעים מה דחף אותו); סימון חדש מחליף את הקודם; null מבטל */
function setFeedback(trackId: number, positive: boolean | null) {
  st.fb ||= {}
  if (positive === null) { delete st.fb[trackId]; return }
  const p = st.picks?.[trackId]; if (!p) return
  st.fb[trackId] = { p: positive ? 1 : 0, v: p.v, a: p.a, ts: Date.now() }
}
/** לכל שיר שהתור הציע: כמה הווקטור וכמה הסגנונות העלו אותו מעל המועמד הטיפוסי במאגר */
function recordPicks(ix: Index, seedIdx: number[], poolIdx: number[], picked: number[], w: number) {
  if (!picked.length || w <= 0 || !ix.k || !ix.ac || !poolIdx.length) return
  const D = DIMS, A = 400, ac = ix.ac
  const hasAct = (i: number) => { const o = i * A; for (let d = 0; d < A; d++) if (ac[o + d] !== 0) return true; return false }
  const qe = new Float32Array(D), qa = new Float32Array(A)
  for (const si of seedIdx) { for (let d = 0; d < D; d++) qe[d] += ix.vecs[si * D + d]; if (hasAct(si)) for (let d = 0; d < A; d++) qa[d] += ac[si * A + d] }
  const nrm = (x: Float32Array) => { let t = 0; for (let d = 0; d < x.length; d++) t += x[d] * x[d]; t = Math.sqrt(t) || 1; for (let d = 0; d < x.length; d++) x[d] /= t }
  nrm(qe); nrm(qa)
  const se = (i: number) => { let s = 0; for (let d = 0; d < D; d++) s += qe[d] * ix.vecs[i * D + d]; return s }
  const sa = (i: number) => { if (!hasAct(i)) return 0; let s = 0; for (let d = 0; d < A; d++) s += qa[d] * ac[i * A + d]; return s }
  let me = 0, ma = 0
  for (const i of poolIdx) { me += se(i); ma += sa(i) }
  me /= poolIdx.length; ma /= poolIdx.length
  const now = Date.now(), picks = (st.picks ||= {})
  for (const i of picked) picks[ix.ids[i]] = { v: (1 - w) * (se(i) - me), a: hasAct(i) ? w * ix.k * (sa(i) - ma) : 0, ts: now }
  const keys = Object.keys(picks)
  if (keys.length > MAX_PICKS) { keys.sort((x, y) => picks[Number(y)].ts - picks[Number(x)].ts); for (const k of keys.slice(MAX_PICKS)) delete picks[Number(k)] }
  save()
}
function feedbackSummary() {
  const ev = fbEvents(), base = st.radio.actWeight, auto = st.actAuto !== false
  const l = learnWeight(base, ev, baseShare())
  return { likes: (st.likes || []).length, dislikes: st.disT.length, attributed: ev.length, needed: MIN_EVENTS, base, learned: l.learned ? l.weight : null, signal: l.signal, auto, effective: auto && l.learned ? l.weight : base }
}
/** זהות אמן לתור: המזהה מהמחשב לשירים שנותחו (כדי שמיזוגי אמנים שנעשו במחשב יחולו גם כאן), אחרת המזהה בטלפון */
const PC_ARTIST = 1_000_000_000
const artistKey = (ix: Index, trackId: number): number | null => {
  const i = ix.rowOfId.get(trackId)
  if (i !== undefined && ix.pcArtist && ix.pcArtist[i] >= 0) return PC_ARTIST + ix.pcArtist[i]
  return byId.get(trackId)?.artist_id ?? null
}
/** קבוצת סגנון לכל שיר באינדקס: מסומנים לפי האמן, השאר לפי הקרבה למרכזי הקבוצות */
let groupCache: { key: string; ix: Index; g: Int16Array } | null = null
function groupsFor(ix: Index): Int16Array {
  // כמו במחשב: הקבוצות שהמחשב חישב, אלא אם סומנו קבוצות בטלפון אחרי הייבוא.
  // שירים שנותחו בטלפון משויכים לקבוצה הקרובה (אותו כלל כמו במחשב לשירים שלא סומנו)
  if (ix.grp && !st.stylesLocal) {
    if (ix.nPc >= ix.ids.length || !ix.grpNames.length) return ix.grp
    if (groupCache && groupCache.ix === ix && groupCache.key === 'pc') return groupCache.g
    const g = assignGroups(ix.vecs, DIMS, ix.ids.length, ix.grp, ix.grpNames.length)
    groupCache = { key: 'pc', ix, g }
    return g
  }
  const names = [...new Set(Object.values(st.styles))]
  const key = JSON.stringify(st.styles) + '|' + ix.ids.length
  if (groupCache && groupCache.ix === ix && groupCache.key === key) return groupCache.g
  let g: Int16Array
  if (!names.length) g = new Int16Array(ix.ids.length).fill(-1)
  else {
    const gi = new Map(names.map((n, i) => [n, i])), labeled = new Int16Array(ix.ids.length).fill(-1)
    ix.ids.forEach((id, i) => { const n = st.styles[byId.get(id)?.artist_id ?? -1]; if (n !== undefined) labeled[i] = gi.get(n)! })
    g = assignGroups(ix.vecs, DIMS, ix.ids.length, labeled, names.length)
  }
  groupCache = { key, ix, g }
  return g
}
/** כמו scanner.radio במחשב: seedIds = כל מה שהושמע בתור הזה (מהישן לחדש), anchors = שירי ההתחלה של הרדיו */
async function radio(seedIds: number[], historyIds: number[], excludeIds: number[], count: number, ropts?: { anchors?: number[] }): Promise<{ tracks: Track[]; seeds: number[]; reason?: string; mode?: string; minUsed?: number | null; taste?: boolean }> {
  const ix = await getIndex(); if (!ix) return { tracks: [], seeds: [], reason: 'noIndex' }
  // שירים שלא נותחו מדולגים; שיר שהושמע פעמיים נספר במקום האחרון שלו
  const seen = new Set<number>(), sess: number[] = []
  for (let k = seedIds.length - 1; k >= 0 && sess.length < SESSION_MAX; k--) { const id = seedIds[k]; if (ix.rowOfId.has(id) && !seen.has(id)) { seen.add(id); sess.unshift(id) } }
  if (!sess.length) return { tracks: [], seeds: [], reason: 'noSeed' }
  const sessIdx = sess.map((id) => ix.rowOfId.get(id)!)
  const usable = sess.slice(-RECENT_SEEDS)
  const seedIdx = sessIdx.slice(-RECENT_SEEDS)
  seedIds = usable
  const anchors = new Set<number>((ropts?.anchors || []).map((id) => ix.rowOfId.get(id)).filter((i): i is number => i !== undefined))
  const opts: RadioOpts = normalizeRadioOpts(st.radio)
  const actW = effectiveActWeight()
  const ctx = simCtx(ix, actW), space = ctx.space, w0 = weights()
  const th = thresholdsFor(opts, ctx.stats, ctx.legacyStd), ps = th.penaltyScale
  const w = { sameArtist: w0.sameArtist * ps, dislikeTrack: w0.dislikeTrack * ps, dislikeArtist: w0.dislikeArtist * ps }
  const skip = new Set<number>([...excludeIds, ...historyIds])
  // הופעות: לא מציעים, אלא אם אחד משירי המקור האחרונים הוא הופעה
  const liveBlock = opts.liveFilter && !seedIdx.some((i) => liveAt(ix, i, opts.liveThr))
  const fem = st.voiceMaleOnly ? femaleIds(ix) : null
  const scored = scoreBySession(space, sessIdx, anchors, ctx.stats, (i) => !!ix.excl[i] || skip.has(ix.ids[i]) || (liveBlock && liveAt(ix, i, opts.liveThr)) || (!!fem && fem.has(ix.ids[i])))
  scored.sort((a, b) => b.s - a.s)
  // אותו שיר בשם (קובץ אחר) או עותק זהה של משהו שכבר בתור / הושמע: לא יחזור
  const keyOfId = (id: number) => { const t = byId.get(id); return t ? songKey(t.title, t.artist_name) : '' }
  const usedKeys = new Set<string>([...excludeIds, ...historyIds, ...sess].map(keyOfId).filter(Boolean))
  const recentInIx = [...excludeIds, ...historyIds].map((id) => ix.rowOfId.get(id)).filter((i): i is number => i !== undefined)
  const sims = dropCopies(space, scored.slice(0, 800).filter((x) => { const k = keyOfId(ix.ids[x.i]); return !k || !usedKeys.has(k) }).map((x) => ({ idx: x.i, i: x.i, s: x.s })), recentInIx)
  const disT = new Set(st.disT), disA = new Set(st.disA)
  const seedArtists = new Set(seedIds.map((id) => artistKey(ix, id)))
  // סגנון המקור (אשכול רוב) וקנס על מעבר לסגנון רחוק
  const cos = ix.clusterCos
  let seedCl = -1
  { const cnt = new Map<number, number>(); for (const si of seedIdx) { const c = ix.cluster[si]; if (c >= 0) cnt.set(c, (cnt.get(c) || 0) + 1) } let m = 0; for (const [c, n] of cnt) if (n > m) { m = n; seedCl = c } }
  const cands: RadioCandidate[] = sims.slice(0, 600).map(({ i, s }) => {
    const t = byId.get(ix.ids[i])!, a = artistKey(ix, t.id)
    const cp = cos && seedCl >= 0 ? clusterPenalty(cos, seedCl, ix.cluster[i], opts.clusterPenalty * ps) : 0
    return { idx: i, artistId: a, score: s - cp - (seedArtists.has(a) ? w.sameArtist : 0) - (disT.has(t.id) ? w.dislikeTrack : 0) - (disA.has(t.artist_id) ? w.dislikeArtist : 0) }
  })
  // טעם אישי ודילוגים, כמו במחשב (רק במצב היחסי)
  let taste = false
  if (th.relative) {
    const likeIdx = (st.likes || []).map((id) => ix.rowOfId.get(id)).filter((i): i is number => i !== undefined)
    // למידה מההאזנה עצמה: שירים ששמעת עד הסוף כמה פעמים = כמו לייק חלש; שירים שדילגת עליהם שוב ושוב ולא שמעת אף פעם = ההפך
    const inLike = new Set(likeIdx), pl = [...playsById().entries()]
    for (const [id] of pl.filter(([, p]) => p[1] >= 2 && p[1] > p[2]).sort((a, b) => b[1][3] - a[1][3]).slice(0, 200)) { const i = ix.rowOfId.get(id); if (i !== undefined && !inLike.has(i)) likeIdx.push(i) }
    const playDis = pl.filter(([, p]) => p[2] >= 3 && p[1] === 0).slice(0, 200).map(([id]) => ix.rowOfId.get(id)).filter((i): i is number => i !== undefined && !inLike.has(i))
    const disIdx = [...st.disT.map((id) => ix.rowOfId.get(id)).filter((i): i is number => i !== undefined), ...playDis]
    taste = personalize(cands, space, likeIdx, disIdx, (i) => st.skips?.[ix.ids[i]]?.length || 0, opts, th.unit).taste
    harmonize(cands, seedIdx, ix.harm, ix.hasHarm, opts, th.unit)
    // קצב: קרוב לקצב של השירים האחרונים
    const fl0 = (i: number) => (ix.hasFlow[i] ? flowOf(ix.flow, i * FLOW_DIMS) : null)
    rhythmize(cands, seedIdx.slice(-3).map(fl0), fl0, th.unit)
  }
  const hist = historyIds.map((id) => artistKey(ix, id))
  const { picked, minUsed, mode } = buildRadioAdaptive(space, seedIdx, cands, hist, count, { ...opts, minScore: th.minScore }, Math.random, groupsFor(ix), th.relax, (i) => keyOfId(ix.ids[i]) || null)
  try { recordPicks(ix, seedIdx, cands.map((c) => c.idx), picked, actW) } catch { /* הלמידה לא קריטית לניגון */ }
  // סידור לפי חלקות המעברים (קצב ועוצמה), החל מהשיר האחרון בתור
  const fl = (i: number | undefined) => (i !== undefined && ix.hasFlow[i] ? flowOf(ix.flow, i * FLOW_DIMS) : null)
  const ordered = orderByFlow(picked, fl(ix.rowOfId.get(seedIds[seedIds.length - 1])), fl)
  return { tracks: ordered.map((i) => byId.get(ix.ids[i])!), seeds: usable, reason: picked.length ? '' : 'noMatch', mode, minUsed: Number.isFinite(minUsed) ? minUsed : null, taste }
}

const stylesList = () => {
  const groups = new Map<string, { name: string; artists: { id: number; name: string }[] }>()
  for (const [id, grp] of Object.entries(st.styles)) {
    const a = artists.find((x) => x.id === Number(id)); if (!a) continue
    const g = groups.get(grp) || { name: grp, artists: [] }; g.artists.push({ id: a.id, name: a.name }); groups.set(grp, g)
  }
  return [...groups.values()]
}

/* ---------------------------------- ה-API ---------------------------------- */
const sortArtistTracks = (a: Track, b: Track) => collator.compare(a.album, b.album) || (a.track_no ?? 0) - (b.track_no ?? 0) || collator.compare(a.title, b.title)
const shuffled = <T,>(a: T[]) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]] } return r }

const api: Record<string, any> = {
  // בחירת תיקייה מהסייר: הספרייה מוגבלת לתיקיות שנבחרו (אפשר כמה). showAllMusic מחזיר לכל המוזיקה במכשיר.
  selectFolder: async () => {
    const perm = await Native.ensurePermission(); if (!perm.granted) return null
    const r = await Native.pickFolder(); if (r.cancelled || !r.path) return null
    lastPickedUri = r.uri ?? null; return r.path
  },
  scanFolder: async (folder?: string, deleteNomedia = false) => {
    if (!raw.length) await scanDevice()
    const before = tracks.length
    let used: string | undefined = folder, inFolder = tracks.length
    let index: any = null
    if (folder && folder !== 'device') {
      const has = (d: string) => raw.some((r) => under(r.path, d))
      // מחפשים שירים תחת הנתיב שנבחר; אם אין (נפח או קידומת אחרים), מנסים לפי הנתיב היחסי בלי הנפח
      const locate = (): string | undefined => {
        if (has(folder)) return folder
        const rel = np(folder).replace(/^\/storage\/[^/]+\//, '')
        const hit = rel ? raw.find((r) => np(r.path).includes('/' + rel + '/')) : undefined
        if (hit) { const i = hit.path.toLowerCase().indexOf('/' + rel + '/'); if (i >= 0) return hit.path.slice(0, i + rel.length + 1) }
        return undefined
      }
      used = locate()
      // אין שירים ב-MediaStore תחת התיקייה: סורקים את התיקייה עצמה (גישת SAF) ומבקשים מאנדרואיד לאנדקס קבצים שעוד לא נסרקו
      if (!used && lastPickedUri) {
        try { index = await Native.indexFolder({ uri: lastPickedUri, deleteNomedia }) } catch (e: any) { index = { error: String(e?.message || e) } }
        if (index && (index.indexedNow > 0 || index.nomediaDeleted > 0)) { await scanDevice(); used = locate() }
      }
      if (used) {
        // רק אם נמצאו שירים: מגבילים את הספרייה לתיקייה. כך בחירה שלא תאמה לא מרוקנת את הספרייה
        const cur = (st.included ??= [])
        if (!cur.some((d) => under(used!, d))) st.included = [...cur.filter((d) => !under(d, used!)), used]
        rebuild()
        inFolder = tracksUnder(used).length
      } else inFolder = 0
    }
    return { added: Math.max(0, tracks.length - before), total: tracks.length, inFolder, index, debug: { picked: folder, used, sample: raw[0]?.path ?? null, rawCount: raw.length } }
  },
  showAllMusic: async () => { st.included = null; st.excluded = []; rebuild(); return true },
  refreshLibrary: async () => {
    const before = new Set(tracks.map((t) => t.id))
    await scanDevice()
    const now = new Set(tracks.map((t) => t.id))
    return { added: [...now].filter((i) => !before.has(i)).length, relinked: 0, changed: 0, removed: [...before].filter((i) => !now.has(i)).length, offline: 0, removalSkipped: false }
  },
  onScanProgress: () => {}, onCoverProgress: () => {}, onRecProgress: () => {},
  fetchMissingCovers: async () => ({ total: 0, found: 0 }), setCoversPaused: async () => {}, fetchArtistImage: async () => null, setArtistImage: async () => null,

  getArtists: async () => artists,
  setShowArtistImages: async (on: boolean) => setShowArtistImages(on),
  getArtistTracks: async (id: number) => tracks.filter((t) => t.artist_id === id).sort(sortArtistTracks),
  getTracksByArtists: async (ids: number[]) => { const s = new Set(ids || []); return tracks.filter((t) => s.has(t.artist_id)) },
  getAllTracks: async () => shuffled(tracks).slice(0, 3000),
  // חיפוש סלחני (ניקוד, אותיות סופיות, שגיאות הקלדה, מקלדת בשפה הלא נכונה)
  search: async (query: string) => {
    const q = (query || '').trim(); if (!q) return { artists: [], tracks: [] }
    return { artists: fuzzyFilter(q, artists, (a) => [P(a.name)], 60), tracks: fuzzyFilter(q, tracks, (t) => [P(t.title), P(t.artist_name), P(t.album)], 300) }
  },
  // גיבוי כשאין שיר מנותח: אקראי, אמן אחד לכל היותר במקבץ, ובלי האמנים שכרגע בתור
  getRadioTracks: async (avoidArtistIds: number[], excludeIds: number[], limit = 20, opts?: { analyzedOnly?: boolean; lastArtistId?: number | null }) => {
    const ex = new Set(excludeIds || []), avoid = new Set(avoidArtistIds || [])
    const ix = opts?.analyzedOnly ? await getIndex() : null // אם יש ניתוח מיובא, ההמשך האקראי רק משירים שנותחו
    const rows = shuffled(tracks.filter((t) => !ex.has(t.id) && (!ix || (ix.rowOfId.has(t.id) && !ix.excl[ix.rowOfId.get(t.id)!])) && (opts?.lastArtistId == null || t.artist_id !== opts.lastArtistId)))
    const picked: Track[] = [], seen = new Set<number>()
    for (const pass of [0, 1]) {
      for (const t of rows) { if (picked.length >= limit) break; if (seen.has(t.artist_id) || (pass === 0 && avoid.has(t.artist_id))) continue; seen.add(t.artist_id); picked.push(t) }
      if (picked.length >= limit) break
      seen.clear(); for (const t of picked) seen.add(t.artist_id)
    }
    return picked
  },

  // זיהוי אמנים כפולים (אותו מנוע כמו במחשב). ההפרדות נשמרות לפי מפתח האמן, כדי שיישארו גם אחרי סריקה מחדש
  findDuplicateArtists: async (mode: 'normal' | 'separated' = 'normal') => {
    const sep = new Set(st.notSame || [])
    const pairKey = (a: number, b: number) => { const x = keyOfId.get(a) || String(a), y = keyOfId.get(b) || String(b); return x < y ? x + '|' + y : y + '|' + x }
    return findDuplicateArtists(artists.filter((a) => a.name !== UNKNOWN).map((a) => ({ id: a.id, name: a.name, track_count: a.track_count })), { blocked: (a, b) => sep.has(pairKey(a, b)), mode })
  },
  markArtistsDifferent: async (pairs: [number, number][]) => {
    const set = new Set(st.notSame || [])
    for (const [a, b] of pairs) { if (a === b) continue; const x = keyOfId.get(a) || String(a), y = keyOfId.get(b) || String(b); set.add(x < y ? x + '|' + y : y + '|' + x) }
    st.notSame = [...set].slice(-5000); save(); return true
  },
  mergeArtists: async (targetId: number, sourceIds: number[], newName?: string) => {
    const tk = keyOfId.get(targetId); if (!tk) return false
    for (const s of sourceIds.filter((x) => x !== targetId)) {
      const sk = keyOfId.get(s); if (sk && sk !== tk) st.merge[sk] = tk
      // "פחות אהוב" וקבוצת הסגנון של האמן שמתמזג עוברים ליעד (אם ליעד אין משלו)
      if (st.disA.includes(s)) { if (!st.disA.includes(targetId)) setMark('da', targetId, true); st.disA = st.disA.filter((x) => x !== s); delete st.markTs?.['da:' + s] }
      if (st.styles[s] !== undefined) { if (st.styles[targetId] === undefined) st.styles[targetId] = st.styles[s]; delete st.styles[s]; st.stylesLocal = true }
    }
    groupCache = null
    if (newName && newName.trim()) st.names[tk] = newName.trim()
    rebuild(); return true
  },
  renameArtist: async (id: number, name: string) => { const k = keyOfId.get(id); if (!k || !name.trim()) return false; st.names[k] = name.trim(); rebuild(); return true },
  moveTrack: async (trackId: number, targetId: number | null, newName?: string) => {
    const t = byId.get(trackId); if (!t) return null
    const name = targetId != null ? artists.find((a) => a.id === targetId)?.name : (newName || '').trim()
    if (!name) return null
    st.trackArtist[trackId] = name; rebuild()
    return { artistId: byId.get(trackId)?.artist_id ?? null }
  },
  exportM3U: async () => false,

  getPlaylists: async () => st.playlists.map((p) => ({ id: p.id, name: p.name, artist_ids: p.artist_ids, track_count: tracks.filter((t) => p.artist_ids.includes(t.artist_id)).length })).reverse(),
  createPlaylist: async (name: string, artistIds: number[]) => { const id = st.nextPl++; st.playlists.push({ id, name: (name || '').trim() || 'פלייליסט חדש', artist_ids: [...new Set(artistIds || [])], created: Date.now() }); save(); return id },
  updatePlaylist: async (id: number, patch: { name?: string; artistIds?: number[] }) => { const p = st.playlists.find((x) => x.id === id); if (!p) return false; if (patch.name?.trim()) p.name = patch.name.trim(); if (patch.artistIds) p.artist_ids = [...new Set(patch.artistIds)]; save(); return true },
  deletePlaylist: async (id: number) => { st.playlists = st.playlists.filter((p) => p.id !== id); save(); return true },
  getPlaylistTracks: async (id: number) => { const p = st.playlists.find((x) => x.id === id); if (!p) return []; const s = new Set(p.artist_ids); return tracks.filter((t) => s.has(t.artist_id)).sort((a, b) => collator.compare(a.artist_name, b.artist_name) || sortArtistTracks(a, b)) },

  searchLibrary: async (query: string) => {
    const q = (query || '').trim(); if (!q) return { folders: [], tracks: [] }
    const variants = queryVariants(q)
    const folders: any[] = []
    for (const typos of [false, true]) {
      for (const [d, n] of getDirIndex()) {
        const name = baseName(d) || d, sc = matchScore(variants, [P(name)], typos)
        if (sc > 0) folders.push({ path: d, name, parent: baseName(d.slice(0, d.lastIndexOf('/'))), track_count: n, rank: -sc })
      }
      if (folders.length >= 5) break
      folders.length = 0
    }
    folders.sort((a, b) => a.rank - b.rank || b.track_count - a.track_count || a.path.length - b.path.length)
    return { folders: folders.slice(0, 60).map(({ rank, ...f }) => f), tracks: fuzzyFilter(q, tracks, (t) => [P(t.title), P(t.artist_name)], 150) }
  },
  browseFolder: async (dir: string | null) => {
    const rs = roots()
    const countUnder = (r: string) => getDirIndex().get(r) || 0
    if (!dir) { const folders = rs.map((r) => ({ name: baseName(r) || r, path: r, track_count: countUnder(r) })); return { path: null, root: null, sep: '/', folders, tracks: [], total_tracks: folders.reduce((s, f) => s + f.track_count, 0) } }
    const root = rs.find((r) => under(dir, r)) ?? null
    const prefix = dir + '/', rows = tracksUnder(dir)
    const sub = new Map<string, number>(), direct: Track[] = []
    for (const t of rows) { const rel = t.file_path.slice(prefix.length), i = rel.indexOf('/'); if (i === -1) direct.push(t); else { const n = rel.slice(0, i); sub.set(n, (sub.get(n) || 0) + 1) } }
    const folders = [...sub.entries()].map(([name, c]) => ({ name, path: prefix + name, track_count: c })).sort((a, b) => collator.compare(a.name, b.name))
    return { path: dir, root, sep: '/', folders, tracks: direct.sort(byName), total_tracks: rows.length }
  },
  getFolderTracks: async (dir: string, recursive: boolean) => { const pre = dir + '/'; const list = tracksUnder(dir).filter((t) => recursive || !t.file_path.slice(pre.length).includes('/')); return list.sort((a, b) => collator.compare(a.file_path.slice(pre.length), b.file_path.slice(pre.length))) },
  // הסרת תיקייה (גם תת-תיקייה): תיקייה שנבחרה מהסייר יוצאת מרשימת הנבחרות, כל תיקייה אחרת נוספת לרשימת ההחרגות. הקבצים לא נמחקים
  removeRoot: async (p: string) => { if (st.included?.some((d) => np(d) === np(p))) st.included = st.included.filter((d) => np(d) !== np(p)); else if (!st.excluded.some((d) => np(d) === np(p))) st.excluded.push(p); rebuild(); return true },

  recGetPrefs: async (trackId: number, artistId: number | null) => ({ track: st.disT.includes(trackId), artist: artistId != null && st.disA.includes(artistId), liked: (st.likes || []).includes(trackId), analysis: await analysisOf(trackId), live: await liveOfTrack(trackId) }),
  recSetLive: async (trackId: number, v: boolean | null) => { if (v === null) { setMark('lv', trackId, false); setMark('nl', trackId, false) } else setMark(v ? 'lv' : 'nl', trackId, true); save(); return liveOfTrack(trackId) },
  // ניתוח בטלפון
  recPhoneStatus: async () => phoneStatus(),
  recPhoneStart: async () => phoneStart(),
  recPhoneSetAuto: async (on: boolean) => phoneSetAuto(!!on),
  recPhoneStop: async () => { nativeState = await Native.stopAnalysis(); emitAnalysis(); return phoneStatus() },
  recPhoneCompare: async () => phoneCompare(),
  recPhonePickModel: async () => { const r = await Native.pickModel(); emitAnalysis(); return r },
  // תפריט השיר: פתח באמצעות / שתף / התיקייה בסייר הקבצים (ok=false: אין סייר שפותח תיקייה ישירות, והממשק פותח אותה בנגן)
  openWith: async (path: string, id?: number) => { const t = id != null ? byId.get(id) : undefined; return (await Native.openWith({ id: t ? t.id : undefined, path })).ok },
  shareTrack: async (path: string, id?: number) => { const t = id != null ? byId.get(id) : undefined; return (await Native.openWith({ id: t ? t.id : undefined, path, share: true })).ok },
  showInFolder: async (path: string) => { try { return (await Native.openFolder({ path: path.slice(0, path.lastIndexOf('/')) })).ok } catch { return false } },
  // סנכרון דרך כרטיס הזיכרון (אותם שמות כמו במחשב; התוצאה שונה במבנה)
  // תמונת האלבום של שירים ("" = אין)
  trackArt: async (paths: string[]) => (Native.trackArt ? (await Native.trackArt({ paths }).catch(() => ({ art: {} }))).art : {}),
  // זרימה (התחלה/סוף אמיתיים, דעיכה, קצב, עוצמה) לרשימת שירים
  recFlow: async (ids: number[]) => {
    const ix = await getIndex(), out: Record<number, Flow> = {}
    if (ix) for (const id of ids) { const i = ix.rowOfId.get(id); if (i !== undefined && ix.hasFlow[i]) { const f = flowOf(ix.flow, i * FLOW_DIMS); if (f) out[id] = f } }
    return out
  },
  recordPlay: async (trackId: number, secs: number, frac: number) => recordPlay(trackId, secs, frac),
  homeData: async () => homeData(),
  recVoiceFilter: async () => { const ix = await getIndex(); return { available: !!ix?.tagClasses.gender, on: !!st.voiceMaleOnly } },
  recSetVoiceMaleOnly: async (on: boolean) => { st.voiceMaleOnly = !!on; save(); const ix = await getIndex(); return { available: !!ix?.tagClasses.gender, on: !!st.voiceMaleOnly } },
  findDuplicates: async () => {
    const ix = await getIndex(), sizeOf = new Map(raw.map((r) => [r.id, r.size]))
    const groups = findDuplicates(tracks.map((t) => ({ id: t.id, key: songKey(cleanName(t.title), t.artist_name), dur: t.duration || null, row: ix?.rowOfId.get(t.id) ?? -1 })), ix?.vecs ?? null, DIMS)
    return groups.map((g) => {
      const rows = g.ids.map((id) => ({ ...byId.get(id)!, size: sizeOf.get(id) ?? null })).filter((r) => r.id != null)
      const keep = rows.slice().sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || (b.duration ?? 0) - (a.duration ?? 0))[0]?.id
      return { reason: g.reason, keep, tracks: rows }
    }).filter((g) => g.tracks.length >= 2)
  },
  cardSyncStatus: async () => cardStatus(),
  cardSyncChoose: async () => setupCardSync(),
  cardSyncOff: async () => { st.cardSync = undefined; save(); return cardStatus() },
  cardSyncNow: async () => ({ status: await checkCardSync(true) }),
  // מחיקת שיר מהטלפון (אנדרואיד מבקש אישור). אחרי מחיקה השיר יוצא מהספרייה
  deleteTrack: async (trackId: number) => {
    const t = byId.get(trackId); if (!t) return { deleted: false }
    const r = await Native.deleteTrack({ id: trackId, path: t.file_path })
    if (r.deleted) { raw = raw.filter((x) => x.id !== trackId); rebuild(); invalidateIndex(true); save() }
    return r
  },
  // ניתוח של שיר אחד מהתפריט שלו (גם שיר שדולג קודם כי היה ארוך או נכשל)
  recAnalyzeOne: async (trackId: number) => analyzeOnePhone(trackId),
  recPhoneRetryErrors: async () => { for (const [k, v] of Object.entries(st.localSkip || {})) if (v === 'e') delete st.localSkip![k]; st.localErr = {}; save(); return phoneStatus() },
  recToggleLike: async (trackId: number) => { const on = !markOn('like', trackId); setMark('like', trackId, on); save(); return on },
  recExportMarks: async () => { const p = await marksPayload(); const r = await Native.saveDownload({ name: 'kauto-marks.json', text: JSON.stringify(p) }); return { path: r.path, count: p.items.filter((i) => i.on).length, styles: p.styles.length } },
  recImportMarksFile: async (f: File) => applyMarks(JSON.parse(await f.text())),
  recFeedbackSummary: async () => feedbackSummary(),
  recSetActAuto: async (on: boolean) => { st.actAuto = !!on; save(); return feedbackSummary() },
  recResetFeedback: async () => { st.fb = {}; st.picks = {}; if (orphans) { orphans.fb = {}; orphans.picks = {} } save(); return feedbackSummary() },
  recToggleDislike: async (kind: 'track' | 'artist', id: number) => { const k: MarkKind = kind === 'track' ? 'dt' : 'da', on = !markOn(k, id); setMark(k, id, on); save(); return on },
  recRadio: radio,
  recGetStyles: async () => stylesList(),
  recSetArtistStyle: async (artistId: number, name: string | null) => { const n = (name || '').trim(); if (n) st.styles[artistId] = n; else delete st.styles[artistId]; st.stylesLocal = true; groupCache = null; save(); return stylesList() },
  recArtistStyle: async (artistId: number) => st.styles[artistId] ?? null,
  recGetRadioOpts: async () => normalizeRadioOpts(st.radio),
  recSetRadioOpts: async (o: any) => {
    const lim: Record<string, [number, number]> = { minScore: [0.5, 0.99], maxPerArtist: [1, 30], windowSize: [5, 100], clusterPenalty: [0, 0.2], actWeight: [0, 0.8], minZ: [0.5, 4], tasteWeight: [0, 2], skipPenalty: [0, 2], harmonyWeight: [0, 1.5], liveThr: [0.2, 0.95] }
    st.radio = normalizeRadioOpts(st.radio)
    if (typeof o?.liveFilter === 'boolean') st.radio.liveFilter = o.liveFilter
    for (const [k, v] of Object.entries(o || {})) if (k in lim) (st.radio as any)[k] = Math.max(lim[k][0], Math.min(lim[k][1], Number(v)))
    if (o?.simMode === 'legacy' || o?.simMode === 'relative') st.radio.simMode = o.simMode
    save(); return normalizeRadioOpts(st.radio)
  },
  recRadioStats: async () => {
    const ix = await getIndex(); if (!ix) return null
    const o = normalizeRadioOpts(st.radio), c = simCtx(ix, effectiveActWeight()), th = thresholdsFor(o, c.stats, c.legacyStd)
    return { mode: o.simMode, mean: c.stats.mean, std: c.stats.std, minScore: th.minScore, floor: th.relax.floor, n: ix.ids.length, skips: Object.values(st.skips || {}).reduce((a, v) => a + v.length, 0) }
  },
  recSkip: async (trackId: number) => recordSkip(trackId),
  recSummary: async () => null, recStart: async () => null, recStop: async () => null, recScanOne: async () => null, recSkippedLong: async () => [], recErrors: async () => [],
  recSetMaxSeconds: async () => null, recNeighbors: async () => ({ error: 'לא זמין בטלפון' }), recFind: async () => [], recDiagnose: async () => ({ error: 'לא זמין בטלפון' }), recSetWeights: async () => null, recSmoke: async () => null, recExport: async () => null,
}

/** זמני הפתיחה (נרשמים ביומן, כדי לראות מה איטי) */
const bootT: [string, number][] = []
const bootMark = (name: string) => bootT.push([name, Math.round(performance.now())])
let bootFinished = false
/** מדידה פנימית של שלבים, רק בזמן הפתיחה */
const bootSub = (name: string) => { if (!bootFinished && bootT.length) bootMark(name) }
export async function installAndroidApi() {
  bootMark('התחלה')
  // החיבור למסך מוגדר מיד (לפני כל המתנה), כדי שקוד המסך יוכל להיטען במקביל לטעינת הנתונים
  ;(window as any).electronAPI = api
  ;(window as any).__kauto = {
    isAndroid: true,
    bootDone,
    mediaUrl: (p: string) => Capacitor.convertFileSrc(p.split('/').map(encodeURIComponent).join('/')),
    importAnalysis,
    restoredInfo: () => { const m = restoredMsg; restoredMsg = ''; return m },
    takeOpened: () => { const t = openedPending; openedPending = null; return t },
    importInfo: () => (st.vec ? { count: st.vec.count, dtype: st.vec.dtype, importedAt: st.vec.importedAt, byFp: st.vec.byFp, byName: st.vec.byName, unmatched: st.vec.unmatched, matched: Object.keys(st.vec.rowOf).length } : null),
    setPlaying: (on: boolean, playing: boolean, title?: string, artist?: string, extra?: { art?: string | null; duration?: number; position?: number }) => Native.setPlaying({ on, playing, title, artist, ...(extra || {}) }).catch(() => {}),
    setVolumeSkip: (on: boolean) => Native.setVolumeSkip({ on }).then((r) => r.on).catch(() => false),
    getVolumeSkip: () => Native.getVolumeSkip().then((r) => r.on).catch(() => false),
    minimize: () => CapApp.minimizeApp(),
  }
  loadState()
  const big0 = await restoreStateAndPc()   // אם האחסון של הדפדפן נמחק: שחזור מהגיבוי לפני שהמצב נטען
  bootMark('בדיקת שחזור')
  await loadBig(big0)
  bootMark('מצב')
  try { void (navigator as any).storage?.persist?.() } catch { /* ignore */ } // מבקשים מהמערכת לא למחוק את האחסון
  let visT: number | undefined
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { void backupState(); void writePhoneMarksToCard().catch(() => {}); return }
    // חזרה לאפליקציה: אולי הכרטיס עודכן במחשב בינתיים
    window.clearTimeout(visT); visT = window.setTimeout(() => { void checkCardSync() }, 1500)
  })
  Native.addListener?.('media', (e) => window.dispatchEvent(new CustomEvent('kauto-media', { detail: e.action })))
  Native.addListener?.('analysis', (e) => { onNativeAnalysis(e) })
  Native.addListener?.('openFile', (e) => { onOpenedFile(e) })
  CapApp.addListener('backButton', () => window.dispatchEvent(new CustomEvent('kauto-back')))
  // המסך מופיע מיד מהרשימה השמורה; הסריקה החדשה רצה ברקע ומעדכנת את המסך רק אם משהו השתנה.
  // בלי רשימה שמורה (פעם ראשונה): סורקים כרגיל לפני הצגת המסך
  const cached = await loadScanCache()
  if (cached) {
    bootMark('ספרייה שמורה')
    window.setTimeout(() => {
      const t0 = performance.now()
      void scanDevice().then(() => {
        void restoreLog(`סריקה ברקע: ${Math.round(performance.now() - t0)}ms, ${lastScanChanged ? 'הספרייה השתנתה ועודכנה' : 'בלי שינוי'}`)
        if (lastScanChanged) emitArtists()
      }).catch(() => {})
    }, 400)
  } else {
    try { await scanDevice() } catch { /* בלי הרשאה: ספרייה ריקה, והמשתמש יתבקש מתוך הממשק */ }
    bootMark('סריקת הספרייה')
  }
  await restorePhoneAnalysis()
  bootMark('בדיקת ניתוח הטלפון')
  // ברקע: גיבוי ראשון לנתונים שנוצרו לפני שהיה גיבוי
  window.setTimeout(() => { void (async () => {
    try { await backupPc(true); await seedArchive(); await backupState() } catch { /* ננסה בפתיחה הבאה */ }
    // פעם אחת: גיבוי הניתוח מהמחשב נכתב מחדש בחצי דיוק (חצי מקום)
    try { if (!st.backupHalf && hasBackup() && st.vec) { await backupPc(false); st.backupHalf = true; save(); await restoreLog('גיבוי הניתוח מהמחשב נכתב מחדש בחצי דיוק') } } catch { /* ננסה בפתיחה הבאה */ }
    // פעם אחת: הקטנת תמונות האמנים והאלבומים שכבר נשמרו
    try {
      if (!st.imagesShrunk && (Native as any).shrinkImages) {
        const r = await (Native as any).shrinkImages()
        st.imagesShrunk = true; save()
        await restoreLog(`הקטנת תמונות: ${r.shrunk} מתוך ${r.count}, ${Math.round(r.before / 1048576)}MB -> ${Math.round(r.after / 1048576)}MB`)
      }
    } catch { /* ננסה בפתיחה הבאה */ }
  })() }, 8000)
  // סנכרון דרך הכרטיס (אם הוגדר): בדיקה כמה שניות אחרי הפתיחה
  window.setTimeout(() => { void checkCardSync() }, 3000)
  // תוצאות ניתוח שהצטברו בזמן שהממשק לא היה פעיל (השירות ממשיך גם כשהאפליקציה סגורה): ברקע, אחרי שהמסך כבר מוצג
  window.setTimeout(() => { void (async () => { try { nativeState = await Native.analysisStatus(); await drainNow(); await pushAutoTodo(true) } catch { /* בלי ניתוח בטלפון */ } })() }, 1200)
}
/** נקרא כשהמסך הראשון מוצג: רושם ביומן כמה זמן לקח כל שלב בפתיחה */
function bootDone() {
  bootMark('מסך ראשון'); bootFinished = true
  if (imgAfterBoot) { imgAfterBoot = false; window.setTimeout(() => loadArtistImages().catch(() => {}), 1500) }
  const parts: string[] = []
  for (let i = 1; i < bootT.length; i++) parts.push(`${bootT[i][0]} ${bootT[i][1] - bootT[i - 1][1]}ms`)
  void restoreLog(`פתיחה: ${bootT[bootT.length - 1][1]}ms מתחילת הטעינה (קוד ${bootT[0][1]}ms, ${parts.join(', ')})`)
}
