package com.kauto.musicplayer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;

/**
 * שירות קדמי + MediaSession: שומר על הנגינה ברקע, ומקבל כפתורי אוזניות (AirPods ואחרות), מסך נעילה ובקרות מערכת
 * (נגן/השהה/הבא/הקודם), ומעביר אותם לממשק דרך MediaLibraryPlugin.
 */
public class PlaybackService extends Service {
    private static final String CHANNEL = "kauto_playback";
    private MediaSession session;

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
        });
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) nm.createNotificationChannel(new NotificationChannel(CHANNEL, "נגינה", NotificationManager.IMPORTANCE_LOW));
        String title = intent != null && intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "Kauto";
        String artist = intent != null && intent.getStringExtra("artist") != null ? intent.getStringExtra("artist") : "";
        boolean playing = intent == null || intent.getBooleanExtra("playing", true);

        session.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, title).putString(MediaMetadata.METADATA_KEY_ARTIST, artist).build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP;
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f).build());

        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification n = b.setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title).setContentText(artist).setContentIntent(pi)
            .setOngoing(playing).setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK); else startForeground(1, n);
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        if (session != null) { session.setActive(false); session.release(); session = null; }
        super.onDestroy();
    }
}
