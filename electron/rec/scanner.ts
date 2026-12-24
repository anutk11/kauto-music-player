/*
 * מנהל הסריקה בתהליך הראשי: תור משימות מה-DB, תהליך עבודה (utilityProcess), כתיבת תוצאות, התקדמות.
 */
import { utilityProcess, app, type UtilityProcess } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import { fingerprintFile } from './fingerprint'
import { findDuplicates } from './dupes'
import { headKey, describeTags } from './heads'
import { FLOW_DIMS, FLOW_VERSION, flowOf, orderByFlow, rhythmize, type Flow } from './flow'
import { LIVE_DIMS, LIVE_VERSION, nameLooksLive, trainLive, liveProb, heuristicLive, isLiveDecision, type LiveModel } from './live'
import { shouldApply, refIndex, fpSize, songKey, cleanName, type MarkItem, type MarksPayload, type MarkKind, type TrackRef } from './marks'
import { learnWeight, shareOf, MIN_EVENTS, type FeedbackEvent } from './feedback'
import { actsMean, prepareActsWith, calibrate, calibrateCentered, createSimSpace, meanVector, spaceStats, ACT_DIMS_N, type SimSpace } from './blend'
import DISCOGS_LABELS from './discogs-labels.json'
import { buildRadioAdaptive, assignGroups, normalizeRadioOpts, thresholdsFor, personalize, harmonize, scoreBySession, dropCopies, RECENT_SEEDS, SESSION_MAX, DUP, type RadioOpts } from './radio'
import { f32ToF16Bytes, f16ToF32 } from './core'
import { kmeansSpherical, chooseK, clusterPenalty } from './cluster'
import { ALGO_VERSION, USABLE_ALGOS, USABLE_IN, DEFAULT_PATCHES, DEFAULT_MAX_SECONDS, isTooLong, looksLikeMix, f32ToBytes, bytesToF32, dot, EMB_DIMS, HARM_DIMS, HARMONY_VERSION } from './core'

type Progress = {
  running: boolean; done: number; skipped: number; errors: number; total: number
  perMinute: number; etaMinutes: number | null; current: string | null; message: string | null
}

export function createScanner(db: any, send: (channel: string, data: any) => void) {
  let child: UtilityProcess | null = null
  let ready: Promise<void> | null = null
  let running = false, stopRequested = false
  let stats = { done: 0, skipped: 0, errors: 0, total: 0, startedAt: 0, current: null as string | null, message: null as string | null }

  const getSetting = (k: string, d: string) => db.prepare('SELECT value FROM rec_settings WHERE key = ?').get(k)?.value ?? d
  const setSetting = (k: string, v: string) => db.prepare('INSERT INTO rec_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v)

  const maxSeconds = () => Number(getSetting('max_seconds', String(DEFAULT_MAX_SECONDS))) || DEFAULT_MAX_SECONDS

  /** המודל לא נשלח עם האפליקציה (רישיון CC BY-NC-SA): מחפשים אותו בכמה מקומות */
  function findModel(): string | null {
    const cands = [
      path.join(app.getPath('userData'), 'models', 'effnet.onnx'),
      path.join(process.cwd(), 'models', 'effnet.onnx'),
      path.join(process.resourcesPath || '', 'models', 'effnet.onnx'),
    ]
    return cands.find((c) => fs.existsSync(c)) || null
  }
  /* ----------------- ראשי סיווג (מצב רוח, קול וכו') ----------------- */
  // קבצי .pb (וה-.json שלידם) בתיקייה heads ליד effnet.onnx
  const headsDir = () => { const m = findModel(); return m ? path.join(path.dirname(m), 'heads') : null }
  const headFiles = () => { const d = headsDir(); try { return d && fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /\.pb$/i.test(f)).sort() : [] } catch { return [] } }
  /** חתימת הראשים הקיימים: שיר שנותח עם חתימה אחרת (או בלי) צריך ניתוח מחדש כדי לקבל אותם */
  const headsSig = () => headFiles().map(headKey).join(',')
  const headsMeta = (): { heads: { key: string; file: string; classes: string[] }[]; errors: { file: string; error: string }[] } => { try { return JSON.parse(getSetting('heads_meta', '') || 'null') || { heads: [], errors: [] } } catch { return { heads: [], errors: [] } } }
  const classesOf = () => Object.fromEntries(headsMeta().heads.map((h) => [h.key, h.classes]))
  const tagsOf = (trackId: number): Record<string, number[]> | null => { const r = db.prepare('SELECT data FROM track_tags WHERE track_id = ?').get(trackId) as any; try { return r ? JSON.parse(r.data) : null } catch { return null } }
  /** שירים בקול אישה (לפי סיווג הקול), כדי שאפשר יהיה לסנן אותם מהתור החכם */
  function femaleVoiceIds(): Set<number> {
    const out = new Set<number>()
    const cls = classesOf(), g = cls.gender, v = cls.voice_instrumental
    if (!g) return out
    const fi = g.indexOf('female'), vi = v ? v.indexOf('voice') : -1
    if (fi < 0) return out
    for (const r of db.prepare('SELECT track_id, data FROM track_tags').all() as any[]) {
      try { const t = JSON.parse(r.data); if (t.gender && t.gender[fi] >= 0.6 && (vi < 0 || !t.voice_instrumental || t.voice_instrumental[vi] >= 0.5)) out.add(r.track_id) } catch { /* */ }
    }
    return out
  }
  function ffmpegBin(): string {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const p: string = require('ffmpeg-static')
    return p.replace('app.asar', 'app.asar.unpacked') // בגרסה ארוזה הקובץ יושב מחוץ ל-asar
  }

  const progress = (): Progress => {
    const elapsed = (Date.now() - stats.startedAt) / 60000
    const finished = stats.done + stats.skipped + stats.errors
    const perMinute = elapsed > 0.05 ? finished / elapsed : 0
    return {
      running, done: stats.done, skipped: stats.skipped, errors: stats.errors, total: stats.total,
      perMinute: Math.round(perMinute * 10) / 10,
      etaMinutes: perMinute > 0 ? Math.round((stats.total - finished) / perMinute) : null,
      current: stats.current, message: stats.message,
    }
  }
  /* ----------------- שכנים (בדיקת איכות במעבדה) ----------------- */
  // כל הווקטורים בזיכרון (שירים x 1280 float32). לספרייה של 40 אלף זה כ-200MB - מקובל למעבדה, ייבחן שוב בשלב 4
  let index: { ids: number[]; vecs: Float32Array; excl: Uint8Array; ac: Float32Array; hasAct: Uint8Array; k: number; acMean: Float64Array | null; harm: Float32Array; hasHarm: Uint8Array } | null = null
  let labels: string[] | null = null
  let combined: { key: string; ix: any; space: SimSpace; stats: { mean: number; std: number }; legacyStd: number; center: Float32Array | null; kc: number } | null = null
  // האינדקס (כל הווקטורים בזיכרון) נבנה מחדש ברקע, בחלקים, כשמשהו משתנה: התור החכם ממשיך לעבוד עם הקיים בינתיים,
  // כך שהתהליך הראשי (והממשק) לא נתקע לשניות. בזמן סריקה בונים מחדש לכל היותר כל RELOAD_EVERY_MS, ובסוף הסריקה מיד.
  // רק בפעם הראשונה (אין אינדקס בכלל) הבנייה סינכרונית; ובפועל היא קורית כבר בחימום שאחרי הפתיחה (warm)
  const RELOAD_EVERY_MS = 10 * 60 * 1000
  let indexDirty = false, indexLoadedAt = 0, dirtyGen = 0
  let rebuilding: Promise<void> | null = null, rebuildT: ReturnType<typeof setTimeout> | null = null
  const tick = () => new Promise<void>((res) => setImmediate(res))
  // ניתוח מכל גרסה שמישה (הנוכחית והקודמת): בזמן שדרוג הניתוח התור החכם ממשיך לעבוד על כל הספרייה
  const IDX_SQL = `SELECT track_id, vector, activations, exclude_radio FROM track_analysis WHERE status = 'done' AND algo_version IN (${USABLE_IN})`
  type IdxRow = { id: number; v: Float32Array; a: Float32Array | null; x: boolean }
  const convRow = (r: any): IdxRow => ({ id: r.track_id, v: bytesToF32(new Uint8Array(r.vector.buffer, r.vector.byteOffset, r.vector.byteLength)), a: r.activations && r.activations.byteLength === ACT_DIMS_N * 4 ? bytesToF32(new Uint8Array(r.activations.buffer, r.activations.byteOffset, r.activations.byteLength)) : null, x: !!r.exclude_radio })
  function assembleIndex(rows: IdxRow[], harmRows: any[]) {
    const n = rows.length
    const vecs = new Float32Array(n * EMB_DIMS), ids: number[] = [], excl = new Uint8Array(n), rawAct = new Float32Array(n * ACT_DIMS_N), hasAct = new Uint8Array(n)
    rows.forEach((r, i) => {
      vecs.set(r.v, i * EMB_DIMS); ids.push(r.id); excl[i] = r.x ? 1 : 0
      if (r.a) { rawAct.set(r.a, i * ACT_DIMS_N); hasAct[i] = 1 }
    })
    const acMean = actsMean(rawAct, n, hasAct)
    const ac = prepareActsWith(rawAct, n, hasAct, acMean)
    // פרופילים הרמוניים (טבלה נפרדת; שירים שעוד לא הושלמו - בלי)
    const harm = new Float32Array(n * HARM_DIMS), hasHarm = new Uint8Array(n), pos = new Map<number, number>(ids.map((id, i) => [id, i]))
    for (const h of harmRows) {
      const i = pos.get(h.track_id); if (i === undefined || h.profile.byteLength !== HARM_DIMS * 4) continue
      harm.set(bytesToF32(new Uint8Array(h.profile.buffer, h.profile.byteOffset, h.profile.byteLength)), i * HARM_DIMS); hasHarm[i] = 1
    }
    return { ids, vecs, excl, ac, hasAct, k: calibrate(vecs, EMB_DIMS, ac, n, hasAct), acMean, harm, hasHarm }
  }
  /** בנייה ברקע: קריאה בדפים של 400 שירים עם הפסקות, החלפה בסוף, וחישוב מוקדם של מרחב הדמיון */
  function rebuildAsync(): Promise<void> {
    if (rebuilding) return rebuilding
    const gen = dirtyGen
    rebuilding = (async () => {
      try {
        const rows: IdxRow[] = []
        let last = -1
        for (;;) {
          const page = db.prepare(IDX_SQL + ' AND track_id > ? ORDER BY track_id LIMIT 400').all(...USABLE_ALGOS, last) as any[]
          for (const r of page) rows.push(convRow(r))
          if (page.length < 400) break
          last = page[page.length - 1].track_id
          await tick()
        }
        const harmRows: any[] = []
        last = -1
        for (;;) {
          const page = db.prepare('SELECT track_id, profile FROM track_harmony WHERE version = ? AND profile IS NOT NULL AND track_id > ? ORDER BY track_id LIMIT 2000').all(HARMONY_VERSION, last) as any[]
          harmRows.push(...page)
          if (page.length < 2000) break
          last = page[page.length - 1].track_id
          await tick()
        }
        await tick()
        const next = assembleIndex(rows, harmRows)
        index = next; indexLoadedAt = Date.now(); indexDirty = dirtyGen !== gen
        await tick()
        try { simCtx() } catch { /* יחושב בשימוש */ }
        try { liveBase(next) } catch { /* יחושב בשימוש */ }
      } finally { rebuilding = null }
    })()
    return rebuilding
  }
  const scheduleRebuild = (ms = 400) => { if (rebuildT) clearTimeout(rebuildT); rebuildT = setTimeout(() => { rebuildT = null; void rebuildAsync().catch(() => {}) }, ms) }
  const invalidateIndex = () => {
    dirtyGen++
    if (!index) return
    indexDirty = true
    if (!running) { indexLoadedAt = 0; scheduleRebuild() }
  }
  function loadIndex() {
    if (index) {
      if (indexDirty && Date.now() - indexLoadedAt >= RELOAD_EVERY_MS && !rebuilding) scheduleRebuild(0)
      return index
    }
    indexDirty = false; indexLoadedAt = Date.now()
    return (index = assembleIndex((db.prepare(IDX_SQL).all(...USABLE_ALGOS) as any[]).map(convRow), db.prepare('SELECT track_id, profile FROM track_harmony WHERE version = ? AND profile IS NOT NULL').all(HARMONY_VERSION) as any[]))
  }
  /** אינדקס עדכני (לייצוא ולחישובים שחייבים לכלול את כל השירים): מחכה לבנייה שרצה, או בונה אם יש שינויים */
  async function freshIndex() {
    if (rebuilding) await rebuilding
    if (index && indexDirty) await rebuildAsync()
    return loadIndex()
  }
  /** חימום אחרי פתיחת התוכנה: בונה את האינדקס ואת מרחב הדמיון ברקע, כדי שהלחיצה הראשונה על התור החכם תהיה מהירה */
  const warm = () => {
    try { refreshMixFlags() } catch { /* לא קריטי */ }
    if (!index && !rebuilding) void rebuildAsync().catch(() => {})
  }
  /** מרחב הדמיון של התור החכם וההתאמות: וקטור משולב עם הסגנונות לפי המשקל שנבחר (0 = הווקטור לבד), בלי לבנות עותק בזיכרון */
  /** מרחב הדמיון: במצב יחסי הווקטור ממורכז (ממוצע הספרייה מופחת) והכיול מחושב מחדש. stats = דמיון של זוג אקראי, לספים יחסיים */
  function simCtx() {
    const ix = loadIndex(), w = getActWeight(), mode = getRadioOpts().simMode
    const key = w.toFixed(3) + mode
    if (combined && combined.ix === ix && combined.key === key) return combined
    const n = ix.ids.length
    const legacy = createSimSpace(ix.vecs, EMB_DIMS, ix.ac, n, w, ix.k)
    const legacyStd = spaceStats(legacy).std
    let space = legacy, center: Float32Array | null = null, kc = ix.k
    if (mode === 'relative') {
      center = meanVector(ix.vecs, EMB_DIMS, n)
      kc = calibrateCentered(ix.vecs, EMB_DIMS, ix.ac, n, ix.hasAct, center)
      space = createSimSpace(ix.vecs, EMB_DIMS, ix.ac, n, w, kc, center)
    }
    combined = { key, ix, space, stats: spaceStats(space), legacyStd, center, kc }
    return combined
  }
  function simIndex(): SimSpace { return simCtx().space }
  function styleLabels(): string[] {
    if (labels) return labels
    const m = findModel()
    try { labels = JSON.parse(fs.readFileSync(path.join(path.dirname(m || ''), 'effnet.json'), 'utf8')).classes } catch { labels = null }
    if (!labels || labels.length !== 400) labels = DISCOGS_LABELS as string[] // תוויות מובנות: הקובץ effnet.json לא חייב להיות ליד המודל
    return labels!
  }
  /** סגנונות מובילים של שיר, מתוך ה-activations השמורים: [{name, p}] */
  function topStyles(trackId: number, n: number) {
    const row = db.prepare('SELECT activations FROM track_analysis WHERE track_id = ?').get(trackId)
    if (!row?.activations) return []
    const a = bytesToF32(new Uint8Array(row.activations.buffer, row.activations.byteOffset, row.activations.byteLength))
    const L = styleLabels()
    return Array.from(a, (p, i) => ({ name: (L[i] || String(i)).replace('---', ' / '), p: Math.round(p * 100) / 100 }))
      .sort((x, y) => y.p - x.p).slice(0, n)
  }
  const trackRow = (id: number) => db.prepare('SELECT t.*, a.name AS artist_name FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id WHERE t.id = ?').get(id)

  /* משקלי הציון (נקודות שמורידים מהדמיון). ערכי ברירת המחדל הם ניחוש התחלתי - מכוונים במעבדה לפי האוזן */
  const WEIGHT_DEFAULTS = { sameArtist: 0.05, dislikeTrack: 0.15, dislikeArtist: 0.1 }
  type Weights = typeof WEIGHT_DEFAULTS
  const getWeights = (): Weights => {
    const w: any = { ...WEIGHT_DEFAULTS }
    for (const k of Object.keys(WEIGHT_DEFAULTS)) { const v = Number(getSetting('w_' + k, '')); if (getSetting('w_' + k, '') !== '' && Number.isFinite(v)) w[k] = v }
    return w
  }
  const setWeights = (w: Partial<Weights>) => { for (const [k, v] of Object.entries(w)) if (k in WEIGHT_DEFAULTS) setSetting('w_' + k, String(Math.max(0, Math.min(1, Number(v))))) }

  const isDisliked = (kind: 'track' | 'artist', id: number | null | undefined) => id != null && !!db.prepare('SELECT 1 FROM rec_dislikes WHERE kind = ? AND id = ?').get(kind, id)
  /** סימון/ביטול "פחות אהוב". מחזיר את המצב החדש */
  /** משוב על שיר שהוצע: נשמר רק אם התור החכם הציע אותו (אז יודעים מה דחף אותו); סימון חדש מחליף את הקודם; null מבטל */
  function setFeedback(trackId: number, positive: boolean | null) {
    if (positive === null) { db.prepare('DELETE FROM rec_feedback WHERE track_id = ?').run(trackId); return }
    const p = db.prepare('SELECT vec_dev, act_dev FROM rec_picks WHERE track_id = ?').get(trackId)
    if (!p) return
    db.prepare('INSERT INTO rec_feedback (track_id, positive, vec_dev, act_dev, ts) VALUES (?, ?, ?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET positive = excluded.positive, ts = excluded.ts')
      .run(trackId, positive ? 1 : 0, p.vec_dev, p.act_dev, Date.now())
  }
  // תיעוד זמן השינוי של כל סימון (לסנכרון). נרשם רק כשהמצב באמת משתנה
  const isLiked = (id: number) => !!db.prepare('SELECT 1 FROM rec_likes WHERE track_id = ?').get(id)
  const liveMarkOf = (id: number): boolean | null => { const r = db.prepare('SELECT live FROM rec_live WHERE track_id = ?').get(id) as any; return r ? !!r.live : null }
  const markOn = (k: MarkKind, id: number) => (k === 'lv' ? liveMarkOf(id) === true : k === 'nl' ? liveMarkOf(id) === false : k === 'like' ? isLiked(id) : isDisliked(k === 'dt' ? 'track' : 'artist', id))
  const noteMark = (k: MarkKind, id: number, on: boolean, ts = Date.now()) =>
    db.prepare('INSERT INTO rec_mark_state (kind, id, on_, ts) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET on_ = excluded.on_, ts = excluded.ts').run(k, id, on ? 1 : 0, ts)
  /** קובע מצב סימון (כולל הכללים: לייק מבטל פחות אהוב לאותו שיר ולהפך). מחזיר האם השתנה */
  function setMark(k: MarkKind, id: number, on: boolean, ts = Date.now()): boolean {
    if (markOn(k, id) === on) return false
    if (k === 'lv' || k === 'nl') {
      // "הופעה" ו"לא הופעה" סותרים זה את זה; ביטול מחזיר לזיהוי האוטומטי
      const other: MarkKind = k === 'lv' ? 'nl' : 'lv'
      if (on) { if (markOn(other, id)) noteMark(other, id, false, ts); db.prepare('INSERT INTO rec_live (track_id, live) VALUES (?, ?) ON CONFLICT(track_id) DO UPDATE SET live = excluded.live').run(id, k === 'lv' ? 1 : 0) }
      else db.prepare('DELETE FROM rec_live WHERE track_id = ?').run(id)
      noteMark(k, id, on, ts)
      liveManualChanged(id)
      return true
    }
    if (k === 'da') { if (on) db.prepare("INSERT OR IGNORE INTO rec_dislikes (kind, id) VALUES ('artist', ?)").run(id); else db.prepare("DELETE FROM rec_dislikes WHERE kind = 'artist' AND id = ?").run(id); noteMark(k, id, on, ts); return true }
    if (k === 'like') {
      if (!on) { db.prepare('DELETE FROM rec_likes WHERE track_id = ?').run(id); setFeedback(id, null) }
      else { db.prepare('INSERT OR IGNORE INTO rec_likes (track_id) VALUES (?)').run(id); if (isDisliked('track', id)) { db.prepare("DELETE FROM rec_dislikes WHERE kind = 'track' AND id = ?").run(id); noteMark('dt', id, false, ts) } setFeedback(id, true) }
    } else {
      if (!on) { db.prepare("DELETE FROM rec_dislikes WHERE kind = 'track' AND id = ?").run(id); setFeedback(id, null) }
      else { db.prepare("INSERT OR IGNORE INTO rec_dislikes (kind, id) VALUES ('track', ?)").run(id); if (isLiked(id)) { db.prepare('DELETE FROM rec_likes WHERE track_id = ?').run(id); noteMark('like', id, false, ts) } setFeedback(id, false) }
    }
    noteMark(k, id, on, ts)
    return true
  }
  function toggleDislike(kind: 'track' | 'artist', id: number): boolean {
    const k: MarkKind = kind === 'track' ? 'dt' : 'da', on = !markOn(k, id)
    setMark(k, id, on)
    return on
  }
  function toggleLike(trackId: number): boolean {
    const on = !isLiked(trackId)
    setMark('like', trackId, on)
    return on
  }

  /* ----------------- סנכרון סימונים עם הטלפון ----------------- */
  async function trackRefs(ids: number[]): Promise<Map<number, TrackRef>> {
    const out = new Map<number, TrackRef>()
    const setFp = db.prepare('UPDATE track_analysis SET fingerprint = ? WHERE track_id = ?')
    for (const id of ids) {
      const r = db.prepare('SELECT t.title, t.file_path, t.duration, ar.name AS artist, a.fingerprint FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN track_analysis a ON a.track_id = t.id WHERE t.id = ?').get(id) as any
      if (!r) continue
      let fp: string | null = r.fingerprint || null
      if (!fp) { try { fp = await fingerprintFile(r.file_path); setFp.run(fp, id) } catch { fp = null } }
      out.set(id, { fp, file: String(r.file_path || '').split(/[\\/]/).pop() || null, title: r.title, artist: r.artist || '', dur: r.duration ?? null })
    }
    return out
  }
  /** כל הסימונים (פעילים, וביטולים מהשנה האחרונה) עם זיהוי השיר/האמן, לטלפון */
  async function marksPayload(): Promise<MarksPayload> {
    const state = new Map<string, { on: boolean; ts: number }>()
    for (const r of db.prepare('SELECT kind, id, on_, ts FROM rec_mark_state').all() as any[]) state.set(r.kind + ':' + r.id, { on: !!r.on_, ts: r.ts })
    const raw: { k: MarkKind; id: number; on: boolean }[] = []
    for (const r of db.prepare('SELECT track_id FROM rec_likes').all() as any[]) raw.push({ k: 'like', id: r.track_id, on: true })
    for (const r of db.prepare('SELECT kind, id FROM rec_dislikes').all() as any[]) raw.push({ k: r.kind === 'track' ? 'dt' : 'da', id: r.id, on: true })
    for (const r of db.prepare('SELECT track_id, live FROM rec_live').all() as any[]) raw.push({ k: r.live ? 'lv' : 'nl', id: r.track_id, on: true })
    const yearAgo = Date.now() - 365 * 86400e3
    for (const [key, v] of state) if (!v.on && v.ts > yearAgo) { const [k, id] = key.split(':'); raw.push({ k: k as MarkKind, id: Number(id), on: false }) }
    const refs = await trackRefs([...new Set(raw.filter((m) => m.k !== 'da').map((m) => m.id))])
    const artistName = (id: number) => (db.prepare('SELECT name FROM artists WHERE id = ?').get(id) as any)?.name as string | undefined
    const items: MarkItem[] = []
    for (const m of raw) {
      const ts = state.get(m.k + ':' + m.id)?.ts ?? 0
      if (m.k === 'da') { const a = artistName(m.id); if (a) items.push({ k: m.k, on: m.on, ts, a }) }
      else { const t = refs.get(m.id); if (t) items.push({ k: m.k, on: m.on, ts, t }) }
    }
    const styles = (db.prepare('SELECT a.name, s.grp FROM artist_style s JOIN artists a ON a.id = s.artist_id').all() as any[]).map((r) => ({ a: r.name, g: r.grp }))
    return { format: 'kauto-marks', version: 1, from: 'pc', createdAt: Date.now(), items, styles }
  }
  /** קליטת סימונים מהטלפון: השינוי המאוחר מנצח; קבוצת סגנון רק לאמן שאין לו קבוצה כאן */
  async function importMarks(p: MarksPayload) {
    if (!p || p.format !== 'kauto-marks' || !Array.isArray(p.items)) throw new Error('קובץ סימונים לא תקין')
    const all = db.prepare('SELECT t.id, t.title, t.file_path, t.duration, ar.name AS artist, a.fingerprint FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN track_analysis a ON a.track_id = t.id').all() as any[]
    const byFp = new Map<string, number>()
    for (const r of all) if (r.fingerprint) byFp.set(r.fingerprint, r.id)
    const ix = refIndex(all.map((r) => ({ id: r.id, title: r.title, artist: r.artist || '', dur: r.duration ?? null, file: String(r.file_path || '').split(/[\\/]/).pop() || null, path: r.file_path as string })))
    // שירים בלי טביעה שמורה: גדלי הקבצים נקראים פעם אחת (רק אם צריך), ואז טביעה לקבצים באותו גודל בלבד
    let bySize: Map<number, any[]> | null = null
    const sizeMap = async () => {
      if (bySize) return bySize
      bySize = new Map()
      for (const r of all) { if (r.fingerprint) continue; try { const sz = (await fs.promises.stat(r.file_path)).size; const a = bySize.get(sz); if (a) a.push(r); else bySize.set(sz, [r]) } catch { /* חסר */ } }
      return bySize
    }
    const resolveTrack = async (t: TrackRef): Promise<number | null> => {
      if (t.fp && byFp.has(t.fp)) return byFp.get(t.fp)!
      for (const c of ix.fileCands(t)) {
        try { const st = await fs.promises.stat((c as any).path); if (!t.fp || st.size === fpSize(t.fp)) return c.id } catch { /* חסר */ }
      }
      if (t.fp) for (const r of (await sizeMap()).get(fpSize(t.fp)) || []) { if (r.fingerprint) { if (r.fingerprint === t.fp) return r.id; continue } try { const f = await fingerprintFile(r.file_path); r.fingerprint = f; byFp.set(f, r.id); if (f === t.fp) return r.id } catch { /* חסר */ } }
      return ix.byName(t)?.id ?? null
    }
    const artistByName = new Map<string, number>()
    for (const r of db.prepare('SELECT id, name FROM artists').all() as any[]) artistByName.set(String(r.name).trim().toLowerCase(), r.id)
    // לייק ו"פחות אהוב" לשיר סותרים זה את זה: שינוי מקומי באחד מהם נחשב שינוי של השיר
    const tsOf = (k: MarkKind, id: number) => ((db.prepare('SELECT ts FROM rec_mark_state WHERE kind = ? AND id = ?').get(k, id) as any)?.ts ?? 0) as number
    const local = (k: MarkKind, id: number) => ({ on: markOn(k, id), ts: k === 'da' ? tsOf(k, id) : k === 'lv' || k === 'nl' ? Math.max(tsOf('lv', id), tsOf('nl', id)) : Math.max(tsOf('like', id), tsOf('dt', id)) })
    let applied = 0, unmatched = 0, styles = 0
    // לפי סדר זמנים, כדי שכללי "לייק מבטל פחות אהוב" יתנהגו כמו במכשיר שבו נעשו
    for (const it of [...p.items].sort((x, y) => x.ts - y.ts)) {
      const id = it.k === 'da' ? artistByName.get(String(it.a || '').trim().toLowerCase()) ?? null : it.t ? await resolveTrack(it.t) : null
      if (id == null) { unmatched++; continue }
      if (shouldApply(it, local(it.k, id)) && setMark(it.k, id, it.on, it.ts || Date.now())) applied++
    }
    for (const s of p.styles || []) {
      const id = artistByName.get(String(s.a || '').trim().toLowerCase())
      if (id != null && s.g && !styleOfArtist(id)) { setArtistStyle(id, s.g); styles++ }
    }
    if (applied || styles) invalidateIndex()
    return { applied, unmatched, styles, total: p.items.length }
  }
  /** מצב הלמידה: כמה משוב, המשקל הידני, הנלמד, והאפקטיבי בשימוש */
  function feedbackSummary() {
    const ev = db.prepare('SELECT positive, vec_dev, act_dev FROM rec_feedback').all() as any[]
    const likes = (db.prepare('SELECT COUNT(*) n FROM rec_likes').get() as any).n, dislikes = (db.prepare("SELECT COUNT(*) n FROM rec_dislikes WHERE kind = 'track'").get() as any).n
    const base = getRadioOpts().actWeight, auto = getSetting('act_weight_auto', '1') === '1'
    const l = learnWeight(base, toEvents(ev), baseShare())
    return { likes, dislikes, attributed: ev.length, needed: MIN_EVENTS, base, learned: l.learned ? l.weight : null, signal: l.signal, auto, effective: auto && l.learned ? l.weight : base }
  }
  const toEvents = (ev: any[]): FeedbackEvent[] => ev.map((e) => ({ positive: !!e.positive, vecDev: e.vec_dev, actDev: e.act_dev }))
  const baseShare = () => {
    const r = db.prepare('SELECT AVG(act_dev / (ABS(vec_dev) + ABS(act_dev) + 1e-9)) AS m FROM rec_picks').get() as any
    return r?.m ?? 0
  }
  /** המשקל שבשימוש: הנלמד (אם הלמידה האוטומטית פעילה ויש מספיק משוב), אחרת הידני */
  function getActWeight(): number {
    const base = getRadioOpts().actWeight
    if (getSetting('act_weight_auto', '1') !== '1') return base
    const ev = db.prepare('SELECT positive, vec_dev, act_dev FROM rec_feedback').all() as any[]
    if (ev.length < MIN_EVENTS) return base
    return learnWeight(base, toEvents(ev), baseShare()).weight
  }
  const setAutoScan = (on: boolean) => { setSetting('auto_scan_new', on ? '1' : '0'); return summary() }
  /** נקרא אחרי שנוספו שירים לספרייה: אם האפשרות פעילה, מתחיל לסרוק את החדשים (והלא נסרקו) לבד */
  function maybeAutoScan(added: number) { if (added > 0 && !running && getSetting('auto_scan_new', '0') === '1') start(0).catch(() => {}) }
  const setActAuto = (on: boolean) => { setSetting('act_weight_auto', on ? '1' : '0'); return feedbackSummary() }
  const resetFeedback = () => { db.prepare('DELETE FROM rec_feedback').run(); db.prepare('DELETE FROM rec_picks').run(); return feedbackSummary() }
  /* ----------------------------- זיהוי הופעות ----------------------------- */
  // לכל אינדקס: מה מעיד השם, מאפייני השמע (אם נבדקו), הסימונים הידניים, ומודל שלומד מהם (ברקע, בלי לתקוע)
  type LiveCtx = { ix: any; named: Uint8Array; feats: Float32Array; hasF: Uint8Array; prob: Float32Array | null; model: LiveModel | null; manual: Map<number, boolean>; training: boolean; again: boolean }
  let liveC: LiveCtx | null = null
  let liveRetrainT: ReturnType<typeof setTimeout> | null = null
  function liveBase(ix: any): LiveCtx {
    if (liveC && liveC.ix === ix) return liveC
    const n = ix.ids.length, pos = new Map<number, number>(ix.ids.map((id: number, i: number) => [id, i]))
    const named = new Uint8Array(n), feats = new Float32Array(n * LIVE_DIMS), hasF = new Uint8Array(n)
    for (const r of db.prepare('SELECT id, title, album, file_path FROM tracks').all() as any[]) { const i = pos.get(r.id); if (i !== undefined && nameLooksLive(r.title, r.album, r.file_path)) named[i] = 1 }
    for (const r of db.prepare('SELECT track_id, feats FROM track_live WHERE version = ? AND feats IS NOT NULL').all(LIVE_VERSION) as any[]) {
      const i = pos.get(r.track_id); if (i === undefined || r.feats.byteLength !== LIVE_DIMS * 4) continue
      feats.set(bytesToF32(new Uint8Array(r.feats.buffer, r.feats.byteOffset, r.feats.byteLength)), i * LIVE_DIMS); hasF[i] = 1
    }
    const manual = new Map<number, boolean>((db.prepare('SELECT track_id, live FROM rec_live').all() as any[]).map((r) => [r.track_id, !!r.live]))
    liveC = { ix, named, feats, hasF, prob: null, model: null, manual, training: false, again: false }
    void trainLiveCtx(liveC)
    return liveC
  }
  async function trainLiveCtx(c: LiveCtx) {
    if (c.training) { c.again = true; return }
    c.training = true
    try {
      do {
        c.again = false
        const ix = c.ix, n = ix.ids.length
        const labels = new Int8Array(n)
        for (let i = 0; i < n; i++) { const m = c.manual.get(ix.ids[i]); labels[i] = m === true ? 1 : m === false ? -1 : c.named[i] ? 1 : 0 }
        const model = await trainLive(n, ix.vecs, EMB_DIMS, c.feats, c.hasF, labels, tick)
        const prob = new Float32Array(n)
        for (let i = 0; i < n; i++) {
          prob[i] = model ? liveProb(model, ix.vecs, i * EMB_DIMS, c.feats, i * LIVE_DIMS, !!c.hasF[i]) : c.hasF[i] ? heuristicLive(c.feats, i * LIVE_DIMS) : 0
          if (i % 3000 === 2999) await tick()
        }
        c.model = model; c.prob = prob
      } while (c.again)
    } catch { /* בלי מודל: רק שם וסימון ידני */ } finally { c.training = false }
  }
  const liveAt = (c: LiveCtx, i: number, thr: number) => isLiveDecision(c.manual.get(c.ix.ids[i]), !!c.named[i], c.prob ? c.prob[i] : null, thr)
  /** אחרי סימון ידני: מעדכנים מיד, ולומדים מחדש אחרי 3 שניות (כמה סימונים ברצף = לימוד אחד) */
  function liveManualChanged(id: number) {
    if (!liveC) return
    const m = liveMarkOf(id)
    if (m === null) liveC.manual.delete(id); else liveC.manual.set(id, m)
    if (liveRetrainT) clearTimeout(liveRetrainT)
    const c = liveC
    liveRetrainT = setTimeout(() => { liveRetrainT = null; void trainLiveCtx(c) }, 3000)
  }
  /** לתפריט השיר: { auto: האם זוהה אוטומטית, why: name|model, prob, manual: true/false/null } */
  function liveOfTrack(trackId: number) {
    const manual = liveMarkOf(trackId)
    const ix = index, c = ix ? liveBase(ix) : null
    const i = ix ? ix.ids.indexOf(trackId) : -1
    const t = db.prepare('SELECT title, album, file_path FROM tracks WHERE id = ?').get(trackId) as any
    const named = t ? nameLooksLive(t.title, t.album, t.file_path) : false
    const prob = c && c.prob && i >= 0 ? c.prob[i] : null
    const thr = getRadioOpts().liveThr
    return { manual, named, prob, auto: named || (prob != null && prob >= thr), live: isLiveDecision(manual, named, prob, thr) }
  }
  const setLive = (trackId: number, v: boolean | null) => {
    if (v === null) { setMark('lv', trackId, false); setMark('nl', trackId, false) }
    else setMark(v ? 'lv' : 'nl', trackId, true)
    return liveOfTrack(trackId)
  }
  const setLiveScan = (on: boolean) => { setSetting('live_scan', on ? '1' : '0'); return summary() }
  /** שדרוג הניתוח לבחירת קטעים חכמה: כשמופעל, הסריקה הבאה מנתחת מחדש גם שירים מהגרסה הקודמת */
  const setAlgoUpgrade = (on: boolean) => { setSetting('algo_upgrade', on ? '1' : '0'); return summary() }
  const voiceFilter = () => ({ available: !!classesOf().gender, on: getSetting('voice_male_only', '0') === '1' })
  const setVoiceMaleOnly = (on: boolean) => { setSetting('voice_male_only', on ? '1' : '0'); return voiceFilter() }
  /** סיווגים לכל השירים (לייצוא לטלפון ולתחנות לפי מצב רוח) */
  const allTags = () => { const m = new Map<number, Record<string, number[]>>(); for (const r of db.prepare('SELECT track_id, data FROM track_tags').all() as any[]) { try { m.set(r.track_id, JSON.parse(r.data)) } catch { /* */ } } return m }
  /** למעבדה: כמה זוהו ובאיזו דרך, מצב המודל, והשירים שהמודל זיהה (לבדיקה ותיקון) */
  async function liveSummary() {
    const ix = await freshIndex(), c = liveBase(ix)
    for (let k = 0; k < 200 && c.training; k++) await new Promise((r) => setTimeout(r, 50))
    const thr = getRadioOpts().liveThr, n = ix.ids.length
    let named = 0, manualLive = 0, manualNot = 0, byModel = 0, total = 0, withFeats = 0
    const found: { id: number; prob: number }[] = []
    for (let i = 0; i < n; i++) {
      const m = c.manual.get(ix.ids[i])
      if (c.hasF[i]) withFeats++
      if (m === true) manualLive++; else if (m === false) manualNot++
      else if (c.named[i]) named++
      else if (c.prob && c.prob[i] >= thr) { byModel++; found.push({ id: ix.ids[i], prob: c.prob[i] }) }
      if (liveAt(c, i, thr)) total++
    }
    found.sort((a, b) => b.prob - a.prob)
    const rowOf = db.prepare('SELECT t.id, t.title, ar.name AS artist_name FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id WHERE t.id = ?')
    return {
      analyzed: n, total, named, manualLive, manualNot, byModel, withFeats, thr,
      model: c.model ? { nPos: c.model.nPos, withFeats: c.model.withFeats, trainedAt: c.model.trainedAt } : null,
      heuristic: !c.model && !!c.prob, liveScan: getSetting('live_scan', '0') === '1',
      found: found.slice(0, 60).map((f) => ({ ...(rowOf.get(f.id) as any), prob: f.prob })),
    }
  }

  /** מצב הניתוח של שיר (לתפריט השיר): done | long | short | error | old (נותח בגרסה קודמת) | none, ו-mix = לא נכנס לתור החכם */
  const analysisOf = (trackId: number) => {
    const a = db.prepare('SELECT status, algo_version, exclude_radio FROM track_analysis WHERE track_id = ?').get(trackId) as any
    if (!a) return { status: 'none', mix: false }
    const status = a.status === 'done' ? (USABLE_ALGOS.includes(a.algo_version) ? 'done' : 'old') : a.status === 'skipped_long' ? 'long' : a.status === 'skipped_short' ? 'short' : a.status === 'error' ? 'error' : 'none'
    const tg = tagsOf(trackId)
    return { status, mix: !!a.exclude_radio, where: 'pc', tags: tg ? describeTags(tg, classesOf()) : [] }
  }
  const getPrefs = (trackId: number, artistId: number | null) => ({ track: isDisliked('track', trackId), artist: isDisliked('artist', artistId), liked: !!db.prepare('SELECT 1 FROM rec_likes WHERE track_id = ?').get(trackId), analysis: analysisOf(trackId), live: liveOfTrack(trackId) })

  /* ----------------- ייצוא לאפליקציית האנדרואיד ----------------- */
  // כותב לתיקייה: manifest.json (מטא-דאטה לפי סדר הווקטורים), vectors.bin (שורה לשיר, little-endian) ו-README.txt עם המפרט.
  /** מאפייני הזרימה לרשימת שירים (רק מה שיש) */
  function flowMap(ids: number[]): Map<number, Flow> {
    const m = new Map<number, Flow>()
    const u = [...new Set(ids.filter((x) => Number.isFinite(x)))]
    for (let k = 0; k < u.length; k += 500) {
      const part = u.slice(k, k + 500)
      for (const r of db.prepare(`SELECT track_id, feats FROM track_flow WHERE version = ? AND feats IS NOT NULL AND track_id IN (${part.map(() => '?').join(',')})`).all(FLOW_VERSION, ...part) as any[]) {
        const f = flowOf(bytesToF32(new Uint8Array(r.feats.buffer, r.feats.byteOffset, r.feats.byteLength)))
        if (f) m.set(r.track_id, f)
      }
    }
    return m
  }
  const getFlow = (ids: number[]) => Object.fromEntries(flowMap(ids))
  /** קבוצות של שירים כפולים (לפי שם+אורך, או צליל כמעט זהה) */
  async function duplicates() {
    const ix = await freshIndex(), pos = new Map<number, number>(ix.ids.map((id: number, i: number) => [id, i]))
    const rows = db.prepare('SELECT t.id, t.title, t.duration, a.name AS artist FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id').all() as any[]
    return findDuplicates(rows.map((r) => ({ id: r.id, key: songKey(cleanName(r.title), r.artist), dur: r.duration || null, row: pos.get(r.id) ?? -1 })), ix.vecs, EMB_DIMS)
  }

  async function exportAnalysis(dir: string, half: boolean) {
    const rows: any[] = db.prepare(`SELECT a.track_id, a.vector, a.fingerprint, a.exclude_radio, a.duration_sec, t.title, t.album, t.file_path, t.artist_id, ar.name AS artist, st.grp AS style_group
      FROM track_analysis a JOIN tracks t ON t.id = a.track_id LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN artist_style st ON st.artist_id = t.artist_id
      WHERE a.status = 'done' AND a.algo_version IN (${USABLE_IN}) ORDER BY a.track_id`).all(...USABLE_ALGOS)
    const cl = getClusters()
    let computed = 0
    const setFp = db.prepare('UPDATE track_analysis SET fingerprint = ? WHERE track_id = ?')
    for (const r of rows) if (!r.fingerprint) { try { r.fingerprint = await fingerprintFile(r.file_path); setFp.run(r.fingerprint, r.track_id); computed++ } catch { /* הקובץ חסר: השיר ייוצא בלי טביעה, ויותאם בטלפון לפי שם ומשך */ } }
    const bpv = half ? 2 : 4
    const buf = Buffer.alloc(rows.length * EMB_DIMS * bpv)
    let maxErr = 0
    rows.forEach((r, i) => {
      const v = bytesToF32(new Uint8Array(r.vector.buffer, r.vector.byteOffset, r.vector.byteLength))
      const out = half ? f32ToF16Bytes(v) : f32ToBytes(v)
      buf.set(out, i * EMB_DIMS * bpv)
    })
    // מדידת הפגיעה בדיוק (רק בייצוא חצי דיוק): הפרש מרבי בדמיון על זוגות אקראיים מהנתונים שלך
    if (half && rows.length > 1) {
      const rd = (i: number) => { const o = new Float32Array(EMB_DIMS); const b = buf.subarray(i * EMB_DIMS * 2, (i + 1) * EMB_DIMS * 2); for (let d = 0; d < EMB_DIMS; d++) o[d] = f16ToF32(b.readUInt16LE(d * 2)); return o }
      const full = (i: number) => bytesToF32(new Uint8Array(rows[i].vector.buffer, rows[i].vector.byteOffset, rows[i].vector.byteLength))
      for (let k = 0; k < 2000; k++) { const a = Math.floor(Math.random() * rows.length), b = Math.floor(Math.random() * rows.length); maxErr = Math.max(maxErr, Math.abs(dot(full(a), full(b)) - dot(rd(a), rd(b)))) }
    }
    // סגנונות דיסקוגס (400 פעילויות אחרי הכנה: שורש, מרכוז, נרמול), באותו סדר שורות; שורה בלי פעילויות = אפסים
    const ixa = await freshIndex(), posA = new Map<number, number>(ixa.ids.map((id, i) => [id, i]))
    // קבוצת הסגנון שהמחשב משתמש בה בפועל לכל שיר (מסומן לפי האמן, או משויך לפי הקרבה), כדי שהטלפון יחסום בדיוק אותם מעברים
    const gr = groupsFor(ixa)
    const abuf = Buffer.alloc(rows.length * ACT_DIMS_N * bpv)
    const hasAct = rows.map((r) => { const i = posA.get(r.track_id); return i !== undefined && ixa.hasAct[i] === 1 })
    rows.forEach((r, ri) => { const i = posA.get(r.track_id); if (i === undefined || !hasAct[ri]) return; const v = ixa.ac.subarray(i * ACT_DIMS_N, (i + 1) * ACT_DIMS_N); abuf.set(half ? f32ToF16Bytes(v) : f32ToBytes(v), ri * ACT_DIMS_N * bpv) })
    const manifest = {
      // mean: ממוצע הסגנונות בספרייה (אחרי שורש), כדי שהטלפון יכין שירים שניתחו אצלו בדיוק כמו המחשב
      format: 'kauto-analysis', version: 1, acts: { file: 'acts.bin', dims: ACT_DIMS_N, k: ixa.k, mean: ixa.acMean ? Array.from(ixa.acMean, (v) => Math.round(v * 1e7) / 1e7) : null },
      maxSeconds: maxSeconds(), patches: DEFAULT_PATCHES, algo: ALGO_VERSION, dims: EMB_DIMS, dtype: half ? 'f16' : 'f32', byteOrder: 'little', normalized: true, count: rows.length,
      tracks: rows.map((r, ri) => { const i = posA.get(r.track_id), g = i === undefined ? -1 : gr.groupOf[i]; return { hasAct: hasAct[ri], file: String(r.file_path || '').split(/[\\/]/).pop() || null, path: String(r.file_path || '').replace(/\\/g, '/') || null, fp: r.fingerprint || null, title: r.title, artist: r.artist || '', artistId: r.artist_id ?? null, album: r.album || '', durationSec: r.duration_sec ?? null, excludeRadio: !!r.exclude_radio, styleGroup: r.style_group || null, group: g >= 0 ? gr.names[g] : null, cluster: cl?.ofTrack.get(r.track_id) ?? -1 } }),
      clusterCos: cl ? cl.cos : null,
      // ההגדרות שהמחשב משתמש בהן בפועל (כולל משקל הסגנונות שנלמד ממשוב), כדי שהתור בטלפון יתנהג אותו דבר
      radio: { ...getRadioOpts(), actWeight: getActWeight() }, weights: getWeights(),
      // מרחב הדמיון של המחשב (מרכז, כיול, פיזור), כדי שהטלפון ישתמש בדיוק באותם ערכים
      harmony: (() => {
        if (!ixa.hasHarm.some((x) => x)) return null
        const hb = Buffer.alloc(rows.length * HARM_DIMS * 2), has: number[] = []
        rows.forEach((r, ri) => { const i = posA.get(r.track_id); const ok = i !== undefined && ixa.hasHarm[i] === 1; has.push(ok ? 1 : 0); if (ok) hb.set(f32ToF16Bytes(ixa.harm.subarray(i! * HARM_DIMS, (i! + 1) * HARM_DIMS)), ri * HARM_DIMS * 2) })
        return { dims: HARM_DIMS, version: HARMONY_VERSION, dtype: 'f16', b64: hb.toString('base64'), has: Buffer.from(Uint8Array.from(has)).toString('base64') }
      })(),
      marks: await marksPayload(),
      // זיהוי הופעות: ההסתברות לכל שורה (לשירים מהמחשב), והמודל עצמו (כדי שהטלפון יזהה גם שירים שהוא ניתח לבד)
      live: await (async () => {
        const c = liveBase(ixa)
        for (let k = 0; k < 300 && (c.training || !c.prob); k++) await new Promise((r) => setTimeout(r, 50))
        if (!c.prob) return null
        const pb = new Float32Array(rows.length)
        rows.forEach((r, ri) => { const i = posA.get(r.track_id); pb[ri] = i !== undefined ? c.prob![i] : 0 })
        return { version: LIVE_VERSION, dtype: 'f16', prob: Buffer.from(f32ToF16Bytes(pb)).toString('base64'), model: c.model, heuristic: !c.model }
      })(),
      // סיווגים נוספים (מצב רוח, קול וכו') לכל שורה, ושמות הקטגוריות
      tags: (() => {
        const at = allTags(); if (!at.size) return null
        return { classes: classesOf(), maleOnly: getSetting('voice_male_only', '0') === '1', rows: rows.map((r) => at.get(r.track_id) ?? null) }
      })(),
      // זרימה (התחלה/סוף, דעיכה, קצב, עוצמה) לכל שורה; שורה בלי = אפסים
      flow: (() => {
        const fm = flowMap(rows.map((r) => r.track_id))
        if (!fm.size) return null
        const fb = new Float32Array(rows.length * FLOW_DIMS)
        rows.forEach((r, ri) => { const f = fm.get(r.track_id); if (f) fb.set([f.start, f.end, f.fade, f.bpm, f.conf, f.energy, f.introRel, f.outroRel], ri * FLOW_DIMS) })
        return { dims: FLOW_DIMS, version: FLOW_VERSION, b64: Buffer.from(fb.buffer).toString('base64') }
      })(),
      space: (() => { const c = simCtx(); return c.center ? { center: Array.from(c.center, (v) => Math.round(v * 1e7) / 1e7), kc: c.kc, mean: c.stats.mean, std: c.stats.std, legacyStd: c.legacyStd } : null })(),
    }
    await fs.promises.mkdir(dir, { recursive: true })
    await fs.promises.writeFile(path.join(dir, 'vectors.bin'), buf)
    await fs.promises.writeFile(path.join(dir, 'acts.bin'), abuf)
    await fs.promises.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
    await fs.promises.writeFile(path.join(dir, 'README.txt'), EXPORT_README)
    return { count: rows.length, bytes: buf.length + abuf.length, dtype: manifest.dtype, fingerprintsComputed: computed, withoutFingerprint: rows.filter((r) => !r.fingerprint).length, maxCosineError: half ? maxErr : 0 }
  }

  /* ----------------- תור חכם ----------------- */
  const RADIO_KEYS: (keyof RadioOpts)[] = ['minScore', 'maxPerArtist', 'windowSize', 'clusterPenalty', 'actWeight', 'minZ', 'tasteWeight', 'skipPenalty', 'harmonyWeight', 'liveThr']
  const getRadioOpts = (): RadioOpts => {
    const o: any = {}
    for (const k of RADIO_KEYS) { const raw = getSetting('radio_' + k, ''); const v = Number(raw); if (raw !== '' && Number.isFinite(v)) o[k] = v }
    const mode = getSetting('radio_simMode', ''); if (mode) o.simMode = mode
    const lf = getSetting('radio_liveFilter', ''); if (lf) o.liveFilter = lf === '1'
    return normalizeRadioOpts(o)
  }
  const setRadioOpts = (p: Partial<RadioOpts>) => {
    const lim: Record<string, [number, number]> = { minScore: [0.5, 0.99], maxPerArtist: [1, 30], windowSize: [5, 100], clusterPenalty: [0, 0.2], actWeight: [0, 0.8], minZ: [0.5, 4], tasteWeight: [0, 2], skipPenalty: [0, 2], harmonyWeight: [0, 1.5], liveThr: [0.2, 0.95] }
    if (typeof p.liveFilter === 'boolean') setSetting('radio_liveFilter', p.liveFilter ? '1' : '0')
    for (const [k, v] of Object.entries(p)) if (k in lim) setSetting('radio_' + k, String(Math.max(lim[k][0], Math.min(lim[k][1], Number(v)))))
    if (p.simMode === 'legacy' || p.simMode === 'relative') setSetting('radio_simMode', p.simMode)
    return getRadioOpts()
  }
  /** לחלון ההגדרות ולמעבדה: כמה דומים שני שירים אקראיים בספרייה, ומה הסף בפועל */
  function radioStats() {
    const ix = loadIndex()
    if (!ix.ids.length) return null
    const c = simCtx(), o = getRadioOpts(), th = thresholdsFor(o, c.stats, c.legacyStd)
    return { mode: o.simMode, mean: c.stats.mean, std: c.stats.std, minScore: th.minScore, floor: th.relax.floor, n: ix.ids.length, skips: (db.prepare('SELECT COUNT(*) n FROM rec_skips').get() as any).n }
  }
  /** דילוג מהיר על שיר שהתור החכם הציע: נשמר כאות שלילי חלש (רק אם השיר באמת הוצע), 60 הימים האחרונים */
  function recordSkip(trackId: number) {
    if (!db.prepare('SELECT 1 FROM rec_picks WHERE track_id = ?').get(trackId)) return false
    db.prepare('INSERT INTO rec_skips (track_id, ts) VALUES (?, ?)').run(trackId, Date.now())
    db.prepare('DELETE FROM rec_skips WHERE ts < ?').run(Date.now() - 60 * 86400e3)
    return true
  }
  /* ----------------- סגנונות שהתגלו אוטומטית (אשכולות) ----------------- */
  let clusterCache: { ofTrack: Map<number, number>; cos: number[][] } | null = null
  let clustering = false
  const getClusters = () => {
    if (clusterCache) return clusterCache
    const raw = getSetting('cluster_cos', '')
    if (!raw) return null
    const ofTrack = new Map<number, number>()
    for (const r of db.prepare('SELECT track_id, cluster FROM track_cluster').iterate() as Iterable<{ track_id: number; cluster: number }>) ofTrack.set(r.track_id, r.cluster)
    return (clusterCache = { ofTrack, cos: JSON.parse(raw) })
  }
  async function computeClusters() {
    if (clustering) return null
    clustering = true
    try {
      const ix = await freshIndex()
      if (ix.ids.length < 200) return { error: 'צריך לפחות 200 שירים מנותחים' }
      const k = chooseK(ix.ids.length)
      const r = await kmeansSpherical(ix.vecs, EMB_DIMS, ix.ids.length, k, {}, () => new Promise<void>((res) => setImmediate(res)))
      const ins = db.prepare('INSERT INTO track_cluster (track_id, cluster) VALUES (?, ?)')
      db.transaction(() => { db.prepare('DELETE FROM track_cluster').run(); ix.ids.forEach((id, i) => ins.run(id, r.assign[i])) })()
      setSetting('cluster_cos', JSON.stringify(r.cos.map((row) => row.map((x) => Math.round(x * 1e4) / 1e4))))
      setSetting('cluster_n', String(ix.ids.length))
      clusterCache = null
      return { k, songs: ix.ids.length }
    } finally { clustering = false }
  }
  /** מחשב מחדש אם אין אשכולות, או אם מספר השירים המנותחים השתנה ביותר מ-10% */
  async function maybeClusters() {
    try {
      const n = (await freshIndex()).ids.length, was = Number(getSetting('cluster_n', '0'))
      if (n >= 200 && (!was || Math.abs(n - was) > was * 0.1)) await computeClusters()
    } catch { /* לא קריטי */ }
  }
  /** סיכום לתצוגה: לכל אשכול גודל, האמנים הבולטים והסגנונות הבולטים של דיסקוגס */
  function clusterSummary() {
    const c = getClusters(); if (!c) return { computed: false, clusters: [] as any[] }
    const byC = new Map<number, number[]>()
    for (const [id, cl] of c.ofTrack) (byC.get(cl) || byC.set(cl, []).get(cl)!).push(id)
    const names = styleLabels()
    const out = [...byC.entries()].map(([cl, ids]) => {
      const cnt = new Map<string, number>()
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500)
        for (const r of db.prepare(`SELECT a.name FROM tracks t JOIN artists a ON a.id = t.artist_id WHERE t.id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as any[]) cnt.set(r.name, (cnt.get(r.name) || 0) + 1)
      }
      const sample = ids.slice(0, 150), acc = new Float32Array(400); let m = 0
      for (const id of sample) { const row = db.prepare('SELECT activations FROM track_analysis WHERE track_id = ?').get(id); if (row?.activations) { const a = bytesToF32(new Uint8Array(row.activations.buffer, row.activations.byteOffset, row.activations.byteLength)); for (let d = 0; d < 400; d++) acc[d] += a[d]; m++ } }
      const top = [...acc].map((v, d) => ({ name: names[d] || String(d), v: v / Math.max(1, m) })).sort((a, b) => b.v - a.v).slice(0, 3).map((x) => x.name.split('---').pop())
      return { id: cl, size: ids.length, artists: [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, k]) => `${n} (${k})`), styles: top }
    }).sort((a, b) => b.size - a.size)
    return { computed: true, clusters: out }
  }

  /* ----------------- קבוצות סגנון (בהגדרת המשתמש) ----------------- */
  let groupCache: { key: string; ix: any; groupOf: Int16Array; names: string[] } | null = null
  const getStyles = () => {
    const rows = db.prepare('SELECT s.artist_id AS id, s.grp, a.name FROM artist_style s JOIN artists a ON a.id = s.artist_id ORDER BY a.name COLLATE NOCASE').all() as any[]
    const groups = new Map<string, { name: string; artists: { id: number; name: string }[] }>()
    for (const r of rows) { const g: { name: string; artists: { id: number; name: string }[] } = groups.get(r.grp) || { name: r.grp, artists: [] }; g.artists.push({ id: r.id, name: r.name }); groups.set(r.grp, g) }
    return [...groups.values()]
  }
  const setArtistStyle = (artistId: number, name: string | null) => {
    const n = (name || '').trim()
    if (!n) db.prepare('DELETE FROM artist_style WHERE artist_id = ?').run(artistId)
    else db.prepare('INSERT INTO artist_style (artist_id, grp) VALUES (?, ?) ON CONFLICT(artist_id) DO UPDATE SET grp = excluded.grp').run(artistId, n)
    groupCache = null
    return getStyles()
  }
  const styleOfArtist = (artistId: number) => (db.prepare('SELECT grp FROM artist_style WHERE artist_id = ?').get(artistId) as any)?.grp ?? null
  /** שירים עברו בין אמנים (מיזוג, העברת שיר, ריענון): קבוצות הסגנון לפי אמן מחושבות מחדש בפעם הבאה */
  const artistsChanged = () => { groupCache = null }
  /** מיזוג אמנים: "פחות אהוב" וקבוצת הסגנון של האמן שמתמזג עוברים ליעד (אם ליעד אין משלו). נקרא בתוך הטרנזקציה של המיזוג */
  function mergeArtistPrefs(targetId: number, sourceId: number) {
    if (targetId === sourceId) return
    if (isDisliked('artist', sourceId) && !isDisliked('artist', targetId)) setMark('da', targetId, true)
    const sg = styleOfArtist(sourceId)
    if (sg && !styleOfArtist(targetId)) db.prepare('INSERT INTO artist_style (artist_id, grp) VALUES (?, ?)').run(targetId, sg)
    forgetArtist(sourceId)
  }
  /** אמן שנמחק: מוחקים את ההעדפות שלו כדי שלא יישארו שורות יתומות */
  function forgetArtist(artistId: number) {
    db.prepare("DELETE FROM rec_dislikes WHERE kind = 'artist' AND id = ?").run(artistId)
    db.prepare("DELETE FROM rec_mark_state WHERE kind = 'da' AND id = ?").run(artistId)
    db.prepare('DELETE FROM artist_style WHERE artist_id = ?').run(artistId)
    groupCache = null
  }
  /** סימון "מחרוזת/מיקס" (יוצא מהתור החכם) לפי הכללים הנוכחיים: מתעדכן לכל השירים שכבר נותחו, אם הכלל השתנה */
  function refreshMixFlags() {
    const upd = db.prepare('UPDATE track_analysis SET exclude_radio = ? WHERE track_id = ?')
    let changed = 0
    db.transaction(() => {
      for (const r of db.prepare('SELECT a.track_id, a.exclude_radio, t.title FROM track_analysis a JOIN tracks t ON t.id = a.track_id').all() as any[]) {
        const x = looksLikeMix(r.title || '') ? 1 : 0
        if (x !== (r.exclude_radio ? 1 : 0)) { upd.run(x, r.track_id); changed++ }
      }
    })()
    if (changed) invalidateIndex()
    return changed
  }
  /** קבוצה לכל שיר באינדקס: מסומנים לפי האמן, והשאר לפי הקרבה למרכזי הקבוצות */
  function groupsFor(ix: { ids: number[]; vecs: Float32Array }) {
    const cnt = (db.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(rowid), 0) AS m FROM artist_style').get() as any)
    const key = `${cnt.c}|${cnt.m}|${ix.ids.length}`
    if (groupCache && groupCache.ix === ix && groupCache.key === key) return groupCache
    const names = [...new Set((db.prepare('SELECT grp FROM artist_style').all() as any[]).map((r) => r.grp))]
    const labeled = new Int16Array(ix.ids.length).fill(-1)
    if (names.length) {
      const gi = new Map(names.map((n, i) => [n, i]))
      const byTrack = new Map<number, number>()
      for (let i = 0; i < ix.ids.length; i += 500) {
        const chunk = ix.ids.slice(i, i + 500)
        for (const r of db.prepare(`SELECT t.id, s.grp FROM tracks t JOIN artist_style s ON s.artist_id = t.artist_id WHERE t.id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as any[]) byTrack.set(r.id, gi.get(r.grp)!)
      }
      ix.ids.forEach((id, i) => { const g = byTrack.get(id); if (g !== undefined) labeled[i] = g })
    }
    const groupOf = names.length ? assignGroups(ix.vecs, EMB_DIMS, ix.ids.length, labeled, names.length) : new Int16Array(ix.ids.length).fill(-1)
    groupCache = { key, ix, groupOf, names }
    return groupCache
  }

  /** לכל שיר שהתור החכם הציע: כמה הווקטור וכמה הסגנונות העלו אותו מעל המועמד הטיפוסי במאגר (ללמידת המשקל ממשוב) */
  function recordPicks(ix: ReturnType<typeof loadIndex>, seedIdx: number[], poolIdx: number[], picked: number[], w: number) {
    if (!picked.length || w <= 0 || !ix.k) return
    const D = EMB_DIMS, A = ACT_DIMS_N
    const qe = new Float32Array(D), qa = new Float32Array(A)
    for (const si of seedIdx) { const v = ix.vecs.subarray(si * D, (si + 1) * D); for (let d = 0; d < D; d++) qe[d] += v[d]; if (ix.hasAct[si]) { const a = ix.ac.subarray(si * A, (si + 1) * A); for (let d = 0; d < A; d++) qa[d] += a[d] } }
    const nrm = (x: Float32Array) => { let t = 0; for (let d = 0; d < x.length; d++) t += x[d] * x[d]; t = Math.sqrt(t) || 1; for (let d = 0; d < x.length; d++) x[d] /= t }
    nrm(qe); nrm(qa)
    const se = (i: number) => dot(qe, ix.vecs.subarray(i * D, (i + 1) * D)), sa = (i: number) => (ix.hasAct[i] ? dot(qa, ix.ac.subarray(i * A, (i + 1) * A)) : 0)
    let me = 0, ma = 0
    for (const i of poolIdx) { me += se(i); ma += sa(i) }
    me /= poolIdx.length; ma /= poolIdx.length
    const ins = db.prepare('INSERT INTO rec_picks (track_id, vec_dev, act_dev, ts) VALUES (?, ?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET vec_dev = excluded.vec_dev, act_dev = excluded.act_dev, ts = excluded.ts')
    const now = Date.now()
    db.transaction(() => {
      for (const i of picked) ins.run(ix.ids[i], (1 - w) * (se(i) - me), ix.hasAct[i] ? w * ix.k * (sa(i) - ma) : 0, now)
      db.prepare('DELETE FROM rec_picks WHERE ts < COALESCE((SELECT ts FROM rec_picks ORDER BY ts DESC LIMIT 1 OFFSET 3000), 0)').run()
    })()
  }

  /**
   * שירים להמשך התור לפי דמיון לשירי המקור. מחזיר [] אם אף שיר מקור לא נותח (הקורא חוזר לשיטה הישנה).
   * seedIds = כל מה שהושמע בתור הזה, מהישן לחדש (עד 60 שירים מנותחים): הציון משלב את 5 האחרונים עם הפרופיל של כל התור (ראו scoreBySession).
   * anchors = שירי ההתחלה של הרדיו (לא דועכים). historyIds = לחלון האמנים. excludeIds = כל מה שבתור או הושמע לאחרונה (לא יחזור, גם לא כעותק או באותו שם)
   */
  function radio(seedIds: number[], historyIds: number[], excludeIds: number[], count: number, ropts?: { anchors?: number[] }) {
    const ix = loadIndex()
    const idxOf = new Map<number, number>(ix.ids.map((id, i) => [id, i]))
    // שירים שלא נותחו מדולגים; שיר שהושמע פעמיים נספר במקום האחרון שלו
    const seen = new Set<number>(), sess: number[] = []
    for (let k = seedIds.length - 1; k >= 0 && sess.length < SESSION_MAX; k--) { const id = seedIds[k]; if (idxOf.has(id) && !seen.has(id)) { seen.add(id); sess.unshift(id) } }
    if (!sess.length) return { tracks: [], seeds: [], reason: 'noSeed' }
    const sessIdx = sess.map((id) => idxOf.get(id)!)
    const usable = sess.slice(-RECENT_SEEDS)
    const seedIdx = sessIdx.slice(-RECENT_SEEDS)
    seedIds = usable
    const anchors = new Set<number>((ropts?.anchors || []).map((id) => idxOf.get(id)).filter((i): i is number => i !== undefined))
    const opts = getRadioOpts(), w0 = getWeights()
    const ctx = simCtx(), space = ctx.space
    const th = thresholdsFor(opts, ctx.stats, ctx.legacyStd), ps = th.penaltyScale
    const w = { sameArtist: w0.sameArtist * ps, dislikeTrack: w0.dislikeTrack * ps, dislikeArtist: w0.dislikeArtist * ps }

    const skip = new Set<number>([...excludeIds, ...historyIds])
    // הופעות: לא מציעים, אלא אם אחד משירי המקור האחרונים הוא הופעה
    const lc = opts.liveFilter ? liveBase(ix) : null
    const liveBlock = !!lc && !seedIdx.some((i) => liveAt(lc, i, opts.liveThr))
    // סינון לפי קול (אם בחרת "רק קול גברי" ויש סיווג קול)
    const fem = getSetting('voice_male_only', '0') === '1' ? femaleVoiceIds() : null
    const raw = scoreBySession(space, sessIdx, anchors, ctx.stats, (i) => !!ix.excl[i] || skip.has(ix.ids[i]) || (liveBlock && liveAt(lc!, i, opts.liveThr)) || (!!fem && fem.has(ix.ids[i])))
    raw.sort((a, b) => b.s - a.s)

    // פרטי השירים (אמן, שם) למועמדים ולמה שכבר בתור
    const info = new Map<number, { a: number | null; key: string }>()
    const ask = (ids: number[]) => {
      const need = [...new Set(ids)].filter((id) => !info.has(id))
      for (let i = 0; i < need.length; i += 500) {
        const chunk = need.slice(i, i + 500)
        for (const r of db.prepare(`SELECT t.id, t.artist_id, t.title, a.name AS an FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id WHERE t.id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as any[]) info.set(r.id, { a: r.artist_id, key: songKey(r.title, r.an) })
      }
    }
    ask([...raw.slice(0, 800).map((t) => ix.ids[t.i]), ...historyIds, ...seedIds, ...excludeIds])
    // אותו שיר בשם (קובץ אחר) כמו משהו שכבר בתור / הושמע: לא יחזור
    const usedKeys = new Set<string>([...excludeIds, ...historyIds, ...sess].map((id) => info.get(id)?.key).filter((k): k is string => !!k))
    usedKeys.delete('')
    // עותקים (וקטור זהה) של השירים האחרונים בתור
    const recentInIx = [...excludeIds, ...historyIds].map((id) => idxOf.get(id)).filter((i): i is number => i !== undefined)
    const top = dropCopies(space, raw.slice(0, 800).filter((t) => { const k = info.get(ix.ids[t.i])?.key; return !k || !usedKeys.has(k) }).map((t) => ({ idx: t.i, s: t.s })), recentInIx).slice(0, 600)
    const artistOf = (id: number) => info.get(id)?.a ?? null
    const disT = new Set<number>(), disA = new Set<number>()
    for (const r of db.prepare('SELECT kind, id FROM rec_dislikes').all() as any[]) (r.kind === 'track' ? disT : disA).add(r.id)
    const seedArtists = new Set(seedIds.map((id) => artistOf(id)).filter((a) => a != null))
    // סגנון המקור (אשכול רוב) וקנס על מעבר לסגנון רחוק
    const cl = getClusters()
    let seedCl = -1
    if (cl) { const cnt = new Map<number, number>(); for (const id of seedIds) { const c = cl.ofTrack.get(id); if (c !== undefined) cnt.set(c, (cnt.get(c) || 0) + 1) } let m = 0; for (const [c, n] of cnt) if (n > m) { m = n; seedCl = c } }

    const cands = top.map(({ idx: i, s }) => {
      const id = ix.ids[i], a = artistOf(id)
      const cp = cl && seedCl >= 0 ? clusterPenalty(cl.cos, seedCl, cl.ofTrack.get(id) ?? -1, opts.clusterPenalty * ps) : 0
      const score = s - cp - (a != null && seedArtists.has(a) ? w.sameArtist : 0) - (disT.has(id) ? w.dislikeTrack : 0) - (a != null && disA.has(a) ? w.dislikeArtist : 0)
      return { idx: i, artistId: a, score }
    })
    // טעם אישי ודילוגים (במצב היחסי בלבד, כדי שהמצב הישן יישאר בדיוק כמו קודם)
    let taste = false
    if (th.relative) {
      const likeIdx: number[] = [], disIdx: number[] = []
      for (const r of db.prepare('SELECT track_id FROM rec_likes').all() as any[]) { const i = idxOf.get(r.track_id); if (i !== undefined) likeIdx.push(i) }
      for (const id of disT) { const i = idxOf.get(id); if (i !== undefined) disIdx.push(i) }
      // למידה מההאזנה עצמה: שירים ששמעת עד הסוף כמה פעמים = כמו לייק חלש; שירים שדילגת עליהם שוב ושוב ולא שמעת אף פעם = ההפך
      const inLike = new Set(likeIdx)
      for (const r of db.prepare('SELECT track_id FROM play_stats WHERE full_plays >= 2 AND full_plays > quick_skips ORDER BY last_played DESC LIMIT 200').all() as any[]) { const i = idxOf.get(r.track_id); if (i !== undefined && !inLike.has(i)) likeIdx.push(i) }
      for (const r of db.prepare('SELECT track_id FROM play_stats WHERE quick_skips >= 3 AND full_plays = 0 LIMIT 200').all() as any[]) { const i = idxOf.get(r.track_id); if (i !== undefined && !inLike.has(i)) disIdx.push(i) }
      const skipCnt = new Map<number, number>()
      for (const r of db.prepare('SELECT track_id, COUNT(*) n FROM rec_skips GROUP BY track_id').all() as any[]) skipCnt.set(r.track_id, r.n)
      taste = personalize(cands, space, likeIdx, disIdx, (i) => skipCnt.get(ix.ids[i]) || 0, opts, th.unit).taste
      harmonize(cands, seedIdx, ix.harm, ix.hasHarm, opts, th.unit)
      // קצב: קרוב לקצב של השירים האחרונים
      const rf = flowMap([...cands.map((c) => ix.ids[c.idx]), ...seedIdx.slice(-3).map((i) => ix.ids[i])])
      rhythmize(cands, seedIdx.slice(-3).map((i) => rf.get(ix.ids[i]) ?? null), (i) => rf.get(ix.ids[i]) ?? null, th.unit)
    }
    const hist = historyIds.map((id) => artistOf(id))
    const keyOf = (i: number) => info.get(ix.ids[i])?.key || null
    const { picked, minUsed, mode } = buildRadioAdaptive(space, seedIdx, cands, hist, count, { ...opts, minScore: th.minScore }, Math.random, groupsFor(ix).groupOf, th.relax, keyOf)
    recordPicks(ix, seedIdx, top.map((t) => t.idx), picked, getActWeight())
    // סידור לפי חלקות המעברים (קצב ועוצמה), החל מהשיר האחרון בתור
    const fm = flowMap([...picked.map((i) => ix.ids[i]), seedIds[seedIds.length - 1]])
    const ordered = orderByFlow(picked, fm.get(seedIds[seedIds.length - 1]) ?? null, (i) => fm.get(ix.ids[i]) ?? null)
    return { tracks: ordered.map((i) => trackRow(ix.ids[i])).filter(Boolean), seeds: usable, reason: picked.length ? '' : 'noMatch', mode, minUsed: Number.isFinite(minUsed) ? minUsed : null, taste }
  }

  function neighbors(trackId: number, k = 5) {
    const ix = loadIndex()
    const qi = ix.ids.indexOf(trackId)
    if (qi < 0) return { error: 'השיר הזה עוד לא נותח' }
    const space = simIndex()
    const qe = ix.vecs.subarray(qi * EMB_DIMS, (qi + 1) * EMB_DIMS)
    const scored: { i: number; s: number; dup: boolean }[] = []
    for (let i = 0; i < ix.ids.length; i++) { if (i !== qi) scored.push({ i, s: space.pair(qi, i), dup: dot(qe, ix.vecs.subarray(i * EMB_DIMS, (i + 1) * EMB_DIMS)) >= DUP }) }
    scored.sort((a, b) => b.s - a.s)

    // מאגר מועמדים לפי דמיון גולמי, ואז מחילים קנסות ומדרגים מחדש: אותו אמן יורד, "פחות אהוב" יורד
    const w = getWeights()
    const qTrack = trackRow(trackId)
    const info = db.prepare('SELECT artist_id FROM tracks WHERE id = ?')
    const cx = simCtx(), cl = getClusters(), qCl = cl?.ofTrack.get(trackId) ?? -1, cPen = getRadioOpts().clusterPenalty * thresholdsFor(getRadioOpts(), cx.stats, cx.legacyStd).penaltyScale
    const head = scored.slice(0, 150)
    const duplicateCount = head.filter((x) => x.dup).length // עותקים זהים של אותו שיר בספרייה: לא מוצגים כהתאמה
    const pool = head.filter((x) => !x.dup).map(({ i, s }) => {
      const id = ix.ids[i]
      const artistId = info.get(id)?.artist_id ?? null
      const sameArtist = artistId != null && artistId === qTrack?.artist_id
      const dTrack = isDisliked('track', id), dArtist = isDisliked('artist', artistId)
      const cp = cl && qCl >= 0 ? clusterPenalty(cl.cos, qCl, cl.ofTrack.get(id) ?? -1, cPen) : 0
      const final = s - cp - (sameArtist ? w.sameArtist : 0) - (dTrack ? w.dislikeTrack : 0) - (dArtist ? w.dislikeArtist : 0)
      return { i, s, final, sameArtist, dTrack, dArtist }
    }).sort((a, b) => b.final - a.final).slice(0, k)

    const qStyles = topStyles(trackId, 5)
    const qSet = new Set(qStyles.map((x) => x.name))
    return {
      query: { track: qTrack, styles: qStyles.slice(0, 3), cluster: qCl },
      analyzedCount: ix.ids.length, weights: w, duplicateCount, actWeight: getActWeight(),
      neighbors: pool.map((c) => {
        const id = ix.ids[c.i], st = topStyles(id, 5)
        return {
          track: trackRow(id), score: Math.round(c.final * 1000) / 1000, rawScore: Math.round(c.s * 1000) / 1000,
          cluster: cl?.ofTrack.get(id) ?? -1, sameArtist: c.sameArtist, dislikedTrack: c.dTrack, dislikedArtist: c.dArtist,
          styles: st.slice(0, 3), shared: st.filter((x) => qSet.has(x.name)).map((x) => x.name), excludedFromRadio: !!ix.excl[c.i],
        }
      }),
    }
  }

  /** אבחון: רשימות שכנים לאותו שיר לפי כל אות בנפרד ולפי השילוב, כדי להבין מה גורם להתאמות שגויות.
   *  וקטור = קוסינוס על הווקטור; סגנונות = קוסינוס על 400 הפעילויות אחרי הכנה (שורש, מרכוז); משולב = מה שבשימוש לפי המשקל שנבחר; מלא = אחרי קנסות. */
  function diagnose(trackId: number, k = 10) {
    const ix = loadIndex(), n = ix.ids.length
    const qi = ix.ids.indexOf(trackId)
    if (qi < 0) return { error: 'השיר הזה עוד לא נותח' }
    const D = EMB_DIMS, A = ACT_DIMS_N
    const space = simIndex()
    const qv = ix.vecs.subarray(qi * D, (qi + 1) * D), qa = ix.ac.subarray(qi * A, (qi + 1) * A)
    const vec = new Float32Array(n), act = new Float32Array(n), mix = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      vec[i] = dot(qv, ix.vecs.subarray(i * D, (i + 1) * D))
      act[i] = ix.hasAct[i] && ix.hasAct[qi] ? dot(qa, ix.ac.subarray(i * A, (i + 1) * A)) : -1
      mix[i] = space.pair(qi, i)
    }
    const cl = getClusters(), qCl = cl?.ofTrack.get(trackId) ?? -1
    const qTrack = trackRow(trackId)
    const r3 = (x: number) => Math.round(x * 1000) / 1000
    const item = (i: number, extra: any = {}) => {
      const id = ix.ids[i], t = trackRow(id), c = cl?.ofTrack.get(id) ?? -1
      return { track: t, cluster: c, sameCluster: qCl >= 0 && c === qCl, sameArtist: t?.artist_id != null && t.artist_id === qTrack?.artist_id, vec: r3(vec[i]), acts: act[i] < -0.5 ? null : r3(act[i]), mix: r3(mix[i]), ...extra }
    }
    const top = (arr: Float32Array) => {
      const idx: number[] = []
      for (let i = 0; i < n; i++) if (i !== qi && vec[i] < DUP) idx.push(i) // עותקים זהים מוסתרים
      idx.sort((a, b) => arr[b] - arr[a])
      return idx.slice(0, k).map((i) => item(i))
    }
    const full = (neighbors(trackId, k) as any).neighbors?.map((x: any) => item(ix.ids.indexOf(x.track.id), { final: x.score })) || []
    return { query: { track: qTrack, cluster: qCl }, analyzedCount: n, actWeight: getActWeight(), calibration: r3(ix.k), lists: { vec: top(vec), acts: ix.hasAct[qi] ? top(act) : [], mix: top(mix), full } }
  }
  /** חיפוש בין שירים שנותחו (ריק = 10 אקראיים) */
  function findAnalyzed(query: string) {
    const q = `%${(query || '').trim()}%`
    const base = `SELECT t.*, ar.name AS artist_name FROM tracks t JOIN track_analysis a ON a.track_id = t.id AND a.status = 'done' LEFT JOIN artists ar ON ar.id = t.artist_id`
    return q === '%%' ? db.prepare(`${base} ORDER BY RANDOM() LIMIT 10`).all()
      : db.prepare(`${base} WHERE t.title LIKE ? OR ar.name LIKE ? LIMIT 30`).all(q, q)
  }

  const emit = () => send('rec-progress', progress())

  function startChild(modelPath: string): Promise<void> {
    if (ready && child) return ready
    child = utilityProcess.fork(path.join(__dirname, 'scan-worker.js'), [], { serviceName: 'kauto-scan' })
    try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* לא קריטי */ }
    child.on('exit', () => { child = null; ready = null })
    ready = new Promise<void>((resolve, reject) => {
      const onMsg = (m: any) => {
        if (m.type === 'ready') { child?.off('message', onMsg); setSetting('heads_meta', JSON.stringify({ heads: m.heads || [], errors: m.headErrors || [] })); resolve() }
        else if (m.type === 'init-error') { child?.off('message', onMsg); reject(new Error(m.error)) }
      }
      child!.on('message', onMsg)
      child!.postMessage({ type: 'init', modelPath, ffmpegPath: ffmpegBin(), threads: 1, headsDir: path.join(path.dirname(modelPath), 'heads') })
    })
    return ready
  }

  function runJob(job: any): Promise<any> {
    return new Promise((resolve) => {
      const cleanup = () => { child?.off('message', onMsg); child?.off('exit', onExit) }
      const onMsg = (m: any) => { if (m.type === 'result' && m.trackId === job.trackId) { cleanup(); resolve(m) } }
      const onExit = () => { cleanup(); resolve({ type: 'result', trackId: job.trackId, status: 'error', error: 'תהליך הסריקה נעצר באמצע' }) }
      child!.on('message', onMsg); child!.on('exit', onExit)
      child!.postMessage({ type: 'job', ...job })
    })
  }

  const upsert = db.prepare(`
    INSERT INTO track_analysis (track_id, status, algo_version, vector, activations, patches, duration_sec, decode_ms, infer_ms, fingerprint, exclude_radio, error, analyzed_at)
    VALUES (@track_id, @status, @algo_version, @vector, @activations, @patches, @duration_sec, @decode_ms, @infer_ms, @fingerprint, @exclude_radio, @error, @analyzed_at)
    ON CONFLICT(track_id) DO UPDATE SET status=excluded.status, algo_version=excluded.algo_version, vector=excluded.vector, activations=excluded.activations,
      patches=excluded.patches, duration_sec=excluded.duration_sec, decode_ms=excluded.decode_ms, infer_ms=excluded.infer_ms, fingerprint=excluded.fingerprint,
      exclude_radio=excluded.exclude_radio, error=excluded.error, analyzed_at=excluded.analyzed_at`)

  const upsertHarm = db.prepare('INSERT INTO track_harmony (track_id, version, profile) VALUES (?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET version = excluded.version, profile = excluded.profile')
  function saveHarmony(trackId: number, h: Float32Array | null | undefined) {
    upsertHarm.run(trackId, HARMONY_VERSION, h && h.length === HARM_DIMS ? Buffer.from(f32ToBytes(h)) : null)
  }
  const upsertLive = db.prepare('INSERT INTO track_live (track_id, version, feats) VALUES (?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET version = excluded.version, feats = excluded.feats')
  const upsertFlow = db.prepare('INSERT INTO track_flow (track_id, version, feats) VALUES (?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET version = excluded.version, feats = excluded.feats')
  function saveFlow(trackId: number, f: Float32Array | null | undefined) {
    upsertFlow.run(trackId, FLOW_VERSION, f && f.length === FLOW_DIMS ? Buffer.from(f32ToBytes(f)) : null)
  }
  function saveLive(trackId: number, f: Float32Array | null | undefined) {
    upsertLive.run(trackId, LIVE_VERSION, f && f.length === LIVE_DIMS ? Buffer.from(f32ToBytes(f)) : null)
  }
  function save(t: any, r: any) {
    if (r.status === 'extras') { if (r.harmony !== undefined) saveHarmony(t.id, r.harmony); if (r.live !== undefined) saveLive(t.id, r.live); if (r.flow !== undefined) saveFlow(t.id, r.flow); return } // השלמה לשיר שכבר נותח
    if (r.harmony !== undefined) saveHarmony(t.id, r.harmony)
    if (r.live !== undefined) saveLive(t.id, r.live)
    if (r.flow !== undefined) saveFlow(t.id, r.flow)
    if (r.tags) db.prepare('INSERT INTO track_tags (track_id, sig, data) VALUES (?, ?, ?) ON CONFLICT(track_id) DO UPDATE SET sig = excluded.sig, data = excluded.data').run(t.id, Object.keys(r.tags).sort().join(','), JSON.stringify(r.tags))
    const done = r.status === 'done'
    upsert.run({
      track_id: t.id, status: r.status, algo_version: ALGO_VERSION,
      vector: done ? Buffer.from(f32ToBytes(r.vector)) : null,
      activations: done ? Buffer.from(f32ToBytes(r.activations)) : null,
      patches: r.patches ?? null, duration_sec: r.durationSec ?? t.duration ?? null,
      decode_ms: r.decodeMs ?? null, infer_ms: r.inferMs ?? null, fingerprint: r.fingerprint ?? null,
      exclude_radio: looksLikeMix(t.title) ? 1 : 0, error: r.error ?? null, analyzed_at: Date.now(),
    })
  }

  /** מתחיל סריקה של שירים שעוד לא נותחו (או שנותחו בגרסת אלגוריתם אחרת). limit=0 => כולם */
  async function start(limit: number) {
    if (running) return progress()
    const model = findModel()
    if (!model) { stats.message = 'קובץ המודל לא נמצא. שים את effnet.onnx בתיקיית models ליד הפרויקט.'; emit(); return progress() }

    const rows: any[] = db.prepare(`
      SELECT t.id, t.title, t.file_path, t.duration FROM tracks t
      LEFT JOIN track_analysis a ON a.track_id = t.id
      WHERE a.track_id IS NULL OR a.status = 'error' OR (a.status = 'done' AND a.algo_version NOT IN (${USABLE_IN}))
      ORDER BY RANDOM() ${limit > 0 ? 'LIMIT ' + Math.floor(limit) : ''}`).all(...USABLE_ALGOS)
    // שדרוג הניתוח (גרסה קודמת -> בחירת קטעים חכמה): רק אם ביקשת, ואחרי השירים החדשים
    // וגם שירים בלי הסיווגים הנוספים (אם הוספת קבצי סיווג)
    if (limit === 0 && getSetting('algo_upgrade', '0') === '1') {
      const sig = headsSig()
      rows.push(...db.prepare(`SELECT t.id, t.title, t.file_path, t.duration FROM tracks t JOIN track_analysis a ON a.track_id = t.id LEFT JOIN track_tags g ON g.track_id = t.id
        WHERE a.status = 'done' AND a.algo_version IN (${USABLE_IN}) AND (a.algo_version != ? OR (? != '' AND (g.track_id IS NULL OR g.sig != ?))) ORDER BY RANDOM()`).all(...USABLE_ALGOS, ALGO_VERSION, sig, sig) as any[])
    }
    // השלמות לשירים שכבר נותחו (באותה גרסה): פרופיל הרמוני, ומאפייני הופעה אם בחרת "בדיקת הופעות". רק פענוח, בלי המודל, ובסוף התור
    const liveScan = getSetting('live_scan', '0') === '1'
    const harmRows: any[] = limit > 0 ? [] : db.prepare(`
      SELECT t.id, t.title, t.file_path, t.duration,
        (h.track_id IS NULL OR h.version != ?) AS needHarm,
        (? = 1 AND (l.track_id IS NULL OR l.version != ?)) AS needLive,
        (f.track_id IS NULL OR f.version != ?) AS needFlow
      FROM tracks t
      JOIN track_analysis a ON a.track_id = t.id AND a.status = 'done' AND a.algo_version IN (${USABLE_IN})
      LEFT JOIN track_harmony h ON h.track_id = t.id
      LEFT JOIN track_live l ON l.track_id = t.id
      LEFT JOIN track_flow f ON f.track_id = t.id
      WHERE (h.track_id IS NULL OR h.version != ?) OR (? = 1 AND (l.track_id IS NULL OR l.version != ?)) OR (f.track_id IS NULL OR f.version != ?)
      ORDER BY RANDOM()`).all(HARMONY_VERSION, liveScan ? 1 : 0, LIVE_VERSION, FLOW_VERSION, ...USABLE_ALGOS, HARMONY_VERSION, liveScan ? 1 : 0, LIVE_VERSION, FLOW_VERSION)
    for (const r of harmRows) r.extras = { harmony: !!r.needHarm, live: !!r.needLive, flow: !!r.needFlow }
    rows.push(...harmRows)
    if (!fs.existsSync(ffmpegBin())) {
      stats.message = 'ffmpeg.exe לא נמצא. הרץ בתיקיית הפרויקט: node node_modules\\ffmpeg-static\\install.js'
      emit(); return progress()
    }
    stats = { done: 0, skipped: 0, errors: 0, total: rows.length, startedAt: Date.now(), current: null, message: null }
    running = true; stopRequested = false; emit()

    ;(async () => {
      try {
        await startChild(model)
        const limitSec = maxSeconds()
        for (const t of rows) {
          if (stopRequested) break
          stats.current = (t.extras ? (t.extras.harmony ? 'השלמת הרמוניה: ' : t.extras.live ? 'בדיקת הופעה: ' : 'קצב ומעברים: ') : '') + t.title
          let r: any
          if (t.extras) {
            r = await runJob({ trackId: t.id, filePath: t.file_path, limitSec, rejectLonger: true, hintSec: t.duration || 0, patches: DEFAULT_PATCHES, extras: t.extras })
            if (r.status === 'error' && /ENOENT|EACCES|נעצר באמצע/.test(r.error || '')) { stats.message = 'הסריקה נעצרה: ' + r.error; break }
            if (r.status === 'extras') { save(t, r); stats.done++; invalidateIndex() }
            else { if (t.extras.harmony) saveHarmony(t.id, null); if (t.extras.live) saveLive(t.id, null); if (t.extras.flow) saveFlow(t.id, null); stats.skipped++ } // שגיאה/ארוך: מסמנים כדי לא לנסות שוב בכל סריקה
            emit(); continue
          }
          if (isTooLong(t.duration, limitSec)) r = { status: 'skipped_long', durationSec: t.duration } // תגית אומרת שארוך: לא מפענחים בכלל
          else {
            // קובץ זהה (אותה טביעת אצבע) שכבר נותח, למשל עותק בתיקייה אחרת: מעתיקים את הניתוח במקום לפענח שוב
            let fp: string | null = null
            try { fp = await fingerprintFile(t.file_path) } catch { /* הקובץ חסר: ייכשל בפענוח ויירשם כשגיאה */ }
            const same = fp && db.prepare("SELECT * FROM track_analysis WHERE fingerprint = ? AND status = 'done' AND algo_version = ? AND track_id != ? LIMIT 1").get(fp, ALGO_VERSION, t.id)
            if (same) {
              r = { status: 'done', vector: bytesToF32(new Uint8Array(same.vector.buffer, same.vector.byteOffset, same.vector.byteLength)), activations: bytesToF32(new Uint8Array(same.activations.buffer, same.activations.byteOffset, same.activations.byteLength)), patches: same.patches, durationSec: same.duration_sec, decodeMs: 0, inferMs: 0 }
              const sh = db.prepare('SELECT profile FROM track_harmony WHERE track_id = ? AND version = ?').get(same.track_id, HARMONY_VERSION) as any
              if (sh?.profile) r.harmony = bytesToF32(new Uint8Array(sh.profile.buffer, sh.profile.byteOffset, sh.profile.byteLength))
              const sl = db.prepare('SELECT feats FROM track_live WHERE track_id = ? AND version = ?').get(same.track_id, LIVE_VERSION) as any
              if (sl?.feats) r.live = bytesToF32(new Uint8Array(sl.feats.buffer, sl.feats.byteOffset, sl.feats.byteLength))
            } else {
              r = await runJob({ trackId: t.id, filePath: t.file_path, limitSec, rejectLonger: true, hintSec: t.duration || 0, patches: DEFAULT_PATCHES })
            }
            if (fp) r.fingerprint = fp
          }
          if (r.status === 'error' && /ENOENT|EACCES|נעצר באמצע/.test(r.error || '')) {
            stats.message = 'הסריקה נעצרה: ' + r.error; break // בעיית תשתית, לא בעיה בשיר - לא מסמנים אותו כשגיאה
          }
          save(t, r); if (r.status === 'done') invalidateIndex()
          if (r.status === 'done') stats.done++; else if (r.status === 'skipped_long' || r.status === 'skipped_short') stats.skipped++; else stats.errors++
          emit()
        }
      } catch (e: any) {
        stats.message = 'שגיאה בהפעלת הסריקה: ' + String(e?.message || e)
      } finally {
        running = false; stats.current = null; if (index && indexDirty) { indexLoadedAt = 0; scheduleRebuild(0) } emit()
        void maybeClusters() // סגנונות שהתגלו: מחשבים מחדש אחרי סריקה אם מספר השירים המנותחים השתנה
      }
    })()
    return progress()
  }

  /** "סרוק בכל זאת" לשיר בודד שדולג בגלל אורך */
  async function scanOne(trackId: number) {
    const model = findModel(); if (!model) return { ok: false, error: 'המודל לא נמצא' }
    const t = db.prepare('SELECT id, title, file_path, duration FROM tracks WHERE id = ?').get(trackId)
    if (!t) return { ok: false, error: 'שיר לא נמצא' }
    await startChild(model)
    const r = await runJob({ trackId: t.id, filePath: t.file_path, limitSec: 3600, rejectLonger: false, hintSec: t.duration || 0, patches: DEFAULT_PATCHES })
    try { r.fingerprint = await fingerprintFile(t.file_path) } catch { /* ignore */ }
    save(t, r); invalidateIndex()
    return { ok: r.status === 'done', error: r.error }
  }

  function summary() {
    const c = (s: string) => db.prepare('SELECT COUNT(*) n FROM track_analysis WHERE status = ?').get(s).n
    const withModel = !!findModel()
    return {
      modelFound: withModel, algoVersion: ALGO_VERSION, maxSeconds: maxSeconds(),
      totalTracks: db.prepare('SELECT COUNT(*) n FROM tracks').get().n,
      done: c('done'), skippedLong: c('skipped_long'), skippedShort: c('skipped_short'), errors: c('error'),
      pending: {
        fresh: db.prepare('SELECT COUNT(*) n FROM tracks t LEFT JOIN track_analysis a ON a.track_id = t.id WHERE a.track_id IS NULL').get().n,
        errors: c('error'),
        outdated: db.prepare(`SELECT COUNT(*) n FROM track_analysis WHERE status = 'done' AND algo_version NOT IN (${USABLE_IN})`).get(...USABLE_ALGOS).n,
        // ניתוח מגרסה קודמת שעובד, ושאפשר לשדרג לבחירת קטעים חכמה
        upgradable: db.prepare(`SELECT COUNT(*) n FROM track_analysis WHERE status = 'done' AND algo_version != ? AND algo_version IN (${USABLE_IN})`).get(ALGO_VERSION, ...USABLE_ALGOS).n,
        // שירים בלי הסיווגים הנוספים (כשיש קבצי סיווג)
        tags: (() => { const sig = headsSig(); return sig ? (db.prepare(`SELECT COUNT(*) n FROM track_analysis a LEFT JOIN track_tags g ON g.track_id = a.track_id WHERE a.status = 'done' AND a.algo_version IN (${USABLE_IN}) AND (g.track_id IS NULL OR g.sig != ?)`).get(...USABLE_ALGOS, sig) as any).n : 0 })(),
        // שירים שנותחו אבל עוד בלי פרופיל הרמוני: הסריקה הבאה משלימה אותם (רק פענוח, בלי המודל)
        harmony: db.prepare(`SELECT COUNT(*) n FROM track_analysis a LEFT JOIN track_harmony h ON h.track_id = a.track_id WHERE a.status = 'done' AND a.algo_version IN (${USABLE_IN}) AND (h.track_id IS NULL OR h.version != ?)`).get(...USABLE_ALGOS, HARMONY_VERSION).n,
        // בדיקת הופעות לשירים שכבר נותחו (רק אם האפשרות פעילה)
        // קצב, עוצמה והתחלה/סוף אמיתיים (למעבר רך חכם ולסידור התור)
        flow: db.prepare(`SELECT COUNT(*) n FROM track_analysis a LEFT JOIN track_flow f ON f.track_id = a.track_id WHERE a.status = 'done' AND a.algo_version IN (${USABLE_IN}) AND (f.track_id IS NULL OR f.version != ?)`).get(...USABLE_ALGOS, FLOW_VERSION).n,
        live: getSetting('live_scan', '0') === '1' ? db.prepare(`SELECT COUNT(*) n FROM track_analysis a LEFT JOIN track_live l ON l.track_id = a.track_id WHERE a.status = 'done' AND a.algo_version IN (${USABLE_IN}) AND (l.track_id IS NULL OR l.version != ?)`).get(...USABLE_ALGOS, LIVE_VERSION).n : 0,
      },
      liveScan: getSetting('live_scan', '0') === '1',
      algoUpgrade: getSetting('algo_upgrade', '0') === '1',
      heads: { files: headFiles(), loaded: headsMeta().heads.map((h) => h.key), errors: headsMeta().errors, dir: headsDir() },
      voiceMaleOnly: getSetting('voice_male_only', '0') === '1',
      autoScan: getSetting('auto_scan_new', '0') === '1',
      excludedFromRadio: db.prepare('SELECT COUNT(*) n FROM track_analysis WHERE exclude_radio = 1').get().n,
      progress: progress(),
    }
  }
  const listByStatus = (status: string) => db.prepare(`
    SELECT t.id, t.title, t.duration, a.error, ar.name AS artist_name
    FROM track_analysis a JOIN tracks t ON t.id = a.track_id LEFT JOIN artists ar ON ar.id = t.artist_id
    WHERE a.status = ? ORDER BY t.duration DESC LIMIT 300`).all(status)

  /** בדיקת עשן: ONNX + ffmpeg נטענים מתוך התהליך (רלוונטי במיוחד באפליקציה ארוזה) */
  async function smoke() {
    const model = findModel(); if (!model) return { error: 'המודל לא נמצא' }
    try { await startChild(model) } catch (e: any) { return { error: 'טעינה נכשלה: ' + e.message } }
    return new Promise((resolve) => {
      const on = (m: any) => { if (m.type === 'smoke-result') { child?.off('message', on); resolve({ ...m, packaged: app.isPackaged, modelSha256: crypto.createHash('sha256').update(fs.readFileSync(model)).digest('hex') }) } }
      child!.on('message', on); child!.postMessage({ type: 'smoke' })
    })
  }

  return {
    start, scanOne, smoke, summary, radio, artistsChanged, mergeArtistPrefs, forgetArtist,
    /** שיר נמחק: האינדקס של התור החכם נבנה מחדש (ברקע) */
    trackRemoved: () => invalidateIndex(), getFlow, duplicates, getRadioOpts, setRadioOpts, radioStats, recordSkip, exportAnalysis, computeClusters, clusterSummary, maybeClusters, getStyles, setArtistStyle, styleOfArtist, progress, neighbors, diagnose, findAnalyzed, getWeights, setWeights, warm, toggleDislike, toggleLike, importMarks, liveSummary, setLive, setLiveScan, setAlgoUpgrade, setVoiceMaleOnly, voiceFilter, allTags, classesOf, femaleVoiceIds, marksPayload, setAutoScan, maybeAutoScan, feedbackSummary, setActAuto, resetFeedback, getPrefs,
    stop: () => { stopRequested = true },
    setMaxSeconds: (s: number) => setSetting('max_seconds', String(Math.max(60, Math.floor(s)))),
    listSkippedLong: () => listByStatus('skipped_long'),
    listErrors: () => listByStatus('error'),
    shutdown: () => { try { child?.kill() } catch { /* ignore */ } },
  }
}

const EXPORT_README = `ייצוא ניתוח של Kauto (לאפליקציית האנדרואיד)

קבצים:
  vectors.bin    count שורות; כל שורה = dims מספרים (dtype), little-endian. הווקטורים כבר מנורמלים (אורך 1), לכן דמיון = מכפלה סקלרית.
  manifest.json  מטא-דאטה לכל שורה, באותו סדר: { fp, title, artist, artistId, album, durationSec, excludeRadio, hasAct, group, cluster }.
                 artistId = מזהה האמן במחשב (אחרי מיזוגים), group = קבוצת הסגנון שהמחשב משתמש בה לשיר.
                 manifest.radio / manifest.weights = הגדרות התור והקנסות שבשימוש במחשב, כדי שהטלפון יתנהג אותו דבר.
  acts.bin       (אופציונלי) count שורות של 400 מספרים באותו dtype: סגנונות דיסקוגס אחרי הכנה (שורש, חיסור ממוצע הספרייה, נרמול). manifest.acts.k הוא מקדם הכיול לשילוב:
                 sim = (1-w)*dot(vec) + w*k*dot(acts) + w*(1-k)   (ראו electron/rec/blend.ts). שורה עם hasAct=false היא אפסים.

טביעת אצבע (fp) של קובץ שמע, להתאמת שיר בין מכשירים גם כששמו שונה:
  "<גודל הקובץ בבתים>-<20 התווים הראשונים של SHA-1 בהקס>"
  ה-SHA-1 מחושב על 64KB מאמצע הקובץ (מתחיל ב-max(0, size/2 - 32768), חלוקה שלמה) ואחריהם 64KB מהסוף (מתחיל ב-max(0, size-65536)); אם הקובץ קצר יותר קוראים מה שיש.
  התאמה: זהה בבתים בלבד (קובץ שהומר/קודד מחדש לא יותאם; אז מתאימים לפי כותרת+אמן+משך).

דמיון בין שירים: cos = dot(a, b). שירים עם דמיון >= 0.995 נחשבים אותו שיר.
אלגוריתם הניתוח (algo) חייב להיות זהה בין המכשירים, אחרת אי אפשר להשוות וקטורים.
`
