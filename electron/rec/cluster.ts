/*
 * גילוי סגנונות אוטומטי (בלי סימון ידני): אשכול k-means כדורי על הווקטורים אחרי הפחתת הממוצע הכללי.
 * הפחתת הממוצע חשובה: לכל השירים יש מרכיב משותף גדול, ובלעדיו ההבדלים בין סגנונות מוצפים.
 * ליבה טהורה (בלי Electron/DB) כדי שאפשר יהיה להעתיק ל-Kotlin.
 *
 * מרחב "מרוכז": x' = x - mean, ומשתמשים בקוסינוס שלו. לכל מרכז c (באורך 1 במרחב הזה): cos(x', c) = (x·c - mean·c) / |x'|,
 * והמכנה זהה לכל המרכזים, ולכן הקצאה = argmax_c (x·c - mean·c).
 */
import { dot } from './core'

export interface Clusters {
  k: number
  assign: Int16Array          // אשכול לכל שיר
  cos: number[][]             // קוסינוס בין מרכזי האשכולות (במרחב המרוכז), k×k
  sizes: number[]
}

export function chooseK(n: number) { return Math.max(8, Math.min(30, Math.round(n / 400))) }

export async function kmeansSpherical(vecs: Float32Array, dims: number, n: number, k: number, opts: { iters?: number; sample?: number; rand?: () => number } = {}, tick?: () => Promise<void>): Promise<Clusters> {
  const iters = opts.iters ?? 15, sampleN = Math.min(n, opts.sample ?? 6000), rand = opts.rand ?? Math.random
  const row = (i: number) => vecs.subarray(i * dims, (i + 1) * dims)

  const mean = new Float32Array(dims)
  for (let i = 0; i < n; i++) { const v = row(i); for (let d = 0; d < dims; d++) mean[d] += v[d] }
  for (let d = 0; d < dims; d++) mean[d] /= n
  const mm = dot(mean, mean)
  const inv = new Float32Array(n)  // 1 / |x - mean|
  for (let i = 0; i < n; i++) inv[i] = 1 / Math.sqrt(Math.max(1e-9, 1 - 2 * dot(row(i), mean) + mm))

  // דגימה לאימון המרכזים
  const idx = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]] }
  const S = idx.slice(0, sampleN)
  const cosC = (a: number, b: number) => (dot(row(a), row(b)) - dot(row(a), mean) - dot(row(b), mean) + mm) * inv[a] * inv[b]

  // k-means++ (מרחק = 1 - קוסינוס מרוכז)
  const seeds = [S[Math.floor(rand() * S.length)]]
  const dmin = new Float32Array(S.length).fill(2)
  while (seeds.length < k) {
    const last = seeds[seeds.length - 1]; let tot = 0
    for (let j = 0; j < S.length; j++) { const d = 1 - cosC(S[j], last); if (d < dmin[j]) dmin[j] = d; tot += dmin[j] * dmin[j] }
    let r = rand() * tot, pick = S.length - 1
    for (let j = 0; j < S.length; j++) { r -= dmin[j] * dmin[j]; if (r <= 0) { pick = j; break } }
    seeds.push(S[pick])
    if (tick && seeds.length % 4 === 0) await tick()
  }
  const cent = new Float32Array(k * dims)
  const setCent = (c: number, sum: Float32Array, wsum: number) => { // c = normalize(sum - wsum*mean)
    let nn = 0; const o = c * dims
    for (let d = 0; d < dims; d++) { const v = sum[d] - wsum * mean[d]; cent[o + d] = v; nn += v * v }
    nn = Math.sqrt(nn) || 1; for (let d = 0; d < dims; d++) cent[o + d] /= nn
  }
  seeds.forEach((s, c) => { const sum = new Float32Array(row(s)); setCent(c, sum, 1) })
  const cm = new Float32Array(k)
  const refreshCm = () => { for (let c = 0; c < k; c++) cm[c] = dot(mean, cent.subarray(c * dims, (c + 1) * dims)) }
  const nearest = (i: number) => { let best = 0, bs = -Infinity; const v = row(i); for (let c = 0; c < k; c++) { const s = dot(v, cent.subarray(c * dims, (c + 1) * dims)) - cm[c]; if (s > bs) { bs = s; best = c } } return best }

  refreshCm()
  for (let it = 0; it < iters; it++) {
    const sums = Array.from({ length: k }, () => new Float32Array(dims)), w = new Float32Array(k), cnt = new Int32Array(k)
    for (let j = 0; j < S.length; j++) {
      const i = S[j], c = nearest(i), v = row(i), s = sums[c], wi = inv[i]
      for (let d = 0; d < dims; d++) s[d] += wi * v[d]
      w[c] += wi; cnt[c]++
      if (tick && j % 500 === 499) await tick()
    }
    for (let c = 0; c < k; c++) if (cnt[c] > 0) setCent(c, sums[c], w[c])
    refreshCm()
  }

  const assign = new Int16Array(n), sizes = new Array<number>(k).fill(0)
  for (let i = 0; i < n; i++) { const c = nearest(i); assign[i] = c; sizes[c]++; if (tick && i % 500 === 499) await tick() }
  const cos = Array.from({ length: k }, (_, a) => Array.from({ length: k }, (_, b) => dot(cent.subarray(a * dims, (a + 1) * dims), cent.subarray(b * dims, (b + 1) * dims))))
  return { k, assign, cos, sizes }
}

/** קנס על מעבר בין סגנונות: 0 באותו אשכול, עד maxPenalty באשכולות הכי רחוקים. ((1-cos)/2 בין 0 ל-1) */
export function clusterPenalty(cos: number[][], a: number, b: number, maxPenalty: number) {
  if (a < 0 || b < 0 || a === b) return 0
  return maxPenalty * Math.max(0, Math.min(1, (1 - cos[a][b]) / 2))
}
