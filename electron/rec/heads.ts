/*
 * סיווגים נוספים ("ראשי סיווג") מעל וקטור הצליל של EffNet: מצב רוח, ריקודיות, קול/כלי, קול גברי/נשי, כלים וכו'.
 * הקבצים הרשמיים של Essentia הם גרף TensorFlow קפוא (.pb) עם קובץ .json לידו (שמות הקטגוריות).
 * הם רשתות קטנות (שכבה או שתיים), ולכן אין צורך ב-TensorFlow: כאן יש קורא קטן לפורמט (protobuf) ומריץ פשוט
 * לפעולות שבהן משתמשים: MatMul, BiasAdd, Relu, Softmax, Sigmoid, נרמול (Sub/Mul/Rsqrt/Add) וכו'.
 * הסיווג מחושב לכל קטע של השיר (כמו ב-Essentia), והממוצע נשמר.
 */

/* ------------------------------ protobuf מינימלי ------------------------------ */
class Reader {
  p = 0
  constructor(public b: Uint8Array, public end = b.length) {}
  varint(): number { let r = 0, m = 1, x: number; do { x = this.b[this.p++]; r += (x & 0x7f) * m; m *= 128 } while (x & 0x80); return r }
  bytes(): Uint8Array { const n = this.varint(), s = this.b.subarray(this.p, this.p + n); this.p += n; return s }
  skip(wt: number) { if (wt === 0) this.varint(); else if (wt === 1) this.p += 8; else if (wt === 2) { const n = this.varint(); this.p += n } /* לא p += varint(): p נקרא לפני האורך */ else if (wt === 5) this.p += 4; else throw new Error('protobuf: סוג שדה לא נתמך ' + wt) }
  *fields(): Generator<[number, number]> { while (this.p < this.end) { const k = this.varint(); yield [k >>> 3, k & 7] } }
}
const utf8 = (u: Uint8Array) => new TextDecoder().decode(u)

interface Tensor { shape: number[]; data: Float32Array }
interface Node { name: string; op: string; inputs: string[]; value?: Tensor; attr: Record<string, boolean> }

function parseShape(b: Uint8Array): number[] {
  const r = new Reader(b), dims: number[] = []
  for (const [f, wt] of r.fields()) {
    if (f === 2 && wt === 2) { const d = new Reader(r.bytes()); let size = 0; for (const [f2, w2] of d.fields()) { if (f2 === 1 && w2 === 0) { size = d.varint(); if (size > 2 ** 52) size = -1 } else d.skip(w2) } dims.push(size) }
    else r.skip(wt)
  }
  return dims
}
const DT_FLOAT = 1, DT_INT32 = 3
function parseTensor(b: Uint8Array): Tensor | undefined {
  const r = new Reader(b)
  let dtype = 0, shape: number[] = [], content: Uint8Array | null = null
  const fv: number[] = [], iv: number[] = []
  for (const [f, wt] of r.fields()) {
    if (f === 1 && wt === 0) dtype = r.varint()
    else if (f === 2 && wt === 2) shape = parseShape(r.bytes())
    else if (f === 4 && wt === 2) content = r.bytes()
    else if (f === 5 && wt === 2) { const s = r.bytes(); const dv = new DataView(s.buffer, s.byteOffset, s.byteLength); for (let i = 0; i + 4 <= s.length; i += 4) fv.push(dv.getFloat32(i, true)) }
    else if (f === 5 && wt === 5) { const dv = new DataView(r.b.buffer, r.b.byteOffset + r.p, 4); fv.push(dv.getFloat32(0, true)); r.p += 4 }
    else if (f === 7 && wt === 2) { const s = new Reader(r.bytes()); while (s.p < s.end) iv.push(s.varint() | 0) }
    else if (f === 7 && wt === 0) iv.push(r.varint() | 0)
    else r.skip(wt)
  }
  const n = shape.reduce((a, x) => a * Math.max(1, x), 1)
  let data: Float32Array
  if (dtype === DT_FLOAT) {
    if (content) { const c = content.slice(); data = new Float32Array(c.buffer, 0, c.byteLength / 4) }
    else { data = new Float32Array(n); for (let i = 0; i < n; i++) data[i] = fv.length ? fv[Math.min(i, fv.length - 1)] : 0 }
  } else if (dtype === DT_INT32) {
    if (content) { const c = content.slice(); data = Float32Array.from(new Int32Array(c.buffer, 0, c.byteLength / 4)) }
    else { data = new Float32Array(n); for (let i = 0; i < n; i++) data[i] = iv.length ? iv[Math.min(i, iv.length - 1)] : 0 }
  } else return undefined
  return { shape, data }
}
function parseNode(b: Uint8Array): Node {
  const r = new Reader(b)
  const n: Node = { name: '', op: '', inputs: [], attr: {} }
  for (const [f, wt] of r.fields()) {
    if (f === 1 && wt === 2) n.name = utf8(r.bytes())
    else if (f === 2 && wt === 2) n.op = utf8(r.bytes())
    else if (f === 3 && wt === 2) n.inputs.push(utf8(r.bytes()))
    else if (f === 5 && wt === 2) {
      // map<string, AttrValue>: key=1, value=2. AttrValue: b=5 (bool), tensor=8
      const e = new Reader(r.bytes()); let key = '', val: Uint8Array | null = null
      for (const [f2, w2] of e.fields()) { if (f2 === 1 && w2 === 2) key = utf8(e.bytes()); else if (f2 === 2 && w2 === 2) val = e.bytes(); else e.skip(w2) }
      if (val) {
        const a = new Reader(val)
        for (const [f3, w3] of a.fields()) {
          if (f3 === 8 && w3 === 2 && key === 'value') n.value = parseTensor(a.bytes())
          else if (f3 === 5 && w3 === 0) n.attr[key] = a.varint() !== 0
          else a.skip(w3)
        }
      }
    } else r.skip(wt)
  }
  return n
}
export function parseGraph(pb: Uint8Array): Map<string, Node> {
  const r = new Reader(pb), nodes = new Map<string, Node>()
  for (const [f, wt] of r.fields()) { if (f === 1 && wt === 2) { const n = parseNode(r.bytes()); nodes.set(n.name, n) } else r.skip(wt) }
  return nodes
}

/* ------------------------------ הרצה ------------------------------ */
// מטריצה = [שורות, עמודות] בסדר שורות; וקטור = [n]
interface Val { rows: number; cols: number; d: Float32Array }
const base = (s: string) => s.replace(/^\^/, '').replace(/:0$/, '')

function binary(a: Val, b: Val, f: (x: number, y: number) => number): Val {
  // שידור: [r,c] מול [c] / [1,c] / סקלר
  const big = a.d.length >= b.d.length ? a : b, out = new Float32Array(big.d.length)
  const A = a.d, B = b.d, n = out.length
  for (let i = 0; i < n; i++) out[i] = f(A.length === n ? A[i] : A[i % A.length], B.length === n ? B[i] : B[i % B.length])
  return { rows: big.rows, cols: big.cols, d: out }
}
const unary = (a: Val, f: (x: number) => number): Val => ({ rows: a.rows, cols: a.cols, d: a.d.map(f) })

export interface Head { name: string; classes: string[]; run: (x: Float32Array, rows: number) => Float32Array }

/** טעינת ראש סיווג מקובץ .pb (ומה-json שלידו: שמות הקטגוריות והפלטים). זורק שגיאה מובנת אם הגרף לא נתמך */
export function loadHead(name: string, pb: Uint8Array, meta: any): Head {
  const nodes = parseGraph(pb)
  const classes: string[] = Array.isArray(meta?.classes) ? meta.classes.map(String) : []
  const inName = base(meta?.schema?.inputs?.[0]?.name || [...nodes.values()].find((n) => n.op === 'Placeholder')?.name || '')
  const outs: any[] = meta?.schema?.outputs || []
  let outName = base((outs.find((o) => o.output_purpose === 'predictions') || outs[outs.length - 1] || {}).name || '')
  if (!nodes.has(outName)) {
    // בלי json: הפעולה האחרונה מסוג Softmax/Sigmoid
    const last = [...nodes.values()].filter((n) => n.op === 'Softmax' || n.op === 'Sigmoid').pop()
    outName = last?.name || ''
  }
  if (!nodes.has(inName) || !nodes.has(outName)) throw new Error(`${name}: לא נמצאו הכניסה/היציאה בגרף`)
  // בדיקה מראש שכל הפעולות בדרך נתמכות
  const OPS = new Set(['Placeholder', 'Const', 'Identity', 'StopGradient', 'Snapshot', 'MatMul', 'BiasAdd', 'Add', 'AddV2', 'Sub', 'Mul', 'RealDiv', 'Maximum', 'Minimum',
    'Relu', 'Relu6', 'Elu', 'Selu', 'LeakyRelu', 'Sigmoid', 'Tanh', 'Softmax', 'Rsqrt', 'Sqrt', 'Square', 'Neg', 'Reshape', 'Squeeze', 'ExpandDims'])
  const need = new Set<string>(), stack = [outName]
  while (stack.length) { const k = stack.pop()!; if (need.has(k)) continue; need.add(k); const n = nodes.get(k); if (!n) throw new Error(`${name}: חסר צומת ${k}`); if (!OPS.has(n.op)) throw new Error(`${name}: פעולה לא נתמכת ${n.op}`); for (const i of n.inputs) if (!i.startsWith('^')) stack.push(base(i)) }
  const constVal = (t: Tensor): Val => (t.shape.length === 2 ? { rows: t.shape[0], cols: t.shape[1], d: t.data } : { rows: 1, cols: t.data.length, d: t.data })
  const run = (x: Float32Array, rows: number): Float32Array => {
    const memo = new Map<string, Val>()
    const ev = (k: string): Val => {
      const hit = memo.get(k); if (hit) return hit
      const n = nodes.get(k)!
      const I = (j: number) => ev(base(n.inputs[j]))
      let v: Val
      switch (n.op) {
        case 'Placeholder': v = { rows, cols: x.length / rows, d: x }; break
        case 'Const': v = constVal(n.value!); break
        case 'Identity': case 'StopGradient': case 'Snapshot': case 'Reshape': case 'Squeeze': case 'ExpandDims': v = I(0); break
        case 'MatMul': {
          const A = I(0), B = I(1)
          const ta = !!n.attr.transpose_a, tb = !!n.attr.transpose_b
          const ar = ta ? A.cols : A.rows, ac = ta ? A.rows : A.cols, bc = tb ? B.rows : B.cols
          const out = new Float32Array(ar * bc)
          for (let i = 0; i < ar; i++) for (let k2 = 0; k2 < ac; k2++) {
            const a = ta ? A.d[k2 * A.cols + i] : A.d[i * A.cols + k2]
            if (a === 0) continue
            for (let j = 0; j < bc; j++) out[i * bc + j] += a * (tb ? B.d[j * B.cols + k2] : B.d[k2 * B.cols + j])
          }
          v = { rows: ar, cols: bc, d: out }; break
        }
        case 'BiasAdd': case 'Add': case 'AddV2': v = binary(I(0), I(1), (a, b) => a + b); break
        case 'Sub': v = binary(I(0), I(1), (a, b) => a - b); break
        case 'Mul': v = binary(I(0), I(1), (a, b) => a * b); break
        case 'RealDiv': v = binary(I(0), I(1), (a, b) => a / b); break
        case 'Maximum': v = binary(I(0), I(1), Math.max); break
        case 'Minimum': v = binary(I(0), I(1), Math.min); break
        case 'Relu': v = unary(I(0), (a) => (a > 0 ? a : 0)); break
        case 'Relu6': v = unary(I(0), (a) => Math.min(6, Math.max(0, a))); break
        case 'Elu': v = unary(I(0), (a) => (a > 0 ? a : Math.exp(a) - 1)); break
        case 'Selu': v = unary(I(0), (a) => 1.0507009873554805 * (a > 0 ? a : 1.6732632423543772 * (Math.exp(a) - 1))); break
        case 'LeakyRelu': v = unary(I(0), (a) => (a > 0 ? a : 0.2 * a)); break
        case 'Sigmoid': v = unary(I(0), (a) => 1 / (1 + Math.exp(-a))); break
        case 'Tanh': v = unary(I(0), Math.tanh); break
        case 'Rsqrt': v = unary(I(0), (a) => 1 / Math.sqrt(a)); break
        case 'Sqrt': v = unary(I(0), Math.sqrt); break
        case 'Square': v = unary(I(0), (a) => a * a); break
        case 'Neg': v = unary(I(0), (a) => -a); break
        case 'Softmax': {
          const a = I(0), out = new Float32Array(a.d.length)
          for (let i = 0; i < a.rows; i++) {
            let m = -Infinity; for (let j = 0; j < a.cols; j++) m = Math.max(m, a.d[i * a.cols + j])
            let s = 0; for (let j = 0; j < a.cols; j++) { const e = Math.exp(a.d[i * a.cols + j] - m); out[i * a.cols + j] = e; s += e }
            for (let j = 0; j < a.cols; j++) out[i * a.cols + j] /= s
          }
          v = { rows: a.rows, cols: a.cols, d: out }; break
        }
        default: throw new Error('פעולה לא נתמכת ' + n.op)
      }
      memo.set(k, v)
      return v
    }
    return ev(outName).d
  }
  // בדיקת עשן: הרצה על אפסים, ושמות קטגוריות לפי מספר היציאות
  const probe = run(new Float32Array(1280), 1)
  const k = probe.length
  const cls = classes.length === k ? classes : Array.from({ length: k }, (_, i) => classes[i] ?? String(i))
  return { name, classes: cls, run }
}

/** ממוצע הסיווג על כל הקטעים של שיר (embeddings: rows x 1280) */
export function headMean(h: Head, emb: Float32Array, rows: number): number[] {
  const p = h.run(emb, rows), k = p.length / rows, out = new Array(k).fill(0)
  for (let i = 0; i < rows; i++) for (let j = 0; j < k; j++) out[j] += p[i * k + j]
  return out.map((x) => Math.round((x / rows) * 1000) / 1000)
}

/* ------------------------------ מה הסיווגים אומרים ------------------------------ */
// שמות בעברית לקבצים הנפוצים (שם הקובץ מתחיל ב-) ולקטגוריות שלהם. קובץ אחר עדיין עובד, עם השמות מה-json
export const HEAD_LABELS: Record<string, { title: string; classes?: Record<string, string> }> = {
  mood_happy: { title: 'שמח', classes: { happy: 'שמח', non_happy: 'לא שמח' } },
  mood_sad: { title: 'עצוב', classes: { sad: 'עצוב', non_sad: 'לא עצוב' } },
  mood_relaxed: { title: 'רגוע', classes: { relaxed: 'רגוע', non_relaxed: 'לא רגוע' } },
  mood_aggressive: { title: 'סוער', classes: { aggressive: 'סוער', not_aggressive: 'לא סוער', non_aggressive: 'לא סוער' } },
  mood_party: { title: 'מסיבה', classes: { party: 'מסיבה', non_party: 'לא מסיבה' } },
  mood_acoustic: { title: 'אקוסטי', classes: { acoustic: 'אקוסטי', non_acoustic: 'לא אקוסטי' } },
  mood_electronic: { title: 'אלקטרוני', classes: { electronic: 'אלקטרוני', non_electronic: 'לא אלקטרוני' } },
  danceability: { title: 'ריקודי', classes: { danceable: 'ריקודי', not_danceable: 'לא ריקודי' } },
  voice_instrumental: { title: 'קול', classes: { voice: 'שירה', instrumental: 'כלי בלבד' } },
  gender: { title: 'קול השירה', classes: { male: 'גבר', female: 'אישה' } },
  tonal_atonal: { title: 'טונאלי', classes: { tonal: 'טונאלי', atonal: 'לא טונאלי' } },
}
export const headKey = (file: string) => file.replace(/\.(pb|json)$/i, '').replace(/-discogs-effnet.*$/i, '').replace(/-effnet.*$/i, '')
/** תוויות קצרות לשיר: לכל ראש בינארי - הקטגוריה החזקה אם מעל 0.6; לראש רב-קטגורי - עד 3 מעל 0.3 */
export function describeTags(tags: Record<string, number[]>, classesOf: Record<string, string[]>): string[] {
  const out: string[] = []
  for (const [k, p] of Object.entries(tags)) {
    const cls = classesOf[k] || [], lab = HEAD_LABELS[k]
    const name = (c: string) => lab?.classes?.[c] ?? c
    if (p.length === 2) { const i = p[0] >= p[1] ? 0 : 1; if (p[i] >= 0.6) out.push(`${name(cls[i] ?? String(i))} ${Math.round(p[i] * 100)}%`) }
    else p.map((v, i) => ({ v, i })).filter((x) => x.v >= 0.3).sort((a, b) => b.v - a.v).slice(0, 3).forEach((x) => out.push(`${name(cls[x.i] ?? String(x.i))} ${Math.round(x.v * 100)}%`))
  }
  return out
}

/* ------------------------------ תחנות לפי מצב רוח ------------------------------ */
const MOODS: [string, string, string][] = [
  ['mood_happy', 'happy', 'שירים שמחים'], ['mood_relaxed', 'relaxed', 'שירים רגועים'], ['mood_party', 'party', 'מסיבה'], ['danceability', 'danceable', 'לריקודים'],
  ['mood_sad', 'sad', 'שירים עצובים'], ['mood_aggressive', 'aggressive', 'סוערים'], ['mood_acoustic', 'acoustic', 'אקוסטי'], ['mood_electronic', 'electronic', 'אלקטרוני'],
]
/** לכל מצב רוח שיש לו קובץ סיווג: עד 5 שירים אקראיים מתוך 40 החזקים (לתחילת התור החכם), אם יש לפחות 8 שירים כאלה */
export function moodStations(tags: Map<number, Record<string, number[]>>, classes: Record<string, string[]>, ok: (id: number) => boolean): { name: string; count: number; ids: number[] }[] {
  const out: { name: string; count: number; ids: number[] }[] = []
  for (const [key, pos, name] of MOODS) {
    const ci = (classes[key] || []).indexOf(pos)
    if (ci < 0) continue
    const c: { id: number; p: number }[] = []
    for (const [id, t] of tags) { const p = t[key]?.[ci]; if (p != null && p >= 0.6 && ok(id)) c.push({ id, p }) }
    if (c.length < 8) continue
    const top = c.sort((a, b) => b.p - a.p).slice(0, 40)
    for (let i = top.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [top[i], top[j]] = [top[j], top[i]] }
    out.push({ name, count: c.length, ids: top.slice(0, 5).map((x) => x.id) })
  }
  return out
}
