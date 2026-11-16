/*
 * טביעת אצבע של קובץ: גודל + SHA-1 של 64KB מאמצע הקובץ ו-64KB מהסוף (לא מההתחלה: שם יושבות התגיות ושינוי תגיות לא משנה את הטביעה).
 * פורמט: "<גודל בבתים>-<20 תווי hex>". זהה לקובץ זהה בבתים, גם אם שונה שמו, הועבר, או הועתק למכשיר אחר.
 * לא תואם קובץ שהומר/קודד מחדש (שם הבתים שונים).
 * חשוב: אותו אלגוריתם בדיוק נדרש באפליקציית האנדרואיד, כדי שאפשר יהיה להתאים שירים בין מכשירים.
 */
import fs from 'node:fs/promises'
import crypto from 'node:crypto'

const CHUNK = 65536

export async function fingerprintFile(file: string): Promise<string> {
  const fh = await fs.open(file, 'r')
  try {
    const { size } = await fh.stat()
    const h = crypto.createHash('sha1')
    const buf = Buffer.alloc(CHUNK)
    for (const pos of [Math.max(0, Math.floor(size / 2) - CHUNK / 2), Math.max(0, size - CHUNK)]) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, pos)
      h.update(buf.subarray(0, bytesRead))
    }
    return `${size}-${h.digest('hex').slice(0, 20)}`
  } finally {
    await fh.close()
  }
}
