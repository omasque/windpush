package au.solarstorm.wallpanel;

import android.app.Activity;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.PowerManager;
import android.webkit.JavascriptInterface;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Shows the house panel. The panel itself (Home Assistant) is the single source of truth. */
public class MainActivity extends Activity {
    static final String PANEL_URL = "http://homeassistant.local:8123/local/windpush/index.html?app=3";
    private WebView web;
    private PowerManager power; private PowerManager.WakeLock listen; private WifiManager.WifiLock wifi;
    /** A person at the camera lit the screen and nobody has touched it. */
    private boolean visiting = false;
    static final long VISIT_MAX_MS = 600_000;   // never stay lit longer than this for a visit, even if the page stops answering
    /** Pinned: the wallboard stays on the screen it is showing and the tablet does not sleep on its own (owner 20 Dec). */
    static boolean pinned = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setShowWhenLocked(true);
        /* Keep listening while the screen is off, so a person at the camera can light it (owner 26 Dec). The tablet is on mains power. */
        power = (PowerManager) getSystemService(POWER_SERVICE);
        listen = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "home:listening"); listen.acquire();
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE)).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "home:listening"); wifi.acquire();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        android.webkit.WebView.setWebContentsDebuggingEnabled(true);   // lets ISS read the panel page over adb (troubleshooting)
        /* The web view freezes a page it thinks is hidden, so a person at the camera went unheard (measured 26 Dec). It is always told it is showing. */
        web = new WebView(this) { @Override protected void onWindowVisibilityChanged(int v) { super.onWindowVisibilityChanged(View.VISIBLE); } };
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        web.setWebViewClient(new WebViewClient() {
            /** Anything that is not the panel (Frigate's own pages, for example) opens in the tablet's browser, so the panel stays put. */
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String u = r.getUrl().toString();
                if (u.startsWith("http://homeassistant.local:8123/")) return false;
                try { startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, r.getUrl())); } catch (Exception e) { }
                return true;
            }
            @Override public void onPageFinished(WebView v, String url) { v.evaluateJavascript("if(window.setPinned)setPinned(" + pinned + ")", null); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) v.postDelayed(new Runnable() { @Override public void run() { v.loadUrl(PANEL_URL); } }, 5000); // keep retrying until the panel is back
            }
        });
        web.addJavascriptInterface(new Sleeper(), "WallPanel");
        web.addJavascriptInterface(new Tablet(), "Tablet");
        setContentView(web);
        brand();
        if (getIntent() != null && getIntent().getBooleanExtra("sleep", false)) lockScreen();
        web.loadUrl(PANEL_URL);
        startForegroundService(new Intent(this, ListenService.class));
        keepRemote.run();
    }

    /** Wireless debugging turns itself off after a restart or a Wi-Fi drop. owner 26 Dec: leave it on for good. Only paired computers get in.
        Needs, once: adb shell pm grant au.solarstorm.wallpanel android.permission.WRITE_SECURE_SETTINGS */
    private final Runnable keepRemote = new Runnable() { @Override public void run() {
        try { if (android.provider.Settings.Global.getInt(getContentResolver(), "adb_wifi_enabled", 0) != 1) android.provider.Settings.Global.putInt(getContentResolver(), "adb_wifi_enabled", 1); }
        catch (SecurityException e) { android.util.Log.w("wallpanel", "no permission to keep wireless debugging on"); }
        idle.postDelayed(this, 60_000);
    } };

    /** Called from the panel page: turns the screen off (sleep). Waking is Tablet.wake(), below. */
    public class Sleeper {
        @JavascriptInterface public void sleep() {
            runOnUiThread(new Runnable() { @Override public void run() { lockScreen(); } });
        }
        @JavascriptInterface public void settings() {
            runOnUiThread(new Runnable() { @Override public void run() { tabletSettings(); } });
        }
        @JavascriptInterface public void pin(final boolean on) {
            runOnUiThread(new Runnable() { @Override public void run() { setPinned(on); } });
        }
    }

    /** What visitor() in the page asks of the tablet. */
    public class Tablet {
        @JavascriptInterface public boolean asleep() { return !power.isInteractive(); }
        @JavascriptInterface public void wake() { runOnUiThread(new Runnable() { @Override public void run() { wakeForPerson(); } }); }
        @JavascriptInterface public void rest() { runOnUiThread(new Runnable() { @Override public void run() { visiting = false; touched(); } }); }
        @JavascriptInterface public void sleep() { runOnUiThread(new Runnable() { @Override public void run() { if (visiting) lockScreen(); } }); }   // only if nobody took over
    }
    @SuppressWarnings("deprecation") void wakeForPerson() {
        visiting = true; touched();
        power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE, "home:person").acquire(10_000);
    }

    /** WINDPUSH like the chrome badge on an 80s hi-fi (owner 26 Dec). Goldman Bold, SIL Open Font Licence (licences/Goldman-OFL.txt). */
    void brand() {
        android.app.ActionBar ab = getActionBar();
        if (ab == null) return;
        final android.widget.TextView t = new android.widget.TextView(this);
        t.setText("WINDPUSH");
        t.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 30);
        t.setTextColor(0xFFFFFFFF);
        t.setLetterSpacing(0.1f);
        t.setPadding(0, Math.round(5 * getResources().getDisplayMetrics().density), 0, 0);   // this font sits high in its line
        ab.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(0xFF141618));
        try { t.setTypeface(android.graphics.Typeface.createFromAsset(getAssets(), "goldman.ttf")); }
        catch (RuntimeException e) { t.setTypeface(android.graphics.Typeface.DEFAULT_BOLD); }
        t.addOnLayoutChangeListener(new android.view.View.OnLayoutChangeListener() { @Override public void onLayoutChange(android.view.View v, int l, int top, int r, int b, int ol, int ot, int or, int ob) {
            float base = t.getBaseline(), cap = t.getTextSize() * 0.7f;   // light above, a soft horizon line, light again below
            t.getPaint().setShader(new android.graphics.LinearGradient(0, base - cap, 0, base, new int[] { 0xFFFFFFFF, 0xFFD3D7D9, 0xFF8E9599, 0xFFEDEBE4 }, new float[] { 0f, 0.48f, 0.54f, 1f }, android.graphics.Shader.TileMode.CLAMP));
            t.invalidate();
        } });
        ab.setDisplayShowCustomEnabled(true);
        ab.setCustomView(t, new android.app.ActionBar.LayoutParams(android.app.ActionBar.LayoutParams.WRAP_CONTENT, android.app.ActionBar.LayoutParams.WRAP_CONTENT, android.view.Gravity.CENTER));
    }

    /* Top bar, no room taken from the page: Sleep and Settings (owner 20 Dec). */
    @Override public boolean onCreateOptionsMenu(android.view.Menu menu) {
        menu.add(0, 1, 0, "Sleep").setShowAsAction(android.view.MenuItem.SHOW_AS_ACTION_ALWAYS);
        menu.add(0, 3, 1, pinned ? "Unpin" : "Pin").setShowAsAction(android.view.MenuItem.SHOW_AS_ACTION_ALWAYS);
        menu.add(0, 2, 2, "Settings").setShowAsAction(android.view.MenuItem.SHOW_AS_ACTION_ALWAYS);
        return true;
    }
    @Override public boolean onOptionsItemSelected(android.view.MenuItem item) {
        if (item.getItemId() == 1) { lockScreen(); return true; }
        if (item.getItemId() == 3) { setPinned(!pinned); return true; }
        if (item.getItemId() == 2) {   // our own Settings page, with Help in it; Android's settings if the page is not up
            touched();
            web.evaluateJavascript("(function(){try{if(typeof TILES==='object'&&TILES.settings){if(open!=='settings')show('settings');return 1}}catch(e){}return 0})()", new android.webkit.ValueCallback<String>() {
                @Override public void onReceiveValue(String v) { if (!"1".equals(v)) tabletSettings(); }
            });
            return true;
        }
        return super.onOptionsItemSelected(item);
    }
    void tabletSettings() { startActivity(new android.content.Intent(android.provider.Settings.ACTION_SETTINGS)); }

    /** Sets the pin on the native side and the page side, and redraws the top bar label. */
    void setPinned(boolean on) {
        pinned = on;
        if (on && !visiting) idle.removeCallbacks(sleepWhenIdle); else touched();
        invalidateOptionsMenu();
        if (web != null) web.evaluateJavascript("if(window.setPinned)setPinned(" + on + ")", null);
    }

    void lockScreen() {
        visiting = false;
        DevicePolicyManager dpm = (DevicePolicyManager) getSystemService(Context.DEVICE_POLICY_SERVICE);
        ComponentName admin = new ComponentName(this, AdminReceiver.class);
        if (dpm != null && dpm.isAdminActive(admin)) dpm.lockNow();
    }

    /** Wallboard goes back to sleep after IDLE_SLEEP_MS with no touch (owner 20 Dec: about a minute). */
    static final long IDLE_SLEEP_MS = 60_000;
    private final android.os.Handler idle = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable sleepWhenIdle = new Runnable() { @Override public void run() { lockScreen(); } };

    void touched() {
        idle.removeCallbacks(sleepWhenIdle);
        if (visiting) idle.postDelayed(sleepWhenIdle, VISIT_MAX_MS); else if (!pinned) idle.postDelayed(sleepWhenIdle, IDLE_SLEEP_MS);
    }

    @Override public void onUserInteraction() { super.onUserInteraction(); visiting = false; touched(); }

    @Override protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        if (intent != null && intent.getBooleanExtra("sleep", false)) lockScreen();
    }

    /** When the panel comes back from sleep or from being away, always land on the wallboard home screen. */
    private long pausedAt = 0;
    static final long HOME_AFTER_MS = 5_000;

    @Override protected void onResume() {
        super.onResume(); touched();
        if (pausedAt > 0 && System.currentTimeMillis() - pausedAt > HOME_AFTER_MS) web.evaluateJavascript("if(window.wakeHome)wakeHome()", null); // no reload: the page is already up
    }
    @Override protected void onPause() { super.onPause(); pausedAt = System.currentTimeMillis(); }
    @Override protected void onDestroy() { idle.removeCallbacksAndMessages(null); listen.release(); wifi.release(); web.destroy(); super.onDestroy(); }
}
