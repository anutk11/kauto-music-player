package com.kauto.musicplayer;

import android.content.Intent;
import android.media.AudioManager;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean longFired = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MediaLibraryPlugin.class);
        super.onCreate(savedInstanceState);
        handleOpen(getIntent());
    }

    // "פתח באמצעות" כשהאפליקציה כבר פתוחה (singleTask: מגיע לכאן ולא פותח חלון חדש)
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleOpen(intent);
    }

    private void handleOpen(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null) return;
        MediaLibraryPlugin.openRequest(this, intent.getData());
    }

    // הנגינה ממשיכה כשהאפליקציה ברקע: מונעים מה-WebView להשהות את עצמו
    @Override
    public void onPause() {
        super.onPause();
        try {
            WebView wv = getBridge().getWebView();
            wv.onResume();
            wv.resumeTimers();
        } catch (Exception ignored) { }
    }

    /*
     * לחיצה ארוכה על כפתורי העוצמה (כשההגדרה פעילה): למעלה = השיר הבא, למטה = השיר הקודם.
     * לחיצה קצרה ממשיכה לשנות עוצמה כרגיל. עובד כשהאפליקציה פתוחה על המסך: כשהמסך כבוי אנדרואיד לא מעביר את הכפתורים לאפליקציות.
     */
    private static boolean isVolume(int k) { return k == KeyEvent.KEYCODE_VOLUME_UP || k == KeyEvent.KEYCODE_VOLUME_DOWN; }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (isVolume(keyCode) && MediaLibraryPlugin.volumeSkip(this)) {
            if (event.getRepeatCount() == 0) { longFired = false; event.startTracking(); }
            return true; // העוצמה משתנה בשחרור, אם זו לא הייתה לחיצה ארוכה
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyLongPress(int keyCode, KeyEvent event) {
        if (isVolume(keyCode) && MediaLibraryPlugin.volumeSkip(this)) {
            longFired = true;
            MediaLibraryPlugin.emit(keyCode == KeyEvent.KEYCODE_VOLUME_UP ? "next" : "prev");
            return true;
        }
        return super.onKeyLongPress(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (isVolume(keyCode) && MediaLibraryPlugin.volumeSkip(this)) {
            if (!longFired && !event.isCanceled()) {
                AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
                if (am != null) am.adjustStreamVolume(AudioManager.STREAM_MUSIC,
                    keyCode == KeyEvent.KEYCODE_VOLUME_UP ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
            }
            longFired = false;
            return true;
        }
        return super.onKeyUp(keyCode, event);
    }
}
