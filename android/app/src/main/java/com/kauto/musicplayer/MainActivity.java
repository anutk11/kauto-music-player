package com.kauto.musicplayer;

import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MediaLibraryPlugin.class);
        super.onCreate(savedInstanceState);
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
}
