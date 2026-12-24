/*
 * גיבוי של נתוני הטלפון באחסון הפרטי של האפליקציה (תיקיית files/backup, נשמרת בעדכונים).
 * האחסון של הדפדפן הפנימי (IndexedDB, localStorage) יכול להימחק במערכת - למשל בעדכון או כשנגמר מקום - ואז היה נמחק כל הניתוח.
 * כאן: אריזה של רשומות (כולל מערכים מספריים) לקובץ בינארי, וכתיבה/קריאה בגושים דרך התוסף.
 *
 * מבנה קובץ: "KBK1" | אורך כולל (4 בתים) | אורך JSON (4 בתים) | JSON | הנתונים הבינאריים ברצף.
 * ב-JSON כל מערך מוחלף ב-{"__b": [היסט, אורך, סוג]}. קובץ שאורכו לא תואם לכותרת (נכתב חלקית) נדחה.
 */

export interface BackupIO {
  write(name: string, data: string, append: boolean): Promise<unknown>
  read(name: string, offset: number, length: number): Promise<{ exists: boolean; size: number; data: string }>
}

const CHUNK = 3 * 1024 * 1024

export function bytesToB64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(u.subarray(i, i + 0x8000)))
  return btoa(s)
}
export function b64ToBytes(b: string): Uint8Array {
  const s = atob(b), u = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i)
  return u
}

type Typed = Uint8Array | Int8Array | Uint16Array | Int16Array | Int32Array | Uint32Array | Float32Array | Float64Array
const TYPES: Record<string, new (b: ArrayBuffer) => Typed> = { Uint8Array, Int8Array, Uint16Array, Int16Array, Int32Array, Uint32Array, Float32Array, Float64Array }

/** אריזה של רשומה (אובייקט עם ArrayBuffer / מערכים מספריים) לבתים */
export function pack(obj: unknown): Uint8Array {
  const parts: Uint8Array[] = []
  let off = 0
  const walk = (v: any): any => {
    if (v instanceof ArrayBuffer) { const u = new Uint8Array(v.slice(0)); parts.push(u); const r = { __b: [off, u.length, 'ArrayBuffer'] }; off += u.length; return r }
    if (ArrayBuffer.isView(v)) { const u = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)); parts.push(u); const r = { __b: [off, u.length, v.constructor.name] }; off += u.length; return r }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') { const o: any = {}; for (const [k, x] of Object.entries(v)) o[k] = walk(x); return o }
    return v
  }
  const json = new TextEncoder().encode(JSON.stringify(walk(obj)))
  const total = 12 + json.length + off
  const out = new Uint8Array(total), dv = new DataView(out.buffer)
  out.set([75, 66, 75, 49], 0) // KBK1
  dv.setUint32(4, total, true); dv.setUint32(8, json.length, true)
  out.set(json, 12)
  let p = 12 + json.length
  for (const u of parts) { out.set(u, p); p += u.length }
  return out
}

/** פתיחה של קובץ שנארז; null אם הקובץ פגום או חלקי */
export function unpack(bytes: Uint8Array): any {
  if (bytes.length < 12 || bytes[0] !== 75 || bytes[1] !== 66 || bytes[2] !== 75 || bytes[3] !== 49) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(4, true) !== bytes.length) return null
  const jl = dv.getUint32(8, true), base = 12 + jl
  let parsed: any
  try { parsed = JSON.parse(new TextDecoder().decode(bytes.subarray(12, base))) } catch { return null }
  const walk = (v: any): any => {
    if (v && typeof v === 'object' && !Array.isArray(v) && Array.isArray(v.__b) && Object.keys(v).length === 1) {
      const [o, n, t] = v.__b as [number, number, string]
      const buf = bytes.buffer.slice(bytes.byteOffset + base + o, bytes.byteOffset + base + o + n) as ArrayBuffer
      return t === 'ArrayBuffer' ? buf : new (TYPES[t] || Uint8Array)(buf)
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') { const r: any = {}; for (const [k, x] of Object.entries(v)) r[k] = walk(x); return r }
    return v
  }
  return walk(parsed)
}

/** כתיבת בתים לקובץ גיבוי, בגושים (עם הפסקות קטנות, כדי לא לתקוע את הממשק) */
export async function writeBytes(io: BackupIO, name: string, bytes: Uint8Array): Promise<void> {
  if (!bytes.length) { await io.write(name, '', false); return }
  for (let i = 0; i < bytes.length; i += CHUNK) {
    await io.write(name, bytesToB64(bytes.subarray(i, i + CHUNK)), i > 0)
    await new Promise((r) => setTimeout(r, 0))
  }
}

/** קריאת קובץ גיבוי שלם; null אם הוא לא קיים */
export async function readBytes(io: BackupIO, name: string): Promise<Uint8Array | null> {
  const first = await io.read(name, 0, CHUNK)
  if (!first.exists) return null
  const out = new Uint8Array(first.size)
  let off = 0
  let part = b64ToBytes(first.data)
  for (;;) {
    out.set(part, off); off += part.length
    if (off >= first.size || !part.length) break
    part = b64ToBytes((await io.read(name, off, CHUNK)).data)
  }
  return off === first.size ? out : null
}

/** קריאת קובץ שורות (טקסט) בגושים, שורה אחר שורה, בלי לטעון את כולו לזיכרון בבת אחת */
export async function readLines(io: BackupIO, name: string, onLines: (lines: string[]) => Promise<void>): Promise<boolean> {
  const dec = new TextDecoder()
  let off = 0, carry = '', size = -1
  for (;;) {
    const r = await io.read(name, off, CHUNK)
    if (!r.exists) return false
    size = r.size
    const bytes = b64ToBytes(r.data)
    off += bytes.length
    const text = carry + dec.decode(bytes, { stream: off < size })
    const lines = text.split('\n')
    carry = lines.pop() || ''
    const full = lines.filter((l) => l.trim())
    if (full.length) await onLines(full)
    if (off >= size || !bytes.length) break
  }
  if (carry.trim()) await onLines([carry])
  return true
}

/** float32 -> float16 (עיגול לקרוב), לגיבוי בחצי מקום. הדיוק (בערך 1/1000 יחסי) לא משנה את הדמיון בין שירים */
export function f32ToF16(src: ArrayBuffer): ArrayBuffer {
  const f = new Float32Array(src), out = new Uint16Array(f.length)
  const fb = new Float32Array(1), ib = new Uint32Array(fb.buffer)
  for (let i = 0; i < f.length; i++) {
    fb[0] = f[i]; const x = ib[0]
    const sign = (x >>> 16) & 0x8000, e = (x >>> 23) & 0xff, m = x & 0x7fffff
    let h: number
    if (e === 0xff) h = sign | 0x7c00 | (m ? 0x200 : 0) // אינסוף / NaN
    else {
      const ne = e - 127 + 15
      if (ne >= 0x1f) h = sign | 0x7c00
      else if (ne <= 0) {
        if (ne < -10) h = sign
        else { const mm = (m | 0x800000) >> (1 - ne); h = sign | ((mm + 0x1000) >> 13) }
      } else { h = sign | (ne << 10) | (m >> 13); if (m & 0x1000) h++ } // עיגול
    }
    out[i] = h
  }
  return out.buffer
}
