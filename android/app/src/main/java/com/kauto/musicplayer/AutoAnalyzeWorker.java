package com.kauto.musicplayer;

import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

import android.content.Context;
import android.os.Process;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.TimeUnit;

/**
 * ניתוח אוטומטי כשהטלפון בטעינה: המערכת מריצה את המשימה כל רבע שעה בערך, רק כשהטלפון מחובר לחשמל והסוללה לא חלשה.
 * כל ריצה מנתחת עד כ-8 דקות (המגבלה של משימת רקע) וממשיכה בפעם הבאה מאיפה שעצרה. בלי התראה קבועה.
 * רשימת השירים נכתבת מהממשק (auto-todo.json) ומתעדכנת בכל פתיחה; מה שנותח כאן נרשם ב-auto-done.txt כדי לא לחזור עליו,
 * והתוצאות נכתבות לאותו קובץ כמו הניתוח הרגיל, כך שהממשק אוסף אותן באותה דרך.
 */
public class AutoAnalyzeWorker extends Worker {
    static final String NAME = "kauto-auto-analyze";
    static volatile boolean active = false;
    static final long BUDGET_MS = 8 * 60 * 1000L;

    static File todoFile(Context c) { return new File(c.getFilesDir(), "auto-todo.json"); }
    static File doneFile(Context c) { return new File(c.getFilesDir(), "auto-done.txt"); }
    static boolean enabled(Context c) { return c.getSharedPreferences("kauto", Context.MODE_PRIVATE).getBoolean("autoAnalyze", false); }

    static void schedule(Context c, boolean on) {
        c.getSharedPreferences("kauto", Context.MODE_PRIVATE).edit().putBoolean("autoAnalyze", on).apply();
        WorkManager wm = WorkManager.getInstance(c);
        if (!on) { wm.cancelUniqueWork(NAME); return; }
        Constraints cons = new Constraints.Builder().setRequiresCharging(true).setRequiresBatteryNotLow(true).build();
        PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(AutoAnalyzeWorker.class, 15, TimeUnit.MINUTES).setConstraints(cons).build();
        wm.enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.KEEP, req);
    }

    /** כותב את רשימת השירים שנשארו; מהרשימה "נותחו כאן" נשארים רק מפתחות שעדיין ברשימה (השאר כבר נקלטו בממשק) */
    static void writeTodo(Context c, JSONObject job) throws Exception {
        Set<String> keys = new HashSet<>();
        JSONArray list = job.getJSONArray("tracks");
        for (int i = 0; i < list.length(); i++) keys.add(list.getJSONObject(i).optString("key"));
        synchronized (AnalysisService.LOCK) {
            try (FileOutputStream o = new FileOutputStream(todoFile(c))) { o.write(job.toString().getBytes(StandardCharsets.UTF_8)); }
            Set<String> done = readDone(c);
            done.retainAll(keys);
            StringBuilder sb = new StringBuilder();
            for (String k : done) sb.append(k).append('\n');
            try (FileOutputStream o = new FileOutputStream(doneFile(c))) { o.write(sb.toString().getBytes(StandardCharsets.UTF_8)); }
        }
    }

    static Set<String> readDone(Context c) {
        Set<String> s = new HashSet<>();
        try {
            File f = doneFile(c);
            if (f.exists()) for (String line : new String(AnalysisService.readAll(f), StandardCharsets.UTF_8).split("\n")) if (!line.isEmpty()) s.add(line);
        } catch (Exception ignored) { }
        return s;
    }

    private static void appendDone(Context c, String key) {
        synchronized (AnalysisService.LOCK) {
            try (FileOutputStream o = new FileOutputStream(doneFile(c), true)) { o.write((key + "\n").getBytes(StandardCharsets.UTF_8)); } catch (Exception ignored) { }
        }
    }

    public AutoAnalyzeWorker(@NonNull Context context, @NonNull WorkerParameters params) { super(context, params); }

    @NonNull
    @Override
    public Result doWork() {
        Context c = getApplicationContext();
        if (!enabled(c) || !AnalysisService.modelFile(c).exists() || !todoFile(c).exists()) return Result.success();
        synchronized (AnalysisService.LOCK) {
            if (AnalysisService.running || AnalysisService.waiting) return Result.success(); // ניתוח ידני רץ כבר, או מחכה להתחיל
            AnalysisService.running = true;
        }
        active = true;
        AnalysisService.stopRequested = false;
        AnalysisService.state = "auto"; AnalysisService.lastError = ""; AnalysisService.done = 0; AnalysisService.failed = 0; AnalysisService.current = "";
        Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND);
        OrtSession session = null;
        long deadline = System.currentTimeMillis() + BUDGET_MS;
        try {
            JSONObject job = new JSONObject(new String(AnalysisService.readAll(todoFile(c)), StandardCharsets.UTF_8));
            JSONArray list = job.getJSONArray("tracks");
            int maxSeconds = job.optInt("maxSeconds", 480), patches = job.optInt("patches", AudioCore.DEFAULT_PATCHES);
            // לא חוזרים על שירים שנותחו כאן, או שתוצאתם ממתינה בקובץ התוצאות
            Set<String> skip = readDone(c);
            synchronized (AnalysisService.LOCK) {
                File rf = AnalysisService.resultsFile(c);
                if (rf.exists()) for (String line : new String(AnalysisService.readAll(rf), StandardCharsets.UTF_8).split("\n")) {
                    try { if (!line.trim().isEmpty()) skip.add(new JSONObject(line).optString("key")); } catch (Exception ignored) { }
                }
            }
            int left = 0;
            for (int i = 0; i < list.length(); i++) if (!skip.contains(list.getJSONObject(i).optString("key"))) left++;
            AnalysisService.total = left;
            if (left == 0) return Result.success();
            MediaLibraryPlugin.emitAnalysis();
            OrtEnvironment env = OrtEnvironment.getEnvironment();
            final OrtSession[] ses = { AnalysisService.openBestSession(c, env) };
            java.util.List<JSONObject> items = new java.util.ArrayList<>();
            for (int i = 0; i < list.length(); i++) { JSONObject t = list.getJSONObject(i); if (!skip.contains(t.optString("key"))) items.add(t); }
            final long[] lastUi = { 0 };
            try {
                AnalysisService.analyzeAll(c, env, ses, items, maxSeconds, patches, new AnalysisService.Sink() {
                    public boolean stop() { return isStopped() || AnalysisService.stopRequested || System.currentTimeMillis() > deadline || !enabled(c); }
                    public void result(JSONObject t, JSONObject r) {
                        AnalysisService.appendResult(c, r);
                        appendDone(c, t.optString("key"));
                        String st = r.optString("status");
                        if (!"done".equals(st) && !"flow".equals(st)) AnalysisService.failed++;
                        AnalysisService.done++;
                        long now = System.currentTimeMillis();
                        if (now - lastUi[0] > 1500) { lastUi[0] = now; MediaLibraryPlugin.emitAnalysis(); }
                    }
                });
            } finally {
                session = ses[0];
            }
            AnalysisService.state = "idle";
        } catch (Throwable e) {
            AnalysisService.state = "error";
            AnalysisService.lastError = String.valueOf(e.getMessage() != null ? e.getMessage() : e.toString());
        } finally {
            try { if (session != null) session.close(); } catch (Exception ignored) { }
            AnalysisService.current = "";
            AnalysisService.running = false;
            active = false;
            MediaLibraryPlugin.emitAnalysis();
        }
        return Result.success();
    }
}
