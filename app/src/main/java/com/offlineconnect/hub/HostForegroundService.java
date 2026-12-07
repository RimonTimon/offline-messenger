package com.offlineconnect.hub;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;

public class HostForegroundService extends Service {
    private static final String TAG = "OfflineHubServer";
    public static final String BIND_HOST = "0.0.0.0";
    public static final int HTTPS_PORT = 8443;
    public static final int WSS_PORT = 8443; // Same port as HTTPS via LocalTlsProxyServer!
    public static final int INTERNAL_HTTP_PORT = 18080;
    public static final int HTTP_FALLBACK_PORT = 8080;
    public static final int WS_FALLBACK_PORT = 8081;
    private static final String KEYSTORE_ASSET = "keystore.p12";
    private static final String KEYSTORE_PASS = "offline123";

    public static final String ACTION_START = "com.offlineconnect.hub.ACTION_START_SERVER";
    public static final String ACTION_STOP = "com.offlineconnect.hub.ACTION_STOP_SERVER";
    public static final String ACTION_REFRESH_NOTIFICATION = "com.offlineconnect.hub.ACTION_REFRESH_NOTIFICATION";

    private static final String CHANNEL_ID = "offline_hub_local_server";
    private static final int NOTIFICATION_ID = 48443;

    private static final Pattern IGNORED_IFACES = Pattern.compile(
        "^(lo\\d*)$|rmnet|r_rmnet|ccmni|pdp_ip|pdp\\d|wwan|clat|seth_lte|epdg|cellular|v4-rmnet|v4-ccmni|qmi|mbim|ims\\d*",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern DEPRIORITIZED_VIRTUAL = Pattern.compile(
        "^(docker|veth|br-|virbr|utun|tun\\d|tap\\d|wg\\d)|tailscale|dummy",
        Pattern.CASE_INSENSITIVE
    );

    private static final Pattern PREFERRED_HOTSPOT = Pattern.compile(
        "^(ap\\d*|swlan\\d*|softap|wlan\\d*|en0)$|wi-?fi",
        Pattern.CASE_INSENSITIVE
    );

    private static final Object SERVER_LOCK = new Object();
    private static volatile boolean running = false;
    private static volatile boolean httpsListening = false;
    private static volatile boolean httpFallbackListening = false;
    private static volatile int activeHttpPort = HTTPS_PORT;
    private static volatile int activeWsPort = WSS_PORT;
    private static volatile String lastSslError = null;
    private static volatile String lastFatalError = null;

    private static StaticAssetHttpServer internalHttpsBackend;
    private static LocalTlsProxyServer tlsProxyServer;
    private static StaticAssetHttpServer httpFallbackServer;
    private static RealtimeHubWebSocketServer sharedWsServer;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    public static class HotspotIpInfo {
        public final String ip;
        public final String interfaceName;
        public final List<String> allIps;

        public HotspotIpInfo(String ip, String interfaceName, List<String> allIps) {
            this.ip = ip;
            this.interfaceName = interfaceName;
            this.allIps = allIps;
        }
    }

    public static class StartResult {
        public final boolean running;
        public final boolean tlsEnabled;
        public final boolean httpFallbackActive;
        public final int activePort;
        public final int activeWsPort;
        public final String sslError;
        public final String error;

        public StartResult(
            boolean running,
            boolean tlsEnabled,
            boolean httpFallbackActive,
            int activePort,
            int activeWsPort,
            String sslError,
            String error
        ) {
            this.running = running;
            this.tlsEnabled = tlsEnabled;
            this.httpFallbackActive = httpFallbackActive;
            this.activePort = activePort;
            this.activeWsPort = activeWsPort;
            this.sslError = sslError;
            this.error = error;
        }
    }

    private static class IpCandidate {
        final String ip;
        final String iface;
        final int score;

        IpCandidate(String ip, String iface, int score) {
            this.ip = ip;
            this.iface = iface;
            this.score = score;
        }
    }

    public static boolean isServerRunning() {
        return running && sharedWsServer != null && (
            (tlsProxyServer != null && tlsProxyServer.isAlive())
            || (httpFallbackServer != null && httpFallbackServer.isAlive())
        );
    }

    public static boolean isTlsActive() {
        return httpsListening;
    }

    public static boolean isHttpFallbackListening() {
        return httpFallbackListening;
    }

    public static int getActiveHttpPort() {
        return activeHttpPort;
    }

    public static int getActiveWsPort() {
        return activeWsPort;
    }

    public static String getLastSslError() {
        return lastSslError;
    }

    public static String getLastFatalError() {
        return lastFatalError;
    }

    public static void broadcastHostInfo(HotspotIpInfo info) {
        if (!isServerRunning() || sharedWsServer == null) return;
        sharedWsServer.broadcastHostInfo(info);
    }

    /**
     * Synchronously starts:
     * 1. Shared Java-WebSocket hub on 0.0.0.0:8081 (used directly by host loopback and tunneled over TLS)
     * 2. Internal NanoHTTPD asset server on 127.0.0.1:18080
     * 3. Single-port TLS Multiplexing Proxy on 0.0.0.0:8443 (handles BOTH HTTPS & WSS on port 8443!)
     * 4. Plain HTTP server on 0.0.0.0:8080 (auto-redirects to HTTPS :8443 when TLS is active, or falls back)
     */
    public static StartResult startEmbeddedServersSync(Context context) {
        synchronized (SERVER_LOCK) {
            if (isServerRunning()) {
                return new StartResult(
                    true,
                    httpsListening,
                    httpFallbackListening,
                    activeHttpPort,
                    activeWsPort,
                    lastSslError,
                    null
                );
            }

            stopEmbeddedServersSync();
            lastSslError = null;
            lastFatalError = null;

            Context appCtx = context.getApplicationContext();

            // 1. Start the single shared WebSocket hub on 0.0.0.0:8081
            try {
                RealtimeHubWebSocketServer ws = new RealtimeHubWebSocketServer(BIND_HOST, WS_FALLBACK_PORT, false);
                ws.setReuseAddr(true);
                ws.setConnectionLostTimeout(15);
                ws.start();

                if (!ws.awaitStarted(1800)) {
                    Exception wsErr = ws.getStartError();
                    try { ws.stop(300); } catch (Exception ignored) {}
                    throw new IllegalStateException(
                        "WebSocket hub failed to bind 0.0.0.0:" + WS_FALLBACK_PORT + ": "
                            + (wsErr != null ? wsErr.getMessage() : "bind timeout")
                    );
                }
                sharedWsServer = ws;
            } catch (Exception e) {
                lastFatalError = "WebSocket hub error (" + e.getClass().getSimpleName() + "): " + e.getMessage();
                Log.e(TAG, lastFatalError, e);
                stopEmbeddedServersSync();
                return new StartResult(false, false, false, HTTPS_PORT, WSS_PORT, null, lastFatalError);
            }

            // 2. Start HTTPS + WSS on single port 0.0.0.0:8443 using pure-Java LocalTlsProxyServer
            SSLContext sslContext = null;
            try {
                sslContext = loadSslContextFromAssets(appCtx);
            } catch (Exception e) {
                lastSslError = "SSL keystore init failed (" + e.getClass().getSimpleName() + "): " + e.getMessage();
                Log.e(TAG, lastSslError, e);
            }

            if (sslContext != null) {
                try {
                    StaticAssetHttpServer backend = new StaticAssetHttpServer(appCtx, "127.0.0.1", INTERNAL_HTTP_PORT, true);
                    backend.start(5000, false);
                    if (!backend.isAlive()) {
                        throw new IllegalStateException("Internal HTTP backend failed to bind 127.0.0.1:" + INTERNAL_HTTP_PORT);
                    }

                    LocalTlsProxyServer proxy = new LocalTlsProxyServer(
                        BIND_HOST,
                        HTTPS_PORT,
                        INTERNAL_HTTP_PORT,
                        WS_FALLBACK_PORT,
                        sslContext
                    );
                    proxy.start();

                    if (!proxy.isAlive() || !probeLocalPort(HTTPS_PORT, 700)) {
                        proxy.stop();
                        backend.stop();
                        throw new IllegalStateException("TLS proxy did not accept connections on 0.0.0.0:" + HTTPS_PORT);
                    }

                    internalHttpsBackend = backend;
                    tlsProxyServer = proxy;
                    httpsListening = true;
                    Log.i(TAG, "Single-port HTTPS & WSS listening on 0.0.0.0:" + HTTPS_PORT);
                } catch (Exception e) {
                    lastSslError = "HTTPS/WSS proxy failed (" + e.getClass().getSimpleName() + "): " + e.getMessage();
                    Log.e(TAG, lastSslError, e);
                    cleanupTlsServers();
                }
            }

            // 3. Always bind plain HTTP server on 0.0.0.0:8080 (auto-redirects to HTTPS :8443 if TLS is active, else fallback)
            String httpFallbackErr = null;
            try {
                StaticAssetHttpServer plainHttp = new StaticAssetHttpServer(appCtx, BIND_HOST, HTTP_FALLBACK_PORT, false);
                plainHttp.start(5000, false);

                if (!plainHttp.isAlive() || !probeLocalPort(HTTP_FALLBACK_PORT, 700)) {
                    try { plainHttp.stop(); } catch (Exception ignored) {}
                    throw new IllegalStateException("HTTP port " + HTTP_FALLBACK_PORT + " did not accept connections on 0.0.0.0");
                }

                httpFallbackServer = plainHttp;
                httpFallbackListening = true;
                Log.i(TAG, "HTTP port 0.0.0.0:" + HTTP_FALLBACK_PORT + " listening (" + (httpsListening ? "HTTPS redirect" : "fallback") + ").");
            } catch (Exception e) {
                httpFallbackErr = "HTTP fallback failed (" + e.getClass().getSimpleName() + "): " + e.getMessage();
                Log.e(TAG, httpFallbackErr, e);
                cleanupFallbackServers();
            }

            if (httpsListening) {
                activeHttpPort = HTTPS_PORT;
                activeWsPort = WSS_PORT;
                running = true;
                return new StartResult(true, true, httpFallbackListening, HTTPS_PORT, WSS_PORT, lastSslError, null);
            }

            if (httpFallbackListening) {
                activeHttpPort = HTTP_FALLBACK_PORT;
                activeWsPort = WS_FALLBACK_PORT;
                running = true;
                return new StartResult(true, false, true, HTTP_FALLBACK_PORT, WS_FALLBACK_PORT, lastSslError, null);
            }

            stopEmbeddedServersSync();
            StringBuilder combined = new StringBuilder();
            if (lastSslError != null) combined.append(lastSslError);
            if (httpFallbackErr != null) {
                if (combined.length() > 0) combined.append(" | ");
                combined.append(httpFallbackErr);
            }
            lastFatalError = combined.length() > 0
                ? combined.toString()
                : "Failed to bind embedded server sockets on 0.0.0.0:8443 and 0.0.0.0:8080";
            return new StartResult(false, false, false, HTTPS_PORT, WSS_PORT, lastSslError, lastFatalError);
        }
    }

    public static void stopEmbeddedServersSync() {
        synchronized (SERVER_LOCK) {
            running = false;
            cleanupTlsServers();
            cleanupFallbackServers();
            if (sharedWsServer != null) {
                try { RealtimeHubWebSocketServer.resetHostLockOnShutdown(); } catch (Exception ignored) {}
                try { sharedWsServer.stop(400); } catch (Exception ignored) {}
                sharedWsServer = null;
            }
        }
    }

    private static void cleanupTlsServers() {
        httpsListening = false;
        if (tlsProxyServer != null) {
            try { tlsProxyServer.stop(); } catch (Exception ignored) {}
            tlsProxyServer = null;
        }
        if (internalHttpsBackend != null) {
            try { internalHttpsBackend.stop(); } catch (Exception ignored) {}
            internalHttpsBackend = null;
        }
    }

    private static void cleanupFallbackServers() {
        httpFallbackListening = false;
        if (httpFallbackServer != null) {
            try { httpFallbackServer.stop(); } catch (Exception ignored) {}
            httpFallbackServer = null;
        }
    }

    private static boolean probeLocalPort(int port, int timeoutMs) {
        try (Socket socket = new Socket()) {
            socket.connect(new InetSocketAddress("127.0.0.1", port), timeoutMs);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Port probe failed for 127.0.0.1:" + port + " -> " + e.getMessage());
            return false;
        }
    }

    private static SSLContext loadSslContextFromAssets(Context context) throws Exception {
        KeyStore keyStore = KeyStore.getInstance("PKCS12");
        char[] password = KEYSTORE_PASS.toCharArray();
        try (InputStream keystoreStream = context.getAssets().open(KEYSTORE_ASSET)) {
            keyStore.load(keystoreStream, password);
        }
        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(keyStore, password);

        SSLContext sslContext = SSLContext.getInstance("TLS");
        sslContext.init(kmf.getKeyManagers(), null, null);
        return sslContext;
    }

    public static HotspotIpInfo detectHotspotIp() {
        List<IpCandidate> candidates = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;

                String ifaceName = nif.getName();
                if (ifaceName == null || IGNORED_IFACES.matcher(ifaceName).find()) {
                    continue;
                }

                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;

                    String ip = addr.getHostAddress();
                    if (ip == null || ip.startsWith("127.")) continue;
                    // Ignore carrier-grade NAT (100.64.0.0/10) commonly assigned to Mobile Data
                    if (isCarrierGradeNat(ip)) continue;

                    int score = 0;
                    if (ip.startsWith("192.168.43.")) score += 140;
                    else if (ip.startsWith("172.20.10.")) score += 135;
                    else if (ip.startsWith("192.168.137.")) score += 125;
                    else if (ip.startsWith("192.168.")) score += 105;
                    else if (isPrivate172(ip)) score += 90;
                    else if (ip.startsWith("10.")) score += 60;
                    else if (ip.startsWith("169.254.")) score -= 80;
                    else continue; // Reject public/carrier routable IPs when Mobile Data is ON

                    String lowerIface = ifaceName.toLowerCase(Locale.US);
                    if (lowerIface.startsWith("ap") || lowerIface.startsWith("swlan") || lowerIface.startsWith("softap")) {
                        score += 55;
                    } else if (PREFERRED_HOTSPOT.matcher(ifaceName).find()) {
                        score += 30;
                    }

                    if (DEPRIORITIZED_VIRTUAL.matcher(ifaceName).find()) {
                        score -= 60;
                    }

                    candidates.add(new IpCandidate(ip, ifaceName, score));
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Error enumerating network interfaces", e);
        }

        Collections.sort(candidates, Comparator.comparingInt((IpCandidate c) -> c.score).reversed());

        if (candidates.isEmpty()) {
            return new HotspotIpInfo("192.168.43.1", "hotspot", Collections.singletonList("192.168.43.1"));
        }

        Set<String> uniqueIps = new LinkedHashSet<>();
        for (IpCandidate c : candidates) {
            uniqueIps.add(c.ip);
        }
        return new HotspotIpInfo(candidates.get(0).ip, candidates.get(0).iface, new ArrayList<>(uniqueIps));
    }

    private static boolean isPrivate172(String ip) {
        String[] parts = ip.split("\\.");
        if (parts.length != 4 || !"172".equals(parts[0])) return false;
        try {
            int second = Integer.parseInt(parts[1]);
            return second >= 16 && second <= 31;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    private static boolean isCarrierGradeNat(String ip) {
        String[] parts = ip.split("\\.");
        if (parts.length != 4 || !"100".equals(parts[0])) return false;
        try {
            int second = Integer.parseInt(parts[1]);
            return second >= 64 && second <= 127;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;

        if (ACTION_STOP.equals(action)) {
            stopEmbeddedServersSync();
            releaseLocks();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        HotspotIpInfo ipInfo = detectHotspotIp();
        Notification notification = buildNotification(ipInfo);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        if (ACTION_REFRESH_NOTIFICATION.equals(action)) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, notification);
            }
            return START_STICKY;
        }

        acquireLocks();
        if (!isServerRunning()) {
            startEmbeddedServersSync(getApplicationContext());
            Notification updated = buildNotification(detectHotspotIp());
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, updated);
            }
        }
        return START_STICKY;
    }

    private void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OfflineHub::LocalServerWakeLock");
                    wakeLock.setReferenceCounted(false);
                    wakeLock.acquire(6L * 60L * 60L * 1000L);
                }
            }
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                        ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                        : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = wm.createWifiLock(mode, "OfflineHub::LocalServerWifiLock");
                    wifiLock.setReferenceCounted(false);
                    wifiLock.acquire();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not acquire wake/wifi locks", e);
        }
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
        wakeLock = null;
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {}
        wifiLock = null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "letter Local Server",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("letter local server active.");
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(HotspotIpInfo info) {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, pendingFlags);

        Intent stopIntent = new Intent(this, HostForegroundService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 1, stopIntent, pendingFlags);

        String scheme = httpsListening ? "https" : "http";
        String text = scheme + "://" + info.ip + ":" + activeHttpPort + (httpsListening ? " (HTTPS & WSS)" : " (HTTP Fallback)");

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("letter Server Active")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(contentIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop Server", stopPending)
            .build();
    }

    @Override
    public void onDestroy() {
        stopEmbeddedServersSync();
        releaseLocks();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
