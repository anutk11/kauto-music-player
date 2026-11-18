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

import java.io.File;
import java.io.RandomAccessFile;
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
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class MediaLibraryPlugin extends Plugin {
    private static MediaLibraryPlugin instance;

    @Override public void load() { instance = this; }

    /** כפתור מדיה (אוזניות / מסך נעילה) -> הממשק */
    static void emit(String action) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        instance.notifyListeners("media", o);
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
                if (Build.VERSION.SDK_INT >= 26) getContext().startForegroundService(i); else getContext().startService(i);
            } else {
                getContext().stopService(i);
            }
        } catch (Exception ignored) { /* אין הרשאה להפעיל שירות כרגע: הנגינה ממשיכה בלי הגנת רקע */ }
        call.resolve();
    }
}
