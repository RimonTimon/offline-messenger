package com.offlineconnect.hub;

import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLServerSocketFactory;
import javax.net.ssl.SSLSocket;

/**
 * Pure-Java TLS Multiplexing Reverse Proxy on 0.0.0.0:8443.
 * Terminates TLSv1.2/TLSv1.3 cleanly using Android Conscrypt and routes:
 *  - WebSocket Upgrade requests ("Upgrade: websocket") -> 127.0.0.1:8081 (Java-WebSocket)
 *  - Standard HTTPS HTTP/1.1 requests                  -> 127.0.0.1:18080 (NanoHTTPD)
 *
 * Because BOTH HTTPS and WSS share port 8443, external browsers (Chrome/Safari)
 * only trust the self-signed certificate ONCE and get instant Camera/Mic + WSS access.
 */
public class LocalTlsProxyServer {
    private static final String TAG = "OfflineHubTLS";
    private static final int MAX_HEADER_BYTES = 16 * 1024;

    private final String bindHost;
    private final int tlsPort;
    private final int upstreamHttpPort;
    private final int upstreamWsPort;
    private final SSLContext sslContext;

    private volatile boolean running = false;
    private SSLServerSocket serverSocket;
    private Thread acceptThread;
    private ExecutorService workerPool;

    public LocalTlsProxyServer(
        String bindHost,
        int tlsPort,
        int upstreamHttpPort,
        int upstreamWsPort,
        SSLContext sslContext
    ) {
        this.bindHost = bindHost;
        this.tlsPort = tlsPort;
        this.upstreamHttpPort = upstreamHttpPort;
        this.upstreamWsPort = upstreamWsPort;
        this.sslContext = sslContext;
    }

    public void start() throws IOException {
        if (running) return;

        SSLServerSocketFactory factory = sslContext.getServerSocketFactory();
        SSLServerSocket ss = (SSLServerSocket) factory.createServerSocket();
        ss.setReuseAddress(true);

        // Select only modern TLS protocols supported by Android Conscrypt (never SSLv3)
        String[] supported = ss.getSupportedProtocols();
        List<String> safeProtocols = new ArrayList<>();
        if (supported != null) {
            List<String> supList = Arrays.asList(supported);
            if (supList.contains("TLSv1.3")) safeProtocols.add("TLSv1.3");
            if (supList.contains("TLSv1.2")) safeProtocols.add("TLSv1.2");
        }
        if (!safeProtocols.isEmpty()) {
            ss.setEnabledProtocols(safeProtocols.toArray(new String[0]));
        }
        ss.setNeedClientAuth(false);
        ss.setWantClientAuth(false);
        ss.bind(new InetSocketAddress(bindHost, tlsPort), 64);

        this.serverSocket = ss;
        this.workerPool = Executors.newCachedThreadPool();
        this.running = true;

        this.acceptThread = new Thread(this::acceptLoop, "OfflineHub-TLS-Accept");
        this.acceptThread.setDaemon(true);
        this.acceptThread.start();
        Log.i(TAG, "TLS multiplexer listening on " + bindHost + ":" + tlsPort
            + " (HTTP->127.0.0.1:" + upstreamHttpPort + ", WS->127.0.0.1:" + upstreamWsPort + ")");
    }

    public boolean isAlive() {
        return running && serverSocket != null && !serverSocket.isClosed() && serverSocket.isBound();
    }

    public void stop() {
        running = false;
        if (serverSocket != null) {
            try { serverSocket.close(); } catch (Exception ignored) {}
            serverSocket = null;
        }
        if (workerPool != null) {
            try { workerPool.shutdownNow(); } catch (Exception ignored) {}
            workerPool = null;
        }
    }

    private void acceptLoop() {
        while (running && serverSocket != null && !serverSocket.isClosed()) {
            try {
                Socket client = serverSocket.accept();
                if (!running) {
                    closeQuietly(client);
                    break;
                }
                workerPool.execute(() -> handleClient(client));
            } catch (IOException e) {
                if (running) {
                    Log.w(TAG, "TLS accept warning: " + e.getMessage());
                }
            }
        }
    }

    private void handleClient(Socket client) {
        Socket upstream = null;
        try {
            client.setTcpNoDelay(true);
            client.setSoTimeout(15000);

            if (client instanceof SSLSocket) {
                ((SSLSocket) client).startHandshake();
            }

            InputStream clientIn = client.getInputStream();
            OutputStream clientOut = client.getOutputStream();

            // Read initial HTTP request headers up to \r\n\r\n to detect WebSocket Upgrade
            ByteArrayOutputStream headerBuf = new ByteArrayOutputStream(1024);
            int prev3 = -1, prev2 = -1, prev1 = -1;
            int b;
            while (headerBuf.size() < MAX_HEADER_BYTES && (b = clientIn.read()) != -1) {
                headerBuf.write(b);
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && b == '\n') {
                    break;
                }
                prev3 = prev2;
                prev2 = prev1;
                prev1 = b;
            }

            byte[] initialBytes = headerBuf.toByteArray();
            if (initialBytes.length == 0) {
                closeQuietly(client);
                return;
            }

            String headerText = new String(initialBytes, "ISO-8859-1");
            String lowerHeaders = headerText.toLowerCase(Locale.US);
            boolean isWebSocket = lowerHeaders.contains("upgrade: websocket")
                || lowerHeaders.contains("sec-websocket-key:");

            // Tag proxied external TLS connections with real client IP so RealtimeHubWebSocketServer
            // never confuses remote WSS clients with the local loopback Host APK.
            String remoteIp = "";
            if (client.getInetAddress() != null) {
                remoteIp = client.getInetAddress().getHostAddress();
            }
            byte[] forwardBytes = initialBytes;
            if (headerText.endsWith("\r\n\r\n")) {
                String injected = headerText.substring(0, headerText.length() - 2)
                    + "X-OfflineHub-Proxied: 1\r\n"
                    + (remoteIp != null && !remoteIp.isEmpty() ? "X-Forwarded-For: " + remoteIp + "\r\n" : "")
                    + "\r\n";
                forwardBytes = injected.getBytes("ISO-8859-1");
            }

            int targetPort = isWebSocket ? upstreamWsPort : upstreamHttpPort;

            // Remove read timeout for long-lived WebSocket tunnels; keep generous timeout for HTTP
            client.setSoTimeout(isWebSocket ? 0 : 30000);

            upstream = new Socket();
            upstream.setTcpNoDelay(true);
            upstream.connect(new InetSocketAddress("127.0.0.1", targetPort), 3000);
            upstream.setSoTimeout(isWebSocket ? 0 : 30000);

            OutputStream upstreamOut = upstream.getOutputStream();
            InputStream upstreamIn = upstream.getInputStream();

            upstreamOut.write(forwardBytes);
            upstreamOut.flush();

            final Socket finalClient = client;
            final Socket finalUpstream = upstream;

            // Pipe upstream -> client on background worker thread
            workerPool.execute(() -> {
                try {
                    pipe(upstreamIn, clientOut);
                } catch (IOException ignored) {
                } finally {
                    closeQuietly(finalClient);
                    closeQuietly(finalUpstream);
                }
            });

            // Pipe client -> upstream on current thread
            pipe(clientIn, upstreamOut);
        } catch (IOException ignored) {
            // Normal EOF / probe disconnect / client reset
        } finally {
            closeQuietly(upstream);
            closeQuietly(client);
        }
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
