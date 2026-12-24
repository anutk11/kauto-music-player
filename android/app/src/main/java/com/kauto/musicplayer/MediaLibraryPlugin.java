package com.kauto.musicplayer;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.provider.MediaStore;

import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** קריאת הספרייה מהמכשיר (MediaStore), טביעת אצבע של קבצים, ושירות רקע לנגינה. */
@CapacitorPlugin(
    name = "MediaLibrary",
    permissions = {
        @Permission(alias = "audio", strings = { Manifest.permission.READ_MEDIA_AUDIO }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
        @Permission(alias = "images", strings = { Manifest.permission.READ_MEDIA_IMAGES }),
        // אנדרואיד 9 ומטה: כתיבה לתיקיית ההורדות (ייצוא הסימונים) דורשת הרשאה
        @Permission(alias = "write", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
    }
)
public class MediaLibraryPlugin extends Plugin {
    private static MediaLibraryPlugin instance;

    private ActivityResultLauncher<IntentSenderRequest> deleteLauncher;
    private PluginCall deleteCall;
    private Uri deleteUri;

    @Override public void load() {
        instance = this;
        // אישור המערכת למחיקת קובץ (אנדרואיד 10 ומעלה): נרשם כאן, כשהמסך נוצר
        try {
            deleteLauncher = getActivity().registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), (ActivityResult res) -> onDeleteConfirmed(res.getResultCode() == Activity.RESULT_OK));
        } catch (Exception ignored) { deleteLauncher = null; }
    }

    /** כפתור מדיה (אוזניות / מסך נעילה) -> הממשק */
    static void emit(String action) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        instance.notifyListeners("media", o);
    }

    /** מצב הניתוח בטלפון -> הממשק (התקדמות, סיום, שגיאה) */
    static void emitAnalysis() {
        if (instance == null) return;
        instance.notifyListeners("analysis", analysisState(instance.getContext()));
    }

    static JSObject analysisState(android.content.Context c) {
        JSObject o = new JSObject();
        o.put("running", AnalysisService.running);
        o.put("state", AnalysisService.state);
        o.put("done", AnalysisService.done);
        o.put("total", AnalysisService.total);
        o.put("failed", AnalysisService.failed);
        o.put("current", AnalysisService.current);
        o.put("error", AnalysisService.lastError);
        o.put("auto", AutoAnalyzeWorker.enabled(c));
        File m = AnalysisService.modelFile(c);
        o.put("model", m.exists());
        o.put("modelSize", m.exists() ? m.length() : 0);
        // המנוע שנבחר להרצת המודל במכשיר הזה (אחרי בדיקה חד-פעמית), ותוצאות הבדיקה
        android.content.SharedPreferences sp = c.getSharedPreferences("kauto", android.content.Context.MODE_PRIVATE);
        o.put("engine", sp.getString("ortEp-" + m.length(), ""));
        o.put("engineInfo", sp.getString("ortCalib", ""));
        o.put("threads", AnalysisService.bestThreads());
        return o;
    }

    /* ------------------------------ ניתוח בטלפון ------------------------------ */
    @PluginMethod
    public void analysisStatus(PluginCall call) { call.resolve(analysisState(getContext())); }

    /** מתחיל ניתוח של רשימת שירים ([{id, key, path, title}]) בשירות רקע */
    @PluginMethod
    public void startAnalysis(PluginCall call) {
        try {
            if (!AnalysisService.modelFile(getContext()).exists()) { call.reject("קודם צריך לבחור את קובץ המודל effnet.onnx"); return; }
            if (AnalysisService.running && !AutoAnalyzeWorker.active) { call.resolve(analysisState(getContext())); return; }
            JSONObject job = new JSONObject();
            job.put("tracks", call.getData().getJSONArray("tracks"));
            job.put("maxSeconds", call.getInt("maxSeconds", 480));
            job.put("patches", call.getInt("patches", AudioCore.DEFAULT_PATCHES));
            job.put("threads", call.getInt("threads", 2));
            try (OutputStream o = new FileOutputStream(AnalysisService.jobFile(getContext()))) { o.write(job.toString().getBytes(StandardCharsets.UTF_8)); }
            // אם הניתוח האוטומטי (בטעינה) רץ, השירות עצמו מבקש ממנו לעצור אחרי השיר הנוכחי ומחכה לו לפני שהוא מתחיל
            if (AutoAnalyzeWorker.active) AnalysisService.stopRequested = true;
            final android.content.Context ctx = getContext();
            AnalysisService.state = "starting";
            Intent i = new Intent(ctx, AnalysisService.class);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i); else ctx.startService(i);
            call.resolve(analysisState(ctx));
        } catch (Exception e) {
            call.reject("startAnalysis failed: " + e.getMessage());
        }
    }

    /** ניתוח אוטומטי בזמן טעינה: on, ורשימת השירים שעוד לא נותחו (מתעדכנת מהממשק) */
    @PluginMethod
    public void setAutoAnalyze(PluginCall call) {
        try {
            boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
            if (call.getData().has("tracks")) {
                JSONObject job = new JSONObject();
                job.put("tracks", call.getData().getJSONArray("tracks"));
                job.put("maxSeconds", call.getInt("maxSeconds", 480));
                job.put("patches", call.getInt("patches", AudioCore.DEFAULT_PATCHES));
                AutoAnalyzeWorker.writeTodo(getContext(), job);
            }
            if (on != AutoAnalyzeWorker.enabled(getContext()) || on) AutoAnalyzeWorker.schedule(getContext(), on);
            if (!on && AutoAnalyzeWorker.active) AnalysisService.stopRequested = true;
            JSObject r = new JSObject(); r.put("on", on); call.resolve(r);
        } catch (Exception e) {
            call.reject("setAutoAnalyze failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getAutoAnalyze(PluginCall call) {
        JSObject r = new JSObject(); r.put("on", AutoAnalyzeWorker.enabled(getContext())); call.resolve(r);
    }

    @PluginMethod
    public void stopAnalysis(PluginCall call) {
        AnalysisService.stopRequested = true;
        call.resolve(analysisState(getContext()));
    }

    /** כל התוצאות שהצטברו מאז הפעם הקודמת (שורות JSON) */
    @PluginMethod
    public void drainAnalysis(PluginCall call) {
        new Thread(() -> {
            JSArray arr = new JSArray();
            for (String line : AnalysisService.drain(getContext())) arr.put(line);
            JSObject r = new JSObject();
            r.put("lines", arr);
            call.resolve(r);
        }).start();
    }

    /** בחירת קובץ המודל (effnet.onnx) מהטלפון: מעתיקים לאחסון של האפליקציה ובודקים שהוא נטען ומחזיר את הפלטים הנכונים */
    @PluginMethod
    public void pickModel(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        startActivityForResult(call, i, "pickModelResult");
    }

    @ActivityCallback
    private void pickModelResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject r = new JSObject(); r.put("cancelled", true); call.resolve(r); return;
        }
        final Uri uri = result.getData().getData();
        new Thread(() -> {
            File dst = AnalysisService.modelFile(getContext()), tmp = new File(dst.getPath() + ".tmp");
            JSObject r = new JSObject();
            try {
                try (InputStream in = getContext().getContentResolver().openInputStream(uri); OutputStream out = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[1 << 16]; int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                // בדיקה: נטען, ומחזיר embeddings באורך 1280 לקטע ריק
                OrtEnvironment env = OrtEnvironment.getEnvironment();
                try (OrtSession s = AnalysisService.openSession(env, tmp, 1)) {
                    float[][] out = AnalysisService.embed(env, s, new float[AudioCore.PATCH * AudioCore.BANDS], 1);
                    if (out[0].length != AudioCore.EMB_DIMS) throw new IllegalStateException("המודל מחזיר " + out[0].length + " ממדים, צריך " + AudioCore.EMB_DIMS);
                    r.put("activations", out[1] != null);
                }
                if (dst.exists()) //noinspection ResultOfMethodCallIgnored
                    dst.delete();
                if (!tmp.renameTo(dst)) throw new IllegalStateException("לא הצלחתי לשמור את המודל");
                r.put("ok", true);
                r.put("size", dst.length());
                call.resolve(r);
            } catch (Throwable e) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                r.put("ok", false);
                r.put("error", String.valueOf(e.getMessage() != null ? e.getMessage() : e.toString()));
                call.resolve(r);
            }
        }).start();
    }

    /* ------------------- כפתורי עוצמה: לחיצה ארוכה מעבירה שיר ------------------- */
    static boolean volumeSkip(android.content.Context c) {
        return c.getSharedPreferences("kauto", android.content.Context.MODE_PRIVATE).getBoolean("volumeSkip", false);
    }

    @PluginMethod
    public void setVolumeSkip(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getContext().getSharedPreferences("kauto", android.content.Context.MODE_PRIVATE).edit().putBoolean("volumeSkip", on).apply();
        JSObject r = new JSObject(); r.put("on", on); call.resolve(r);
    }

    @PluginMethod
    public void getVolumeSkip(PluginCall call) {
        JSObject r = new JSObject(); r.put("on", volumeSkip(getContext())); call.resolve(r);
    }

    /* ------------------- תמונות אמנים: מתמונה בתיקיית השירים או מהתמונה שבתוך הקובץ ------------------- */
    // בתיקייה: קודם תמונה בשם האמן/artist, אחר כך folder/cover/front; אם אין - התמונה המוטמעת בשירים עצמם
    private static final String[] FOLDER_NAMES = { "artist", "folder", "cover", "front", "albumart" };

    /** הרשאה לתמונות (אנדרואיד 13+), כדי לקרוא folder.jpg וכדומה מתיקיות המוזיקה. בלי הרשאה: רק תמונות מוטמעות */
    @PluginMethod
    public void ensureImagePermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("images") == PermissionState.GRANTED) { JSObject r = new JSObject(); r.put("granted", true); call.resolve(r); return; }
        requestPermissionForAlias("images", call, "imagePermCallback");
    }

    @PermissionCallback
    private void imagePermCallback(PluginCall call) {
        JSObject r = new JSObject(); r.put("granted", getPermissionState("images") == PermissionState.GRANTED); call.resolve(r);
    }

    /** items: [{key, name, paths}] -> img: {key: נתיב לתמונה מוקטנת באחסון האפליקציה, או "" אם לא נמצאה} */
    @PluginMethod
    public void artistImages(PluginCall call) {
        final android.content.Context ctx = getContext();
        new Thread(() -> {
            JSObject img = new JSObject();
            try {
                JSONArray items = call.getData().getJSONArray("items");
                File dir = new File(ctx.getFilesDir(), "artists");
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject it = items.getJSONObject(i);
                    String key = it.optString("key");
                    JSONArray paths = it.optJSONArray("paths");
                    String found = "";
                    try { found = findArtistImage(dir, key, it.optString("name", ""), paths); } catch (Throwable ignored) { }
                    img.put(key, found);
                }
            } catch (Exception ignored) { }
            JSObject r = new JSObject(); r.put("img", img); call.resolve(r);
        }).start();
    }

    /** תמונת האלבום של שיר: התמונה המוטמעת בקובץ, ואם אין - cover/folder/front בתיקייה. נשמרת בעותק קטן; "" = אין */
    @PluginMethod
    public void trackArt(PluginCall call) {
        final android.content.Context ctx = getContext();
        new Thread(() -> {
            JSObject art = new JSObject();
            try {
                JSONArray paths = call.getData().getJSONArray("paths");
                File dir = new File(ctx.getFilesDir(), "art");
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                for (int i = 0; i < paths.length(); i++) {
                    String p = paths.getString(i), found = "";
                    try { found = findTrackArt(dir, p); } catch (Throwable ignored) { }
                    art.put(p, found);
                }
            } catch (Exception ignored) { }
            JSObject r = new JSObject(); r.put("art", art); call.resolve(r);
        }).start();
    }

    private static String findTrackArt(File outDir, String path) throws Exception {
        File src = new File(path);
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        StringBuilder safe = new StringBuilder();
        for (byte x : md.digest((path + "|" + src.lastModified()).getBytes(StandardCharsets.UTF_8))) { if (safe.length() >= 24) break; safe.append(String.format("%02x", x)); }
        File out = new File(outDir, safe + ".jpg"), none = new File(outDir, safe + ".none");
        if (out.exists()) return out.getAbsolutePath();
        if (none.exists()) return "";
        android.media.MediaMetadataRetriever mr = new android.media.MediaMetadataRetriever();
        try {
            mr.setDataSource(path);
            byte[] pic = mr.getEmbeddedPicture();
            if (pic != null && pic.length > 0) {
                android.graphics.Bitmap b = decodeScaled(pic, null);
                if (b != null && saveJpeg(b, out)) return out.getAbsolutePath();
            }
        } catch (Exception ignored) {
        } finally {
            try { mr.release(); } catch (Exception ignored) { }
        }
        File d = src.getParentFile();
        File[] files = d != null ? d.listFiles() : null;
        if (files != null) {
            File best = null; int bestRank = 99;
            for (File f : files) {
                String fn = f.getName().toLowerCase();
                int dot = fn.lastIndexOf('.');
                if (dot <= 0) continue;
                String ext = fn.substring(dot + 1), base = fn.substring(0, dot);
                if (!ext.equals("jpg") && !ext.equals("jpeg") && !ext.equals("png") && !ext.equals("webp")) continue;
                // תמונת אלבום: cover/folder/front/albumart (לא תמונת אמן)
                for (int k = 1; k < FOLDER_NAMES.length; k++) if (base.equals(FOLDER_NAMES[k]) || base.startsWith(FOLDER_NAMES[k] + "_") || base.startsWith(FOLDER_NAMES[k] + " ")) { if (k < bestRank) { bestRank = k; best = f; } break; }
            }
            if (best != null) {
                android.graphics.Bitmap b = decodeScaled(null, best.getAbsolutePath());
                if (b != null && saveJpeg(b, out)) return out.getAbsolutePath();
            }
        }
        try { //noinspection ResultOfMethodCallIgnored
            none.createNewFile(); } catch (Exception ignored) { }
        return "";
    }

    private static String findArtistImage(File outDir, String key, String name, JSONArray paths) throws Exception {
        if (paths == null || paths.length() == 0) return "";
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        StringBuilder safe = new StringBuilder();
        for (byte x : md.digest(key.getBytes(StandardCharsets.UTF_8))) { if (safe.length() >= 20) break; safe.append(String.format("%02x", x)); }
        File out = new File(outDir, safe + ".jpg");
        // 1. תמונה בתיקיית השירים (עד 3 תיקיות שונות)
        java.util.LinkedHashSet<String> dirs = new java.util.LinkedHashSet<>();
        for (int i = 0; i < paths.length() && dirs.size() < 3; i++) { File p = new File(paths.getString(i)).getParentFile(); if (p != null) dirs.add(p.getAbsolutePath()); }
        String nm = name.trim().toLowerCase();
        for (String d : dirs) {
            File[] files = new File(d).listFiles();
            if (files == null) continue;
            File best = null; int bestRank = 99;
            for (File f : files) {
                String fn = f.getName().toLowerCase();
                int dot = fn.lastIndexOf('.');
                if (dot <= 0) continue;
                String ext = fn.substring(dot + 1), base = fn.substring(0, dot);
                if (!ext.equals("jpg") && !ext.equals("jpeg") && !ext.equals("png") && !ext.equals("webp")) continue;
                int rank = 99;
                if (!nm.isEmpty() && base.equals(nm)) rank = 0;
                else for (int k = 0; k < FOLDER_NAMES.length; k++) if (base.equals(FOLDER_NAMES[k]) || base.startsWith(FOLDER_NAMES[k] + "_") || base.startsWith(FOLDER_NAMES[k] + " ")) { rank = k + 1; break; }
                if (rank < bestRank) { bestRank = rank; best = f; }
            }
            if (best != null) {
                android.graphics.Bitmap b = decodeScaled(null, best.getAbsolutePath());
                if (b != null && saveJpeg(b, out)) return out.getAbsolutePath();
            }
        }
        // 2. התמונה המוטמעת בקובץ השמע (כמו במחשב)
        for (int i = 0; i < paths.length() && i < 4; i++) {
            android.media.MediaMetadataRetriever mr = new android.media.MediaMetadataRetriever();
            try {
                mr.setDataSource(paths.getString(i));
                byte[] pic = mr.getEmbeddedPicture();
                if (pic != null && pic.length > 0) {
                    android.graphics.Bitmap b = decodeScaled(pic, null);
                    if (b != null && saveJpeg(b, out)) return out.getAbsolutePath();
                }
            } catch (Exception ignored) {
            } finally {
                try { mr.release(); } catch (Exception ignored) { }
            }
        }
        return "";
    }

    /** פענוח מוקטן (הצלע הקצרה כ-480 פיקסלים) */
    /** הצד הארוך של תמונה שנשמרת (אמן / אלבום): מספיק חד גם בתצוגה הגדולה, בלי לבזבז מקום */
    static final int IMG_MAX = 640;

    private static android.graphics.Bitmap decodeScaled(byte[] data, String file) {
        android.graphics.BitmapFactory.Options o = new android.graphics.BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        if (data != null) android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length, o); else android.graphics.BitmapFactory.decodeFile(file, o);
        int maxSide = Math.max(o.outWidth, o.outHeight);
        if (Math.min(o.outWidth, o.outHeight) <= 0) return null;
        int sample = 1; while (maxSide / (sample * 2) >= IMG_MAX) sample *= 2;
        o = new android.graphics.BitmapFactory.Options();
        o.inSampleSize = sample;
        android.graphics.Bitmap b = data != null ? android.graphics.BitmapFactory.decodeByteArray(data, 0, data.length, o) : android.graphics.BitmapFactory.decodeFile(file, o);
        return fitMax(b, IMG_MAX);
    }

    /** הקטנה מדויקת כך שהצד הארוך לא יעבור את max */
    private static android.graphics.Bitmap fitMax(android.graphics.Bitmap b, int max) {
        if (b == null) return null;
        int w = b.getWidth(), h = b.getHeight(), m = Math.max(w, h);
        if (m <= max) return b;
        android.graphics.Bitmap r = android.graphics.Bitmap.createScaledBitmap(b, Math.max(1, Math.round(w * (float) max / m)), Math.max(1, Math.round(h * (float) max / m)), true);
        if (r != b) b.recycle();
        return r;
    }

    private static boolean saveJpeg(android.graphics.Bitmap b, File out) {
        try (FileOutputStream os = new FileOutputStream(out)) { return b.compress(android.graphics.Bitmap.CompressFormat.JPEG, 82, os); }
        catch (Exception e) { return false; }
        finally { b.recycle(); }
    }

    /**
     * פעם אחת: הקטנת התמונות שכבר נשמרו (אמנים ואלבומים) לגודל החדש. שם הקובץ נשאר, כך שהקישורים לא משתנים.
     * נכתב קודם לקובץ זמני ורק אז מחליף, כך שהפסקה באמצע לא משאירה תמונה פגומה.
     */
    @PluginMethod
    public void shrinkImages(PluginCall call) {
        final android.content.Context ctx = getContext();
        new Thread(() -> {
            long before = 0, after = 0; int count = 0, shrunk = 0;
            for (String dirName : new String[] { "artists", "art" }) {
                File[] files = new File(ctx.getFilesDir(), dirName).listFiles();
                if (files == null) continue;
                for (File f : files) {
                    if (!f.isFile() || f.getName().endsWith(".tmp") || f.getName().endsWith(".none")) continue;
                    count++;
                    long len = f.length();
                    before += len;
                    if (len <= 90 * 1024) { after += len; continue; }
                    try {
                        android.graphics.Bitmap b = decodeScaled(null, f.getAbsolutePath());
                        File tmp = new File(f.getParentFile(), f.getName() + ".tmp");
                        if (b != null && saveJpeg(b, tmp) && tmp.length() > 0 && tmp.length() < len && tmp.renameTo(f)) { shrunk++; after += f.length(); }
                        else { after += len; //noinspection ResultOfMethodCallIgnored
                            tmp.delete(); }
                    } catch (Throwable e) { after += len; }
                }
            }
            JSObject r = new JSObject();
            r.put("count", count); r.put("shrunk", shrunk); r.put("before", before); r.put("after", after);
            call.resolve(r);
        }).start();
    }

    /* ------------------- שמירת קובץ טקסט בתיקיית ההורדות (סנכרון סימונים למחשב) ------------------- */
    @PluginMethod
    public void saveDownload(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29 && getPermissionState("write") != PermissionState.GRANTED) {
            requestPermissionForAlias("write", call, "saveDownloadPerm");
            return;
        }
        doSaveDownload(call);
    }

    @PermissionCallback
    private void saveDownloadPerm(PluginCall call) {
        if (getPermissionState("write") != PermissionState.GRANTED) { call.reject("צריך הרשאה לשמירת קבצים כדי לייצא לתיקיית ההורדות"); return; }
        doSaveDownload(call);
    }

    private void doSaveDownload(PluginCall call) {
        String name = call.getString("name", "kauto.json");
        String text = call.getString("text", "");
        try {
            byte[] data = text.getBytes(StandardCharsets.UTF_8);
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver cr = getContext().getContentResolver();
                Uri coll = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                // קובץ קודם שלנו באותו שם נמחק, כדי שלא ייווצר "kauto-marks (1).json"
                try (Cursor c = cr.query(coll, new String[]{MediaStore.MediaColumns._ID}, MediaStore.MediaColumns.DISPLAY_NAME + "=?", new String[]{name}, null)) {
                    if (c != null) while (c.moveToNext()) cr.delete(android.content.ContentUris.withAppendedId(coll, c.getLong(0)), null, null);
                } catch (Exception ignore) { }
                android.content.ContentValues v = new android.content.ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS);
                Uri uri = cr.insert(coll, v);
                if (uri == null) throw new Exception("לא ניתן ליצור קובץ בהורדות");
                try (OutputStream os = cr.openOutputStream(uri)) { if (os == null) throw new Exception("לא ניתן לכתוב"); os.write(data); }
            } else {
                File dir = android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS);
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                try (FileOutputStream os = new FileOutputStream(new File(dir, name))) { os.write(data); }
            }
            JSObject r = new JSObject(); r.put("path", "Download/" + name); call.resolve(r);
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    private String alias() {
        return Build.VERSION.SDK_INT >= 33 ? "audio" : "storage";
    }

    @PluginMethod
    public void ensurePermission(PluginCall call) {
        if (getPermissionState(alias()) == PermissionState.GRANTED) {
            JSObject r = new JSObject();
            r.put("granted", true);
            call.resolve(r);
        } else {
            requestPermissionForAlias(alias(), call, "permCallback");
        }
    }

    @PermissionCallback
    private void permCallback(PluginCall call) {
        JSObject r = new JSObject();
        r.put("granted", getPermissionState(alias()) == PermissionState.GRANTED);
        call.resolve(r);
    }

    /** כל קבצי המוזיקה במכשיר. */
    /** בחירת תיקייה מהסייר של אנדרואיד. מחזיר את הנתיב בקובץ-מערכת (כמו שמופיע ב-MediaStore) כדי לסנן לפיו את הספרייה. */
    @PluginMethod
    public void pickFolder(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, i, "pickFolderResult");
    }

    @ActivityCallback
    private void pickFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject r = new JSObject();
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            r.put("cancelled", true);
            call.resolve(r);
            return;
        }
        try {
            Uri uri = result.getData().getData();
            try { getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION); } catch (Exception ignored) { }
            r.put("path", pathFromDocId(DocumentsContract.getTreeDocumentId(uri))); // למשל primary:Music/Hebrew
            r.put("uri", uri.toString());
            call.resolve(r);
        } catch (Exception e) {
            call.reject("pickFolder failed: " + e.getMessage());
        }
    }

    /** מזהה מסמך של SAF (volume:relative/path) -> נתיב קובץ-מערכת כמו ב-MediaStore */
    private static String pathFromDocId(String docId) {
        int c = docId.indexOf(':');
        String vol = c < 0 ? docId : docId.substring(0, c);
        String rel = c < 0 ? "" : docId.substring(c + 1);
        String base = "primary".equals(vol) ? "/storage/emulated/0" : "/storage/" + vol;
        return rel.isEmpty() ? base : base + "/" + rel;
    }

    private static boolean looksAudio(String name, String mime) {
        if (mime != null && mime.startsWith("audio/")) return true;
        String n = name == null ? "" : name.toLowerCase(Locale.ROOT);
        for (String e : new String[] { ".mp3", ".m4a", ".flac", ".wav", ".ogg", ".opus", ".aac", ".wma", ".mp4a", ".amr" }) if (n.endsWith(e)) return true;
        return false;
    }

    /** סורק את עץ התיקיות של SAF (גישה מלאה לתיקייה שהמשתמש בחר, בלי קשר ל-MediaStore). אוסף נתיבי קבצי שמע; סופר קבצי .nomedia ואפשר גם למחוק אותם. */
    private int[] walkTree(Uri tree, boolean deleteNomedia, List<String> audio) {
        ContentResolver cr = getContext().getContentResolver();
        int[] counts = new int[] { 0, 0, 0 }; // [dirs, nomedia (נמצאו), nomedia (נמחקו)]
        ArrayDeque<String> stack = new ArrayDeque<>();
        stack.push(DocumentsContract.getTreeDocumentId(tree));
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE };
        while (!stack.isEmpty() && audio.size() < 200000) {
            String dir = stack.pop();
            counts[0]++;
            List<String> toDelete = new ArrayList<>();
            try (Cursor c = cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, dir), cols, null, null, null)) {
                while (c != null && c.moveToNext()) {
                    String id = c.getString(0), name = c.getString(1), mime = c.getString(2);
                    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) stack.push(id);
                    else if (".nomedia".equals(name)) { counts[1]++; if (deleteNomedia) toDelete.add(id); }
                    else if (looksAudio(name, mime)) audio.add(pathFromDocId(id));
                }
            } catch (Exception ignored) { }
            for (String id : toDelete) {
                try { if (DocumentsContract.deleteDocument(cr, DocumentsContract.buildDocumentUriUsingTree(tree, id))) counts[2]++; } catch (Exception ignored) { }
            }
        }
        return counts;
    }

    /** מבקש מאנדרואיד לאנדקס קבצי שמע בתיקייה שנבחרה שעדיין לא ב-MediaStore (למשל קבצים שהועתקו מהמחשב ולא נסרקו). */
    @PluginMethod
    public void indexFolder(PluginCall call) {
        final String uriStr = call.getString("uri");
        final boolean fix = Boolean.TRUE.equals(call.getBoolean("deleteNomedia", false));
        if (uriStr == null) { call.reject("missing uri"); return; }
        new Thread(() -> {
            try {
                List<String> audio = new ArrayList<>();
                int[] counts = walkTree(Uri.parse(uriStr), fix, audio);
                // מה כבר ב-MediaStore
                Set<String> known = new HashSet<>();
                try (Cursor c = getContext().getContentResolver().query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, new String[] { MediaStore.Audio.Media.DATA }, null, null, null)) {
                    while (c != null && c.moveToNext()) { String d = c.getString(0); if (d != null) known.add(d); }
                }
                List<String> todo = new ArrayList<>();
                for (String p : audio) if (!known.contains(p)) todo.add(p);
                final int[] ok = { 0 };
                if (!todo.isEmpty()) {
                    final CountDownLatch latch = new CountDownLatch(todo.size());
                    MediaScannerConnection.scanFile(getContext(), todo.toArray(new String[0]), null, (path, uri) -> { if (uri != null) ok[0]++; latch.countDown(); });
                    latch.await(180, TimeUnit.SECONDS);
                }
                JSObject r = new JSObject();
                r.put("found", audio.size());
                r.put("alreadyIndexed", audio.size() - todo.size());
                r.put("requested", todo.size());
                r.put("indexedNow", ok[0]);
                r.put("dirs", counts[0]);
                r.put("nomedia", counts[1]);
                r.put("nomediaDeleted", counts[2]);
                if (!todo.isEmpty()) r.put("sampleMissing", todo.get(0));
                call.resolve(r);
            } catch (Exception e) {
                call.reject("indexFolder failed: " + e.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void scan(PluginCall call) {
        new Thread(() -> {
            try {
                ContentResolver cr = getContext().getContentResolver();
                String[] cols = {
                    MediaStore.Audio.Media._ID, MediaStore.Audio.Media.TITLE, MediaStore.Audio.Media.ARTIST,
                    MediaStore.Audio.Media.ALBUM, MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.DATA,
                    MediaStore.Audio.Media.SIZE, MediaStore.Audio.Media.TRACK, MediaStore.Audio.Media.DATE_ADDED
                };
                JSArray out = new JSArray();
                // כל קובץ שמע שהמכשיר מכיר, חוץ מצלצולים/התראות/שעוני מעורר. (בעבר: רק IS_MUSIC, וקבצים בתיקיות כמו Audiobooks/Podcasts/Recordings נפלו)
                String sel = MediaStore.Audio.Media.IS_RINGTONE + " = 0 AND " + MediaStore.Audio.Media.IS_ALARM + " = 0 AND " + MediaStore.Audio.Media.IS_NOTIFICATION + " = 0";
                try (Cursor c = cr.query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, cols, sel, null, null)) {
                    if (c != null) {
                        while (c.moveToNext()) {
                            String data = c.getString(5);
                            if (data == null) continue;
                            JSObject o = new JSObject();
                            o.put("id", c.getLong(0));
                            o.put("title", c.getString(1));
                            String artist = c.getString(2);
                            o.put("artist", artist == null || "<unknown>".equals(artist) ? "" : artist);
                            o.put("album", c.getString(3));
                            o.put("durationSec", Math.round(c.getLong(4) / 1000.0));
                            o.put("path", data);
                            o.put("size", c.getLong(6));
                            o.put("trackNo", c.getInt(7) % 1000); // בחלק מהקבצים הספרה הראשונה היא מספר דיסק
                            o.put("addedAt", c.getLong(8) * 1000L);
                            out.put(o);
                        }
                    }
                }
                JSObject r = new JSObject();
                r.put("tracks", out);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("scan failed: " + e.getMessage());
            }
        }).start();
    }

    /**
     * טביעת אצבע, אותו אלגוריתם בדיוק כמו במחשב: "<גודל>-<20 תווי hex ראשונים של SHA-1>",
     * על 64KB מאמצע הקובץ (מ-max(0, size/2 - 32768)) ו-64KB מהסוף (מ-max(0, size - 65536)).
     */
    @PluginMethod
    public void fingerprints(PluginCall call) {
        final JSONArray paths;
        try { paths = call.getData().getJSONArray("paths"); } catch (Exception e) { call.reject("paths missing"); return; }
        new Thread(() -> {
            JSObject out = new JSObject();
            final int CHUNK = 65536;
            byte[] buf = new byte[CHUNK];
            for (int i = 0; i < paths.length(); i++) {
                String p = paths.optString(i);
                try (RandomAccessFile f = new RandomAccessFile(new File(p), "r")) {
                    long size = f.length();
                    MessageDigest sha = MessageDigest.getInstance("SHA-1");
                    long[] starts = { Math.max(0L, size / 2 - CHUNK / 2), Math.max(0L, size - CHUNK) };
                    for (long pos : starts) {
                        f.seek(pos);
                        int n = f.read(buf, 0, CHUNK);
                        if (n > 0) sha.update(buf, 0, n);
                    }
                    StringBuilder hex = new StringBuilder();
                    for (byte b : sha.digest()) hex.append(String.format("%02x", b));
                    out.put(p, size + "-" + hex.substring(0, 20));
                } catch (Exception ignored) { /* קובץ לא נגיש: ללא טביעה */ }
            }
            JSObject r = new JSObject();
            r.put("fp", out);
            call.resolve(r);
        }).start();
    }

    /* ------------------- פתיחת שיר באפליקציה אחרת, שיתוף, ופתיחת התיקייה שלו ------------------- */
    /** כתובת התוכן של שיר (לפי המספר ב-MediaStore): כך אפליקציות אחרות מקבלות גישה לקריאה בלי הרשאות קבצים */
    private Uri trackUri(PluginCall call) {
        long id = call.getData().optLong("id", -1L);
        if (id >= 0) return android.content.ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id);
        String path = call.getString("path");
        if (path == null) return null;
        // בלי מספר: מחפשים את השיר ב-MediaStore לפי הנתיב
        try (Cursor c = getContext().getContentResolver().query(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, new String[] { MediaStore.Audio.Media._ID }, MediaStore.Audio.Media.DATA + "=?", new String[] { path }, null)) {
            if (c != null && c.moveToFirst()) return android.content.ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, c.getLong(0));
        } catch (Exception ignored) { }
        return null;
    }

    /** "פתח באמצעות": רשימת האפליקציות שיודעות לנגן את הקובץ. share=true: "שתף" (וואטסאפ, מייל וכו') */
    @PluginMethod
    public void openWith(PluginCall call) {
        try {
            Uri uri = trackUri(call);
            if (uri == null) { call.reject("השיר לא נמצא במכשיר"); return; }
            String mime = null;
            try { mime = getContext().getContentResolver().getType(uri); } catch (Exception ignored) { }
            if (mime == null) mime = "audio/*";
            boolean share = Boolean.TRUE.equals(call.getBoolean("share", false));
            Intent i;
            if (share) {
                i = new Intent(Intent.ACTION_SEND);
                i.setType(mime);
                i.putExtra(Intent.EXTRA_STREAM, uri);
            } else {
                i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, mime);
            }
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(i, share ? "שתף" : "פתח באמצעות");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (getActivity() != null) getActivity().startActivity(chooser);
            else { chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(chooser); }
            JSObject r = new JSObject(); r.put("ok", true); call.resolve(r);
        } catch (Exception e) {
            call.reject("לא הצלחתי לפתוח: " + e.getMessage());
        }
    }

    /** פתיחת התיקייה של שיר בסייר הקבצים של המערכת. ok=false אם אין במכשיר סייר שיודע לפתוח תיקייה ישירות (אז הממשק פותח אותה בנגן) */
    @PluginMethod
    public void openFolder(PluginCall call) {
        JSObject r = new JSObject();
        String path = call.getString("path", "");
        try {
            String dir = path.endsWith("/") ? path.substring(0, path.length() - 1) : path;
            String docId = null;
            String primary = "/storage/emulated/0";
            if (dir.equals(primary) || dir.startsWith(primary + "/")) docId = "primary:" + dir.substring(Math.min(dir.length(), primary.length() + 1));
            else if (dir.startsWith("/storage/")) {
                String rest = dir.substring("/storage/".length());
                int s = rest.indexOf('/');
                String vol = s < 0 ? rest : rest.substring(0, s);
                docId = vol + ":" + (s < 0 ? "" : rest.substring(s + 1));
            }
            if (docId == null) { r.put("ok", false); call.resolve(r); return; }
            Uri doc = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", docId);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(doc, DocumentsContract.Document.MIME_TYPE_DIR);
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (Build.VERSION.SDK_INT >= 26) i.putExtra(DocumentsContract.EXTRA_INITIAL_URI, doc);
            if (getActivity() != null) getActivity().startActivity(i);
            else { i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(i); }
            r.put("ok", true);
        } catch (Exception e) {
            r.put("ok", false);
            r.put("error", String.valueOf(e.getMessage()));
        }
        call.resolve(r);
    }

    /* ------------------- סנכרון דרך כרטיס הזיכרון: תיקיית kauto-sync ------------------- */
    // המשתמש בוחר פעם אחת את תיקיית המוזיקה בכרטיס (הרשאה קבועה לתיקייה). כאן: מציאת/יצירת kauto-sync בתוכה, וקריאה/כתיבה של קבצים בה.
    // כל הפעולות על תיקייה שנבחרה עם הרשאה קבועה, כך שאין צורך בהרשאת אחסון כללית
    private static final String SYNC_DIR = "kauto-sync";

    private String childId(Uri tree, String parentId, String name) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId);
        String[] cols = { DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME };
        try (Cursor c = getContext().getContentResolver().query(children, cols, null, null, null)) {
            while (c != null && c.moveToNext()) if (name.equalsIgnoreCase(c.getString(1))) return c.getString(0);
        }
        return null;
    }

    private Uri syncFile(PluginCall call, String name, boolean create) throws Exception {
        if (name == null || !name.matches("[a-zA-Z0-9._-]+")) throw new IllegalArgumentException("שם קובץ לא תקין");
        Uri tree = Uri.parse(call.getString("uri"));
        String dirId = call.getString("dirId");
        String id = childId(tree, dirId, name);
        if (id != null) return DocumentsContract.buildDocumentUriUsingTree(tree, id);
        if (!create) return null;
        return DocumentsContract.createDocument(getContext().getContentResolver(), DocumentsContract.buildDocumentUriUsingTree(tree, dirId), "application/octet-stream", name);
    }

    /** אחרי בחירת התיקייה: מוצא את kauto-sync בתוכה (או שהיא עצמה kauto-sync), ויוצר אותה אם אין */
    @PluginMethod
    public void syncSetup(PluginCall call) {
        new Thread(() -> {
            try {
                Uri tree = Uri.parse(call.getString("uri"));
                String rootId = DocumentsContract.getTreeDocumentId(tree);
                String dirId = null, rootName = null;
                try (Cursor c = getContext().getContentResolver().query(DocumentsContract.buildDocumentUriUsingTree(tree, rootId), new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                    if (c != null && c.moveToFirst()) rootName = c.getString(0);
                }
                if (SYNC_DIR.equalsIgnoreCase(rootName)) dirId = rootId;
                if (dirId == null) dirId = childId(tree, rootId, SYNC_DIR);
                if (dirId == null) {
                    Uri made = DocumentsContract.createDocument(getContext().getContentResolver(), DocumentsContract.buildDocumentUriUsingTree(tree, rootId), DocumentsContract.Document.MIME_TYPE_DIR, SYNC_DIR);
                    if (made == null) throw new IllegalStateException("לא ניתן ליצור את התיקייה kauto-sync");
                    dirId = DocumentsContract.getDocumentId(made);
                }
                JSObject r = new JSObject(); r.put("dirId", dirId); r.put("path", pathFromDocId(dirId)); call.resolve(r);
            } catch (Exception e) { call.reject("syncSetup: " + e.getMessage()); }
        }).start();
    }

    /** גודל וזמן שינוי של קובץ בתיקיית הסנכרון. exists=false גם כשהכרטיס לא מחובר */
    @PluginMethod
    public void syncStat(PluginCall call) {
        new Thread(() -> {
            JSObject r = new JSObject();
            try {
                Uri f = syncFile(call, call.getString("name"), false);
                if (f == null) { r.put("exists", false); call.resolve(r); return; }
                try (Cursor c = getContext().getContentResolver().query(f, new String[] { DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED }, null, null, null)) {
                    if (c != null && c.moveToFirst()) { r.put("exists", true); r.put("size", c.getLong(0)); r.put("modified", c.getLong(1)); }
                    else r.put("exists", false);
                }
            } catch (Exception e) { r.put("exists", false); r.put("error", String.valueOf(e.getMessage())); }
            call.resolve(r);
        }).start();
    }

    /** קריאה של גוש מקובץ בתיקיית הסנכרון (base64), עם קפיצה ישירה למיקום */
    @PluginMethod
    public void syncRead(PluginCall call) {
        final long offset = call.getData().optLong("offset", 0L);
        final int length = call.getInt("length", 3 * 1024 * 1024);
        new Thread(() -> {
            JSObject r = new JSObject();
            try {
                Uri f = syncFile(call, call.getString("name"), false);
                if (f == null) { r.put("exists", false); r.put("size", 0); r.put("data", ""); call.resolve(r); return; }
                try (android.os.ParcelFileDescriptor pfd = getContext().getContentResolver().openFileDescriptor(f, "r");
                     java.io.FileInputStream in = new java.io.FileInputStream(pfd.getFileDescriptor())) {
                    long size = pfd.getStatSize();
                    java.nio.channels.FileChannel ch = in.getChannel();
                    ch.position(offset);
                    int n = (int) Math.max(0, Math.min(length, size - offset));
                    java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate(n);
                    while (buf.hasRemaining() && ch.read(buf) > 0) { /* ממשיכים לקרוא */ }
                    r.put("exists", true); r.put("size", size);
                    r.put("data", android.util.Base64.encodeToString(buf.array(), 0, buf.position(), android.util.Base64.NO_WRAP));
                }
                call.resolve(r);
            } catch (Exception e) { call.reject("syncRead: " + e.getMessage()); }
        }).start();
    }

    /** כתיבה לקובץ בתיקיית הסנכרון (נוצר אם אין). append=false מחליף את התוכן */
    @PluginMethod
    public void syncWrite(PluginCall call) {
        final String data = call.getString("data", "");
        final boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
        new Thread(() -> {
            try {
                Uri f = syncFile(call, call.getString("name"), true);
                if (f == null) throw new IllegalStateException("לא ניתן ליצור קובץ בכרטיס");
                byte[] bytes = android.util.Base64.decode(data, android.util.Base64.DEFAULT);
                try (OutputStream o = getContext().getContentResolver().openOutputStream(f, append ? "wa" : "wt")) {
                    if (o == null) throw new IllegalStateException("לא ניתן לכתוב לכרטיס");
                    o.write(bytes);
                }
                call.resolve();
            } catch (Exception e) { call.reject("syncWrite: " + e.getMessage()); }
        }).start();
    }

    /** העתקה ישירה (בלי לעבור דרך הממשק) בין קובץ גיבוי של האפליקציה לבין קובץ בתיקיית הסנכרון. toCard=true: מהאפליקציה לכרטיס */
    @PluginMethod
    public void syncCopy(PluginCall call) {
        final boolean toCard = Boolean.TRUE.equals(call.getBoolean("toCard", true));
        final String backupName = call.getString("backup");
        new Thread(() -> {
            try {
                File local = backupFile(backupName);
                Uri f = syncFile(call, call.getString("name"), toCard);
                if (f == null) { JSObject r = new JSObject(); r.put("copied", false); call.resolve(r); return; }
                long n = 0;
                synchronized (AnalysisService.LOCK) {
                    if (toCard) {
                        if (!local.exists()) { JSObject r = new JSObject(); r.put("copied", false); call.resolve(r); return; }
                        try (InputStream in = new java.io.FileInputStream(local); OutputStream o = getContext().getContentResolver().openOutputStream(f, "wt")) {
                            byte[] buf = new byte[1 << 16]; int k; while ((k = in.read(buf)) > 0) { o.write(buf, 0, k); n += k; }
                        }
                    } else {
                        try (InputStream in = getContext().getContentResolver().openInputStream(f); OutputStream o = new FileOutputStream(local)) {
                            byte[] buf = new byte[1 << 16]; int k; while ((k = in.read(buf)) > 0) { o.write(buf, 0, k); n += k; }
                        }
                    }
                }
                JSObject r = new JSObject(); r.put("copied", true); r.put("bytes", n); call.resolve(r);
            } catch (Exception e) { call.reject("syncCopy: " + e.getMessage()); }
        }).start();
    }

    /* ------------------- קובץ שנפתח מבחוץ ("פתח באמצעות") ------------------- */
    /**
     * מזהה את הקובץ: מספר ב-MediaStore, נתיב בכרטיס, או שם וגודל. אם אי אפשר לדעת איפה הוא (למשל קובץ מוואטסאפ),
     * מעתיקים אותו לתיקייה זמנית של האפליקציה ומנגנים משם. הממשק מקבל אירוע openFile (נשמר עד שהממשק מוכן לקבל אותו).
     */
    static void openRequest(android.content.Context c, Uri uri) {
        new Thread(() -> {
            JSObject o = resolveOpen(c.getApplicationContext(), uri);
            if (instance != null) instance.notifyListeners("openFile", o, true);
        }).start();
    }

    private static JSObject resolveOpen(android.content.Context c, Uri uri) {
        JSObject o = new JSObject();
        o.put("uri", uri.toString());
        String path = null, name = null;
        long size = -1, mediaId = -1;
        ContentResolver cr = c.getContentResolver();
        try {
            if ("file".equals(uri.getScheme())) path = uri.getPath();
            else {
                String auth = uri.getAuthority();
                if ("media".equals(auth)) { try { mediaId = android.content.ContentUris.parseId(uri); } catch (Exception ignored) { } }
                else if (DocumentsContract.isDocumentUri(c, uri)) {
                    String doc = DocumentsContract.getDocumentId(uri);
                    if ("com.android.externalstorage.documents".equals(auth)) path = pathFromDocId(doc);
                    else if ("com.android.providers.media.documents".equals(auth) && doc.startsWith("audio:")) { try { mediaId = Long.parseLong(doc.substring(6)); } catch (Exception ignored) { } }
                }
                try (Cursor cur = cr.query(uri, null, null, null, null)) {
                    if (cur != null && cur.moveToFirst()) {
                        int i = cur.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME); if (i >= 0) name = cur.getString(i);
                        i = cur.getColumnIndex(android.provider.OpenableColumns.SIZE); if (i >= 0 && !cur.isNull(i)) size = cur.getLong(i);
                        i = cur.getColumnIndex(MediaStore.MediaColumns.DATA); if (path == null && i >= 0) path = cur.getString(i);
                    }
                } catch (Exception ignored) { }
            }
            if (path != null && !new File(path).canRead()) path = null;
            if (path != null) { File f = new File(path); if (name == null) name = f.getName(); if (size < 0) size = f.length(); }
            // לא ידוע איפה הקובץ: עותק זמני (העותקים הקודמים נמחקים)
            if (path == null) {
                File dir = new File(c.getCacheDir(), "opened");
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                File[] old = dir.listFiles(); if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
                    f.delete();
                String safe = (name == null ? "audio" : name).replaceAll("[\\\\/:*?\"<>|]", "_");
                File out = new File(dir, safe);
                try (InputStream in = cr.openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
                    if (in == null) throw new IllegalStateException("no stream");
                    byte[] buf = new byte[1 << 16]; int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                }
                o.put("cachePath", out.getAbsolutePath());
                if (size < 0) size = out.length();
            }
        } catch (Exception e) {
            o.put("error", String.valueOf(e.getMessage()));
        }
        o.put("path", path); o.put("name", name); o.put("size", size); o.put("mediaId", mediaId);
        return o;
    }

    /* ------------------- גיבוי באחסון של האפליקציה ------------------- */
    // קבצים בתיקייה פרטית של האפליקציה (נשמרת בעדכונים, נמחקת רק בהסרת האפליקציה). הממשק שומר כאן עותק של הניתוח והסימונים,
    // ומשחזר מכאן אם האחסון של הדפדפן הפנימי נמחק. העברה בגושים (base64), כי קבצי הניתוח גדולים
    private File backupFile(String name) throws Exception {
        if (name == null || !name.matches("[a-zA-Z0-9._-]+")) throw new IllegalArgumentException("שם קובץ לא תקין");
        File d = new File(getContext().getFilesDir(), "backup");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return new File(d, name);
    }

    @PluginMethod
    public void backupWrite(PluginCall call) {
        final String name = call.getString("name"), data = call.getString("data", "");
        final boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
        new Thread(() -> {
            try {
                File f = backupFile(name);
                byte[] bytes = android.util.Base64.decode(data, android.util.Base64.DEFAULT);
                synchronized (AnalysisService.LOCK) {
                    try (FileOutputStream o = new FileOutputStream(f, append)) { o.write(bytes); }
                }
                JSObject r = new JSObject(); r.put("size", f.length()); call.resolve(r);
            } catch (Exception e) { call.reject("backupWrite: " + e.getMessage()); }
        }).start();
    }

    @PluginMethod
    public void backupRead(PluginCall call) {
        final String name = call.getString("name");
        final long offset = call.getData().optLong("offset", 0L);
        final int length = call.getInt("length", 3 * 1024 * 1024);
        new Thread(() -> {
            try {
                File f = backupFile(name);
                JSObject r = new JSObject();
                if (!f.exists()) { r.put("exists", false); r.put("size", 0); r.put("data", ""); call.resolve(r); return; }
                long size = f.length();
                int n = (int) Math.max(0, Math.min(length, size - offset));
                byte[] buf = new byte[n];
                synchronized (AnalysisService.LOCK) {
                    try (RandomAccessFile raf = new RandomAccessFile(f, "r")) { raf.seek(offset); raf.readFully(buf); }
                }
                r.put("exists", true); r.put("size", size);
                r.put("data", android.util.Base64.encodeToString(buf, android.util.Base64.NO_WRAP));
                call.resolve(r);
            } catch (Exception e) { call.reject("backupRead: " + e.getMessage()); }
        }).start();
    }

    @PluginMethod
    public void backupDelete(PluginCall call) {
        try {
            File f = backupFile(call.getString("name"));
            synchronized (AnalysisService.LOCK) { //noinspection ResultOfMethodCallIgnored
                f.delete(); }
            call.resolve();
        } catch (Exception e) { call.reject("backupDelete: " + e.getMessage()); }
    }

    /* ------------------- מחיקת שיר מהמכשיר ------------------- */
    // אנדרואיד 11 ומעלה: חלון האישור של המערכת. אנדרואיד 10: בקשת הרשאה מהמערכת ואז מחיקה. 9 ומטה: הרשאת כתיבה ומחיקה רגילה
    @PluginMethod
    public void deleteTrack(PluginCall call) {
        try {
            Uri uri = trackUri(call);
            if (uri == null) { call.reject("השיר לא נמצא במכשיר"); return; }
            if (Build.VERSION.SDK_INT >= 30) {
                if (deleteLauncher == null) { call.reject("לא ניתן לבקש אישור מחיקה"); return; }
                android.app.PendingIntent pi = MediaStore.createDeleteRequest(getContext().getContentResolver(), java.util.Collections.singletonList(uri));
                deleteCall = call; deleteUri = null;
                deleteLauncher.launch(new IntentSenderRequest.Builder(pi.getIntentSender()).build());
                return;
            }
            if (Build.VERSION.SDK_INT < 29 && getPermissionState("write") != PermissionState.GRANTED) {
                requestPermissionForAlias("write", call, "deleteTrackPerm");
                return;
            }
            deleteNow(call, uri);
        } catch (Exception e) {
            call.reject("המחיקה נכשלה: " + e.getMessage());
        }
    }

    @PermissionCallback
    private void deleteTrackPerm(PluginCall call) {
        if (getPermissionState("write") != PermissionState.GRANTED) { call.reject("צריך הרשאה כדי למחוק קבצים"); return; }
        Uri uri = trackUri(call);
        if (uri == null) { call.reject("השיר לא נמצא במכשיר"); return; }
        deleteNow(call, uri);
    }

    private void deleteNow(PluginCall call, Uri uri) {
        String path = call.getString("path");
        try {
            int n = getContext().getContentResolver().delete(uri, null, null);
            if (path != null) { File f = new File(path); if (f.exists()) //noinspection ResultOfMethodCallIgnored
                f.delete(); }
            JSObject r = new JSObject(); r.put("deleted", n > 0 || (path != null && !new File(path).exists())); call.resolve(r);
        } catch (SecurityException se) {
            // אנדרואיד 10: קובץ של אפליקציה אחרת. המערכת מבקשת אישור מהמשתמש, ואחריו מוחקים שוב
            if (Build.VERSION.SDK_INT >= 29 && se instanceof android.app.RecoverableSecurityException && deleteLauncher != null) {
                deleteCall = call; deleteUri = uri;
                deleteLauncher.launch(new IntentSenderRequest.Builder(((android.app.RecoverableSecurityException) se).getUserAction().getActionIntent().getIntentSender()).build());
            } else call.reject("אין הרשאה למחוק את הקובץ");
        } catch (Exception e) {
            call.reject("המחיקה נכשלה: " + e.getMessage());
        }
    }

    private void onDeleteConfirmed(boolean ok) {
        PluginCall c = deleteCall; Uri again = deleteUri;
        deleteCall = null; deleteUri = null;
        if (c == null) return;
        if (!ok) { JSObject r = new JSObject(); r.put("deleted", false); r.put("cancelled", true); c.resolve(r); return; }
        if (again != null) { deleteNow(c, again); return; } // אנדרואיד 10: אחרי האישור מוחקים
        JSObject r = new JSObject(); r.put("deleted", true); c.resolve(r); // אנדרואיד 11+: המערכת כבר מחקה
    }

    /** שירות קדמי שמשאיר את התהליך חי כשהנגינה ברקע. */
    @PluginMethod
    public void setPlaying(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        Intent i = new Intent(getContext(), PlaybackService.class);
        try {
            if (on) {
                i.putExtra("playing", Boolean.TRUE.equals(call.getBoolean("playing", true)));
                i.putExtra("title", call.getString("title", "Kauto"));
                i.putExtra("artist", call.getString("artist", ""));
                String art = call.getString("art", null);
                if (art != null && art.startsWith("/")) i.putExtra("art", art);
                Double dur = call.getDouble("duration"), pos = call.getDouble("position");
                if (dur != null && dur > 0) i.putExtra("duration", (long) (dur * 1000));
                if (pos != null && pos >= 0) i.putExtra("position", (long) (pos * 1000));
                if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i); else getContext().startService(i);
            } else {
                getContext().stopService(i);
            }
        } catch (Exception ignored) { /* אין הרשאה להפעיל שירות כרגע: הנגינה ממשיכה בלי הגנת רקע */ }
        call.resolve();
    }
}
