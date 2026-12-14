package com.kauto.musicplayer;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.Process;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * ניתוח שירים בטלפון, ברקע: אותו מסלול כמו במחשב (scan-worker.ts) - פענוח ל-16kHz מונו, 40 קטעי mel, EffNet, ממוצע ונרמול.
 * רץ כשירות קדמי (התראה עם התקדמות) כדי שאנדרואיד לא יעצור אותו כשהמסך כבוי או כשהאפליקציה ברקע.
 * התוצאות נכתבות לקובץ (שורת JSON לשיר), והממשק אוסף אותן (drain) ושומר אותן אצלו. כך שום תוצאה לא הולכת לאיבוד
 * גם אם הממשק לא היה פעיל באותו רגע.
 */
public class AnalysisService extends Service {
    static final String CHANNEL = "kauto_analysis";
    static final Object LOCK = new Object();
    static volatile boolean running = false;
    static volatile boolean stopRequested = false;
    static volatile int done = 0, total = 0, failed = 0;
    static volatile String current = "", state = "idle", lastError = "";
    /** הניתוח הידני מחכה שהניתוח האוטומטי (בטעינה) יסיים את השיר הנוכחי */
    static volatile boolean waiting = false;
    /** "עצור" בזמן ההמתנה */
    static volatile boolean cancelWait = false;
    /** הגנה עצמית: מאנדרואיד 15 שירות מסוג dataSync מוגבל ל-6 שעות ביממה. עוצרים לפני כן; לחיצה נוספת ממשיכה מאיפה שעצרנו */
    static final long MAX_RUN_MS = (long) (5.5 * 60 * 60 * 1000);
    static final long MAX_WAIT_MS = 15 * 60 * 1000L;

    static File modelFile(Context c) { return new File(c.getFilesDir(), "effnet.onnx"); }
    static File jobFile(Context c) { return new File(c.getFilesDir(), "analysis-job.json"); }
    static File resultsFile(Context c) { return new File(c.getFilesDir(), "analysis-results.jsonl"); }
    /** עותק קבוע של כל התוצאות (לא מתרוקן): אם האחסון של הממשק נמחק (למשל בעדכון), הממשק משחזר ממנו את כל הניתוח שנעשה בטלפון */
    static File archiveFile(Context c) { File d = new File(c.getFilesDir(), "backup"); //noinspection ResultOfMethodCallIgnored
        d.mkdirs(); return new File(d, "analysis-archive.jsonl"); }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getAction())) { stopRequested = true; cancelWait = true; return START_NOT_STICKY; }
        // חובה לעבור לחזית מיד (אנדרואיד דורש תוך כמה שניות מ-startForegroundService)
        startInForeground("מתחיל ניתוח שירים…");
        synchronized (LOCK) {
            if (waiting || (running && !AutoAnalyzeWorker.active)) return START_NOT_STICKY; // כבר רץ, או כבר מחכה
            waiting = true;
            cancelWait = false;
        }
        new Thread(this::claimAndWork, "kauto-analysis").start();
        return START_NOT_STICKY;
    }

    /**
     * אם הניתוח האוטומטי רץ, מבקשים ממנו לעצור אחרי השיר הנוכחי ומחכים לו (עד 15 דקות), ורק אז מתחילים.
     * בעבר השירות עבר לחזית אבל לא התחיל לעבוד כשהניתוח האוטומטי עוד רץ, וההתראה "מתחיל ניתוח" נשארה תקועה.
     */
    private void claimAndWork() {
        boolean got = false;
        long until = System.currentTimeMillis() + MAX_WAIT_MS;
        try {
            while (!cancelWait && System.currentTimeMillis() < until) {
                synchronized (LOCK) {
                    if (!running) { running = true; got = true; break; }
                }
                if (AutoAnalyzeWorker.active) stopRequested = true;
                state = "waiting";
                try { Thread.sleep(250); } catch (InterruptedException ignored) { }
            }
        } finally {
            synchronized (LOCK) { waiting = false; }
        }
        if (got) {
            stopRequested = false;
            work();
            return;
        }
        state = cancelWait ? "stopped" : "error";
        if (!cancelWait) lastError = "הניתוח האוטומטי לא הסתיים בזמן. נסה שוב בעוד כמה דקות";
        cancelWait = false;
        MediaLibraryPlugin.emitAnalysis();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        stopSelf();
    }

    private Notification notif(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "ניתוח שירים", NotificationManager.IMPORTANCE_LOW));
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent stop = new Intent(this, AnalysisService.class).setAction("stop");
        PendingIntent ps = PendingIntent.getService(this, 2, stop, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle("ניתוח שירים לתור החכם").setContentText(text)
            .setContentIntent(pi).setOngoing(true).setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(null, "עצור", ps).build());
        if (total > 0) b.setProgress(total, done, false);
        return b.build();
    }

    private void startInForeground(String text) {
        Notification n = notif(text);
        if (Build.VERSION.SDK_INT >= 29) startForeground(2, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC); else startForeground(2, n);
    }

    private void updateNotif(String text) {
        try { ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(2, notif(text)); } catch (Exception ignored) { }
    }

    private void work() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        PowerManager.WakeLock wl = null;
        OrtSession session = null;
        state = "running"; lastError = ""; done = 0; failed = 0; total = 0; current = "";
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kauto:analysis");
            wl.acquire(12 * 60 * 60 * 1000L);

            JSONObject job = new JSONObject(new String(readAll(jobFile(this)), StandardCharsets.UTF_8));
            JSONArray list = job.getJSONArray("tracks");
            int maxSeconds = job.optInt("maxSeconds", 480), patches = job.optInt("patches", AudioCore.DEFAULT_PATCHES);
            total = list.length();
            MediaLibraryPlugin.emitAnalysis();

            OrtEnvironment env = OrtEnvironment.getEnvironment();
            final OrtSession[] ses = { openBestSession(this, env) };
            List<JSONObject> items = new ArrayList<>();
            for (int i = 0; i < list.length(); i++) items.add(list.getJSONObject(i));
            final long began = System.currentTimeMillis();
            final long[] lastUi = { 0 };
            final boolean[] timeUp = { false };
            try {
                analyzeAll(this, env, ses, items, maxSeconds, patches, new Sink() {
                    public boolean stop() {
                        if (System.currentTimeMillis() - began > MAX_RUN_MS) timeUp[0] = true;
                        return stopRequested || timeUp[0];
                    }
                    public void result(JSONObject t, JSONObject r) {
                        appendResult(r);
                        String st = r.optString("status");
                        if (!"done".equals(st) && !"flow".equals(st)) failed++;
                        done++;
                        long now = System.currentTimeMillis();
                        if (now - lastUi[0] > 1500 || done == total) {
                            lastUi[0] = now;
                            updateNotif(done + " מתוך " + total + (current.isEmpty() ? "" : " · " + current));
                            MediaLibraryPlugin.emitAnalysis();
                        }
                    }
                });
            } finally {
                session = ses[0];
            }
            state = stopRequested || timeUp[0] ? "stopped" : "done";
            if (timeUp[0]) lastError = "הניתוח נעצר אחרי 5.5 שעות (מגבלה של אנדרואיד). לחץ שוב כדי להמשיך מאיפה שעצר";
        } catch (Throwable e) {
            state = "error";
            lastError = String.valueOf(e.getMessage() != null ? e.getMessage() : e.toString());
        } finally {
            try { if (session != null) session.close(); } catch (Exception ignored) { }
            try { if (wl != null && wl.isHeld()) wl.release(); } catch (Exception ignored) { }
            running = false;
            current = "";
            MediaLibraryPlugin.emitAnalysis();
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
            stopSelf();
        }
    }

    static OrtSession openSession(OrtEnvironment env, File model, int threads) throws Exception {
        return openSession(env, model, threads, false);
    }
    static OrtSession openSession(OrtEnvironment env, File model, int threads, boolean xnnpack) throws Exception {
        if (!model.exists()) throw new IllegalStateException("קובץ המודל לא נמצא. בחר את effnet.onnx בהגדרות הניתוח");
        OrtSession.SessionOptions so = new OrtSession.SessionOptions();
        int n = Math.max(1, Math.min(4, threads));
        if (xnnpack) {
            java.util.Map<String, String> o = new java.util.HashMap<>();
            o.put("intra_op_num_threads", String.valueOf(n));
            so.addXnnpack(o);
            so.setIntraOpNumThreads(1); // לפי ההמלצה: XNNPACK מנהל את התהליכים שלו
            so.addConfigEntry("session.intra_op.allow_spinning", "0");
        } else so.setIntraOpNumThreads(n);
        so.setInterOpNumThreads(1);
        return env.createSession(model.getAbsolutePath(), so);
    }
    /** פתיחת המודל עם המנוע שנבחר בבדיקה (אם כבר נבדק במכשיר הזה) */
    static OrtSession openBestSession(Context c, OrtEnvironment env) throws Exception {
        File model = modelFile(c);
        boolean xnn = "xnn".equals(c.getSharedPreferences("kauto", MODE_PRIVATE).getString("ortEp-" + model.length(), ""));
        if (xnn) { try { return openSession(env, model, bestThreads(), true); } catch (Throwable ignored) { /* חוזרים לרגיל */ } }
        return openSession(env, model, bestThreads(), false);
    }

    /** הרצת המודל על קטעים, ממוצע ונרמול: כמו embed() ב-scan-worker.ts (8 קטעים בכל הרצה) */
    static float[][] embed(OrtEnvironment env, OrtSession session, float[] patchesMel, int count) throws Exception {
        final int BATCH = 8, P = AudioCore.PATCH * AudioCore.BANDS;
        double[] embSum = new double[AudioCore.EMB_DIMS], actSum = new double[AudioCore.ACT_DIMS];
        List<String> names = new ArrayList<>(session.getOutputNames());
        int ie = names.indexOf("embeddings"), ia = names.indexOf("activations");
        if (ie < 0) throw new IllegalStateException("למודל אין פלט embeddings: זה לא המודל של המחשב (effnet.onnx)");
        for (int o = 0; o < count; o += BATCH) {
            int n = Math.min(BATCH, count - o);
            FloatBuffer fb = FloatBuffer.wrap(patchesMel, o * P, n * P).slice();
            try (OnnxTensor in = OnnxTensor.createTensor(env, fb, new long[] { n, AudioCore.PATCH, AudioCore.BANDS });
                 OrtSession.Result res = session.run(Collections.singletonMap("melspectrogram", in))) {
                float[][] e = (float[][]) res.get(ie).getValue();
                for (int i = 0; i < n; i++) for (int d = 0; d < AudioCore.EMB_DIMS; d++) embSum[d] += e[i][d];
                if (ia >= 0) {
                    float[][] a = (float[][]) res.get(ia).getValue();
                    for (int i = 0; i < n; i++) for (int d = 0; d < AudioCore.ACT_DIMS; d++) actSum[d] += a[i][d];
                }
            }
        }
        float[] vec = AudioCore.finalizeEmbedding(embSum, count);
        float[] act = null;
        if (ia >= 0) { act = new float[AudioCore.ACT_DIMS]; for (int d = 0; d < act.length; d++) act[d] = (float) (actSum[d] / count); }
        return new float[][] { vec, act };
    }

    /** שלב א של שיר (בלי המודל): פענוח, קטעים, ומאפייני הרמוניה/הופעה/זרימה. mel = null אם אין צורך במודל (דילוג, שגיאה, "רק זרימה") */
    static final class Prepared { JSONObject r; float[] mel; int count; long t0; }

    static Prepared prepare(AudioCore.Mel mel, JSONObject t, int maxSeconds, int patches) {
        Prepared p = new Prepared();
        JSONObject r = new JSONObject();
        p.r = r; p.t0 = System.currentTimeMillis();
        try {
            r.put("id", t.optLong("id"));
            r.put("key", t.optString("key"));
            String path = t.getString("path");
            r.put("fp", fingerprint(path));
            // כמו במחשב: פענוח עד הסף + שנייה. אם יצא ארוך מהסף, השיר ארוך מדי (גם כשהמשך בתגית שגוי)
            Decoded d = decode(path, maxSeconds + 1);
            float seconds = d.n / (float) AudioCore.SAMPLE_RATE;
            r.put("dur", seconds);
            r.put("decodeMs", System.currentTimeMillis() - p.t0);
            if (seconds > maxSeconds) { r.put("status", "skipped_long"); return p; }
            if (t.optBoolean("flowOnly")) {
                float[] fl = AudioCore.flowFeatures(d.samples, d.n);
                r.put("status", "flow");
                if (fl != null) r.put("flow", b64(fl));
                return p;
            }
            // בחירת קטעים חכמה (כמו במחשב, גרסה 2)
            int[] starts = AudioCore.patchStartsSmart(d.samples, d.n, patches);
            if (starts.length == 0) { r.put("status", "skipped_short"); return p; }
            float[] melBuf = new float[starts.length * AudioCore.PATCH * AudioCore.BANDS];
            for (int i = 0; i < starts.length; i++) AudioCore.buildPatch(d.samples, d.n, starts[i], mel, melBuf, i * AudioCore.PATCH * AudioCore.BANDS);
            // פרופיל הרמוני (רבעי טונים) מאותם קטעים, זהה ל-core.ts
            try { float[] h = AudioCore.harmonyProfile(d.samples, d.n, starts); if (h != null) r.put("harm", b64(h)); } catch (Throwable ignored) { }
            // מאפייני הופעה חיה (רעש קהל בקצוות וכו'), זהה ל-live.ts
            try { float[] lv = AudioCore.liveFeatures(d.samples, d.n); if (lv != null) r.put("live", b64(lv)); } catch (Throwable ignored) { }
            // זרימה: התחלה וסוף אמיתיים, דעיכה, קצב ועוצמה (למעבר רך חכם ולסידור התור), זהה ל-flow.ts
            try { float[] fl = AudioCore.flowFeatures(d.samples, d.n); if (fl != null) r.put("flow", b64(fl)); } catch (Throwable ignored) { }
            p.mel = melBuf; p.count = starts.length;
        } catch (Throwable e) {
            try { r.put("status", "error"); r.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e.toString())); } catch (Exception ignored) { }
        }
        return p;
    }

    /** שלב ב: הרצת המודל על הקטעים שהוכנו */
    static JSONObject finish(OrtEnvironment env, OrtSession session, Prepared p) {
        JSONObject r = p.r;
        if (p.mel == null) return r;
        try {
            float[][] out = embed(env, session, p.mel, p.count);
            r.put("status", "done");
            r.put("patches", p.count);
            r.put("vec", b64(out[0]));
            if (out[1] != null) r.put("act", b64(out[1]));
            r.put("ms", System.currentTimeMillis() - p.t0);
        } catch (Throwable e) {
            try { r.put("status", "error"); r.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e.toString())); } catch (Exception ignored) { }
        }
        p.mel = null;
        return r;
    }

    static JSONObject analyzeOne(OrtEnvironment env, OrtSession session, AudioCore.Mel mel, JSONObject t, int maxSeconds, int patches) {
        return finish(env, session, prepare(mel, t, maxSeconds, patches));
    }

    /** מה עושים עם כל תוצאה, ומתי לעצור */
    interface Sink { boolean stop(); void result(JSONObject t, JSONObject r); }

    /**
     * ניתוח רשימה "בצנרת": בזמן שהמודל רץ על שיר אחד, תהליך נוסף כבר מפענח ומכין את השיר הבא.
     * כך הזמן לשיר הוא בערך הארוך מבין הפענוח וההרצה (ולא הסכום שלהם). התוצאות זהות לניתוח רגיל.
     */
    static void analyzeAll(Context c, OrtEnvironment env, OrtSession[] session, List<JSONObject> items, int maxSeconds, int patches, Sink sink) throws Exception {
        java.util.concurrent.ExecutorService ex = java.util.concurrent.Executors.newSingleThreadExecutor((Runnable job) -> new Thread(() -> {
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
            job.run();
        }, "kauto-decode"));
        final AudioCore.Mel mel = new AudioCore.Mel();
        try {
            java.util.concurrent.Future<Prepared> next = items.isEmpty() ? null : submitPrepare(ex, mel, items.get(0), maxSeconds, patches);
            for (int i = 0; i < items.size() && next != null; i++) {
                if (sink.stop()) break;
                JSONObject t = items.get(i);
                Prepared p = next.get();
                next = i + 1 < items.size() && !sink.stop() ? submitPrepare(ex, mel, items.get(i + 1), maxSeconds, patches) : null;
                current = t.optString("title", "");
                if (p.mel != null) maybeCalibrate(c, env, session, p);
                sink.result(t, finish(env, session[0], p));
            }
        } finally {
            ex.shutdownNow();
        }
    }
    private static java.util.concurrent.Future<Prepared> submitPrepare(java.util.concurrent.ExecutorService ex, AudioCore.Mel mel, JSONObject t, int maxSeconds, int patches) {
        return ex.submit(() -> prepare(mel, t, maxSeconds, patches));
    }

    /** מספר התהליכים למודל: חצי מהליבות (השאר לפענוח ולשאר הטלפון), בין 2 ל-4 */
    static int bestThreads() {
        int cores = Runtime.getRuntime().availableProcessors();
        return Math.max(2, Math.min(4, cores / 2));
    }

    /**
     * פעם אחת לכל מודל: בודקים אם מנוע XNNPACK (מותאם למעבדי טלפון) מהיר יותר במכשיר הזה ונותן אותה תוצאה.
     * רק אם הוא מהיר ב-15% לפחות ומתאים כמעט לחלוטין (דמיון 0.9995) - עוברים אליו. ההחלטה נשמרת.
     */
    private static void maybeCalibrate(Context c, OrtEnvironment env, OrtSession[] session, Prepared p) {
        android.content.SharedPreferences sp = c.getSharedPreferences("kauto", MODE_PRIVATE);
        File model = modelFile(c);
        String key = "ortEp-" + model.length();
        String ep = sp.getString(key, "");
        if (!ep.isEmpty()) return;
        OrtSession x = null;
        String decision = "cpu";
        try {
            int n = Math.min(8, p.count);
            x = openSession(env, model, bestThreads(), true);
            float[] a = embed(env, session[0], p.mel, n)[0]; // חימום
            long t1 = System.nanoTime(); a = embed(env, session[0], p.mel, n)[0]; long cpu = System.nanoTime() - t1;
            float[] b = embed(env, x, p.mel, n)[0];
            long t2 = System.nanoTime(); b = embed(env, x, p.mel, n)[0]; long xnn = System.nanoTime() - t2;
            double dot = 0; for (int d = 0; d < a.length; d++) dot += a[d] * b[d];
            if (dot >= 0.9995 && xnn < cpu * 0.85) decision = "xnn";
            lastCalibration = "cpu " + cpu / 1000000 + "ms, xnnpack " + xnn / 1000000 + "ms, דמיון " + String.format(java.util.Locale.US, "%.5f", dot);
        } catch (Throwable e) {
            lastCalibration = "xnnpack לא זמין: " + e.getMessage();
        }
        if ("xnn".equals(decision)) { try { session[0].close(); } catch (Exception ignored) { } session[0] = x; }
        else if (x != null) { try { x.close(); } catch (Exception ignored) { } }
        sp.edit().putString(key, decision).putString("ortCalib", lastCalibration).apply();
    }
    static volatile String lastCalibration = "";

    static final class Decoded { float[] samples; int n; }

    /**
     * פענוח לקובץ PCM מונו 16kHz בזרימה: MediaExtractor + MediaCodec, מונו כמו ffmpeg -ac 1, והמרת קצב כמו ffmpeg -ar 16000.
     * עוצר אחרי limitSec שניות (כמו -t במחשב), כך שקובץ ענק לא ממלא את הזיכרון.
     */
    static Decoded decode(String path, int limitSec) throws Exception {
        MediaExtractor ex = new MediaExtractor();
        MediaCodec codec = null;
        try {
            ex.setDataSource(path);
            int track = -1;
            MediaFormat fmt = null;
            for (int i = 0; i < ex.getTrackCount(); i++) {
                MediaFormat f = ex.getTrackFormat(i);
                String mime = f.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) { track = i; fmt = f; break; }
            }
            if (track < 0) throw new IllegalStateException("אין ערוץ שמע בקובץ");
            ex.selectTrack(track);
            codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
            codec.configure(fmt, null, null, 0);
            codec.start();
            int rate = fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE) ? fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 44100;
            int ch = fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT) ? fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 2;
            int enc = AudioFormat.ENCODING_PCM_16BIT;
            int maxOut = limitSec * AudioCore.SAMPLE_RATE;
            AudioCore.Resampler rs = null;
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inEos = false, outEos = false;
            float[] mono = new float[0];
            float[] frame = new float[8];
            long started = System.currentTimeMillis();
            while (!outEos) {
                if (System.currentTimeMillis() - started > 120_000) throw new IllegalStateException("הפענוח לקח יותר מדי זמן");
                if (!inEos) {
                    int ii = codec.dequeueInputBuffer(10_000);
                    if (ii >= 0) {
                        ByteBuffer ib = codec.getInputBuffer(ii);
                        int sz = ex.readSampleData(ib, 0);
                        if (sz < 0) { codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM); inEos = true; }
                        else { codec.queueInputBuffer(ii, 0, sz, ex.getSampleTime(), 0); ex.advance(); }
                    }
                }
                int oi = codec.dequeueOutputBuffer(info, 10_000);
                if (oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat of = codec.getOutputFormat();
                    if (of.containsKey(MediaFormat.KEY_SAMPLE_RATE)) rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    if (of.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) ch = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    if (Build.VERSION.SDK_INT >= 24 && of.containsKey(MediaFormat.KEY_PCM_ENCODING)) enc = of.getInteger(MediaFormat.KEY_PCM_ENCODING);
                } else if (oi >= 0) {
                    if (rs == null) rs = new AudioCore.Resampler(rate, maxOut);
                    ByteBuffer ob = codec.getOutputBuffer(oi);
                    if (ob != null && info.size > 0) {
                        ob.position(info.offset); ob.limit(info.offset + info.size);
                        ByteBuffer le = ob.slice().order(ByteOrder.nativeOrder());
                        boolean isFloat = enc == AudioFormat.ENCODING_PCM_FLOAT;
                        int bytesPer = isFloat ? 4 : 2;
                        int frames = info.size / (bytesPer * ch);
                        if (mono.length < frames) mono = new float[frames];
                        if (frame.length < ch) frame = new float[ch];
                        for (int f = 0; f < frames; f++) {
                            for (int k = 0; k < ch; k++) frame[k] = isFloat ? le.getFloat() : le.getShort() / 32768f;
                            mono[f] = AudioCore.downmix(frame, ch);
                        }
                        rs.feed(mono, frames);
                    }
                    codec.releaseOutputBuffer(oi, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outEos = true;
                    if (rs.full()) break; // הגענו לסף: לא צריך לפענח יותר
                }
            }
            Decoded d = new Decoded();
            if (rs == null) { d.samples = new float[0]; d.n = 0; return d; }
            rs.finish();
            d.samples = rs.samples(); d.n = rs.count();
            return d;
        } finally {
            try { if (codec != null) { codec.stop(); codec.release(); } } catch (Exception ignored) { }
            try { ex.release(); } catch (Exception ignored) { }
        }
    }

    /** אותה טביעת אצבע כמו במחשב ובייבוא: "<גודל>-<20 תווי hex של SHA-1>" על 64KB מהאמצע ו-64KB מהסוף */
    static String fingerprint(String path) {
        final int CHUNK = 65536;
        try (RandomAccessFile f = new RandomAccessFile(new File(path), "r")) {
            long size = f.length();
            MessageDigest sha = MessageDigest.getInstance("SHA-1");
            byte[] buf = new byte[CHUNK];
            for (long pos : new long[] { Math.max(0L, size / 2 - CHUNK / 2), Math.max(0L, size - CHUNK) }) {
                f.seek(pos);
                int n = f.read(buf, 0, CHUNK);
                if (n > 0) sha.update(buf, 0, n);
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : sha.digest()) hex.append(String.format("%02x", b));
            return size + "-" + hex.substring(0, 20);
        } catch (Exception e) {
            return null;
        }
    }

    static String b64(float[] v) {
        ByteBuffer b = ByteBuffer.allocate(v.length * 4).order(ByteOrder.LITTLE_ENDIAN);
        for (float x : v) b.putFloat(x);
        return Base64.encodeToString(b.array(), Base64.NO_WRAP);
    }

    private void appendResult(JSONObject r) { appendResult(this, r); }

    static void appendResult(Context c, JSONObject r) {
        synchronized (LOCK) {
            byte[] line = (r.toString() + "\n").getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream o = new FileOutputStream(resultsFile(c), true)) {
                o.write(line);
            } catch (Exception ignored) { }
            // בדיקת התאמה למחשב ("cmp:") לא נשמרת בעותק הקבוע
            if (!r.optString("key").startsWith("cmp:")) {
                try (FileOutputStream o = new FileOutputStream(archiveFile(c), true)) { o.write(line); } catch (Exception ignored) { }
            }
        }
    }

    static byte[] readAll(File f) throws Exception {
        try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
            byte[] b = new byte[(int) r.length()];
            r.readFully(b);
            return b;
        }
    }

    /** מחזיר את כל התוצאות שנאספו ומרוקן את הקובץ */
    static List<String> drain(Context c) {
        List<String> out = new ArrayList<>();
        synchronized (LOCK) {
            File f = resultsFile(c);
            if (!f.exists()) return out;
            try {
                String s = new String(readAll(f), StandardCharsets.UTF_8);
                for (String line : s.split("\n")) if (!line.trim().isEmpty()) out.add(line);
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            } catch (Exception ignored) { }
        }
        return out;
    }
}
