package com.offlineconnect.hub;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.util.Log;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.Enumeration;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.SocketFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Ensures local hotspot / Wi-Fi LAN traffic works reliably even when Mobile Data is ON,
 * without ever disabling Mobile Data on the device.
 *
 * 1. Binds the app process to the active TRANSPORT_WIFI network via ConnectivityManager
 *    (removing NET_CAPABILITY_INTERNET so offline hotspots are matched reliably).
 * 2. Provides a lightweight loopback TCP tunnel (127.0.0.1:<ephemeralPort>) for User APK
 *    connections to the Host phone's local server, creating outbound sockets directly from
 *    wifiNetwork.getSocketFactory() so Android never misroutes packets over Cellular Data
 *    and Capacitor WebView never encounters mixed-content or self-signed WSS cert blocks.
 */
public class LocalWifiNetworkManager {
    private static final String TAG = "OfflineHubNet";
    private static final Object NET_LOCK = new Object();
    private static final Object TUNNEL_LOCK = new Object();

    private static volatile Network activeWifiNetwork = null;
    private static ConnectivityManager.NetworkCallback wifiCallback = null;

    // Loopback client tunnel state (User mode -> Host server over Wi-Fi Hotspot)
    private static volatile boolean tunnelRunning = false;
    private static ServerSocket tunnelServerSocket = null;
    private static Thread tunnelAcceptThread = null;
    private static ExecutorService tunnelWorkers = null;
    private static volatile int tunnelLocalPort = 0;
    private static volatile String tunnelTargetHost = null;
    private static volatile int tunnelTargetPort = 0;
    private static volatile boolean tunnelUseTls = false;

    // Optional secondary HTTP media loopback tunnel (when WS tunnel connects directly to :8081)
    private static ServerSocket mediaTunnelServerSocket = null;
    private static Thread mediaTunnelAcceptThread = null;
    private static volatile int mediaTunnelLocalPort = 0;
    private static volatile int mediaTunnelTargetPort = 0;
    private static volatile boolean mediaTunnelUseTls = false;

    public static class NetworkRoleHint {
        public final boolean hotspotActive;
        public final boolean wifiConnected;
        public final boolean mobileDataActive;
        public final String suggestedRole; // "host", "user", or "unknown"
        public final String localIp;
        public final String interfaceName;

        public NetworkRoleHint(
            boolean hotspotActive,
            boolean wifiConnected,
            boolean mobileDataActive,
            String suggestedRole,
            String localIp,
            String interfaceName
        ) {
            this.hotspotActive = hotspotActive;
            this.wifiConnected = wifiConnected;
            this.mobileDataActive = mobileDataActive;
            this.suggestedRole = suggestedRole;
            this.localIp = localIp;
            this.interfaceName = interfaceName;
        }
    }

    public static class WifiBindResult {
        public final boolean bound;
        public final boolean wifiConnected;
        public final boolean mobileDataActive;
        public final String message;

        public WifiBindResult(boolean bound, boolean wifiConnected, boolean mobileDataActive, String message) {
            this.bound = bound;
            this.wifiConnected = wifiConnected;
            this.mobileDataActive = mobileDataActive;
            this.message = message;
        }
    }

    public static class TunnelConnectResult {
        public final boolean connected;
        public final boolean wifiBound;
        public final String localWsUrl;
        public final String localHttpUrl;
        public final String localMediaHttpUrl;
        public final String transport; // "native-ws" or "socketio"
        public final String hostIp;
        public final int hostPort;
        public final String error;

        public TunnelConnectResult(
            boolean connected,
            boolean wifiBound,
            String localWsUrl,
            String localHttpUrl,
            String localMediaHttpUrl,
            String transport,
            String hostIp,
            int hostPort,
            String error
        ) {
            this.connected = connected;
            this.wifiBound = wifiBound;
            this.localWsUrl = localWsUrl;
            this.localHttpUrl = localHttpUrl;
            this.localMediaHttpUrl = localMediaHttpUrl;
            this.transport = transport;
            this.hostIp = hostIp;
            this.hostPort = hostPort;
            this.error = error;
        }
    }

    /**
     * Inspects active interfaces & ConnectivityManager transports to hint whether this device
     * is currently broadcasting a Wi-Fi Hotspot (Host) or joined to one (User).
     */
    public static NetworkRoleHint detectNetworkRoleHint(Context context) {
        Context appCtx = context.getApplicationContext();
        boolean hotspotActive = isHotspotInterfaceActive(appCtx);
        boolean wifiConnected = false;
        boolean mobileDataActive = false;

        try {
            ConnectivityManager cm = (ConnectivityManager) appCtx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                for (Network net : cm.getAllNetworks()) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                    if (caps == null) continue;
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        wifiConnected = true;
                    }
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
                        mobileDataActive = true;
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to query ConnectivityManager capabilities", e);
        }

        HostForegroundService.HotspotIpInfo ipInfo = HostForegroundService.detectHotspotIp();
        String suggested = "unknown";
        if (hotspotActive) {
            suggested = "host";
        } else if (wifiConnected) {
            suggested = "user";
        }

        return new NetworkRoleHint(
            hotspotActive,
            wifiConnected,
            mobileDataActive,
            suggested,
            ipInfo.ip,
            ipInfo.interfaceName
        );
    }

    private static boolean isHotspotInterfaceActive(Context appCtx) {
        // 1. Check WifiManager.isWifiApEnabled via reflection (works across most Android builds)
        try {
            WifiManager wm = (WifiManager) appCtx.getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                Method method = wm.getClass().getDeclaredMethod("isWifiApEnabled");
                method.setAccessible(true);
                Object res = method.invoke(wm);
                if (res instanceof Boolean && (Boolean) res) {
                    return true;
                }
            }
        } catch (Exception ignored) {
            // Fall back to interface inspection below
        }

        // 2. Inspect active Linux network interfaces for SoftAP interfaces (ap0, swlan0, softap0)
        //    or standard Android/iOS hotspot gateway IP (.43.1 / .137.1)
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (!nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName();
                if (name == null) continue;
                String lower = name.toLowerCase(Locale.US);
                boolean isApIface = lower.startsWith("ap")
                    || lower.startsWith("swlan")
                    || lower.startsWith("softap")
                    || lower.startsWith("wlan1");
                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress()) continue;
                    String ip = addr.getHostAddress();
                    if (ip == null) continue;
                    if (isApIface && (ip.startsWith("192.168.") || ip.startsWith("172.") || ip.startsWith("10."))) {
                        return true;
                    }
                    if ("192.168.43.1".equals(ip) || "172.20.10.1".equals(ip)) {
                        return true;
                    }
                }
            }
        } catch (Exception ignored) {}

        return false;
    }

    /**
     * Finds the active Wi-Fi network (even with NO internet access) and binds this process
     * to it so local hotspot traffic never gets misrouted over Mobile Data.
     * Mobile Data stays completely untouched and ON.
     */
    public static WifiBindResult bindProcessToWifi(Context context) {
        Context appCtx = context.getApplicationContext();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return new WifiBindResult(false, false, false, "Wi-Fi process binding requires Android 6.0+.");
        }

        ConnectivityManager cm = (ConnectivityManager) appCtx.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) {
            return new WifiBindResult(false, false, false, "ConnectivityManager unavailable.");
        }

        boolean mobileDataActive = false;
        Network foundWifi = null;

        synchronized (NET_LOCK) {
            try {
                for (Network net : cm.getAllNetworks()) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                    if (caps == null) continue;
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
                        mobileDataActive = true;
                    }
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && foundWifi == null) {
                        foundWifi = net;
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Error scanning networks for Wi-Fi binding", e);
            }

            if (foundWifi != null) {
                activeWifiNetwork = foundWifi;
                try {
                    cm.bindProcessToNetwork(foundWifi);
                    Log.i(TAG, "Bound process to local Wi-Fi network (Mobile Data remains ON).");
                } catch (Exception e) {
                    Log.w(TAG, "bindProcessToNetwork warning", e);
                }
            }

            // Register live Wi-Fi network callback (without NET_CAPABILITY_INTERNET so offline hotspots match!)
            if (wifiCallback == null) {
                try {
                    NetworkRequest request = new NetworkRequest.Builder()
                        .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                        .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        .build();

                    ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                        @Override
                        public void onAvailable(Network network) {
                            synchronized (NET_LOCK) {
                                activeWifiNetwork = network;
                                try {
                                    cm.bindProcessToNetwork(network);
                                    Log.i(TAG, "Wi-Fi callback bound process to local hotspot network.");
                                } catch (Exception ignored) {}
                            }
                        }

                        @Override
                        public void onLost(Network network) {
                            synchronized (NET_LOCK) {
                                if (activeWifiNetwork != null && activeWifiNetwork.equals(network)) {
                                    activeWifiNetwork = null;
                                    try {
                                        cm.bindProcessToNetwork(null);
                                    } catch (Exception ignored) {}
                                }
                            }
                        }
                    };
                    cm.requestNetwork(request, cb);
                    wifiCallback = cb;
                } catch (Exception e) {
                    Log.w(TAG, "requestNetwork(TRANSPORT_WIFI) fallback to direct scan: " + e.getMessage());
                }
            }
        }

        boolean bound = activeWifiNetwork != null;
        return new WifiBindResult(
            bound,
            bound,
            mobileDataActive,
            bound ? "Bound to local Wi-Fi hotspot network." : "Connect to the Host Wi-Fi hotspot first."
        );
    }

    public static void clearWifiBinding(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        Context appCtx = context.getApplicationContext();
        ConnectivityManager cm = (ConnectivityManager) appCtx.getSystemService(Context.CONNECTIVITY_SERVICE);
        synchronized (NET_LOCK) {
            activeWifiNetwork = null;
            if (cm != null) {
                if (wifiCallback != null) {
                    try {
                        cm.unregisterNetworkCallback(wifiCallback);
                    } catch (Exception ignored) {}
                    wifiCallback = null;
                }
                try {
                    cm.bindProcessToNetwork(null);
                } catch (Exception ignored) {}
            }
        }
    }

    /**
     * Starts a local loopback TCP tunnel (127.0.0.1:<ephemeral>) that forwards to the Host
     * directly over the bound Wi-Fi network's SocketFactory.
     */
    public static TunnelConnectResult startClientTunnel(
        Context context,
        String rawHostIp,
        int scannedPort,
        String protocol
    ) {
        String hostIp = rawHostIp != null ? rawHostIp.trim() : "";
        if (hostIp.isEmpty()) {
            return new TunnelConnectResult(false, false, null, null, null, "native-ws", "", 0, "Invalid Host IP address.");
        }

        // Bind to local Wi-Fi hotspot first (Mobile Data stays ON!)
        WifiBindResult bindResult = bindProcessToWifi(context);

        boolean isAndroidHostPort = (scannedPort == 8443 || scannedPort == 8080 || scannedPort == 8081 || scannedPort <= 0);
        String transport = isAndroidHostPort ? "native-ws" : "socketio";

        int resolvedTargetPort = scannedPort > 0 ? scannedPort : 8081;
        boolean resolvedUseTls = false;

        if (isAndroidHostPort) {
            // Android Host ALWAYS runs RealtimeHubWebSocketServer on 0.0.0.0:8081.
            // Prefer direct LAN WS on :8081 over Wi-Fi SocketFactory; fall back to TLS :8443 if :8081 fails.
            if (probeTargetOverWifi(hostIp, HostForegroundService.WS_FALLBACK_PORT, false, 2400)) {
                resolvedTargetPort = HostForegroundService.WS_FALLBACK_PORT;
                resolvedUseTls = false;
            } else if (probeTargetOverWifi(hostIp, HostForegroundService.HTTPS_PORT, true, 2400)) {
                resolvedTargetPort = HostForegroundService.HTTPS_PORT;
                resolvedUseTls = true;
            } else {
                String hint = bindResult.wifiConnected
                    ? "Could not reach Host at " + hostIp + ". Make sure the Host Local Server is ON and you are on the same hotspot."
                    : "Wi-Fi is not connected. Connect to the Host's Wi-Fi hotspot (Mobile Data can stay ON) and scan again.";
                return new TunnelConnectResult(false, bindResult.bound, null, null, null, transport, hostIp, scannedPort, hint);
            }
        } else {
            // Node.js / custom server port (multiplexes plain HTTP & HTTPS on same port)
            boolean plainOk = probeTargetOverWifi(hostIp, scannedPort, false, 2600);
            if (plainOk) {
                resolvedTargetPort = scannedPort;
                resolvedUseTls = false;
            } else if ("https".equalsIgnoreCase(protocol) && probeTargetOverWifi(hostIp, scannedPort, true, 2600)) {
                resolvedTargetPort = scannedPort;
                resolvedUseTls = true;
            } else {
                String hint = bindResult.wifiConnected
                    ? "Could not reach Host server at " + hostIp + ":" + scannedPort + "."
                    : "Connect to the Host's Wi-Fi hotspot first (Mobile Data can stay ON).";
                return new TunnelConnectResult(false, bindResult.bound, null, null, null, transport, hostIp, scannedPort, hint);
            }
        }

        synchronized (TUNNEL_LOCK) {
            stopClientTunnelLocked();
            try {
                ServerSocket ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress("127.0.0.1", 0), 32);

                tunnelServerSocket = ss;
                tunnelLocalPort = ss.getLocalPort();
                tunnelTargetHost = hostIp;
                tunnelTargetPort = resolvedTargetPort;
                tunnelUseTls = resolvedUseTls;
                tunnelWorkers = Executors.newCachedThreadPool();
                tunnelRunning = true;

                tunnelAcceptThread = new Thread(LocalWifiNetworkManager::tunnelAcceptLoop, "OfflineHub-WifiTunnel");
                tunnelAcceptThread.setDaemon(true);
                tunnelAcceptThread.start();

                String localWsUrl = "ws://127.0.0.1:" + tunnelLocalPort + (resolvedUseTls ? "/ws" : "");
                String localHttpUrl = "http://127.0.0.1:" + tunnelLocalPort;
                String localMediaHttpUrl = localHttpUrl;

                // When WS tunnel targets Android's plain WS port (:8081), spin up a companion loopback HTTP tunnel
                // to the Host's HTTP/HTTPS server (:8443 or :8080) so Watch Party video streaming works over Wi-Fi.
                if (isAndroidHostPort && resolvedTargetPort == HostForegroundService.WS_FALLBACK_PORT) {
                    int mPort = 0;
                    boolean mTls = false;
                    if (probeTargetOverWifi(hostIp, HostForegroundService.HTTPS_PORT, true, 1600)) {
                        mPort = HostForegroundService.HTTPS_PORT;
                        mTls = true;
                    } else if (probeTargetOverWifi(hostIp, HostForegroundService.HTTP_FALLBACK_PORT, false, 1600)) {
                        mPort = HostForegroundService.HTTP_FALLBACK_PORT;
                        mTls = false;
                    }
                    if (mPort > 0) {
                        try {
                            ServerSocket mss = new ServerSocket();
                            mss.setReuseAddress(true);
                            mss.bind(new InetSocketAddress("127.0.0.1", 0), 32);
                            mediaTunnelServerSocket = mss;
                            mediaTunnelLocalPort = mss.getLocalPort();
                            mediaTunnelTargetPort = mPort;
                            mediaTunnelUseTls = mTls;
                            mediaTunnelAcceptThread = new Thread(
                                LocalWifiNetworkManager::mediaTunnelAcceptLoop,
                                "OfflineHub-MediaTunnel"
                            );
                            mediaTunnelAcceptThread.setDaemon(true);
                            mediaTunnelAcceptThread.start();
                            localMediaHttpUrl = "http://127.0.0.1:" + mediaTunnelLocalPort;
                        } catch (Exception ignored) {
                            // Keep fallback
                        }
                    }
                }

                Log.i(TAG, "Client Wi-Fi tunnel ready on 127.0.0.1:" + tunnelLocalPort
                    + " -> " + hostIp + ":" + resolvedTargetPort + " (tls=" + resolvedUseTls + ", wifiBound=" + bindResult.bound + ")");

                return new TunnelConnectResult(
                    true,
                    bindResult.bound,
                    localWsUrl,
                    localHttpUrl,
                    localMediaHttpUrl,
                    transport,
                    hostIp,
                    scannedPort > 0 ? scannedPort : resolvedTargetPort,
                    null
                );
            } catch (Exception e) {
                stopClientTunnelLocked();
                return new TunnelConnectResult(
                    false,
                    bindResult.bound,
                    null,
                    null,
                    null,
                    transport,
                    hostIp,
                    scannedPort,
                    "Failed to initialize local hotspot tunnel: " + e.getMessage()
                );
            }
        }
    }

    public static void stopClientTunnel() {
        synchronized (TUNNEL_LOCK) {
            stopClientTunnelLocked();
        }
    }

    private static void stopClientTunnelLocked() {
        tunnelRunning = false;
        tunnelLocalPort = 0;
        tunnelTargetHost = null;
        tunnelTargetPort = 0;
        tunnelUseTls = false;
        mediaTunnelLocalPort = 0;
        mediaTunnelTargetPort = 0;
        mediaTunnelUseTls = false;
        if (tunnelServerSocket != null) {
            try { tunnelServerSocket.close(); } catch (Exception ignored) {}
            tunnelServerSocket = null;
        }
        if (mediaTunnelServerSocket != null) {
            try { mediaTunnelServerSocket.close(); } catch (Exception ignored) {}
            mediaTunnelServerSocket = null;
        }
        if (tunnelWorkers != null) {
            try { tunnelWorkers.shutdownNow(); } catch (Exception ignored) {}
            tunnelWorkers = null;
        }
        tunnelAcceptThread = null;
        mediaTunnelAcceptThread = null;
    }

    private static void tunnelAcceptLoop() {
        while (tunnelRunning && tunnelServerSocket != null && !tunnelServerSocket.isClosed()) {
            try {
                Socket localClient = tunnelServerSocket.accept();
                if (!tunnelRunning) {
                    closeQuietly(localClient);
                    break;
                }
                ExecutorService pool = tunnelWorkers;
                if (pool != null) {
                    pool.execute(() -> handleTunnelConnection(localClient, tunnelTargetPort, tunnelUseTls));
                } else {
                    closeQuietly(localClient);
                }
            } catch (IOException e) {
                if (tunnelRunning) {
                    Log.w(TAG, "Client tunnel accept warning: " + e.getMessage());
                }
            }
        }
    }

    private static void mediaTunnelAcceptLoop() {
        while (tunnelRunning && mediaTunnelServerSocket != null && !mediaTunnelServerSocket.isClosed()) {
            try {
                Socket localClient = mediaTunnelServerSocket.accept();
                if (!tunnelRunning) {
                    closeQuietly(localClient);
                    break;
                }
                ExecutorService pool = tunnelWorkers;
                if (pool != null) {
                    pool.execute(() -> handleTunnelConnection(localClient, mediaTunnelTargetPort, mediaTunnelUseTls));
                } else {
                    closeQuietly(localClient);
                }
            } catch (IOException e) {
                if (tunnelRunning) {
                    Log.w(TAG, "Media tunnel accept warning: " + e.getMessage());
                }
            }
        }
    }

    private static void handleTunnelConnection(Socket localClient, int targetPort, boolean useTls) {
        Socket upstream = null;
        try {
            localClient.setTcpNoDelay(true);
            String host = tunnelTargetHost;
            if (host == null || targetPort <= 0) {
                closeQuietly(localClient);
                return;
            }

            upstream = openSocketOverWifi(host, targetPort, useTls, 5000);
            upstream.setTcpNoDelay(true);

            final Socket finalLocal = localClient;
            final Socket finalUpstream = upstream;
            final InputStream upIn = upstream.getInputStream();
            final OutputStream localOut = localClient.getOutputStream();
            final InputStream localIn = localClient.getInputStream();
            final OutputStream upOut = upstream.getOutputStream();

            ExecutorService pool = tunnelWorkers;
            if (pool == null) {
                closeQuietly(localClient);
                closeQuietly(upstream);
                return;
            }

            pool.execute(() -> {
                try {
                    pipe(upIn, localOut);
                } catch (IOException ignored) {
                } finally {
                    closeQuietly(finalLocal);
                    closeQuietly(finalUpstream);
                }
            });

            pipe(localIn, upOut);
        } catch (Exception e) {
            Log.w(TAG, "Client tunnel relay closed: " + e.getMessage());
        } finally {
            closeQuietly(upstream);
            closeQuietly(localClient);
        }
    }

    private static boolean probeTargetOverWifi(String host, int port, boolean useTls, int timeoutMs) {
        Socket s = null;
        try {
            s = openSocketOverWifi(host, port, useTls, timeoutMs);
            return s.isConnected();
        } catch (Exception e) {
            Log.d(TAG, "Probe failed for " + host + ":" + port + " (tls=" + useTls + "): " + e.getMessage());
            return false;
        } finally {
            closeQuietly(s);
        }
    }

    /**
     * Opens a TCP (or local self-signed TLS) socket explicitly through the active Wi-Fi Network's
     * SocketFactory so Android routes traffic exclusively over the local hotspot interface
     * even when Mobile Data is ON.
     */
    private static Socket openSocketOverWifi(String host, int port, boolean useTls, int timeoutMs) throws Exception {
        Socket baseSocket;
        Network wifi = activeWifiNetwork;
        if (wifi != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            SocketFactory sf = wifi.getSocketFactory();
            baseSocket = sf.createSocket();
        } else {
            baseSocket = new Socket();
        }
        baseSocket.setTcpNoDelay(true);
        baseSocket.connect(new InetSocketAddress(host, port), timeoutMs);

        if (!useTls) {
            return baseSocket;
        }

        // Local hotspot self-signed TLS trust wrapper (only for local LAN / hotspot Host tunnel)
        SSLContext sc = SSLContext.getInstance("TLS");
        sc.init(null, new TrustManager[]{ new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] chain, String authType) {}
            @Override public void checkServerTrusted(X509Certificate[] chain, String authType) {}
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        } }, new SecureRandom());

        SSLSocketFactory sslFactory = sc.getSocketFactory();
        SSLSocket sslSocket = (SSLSocket) sslFactory.createSocket(baseSocket, host, port, true);
        sslSocket.setTcpNoDelay(true);
        sslSocket.startHandshake();
        return sslSocket;
    }

    private static void pipe(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
            out.flush();
        }
    }

    private static void closeQuietly(Socket s) {
        if (s != null) {
            try { s.close(); } catch (Exception ignored) {}
        }
    }
}
