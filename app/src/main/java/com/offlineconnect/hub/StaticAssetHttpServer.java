package com.offlineconnect.hub;

import android.content.ContentResolver;
import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import fi.iki.elonen.NanoHTTPD;

/**
 * Embedded NanoHTTPD server inside Android.
 * - Internal instance (127.0.0.1:18080) serves HTTPS clients behind LocalTlsProxyServer (0.0.0.0:8443)
 * - Fallback instance (0.0.0.0:8080) auto-redirects browsers to HTTPS (:8443) when TLS is active,
 *   or serves plain HTTP directly if TLS failed to initialize.
 */
public class StaticAssetHttpServer extends NanoHTTPD {
    private static final String TAG = "StaticAssetHttp";
    private static final String ASSETS_ROOT = "public/";
    private static final String WATCH_PARTY_STREAM_PREFIX = "/api/watch-party/stream/";
    private static final String VIDEO_WALL_STREAM_PREFIX = "/api/videowall/stream/";
    private final Context appContext;
    private final AssetManager assetManager;
    private final boolean tlsUpstreamMode;
    private final int publicPort;
    private static final Map<String, String> MIME_TYPES = new HashMap<>();

    public static class WatchPartyVideoEntry {
        public final String videoId;
        public final Uri uri;
        public final String mimeType;
        public final long sizeBytes;

        public WatchPartyVideoEntry(String videoId, Uri uri, String mimeType, long sizeBytes) {
            this.videoId = videoId;
            this.uri = uri;
            this.mimeType = mimeType;
            this.sizeBytes = sizeBytes;
        }
    }

    private static volatile WatchPartyVideoEntry activeWatchPartyVideo = null;
    private static volatile WatchPartyVideoEntry activeVideoWallVideo = null;

    public static class HostedFileEntry {
        public final String transferId;
        public final Uri uri;
        public final File file;
        public final String name;
        public final String mimeType;
        public final long sizeBytes;

        public HostedFileEntry(String transferId, Uri uri, File file, String name, String mimeType, long sizeBytes) {
            this.transferId = transferId;
            this.uri = uri;
            this.file = file;
            this.name = name;
            this.mimeType = mimeType;
            this.sizeBytes = sizeBytes;
        }
    }

    private static final Map<String, HostedFileEntry> hostedFiles = new ConcurrentHashMap<>();

    public static void registerHostedFile(String transferId, Uri uri, File file, String name, String mimeType, long sizeBytes) {
        if (transferId == null || transferId.isEmpty()) return;
        hostedFiles.put(transferId, new HostedFileEntry(
            transferId,
            uri,
            file,
            name != null ? name : "file.bin",
            mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream",
            Math.max(0L, sizeBytes)
        ));
    }

    public static void setWatchPartyVideo(String videoId, Uri uri, String mimeType, long sizeBytes) {
        if (videoId == null || videoId.isEmpty() || uri == null) {
            activeWatchPartyVideo = null;
            return;
        }
        String safeMime = (mimeType != null && mimeType.toLowerCase(Locale.US).startsWith("video/"))
            ? mimeType
            : "video/mp4";
        activeWatchPartyVideo = new WatchPartyVideoEntry(videoId, uri, safeMime, Math.max(0L, sizeBytes));
    }

    public static void clearWatchPartyVideo() {
        activeWatchPartyVideo = null;
    }

    public static void setVideoWallVideo(String videoId, Uri uri, String mimeType, long sizeBytes) {
        if (videoId == null || videoId.isEmpty() || uri == null) {
            activeVideoWallVideo = null;
            return;
        }
        String safeMime = (mimeType != null && mimeType.toLowerCase(Locale.US).startsWith("video/"))
            ? mimeType
            : "video/mp4";
        activeVideoWallVideo = new WatchPartyVideoEntry(videoId, uri, safeMime, Math.max(0L, sizeBytes));
    }

    public static void clearVideoWallVideo() {
        activeVideoWallVideo = null;
    }

    static {
        MIME_TYPES.put("html", "text/html; charset=utf-8");
        MIME_TYPES.put("htm", "text/html; charset=utf-8");
        MIME_TYPES.put("js", "application/javascript; charset=utf-8");
        MIME_TYPES.put("mjs", "application/javascript; charset=utf-8");
        MIME_TYPES.put("css", "text/css; charset=utf-8");
        MIME_TYPES.put("json", "application/json; charset=utf-8");
        MIME_TYPES.put("svg", "image/svg+xml");
        MIME_TYPES.put("png", "image/png");
        MIME_TYPES.put("jpg", "image/jpeg");
        MIME_TYPES.put("jpeg", "image/jpeg");
        MIME_TYPES.put("webp", "image/webp");
        MIME_TYPES.put("gif", "image/gif");
        MIME_TYPES.put("ico", "image/x-icon");
        MIME_TYPES.put("woff", "font/woff");
        MIME_TYPES.put("woff2", "font/woff2");
        MIME_TYPES.put("ttf", "font/ttf");
        MIME_TYPES.put("wasm", "application/wasm");
        MIME_TYPES.put("webmanifest", "application/manifest+json");
    }

    public StaticAssetHttpServer(Context context, String hostname, int bindPort, boolean tlsUpstreamMode) {
        super(hostname, bindPort);
        this.appContext = context.getApplicationContext();
        this.assetManager = this.appContext.getAssets();
        this.tlsUpstreamMode = tlsUpstreamMode;
        this.publicPort = tlsUpstreamMode ? HostForegroundService.HTTPS_PORT : bindPort;
    }

    @Override
    public Response serve(IHTTPSession session) {
        String uri = session.getUri();
        if (uri == null || uri.isEmpty()) uri = "/";

        if (Method.OPTIONS.equals(session.getMethod())) {
            Response preflight = newFixedLengthResponse(Response.Status.NO_CONTENT, MIME_PLAINTEXT, "");
            addSecurityAndCorsHeaders(preflight);
            return preflight;
        }

        if ("/api/health".equals(uri)) {
            return buildHealthJson();
        }

        if ("/api/host-info".equals(uri)
            || "/api/host-info/refresh".equals(uri)
            || "/api/refresh-ip".equals(uri)
            || "/api/network-info".equals(uri)) {
            boolean shouldBroadcast = "/api/host-info/refresh".equals(uri) || "/api/refresh-ip".equals(uri);
            return buildHostInfoJson(shouldBroadcast);
        }

        if (uri.startsWith(WATCH_PARTY_STREAM_PREFIX)) {
            return serveVideoEntryStream(session, activeWatchPartyVideo, uri.substring(WATCH_PARTY_STREAM_PREFIX.length()));
        }

        if (uri.startsWith(VIDEO_WALL_STREAM_PREFIX)) {
            return serveVideoEntryStream(session, activeVideoWallVideo, uri.substring(VIDEO_WALL_STREAM_PREFIX.length()));
        }

        if ("/api/watch-party/upload".equals(uri) && Method.POST.equals(session.getMethod())) {
            return handleWatchPartyUpload(session);
        }

        if ("/api/files/upload".equals(uri) && Method.POST.equals(session.getMethod())) {
            return handleFileUpload(session);
        }

        if (uri.startsWith("/api/files/download/")) {
            return serveHostedFile(session, uri.substring("/api/files/download/".length()));
        }

        if (uri.startsWith("/api/")) {
            Response notFoundApi = newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"Not found\"}");
            addSecurityAndCorsHeaders(notFoundApi);
            return notFoundApi;
        }

        // Automatically upgrade plain HTTP (:8080) browser visits to HTTPS (:8443) whenever TLS is active
        // so user phones always get Secure Context for Camera & Microphone permissions!
        if (!tlsUpstreamMode && HostForegroundService.isTlsActive()) {
            String hostHeader = session.getHeaders().get("host");
            String hostOnly = HostForegroundService.detectHotspotIp().ip;
            if (hostHeader != null && !hostHeader.isEmpty()) {
                int colon = hostHeader.indexOf(':');
                String parsed = (colon > 0 ? hostHeader.substring(0, colon) : hostHeader).trim();
                if (!parsed.isEmpty() && parsed.length() <= 64 && parsed.matches("^[A-Za-z0-9.\\-]+$")) {
                    hostOnly = parsed;
                }
            }
            String safeUri = uri.replace("\r", "").replace("\n", "");
            if (!safeUri.startsWith("/") || safeUri.startsWith("//")) {
                safeUri = "/";
            }
            String redirectTarget = "https://" + hostOnly + ":" + HostForegroundService.HTTPS_PORT + safeUri;
            Response redirect = newFixedLengthResponse(Response.Status.REDIRECT, MIME_PLAINTEXT, "Redirecting to HTTPS...");
            redirect.addHeader("Location", redirectTarget);
            addSecurityAndCorsHeaders(redirect);
            return redirect;
        }

        String sanitized = sanitizeAssetPath(uri);
        Response fileResponse = tryServeAsset(sanitized);
        if (fileResponse != null) {
            addSecurityAndCorsHeaders(fileResponse);
            return fileResponse;
        }

        // Fall back to public/index.html for unknown SPA routes
        Response spa = tryServeAsset("index.html");
        if (spa != null) {
            addSecurityAndCorsHeaders(spa);
            return spa;
        }

        Response notFound = newFixedLengthResponse(Response.Status.NOT_FOUND, MIME_PLAINTEXT, "Not Found");
        addSecurityAndCorsHeaders(notFound);
        return notFound;
    }

    private Response buildHealthJson() {
        try {
            HostForegroundService.HotspotIpInfo info = HostForegroundService.detectHotspotIp();
            boolean useTls = tlsUpstreamMode || HostForegroundService.isTlsActive();
            int port = useTls ? HostForegroundService.HTTPS_PORT : HostForegroundService.HTTP_FALLBACK_PORT;
            int wsPort = useTls ? HostForegroundService.HTTPS_PORT : HostForegroundService.WS_FALLBACK_PORT;
            String scheme = useTls ? "https" : "http";
            String wsUrl = useTls
                ? "wss://" + info.ip + ":" + HostForegroundService.HTTPS_PORT + "/ws"
                : "ws://" + info.ip + ":" + HostForegroundService.WS_FALLBACK_PORT;

            JSONObject obj = new JSONObject();
            obj.put("status", "ok");
            obj.put("ip", info.ip);
            obj.put("port", port);
            obj.put("wsPort", wsPort);
            obj.put("url", scheme + "://" + info.ip + ":" + port);
            obj.put("wsUrl", wsUrl);
            obj.put("transport", "native-ws");
            obj.put("tlsEnabled", useTls);
            Response res = newFixedLengthResponse(Response.Status.OK, "application/json", obj.toString());
            addSecurityAndCorsHeaders(res);
            return res;
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, e.getMessage());
        }
    }

    private Response buildHostInfoJson(boolean broadcast) {
        try {
            HostForegroundService.HotspotIpInfo info = HostForegroundService.detectHotspotIp();
            if (broadcast) {
                HostForegroundService.broadcastHostInfo(info);
            }
            boolean useTls = tlsUpstreamMode || HostForegroundService.isTlsActive();
            int port = useTls ? HostForegroundService.HTTPS_PORT : publicPort;
            int wsPort = useTls ? HostForegroundService.HTTPS_PORT : HostForegroundService.WS_FALLBACK_PORT;
            String scheme = useTls ? "https" : "http";
            String activeUrl = scheme + "://" + info.ip + ":" + port;
            String activeWsUrl = useTls
                ? "wss://" + info.ip + ":" + HostForegroundService.HTTPS_PORT + "/ws"
                : "ws://" + info.ip + ":" + HostForegroundService.WS_FALLBACK_PORT;
            String httpsUrl = "https://" + info.ip + ":" + HostForegroundService.HTTPS_PORT;
            String httpUrl = "http://" + info.ip + ":" + HostForegroundService.HTTP_FALLBACK_PORT;

            JSONObject obj = new JSONObject();
            obj.put("ip", info.ip);
            obj.put("hostIp", info.ip);
            obj.put("port", port);
            obj.put("wsPort", wsPort);
            obj.put("url", activeUrl);
            obj.put("httpsUrl", httpsUrl);
            obj.put("httpUrl", httpUrl);
            obj.put("wsUrl", activeWsUrl);
            obj.put("transport", "native-ws");
            obj.put("interfaceName", info.interfaceName);
            obj.put("tlsEnabled", useTls);
            obj.put("certFingerprint", useTls ? "Local TLS (PKCS12)" : "Plain HTTP Fallback");

            JSONArray arr = new JSONArray();
            for (String candidate : info.allIps) {
                arr.put(candidate);
            }
            obj.put("allIps", arr);

            Response res = newFixedLengthResponse(Response.Status.OK, "application/json", obj.toString());
            addSecurityAndCorsHeaders(res);
            return res;
        } catch (Exception e) {
            return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, e.getMessage());
        }
    }

    private Response tryServeAsset(String relativePath) {
        try {
            String assetPath = ASSETS_ROOT + relativePath;
            InputStream stream = assetManager.open(assetPath);
            String mime = resolveMimeType(relativePath);
            Response res = newChunkedResponse(Response.Status.OK, mime, stream);
            if (relativePath.startsWith("assets/")) {
                res.addHeader("Cache-Control", "public, max-age=31536000, immutable");
            } else {
                res.addHeader("Cache-Control", "no-cache");
            }
            return res;
        } catch (IOException e) {
            return null;
        }
    }

    private String sanitizeAssetPath(String uri) {
        String clean = uri == null ? "" : uri;
        int qIdx = clean.indexOf('?');
        if (qIdx >= 0) clean = clean.substring(0, qIdx);
        clean = clean.replace('\\', '/').replace("\0", "");
        String lower = clean.toLowerCase(Locale.US);
        if (lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c")) {
            return "index.html";
        }
        while (clean.contains("..")) {
            clean = clean.replace("..", "");
        }
        while (clean.startsWith("/")) clean = clean.substring(1);
        if (clean.isEmpty()) return "index.html";
        return clean;
    }

    private String resolveMimeType(String filename) {
        int dot = filename.lastIndexOf('.');
        if (dot >= 0 && dot < filename.length() - 1) {
            String ext = filename.substring(dot + 1).toLowerCase(Locale.US);
            String mime = MIME_TYPES.get(ext);
            if (mime != null) return mime;
        }
        return "application/octet-stream";
    }

    private Response serveVideoEntryStream(IHTTPSession session, WatchPartyVideoEntry entry, String rawVideoId) {
        String requestedId = rawVideoId != null ? rawVideoId.trim() : "";
        int qIdx = requestedId.indexOf('?');
        if (qIdx >= 0) requestedId = requestedId.substring(0, qIdx);

        if (entry == null || !entry.videoId.equals(requestedId)) {
            Response notFound = newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"Video stream not found\"}");
            addSecurityAndCorsHeaders(notFound);
            return notFound;
        }

        ContentResolver resolver = appContext.getContentResolver();
        try {
            long totalSize = entry.sizeBytes;
            ParcelFileDescriptor pfd = null;
            AssetFileDescriptor afd = null;
            try {
                afd = resolver.openAssetFileDescriptor(entry.uri, "r");
                if (afd != null && afd.getLength() > 0) {
                    totalSize = afd.getLength();
                }
            } catch (Exception ignored) {
                afd = null;
            }

            if (afd == null) {
                pfd = resolver.openFileDescriptor(entry.uri, "r");
                if (pfd != null && pfd.getStatSize() > 0) {
                    totalSize = pfd.getStatSize();
                }
            }

            if (afd == null && pfd == null) {
                Response unavailable = newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"Cannot open video file\"}");
                addSecurityAndCorsHeaders(unavailable);
                return unavailable;
            }

            if (totalSize <= 0L) {
                InputStream fallbackStream = afd != null ? afd.createInputStream() : new ParcelFileDescriptor.AutoCloseInputStream(pfd);
                Response res = newChunkedResponse(Response.Status.OK, entry.mimeType, fallbackStream);
                res.addHeader("Cache-Control", "no-store");
                addSecurityAndCorsHeaders(res);
                return res;
            }

            String rangeHeader = session.getHeaders().get("range");
            long start = 0L;
            long end = totalSize - 1L;
            boolean isPartial = false;
            boolean invalidRange = false;

            if (rangeHeader != null && !rangeHeader.trim().isEmpty()) {
                String trimmedRange = rangeHeader.trim();
                if (!trimmedRange.toLowerCase(Locale.US).startsWith("bytes=")) {
                    invalidRange = true;
                } else {
                    String rangeSpec = trimmedRange.substring(6).trim();
                    int comma = rangeSpec.indexOf(',');
                    if (comma >= 0) rangeSpec = rangeSpec.substring(0, comma).trim();
                    int dash = rangeSpec.indexOf('-');
                    if (dash < 0) {
                        invalidRange = true;
                    } else {
                        String startPart = rangeSpec.substring(0, dash).trim();
                        String endPart = rangeSpec.substring(dash + 1).trim();
                        try {
                            if (startPart.isEmpty() && endPart.isEmpty()) {
                                invalidRange = true;
                            } else if (startPart.isEmpty()) {
                                // Suffix byte range: bytes=-N (used by iOS Safari & Chrome to probe MP4 moov atom)
                                long suffixLength = Long.parseLong(endPart);
                                if (suffixLength <= 0L) {
                                    invalidRange = true;
                                } else {
                                    start = Math.max(0L, totalSize - suffixLength);
                                    end = totalSize - 1L;
                                    isPartial = true;
                                }
                            } else {
                                start = Long.parseLong(startPart);
                                if (start < 0L) {
                                    invalidRange = true;
                                } else if (!endPart.isEmpty()) {
                                    end = Math.min(totalSize - 1L, Long.parseLong(endPart));
                                    isPartial = true;
                                } else {
                                    end = totalSize - 1L;
                                    isPartial = true;
                                }
                            }
                        } catch (NumberFormatException nfe) {
                            invalidRange = true;
                        }
                    }
                }
            }

            if (invalidRange || start >= totalSize || start > end) {
                if (afd != null) try { afd.close(); } catch (Exception ignored) {}
                if (pfd != null) try { pfd.close(); } catch (Exception ignored) {}
                Response invalid = newFixedLengthResponse(Response.Status.RANGE_NOT_SATISFIABLE, MIME_PLAINTEXT, "");
                invalid.addHeader("Content-Range", "bytes */" + totalSize);
                addSecurityAndCorsHeaders(invalid);
                return invalid;
            }

            long contentLength = end - start + 1L;

            // Handle HEAD metadata probes cleanly without opening/reading the entire video
            if (Method.HEAD.equals(session.getMethod())) {
                if (afd != null) try { afd.close(); } catch (Exception ignored) {}
                if (pfd != null) try { pfd.close(); } catch (Exception ignored) {}
                Response headRes = newFixedLengthResponse(
                    isPartial ? Response.Status.PARTIAL_CONTENT : Response.Status.OK,
                    entry.mimeType,
                    ""
                );
                headRes.addHeader("Accept-Ranges", "bytes");
                headRes.addHeader("Cache-Control", "no-store");
                headRes.addHeader("Content-Length", String.valueOf(contentLength));
                if (isPartial) {
                    headRes.addHeader("Content-Range", "bytes " + start + "-" + end + "/" + totalSize);
                }
                addSecurityAndCorsHeaders(headRes);
                return headRes;
            }

            FileInputStream fis = afd != null
                ? afd.createInputStream()
                : new ParcelFileDescriptor.AutoCloseInputStream(pfd);

            if (start > 0L) {
                long channelBaseOffset = afd != null ? Math.max(0L, afd.getStartOffset()) : 0L;
                try {
                    fis.getChannel().position(channelBaseOffset + start);
                } catch (Exception channelEx) {
                    long remainingSkip = start;
                    while (remainingSkip > 0L) {
                        long skipped = fis.skip(remainingSkip);
                        if (skipped <= 0L) break;
                        remainingSkip -= skipped;
                    }
                }
            }

            InputStream bounded = new BoundedFileInputStream(fis, contentLength, afd, pfd);
            Response res = newFixedLengthResponse(
                isPartial ? Response.Status.PARTIAL_CONTENT : Response.Status.OK,
                entry.mimeType,
                bounded,
                contentLength
            );
            res.addHeader("Accept-Ranges", "bytes");
            res.addHeader("Cache-Control", "no-store");
            if (isPartial) {
                res.addHeader("Content-Range", "bytes " + start + "-" + end + "/" + totalSize);
            }
            addSecurityAndCorsHeaders(res);
            return res;
        } catch (Exception e) {
            Log.w(TAG, "Watch Party stream error: " + e.getMessage());
            Response err = newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json", "{\"error\":\"Video stream failed\"}");
            addSecurityAndCorsHeaders(err);
            return err;
        }
    }

    private static final class BoundedFileInputStream extends InputStream {
        private final InputStream delegate;
        private final AssetFileDescriptor afd;
        private final ParcelFileDescriptor pfd;
        private long remaining;

        BoundedFileInputStream(InputStream delegate, long length, AssetFileDescriptor afd, ParcelFileDescriptor pfd) {
            this.delegate = delegate;
            this.remaining = Math.max(0L, length);
            this.afd = afd;
            this.pfd = pfd;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0L) return -1;
            int b = delegate.read();
            if (b != -1) remaining--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (remaining <= 0L) return -1;
            int toRead = (int) Math.min(len, remaining);
            int n = delegate.read(b, off, toRead);
            if (n > 0) remaining -= n;
            return n;
        }

        @Override
        public void close() throws IOException {
            try { delegate.close(); } catch (Exception ignored) {}
            if (afd != null) try { afd.close(); } catch (Exception ignored) {}
            if (pfd != null) try { pfd.close(); } catch (Exception ignored) {}
        }
    }

    private void addSecurityAndCorsHeaders(Response response) {
        response.addHeader("Access-Control-Allow-Origin", "*");
        response.addHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
        response.addHeader("Access-Control-Allow-Headers", "Content-Type, Range");
        response.addHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length");
        response.addHeader("X-Content-Type-Options", "nosniff");
        response.addHeader("Referrer-Policy", "no-referrer");
        response.addHeader("Permissions-Policy", "camera=*, microphone=*, display-capture=*");
    }

    private Response handleFileUpload(IHTTPSession session) {
        try {
            Map<String, String> params = session.getParms();
            String transferId = params != null ? params.get("transferId") : null;
            if (transferId == null || transferId.trim().isEmpty()) {
                transferId = "ft-" + UUID.randomUUID().toString().substring(0, 12);
            }
            transferId = transferId.replaceAll("[^A-Za-z0-9._-]", "");
            long offset = 0L;
            if (params != null && params.get("offset") != null) {
                try { offset = Math.max(0L, Long.parseLong(params.get("offset"))); } catch (Exception ignored) {}
            }
            String filename = params != null && params.get("name") != null ? params.get("name") : "file.bin";
            String mimeType = params != null && params.get("mime") != null ? params.get("mime") : "application/octet-stream";

            File dir = new File(appContext.getCacheDir(), "uploads");
            if (!dir.exists()) dir.mkdirs();
            File dest = new File(dir, transferId + ".bin");

            String lenHeader = session.getHeaders().get("content-length");
            long contentLength = -1L;
            if (lenHeader != null) {
                try { contentLength = Long.parseLong(lenHeader.trim()); } catch (Exception ignored) {}
            }

            InputStream in = session.getInputStream();
            long written = 0L;
            try (RandomAccessFile raf = new RandomAccessFile(dest, "rw")) {
                raf.seek(offset);
                byte[] buf = new byte[262144];
                long remaining = contentLength;
                while (remaining != 0L) {
                    int toRead = remaining > 0L ? (int) Math.min(buf.length, remaining) : buf.length;
                    int n = in.read(buf, 0, toRead);
                    if (n <= 0) break;
                    raf.write(buf, 0, n);
                    written += n;
                    if (remaining > 0L) remaining -= n;
                }
            }

            long totalBytes = dest.length();
            registerHostedFile(transferId, null, dest, filename, mimeType, totalBytes);

            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("completed", true);
            obj.put("transferId", transferId);
            obj.put("uploadedBytes", totalBytes);
            obj.put("writtenBytes", written);
            obj.put("downloadUrl", "/api/files/download/" + transferId);
            Response res = newFixedLengthResponse(Response.Status.OK, "application/json", obj.toString());
            addSecurityAndCorsHeaders(res);
            return res;
        } catch (Exception e) {
            Response err = newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json", "{\"error\":\"Upload failed\"}");
            addSecurityAndCorsHeaders(err);
            return err;
        }
    }

    private Response handleWatchPartyUpload(IHTTPSession session) {
        try {
            String videoId = "wp-" + UUID.randomUUID().toString().substring(0, 12);
            String mimeType = session.getHeaders().get("content-type");
            if (mimeType == null || !mimeType.toLowerCase(Locale.US).startsWith("video/")) {
                mimeType = "video/mp4";
            }
            File dir = new File(appContext.getCacheDir(), "watchparty");
            if (!dir.exists()) dir.mkdirs();
            File dest = new File(dir, videoId + ".mp4");

            String lenHeader = session.getHeaders().get("content-length");
            long contentLength = -1L;
            if (lenHeader != null) {
                try { contentLength = Long.parseLong(lenHeader.trim()); } catch (Exception ignored) {}
            }

            InputStream in = session.getInputStream();
            try (FileOutputStream fos = new FileOutputStream(dest)) {
                byte[] buf = new byte[65536];
                long remaining = contentLength;
                while (remaining != 0L) {
                    int toRead = remaining > 0L ? (int) Math.min(buf.length, remaining) : buf.length;
                    int n = in.read(buf, 0, toRead);
                    if (n <= 0) break;
                    fos.write(buf, 0, n);
                    if (remaining > 0L) remaining -= n;
                }
            }

            long sizeBytes = dest.length();
            setWatchPartyVideo(videoId, Uri.fromFile(dest), mimeType, sizeBytes);

            JSONObject obj = new JSONObject();
            obj.put("videoId", videoId);
            obj.put("streamPath", WATCH_PARTY_STREAM_PREFIX + videoId);
            obj.put("sizeBytes", sizeBytes);
            obj.put("mimeType", mimeType);
            Response res = newFixedLengthResponse(Response.Status.OK, "application/json", obj.toString());
            addSecurityAndCorsHeaders(res);
            return res;
        } catch (Exception e) {
            Response err = newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json", "{\"error\":\"Watch upload failed\"}");
            addSecurityAndCorsHeaders(err);
            return err;
        }
    }

    private Response serveHostedFile(IHTTPSession session, String rawTransferId) {
        String transferId = rawTransferId != null ? rawTransferId.trim() : "";
        int qIdx = transferId.indexOf('?');
        if (qIdx >= 0) transferId = transferId.substring(0, qIdx);
        transferId = transferId.replaceAll("[^A-Za-z0-9._-]", "");

        HostedFileEntry entry = hostedFiles.get(transferId);
        if (entry == null) {
            File fallbackFile = new File(new File(appContext.getCacheDir(), "uploads"), transferId + ".bin");
            if (fallbackFile.exists()) {
                entry = new HostedFileEntry(transferId, null, fallbackFile, transferId + ".bin", "application/octet-stream", fallbackFile.length());
            }
        }
        if (entry == null) {
            Response notFound = newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"File not found\"}");
            addSecurityAndCorsHeaders(notFound);
            return notFound;
        }

        try {
            long totalSize = entry.sizeBytes;
            AssetFileDescriptor afd = null;
            ParcelFileDescriptor pfd = null;
            FileInputStream fis = null;

            if (entry.file != null && entry.file.exists()) {
                totalSize = entry.file.length();
            } else if (entry.uri != null) {
                try {
                    afd = appContext.getContentResolver().openAssetFileDescriptor(entry.uri, "r");
                    if (afd != null && afd.getLength() > 0) totalSize = afd.getLength();
                } catch (Exception ignored) {
                    afd = null;
                }
                if (afd == null) {
                    try {
                        pfd = appContext.getContentResolver().openFileDescriptor(entry.uri, "r");
                        if (pfd != null && pfd.getStatSize() > 0) totalSize = pfd.getStatSize();
                    } catch (Exception ignored) {
                        pfd = null;
                    }
                }
            }

            if (totalSize <= 0L) {
                InputStream stream = null;
                if (entry.file != null && entry.file.exists()) {
                    stream = new FileInputStream(entry.file);
                } else if (afd != null) {
                    stream = afd.createInputStream();
                } else if (pfd != null) {
                    stream = new ParcelFileDescriptor.AutoCloseInputStream(pfd);
                } else if (entry.uri != null) {
                    stream = appContext.getContentResolver().openInputStream(entry.uri);
                }
                if (stream == null) {
                    Response notFound = newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"Cannot read file\"}");
                    addSecurityAndCorsHeaders(notFound);
                    return notFound;
                }
                Response res = newChunkedResponse(Response.Status.OK, entry.mimeType, stream);
                res.addHeader("Content-Disposition", "attachment; filename=\"" + entry.name.replace("\"", "") + "\"");
                addSecurityAndCorsHeaders(res);
                return res;
            }

            String rangeHeader = session.getHeaders().get("range");
            long start = 0L;
            long end = totalSize - 1L;
            boolean isPartial = false;
            boolean invalidRange = false;

            if (rangeHeader != null && !rangeHeader.trim().isEmpty()) {
                String trimmed = rangeHeader.trim().toLowerCase(Locale.US);
                if (!trimmed.startsWith("bytes=")) {
                    invalidRange = true;
                } else {
                    String spec = trimmed.substring(6).trim();
                    int comma = spec.indexOf(',');
                    if (comma >= 0) spec = spec.substring(0, comma).trim();
                    int dash = spec.indexOf('-');
                    if (dash < 0) {
                        invalidRange = true;
                    } else {
                        String sPart = spec.substring(0, dash).trim();
                        String ePart = spec.substring(dash + 1).trim();
                        try {
                            if (sPart.isEmpty() && ePart.isEmpty()) {
                                invalidRange = true;
                            } else if (sPart.isEmpty()) {
                                long suffix = Long.parseLong(ePart);
                                if (suffix <= 0L) invalidRange = true;
                                else {
                                    start = Math.max(0L, totalSize - suffix);
                                    end = totalSize - 1L;
                                    isPartial = true;
                                }
                            } else {
                                start = Long.parseLong(sPart);
                                if (start < 0L) invalidRange = true;
                                else {
                                    end = ePart.isEmpty() ? totalSize - 1L : Math.min(totalSize - 1L, Long.parseLong(ePart));
                                    isPartial = true;
                                }
                            }
                        } catch (NumberFormatException nfe) {
                            invalidRange = true;
                        }
                    }
                }
            }

            if (invalidRange || start >= totalSize || start > end) {
                if (afd != null) try { afd.close(); } catch (Exception ignored) {}
                if (pfd != null) try { pfd.close(); } catch (Exception ignored) {}
                Response invalid = newFixedLengthResponse(Response.Status.RANGE_NOT_SATISFIABLE, MIME_PLAINTEXT, "");
                invalid.addHeader("Content-Range", "bytes */" + totalSize);
                addSecurityAndCorsHeaders(invalid);
                return invalid;
            }

            long contentLength = end - start + 1L;

            if (Method.HEAD.equals(session.getMethod())) {
                if (afd != null) try { afd.close(); } catch (Exception ignored) {}
                if (pfd != null) try { pfd.close(); } catch (Exception ignored) {}
                Response headRes = newFixedLengthResponse(
                    isPartial ? Response.Status.PARTIAL_CONTENT : Response.Status.OK,
                    entry.mimeType,
                    ""
                );
                headRes.addHeader("Accept-Ranges", "bytes");
                headRes.addHeader("Content-Length", String.valueOf(contentLength));
                if (isPartial) {
                    headRes.addHeader("Content-Range", "bytes " + start + "-" + end + "/" + totalSize);
                }
                headRes.addHeader("Content-Disposition", "attachment; filename=\"" + entry.name.replace("\"", "") + "\"");
                addSecurityAndCorsHeaders(headRes);
                return headRes;
            }

            if (entry.file != null && entry.file.exists()) {
                fis = new FileInputStream(entry.file);
            } else if (afd != null) {
                fis = afd.createInputStream();
            } else if (pfd != null) {
                fis = new ParcelFileDescriptor.AutoCloseInputStream(pfd);
            }

            if (fis != null) {
                if (start > 0L) {
                    long baseOffset = afd != null ? Math.max(0L, afd.getStartOffset()) : 0L;
                    try {
                        fis.getChannel().position(baseOffset + start);
                    } catch (Exception ignored) {
                        long rem = start;
                        while (rem > 0L) {
                            long skipped = fis.skip(rem);
                            if (skipped <= 0L) break;
                            rem -= skipped;
                        }
                    }
                }
                InputStream bounded = new BoundedFileInputStream(fis, contentLength, afd, pfd);
                Response res = newFixedLengthResponse(
                    isPartial ? Response.Status.PARTIAL_CONTENT : Response.Status.OK,
                    entry.mimeType,
                    bounded,
                    contentLength
                );
                res.addHeader("Accept-Ranges", "bytes");
                if (isPartial) {
                    res.addHeader("Content-Range", "bytes " + start + "-" + end + "/" + totalSize);
                }
                res.addHeader("Content-Disposition", "attachment; filename=\"" + entry.name.replace("\"", "") + "\"");
                addSecurityAndCorsHeaders(res);
                return res;
            }

            InputStream fallback = entry.uri != null ? appContext.getContentResolver().openInputStream(entry.uri) : null;
            if (fallback == null) {
                Response notFound = newFixedLengthResponse(Response.Status.NOT_FOUND, "application/json", "{\"error\":\"Cannot read file\"}");
                addSecurityAndCorsHeaders(notFound);
                return notFound;
            }
            Response res = newChunkedResponse(Response.Status.OK, entry.mimeType, fallback);
            res.addHeader("Content-Disposition", "attachment; filename=\"" + entry.name.replace("\"", "") + "\"");
            addSecurityAndCorsHeaders(res);
            return res;
        } catch (Exception e) {
            Response err = newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "application/json", "{\"error\":\"Download failed\"}");
            addSecurityAndCorsHeaders(err);
            return err;
        }
    }
}
