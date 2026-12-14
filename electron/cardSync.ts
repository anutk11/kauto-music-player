/*
 * סנכרון עם הטלפון דרך כרטיס הזיכרון (או כל תיקייה ששני המכשירים רואים).
 * המשתמש בוחר פעם אחת את תיקיית המוזיקה בכרטיס. בתוכה, בתיקייה kauto-sync:
 *  - manifest.json, vectors.bin, acts.bin: הניתוח (כמו "ייצוא לאפליקציית האנדרואיד", בחצי דיוק כדי לחסוך מקום)
 *  - pc-marks.json: הסימונים מהמחשב (אהבתי / פחות אהוב / הופעה / קבוצות סגנון)
 *  - sync.json: נכתב אחרון, עם הגדלים של הקבצים. הטלפון קולט רק כשהגדלים תואמים (כך לא נקלט ייצוא שנקטע באמצע)
 *  - phone-marks.json: נכתב בטלפון; המחשב קולט ממנו (השינוי המאוחר מנצח)
 * הכתיבה אוטומטית: כשהניתוח השתנה (אחרי סריקה), כשהסימונים השתנו, ובבדיקה תקופתית כשהכרטיס מחובר.
 */
import path from 'node:path'
import fs from 'node:fs/promises'

const DIR = 'kauto-sync'
type Scanner = { exportAnalysis(dir: string, half: boolean): Promise<any>; marksPayload(): Promise<any>; importMarks(p: any): Promise<any>; progress(): { running: boolean } }

export function createCardSync(db: any, scanner: Scanner, notify: (s: any) => void) {
  const getSetting = (k: string, d: string) => (db.prepare('SELECT value FROM rec_settings WHERE key = ?').get(k) as any)?.value ?? d
  const setSetting = (k: string, v: string) => db.prepare('INSERT INTO rec_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v)
  const root = () => getSetting('card_sync_root', '')
  const dir = () => path.join(root(), DIR)
  const connected = async () => { const r = root(); if (!r) return false; try { await fs.access(r); return true } catch { return false } }
  /** חתימה של מה שנכנס לייצוא: אם השתנתה מאז הייצוא האחרון, צריך לייצא שוב */
  const analysisSig = () => {
    const a = db.prepare("SELECT COUNT(*) n, COALESCE(MAX(analyzed_at), 0) m FROM track_analysis WHERE status = 'done'").get() as any
    const s = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(rowid), 0) m FROM artist_style').get() as any
    const t = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(id), 0) m FROM tracks').get() as any
    // השלמות (זרימה) לשירים שכבר נותחו לא משנות את זמן הניתוח, לכן נספרות לחוד
    const f = db.prepare('SELECT COUNT(*) n FROM track_flow WHERE feats IS NOT NULL').get() as any
    return `${a.n}|${a.m}|${s.n}|${s.m}|${t.n}|${t.m}|${f.n}`
  }
  const marksSig = () => String((db.prepare('SELECT COALESCE(MAX(ts), 0) m, COUNT(*) n FROM rec_mark_state').get() as any)?.m ?? 0)

  let busy: Promise<any> | null = null
  const once = <T,>(f: () => Promise<T>): Promise<T> => { if (busy) return busy; busy = f().finally(() => { busy = null }); return busy }

  async function writeMarks() {
    const p = await scanner.marksPayload()
    await fs.writeFile(path.join(dir(), 'pc-marks.json'), JSON.stringify(p))
    setSetting('card_sync_marks_sig', marksSig())
  }
  /** ייצוא מלא לכרטיס. force=false: רק אם משהו השתנה */
  async function exportNow(force = false) {
    return once(async () => {
      if (!(await connected())) return { ok: false, reason: 'notConnected' }
      const sig = analysisSig()
      if (!force && sig === getSetting('card_sync_sig', '')) {
        if (marksSig() !== getSetting('card_sync_marks_sig', '')) { await fs.mkdir(dir(), { recursive: true }); await writeMarks(); notify(await status()) }
        return { ok: true, skipped: true }
      }
      await fs.mkdir(dir(), { recursive: true })
      await fs.rm(path.join(dir(), 'sync.json'), { force: true }) // בזמן הכתיבה אין sync.json: הטלפון לא יקלוט ייצוא חלקי
      const res = await scanner.exportAnalysis(dir(), true)
      await writeMarks()
      const files: Record<string, number> = {}
      for (const f of ['manifest.json', 'vectors.bin', 'acts.bin']) { try { files[f] = (await fs.stat(path.join(dir(), f))).size } catch { /* אין */ } }
      const createdAt = Date.now()
      await fs.writeFile(path.join(dir(), 'sync.json'), JSON.stringify({ format: 'kauto-sync', version: 1, createdAt, count: res.count, files }))
      setSetting('card_sync_sig', sig); setSetting('card_sync_at', String(createdAt)); setSetting('card_sync_count', String(res.count))
      notify(await status())
      return { ok: true, count: res.count }
    })
  }
  /** סימונים מהטלפון (phone-marks.json), אם התעדכנו מאז הפעם הקודמת */
  async function importPhoneMarks() {
    if (!(await connected())) return null
    const f = path.join(dir(), 'phone-marks.json')
    let st
    try { st = await fs.stat(f) } catch { return null }
    const m = Math.round(st.mtimeMs)
    if (String(m) === getSetting('card_sync_phone_mtime', '')) return null
    const res = await scanner.importMarks(JSON.parse(await fs.readFile(f, 'utf8')))
    setSetting('card_sync_phone_mtime', String(m)); setSetting('card_sync_phone_at', String(Date.now())); setSetting('card_sync_phone_applied', String(res.applied || 0))
    notify(await status())
    return res
  }
  async function status() {
    return {
      root: root() || null, connected: await connected(),
      lastExport: Number(getSetting('card_sync_at', '0')) || null, count: Number(getSetting('card_sync_count', '0')) || 0,
      needsExport: analysisSig() !== getSetting('card_sync_sig', ''),
      lastPhoneMarks: Number(getSetting('card_sync_phone_at', '0')) || null, phoneApplied: Number(getSetting('card_sync_phone_applied', '0')) || 0,
    }
  }
  async function setRoot(p: string | null) {
    setSetting('card_sync_root', p || '')
    setSetting('card_sync_sig', ''); setSetting('card_sync_phone_mtime', '')
    if (p) { await importPhoneMarks().catch(() => null); await exportNow(true).catch(() => null) }
    return status()
  }
  /** בדיקה תקופתית: כשהכרטיס מחובר - קליטת סימונים מהטלפון, וייצוא אם משהו השתנה */
  async function tick() {
    if (!root() || !(await connected())) return
    try { await importPhoneMarks() } catch { /* קובץ פגום: ננסה שוב */ }
    // בזמן סריקה הניתוח משתנה כל הזמן: מייצאים רק אחרי שהיא נגמרת
    if (scanner.progress().running) return
    try { await exportNow(false) } catch { /* ננסה שוב בבדיקה הבאה */ }
  }
  let timer: ReturnType<typeof setInterval> | null = null
  const start = () => { if (!timer) { timer = setInterval(() => { void tick() }, 60_000); setTimeout(() => { void tick() }, 20_000) } }
  return { status, setRoot, exportNow, importPhoneMarks, tick, start }
}
