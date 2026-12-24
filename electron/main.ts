import { app, BrowserWindow, ipcMain, dialog, protocol, net, shell } from 'electron'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import * as mm from 'music-metadata'
import { setupDB } from './db'
import { createScanner } from './rec/scanner'
import { createCardSync } from './cardSync'
import { fingerprintFile } from './rec/fingerprint'
import { findDuplicateArtists } from './artistDupes'
import { moodStations } from './rec/heads'
import { cleanName } from './rec/marks'
import { fuzzyFilter, prepCache, queryVariants, matchScore } from './rec/fuzzy'

// שגיאה לא-מטופלת בתהליך הראשי (למשל net.fetch שנתקל בכותרת HTTP עם עברית גולמית) לא תקפיץ חלון שגיאה שחוסם הכול,
// כי החלון הזה עצר את כל כתיבת תוצאות הסריקה. במקום זה נרשמת שורה בקובץ errors.log בתיקיית הנתונים של האפליקציה.
const logProcessError = (kind: string, err: unknown) => {
  try {
    const line = `${new Date().toISOString()} ${kind}: ${(err as any)?.stack || err}\n`
    console.error(line)
    require('node:fs').appendFileSync(path.join(app.getPath('userData'), 'errors.log'), line)
  } catch { /* ignore */ }
}
process.on('uncaughtException', (err) => logProcessError('uncaughtException', err))
process.on('unhandledRejection', (err) => logProcessError('unhandledRejection', err))

process.env.DIST = path.join(__dirname, '../dist')
process.env.PUBLIC = app.isPackaged ? process.env.DIST : path.join(process.env.DIST, '../public')

// חובה: הפרוטוקול חייב להיות רשום כ"מורשה" לפני שהאפליקציה עולה.
// בלי זה הדפדפן לא מצליח לטעון שמע (בעיקר Range / seek) ולכן המוזיקה לא התנגנה.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true },
  },
])

const UNKNOWN_ARTIST = 'אמן לא ידוע'
const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
}

let win: BrowserWindow | null
let db: any

/* ----------------------------- פרוטוקול media ----------------------------- */
// כתובת: media://file/<נתיב מקודד>  - מגיש קבצים מהדיסק כולל תמיכה ב-Range (חיפוש בשיר)
async function serveMedia(request: Request): Promise<Response> {
  try {
    const u = new URL(request.url)
    const filePath = decodeURIComponent(u.pathname.slice(1))
    const stat = await fs.stat(filePath)
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
    const base: Record<string, string> = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' }

    const range = request.headers.get('range')
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      let start = m && m[1] ? parseInt(m[1], 10) : 0
      let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1
      if (m && !m[1] && m[2]) { start = Math.max(0, stat.size - parseInt(m[2], 10)); end = stat.size - 1 }
      end = Math.min(end, stat.size - 1)
      if (start > end || start >= stat.size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } })
      }
      const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream
      return new Response(stream, {
        status: 206,
        headers: { ...base, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) },
      })
    }

    const stream = Readable.toWeb(createReadStream(filePath)) as unknown as ReadableStream
    return new Response(stream, { status: 200, headers: { ...base, 'Content-Length': String(stat.size) } })
  } catch {
    return new Response('Not found', { status: 404 })
  }
}

/* ------------------------------ כלי עזר לשמות ----------------------------- */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// מפתח השוואה: אותיות קטנות, בלי סימני פיסוק
function normKey(s: string): string {
  return (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length)
  return max === 0 ? 1 : 1 - levenshtein(a, b) / max
}

// "Artist - Title" משם קובץ
function parseFileName(base: string): { artist?: string; title: string } {
  const cleaned = cleanName(base)
  const parts = cleaned.split(/\s+[-–—]\s+/)
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() }
  return { title: cleaned }
}

/* ------------------------------ רשת / תמונות ------------------------------ */
async function fetchJson(url: string, timeout = 8000): Promise<any> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeout)
  try {
    const res = await net.fetch(url, {
      headers: { 'User-Agent': 'KautoMusicPlayer/1.0 (local desktop app)', Accept: 'application/json' },
      signal: ctrl.signal,
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return await res.json()
  } finally {
    clearTimeout(t)
  }
}

async function downloadImage(url: string, dest: string): Promise<void> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 15000)
  try {
    const res = await net.fetch(url, { headers: { 'User-Agent': 'KautoMusicPlayer/1.0' }, signal: ctrl.signal })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length < 1500) throw new Error('image too small')
    await fs.writeFile(dest, buf)
  } finally {
    clearTimeout(t)
  }
}

let mbNext = 0
async function mbThrottle() {
  const now = Date.now()
  const wait = Math.max(0, mbNext - now)
  mbNext = Math.max(now, mbNext) + 1100 // MusicBrainz: בקשה אחת בשנייה
  if (wait) await sleep(wait)
}

const MUSICIAN_WORDS = /(זמר|זמרת|מוזיקאי|מוסיקאי|להקה|מלחין|כותב שירים|פזמונאי|singer|band|musician|rapper|composer|songwriter|vocalist)/i

async function imageFromDeezer(name: string): Promise<string | null> {
  const data = await fetchJson(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=5`)
  const list: any[] = data?.data || []
  const key = normKey(name)
  const best = list.find((a) => normKey(a.name) === key) || list.find((a) => similarity(normKey(a.name), key) >= 0.8)
  const url: string | undefined = best?.picture_xl || best?.picture_big
  // כתובת עם "artist//" היא תמונת ברירת מחדל ריקה של Deezer
  return url && !/artist\/\//.test(url) ? url : null
}

async function imageFromItunes(name: string): Promise<string | null> {
  const data = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=album&attribute=artistTerm&limit=1`,
  )
  const r = data?.results?.[0]
  if (!r?.artworkUrl100) return null
  if (similarity(normKey(r.artistName || ''), normKey(name)) < 0.7) return null
  return r.artworkUrl100.replace('100x100bb', '600x600bb')
}

async function imageFromWikipedia(name: string, lang: 'he' | 'en'): Promise<string | null> {
  const data = await fetchJson(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name)}`)
  if (!data || data.type === 'disambiguation') return null
  const text = `${data.description || ''} ${data.extract || ''}`
  if (!MUSICIAN_WORDS.test(text)) return null // מוודא שמדובר באמן ולא בערך אחר באותו שם
  return data.originalimage?.source || data.thumbnail?.source || null
}

// MusicBrainz -> Wikidata -> Wikimedia Commons. מחזיר גם mbid
async function imageFromMusicBrainz(name: string): Promise<{ url: string | null; mbid: string | null; mbName?: string }> {
  await mbThrottle()
  const search = await fetchJson(
    `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent('artist:"' + name.replace(/"/g, '') + '"')}&fmt=json&limit=1`,
  )
  const a = search?.artists?.[0]
  if (!a || (a.score ?? 0) < 90) return { url: null, mbid: null }
  await mbThrottle()
  const full = await fetchJson(`https://musicbrainz.org/ws/2/artist/${a.id}?inc=url-rels&fmt=json`)
  const wd = (full?.relations || []).find((r: any) => r.type === 'wikidata')?.url?.resource as string | undefined
  const qid = wd?.split('/').pop()
  if (!qid) return { url: null, mbid: a.id, mbName: a.name }
  const ent = await fetchJson(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`)
  const file = ent?.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value
  const url = file ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=600` : null
  return { url, mbid: a.id, mbName: a.name }
}

async function findArtistImage(name: string): Promise<{ url: string | null; mbid: string | null }> {
  const steps: Array<() => Promise<string | null>> = [
    () => imageFromDeezer(name),
    () => imageFromItunes(name),
    () => imageFromWikipedia(name, 'he'),
    () => imageFromWikipedia(name, 'en'),
  ]
  for (const step of steps) {
    try {
      const url = await step()
      if (url) return { url, mbid: null }
    } catch { /* ממשיכים למקור הבא */ }
  }
  try {
    const r = await imageFromMusicBrainz(name)
    return { url: r.url, mbid: r.mbid }
  } catch {
    return { url: null, mbid: null }
  }
}

function coversDir() {
  return path.join(app.getPath('userData'), 'covers')
}

async function removeOldImage(p: string | null) {
  if (p) { try { await fs.unlink(p) } catch { /* ignore */ } }
}

async function fetchImageForArtist(artist: any): Promise<boolean> {
  await fs.mkdir(coversDir(), { recursive: true })
  const { url, mbid } = await findArtistImage(artist.name)
  if (mbid && !artist.mbid) db.prepare('UPDATE artists SET mbid = ? WHERE id = ?').run(mbid, artist.id)
  if (!url) {
    db.prepare('UPDATE artists SET image_checked = 1 WHERE id = ?').run(artist.id)
    return false
  }
  const dest = path.join(coversDir(), `${artist.id}-${Date.now()}.jpg`)
  try {
    await downloadImage(url, dest)
  } catch {
    db.prepare('UPDATE artists SET image_checked = 1 WHERE id = ?').run(artist.id)
    return false
  }
  await removeOldImage(artist.image_path)
  db.prepare("UPDATE artists SET image_path = ?, image_source = 'web', image_checked = 1 WHERE id = ?").run(dest, artist.id)
  return true
}

/* --------------------------------- חלון --------------------------------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 1000, minHeight: 600,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false,
    },
  })
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(process.env.DIST!, 'index.html'))
  }
}

const TRACK_SELECT = `SELECT t.*, a.name AS artist_name FROM tracks t LEFT JOIN artists a ON a.id = t.artist_id`

/* ------------------------- תיקיות: שורשים וגלישה ------------------------- */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const likeEsc = (s: string) => s.replace(/[!%_]/g, (m) => '!' + m)
const withSep = (d: string) => (d.endsWith(path.sep) ? d : d + path.sep)
const rootName = (p: string) => path.basename(p) || p

function getRoots(): string[] {
  let roots = (db.prepare('SELECT path FROM library_roots').all() as any[]).map((r) => r.path as string)
  if (!roots.length) {
    // ספרייה שנסרקה לפני שהתיקיות נשמרו: מסיקים שורשים מתוך נתיבי השירים
    const dirs = new Set<string>((db.prepare('SELECT file_path FROM tracks').all() as any[]).map((r) => path.dirname(r.file_path)))
    const top: string[] = []
    for (const d of [...dirs].sort((a, b) => a.length - b.length)) {
      if (!top.some((t) => d === t || d.startsWith(withSep(t)))) top.push(d)
    }
    const ins = db.prepare('INSERT OR IGNORE INTO library_roots (path) VALUES (?)')
    top.forEach((t) => ins.run(t))
    roots = top
  }
  // שורש שנמצא בתוך שורש אחר לא מוצג בנפרד
  roots = roots.filter((r) => !roots.some((o) => o !== r && r.startsWith(withSep(o))))
  return roots.sort((a, b) => collator.compare(rootName(a), rootName(b)))
}

const countUnder = (dir: string): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM tracks WHERE file_path LIKE ? ESCAPE '!'`).get(likeEsc(withSep(dir)) + '%') as any).c

const tracksUnder = (dir: string): any[] =>
  db.prepare(`${TRACK_SELECT} WHERE t.file_path LIKE ? ESCAPE '!'`).all(likeEsc(withSep(dir)) + '%')

app.whenReady().then(() => {
  db = setupDB()
  protocol.handle('media', serveMedia)
  createWindow()

  // מנוע ההמלצות (מעבדה): סריקה ברקע בתהליך נפרד
  const scanner = createScanner(db, (ch, data) => win?.webContents.send(ch, data))
  // אינדקס התיקיות לחיפוש (ראו search-library). מתאפס בכל שינוי בספרייה, כולל קבצים שהוזזו (אותו מספר שירים, נתיבים אחרים)
  let dirIdx: { key: string; dirs: Map<string, number> } | null = null
  setTimeout(() => scanner.warm(), 4000) // בניית אינדקס התור החכם ברקע, אחרי שהחלון עלה
  // סנכרון עם הטלפון דרך כרטיס הזיכרון
  const cardSync = createCardSync(db, scanner, (s) => win?.webContents.send('card-sync', s))
  cardSync.start()
  ipcMain.handle('card-sync-status', () => cardSync.status())
  ipcMain.handle('card-sync-choose', async () => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, { title: 'בחר את תיקיית המוזיקה בכרטיס הזיכרון', properties: ['openDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    return cardSync.setRoot(r.filePaths[0])
  })
  ipcMain.handle('card-sync-off', () => cardSync.setRoot(null))
  ipcMain.handle('card-sync-now', async () => { await cardSync.importPhoneMarks().catch(() => null); const r = await cardSync.exportNow(true); return { ...r, status: await cardSync.status() } })
  ipcMain.handle('rec-summary', () => scanner.summary())
  ipcMain.handle('rec-set-auto-scan', (_e, on: boolean) => scanner.setAutoScan(!!on))
  ipcMain.handle('rec-start', (_e, limit: number) => scanner.start(limit || 0))
  ipcMain.handle('rec-stop', () => scanner.stop())
  ipcMain.handle('rec-scan-one', (_e, trackId: number) => scanner.scanOne(trackId))
  ipcMain.handle('rec-skipped-long', () => scanner.listSkippedLong())
  ipcMain.handle('rec-errors', () => scanner.listErrors())
  ipcMain.handle('rec-set-max-seconds', (_e, s: number) => scanner.setMaxSeconds(s))
  ipcMain.handle('rec-neighbors', (_e, trackId: number) => scanner.neighbors(trackId, 5))
  ipcMain.handle('rec-diagnose', (_e, trackId: number) => scanner.diagnose(trackId, 10))
  ipcMain.handle('rec-find', (_e, q: string) => scanner.findAnalyzed(q))
  ipcMain.handle('rec-get-weights', () => scanner.getWeights())
  ipcMain.handle('rec-set-weights', (_e, w: any) => scanner.setWeights(w))
  ipcMain.handle('rec-toggle-dislike', (_e, kind: 'track' | 'artist', id: number) => scanner.toggleDislike(kind, id))
  ipcMain.handle('rec-toggle-like', (_e, trackId: number) => scanner.toggleLike(trackId))
  ipcMain.handle('rec-feedback-summary', () => scanner.feedbackSummary())
  ipcMain.handle('rec-set-act-auto', (_e, on: boolean) => scanner.setActAuto(!!on))
  ipcMain.handle('rec-reset-feedback', () => scanner.resetFeedback())
  ipcMain.handle('rec-get-prefs', (_e, trackId: number, artistId: number | null) => scanner.getPrefs(trackId, artistId))
  ipcMain.handle('rec-smoke', () => scanner.smoke())
  // תמונת האלבום של שיר: המוטמעת בקובץ, ואם אין - cover/folder/front בתיקייה. עותק נשמר בתיקיית "art"; "" = אין
  const artCache = new Map<string, string>()
  ipcMain.handle('track-art', async (_e, paths: string[]) => {
    const out: Record<string, string> = {}
    const dir = path.join(app.getPath('userData'), 'art')
    for (const p of (Array.isArray(paths) ? paths : []).slice(0, 20)) {
      if (artCache.has(p)) { out[p] = artCache.get(p)!; continue }
      let found = ''
      try {
        const st = await fs.stat(p)
        const key = createHash('sha1').update(p + '|' + st.mtimeMs).digest('hex').slice(0, 24)
        const cached = (await fs.readdir(dir).catch(() => [] as string[])).find((f) => f.startsWith(key + '.'))
        if (cached) found = cached.endsWith('.none') ? '' : path.join(dir, cached)
        else {
          const meta = await mm.parseFile(p, { duration: false, skipCovers: false }).catch(() => null)
          const pic = meta ? mm.selectCover(meta.common.picture) : null
          await fs.mkdir(dir, { recursive: true })
          if (pic?.data?.length) {
            const ext = /png/i.test(pic.format) ? 'png' : 'jpg'
            found = path.join(dir, `${key}.${ext}`)
            await fs.writeFile(found, pic.data)
          } else {
            const names = await fs.readdir(path.dirname(p)).catch(() => [] as string[])
            const rank = (f: string) => { const m = /^(folder|cover|front|albumart)(?:[ _].*)?\.(jpe?g|png|webp)$/i.exec(f); return m ? ['folder', 'cover', 'front', 'albumart'].indexOf(m[1].toLowerCase()) : 99 }
            const best = names.filter((f) => rank(f) < 99).sort((x, y) => rank(x) - rank(y))[0]
            if (best) found = path.join(path.dirname(p), best)
            else await fs.writeFile(path.join(dir, key + '.none'), '')
          }
        }
      } catch { /* הקובץ חסר */ }
      artCache.set(p, found); out[p] = found
    }
    return out
  })
  /* ------------------------- השמעות ודף הבית ------------------------- */
  // נקרא כשעוברים משיר: כמה שניות הושמעו בפועל ואיזה חלק מהשיר
  ipcMain.handle('record-play', (_e, trackId: number, secs: number, frac: number) => {
    const id = Number(trackId); if (!Number.isFinite(id) || !(secs >= 0)) return false
    const played = secs >= 30 || frac >= 0.5, full = frac >= 0.8, quick = !played && secs < 30
    if (!played && !quick) return false
    db.prepare(`INSERT INTO play_stats (track_id, plays, full_plays, quick_skips, last_played) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET plays = plays + excluded.plays, full_plays = full_plays + excluded.full_plays, quick_skips = quick_skips + excluded.quick_skips,
      last_played = COALESCE(excluded.last_played, last_played)`).run(id, played ? 1 : 0, full ? 1 : 0, quick ? 1 : 0, played ? Date.now() : null)
    return true
  })
  // כפילויות: קבוצות, עם גודל הקובץ (כדי להציע לשמור את האיכותי) ומה מומלץ להשאיר
  ipcMain.handle('find-duplicates', async () => {
    const groups = await scanner.duplicates()
    const out: any[] = []
    for (const g of groups) {
      const ph = g.ids.map(() => '?').join(',')
      const rows = db.prepare(`${TRACK_SELECT} WHERE t.id IN (${ph})`).all(...g.ids) as any[]
      for (const r of rows) { try { r.size = (await fs.stat(r.file_path)).size } catch { r.size = null } }
      if (rows.length < 2) continue
      const keep = rows.slice().sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || (b.duration ?? 0) - (a.duration ?? 0))[0].id
      out.push({ reason: g.reason, keep, tracks: rows })
    }
    return out
  })
  ipcMain.handle('home-data', () => {
    const sel = `${TRACK_SELECT} JOIN play_stats p ON p.track_id = t.id`
    const recent = db.prepare(`${sel} WHERE p.plays > 0 AND p.last_played IS NOT NULL ORDER BY p.last_played DESC LIMIT 16`).all()
    const most = db.prepare(`${sel} WHERE p.plays >= 2 ORDER BY p.plays DESC, p.last_played DESC LIMIT 16`).all()
    const old = db.prepare(`${sel} WHERE p.plays >= 3 AND p.last_played < ? ORDER BY p.plays DESC LIMIT 60`).all(Date.now() - 30 * 86400e3) as any[]
    const forgotten = old.sort(() => Math.random() - 0.5).slice(0, 16)
    // תחנות: קבוצות הסגנון שסימנת לאמנים, עם עד 5 שירים מנותחים אקראיים מכל אחת (לתחילת התור החכם)
    const stations = scanner.getStyles().map((g: any) => {
      const ids = g.artists.map((a: any) => a.id)
      if (!ids.length) return null
      const ph = ids.map(() => '?').join(',')
      const n = (db.prepare(`SELECT COUNT(*) n FROM tracks t JOIN track_analysis a ON a.track_id = t.id AND a.status = 'done' WHERE t.artist_id IN (${ph})`).get(...ids) as any).n
      if (n < 5) return null
      const seeds = db.prepare(`${TRACK_SELECT} JOIN track_analysis an ON an.track_id = t.id AND an.status = 'done' AND an.exclude_radio = 0 WHERE t.artist_id IN (${ph}) ORDER BY RANDOM() LIMIT 5`).all(...ids)
      return { name: g.name, count: n, artists: ids.length, seeds }
    }).filter(Boolean).sort((a: any, b: any) => b.count - a.count).slice(0, 12)
    // תחנות לפי מצב רוח (אם יש קבצי סיווג): שירים מנותחים שלא מחוץ לתור החכם (ובלי קול אישה, אם בחרת)
    const okIds = new Set((db.prepare("SELECT track_id FROM track_analysis WHERE status = 'done' AND exclude_radio = 0").all() as any[]).map((r) => r.track_id))
    const fem = (db.prepare("SELECT value FROM rec_settings WHERE key = 'voice_male_only'").get() as any)?.value === '1' ? scanner.femaleVoiceIds() : null
    const moods = moodStations(scanner.allTags(), scanner.classesOf(), (id) => okIds.has(id) && !(fem && fem.has(id))).map((m) => ({
      name: m.name, count: m.count, artists: 0, mood: true,
      seeds: m.ids.map((id) => db.prepare(`${TRACK_SELECT} WHERE t.id = ?`).get(id)).filter(Boolean),
    }))
    return { recent, most, forgotten, stations: [...moods, ...stations] }
  })
  ipcMain.handle('rec-flow', (_e, ids: number[]) => scanner.getFlow(Array.isArray(ids) ? ids.map(Number) : []))
  ipcMain.handle('rec-radio', (_e, seedIds: number[], historyIds: number[], excludeIds: number[], count: number, opts?: { anchors?: number[] }) => {
    try { return scanner.radio(seedIds || [], historyIds || [], excludeIds || [], count || 20, opts || {}) }
    catch (e: any) { console.error('rec-radio failed', e); return { tracks: [], seeds: [], reason: 'error', error: String(e?.message || e) } } // השגיאה מוצגת למשתמש במקום לדלג בשקט לשירים אקראיים
  })
  ipcMain.handle('rec-compute-clusters', () => scanner.computeClusters())
  ipcMain.handle('rec-cluster-summary', () => scanner.clusterSummary())
  ipcMain.handle('rec-get-styles', () => scanner.getStyles())
  ipcMain.handle('rec-set-artist-style', (_e, artistId: number, name: string | null) => scanner.setArtistStyle(artistId, name))
  ipcMain.handle('rec-artist-style', (_e, artistId: number) => scanner.styleOfArtist(artistId))
  ipcMain.handle('rec-get-radio-opts', () => scanner.getRadioOpts())
  ipcMain.handle('rec-set-radio-opts', (_e, o: any) => scanner.setRadioOpts(o || {}))
  ipcMain.handle('rec-radio-stats', () => scanner.radioStats())
  // זיהוי הופעות: סימון ידני לשיר (true/false/null = אוטומטי), סיכום למעבדה, ובדיקת הופעות בסריקה לשירים שכבר נותחו
  ipcMain.handle('rec-set-live', (_e, trackId: number, v: boolean | null) => scanner.setLive(trackId, v))
  ipcMain.handle('rec-live-summary', () => scanner.liveSummary())
  ipcMain.handle('rec-set-live-scan', (_e, on: boolean) => scanner.setLiveScan(!!on))
  ipcMain.handle('rec-set-algo-upgrade', (_e, on: boolean) => scanner.setAlgoUpgrade(!!on))
  ipcMain.handle('rec-voice-filter', () => scanner.voiceFilter())
  ipcMain.handle('rec-set-voice-male-only', (_e, on: boolean) => scanner.setVoiceMaleOnly(!!on))
  ipcMain.handle('rec-skip', (_e, trackId: number) => scanner.recordSkip(trackId))
  ipcMain.handle('rec-export', async (_e, half: boolean) => {
    if (!win) return null
    const pick = await dialog.showOpenDialog(win, { title: 'בחר תיקייה לייצוא', properties: ['openDirectory', 'createDirectory'] })
    if (pick.canceled) return null
    const dir = path.join(pick.filePaths[0], 'kauto-analysis')
    const res = await scanner.exportAnalysis(dir, !!half)
    return { ...res, dir }
  })
  // סנכרון סימונים עם הטלפון: קליטת kauto-marks.json שנשמר בטלפון, או ייצוא שלהם לבד (בלי כל הניתוח)
  ipcMain.handle('rec-import-marks', async () => {
    if (!win) return null
    const pick = await dialog.showOpenDialog(win, { title: 'בחר את kauto-marks.json מהטלפון', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] })
    if (pick.canceled || !pick.filePaths[0]) return null
    return scanner.importMarks(JSON.parse(await fs.readFile(pick.filePaths[0], 'utf8')))
  })
  ipcMain.handle('rec-export-marks', async () => {
    if (!win) return null
    const pick = await dialog.showOpenDialog(win, { title: 'בחר תיקייה לשמירת הסימונים', properties: ['openDirectory', 'createDirectory'] })
    if (pick.canceled) return null
    const p = await scanner.marksPayload(), file = path.join(pick.filePaths[0], 'kauto-marks.json')
    await fs.writeFile(file, JSON.stringify(p))
    return { file, count: p.items.filter((i) => i.on).length, styles: p.styles.length }
  })
  ipcMain.handle('rec-open-path', async (_e, p: string) => { try { return (await shell.openPath(p)) === '' } catch { return false } })
  // תפריט השיר: פתיחת התיקייה בסייר (עם הקובץ מסומן), ו"פתח באמצעות" (בחלונות: חלון הבחירה של המערכת; אחרת: האפליקציה שמוגדרת לקובץ)
  ipcMain.handle('show-in-folder', async (_e, p: string) => { try { await fs.access(p); shell.showItemInFolder(p); return true } catch { return false } })
  // מחיקת שיר מהמחשב: הקובץ עובר לסל המיחזור (אפשר לשחזר משם), והשיר יוצא מהספרייה
  ipcMain.handle('delete-track', async (_e, trackId: number) => {
    const t = db.prepare('SELECT id, file_path, artist_id FROM tracks WHERE id = ?').get(trackId) as any
    if (!t) return { deleted: false }
    try { await shell.trashItem(t.file_path) }
    catch (e: any) { try { await fs.access(t.file_path); return { deleted: false, error: String(e?.message || e) } } catch { /* הקובץ כבר לא קיים: רק מוציאים מהספרייה */ } }
    db.prepare('DELETE FROM tracks WHERE id = ?').run(trackId)
    if (t.artist_id != null && !(db.prepare('SELECT 1 FROM tracks WHERE artist_id = ? LIMIT 1').get(t.artist_id))) {
      const a = db.prepare('SELECT image_path FROM artists WHERE id = ?').get(t.artist_id) as any
      await removeOldImage(a?.image_path ?? null)
      db.prepare('DELETE FROM playlist_artists WHERE artist_id = ?').run(t.artist_id)
      db.prepare('DELETE FROM artist_not_same WHERE a = ? OR b = ?').run(t.artist_id, t.artist_id)
      db.prepare('DELETE FROM artists WHERE id = ?').run(t.artist_id)
      scanner.forgetArtist(t.artist_id)
    }
    dirIdx = null
    scanner.trackRemoved()
    return { deleted: true }
  })
  ipcMain.handle('open-with', async (_e, p: string) => {
    try {
      await fs.access(p)
      if (process.platform === 'win32') { spawn('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', p], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); return true }
      return (await shell.openPath(p)) === ''
    } catch { return false }
  })
  app.on('before-quit', () => scanner.shutdown())

  ipcMain.handle('select-folder', async () => {
    if (!win) return null
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0]
  })

  /* ------------------------------- סריקה ------------------------------- */
  // קריאת תגיות של קובץ אחד -> שדות מוכנים לשמירה (משותף לסריקה ולריענון, כדי שהשניים יפרשו תגיות באותו אופן)
  const readTrackInfo = async (file: string) => {
    const md = await Promise.race([
      mm.parseFile(file, { duration: false, skipCovers: false }), // duration:true קורא כל MP3 במלואו - איטי מאוד בספרייה גדולה
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timeout')), 5000)),
    ])
    const c = md.common
    const base = path.basename(file, path.extname(file))
    // MP3 משתנה (VBR) בלי כותרת משך: רק אז קוראים את הקובץ כולו כדי לדעת את האורך
    let dur = md.format.duration
    if (!dur && /\.mp3$/i.test(file)) {
      try { dur = (await mm.parseFile(file, { duration: true, skipCovers: true })).format.duration } catch { /* נשאר 0 */ }
    }
    let title = cleanName(c.title || '')
    let artistName = cleanName((c.artists && c.artists[0]) || c.artist || '')
    if (!title || !artistName) {
      const parsed = parseFileName(base)
      if (!title) title = parsed.title
      if (!artistName && parsed.artist) artistName = parsed.artist
    }
    if (!artistName) artistName = cleanName(path.basename(path.dirname(file)))
    if (!artistName || artistName === '.') artistName = UNKNOWN_ARTIST
    if (!title) title = base
    return {
      title, artistName, album: c.album || 'סינגל/לא ידוע', duration: Math.round(dur || 0),
      gain: c.replaygain_track_gain?.dB ?? null, trackNo: c.track?.no ?? null, pic: mm.selectCover(c.picture),
    }
  }

  const scanFolderImpl = async (event: any, folderPath: string) => {
    async function getAudioFiles(dir: string): Promise<string[]> {
      try {
        const dirents = await fs.readdir(dir, { withFileTypes: true })
        const files = await Promise.all(
          dirents.map((d) => {
            const res = path.resolve(dir, d.name)
            return d.isDirectory() ? getAudioFiles(res) : [res]
          }),
        )
        return files.flat().filter((f) => /\.(mp3|flac|wav|m4a|ogg)$/i.test(f))
      } catch {
        return []
      }
    }

    const all = await getAudioFiles(folderPath)
    db.prepare('INSERT OR IGNORE INTO library_roots (path) VALUES (?)').run(path.resolve(folderPath))
    const known = new Set<string>((db.prepare('SELECT file_path FROM tracks').all() as any[]).map((r) => r.file_path))
    let files = all.filter((f) => !known.has(f)) // סריקה מצטברת - רק קבצים חדשים

    // קבצים שהועברו או שונה שמם מחוץ לתוכנה: אם לקובץ חדש יש אותה טביעת אצבע כמו שיר שהקובץ שלו נעלם,
    // מעדכנים את הנתיב של אותו שיר (נשמרים הניתוח וה"פחות אהוב") במקום ליצור שיר כפול. בודקים רק קבצים שגודלם זהה לגודל של שיר חסר, כך שהעלות זניחה.
    let relinked = 0
    if (files.length) {
      const analyzed = db.prepare("SELECT t.id, t.file_path, a.fingerprint FROM tracks t JOIN track_analysis a ON a.track_id = t.id WHERE a.fingerprint IS NOT NULL").all() as { id: number; file_path: string; fingerprint: string }[]
      const missing: typeof analyzed = []
      for (let i = 0; i < analyzed.length; i += 64) {
        await Promise.all(analyzed.slice(i, i + 64).map((r) => fs.access(r.file_path).catch(() => { missing.push(r) })))
      }
      if (missing.length) {
        const bySize = new Map<number, typeof analyzed>()
        for (const m of missing) { const sz = Number(m.fingerprint.split('-')[0]); const l = bySize.get(sz) || []; l.push(m); bySize.set(sz, l) }
        const claimed = new Set<number>(), moved = new Set<string>()
        const upd = db.prepare('UPDATE tracks SET file_path = ? WHERE id = ?')
        for (let i = 0; i < files.length; i += 16) {
          await Promise.all(files.slice(i, i + 16).map(async (f) => {
            try {
              const cands = bySize.get((await fs.stat(f)).size)
              if (!cands) return
              const fp = await fingerprintFile(f)
              const hit = cands.find((c) => c.fingerprint === fp && !claimed.has(c.id))
              if (hit) { claimed.add(hit.id); moved.add(f); upd.run(f, hit.id); relinked++ }
            } catch { /* קובץ לא קריא: ייסרק כרגיל */ }
          }))
        }
        files = files.filter((f) => !moved.has(f))
      }
    }

    const artistMap = new Map<string, any>()
    for (const a of db.prepare('SELECT id, name, image_path FROM artists').all() as any[]) artistMap.set(normKey(a.name), a)

    const insertArtist = db.prepare('INSERT INTO artists (name) VALUES (?)')
    const insertTrack = db.prepare(
      'INSERT OR IGNORE INTO tracks (title, artist_id, album, file_path, duration, replay_gain, track_no, added_at, file_mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const setEmbedded = db.prepare("UPDATE artists SET image_path = ?, image_source = 'embedded' WHERE id = ?")
    await fs.mkdir(coversDir(), { recursive: true })

    // מעבדים כמה קבצים במקביל (4): הקריאה מהדיסק והפענוח של התגיות חופפים. כתיבה ל-DB סינכרונית, אז אין התנגשויות.
    let processed = 0, next = 0
    const scanOneFile = async (file: string) => {
      try {
        const info = await readTrackInfo(file)
        const { title, artistName } = info
        const st = await fs.stat(file)

        const key = normKey(artistName) || normKey(UNKNOWN_ARTIST)
        let artist = artistMap.get(key)
        if (!artist) {
          const info = insertArtist.run(artistName)
          artist = { id: Number(info.lastInsertRowid), name: artistName, image_path: null }
          artistMap.set(key, artist)
        }

        // תמונה מוטמעת בקובץ - נשמרת פעם אחת כקובץ קטן במטמון
        if (!artist.image_path && artistName !== UNKNOWN_ARTIST) {
          const pic = info.pic
          if (pic && pic.data?.length) {
            const ext = /png/i.test(pic.format) ? 'png' : 'jpg'
            const dest = path.join(coversDir(), `${artist.id}-emb.${ext}`)
            await fs.writeFile(dest, Buffer.from(pic.data))
            setEmbedded.run(dest, artist.id)
            artist.image_path = dest
          }
        }

        insertTrack.run(
          title,
          artist.id,
          info.album,
          file,
          info.duration,
          info.gain,
          info.trackNo,
          Date.now(),
          Math.round(st.mtimeMs),
        )
      } catch { /* מדלגים על קבצים פגומים */ }

      processed++
      if (processed % 25 === 0 || processed === files.length) {
        event.sender.send('scan-progress', { current: processed, total: files.length, currentFile: path.basename(file) })
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(4, files.length) }, async () => {
        while (next < files.length) await scanOneFile(files[next++])
      }),
    )
    dirIdx = null
    return { added: files.length, total: all.length, relinked }
  }
  ipcMain.handle('scan-folder', async (event, folderPath: string) => { const r = await scanFolderImpl(event, folderPath); scanner.maybeAutoScan(r.added); return r })

  /* ------------------------------- ריענון ספרייה ------------------------------- */
  // סורק מחדש את כל תיקיות הספרייה: שירים חדשים, קבצים שהוזזו/שונה שמם (טביעת אצבע), קבצים שהתגיות או התמונה שלהם השתנו, וקבצים שנמחקו.
  ipcMain.handle('refresh-library', async (event) => {
    const send = (current: number, total: number, currentFile: string) => event.sender.send('scan-progress', { current, total, currentFile })
    const stats = { added: 0, relinked: 0, changed: 0, removed: 0, offline: 0, removalSkipped: false }

    const roots = (db.prepare('SELECT path FROM library_roots').all() as any[]).map((r) => r.path as string)
    const live: string[] = []
    for (const r of roots) { try { await fs.access(r); live.push(r) } catch { stats.offline++ } } // כונן מנותק: לא נוגעים בשירים שלו

    for (const r of live) {
      const res = await scanFolderImpl(event, r)
      stats.added += res.added; stats.relinked += res.relinked
    }

    const rows = (db.prepare('SELECT id, file_path, artist_id, file_mtime FROM tracks').all() as any[])
      .filter((t) => live.some((r) => t.file_path.startsWith(withSep(r))))

    // שלב א: בדיקת כל קובץ (קיים? השתנה?)
    const missing: any[] = [], toRead: { t: any; mtime: number }[] = []
    let done = 0
    for (let i = 0; i < rows.length; i += 16) {
      await Promise.all(rows.slice(i, i + 16).map(async (t) => {
        try {
          const mtime = Math.round((await fs.stat(t.file_path)).mtimeMs)
          if (t.file_mtime !== mtime) toRead.push({ t, mtime })
        } catch (e: any) {
          if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') missing.push(t)
        }
      }))
      done += 16
      if ((i / 16) % 20 === 0) send(Math.min(done, rows.length), rows.length, 'בודק קבצים...')
    }

    // שלב ב: קריאת תגיות רק לקבצים ששונו (או שעדיין לא נרשם להם זמן שינוי)
    const artistMap = new Map<string, any>()
    for (const a of db.prepare('SELECT id, name, image_path, image_source FROM artists').all() as any[]) artistMap.set(normKey(a.name), a)
    const artistById = new Map<number, any>([...artistMap.values()].map((a) => [a.id, a]))
    const insertArtist = db.prepare('INSERT INTO artists (name) VALUES (?)')
    const updTrack = db.prepare('UPDATE tracks SET title = ?, album = ?, duration = ?, replay_gain = ?, track_no = ?, artist_id = ?, file_mtime = ? WHERE id = ?')
    const setEmb = db.prepare("UPDATE artists SET image_path = ?, image_source = 'embedded' WHERE id = ?")
    let n = 0, next = 0
    const work = async (): Promise<void> => {
      while (next < toRead.length) {
        const { t, mtime } = toRead[next++]
        try {
          const info = await readTrackInfo(t.file_path)
          // קובץ שעוד לא נרשם לו זמן שינוי (ספרייה ישנה): לא ידוע אם האמן שונה בתוכנה ידנית, לכן את האמן משאירים. שאר השדות מתעדכנים.
          let artistId = t.artist_id
          if (t.file_mtime != null) {
            const key = normKey(info.artistName) || normKey(UNKNOWN_ARTIST)
            let a = artistMap.get(key)
            if (!a) {
              a = { id: Number(insertArtist.run(info.artistName).lastInsertRowid), name: info.artistName, image_path: null, image_source: null }
              artistMap.set(key, a); artistById.set(a.id, a)
            }
            artistId = a.id
          }
          const art = artistById.get(artistId)
          if (art && art.name !== UNKNOWN_ARTIST && info.pic?.data?.length && (!art.image_path || art.image_source === 'embedded') && t.file_mtime != null) {
            const ext = /png/i.test(info.pic.format) ? 'png' : 'jpg'
            const dest = path.join(coversDir(), `${art.id}-emb-${Date.now()}.${ext}`) // שם חדש, כדי שהתצוגה לא תציג את הישנה ממטמון
            await fs.mkdir(coversDir(), { recursive: true })
            await fs.writeFile(dest, Buffer.from(info.pic.data))
            if (art.image_path && art.image_source === 'embedded') await removeOldImage(art.image_path)
            setEmb.run(dest, art.id); art.image_path = dest; art.image_source = 'embedded'
          }
          const before = db.prepare('SELECT title, album, artist_id FROM tracks WHERE id = ?').get(t.id) as any
          updTrack.run(info.title, info.album, info.duration, info.gain, info.trackNo, artistId, mtime, t.id)
          if (t.file_mtime != null && before && (before.title !== info.title || before.album !== info.album || before.artist_id !== artistId)) stats.changed++
        } catch { /* קובץ פגום/איטי: ננסה שוב בריענון הבא */ }
        n++
        if (n % 25 === 0) send(n, toRead.length, 'קורא תגיות...')
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, toRead.length) }, work))

    // שלב ג: קבצים שנמחקו. הגנה: אם נעלמו כמעט כל השירים של הספרייה, כנראה הכונן לא מחובר כמו שצריך - לא מוחקים.
    if (missing.length) {
      if (rows.length >= 20 && missing.length > rows.length * 0.5) stats.removalSkipped = true
      else {
        const del = db.prepare('DELETE FROM tracks WHERE id = ?'), delDis = db.prepare("DELETE FROM rec_dislikes WHERE kind = 'track' AND id = ?")
        db.transaction(() => { for (const t of missing) { del.run(t.id); delDis.run(t.id) } })()
        stats.removed = missing.length
      }
    }

    // שלב ד: ניקוי אמנים שנשארו בלי שירים, ותמונות שנמחקו מהדיסק
    const orphans = db.prepare('SELECT id, image_path FROM artists WHERE id NOT IN (SELECT DISTINCT artist_id FROM tracks WHERE artist_id IS NOT NULL)').all() as any[]
    for (const o of orphans) {
      await removeOldImage(o.image_path)
      db.prepare('DELETE FROM playlist_artists WHERE artist_id = ?').run(o.id)
      db.prepare('DELETE FROM artist_not_same WHERE a = ? OR b = ?').run(o.id, o.id)
      db.prepare('DELETE FROM artists WHERE id = ?').run(o.id)
      scanner.forgetArtist(o.id)
    }
    for (const a of db.prepare('SELECT id, image_path FROM artists WHERE image_path IS NOT NULL').all() as any[]) {
      try { await fs.access(a.image_path) } catch { db.prepare('UPDATE artists SET image_path = NULL, image_source = NULL, image_checked = 0 WHERE id = ?').run(a.id) }
    }
    dirIdx = null
    scanner.artistsChanged() // תגיות שהשתנו יכולות להעביר שירים בין אמנים
    scanner.maybeAutoScan(stats.added)
    return stats
  })

  /* ------------------------- תמונות אמנים מהאינטרנט ------------------------- */
  let coversPaused = false
  ipcMain.handle('covers-set-paused', (_e, paused: boolean) => { coversPaused = !!paused })
  ipcMain.handle('fetch-missing-covers', async (event, force: boolean = false) => {
    coversPaused = false
    const artists = db
      .prepare(
        `SELECT * FROM artists WHERE name != ? AND (image_path IS NULL OR image_source = 'embedded')
         ${force ? '' : 'AND IFNULL(image_checked, 0) = 0'}`,
      )
      .all(UNKNOWN_ARTIST) as any[]

    let processed = 0
    let found = 0
    const queue = [...artists]
    const worker = async () => {
      while (queue.length) {
        while (coversPaused) await sleep(300) // מושהה: ממתינים עד שיחזרו (בקשות שכבר בדרך מסתיימות)
        const artist = queue.shift()!
        try {
          if (await fetchImageForArtist(artist)) found++
        } catch (err) {
          console.error('cover error', artist.name, err)
        }
        processed++
        event.sender.send('cover-progress', { current: processed, total: artists.length, artist: artist.name })
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    return { total: artists.length, found }
  })

  ipcMain.handle('fetch-artist-image', async (_e, artistId: number) => {
    const artist = db.prepare('SELECT * FROM artists WHERE id = ?').get(artistId)
    if (!artist) return null
    await fetchImageForArtist(artist)
    return db.prepare('SELECT * FROM artists WHERE id = ?').get(artistId)
  })

  ipcMain.handle('set-artist-image', async (_e, artistId: number) => {
    if (!win) return null
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    })
    if (r.canceled || !r.filePaths[0]) return null
    const artist = db.prepare('SELECT * FROM artists WHERE id = ?').get(artistId)
    if (!artist) return null
    await fs.mkdir(coversDir(), { recursive: true })
    const dest = path.join(coversDir(), `${artistId}-${Date.now()}${path.extname(r.filePaths[0]).toLowerCase() || '.jpg'}`)
    await fs.copyFile(r.filePaths[0], dest)
    await removeOldImage(artist.image_path)
    db.prepare("UPDATE artists SET image_path = ?, image_source = 'manual', image_checked = 1 WHERE id = ?").run(dest, artistId)
    return db.prepare('SELECT * FROM artists WHERE id = ?').get(artistId)
  })

  /* -------------------------- שליפות מהספרייה -------------------------- */
  ipcMain.handle('get-artists', () =>
    db
      .prepare(
        `SELECT a.*, (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = a.id) AS track_count
         FROM artists a ORDER BY a.name COLLATE NOCASE ASC`,
      )
      .all(),
  )

  ipcMain.handle('get-artist-tracks', (_e, artistId: number) =>
    db.prepare(`${TRACK_SELECT} WHERE t.artist_id = ? ORDER BY t.album COLLATE NOCASE, t.track_no, t.title COLLATE NOCASE`).all(artistId),
  )

  ipcMain.handle('get-tracks-by-artists', (_e, artistIds: number[]) => {
    if (!artistIds || artistIds.length === 0) return []
    const ph = artistIds.map(() => '?').join(',')
    return db.prepare(`${TRACK_SELECT} WHERE t.artist_id IN (${ph})`).all(...artistIds)
  })

  ipcMain.handle('get-all-tracks', () => db.prepare(`${TRACK_SELECT} ORDER BY RANDOM() LIMIT 3000`).all())

  // חיפוש סלחני (ניקוד, אותיות סופיות, שגיאות הקלדה, מקלדת בשפה הלא נכונה). הספרייה נשמרת בזיכרון כמה שניות בזמן הקלדה
  const P = prepCache()
  let searchRows: { at: number; artists: any[]; tracks: any[] } | null = null
  const searchData = () => {
    if (searchRows && Date.now() - searchRows.at < 8000) return searchRows
    return (searchRows = {
      at: Date.now(),
      artists: db.prepare('SELECT a.*, (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = a.id) AS track_count FROM artists a').all() as any[],
      tracks: db.prepare(TRACK_SELECT).all() as any[],
    })
  }
  ipcMain.handle('search', (_e, query: string) => {
    const raw = (query || '').trim()
    if (!raw) return { artists: [], tracks: [] }
    const d = searchData()
    const artists = fuzzyFilter(raw, d.artists, (a) => [P(a.name)], 60)
    const tracks = fuzzyFilter(raw, d.tracks, (t) => [P(t.title), P(t.artist_name), P(t.album)], 300)
    return { artists, tracks }
  })

  // גיבוי כשאין שיר מנותח להסתמך עליו: שירים אקראיים, אמן אחד לכל היותר בכל מקבץ, ובלי האמנים שנמצאים עכשיו בתור (אותו אמן לא חוזר ברצף)
  ipcMain.handle('get-radio-tracks', (_e, avoidArtistIds: number[], excludeIds: number[], limit: number = 20, opts?: { analyzedOnly?: boolean; lastArtistId?: number | null }) => {
    const exclude = new Set(excludeIds || []), avoid = new Set(avoidArtistIds || [])
    // אם יש ניתוח בספרייה, ההמשך האקראי לוקח רק שירים שנותחו (שלא ייכנסו לתור שירים שהמנוע לא מכיר)
    const hasAnalysis = ((db.prepare("SELECT COUNT(*) n FROM track_analysis WHERE status = 'done'").get() as any).n || 0) > 0
    const only = !!opts?.analyzedOnly && hasAnalysis
    const rows = (db.prepare(`${TRACK_SELECT} ${only ? "WHERE t.id IN (SELECT track_id FROM track_analysis WHERE status = 'done' AND exclude_radio = 0)" : ''} ORDER BY RANDOM() LIMIT 1500`).all() as any[]).filter((t) => !exclude.has(t.id) && (opts?.lastArtistId == null || t.artist_id !== opts.lastArtistId))
    const picked: any[] = [], seen = new Set<number>()
    for (const pass of [0, 1]) { // מעבר 0: רק אמנים שלא בתור. מעבר 1 (אם חסר): גם הם, עדיין אחד לאמן
      for (const t of rows) {
        if (picked.length >= limit) break
        if (seen.has(t.artist_id) || (pass === 0 && avoid.has(t.artist_id))) continue
        seen.add(t.artist_id); picked.push(t)
      }
      if (picked.length >= limit) break
      seen.clear(); for (const t of picked) seen.add(t.artist_id)
    }
    return picked
  })

  /* ---------------------- זיהוי חכם: אמנים דומים ומיזוג ---------------------- */
  ipcMain.handle('find-duplicate-artists', (_e, mode: 'normal' | 'separated' = 'normal') => {
    const rows = db
      .prepare(
        `SELECT a.id, a.name, (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = a.id) AS track_count
         FROM artists a WHERE a.name != ?`,
      )
      .all(UNKNOWN_ARTIST) as any[]
    const sep = new Set((db.prepare('SELECT a, b FROM artist_not_same').all() as { a: number; b: number }[]).map((r) => `${r.a}-${r.b}`))
    const blocked = (x: number, y: number) => sep.has(x < y ? `${x}-${y}` : `${y}-${x}`)
    return findDuplicateArtists(rows, { blocked, mode })
  })

  // "אלה אמנים שונים": שומרים זוגות כדי שלא יוצעו שוב (וכדי שאפשר יהיה להציג אותם מחדש במצב "שהפרדתי")
  ipcMain.handle('mark-artists-different', (_e, pairs: [number, number][]) => {
    const ins = db.prepare('INSERT OR IGNORE INTO artist_not_same (a, b) VALUES (?, ?)')
    db.transaction(() => { for (const [x, y] of pairs) if (x !== y) ins.run(Math.min(x, y), Math.max(x, y)) })()
    return true
  })
  ipcMain.handle('merge-artists', (_e, targetId: number, sourceIds: number[], newName?: string) => {
    const tx = db.transaction(() => {
      const target = db.prepare('SELECT * FROM artists WHERE id = ?').get(targetId)
      if (!target) throw new Error('האמן שנבחר כיעד לא נמצא')
      for (const sid of sourceIds.filter((s) => s !== targetId)) {
        const src = db.prepare('SELECT * FROM artists WHERE id = ?').get(sid)
        if (!src) continue
        db.prepare('UPDATE tracks SET artist_id = ? WHERE artist_id = ?').run(targetId, sid)
        db.prepare('UPDATE OR IGNORE playlist_artists SET artist_id = ? WHERE artist_id = ?').run(targetId, sid)
        db.prepare('DELETE FROM playlist_artists WHERE artist_id = ?').run(sid)
        scanner.mergeArtistPrefs(targetId, sid) // "פחות אהוב" וקבוצת הסגנון עוברים ליעד
        if (!target.image_path && src.image_path) {
          db.prepare('UPDATE artists SET image_path = ?, image_source = ? WHERE id = ?').run(src.image_path, src.image_source, targetId)
          target.image_path = src.image_path
        }
        db.prepare('DELETE FROM artists WHERE id = ?').run(sid)
        db.prepare('DELETE FROM artist_not_same WHERE a = ? OR b = ?').run(sid, sid) // האמן נעלם: ההפרדות שלו כבר לא רלוונטיות
      }
      if (newName && newName.trim()) db.prepare('UPDATE artists SET name = ? WHERE id = ?').run(newName.trim(), targetId)
    })
    tx()
    scanner.artistsChanged()
    return true
  })

  ipcMain.handle('rename-artist', (_e, artistId: number, name: string) => {
    if (!name || !name.trim()) return false
    db.prepare('UPDATE artists SET name = ?, image_checked = 0 WHERE id = ?').run(name.trim(), artistId)
    return true
  })


  /* ------------------- חיפוש בתיקיות ובשירים (סרגל הצד) ------------------- */
  // אינדקס כל התיקיות (כולל תתי-תיקיות בכל עומק) עם מספר השירים בכל אחת. נבנה מחדש רק כשהספרייה משתנה.
  const getDirIndex = () => {
    const k = db.prepare('SELECT COUNT(*) AS c, MAX(id) AS m FROM tracks').get()
    const key = `${k.c}|${k.m}`
    if (dirIdx?.key === key) return dirIdx.dirs
    const roots = getRoots()
    const dirs = new Map<string, number>()
    for (const r of db.prepare('SELECT file_path FROM tracks').iterate() as Iterable<{ file_path: string }>) {
      let d = path.dirname(r.file_path)
      const root = roots.find((rt) => d === rt || d.startsWith(withSep(rt)))
      for (;;) { // עולים מהתיקייה של השיר עד לשורש (כולל), וסופרים בכל שלב
        dirs.set(d, (dirs.get(d) || 0) + 1)
        if (!root || d === root) break
        const up = path.dirname(d)
        if (up === d) break
        d = up
      }
    }
    dirIdx = { key, dirs }
    return dirs
  }
  ipcMain.handle('search-library', (_e, query: string) => {
    const q = (query || '').trim().toLowerCase()
    if (!q) return { folders: [], tracks: [] }
    const variants = queryVariants(q)
    const folders: { path: string; name: string; parent: string; track_count: number; rank: number }[] = []
    for (const typos of [false, true]) {
      for (const [d, n] of getDirIndex()) {
        const name = path.basename(d) || d
        const sc = matchScore(variants, [P(name)], typos)
        if (sc > 0) folders.push({ path: d, name, parent: path.basename(path.dirname(d)), track_count: n, rank: -sc })
      }
      if (folders.length >= 5) break
      folders.length = 0
    }
    folders.sort((a, b) => a.rank - b.rank || b.track_count - a.track_count || a.path.length - b.path.length)
    const tracks = fuzzyFilter(q, searchData().tracks, (t) => [P(t.title), P(t.artist_name)], 150)
    return { folders: folders.slice(0, 60).map(({ rank, ...f }) => f), tracks }
  })

  /* ------------------------------ סייר תיקיות ------------------------------ */
  ipcMain.handle('browse-folder', (_e, dir: string | null) => {
    const sep = path.sep
    const roots = getRoots()
    if (!dir) {
      const folders = roots.map((r) => ({ name: rootName(r), path: r, track_count: countUnder(r) }))
      return { path: null, root: null, sep, folders, tracks: [], total_tracks: folders.reduce((s, f) => s + f.track_count, 0) }
    }
    const root = roots.find((r) => dir === r || dir.startsWith(withSep(r))) ?? null
    const prefix = withSep(dir)
    const rows = tracksUnder(dir)
    const sub = new Map<string, number>()
    const direct: any[] = []
    for (const t of rows) {
      const rel: string = t.file_path.slice(prefix.length)
      const i = rel.indexOf(sep)
      if (i === -1) direct.push(t)
      else { const name = rel.slice(0, i); sub.set(name, (sub.get(name) || 0) + 1) }
    }
    const folders = [...sub.entries()]
      .map(([name, count]) => ({ name, path: prefix + name, track_count: count }))
      .sort((a, b) => collator.compare(a.name, b.name))
    direct.sort((a, b) => collator.compare(path.basename(a.file_path), path.basename(b.file_path)))
    return { path: dir, root, sep, folders, tracks: direct, total_tracks: rows.length }
  })

  // recursive=true: כל התיקייה כולל תתי-תיקיות. false: רק הקבצים שבתיקייה עצמה
  ipcMain.handle('get-folder-tracks', (_e, dir: string, recursive: boolean) => {
    const prefix = withSep(dir)
    const rows = tracksUnder(dir)
    const list = recursive ? rows : rows.filter((t) => !t.file_path.slice(prefix.length).includes(path.sep))
    return list.sort((a, b) => collator.compare(a.file_path.slice(prefix.length), b.file_path.slice(prefix.length)))
  })

  ipcMain.handle('remove-root', async (_e, rootPath: string) => {
    db.prepare(`DELETE FROM tracks WHERE file_path LIKE ? ESCAPE '!'`).run(likeEsc(withSep(rootPath)) + '%')
    db.prepare('DELETE FROM library_roots WHERE path = ?').run(rootPath)
    const orphans = db
      .prepare('SELECT id, image_path FROM artists WHERE id NOT IN (SELECT DISTINCT artist_id FROM tracks WHERE artist_id IS NOT NULL)')
      .all() as any[]
    for (const o of orphans) {
      await removeOldImage(o.image_path)
      db.prepare('DELETE FROM playlist_artists WHERE artist_id = ?').run(o.id)
      db.prepare('DELETE FROM artist_not_same WHERE a = ? OR b = ?').run(o.id, o.id)
      db.prepare('DELETE FROM artists WHERE id = ?').run(o.id)
      scanner.forgetArtist(o.id)
    }
    dirIdx = null
    return true
  })

  /* ------------------------------ פלייליסטים ------------------------------ */
  ipcMain.handle('get-playlists', () => {
    const pls = db.prepare('SELECT id, name FROM playlists ORDER BY created_at DESC, id DESC').all() as any[]
    const links = db.prepare('SELECT playlist_id, artist_id FROM playlist_artists').all() as any[]
    const counts = db
      .prepare('SELECT pa.playlist_id AS pid, COUNT(t.id) AS c FROM playlist_artists pa JOIN tracks t ON t.artist_id = pa.artist_id GROUP BY pa.playlist_id')
      .all() as any[]
    const cmap = new Map<number, number>(counts.map((r) => [r.pid, r.c]))
    return pls.map((p) => ({
      id: p.id,
      name: p.name,
      artist_ids: links.filter((l) => l.playlist_id === p.id).map((l) => l.artist_id),
      track_count: cmap.get(p.id) || 0,
    }))
  })

  ipcMain.handle('create-playlist', (_e, name: string, artistIds: number[]) => {
    const tx = db.transaction(() => {
      const info = db.prepare('INSERT INTO playlists (name, created_at) VALUES (?, ?)').run((name || '').trim() || 'פלייליסט חדש', Date.now())
      const id = Number(info.lastInsertRowid)
      const ins = db.prepare('INSERT OR IGNORE INTO playlist_artists (playlist_id, artist_id) VALUES (?, ?)')
      for (const a of artistIds || []) ins.run(id, a)
      return id
    })
    return tx()
  })

  ipcMain.handle('update-playlist', (_e, id: number, patch: { name?: string; artistIds?: number[] }) => {
    const tx = db.transaction(() => {
      if (patch.name && patch.name.trim()) db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(patch.name.trim(), id)
      if (patch.artistIds) {
        db.prepare('DELETE FROM playlist_artists WHERE playlist_id = ?').run(id)
        const ins = db.prepare('INSERT OR IGNORE INTO playlist_artists (playlist_id, artist_id) VALUES (?, ?)')
        for (const a of patch.artistIds) ins.run(id, a)
      }
    })
    tx()
    return true
  })

  ipcMain.handle('delete-playlist', (_e, id: number) => {
    db.prepare('DELETE FROM playlist_artists WHERE playlist_id = ?').run(id)
    db.prepare('DELETE FROM playlists WHERE id = ?').run(id)
    return true
  })

  ipcMain.handle('get-playlist-tracks', (_e, id: number) =>
    db
      .prepare(
        `${TRACK_SELECT} WHERE t.artist_id IN (SELECT artist_id FROM playlist_artists WHERE playlist_id = ?)
         ORDER BY a.name COLLATE NOCASE, t.album COLLATE NOCASE, t.track_no, t.title COLLATE NOCASE`,
      )
      .all(id),
  )

  /* --------------------- העברת שיר לאמן אחר / חדש --------------------- */
  ipcMain.handle('move-track', (_e, trackId: number, targetId: number | null, newName?: string) => {
    const t = db.prepare('SELECT artist_id FROM tracks WHERE id = ?').get(trackId) as any
    if (!t) return null
    let target: number | null = targetId
    if (target == null) {
      const name = cleanName(newName || '')
      if (!name) return null
      const key = normKey(name)
      const existing = (db.prepare('SELECT id, name FROM artists').all() as any[]).find((a) => normKey(a.name) === key)
      target = existing ? existing.id : Number(db.prepare('INSERT INTO artists (name) VALUES (?)').run(name).lastInsertRowid)
    }
    if (!db.prepare('SELECT 1 FROM artists WHERE id = ?').get(target)) return null
    const old: number = t.artist_id
    if (old === target) return { artistId: target }

    db.prepare('UPDATE tracks SET artist_id = ? WHERE id = ?').run(target, trackId)

    // אם לאמן הקודם לא נשארו שירים - מסירים אותו, והפלייליסטים שלו עוברים לאמן החדש
    const left = (db.prepare('SELECT COUNT(*) AS c FROM tracks WHERE artist_id = ?').get(old) as any).c
    if (left === 0) {
      const oldArtist = db.prepare('SELECT image_path FROM artists WHERE id = ?').get(old) as any
      db.prepare('UPDATE OR IGNORE playlist_artists SET artist_id = ? WHERE artist_id = ?').run(target, old)
      db.prepare('DELETE FROM playlist_artists WHERE artist_id = ?').run(old)
      db.prepare('DELETE FROM artist_not_same WHERE a = ? OR b = ?').run(old, old)
      db.prepare('DELETE FROM artists WHERE id = ?').run(old)
      scanner.forgetArtist(old)
      void removeOldImage(oldArtist?.image_path ?? null)
    }
    scanner.artistsChanged()
    return { artistId: target }
  })

  /* ------------------------------ ייצוא M3U ------------------------------ */
  ipcMain.handle('export-m3u', async (_e, trackIds: number[], name: string) => {
    if (!win || !trackIds?.length) return null
    const r = await dialog.showSaveDialog(win, {
      defaultPath: `${(name || 'playlist').replace(/[\\/:*?"<>|]/g, '_')}.m3u8`,
      filters: [{ name: 'M3U Playlist', extensions: ['m3u8', 'm3u'] }],
    })
    if (r.canceled || !r.filePath) return null
    const ph = trackIds.map(() => '?').join(',')
    const rows = db.prepare(`${TRACK_SELECT} WHERE t.id IN (${ph})`).all(...trackIds) as any[]
    const byId = new Map(rows.map((x) => [x.id, x]))
    const lines = ['#EXTM3U']
    for (const id of trackIds) {
      const t = byId.get(id)
      if (!t) continue
      lines.push(`#EXTINF:${t.duration || -1},${t.artist_name ? t.artist_name + ' - ' : ''}${t.title}`, t.file_path)
    }
    await fs.writeFile(r.filePath, lines.join('\n'), 'utf8')
    return r.filePath
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
