package com.kauto.musicplayer;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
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
            String docId = DocumentsContract.getTreeDocumentId(uri); // למשל primary:Music/Hebrew
            int c = docId.indexOf(':');
            String vol = c < 0 ? docId : docId.substring(0, c);
            String rel = c < 0 ? "" : docId.substring(c + 1);
            String base = "primary".equals(vol) ? "/storage/emulated/0" : "/storage/" + vol;
            r.put("path", rel.isEmpty() ? base : base + "/" + rel);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("pickFolder failed: " + e.getMessage());
        }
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
