package com.kauto.musicplayer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;

/**
 * שירות קדמי + MediaSession: שומר על הנגינה ברקע, ומקבל כפתורי אוזניות (AirPods ואחרות), מסך נעילה ובקרות מערכת
 * (נגן/השהה/הבא/הקודם/קפיצה בזמן), ומעביר אותם לממשק דרך MediaLibraryPlugin.
 * ההתראה ומסך הנעילה מציגים את תמונת האמן, פס התקדמות וכפתורים.
 */
public class PlaybackService extends Service {
    private static final String CHANNEL = "kauto_playback";
    private MediaSession session;
    private String artPath = null;
    private Bitmap art = null;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override
    public void onCreate() {
        super.onCreate();
        session = new MediaSession(this, "Kauto");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { MediaLibraryPlugin.emit("play"); }
            @Override public void onPause() { MediaLibraryPlugin.emit("pause"); }
            @Override public void onStop() { MediaLibraryPlugin.emit("pause"); }
            @Override public void onSkipToNext() { MediaLibraryPlugin.emit("next"); }
            @Override public void onSkipToPrevious() { MediaLibraryPlugin.emit("prev"); }
            @Override public void onSeekTo(long pos) { MediaLibraryPlugin.emit("seek:" + pos); }
        });
        session.setActive(true);
    }

    private Bitmap loadArt(String path) {
        if (path == null || path.isEmpty()) return null;
        if (path.equals(artPath)) return art;
        artPath = path;
        try {
            BitmapFactory.Options o = new BitmapFactory.Options();
            o.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(path, o);
            int s = 1, m = Math.min(o.outWidth, o.outHeight);
            while (m / (s * 2) >= 512) s *= 2;
            o = new BitmapFactory.Options();
            o.inSampleSize = s;
            art = BitmapFactory.decodeFile(path, o);
        } catch (Throwable e) { art = null; }
        return art;
    }

    private Notification.Action action(int icon, String title, String act, int req) {
        Intent i = new Intent(this, PlaybackService.class).setAction(act);
        PendingIntent p = PendingIntent.getService(this, req, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), title, p).build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // לחיצה על כפתור בהתראה (במכשירים ישנים שבהם הכפתורים לא מגיעים מה-MediaSession)
        String act = intent != null ? intent.getAction() : null;
        if ("k.prev".equals(act)) { MediaLibraryPlugin.emit("prev"); return START_NOT_STICKY; }
        if ("k.next".equals(act)) { MediaLibraryPlugin.emit("next"); return START_NOT_STICKY; }
        if ("k.toggle".equals(act)) { MediaLibraryPlugin.emit(lastPlaying ? "pause" : "play"); return START_NOT_STICKY; }

        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "נגינה", NotificationManager.IMPORTANCE_LOW));
        String title = intent != null && intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "Kauto";
        String artist = intent != null && intent.getStringExtra("artist") != null ? intent.getStringExtra("artist") : "";
        boolean playing = intent == null || intent.getBooleanExtra("playing", true);
        long duration = intent != null ? intent.getLongExtra("duration", -1) : -1;
        long position = intent != null ? intent.getLongExtra("position", -1) : -1;
        Bitmap bmp = loadArt(intent != null ? intent.getStringExtra("art") : null);
        lastPlaying = playing;

        MediaMetadata.Builder md = new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, title).putString(MediaMetadata.METADATA_KEY_ARTIST, artist);
        if (duration > 0) md.putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (bmp != null) { md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, bmp); md.putBitmap(MediaMetadata.METADATA_KEY_ART, bmp); }
        session.setMetadata(md.build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP | PlaybackState.ACTION_SEEK_TO;
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, position >= 0 ? position : PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f, SystemClock.elapsedRealtime()).build());

        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title).setContentText(artist).setContentIntent(pi)
            .setOngoing(playing).setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(action(android.R.drawable.ic_media_previous, "הקודם", "k.prev", 11))
            .addAction(playing ? action(android.R.drawable.ic_media_pause, "השהה", "k.toggle", 12) : action(android.R.drawable.ic_media_play, "נגן", "k.toggle", 12))
            .addAction(action(android.R.drawable.ic_media_next, "הבא", "k.next", 13))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        if (bmp != null) b.setLargeIcon(bmp);
        Notification n = b.build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK); else startForeground(1, n);
        return START_NOT_STICKY;
    }

    private static boolean lastPlaying = false;

    @Override
    public void onDestroy() {
        if (session != null) { session.setActive(false); session.release(); session = null; }
        super.onDestroy();
    }
}
