package com.zim365travel.concierge;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.location.*;
import android.os.*;
import android.webkit.CookieManager;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.DateFormat;
import java.util.Date;
import java.util.Locale;

/** Sends the client's latest place while they choose to share. A notice with a Stop button shows the whole time, and it ends by itself. */
public class ShareService extends Service implements LocationListener {
  static final String STOP = "stop";
  private LocationManager lm; private HandlerThread net; private Handler io, main; private Location best; private long sentAt, until;

  static SharedPreferences prefs(Context c) { return c.getSharedPreferences("share", MODE_PRIVATE); }
  static long until(Context c) { long t = prefs(c).getLong("until", 0); return t > System.currentTimeMillis() ? t : 0; }
  static void clear(Context c) { prefs(c).edit().clear().commit(); }

  @Override public void onCreate() { super.onCreate(); lm = getSystemService(LocationManager.class); net = new HandlerThread("365-net"); net.start(); io = new Handler(net.getLooper()); main = new Handler(Looper.getMainLooper()); }
  @Override public IBinder onBind(Intent i) { return null; }

  @Override public int onStartCommand(Intent i, int f, int id) {
    if (i != null && STOP.equals(i.getAction())) { end(true); return START_NOT_STICKY; }
    until = i != null ? i.getLongExtra("until", 0) : until(this);
    try { startForeground(1, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION); } catch (Exception e) { clear(this); stopSelf(); return START_NOT_STICKY; }
    if (until <= System.currentTimeMillis()) { end(true); return START_NOT_STICKY; }
    prefs(this).edit().putLong("until", until).commit();
    sentAt = 0; lm.removeUpdates(this);
    int on = 0;
    for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) try { if (lm.getProvider(p) != null) { lm.requestLocationUpdates(p, 60000, 0, this, Looper.getMainLooper()); on++; Location l = lm.getLastKnownLocation(p); if (l != null && System.currentTimeMillis() - l.getTime() < 300000) onLocationChanged(l); } } catch (SecurityException e) { /* approximate only: GPS is not allowed */ }
    if (on == 0) { end(true); return START_NOT_STICKY; }
    main.removeCallbacksAndMessages(null); main.postDelayed(() -> end(true), until - System.currentTimeMillis());
    return START_STICKY;
  }

  private Notification note() {
    getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("share", "Location sharing", NotificationManager.IMPORTANCE_LOW));
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE), stop = PendingIntent.getService(this, 1, new Intent(this, ShareService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
    return new Notification.Builder(this, "share").setSmallIcon(R.drawable.ic_pin).setColor(0xFF0D2620).setContentTitle("You are sharing your location").setContentText("With your concierge, until " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(new Date(until))).setContentIntent(open).setOngoing(true).addAction(new Notification.Action.Builder(null, "Stop sharing", stop).build()).build();
  }

  @Override public void onLocationChanged(Location l) {
    long now = System.currentTimeMillis();
    if (now >= until) { end(true); return; }
    if (best != null && now - best.getTime() < 90000 && l.getAccuracy() > best.getAccuracy() * 2) return; // keep the better recent fix
    best = l;
    if (now - sentAt < 55000) return;
    sentAt = now;
    final String b = String.format(Locale.US, "{\"type\":\"loc\",\"id\":\"%%s\",\"data\":{\"lat\":%.6f,\"lon\":%.6f,\"acc\":%d,\"until\":%d}}", l.getLatitude(), l.getLongitude(), Math.round(l.getAccuracy()), until);
    io.post(() -> { int c = post(b); if (c == 401 || c == 403) main.post(() -> end(false)); else if (c != 200) sentAt = 0; });
  }
  @Override public void onProviderDisabled(String p) {} @Override public void onProviderEnabled(String p) {} @Override public void onStatusChanged(String p, int s, Bundle b) {}

  private void end(boolean tell) {
    boolean had = prefs(this).contains("until") || until > 0;
    clear(this); lm.removeUpdates(this); main.removeCallbacksAndMessages(null); until = 0;
    if (tell && had) io.post(() -> { post("{\"type\":\"loc\",\"id\":\"%s\",\"del\":true}"); main.post(this::done); }); else done();
  }
  private void done() { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); }
  @Override public void onDestroy() { lm.removeUpdates(this); main.removeCallbacksAndMessages(null); net.quitSafely(); super.onDestroy(); }

  /** Uses the client's own signed-in session. Only their own place can be written with it. */
  private int post(String body) {
    HttpURLConnection c = null;
    try {
      String ck = CookieManager.getInstance().getCookie(MainActivity.SITE); if (ck == null) return 401;
      String id = prefs(this).getString("id", null);
      if (id == null) { c = (HttpURLConnection) new URL(MainActivity.SITE + "api/me").openConnection(); c.setConnectTimeout(20000); c.setReadTimeout(20000); c.setRequestProperty("Cookie", ck); if (c.getResponseCode() != 200) return c.getResponseCode(); String r = new String(c.getInputStream().readAllBytes(), StandardCharsets.UTF_8); c.disconnect(); org.json.JSONObject o = new org.json.JSONObject(r); if (!"guest".equals(o.optString("kind"))) return 401; id = o.getString("ref"); if (until > 0) prefs(this).edit().putString("id", id).apply(); }
      c = (HttpURLConnection) new URL(MainActivity.SITE + "api/save").openConnection(); c.setConnectTimeout(20000); c.setReadTimeout(20000); c.setRequestMethod("POST"); c.setDoOutput(true); c.setRequestProperty("Cookie", ck); c.setRequestProperty("Content-Type", "application/json"); c.setRequestProperty("x-365", "1");
      try (OutputStream o = c.getOutputStream()) { o.write(body.replace("%s", id).getBytes(StandardCharsets.UTF_8)); }
      return c.getResponseCode();
    } catch (Exception e) { return 0; } finally { if (c != null) c.disconnect(); }
  }
}
