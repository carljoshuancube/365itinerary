package com.zim365travel.concierge;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.*;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.regex.Pattern;

/** Shows the 365 web app, and adds the three things a web page cannot do: share location with the screen off, save files, open WhatsApp. */
public class MainActivity extends Activity {
  static final String HOST = "zim365-concierge.vercel.app", SITE = "https://" + HOST + "/";
  private WebView web;
  private ValueCallback<Uri[]> picker;
  private long pendingUntil;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    web = new WebView(this);
    setContentView(web);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setAllowFileAccess(false); s.setAllowContentAccess(false);
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
    web.addJavascriptInterface(new Bridge(), "Native365");
    web.setWebViewClient(new WebViewClient() {
      // Only our own site may load in the main frame, so no other page can ever reach the bridge from there.
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (!r.isForMainFrame() || ours(u)) return false;
        if ("zim365".equals(u.getScheme())) { open(u); return true; }
        try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (Exception e) { /* nothing on the phone opens it */ }
        return true;
      }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (r.isForMainFrame()) v.loadDataWithBaseURL(null, "<body style='font:18px sans-serif;background:#0D2620;color:#fff;padding:32px'><h2>No signal</h2><p>Check your connection, then open the app again.</p><p><a style='color:#CCF45C' href='" + SITE + "'>Try again</a></p>", "text/html", "utf-8", null);
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
        if (picker != null) picker.onReceiveValue(null);
        picker = cb;
        try { startActivityForResult(p.createIntent(), 7); } catch (Exception e) { picker = null; return false; }
        return true;
      }
    });
    if (b != null) web.restoreState(b); else if (!open(getIntent().getData())) web.loadUrl(SITE);
  }

  static boolean ours(Uri u) { return "https".equals(u.getScheme()) && HOST.equals(u.getHost()); }

  /** zim365://g/TOKEN opens a client's own trip; zim365://s/TOKEN a provider's bookings. */
  private boolean open(Uri u) {
    if (u == null || !"zim365".equals(u.getScheme()) || u.getHost() == null || !u.getHost().matches("[gs]")) return false;
    String t = u.getLastPathSegment();
    if (t == null || !Pattern.matches("[\\w-]{16,80}", t)) return false;
    web.loadUrl(SITE + "?app=" + System.currentTimeMillis() + "#" + u.getHost() + "-" + t);
    return true;
  }

  @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); open(i.getData()); }
  @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); web.saveState(b); }
  @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }
  @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
  @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }

  @Override protected void onActivityResult(int c, int r, Intent d) {
    super.onActivityResult(c, r, d);
    if (c == 7 && picker != null) { picker.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r, d)); picker = null; }
  }

  private boolean has(String p) { return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

  private void begin(long until) {
    ArrayList<String> ask = new ArrayList<>();
    if (!has(Manifest.permission.ACCESS_FINE_LOCATION)) { ask.add(Manifest.permission.ACCESS_FINE_LOCATION); ask.add(Manifest.permission.ACCESS_COARSE_LOCATION); }
    if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) ask.add(Manifest.permission.POST_NOTIFICATIONS);
    pendingUntil = until;
    if (ask.isEmpty()) launch(); else requestPermissions(ask.toArray(new String[0]), 9);
  }

  @Override public void onRequestPermissionsResult(int c, String[] p, int[] r) { super.onRequestPermissionsResult(c, p, r); if (c == 9) launch(); }

  private void launch() {
    if (pendingUntil <= System.currentTimeMillis()) return;
    if (!has(Manifest.permission.ACCESS_FINE_LOCATION) && !has(Manifest.permission.ACCESS_COARSE_LOCATION)) { web.evaluateJavascript("window.H365&&H365.locFail&&H365.locFail()", null); return; }
    CookieManager.getInstance().flush();
    startForegroundService(new Intent(this, ShareService.class).putExtra("until", pendingUntil));
  }

  class Bridge {
    private boolean allowed() {
      final String[] u = new String[1]; final Object lock = new Object(); final boolean[] done = new boolean[1];
      runOnUiThread(() -> { synchronized (lock) { u[0] = web.getUrl(); done[0] = true; lock.notifyAll(); } });
      synchronized (lock) { long end = System.currentTimeMillis() + 1500; while (!done[0] && System.currentTimeMillis() < end) try { lock.wait(300); } catch (InterruptedException e) { return false; } }
      return u[0] != null && ours(Uri.parse(u[0]));
    }
    @JavascriptInterface public void startShare(String until) { if (!allowed()) return; try { long t = (long) Double.parseDouble(until); runOnUiThread(() -> begin(t)); } catch (NumberFormatException e) { /* ignore */ } }
    @JavascriptInterface public void stopShare() { if (allowed()) { ShareService.clear(MainActivity.this); stopService(new Intent(MainActivity.this, ShareService.class)); } }
    @JavascriptInterface public String sharingUntil() { return String.valueOf(ShareService.until(MainActivity.this)); }
    /** Saves to Downloads, then offers to share it, for example to WhatsApp. */
    @JavascriptInterface public boolean saveFile(String name, String mime, String data) {
      if (!allowed()) return false;
      try {
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name.replaceAll("[\\\\/:*?\"<>|]", "-")); v.put(MediaStore.MediaColumns.MIME_TYPE, mime); v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/365 Travel");
        Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        try (OutputStream o = getContentResolver().openOutputStream(u)) { o.write(Base64.decode(data, Base64.DEFAULT)); }
        Intent i = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        runOnUiThread(() -> { try { startActivity(Intent.createChooser(i, name)); } catch (Exception e) { /* saved anyway */ } });
        return true;
      } catch (Exception e) { return false; }
    }
  }
}
