package com.kauto.musicplayer;

/**
 * ליבת הניתוח בטלפון: תרגום שורה-שורה של electron/rec/core.ts (mel, פריימים, קטעים, ממוצע ווקטורים),
 * ובנוסף ממיר קצב דגימה (המחשב משתמש ב-ffmpeg -ar 16000; כאן עושים את אותו דבר בעצמנו).
 * אין כאן שום תלות באנדרואיד, כדי שאפשר יהיה לבדוק את הקובץ מול המחשב עם javac רגיל.
 * חובה: כל שינוי כאן חייב להישאר זהה ל-core.ts, אחרת הווקטורים מהטלפון לא יתאימו לווקטורים מהמחשב.
 */
public final class AudioCore {
    private AudioCore() { }

    public static final int SAMPLE_RATE = 16000;
    public static final int FRAME = 512;
    public static final int HOP = 256;
    public static final int BANDS = 96;
    public static final int PATCH = 128;
    public static final int PATCH_HOP = 62;
    public static final int EMB_DIMS = 1280;
    public static final int ACT_DIMS = 400;
    public static final int DEFAULT_PATCHES = 40;
    private static final double FMAX = 8000;

    /* ------------------------------- mel ------------------------------- */
    private static double slaneyMel(double f) {
        double fsp = 200.0 / 3, minLogHz = 1000, minLogMel = minLogHz / fsp, logstep = Math.log(6.4) / 27;
        return f >= minLogHz ? minLogMel + Math.log(f / minLogHz) / logstep : f / fsp;
    }

    private static double slaneyInv(double m) {
        double fsp = 200.0 / 3, minLogHz = 1000, minLogMel = minLogHz / fsp, logstep = Math.log(6.4) / 27;
        return m >= minLogMel ? minLogHz * Math.exp(logstep * (m - minLogMel)) : m * fsp;
    }

    /** כמו createMel ב-core.ts: פריים של 512 דגימות -> 96 ערכים. לא בטוח לשימוש מכמה תהליכונים במקביל. */
    public static final class Mel {
        private final double[] win = new double[FRAME], cosT = new double[FRAME / 2], sinT = new double[FRAME / 2];
        private final int[] rev = new int[FRAME];
        private final double[] re = new double[FRAME], im = new double[FRAME];
        private final int[] first = new int[BANDS];
        private final double[][] w = new double[BANDS][];
        private final float[] out = new float[BANDS];

        public Mel() {
            int N = FRAME;
            for (int i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)); // מכנה 511, לא 512
            for (int i = 0; i < N / 2; i++) { cosT[i] = Math.cos((2 * Math.PI * i) / N); sinT[i] = -Math.sin((2 * Math.PI * i) / N); }
            int bits = Integer.numberOfTrailingZeros(N);
            for (int i = 0; i < N; i++) {
                int r = 0;
                for (int b = 0; b < bits; b++) if ((i & (1 << b)) != 0) r |= 1 << (bits - 1 - b);
                rev[i] = r;
            }
            int nBins = N / 2 + 1;
            double binHz = (double) SAMPLE_RATE / N;
            double lo = slaneyMel(0), hi = slaneyMel(FMAX), step = (hi - lo) / (BANDS + 1);
            double[] edges = new double[BANDS + 2];
            for (int i = 0; i < BANDS + 2; i++) edges[i] = slaneyInv(lo + i * step);
            for (int b = 0; b < BANDS; b++) {
                double f0 = edges[b], f1 = edges[b + 1], f2 = edges[b + 2];
                int fst = -1;
                double[] tmp = new double[nBins];
                int cnt = 0;
                double area = 2 / (f2 - f0); // שטח 1 לכל משולש
                for (int j = 0; j < nBins; j++) {
                    double f = j * binHz, v = 0;
                    if (f > f0 && f <= f1) v = (f - f0) / (f1 - f0);
                    else if (f > f1 && f < f2) v = (f2 - f) / (f2 - f1);
                    if (v > 0) { if (fst < 0) fst = j; tmp[cnt++] = v * area; }
                }
                first[b] = Math.max(fst, 0);
                w[b] = java.util.Arrays.copyOf(tmp, cnt);
            }
        }

        /** המערך המוחזר משותף: להעתיק לפני הקריאה הבאה */
        public float[] apply(float[] frame) {
            int N = FRAME;
            for (int i = 0; i < N; i++) { int r = rev[i]; re[r] = frame[i] * win[i]; im[r] = 0; }
            for (int size = 2; size <= N; size <<= 1) {
                int half = size >> 1, stride = N / size;
                for (int s = 0; s < N; s += size) for (int k = 0; k < half; k++) {
                    double c = cosT[k * stride], sn = sinT[k * stride];
                    int a = s + k, bb = a + half;
                    double tr = re[bb] * c - im[bb] * sn, ti = re[bb] * sn + im[bb] * c;
                    re[bb] = re[a] - tr; im[bb] = im[a] - ti; re[a] += tr; im[a] += ti;
                }
            }
            for (int b = 0; b < BANDS; b++) {
                double[] wb = w[b];
                int f0 = first[b];
                double acc = 0;
                for (int k = 0; k < wb.length; k++) { int j = f0 + k; acc += wb[k] * (re[j] * re[j] + im[j] * im[j]); }
                out[b] = (float) Math.log10(10000 * acc + 1);
            }
            return out;
        }
    }

    /* --------------------------- פריימים וקטעים --------------------------- */
    public static int frameCount(int nSamples) {
        return nSamples < HOP ? 0 : (nSamples - HOP) / HOP + 1;
    }

    /** פריים i ממורכז: מתחיל בדגימה i*256-256, מחוץ לטווח = 0 */
    public static float[] frameAt(float[] samples, int n, int i, float[] buf) {
        int start = i * HOP - FRAME / 2;
        for (int j = 0; j < FRAME; j++) { int k = start + j; buf[j] = k >= 0 && k < n ? samples[k] : 0f; }
        return buf;
    }

    /** כמו patchStarts ב-core.ts (Math.round של JS = floor(x + 0.5)) */
    public static int[] patchStarts(int nFrames, int count) {
        int last = nFrames - PATCH;
        if (last < 0) return new int[0];
        if (count == 0) {
            int m = last / PATCH_HOP + 1;
            int[] s = new int[m];
            for (int k = 0; k < m; k++) s[k] = k * PATCH_HOP;
            return s;
        }
        if (count == 1) return new int[] { (int) Math.floor(last / 2.0 + 0.5) };
        int[] raw = new int[count];
        for (int i = 0; i < count; i++) raw[i] = (int) Math.floor(((double) i * last) / (count - 1) + 0.5);
        int[] tmp = new int[count];
        int m = 0;
        for (int i = 0; i < count; i++) if (i == 0 || raw[i] != raw[i - 1]) tmp[m++] = raw[i]; // שיר קצר: בלי קטעים כפולים
        return java.util.Arrays.copyOf(tmp, m);
    }

    /** בחירת קטעים חכמה (גרסה 2), זהה ל-patchStartsSmart ב-core.ts */
    public static int[] patchStartsSmart(float[] samples, int n, int count) {
        int nFrames = frameCount(n), last = nFrames - PATCH;
        if (last < 0) return new int[0];
        int W = n / 800;
        if (count <= 1 || W < 160) return patchStarts(nFrames, count);
        double[] db = new double[W];
        for (int w = 0; w < W; w++) { double e = 0; int o = w * 800; for (int i = 0; i < 800; i++) { double x = samples[o + i]; e += x * x; } db[w] = 10 * Math.log10(e / 800 + 1e-10); }
        double[] sorted = db.clone(); java.util.Arrays.sort(sorted);
        double ref = sorted[(int) Math.floor(0.95 * (W - 1))];
        if (ref < -70) return patchStarts(nFrames, count);
        double thr = Math.max(ref - 40, -70);
        int a = 0; while (a < W && db[a] < thr) a++;
        int b = W - 1; while (b > a && db[b] < thr) b--;
        long aS = (long) a * 800, bS = (long) (b + 1) * 800;
        long trim = Math.min((long) Math.floor(0.05 * (bS - aS)), 10L * SAMPLE_RATE);
        int lo = (int) Math.floor((aS + trim) / (double) HOP), hi = Math.min(last, (int) Math.floor((bS - trim) / (double) HOP) - PATCH);
        if (hi - lo < PATCH * 2) return patchStarts(nFrames, count);
        int m = (int) Math.floor(count * 1.25 + 0.5);
        final int[] cs = new int[m]; final double[] ce = new double[m];
        for (int k = 0; k < m; k++) {
            int st = lo + (int) Math.floor(((double) k * (hi - lo)) / (m - 1) + 0.5);
            int w0 = (int) Math.floor(((double) st * HOP) / 800), w1 = Math.min(W - 1, (int) Math.floor(((double) (st + PATCH) * HOP) / 800));
            double e = 0; for (int w = w0; w <= w1; w++) e += db[w];
            cs[k] = st; ce[k] = e / (w1 - w0 + 1);
        }
        Integer[] ord = new Integer[m];
        for (int k = 0; k < m; k++) ord[k] = k;
        java.util.Arrays.sort(ord, (x, y) -> ce[x] != ce[y] ? Double.compare(ce[x], ce[y]) : Integer.compare(x, y));
        boolean[] drop = new boolean[m];
        for (int k = 0; k < m - count; k++) drop[ord[k]] = true;
        int[] tmp = new int[m]; int c = 0;
        for (int k = 0; k < m; k++) if (!drop[k] && (c == 0 || cs[k] != tmp[c - 1])) tmp[c++] = cs[k];
        return java.util.Arrays.copyOf(tmp, c);
    }

    /** קטע mel בודד [128*96] לתוך out, מהמיקום outOffset */
    public static void buildPatch(float[] samples, int n, int startFrame, Mel mel, float[] out, int outOffset) {
        float[] fbuf = new float[FRAME];
        for (int f = 0; f < PATCH; f++) {
            float[] m = mel.apply(frameAt(samples, n, startFrame + f, fbuf));
            System.arraycopy(m, 0, out, outOffset + f * BANDS, BANDS);
        }
    }

    /** ממוצע embeddings של קטעים ונרמול L2 */
    public static float[] finalizeEmbedding(double[] sum, int nPatches) {
        float[] out = new float[sum.length];
        double norm = 0;
        for (int d = 0; d < sum.length; d++) { out[d] = (float) (sum[d] / nPatches); norm += (double) out[d] * out[d]; }
        norm = Math.sqrt(norm);
        if (norm == 0) norm = 1;
        for (int d = 0; d < out.length; d++) out[d] = (float) (out[d] / norm);
        return out;
    }

    /* ------------------------- מונו והמרת קצב דגימה ------------------------- */
    /**
     * מונו כמו ffmpeg -ac 1: בסטריאו (L+R)/√2 (נמדד: 0.707107 לכל ערוץ, לא ממוצע).
     * יותר משני ערוצים (נדיר במוזיקה): ממוצע כפול √2, כדי שהעוצמה תהיה באותו סדר גודל.
     */
    public static float downmix(float[] frame, int ch) {
        if (ch == 1) return frame[0];
        if (ch == 2) return (frame[0] + frame[1]) * 0.70710678f;
        float s = 0;
        for (int k = 0; k < ch; k++) s += frame[k];
        return s / ch * 1.41421356f;
    }

    /**
     * ממיר קצב דגימה בזרימה, בהגדרות ברירת המחדל של ffmpeg (libswresample): sinc עם חלון Kaiser (beta=9),
     * filter_size=32, cutoff=0.97. מסנן פוליפאזי מדויק לפי היחס הרציונלי בין הקצבים (למשל 44100:16000 = 441:160).
     * מקבל דגימות מונו בקצב המקור ומוסיף לפלט דגימות ב-16kHz, כך שאין צורך להחזיק את כל השיר בקצב המקור בזיכרון.
     */
    public static final class Resampler {
        private final int L, M;          // יחס הקצבים המצומצם: L דגימות קלט לכל M דגימות פלט
        private final float[][] coef;    // לכל פאזה: מקדמי המסנן
        private final int[] jmin;        // לכל פאזה: היסט הדגימה הראשונה ביחס ל-floor(מרכז)
        private final int reach;         // כמה דגימות קלט מימין למרכז צריך
        private final boolean passthrough;
        private float[] hist = new float[0]; // דגימות קלט שעדיין נחוצות
        private long histStart = 0;          // אינדקס (בקלט) של hist[0]
        private long nextOut = 0, inTotal = 0;
        private float[] out;
        private int outN = 0;
        private final int maxOut;

        public Resampler(int inRate, int maxOutSamples) {
            maxOut = maxOutSamples;
            out = new float[Math.max(16, Math.min(maxOutSamples, SAMPLE_RATE * 60))];
            passthrough = inRate == SAMPLE_RATE;
            int g = gcd(inRate, SAMPLE_RATE);
            L = inRate / g; M = SAMPLE_RATE / g;
            double factor = Math.min(1.0, (double) SAMPLE_RATE / inRate) * 0.97; // חיתוך ביחס לנייקוויסט של הקלט
            double half = Math.ceil(32 / factor) / 2;                          // חצי אורך המסנן, בדגימות קלט
            double i0b = besselI0(9);
            coef = new float[M][];
            jmin = new int[M];
            int r = 0;
            for (int p = 0; p < M; p++) {
                double frac = (double) p / M;                 // מיקום המרכז בתוך דגימת הקלט
                int j0 = (int) Math.ceil(frac - half), j1 = (int) Math.floor(frac + half);
                jmin[p] = j0;
                float[] c = new float[j1 - j0 + 1];
                for (int j = j0; j <= j1; j++) {
                    double x = j - frac, ax = Math.abs(x);
                    double sinc = ax < 1e-12 ? 1 : Math.sin(Math.PI * factor * x) / (Math.PI * factor * x);
                    double q = ax / half;
                    double win = q >= 1 ? 0 : besselI0(9 * Math.sqrt(1 - q * q)) / i0b;
                    c[j - j0] = (float) (factor * sinc * win);
                }
                coef[p] = c;
                r = Math.max(r, j1);
            }
            reach = r;
        }

        private static int gcd(int a, int b) { while (b != 0) { int t = a % b; a = b; b = t; } return a; }

        private static double besselI0(double x) {
            double sum = 1, term = 1, q = x * x / 4;
            for (int k = 1; k < 80; k++) { term *= q / ((double) k * k); sum += term; if (term < 1e-14 * sum) break; }
            return sum;
        }

        private void push(float v) {
            if (outN >= maxOut) return;
            if (outN == out.length) out = java.util.Arrays.copyOf(out, (int) Math.min(maxOut, (long) out.length * 2));
            out[outN++] = v;
        }

        /** מוסיף n דגימות מונו בקצב המקור */
        public void feed(float[] x, int n) {
            inTotal += n;
            if (passthrough) { for (int i = 0; i < n; i++) push(x[i]); return; }
            float[] h = new float[hist.length + n];
            System.arraycopy(hist, 0, h, 0, hist.length);
            System.arraycopy(x, 0, h, hist.length, n);
            hist = h;
            produce(false);
        }

        /** סוף הקלט: משלים את הפלט (אפסים אחרי הסוף), באורך ceil(קלט/יחס) כמו ffmpeg */
        public void finish() { if (!passthrough) produce(true); }

        public boolean full() { return outN >= maxOut; }

        private void produce(boolean flush) {
            long totalOut = (inTotal * M + L - 1) / L;
            while (outN < maxOut) {
                long num = nextOut * L;
                long ci = num / M;                  // floor(מרכז)
                int p = (int) (num % M);
                if (!flush && ci + reach >= inTotal) break; // חסרות עוד דגימות מימין
                if (flush && nextOut >= totalOut) break;
                float[] c = coef[p];
                long k0 = ci + jmin[p];
                int a = (int) (k0 - histStart);
                double acc = 0;
                int jStart = 0, jEnd = c.length;
                if (k0 < 0) jStart = (int) -k0;                                   // לפני תחילת השיר: אפסים
                if (k0 + jEnd > inTotal) jEnd = (int) Math.max(jStart, inTotal - k0); // אחרי הסוף: אפסים
                for (int j = jStart; j < jEnd; j++) acc += hist[a + j] * c[j];
                push((float) acc);
                nextOut++;
            }
            // משחררים דגימות קלט שכבר לא נחוצות
            long need = (nextOut * L) / M + jminMin() - 1;
            int drop = (int) Math.max(0, Math.min(hist.length, need - histStart));
            if (drop > 8192) {
                hist = java.util.Arrays.copyOfRange(hist, drop, hist.length);
                histStart += drop;
            }
        }

        private int jminMin() { int m = 0; for (int v : jmin) m = Math.min(m, v); return m; }

        public float[] samples() { return out; }
        public int count() { return outN; }
        public long inputSamples() { return inTotal; }
    }

    /* ------------------------ פרופיל הרמוני (רבעי טונים) ------------------------
     * תרגום מדויק של harmonyProfile ב-core.ts: 24 תאים לאוקטבה, חלונות 4096 בתוך אותם קטעים, נרמול לכל חלון,
     * ממוצע, הפחתת ממוצע ונרמול. חובה לשמור זהה ל-core.ts.
     */
    public static final int HARM_DIMS = 24;
    private static final int HN = 4096, HHOP = 2048;
    private static double[] hWin, hCos, hSin, hFr;
    private static int[] hRev, hB0, hB1;
    private static int hK0, hK1;

    private static synchronized void harmonyTables() {
        if (hWin != null) return;
        double[] win = new double[HN], cos = new double[HN / 2], sin = new double[HN / 2];
        int[] rev = new int[HN];
        for (int i = 0; i < HN; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (HN - 1));
        for (int i = 0; i < HN / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / HN); sin[i] = -Math.sin((2 * Math.PI * i) / HN); }
        int bits = Integer.numberOfTrailingZeros(HN);
        for (int i = 0; i < HN; i++) { int r = 0; for (int b = 0; b < bits; b++) if ((i & (1 << b)) != 0) r |= 1 << (bits - 1 - b); rev[i] = r; }
        int k0 = (int) Math.ceil((200.0 * HN) / SAMPLE_RATE), k1 = (int) Math.floor((4000.0 * HN) / SAMPLE_RATE);
        int[] b0 = new int[k1 + 1], b1 = new int[k1 + 1];
        double[] fr = new double[k1 + 1];
        for (int k = k0; k <= k1; k++) {
            double f = ((double) k * SAMPLE_RATE) / HN;
            double p = (24 * (Math.log(f / 440) / Math.log(2))) % 24;
            if (p < 0) p += 24;
            int lo = (int) Math.floor(p);
            b0[k] = lo % 24; b1[k] = (lo + 1) % 24; fr[k] = p - lo;
        }
        hCos = cos; hSin = sin; hRev = rev; hB0 = b0; hB1 = b1; hFr = fr; hK0 = k0; hK1 = k1;
        hWin = win;
    }

    /** null אם אין מספיק צליל */
    public static float[] harmonyProfile(float[] samples, int n, int[] starts) {
        harmonyTables();
        double[] re = new double[HN], im = new double[HN], acc = new double[24], v = new double[24];
        int frames = 0;
        for (int s : starts) {
            int a = Math.max(0, s * HOP - FRAME / 2), b = Math.min(n, (s + PATCH) * HOP);
            for (int t = a; t + HN <= b; t += HHOP) {
                for (int i = 0; i < HN; i++) { int r = hRev[i]; re[r] = samples[t + i] * hWin[i]; im[r] = 0; }
                for (int size = 2; size <= HN; size <<= 1) {
                    int half = size >> 1, stride = HN / size;
                    for (int st = 0; st < HN; st += size) for (int k = 0; k < half; k++) {
                        double c = hCos[k * stride], sn = hSin[k * stride];
                        int x = st + k, y = x + half;
                        double tr = re[y] * c - im[y] * sn, ti = re[y] * sn + im[y] * c;
                        re[y] = re[x] - tr; im[y] = im[x] - ti; re[x] += tr; im[x] += ti;
                    }
                }
                java.util.Arrays.fill(v, 0);
                for (int k = hK0; k <= hK1; k++) { double m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); v[hB0[k]] += m * (1 - hFr[k]); v[hB1[k]] += m * hFr[k]; }
                double sum = 0;
                for (int i = 0; i < 24; i++) sum += v[i];
                if (sum > 1e-6) { for (int i = 0; i < 24; i++) acc[i] += v[i] / sum; frames++; }
            }
        }
        if (frames == 0) return null;
        float[] out = new float[24];
        double mean = 0;
        for (int i = 0; i < 24; i++) mean += acc[i] / frames;
        mean /= 24;
        double nrm = 0;
        for (int i = 0; i < 24; i++) { double x = acc[i] / frames - mean; out[i] = (float) x; nrm += x * x; }
        nrm = Math.sqrt(nrm);
        if (nrm < 1e-9) return null;
        for (int i = 0; i < 24; i++) out[i] = (float) (out[i] / nrm);
        return out;
    }

    /* ------------------------ מאפייני הופעה חיה (זהה ל-live.ts) ------------------------ */
    public static final int LIVE_DIMS = 16;
    private static final int LFN = 1024, LFH = 512;
    private static double[] lWin, lCos, lSin; private static int[] lRev;
    private static final int LK0 = (int) Math.ceil((1000.0 * LFN) / SAMPLE_RATE), LK1 = (int) Math.floor((7000.0 * LFN) / SAMPLE_RATE);

    private static synchronized void liveTables() {
        if (lWin != null) return;
        double[] win = new double[LFN], cos = new double[LFN / 2], sin = new double[LFN / 2]; int[] rev = new int[LFN];
        for (int i = 0; i < LFN; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (LFN - 1));
        for (int i = 0; i < LFN / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / LFN); sin[i] = -Math.sin((2 * Math.PI * i) / LFN); }
        int bits = Integer.numberOfTrailingZeros(LFN);
        for (int i = 0; i < LFN; i++) { int r = 0; for (int b = 0; b < bits; b++) if ((i & (1 << b)) != 0) r |= 1 << (bits - 1 - b); rev[i] = r; }
        lCos = cos; lSin = sin; lRev = rev; lWin = win;
    }

    private static double pct(double[] a, int len, double q) {
        if (len == 0) return 0;
        double[] s = java.util.Arrays.copyOf(a, len);
        java.util.Arrays.sort(s);
        return s[(int) Math.floor(q * (len - 1))];
    }

    /** null לשיר קצר מ-4 שניות */
    public static float[] liveFeatures(float[] samples, int n) {
        int T = n >= LFN ? (n - LFN) / LFH + 1 : 0;
        if (T < 125) return null;
        liveTables();
        double[] re = new double[LFN], im = new double[LFN];
        double[] db = new double[T], flat = new double[T], high = new double[T], flux = new double[T];
        int introEnd = Math.min(T / 3, (int) Math.round((20.0 * SAMPLE_RATE) / LFH));
        int outroStart = T - Math.min(T / 3, (int) Math.round((25.0 * SAMPLE_RATE) / LFH));
        boolean[] has = new boolean[T];
        double[] prev = new double[LK1 + 1], cur = new double[LK1 + 1];
        int prevT = -2;
        int nb = LK1 - LK0 + 1;
        for (int t = 0; t < T; t++) {
            if (!(t < introEnd || t >= outroStart || (t - introEnd) % 8 < 2)) continue;
            has[t] = true;
            int o = t * LFH;
            for (int i = 0; i < LFN; i++) { int r = lRev[i]; re[r] = samples[o + i] * lWin[i]; im[r] = 0; }
            for (int size = 2; size <= LFN; size <<= 1) {
                int half = size >> 1, stride = LFN / size;
                for (int st = 0; st < LFN; st += size) for (int k = 0; k < half; k++) {
                    double c = lCos[k * stride], sn = lSin[k * stride]; int x = st + k, y = x + half;
                    double tr = re[y] * c - im[y] * sn, ti = re[y] * sn + im[y] * c;
                    re[y] = re[x] - tr; im[y] = im[x] - ti; re[x] += tr; im[x] += ti;
                }
            }
            double e = 0, eb = 0, lg = 0, sm = 0, fl = 0;
            for (int k = 2; k < LFN / 2; k++) {
                double p = re[k] * re[k] + im[k] * im[k];
                e += p;
                if (k >= LK0 && k <= LK1) {
                    eb += p; lg += Math.log(p + 1e-12);
                    double m = Math.sqrt(p); cur[k] = m; sm += m;
                    double d = m - prev[k]; if (d > 0) fl += d;
                }
            }
            db[t] = 10 * Math.log10(e / ((double) LFN * LFN) + 1e-12);
            flat[t] = Math.exp(lg / nb) / (eb / nb + 1e-12);
            high[t] = eb / (e + 1e-12);
            flux[t] = prevT == t - 1 ? fl / (sm + 1e-9) : -1;
            prevT = t;
            double[] sw = prev; prev = cur; cur = sw;
        }
        double[] tmp = new double[T]; int c0 = 0;
        for (int t = 0; t < T; t++) if (has[t]) tmp[c0++] = db[t];
        double peak = pct(tmp, c0, 0.95);
        double[][] R = { region(0, introEnd, has, db, flat, high, flux, peak), region(outroStart, T, has, db, flat, high, flux, peak),
            outroStart > introEnd ? region(introEnd, outroStart, has, db, flat, high, flux, peak) : region(0, T, has, db, flat, high, flux, peak) };
        int edge = (int) Math.round((3.0 * SAMPLE_RATE) / LFH);
        double edgeFloor = Math.min(relPct(0, Math.min(edge, T), has, db, peak), relPct(Math.max(0, T - edge), T, has, db, peak));
        double bodyFloor = relPct(introEnd, Math.max(introEnd + 1, outroStart), has, db, peak);
        float[] out = new float[LIVE_DIMS];
        double[] I = R[0], O = R[1], B = R[2];
        out[0] = (float) I[0]; out[1] = (float) O[0]; out[2] = (float) I[1]; out[3] = (float) O[1]; out[4] = (float) B[1];
        out[5] = (float) (I[1] - B[1]); out[6] = (float) (O[1] - B[1]);
        out[7] = (float) clipF(edgeFloor); out[8] = (float) clipF(bodyFloor);
        out[9] = (float) I[2]; out[10] = (float) O[2]; out[11] = (float) B[2];
        out[12] = (float) I[3]; out[13] = (float) O[3]; out[14] = (float) B[3];
        out[15] = (float) (Math.min(n / (double) SAMPLE_RATE, 600) / 600);
        return out;
    }

    private static double clipF(double v) { return Math.max(-1.5, Math.min(0, v / 60)); }

    private static double relPct(int a, int b, boolean[] has, double[] db, double peak) {
        double[] r = new double[Math.max(0, b - a)]; int c = 0;
        for (int t = a; t < b; t++) if (has[t]) r[c++] = db[t] - peak;
        return pct(r, c, 0.05);
    }

    /** {noise, flat, high, flux} */
    private static double[] region(int a, int b, boolean[] has, double[] db, double[] flat, double[] high, double[] flux, double peak) {
        double noise = 0, cnt = 0, f = 0, h = 0, x = 0, xc = 0, act = 0;
        for (int t = a; t < b; t++) {
            if (!has[t]) continue;
            cnt++;
            double rel = db[t] - peak;
            if (rel <= -60) continue;
            act++; f += flat[t]; h += high[t];
            if (flux[t] >= 0) { x += flux[t]; xc++; }
            if (flat[t] > 0.3 && rel > -40) noise++;
        }
        return new double[] { cnt > 0 ? noise / cnt : 0, act > 0 ? f / act : 0, act > 0 ? h / act : 0, xc > 0 ? x / xc : 0 };
    }

    /* ------------------------- זרימה (זהה ל-flow.ts) ------------------------- */
    public static final int FLOW_DIMS = 8;

    private static double medianOf(double[] a, int from, int to) {
        if (to <= from) return 0;
        double[] s = java.util.Arrays.copyOfRange(a, from, to);
        java.util.Arrays.sort(s);
        return s[(s.length - 1) >> 1];
    }

    /** [התחלה, סוף אמיתי, תחילת הדעיכה, קצב, ביטחון, עוצמת הגוף, התחלה ביחס לגוף, סוף ביחס לגוף]; null לשיר קצר/שקט */
    public static float[] flowFeatures(float[] samples, int n) {
        final int WIN = 800;
        int W = n / WIN;
        if (W < 160) return null;
        double[] db = new double[W];
        for (int w = 0; w < W; w++) {
            double e = 0; int o = w * WIN;
            for (int i = 0; i < WIN; i++) { double x = samples[o + i]; e += x * x; }
            db[w] = 10 * Math.log10(e / WIN + 1e-10);
        }
        double[] sorted = db.clone(); java.util.Arrays.sort(sorted);
        double ref = sorted[(int) Math.floor(0.95 * (W - 1))];
        if (ref < -70) return null;
        double thr = Math.max(ref - 40, -70);
        int a = 0; while (a < W && db[a] < thr) a++;
        int b = W - 1; while (b > a && db[b] < thr) b--;
        if (b - a < 100) return null;
        double start = a * (double) WIN / SAMPLE_RATE, end = (b + 1) * (double) WIN / SAMPLE_RATE;
        double body = medianOf(db, a, b + 1);
        final int S = 20;
        double[] sm = new double[W];
        double acc = 0;
        for (int w = 0; w < W; w++) { acc += db[w]; if (w >= S) acc -= db[w - S]; sm[w] = acc / Math.min(w + 1, S); }
        int lim = Math.max(a, b - 600);
        double bodyS = medianOf(sm, Math.min(a + S, b), b + 1);
        int f = b;
        while (f > lim && sm[f] < bodyS - 6) f--;
        if (f < b) { int lim2 = Math.max(lim, f - 240); int g = f; while (g > lim2 && sm[g] < bodyS - 1.5) g--; f = g; }
        f = Math.max(a, Math.min(b, f - (S >> 1)));
        double fade = f * (double) WIN / SAMPLE_RATE;
        if (end - fade < 1.5) fade = end;
        int ten = 200;
        double introRel = medianOf(db, a, Math.min(b + 1, a + ten)) - body;
        int fi = (int) Math.round(fade * SAMPLE_RATE / WIN);
        int to = Math.min(fi, b + 1);
        double outroRel = medianOf(db, Math.max(a, to - ten), Math.max(a + 1, to)) - body;
        double[] tp = tempo(samples, a * WIN, (b + 1) * WIN);
        return new float[] { (float) start, (float) end, (float) fade, (float) tp[0], (float) tp[1], (float) body, (float) introRel, (float) outroRel };
    }

    private static double[] tempo(float[] samples, int from, int to) {
        final int OHOP = 256, OWIN = 512;
        int maxLen = 60 * SAMPLE_RATE;
        if (to - from > maxLen) { int mid = (from + to) >> 1; from = mid - (maxLen >> 1); to = from + maxLen; }
        int T = (int) Math.floor((to - from - OWIN) / (double) OHOP);
        if (T < 400) return new double[] { 0, 0 };
        double[] le = new double[T];
        for (int t = 0; t < T; t++) {
            int o = from + t * OHOP; double e = 0;
            for (int i = 1; i < OWIN; i++) { double d = samples[o + i] - samples[o + i - 1]; e += d * d; }
            le[t] = Math.log(e + 1e-9);
        }
        double[] on = new double[T];
        for (int t = 1; t < T; t++) on[t] = Math.max(0, le[t] - le[t - 1]);
        final int M = 16;
        double[] det = new double[T];
        double s = 0;
        for (int t = 0; t < T; t++) { s += on[t]; if (t >= M) s -= on[t - M]; det[t] = on[t] - s / Math.min(t + 1, M); }
        double e0 = 0;
        for (int t = 0; t < T; t++) e0 += det[t] * det[t];
        if (e0 <= 0) return new double[] { 0, 0 };
        double fps = SAMPLE_RATE / (double) OHOP;
        int lo = (int) Math.floor(fps * 60 / 200), hi = (int) Math.ceil(fps * 60 / 60);
        double[] ac = new double[hi + 2];
        for (int L = lo - 1; L <= hi + 1; L++) { double x = 0; for (int t = L; t < T; t++) x += det[t] * det[t - L]; ac[L] = x / e0; }
        int best = -1; double bw = Double.NEGATIVE_INFINITY;
        for (int L = lo; L <= hi; L++) {
            double bpm = 60 * fps / L;
            double lg = Math.log(bpm / 120) / Math.log(2);
            double w = ac[L] * Math.exp(-0.5 * lg * lg);
            if (w > bw && ac[L] >= ac[L - 1] && ac[L] >= ac[L + 1]) { bw = w; best = L; }
        }
        if (best < 0) return new double[] { 0, 0 };
        double y0 = ac[best - 1], y1 = ac[best], y2 = ac[best + 1], den = y0 - 2 * y1 + y2;
        double off = den != 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0;
        double bpm = 60 * fps / (best + off);
        return new double[] { Math.round(bpm * 10) / 10.0, Math.max(0, Math.min(1, y1)) };
    }
}
