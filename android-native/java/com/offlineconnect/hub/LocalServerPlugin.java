package com.offlineconnect.hub;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.media.AudioManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "LocalServer",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class LocalServerPlugin extends Plugin {
    private static final String TAG = "LocalServerPlugin";
    private static final long MAX_PICKED_AUDIO_BYTES = 50L * 1024L * 1024L;
    private static final String PROFILE_PREFS_NAME = "wichat_permanent_profile_v1";
    private static final String PROFILE_AVATAR_FILENAME = "wichat_profile_avatar.dat";
    private static final String DOWNLOAD_DIR_PREFS_NAME = "wichat_download_dir_v1";
    private static final String DEFAULT_DOWNLOAD_DIR_LABEL = "Downloads/Letter";
    private final ExecutorService serverExecutor = Executors.newSingleThreadExecutor();
    private final ExecutorService fileIoExecutor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ConcurrentHashMap<String, ActiveFileSaveSession> activeFileSaveSessions =
        new ConcurrentHashMap<>();

    private static final class ActiveFileSaveSession {
        final OutputStream out;
        final Uri pendingMediaStoreUri;
        final Uri createdDocUri;
        final File fallbackFile;
        final String savedPath;
        final String directoryLabel;
        long bytesWritten = 0L;

        ActiveFileSaveSession(
            OutputStream out,
            Uri pendingMediaStoreUri,
            Uri createdDocUri,
            File fallbackFile,
            String savedPath,
            String directoryLabel
        ) {
            this.out = out;
            this.pendingMediaStoreUri = pendingMediaStoreUri;
            this.createdDocUri = createdDocUri;
            this.fallbackFile = fallbackFile;
            this.savedPath = savedPath;
            this.directoryLabel = directoryLabel;
        }
    }

    @PluginMethod
    public void startServer(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissionForAlias("notifications", call, "notificationsPermissionCallback");
                return;
            }
        }
        launchEmbeddedServer(call);
    }

    @PermissionCallback
    private void notificationsPermissionCallback(PluginCall call) {
        // Proceed even if notification permission was denied
        launchEmbeddedServer(call);
    }

    private void launchEmbeddedServer(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();

        serverExecutor.execute(() -> {
            try {
                // Ensure any previous User-mode client tunnel / Wi-Fi client binding is cleared before starting Host server
                LocalWifiNetworkManager.stopClientTunnel();
                LocalWifiNetworkManager.clearWifiBinding(appContext);

                // 1. Bind sockets synchronously on 0.0.0.0 (HTTPS :8443/WSS :8444 + HTTP :8080/WS :8081 fallback)
                HostForegroundService.StartResult startResult =
                    HostForegroundService.startEmbeddedServersSync(appContext);

                if (!startResult.running) {
                    final String errMsg = startResult.error != null && !startResult.error.isEmpty()
                        ? startResult.error
                        : "Embedded local server failed to bind on ports 8443 and 8080.";
                    Log.e(TAG, errMsg);
                    mainHandler.post(() -> call.reject(errMsg));
                    return;
                }

                // 2. Start Foreground Service for background keep-alive notification & WakeLock/WifiLock
                String serviceWarning = null;
                try {
                    Intent intent = new Intent(appContext, HostForegroundService.class);
                    intent.setAction(HostForegroundService.ACTION_START);
                    ContextCompat.startForegroundService(appContext, intent);
                } catch (Exception fgEx) {
                    serviceWarning = "Foreground service notice: " + fgEx.getMessage();
                    Log.w(TAG, serviceWarning, fgEx);
                }

                final String finalWarning = serviceWarning;
                final HostForegroundService.HotspotIpInfo ipInfo = HostForegroundService.detectHotspotIp();
                final JSObject payload = buildStatusPayload(
                    true,
                    ipInfo,
                    startResult.tlsEnabled,
                    startResult.activePort,
                    startResult.activeWsPort,
                    startResult.sslError,
                    finalWarning
                );

                mainHandler.post(() -> {
                    notifyListeners("serverStatus", payload);
                    call.resolve(payload);
                });
            } catch (Exception e) {
                final String msg = "LocalServer start error (" + e.getClass().getSimpleName() + "): " + e.getMessage();
                Log.e(TAG, msg, e);
                mainHandler.post(() -> call.reject(msg, e));
            }
        });
    }

    @PluginMethod
    public void stopServer(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        serverExecutor.execute(() -> {
            try {
                HostForegroundService.stopEmbeddedServersSync();
                try {
                    Intent intent = new Intent(appContext, HostForegroundService.class);
                    intent.setAction(HostForegroundService.ACTION_STOP);
                    appContext.startService(intent);
                } catch (Exception ignored) {
                    // Safe fallback if Android restricts background startService
                }
                try {
                    appContext.stopService(new Intent(appContext, HostForegroundService.class));
                } catch (Exception ignored) {}

                final JSObject result = buildStatusPayload(false);
                mainHandler.post(() -> {
                    notifyListeners("serverStatus", result);
                    call.resolve(result);
                });
            } catch (Exception e) {
                final String msg = "Failed to stop local server (" + e.getClass().getSimpleName() + "): " + e.getMessage();
                mainHandler.post(() -> call.reject(msg, e));
            }
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusPayload(HostForegroundService.isServerRunning()));
    }

    @PluginMethod
    public void refreshIp(PluginCall call) {
        boolean isRunning = HostForegroundService.isServerRunning();
        if (!isRunning) {
            JSObject idlePayload = buildStatusPayload(false);
            notifyListeners("serverStatus", idlePayload);
            call.resolve(idlePayload);
            return;
        }
        HostForegroundService.HotspotIpInfo info = HostForegroundService.detectHotspotIp();
        HostForegroundService.broadcastHostInfo(info);
        Intent updateIntent = new Intent(getContext(), HostForegroundService.class);
        updateIntent.setAction(HostForegroundService.ACTION_REFRESH_NOTIFICATION);
        try {
            getContext().startService(updateIntent);
        } catch (Exception ignored) {}

        JSObject result = buildStatusPayload(
            true,
            info,
            HostForegroundService.isTlsActive(),
            HostForegroundService.getActiveHttpPort(),
            HostForegroundService.getActiveWsPort(),
            HostForegroundService.getLastSslError(),
            null
        );
        notifyListeners("serverStatus", result);
        call.resolve(result);
    }

    @PluginMethod
    public void getNetworkRoleHint(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        serverExecutor.execute(() -> {
            try {
                LocalWifiNetworkManager.NetworkRoleHint hint =
                    LocalWifiNetworkManager.detectNetworkRoleHint(appContext);
                JSObject obj = new JSObject();
                obj.put("hotspotActive", hint.hotspotActive);
                obj.put("wifiConnected", hint.wifiConnected);
                obj.put("mobileDataActive", hint.mobileDataActive);
                obj.put("suggestedRole", hint.suggestedRole);
                obj.put("localIp", hint.localIp);
                obj.put("interfaceName", hint.interfaceName);
                mainHandler.post(() -> call.resolve(obj));
            } catch (Exception e) {
                JSObject fallback = new JSObject();
                fallback.put("hotspotActive", false);
                fallback.put("wifiConnected", false);
                fallback.put("mobileDataActive", false);
                fallback.put("suggestedRole", "unknown");
                mainHandler.post(() -> call.resolve(fallback));
            }
        });
    }

    @PluginMethod
    public void bindToLocalWifi(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        serverExecutor.execute(() -> {
            LocalWifiNetworkManager.WifiBindResult res =
                LocalWifiNetworkManager.bindProcessToWifi(appContext);
            JSObject obj = new JSObject();
            obj.put("bound", res.bound);
            obj.put("wifiConnected", res.wifiConnected);
            obj.put("mobileDataActive", res.mobileDataActive);
            obj.put("message", res.message);
            mainHandler.post(() -> call.resolve(obj));
        });
    }

    @PluginMethod
    public void clearLocalWifiBinding(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        serverExecutor.execute(() -> {
            LocalWifiNetworkManager.stopClientTunnel();
            LocalWifiNetworkManager.clearWifiBinding(appContext);
            JSObject obj = new JSObject();
            obj.put("cleared", true);
            mainHandler.post(() -> call.resolve(obj));
        });
    }

    @PluginMethod
    public void connectToHost(PluginCall call) {
        final String hostIp = call.getString("hostIp", "");
        final int port = call.getInt("port", 8443);
        final String protocol = call.getString("protocol", "https");
        final Context appContext = getContext().getApplicationContext();

        serverExecutor.execute(() -> {
            try {
                // Ensure embedded Host server is stopped on a User device
                if (HostForegroundService.isServerRunning()) {
                    HostForegroundService.stopEmbeddedServersSync();
                }

                LocalWifiNetworkManager.TunnelConnectResult res =
                    LocalWifiNetworkManager.startClientTunnel(appContext, hostIp, port, protocol);

                JSObject obj = new JSObject();
                obj.put("connected", res.connected);
                obj.put("wifiBound", res.wifiBound);
                obj.put("transport", res.transport);
                obj.put("hostIp", res.hostIp);
                obj.put("hostPort", res.hostPort);
                if (res.localWsUrl != null) obj.put("localWsUrl", res.localWsUrl);
                if (res.localHttpUrl != null) obj.put("localHttpUrl", res.localHttpUrl);
                if (res.localMediaHttpUrl != null) obj.put("localMediaHttpUrl", res.localMediaHttpUrl);
                if (res.error != null) obj.put("error", res.error);

                mainHandler.post(() -> call.resolve(obj));
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("connected", false);
                err.put("wifiBound", false);
                err.put("error", "Connection error: " + e.getMessage());
                mainHandler.post(() -> call.resolve(err));
            }
        });
    }

    @PluginMethod
    public void disconnectFromHost(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        serverExecutor.execute(() -> {
            LocalWifiNetworkManager.stopClientTunnel();
            LocalWifiNetworkManager.clearWifiBinding(appContext);
            JSObject obj = new JSObject();
            obj.put("disconnected", true);
            mainHandler.post(() -> call.resolve(obj));
        });
    }

    @PluginMethod
    public void pickAudioFile(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.setType("*/*");
            intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "audio/*", "application/ogg" });
            try {
                startActivityForResult(call, intent, "handlePickAudioResult");
            } catch (ActivityNotFoundException ignored) {
                Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                fallback.addCategory(Intent.CATEGORY_OPENABLE);
                fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                fallback.setType("*/*");
                startActivityForResult(call, fallback, "handlePickAudioResult");
            }
        } catch (Exception e) {
            call.reject("Could not open audio file picker: " + e.getMessage(), e);
        }
    }

    @ActivityCallback
    private void handlePickAudioResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result == null
                || result.getResultCode() != Activity.RESULT_OK
                || result.getData() == null
                || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        final Uri uri = result.getData().getData();
        final Context appContext = getContext().getApplicationContext();

        serverExecutor.execute(() -> {
            ContentResolver resolver = appContext.getContentResolver();
            String displayName = resolveDisplayName(resolver, uri);
            String mimeType = resolver.getType(uri);
            if (mimeType == null || mimeType.trim().isEmpty()) {
                mimeType = "audio/mpeg";
            }

            File cacheDir = appContext.getCacheDir();
            cleanupOldPickedAudioFiles(cacheDir);
            File outFile = new File(cacheDir, "sync_music_picked_" + System.currentTimeMillis() + ".bin");

            InputStream in = null;
            AssetFileDescriptor afd = null;
            FileOutputStream out = null;
            long totalBytes = 0L;
            boolean tooLarge = false;

            try {
                try {
                    in = resolver.openInputStream(uri);
                } catch (Exception ignored) {
                    in = null;
                }
                if (in == null) {
                    afd = resolver.openAssetFileDescriptor(uri, "r");
                    if (afd != null) {
                        in = afd.createInputStream();
                    }
                }
                if (in == null) {
                    mainHandler.post(() -> call.reject("Could not open selected audio file. Try choosing from Downloads or Internal Storage."));
                    return;
                }

                out = new FileOutputStream(outFile);
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    if (read == 0) continue;
                    totalBytes += read;
                    if (totalBytes > MAX_PICKED_AUDIO_BYTES) {
                        tooLarge = true;
                        break;
                    }
                    out.write(buffer, 0, read);
                }
                out.flush();
            } catch (Exception e) {
                Log.e(TAG, "Failed to read picked audio URI: " + uri, e);
                deleteQuietly(outFile);
                final String msg = "Could not read selected audio file (" + e.getClass().getSimpleName() + "). Try picking from Downloads or Music folder.";
                mainHandler.post(() -> call.reject(msg, e));
                return;
            } finally {
                if (out != null) {
                    try { out.close(); } catch (Exception ignored) {}
                }
                if (in != null) {
                    try { in.close(); } catch (Exception ignored) {}
                }
                if (afd != null) {
                    try { afd.close(); } catch (Exception ignored) {}
                }
            }

            if (tooLarge) {
                deleteQuietly(outFile);
                mainHandler.post(() -> call.reject("Max music file size is 50 MB."));
                return;
            }
            if (totalBytes <= 0L) {
                deleteQuietly(outFile);
                mainHandler.post(() -> call.reject("Selected audio file could not be read (0 bytes). Try choosing from Downloads or Internal Storage."));
                return;
            }

            final JSObject payload = new JSObject();
            payload.put("cancelled", false);
            payload.put("name", displayName);
            payload.put("mimeType", mimeType);
            payload.put("sizeBytes", totalBytes);
            payload.put("filePath", outFile.getAbsolutePath());
            mainHandler.post(() -> call.resolve(payload));
        });
    }

    @PluginMethod
    public void pickVideoFile(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            intent.setType("video/*");
            try {
                startActivityForResult(call, intent, "handlePickVideoResult");
            } catch (ActivityNotFoundException ignored) {
                Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                fallback.addCategory(Intent.CATEGORY_OPENABLE);
                fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                fallback.setType("video/*");
                startActivityForResult(call, fallback, "handlePickVideoResult");
            }
        } catch (Exception e) {
            call.reject("Could not open video file picker: " + e.getMessage(), e);
        }
    }

    @ActivityCallback
    private void handlePickVideoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null
                || result.getResultCode() != Activity.RESULT_OK
                || result.getData() == null
                || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        final Uri uri = result.getData().getData();
        final Context appContext = getContext().getApplicationContext();

        serverExecutor.execute(() -> {
            try {
                ContentResolver resolver = appContext.getContentResolver();
                try {
                    resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception ignored) {
                    // Some providers grant session-scoped read permissions only
                }

                String displayName = resolveDisplayName(resolver, uri);
                if ("Audio Track.mp3".equals(displayName)) {
                    displayName = "Local Video.mp4";
                }
                String mimeType = resolver.getType(uri);
                if (mimeType == null || !mimeType.toLowerCase(java.util.Locale.US).startsWith("video/")) {
                    mimeType = "video/mp4";
                }

                long sizeBytes = resolveFileSize(resolver, uri);
                if (sizeBytes <= 0L) {
                    AssetFileDescriptor afd = null;
                    try {
                        afd = resolver.openAssetFileDescriptor(uri, "r");
                        if (afd != null && afd.getLength() > 0L) {
                            sizeBytes = afd.getLength();
                        }
                    } catch (Exception ignored) {
                    } finally {
                        if (afd != null) try { afd.close(); } catch (Exception ignored) {}
                    }
                }

                String videoId = "wp-" + Long.toHexString(System.currentTimeMillis()) + "-" + Integer.toHexString((int) (Math.random() * 65535));
                StaticAssetHttpServer.setWatchPartyVideo(videoId, uri, mimeType, sizeBytes);

                String streamPath = "/api/watch-party/stream/" + videoId;
                int localPort = HostForegroundService.isTlsActive()
                    ? HostForegroundService.INTERNAL_HTTP_PORT
                    : HostForegroundService.HTTP_FALLBACK_PORT;
                String localStreamUrl = "http://127.0.0.1:" + localPort + streamPath;

                JSObject payload = new JSObject();
                payload.put("cancelled", false);
                payload.put("videoId", videoId);
                payload.put("name", displayName);
                payload.put("mimeType", mimeType);
                payload.put("sizeBytes", sizeBytes);
                payload.put("streamPath", streamPath);
                payload.put("localStreamUrl", localStreamUrl);
                mainHandler.post(() -> call.resolve(payload));
            } catch (Exception e) {
                Log.e(TAG, "Failed to register Watch Party video URI", e);
                mainHandler.post(() -> call.reject("Could not open selected video file: " + e.getMessage(), e));
            }
        });
    }

    @PluginMethod
    public void clearWatchPartyVideo(PluginCall call) {
        StaticAssetHttpServer.clearWatchPartyVideo();
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void setSystemBarStyle(PluginCall call) {
        final boolean isDark = Boolean.TRUE.equals(call.getBoolean("isDark", false));
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            ((MainActivity) activity).applySystemBarStyle(isDark);
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final Activity activity = getActivity();
        if (activity != null) {
            mainHandler.post(() -> {
                try {
                    if (enabled) {
                        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    } else {
                        activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    }
                } catch (Exception ignored) {}
            });
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void triggerHaptic(PluginCall call) {
        final String style = call.getString("style", "light");
        final Activity activity = getActivity();
        if (activity != null) {
            mainHandler.post(() -> {
                try {
                    View decor = activity.getWindow().getDecorView();
                    int constant = HapticFeedbackConstants.KEYBOARD_TAP;
                    if ("heavy".equals(style)) {
                        constant = HapticFeedbackConstants.LONG_PRESS;
                    } else if ("medium".equals(style)) {
                        constant = HapticFeedbackConstants.VIRTUAL_KEY;
                    }
                    decor.performHapticFeedback(constant);
                } catch (Exception ignored) {}
            });
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        call.resolve(res);
    }

    @PluginMethod
    public void setSystemMediaVolume(PluginCall call) {
        final double raw = call.getDouble("volume", -1.0);
        if (Double.isNaN(raw) || raw < 0.0) {
            JSObject res = new JSObject();
            res.put("ok", false);
            res.put("supported", false);
            call.resolve(res);
            return;
        }
        final double clamped = Math.max(0.0, Math.min(1.0, raw));
        final Context appContext = getContext().getApplicationContext();
        mainHandler.post(() -> {
            JSObject res = new JSObject();
            try {
                AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
                if (am == null) {
                    res.put("ok", false);
                    res.put("supported", false);
                    call.resolve(res);
                    return;
                }
                int maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                if (maxVol <= 0) {
                    res.put("ok", false);
                    res.put("supported", false);
                    call.resolve(res);
                    return;
                }
                int targetIndex = Math.max(0, Math.min(maxVol, (int) Math.round(clamped * maxVol)));
                am.setStreamVolume(AudioManager.STREAM_MUSIC, targetIndex, 0);
                res.put("ok", true);
                res.put("supported", true);
                res.put("appliedVolume", (double) targetIndex / (double) maxVol);
                call.resolve(res);
            } catch (Exception e) {
                Log.w(TAG, "Unable to set system media volume", e);
                res.put("ok", false);
                res.put("supported", false);
                call.resolve(res);
            }
        });
    }

    @PluginMethod
    public void getSystemMediaVolume(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        JSObject res = new JSObject();
        try {
            AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                int maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                int curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                if (maxVol > 0) {
                    res.put("supported", true);
                    res.put("volume", Math.max(0.0, Math.min(1.0, (double) curVol / (double) maxVol)));
                    call.resolve(res);
                    return;
                }
            }
        } catch (Exception ignored) {}
        res.put("supported", false);
        res.put("volume", 0.9);
        call.resolve(res);
    }

    @PluginMethod
    public void readClipboard(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        mainHandler.post(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
                String text = "";
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipData clip = cm.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence seq = clip.getItemAt(0).coerceToText(appContext);
                        if (seq != null) {
                            text = seq.toString();
                        }
                    }
                }
                JSObject res = new JSObject();
                res.put("text", text);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Could not read system clipboard: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void writeClipboard(PluginCall call) {
        final String text = call.getString("text", "");
        final Context appContext = getContext().getApplicationContext();
        mainHandler.post(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) appContext.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    ClipData clip = ClipData.newPlainText("letter", text);
                    cm.setPrimaryClip(clip);
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Could not write to system clipboard: " + e.getMessage(), e);
            }
        });
    }

    private String formatTreeUriLabel(Uri treeUri) {
        if (treeUri == null) return DEFAULT_DOWNLOAD_DIR_LABEL;
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null && !docId.trim().isEmpty()) {
                int colon = docId.indexOf(':');
                String clean = colon >= 0 ? docId.substring(colon + 1) : docId;
                clean = clean.replaceAll("^/+|/+$", "");
                if (!clean.isEmpty()) {
                    return clean;
                }
            }
        } catch (Exception ignored) {}
        String last = treeUri.getLastPathSegment();
        if (last != null && !last.trim().isEmpty()) {
            int colon = last.indexOf(':');
            String clean = colon >= 0 ? last.substring(colon + 1) : last;
            if (!clean.trim().isEmpty()) return clean.trim();
        }
        return "Custom Folder";
    }

    @PluginMethod
    public void getDownloadDirectory(PluginCall call) {
        Context appContext = getContext().getApplicationContext();
        SharedPreferences prefs = appContext.getSharedPreferences(DOWNLOAD_DIR_PREFS_NAME, Context.MODE_PRIVATE);
        String savedUri = prefs.getString("treeUri", "");
        String savedLabel = prefs.getString("label", "");
        boolean isCustom = savedUri != null && !savedUri.isEmpty();

        JSObject res = new JSObject();
        res.put("label", isCustom && savedLabel != null && !savedLabel.isEmpty() ? savedLabel : DEFAULT_DOWNLOAD_DIR_LABEL);
        res.put("isCustom", isCustom);
        res.put("supported", true);
        call.resolve(res);
    }

    @PluginMethod
    public void resetDownloadDirectory(PluginCall call) {
        Context appContext = getContext().getApplicationContext();
        SharedPreferences prefs = appContext.getSharedPreferences(DOWNLOAD_DIR_PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().remove("treeUri").remove("label").apply();
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("label", DEFAULT_DOWNLOAD_DIR_LABEL);
        res.put("isCustom", false);
        call.resolve(res);
    }

    @PluginMethod
    public void pickDownloadDirectory(PluginCall call) {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            );
            startActivityForResult(call, intent, "handlePickDownloadDirectoryResult");
        } catch (Exception e) {
            call.reject("Could not open folder picker: " + e.getMessage(), e);
        }
    }

    @ActivityCallback
    private void handlePickDownloadDirectoryResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null
                || result.getResultCode() != Activity.RESULT_OK
                || result.getData() == null
                || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        Uri treeUri = result.getData().getData();
        Context appContext = getContext().getApplicationContext();
        try {
            int takeFlags = result.getData().getFlags()
                & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (takeFlags == 0) {
                takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            }
            appContext.getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
        } catch (Exception ignored) {
            // Proceed even if provider grants non-persistable permission
        }

        String label = formatTreeUriLabel(treeUri);
        SharedPreferences prefs = appContext.getSharedPreferences(DOWNLOAD_DIR_PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString("treeUri", treeUri.toString())
            .putString("label", label)
            .apply();

        JSObject res = new JSObject();
        res.put("cancelled", false);
        res.put("label", label);
        res.put("isCustom", true);
        call.resolve(res);
    }

    private String sanitizeDownloadFilename(String rawFilename) {
        String base = rawFilename == null ? "letter_file" : rawFilename.trim();
        String cleaned = base.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return cleaned.isEmpty() ? "letter_file" : cleaned;
    }

    private ActiveFileSaveSession openDownloadSession(
        Context appContext,
        String safeName,
        String mimeType
    ) throws Exception {
        String resolvedMime = (mimeType == null || mimeType.trim().isEmpty())
            ? "application/octet-stream"
            : mimeType.trim();

        // 1. Try saving directly into user's configured custom SAF folder first
        SharedPreferences dirPrefs = appContext.getSharedPreferences(DOWNLOAD_DIR_PREFS_NAME, Context.MODE_PRIVATE);
        String customTreeStr = dirPrefs.getString("treeUri", "");
        String customLabel = dirPrefs.getString("label", "");
        if (customTreeStr != null && !customTreeStr.isEmpty()) {
            try {
                Uri treeUri = Uri.parse(customTreeStr);
                String parentDocId = DocumentsContract.getTreeDocumentId(treeUri);
                Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
                ContentResolver resolver = appContext.getContentResolver();
                Uri createdUri = DocumentsContract.createDocument(resolver, parentDocUri, resolvedMime, safeName);
                if (createdUri != null) {
                    OutputStream rawOut = resolver.openOutputStream(createdUri, "w");
                    if (rawOut == null) {
                        rawOut = resolver.openOutputStream(createdUri);
                    }
                    if (rawOut != null) {
                        String dirLabel = (customLabel != null && !customLabel.isEmpty()) ? customLabel : "Custom Folder";
                        return new ActiveFileSaveSession(
                            new BufferedOutputStream(rawOut, 64 * 1024),
                            null,
                            createdUri,
                            null,
                            dirLabel + "/" + safeName,
                            dirLabel
                        );
                    }
                }
            } catch (Exception treeEx) {
                Log.w(TAG, "Custom download folder open failed, falling back to Downloads/Letter", treeEx);
            }
        }

        // 2. Default single folder: Downloads/Letter (MediaStore with IS_PENDING on Android 10+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
            values.put(MediaStore.Downloads.MIME_TYPE, resolvedMime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Letter");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            ContentResolver resolver = appContext.getContentResolver();
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IllegalStateException("MediaStore rejected download entry");
            }
            OutputStream rawOut = resolver.openOutputStream(uri);
            if (rawOut == null) {
                try { resolver.delete(uri, null, null); } catch (Exception ignored) {}
                throw new IllegalStateException("Could not open download output stream");
            }
            return new ActiveFileSaveSession(
                new BufferedOutputStream(rawOut, 64 * 1024),
                uri,
                null,
                null,
                DEFAULT_DOWNLOAD_DIR_LABEL + "/" + safeName,
                DEFAULT_DOWNLOAD_DIR_LABEL
            );
        }

        File baseDir = appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (baseDir == null) baseDir = appContext.getFilesDir();
        File dir = new File(baseDir, "Letter");
        if (!dir.exists()) dir.mkdirs();
        File target = new File(dir, safeName);
        if (target.exists()) {
            int dot = safeName.lastIndexOf('.');
            String stem = dot > 0 ? safeName.substring(0, dot) : safeName;
            String ext = dot > 0 ? safeName.substring(dot) : "";
            for (int i = 1; i <= 99; i++) {
                File candidate = new File(dir, stem + " (" + i + ")" + ext);
                if (!candidate.exists()) {
                    target = candidate;
                    break;
                }
            }
        }
        return new ActiveFileSaveSession(
            new BufferedOutputStream(new FileOutputStream(target), 64 * 1024),
            null,
            null,
            target,
            target.getAbsolutePath(),
            DEFAULT_DOWNLOAD_DIR_LABEL
        );
    }

    private void cleanupAbortedSession(Context appContext, ActiveFileSaveSession session) {
        if (session == null) return;
        try { session.out.close(); } catch (Exception ignored) {}
        try {
            if (session.pendingMediaStoreUri != null) {
                appContext.getContentResolver().delete(session.pendingMediaStoreUri, null, null);
            }
        } catch (Exception ignored) {}
        try {
            if (session.createdDocUri != null) {
                DocumentsContract.deleteDocument(appContext.getContentResolver(), session.createdDocUri);
            }
        } catch (Exception ignored) {}
        try {
            if (session.fallbackFile != null && session.fallbackFile.exists()) {
                session.fallbackFile.delete();
            }
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void beginFileSave(PluginCall call) {
        final String rawFilename = call.getString("filename", "letter_file");
        final String mimeType = call.getString("mimeType", "application/octet-stream");
        final String safeName = sanitizeDownloadFilename(rawFilename);
        final Context appContext = getContext().getApplicationContext();

        fileIoExecutor.execute(() -> {
            try {
                ActiveFileSaveSession session = openDownloadSession(appContext, safeName, mimeType);
                String sessionId = UUID.randomUUID().toString();
                activeFileSaveSessions.put(sessionId, session);

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("sessionId", sessionId);
                res.put("savedPath", session.savedPath);
                res.put("directoryLabel", session.directoryLabel);
                mainHandler.post(() -> call.resolve(res));
            } catch (Exception e) {
                Log.e(TAG, "Failed to open streaming file save: " + safeName, e);
                mainHandler.post(() -> call.reject("Failed to open destination file: " + e.getMessage(), e));
            }
        });
    }

    @PluginMethod
    public void writeFileSaveChunk(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final String base64Chunk = call.getString("base64", "");
        if (sessionId == null || sessionId.isEmpty()) {
            call.reject("Missing save sessionId.");
            return;
        }
        final Context appContext = getContext().getApplicationContext();

        fileIoExecutor.execute(() -> {
            ActiveFileSaveSession session = activeFileSaveSessions.get(sessionId);
            if (session == null) {
                mainHandler.post(() -> call.reject("File save session expired or not found."));
                return;
            }
            try {
                if (base64Chunk != null && !base64Chunk.isEmpty()) {
                    byte[] bytes = Base64.decode(base64Chunk, Base64.DEFAULT);
                    if (bytes.length > 0) {
                        session.out.write(bytes);
                        session.bytesWritten += bytes.length;
                    }
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("bytesWritten", session.bytesWritten);
                mainHandler.post(() -> call.resolve(res));
            } catch (Exception e) {
                Log.e(TAG, "Failed writing file chunk for session " + sessionId, e);
                activeFileSaveSessions.remove(sessionId);
                cleanupAbortedSession(appContext, session);
                mainHandler.post(() -> call.reject("Failed writing file chunk: " + e.getMessage(), e));
            }
        });
    }

    @PluginMethod
    public void finishFileSave(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        if (sessionId == null || sessionId.isEmpty()) {
            call.reject("Missing save sessionId.");
            return;
        }
        final Context appContext = getContext().getApplicationContext();

        fileIoExecutor.execute(() -> {
            ActiveFileSaveSession session = activeFileSaveSessions.remove(sessionId);
            if (session == null) {
                mainHandler.post(() -> call.reject("File save session not found."));
                return;
            }
            try {
                session.out.flush();
                session.out.close();

                if (session.pendingMediaStoreUri != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues doneValues = new ContentValues();
                    doneValues.put(MediaStore.Downloads.IS_PENDING, 0);
                    appContext.getContentResolver().update(session.pendingMediaStoreUri, doneValues, null, null);
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("savedPath", session.savedPath);
                res.put("directoryLabel", session.directoryLabel);
                res.put("bytesWritten", session.bytesWritten);
                mainHandler.post(() -> call.resolve(res));
            } catch (Exception e) {
                Log.e(TAG, "Failed finalizing file save for session " + sessionId, e);
                cleanupAbortedSession(appContext, session);
                mainHandler.post(() -> call.reject("Failed to finalize saved file: " + e.getMessage(), e));
            }
        });
    }

    @PluginMethod
    public void abortFileSave(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        final Context appContext = getContext().getApplicationContext();

        fileIoExecutor.execute(() -> {
            if (sessionId != null && !sessionId.isEmpty()) {
                ActiveFileSaveSession session = activeFileSaveSessions.remove(sessionId);
                cleanupAbortedSession(appContext, session);
            }
            JSObject res = new JSObject();
            res.put("ok", true);
            mainHandler.post(() -> call.resolve(res));
        });
    }

    @PluginMethod
    public void saveBase64File(PluginCall call) {
        final String rawFilename = call.getString("filename", "letter_file");
        final String mimeType = call.getString("mimeType", "application/octet-stream");
        final String base64Data = call.getString("base64", "");
        if (base64Data == null || base64Data.isEmpty()) {
            call.reject("Empty file payload.");
            return;
        }
        final String safeName = sanitizeDownloadFilename(rawFilename);
        final Context appContext = getContext().getApplicationContext();

        fileIoExecutor.execute(() -> {
            ActiveFileSaveSession session = null;
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                if (bytes.length == 0) {
                    mainHandler.post(() -> call.reject("Decoded file is empty."));
                    return;
                }

                session = openDownloadSession(appContext, safeName, mimeType);
                session.out.write(bytes);
                session.bytesWritten = bytes.length;
                session.out.flush();
                session.out.close();

                if (session.pendingMediaStoreUri != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues doneValues = new ContentValues();
                    doneValues.put(MediaStore.Downloads.IS_PENDING, 0);
                    appContext.getContentResolver().update(session.pendingMediaStoreUri, doneValues, null, null);
                }

                final String finalLabel = session.savedPath;
                final String finalDirLabel = session.directoryLabel;
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("savedPath", finalLabel);
                res.put("directoryLabel", finalDirLabel);
                mainHandler.post(() -> call.resolve(res));
            } catch (Exception e) {
                Log.e(TAG, "Failed saving file: " + safeName, e);
                cleanupAbortedSession(appContext, session);
                mainHandler.post(() -> call.reject("Failed to save file: " + e.getMessage(), e));
            }
        });
    }

    @PluginMethod
    public void savePersistentProfile(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        final String deviceId = call.getString("deviceId", "");
        final String nickname = call.getString("nickname", "");
        final String avatarColor = call.getString("avatarColor", "");
        final Boolean readReceipts = call.getBoolean("readReceiptsEnabled", true);
        final Boolean hasCustomProfile = call.getBoolean("hasCustomProfile", true);
        final Long updatedAtObj = call.getLong("updatedAt", System.currentTimeMillis());
        final long updatedAt = updatedAtObj != null ? updatedAtObj : System.currentTimeMillis();
        final boolean hasAvatarField = call.getData() != null && call.getData().has("avatarUrl");
        final String avatarUrl = hasAvatarField ? call.getString("avatarUrl", "") : null;

        serverExecutor.execute(() -> {
            try {
                SharedPreferences prefs = appContext.getSharedPreferences(PROFILE_PREFS_NAME, Context.MODE_PRIVATE);
                SharedPreferences.Editor editor = prefs.edit();
                if (deviceId != null && !deviceId.trim().isEmpty()) {
                    editor.putString("deviceId", deviceId.trim());
                }
                if (nickname != null && !nickname.trim().isEmpty()) {
                    editor.putString("nickname", nickname.trim());
                }
                if (avatarColor != null && !avatarColor.trim().isEmpty()) {
                    editor.putString("avatarColor", avatarColor.trim());
                }
                editor.putBoolean("readReceiptsEnabled", readReceipts == null || readReceipts);
                editor.putBoolean("hasCustomProfile", hasCustomProfile == null || hasCustomProfile);
                editor.putLong("updatedAt", updatedAt);
                editor.commit();

                if (hasAvatarField) {
                    File avatarFile = new File(appContext.getFilesDir(), PROFILE_AVATAR_FILENAME);
                    if (avatarUrl != null && avatarUrl.startsWith("data:image/")) {
                        File tmpFile = new File(appContext.getFilesDir(), PROFILE_AVATAR_FILENAME + ".tmp");
                        FileOutputStream fos = null;
                        try {
                            fos = new FileOutputStream(tmpFile);
                            fos.write(avatarUrl.getBytes(StandardCharsets.UTF_8));
                            fos.flush();
                        } finally {
                            if (fos != null) {
                                try { fos.close(); } catch (Exception ignored) {}
                            }
                        }
                        if (avatarFile.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            avatarFile.delete();
                        }
                        if (!tmpFile.renameTo(avatarFile)) {
                            FileOutputStream fallbackOut = null;
                            try {
                                fallbackOut = new FileOutputStream(avatarFile);
                                fallbackOut.write(avatarUrl.getBytes(StandardCharsets.UTF_8));
                                fallbackOut.flush();
                            } finally {
                                if (fallbackOut != null) {
                                    try { fallbackOut.close(); } catch (Exception ignored) {}
                                }
                            }
                            deleteQuietly(tmpFile);
                        }
                    } else {
                        deleteQuietly(avatarFile);
                    }
                }

                JSObject res = new JSObject();
                res.put("ok", true);
                mainHandler.post(() -> call.resolve(res));
            } catch (Exception e) {
                Log.w(TAG, "Failed to persist profile natively", e);
                JSObject res = new JSObject();
                res.put("ok", false);
                mainHandler.post(() -> call.resolve(res));
            }
        });
    }

    @PluginMethod
    public void loadPersistentProfile(PluginCall call) {
        final Context appContext = getContext().getApplicationContext();
        serverExecutor.execute(() -> {
            JSObject res = new JSObject();
            try {
                SharedPreferences prefs = appContext.getSharedPreferences(PROFILE_PREFS_NAME, Context.MODE_PRIVATE);
                String deviceId = prefs.getString("deviceId", "");
                String nickname = prefs.getString("nickname", "");
                String avatarColor = prefs.getString("avatarColor", "");
                boolean readReceiptsEnabled = prefs.getBoolean("readReceiptsEnabled", true);
                boolean hasCustomProfile = prefs.getBoolean("hasCustomProfile", false);
                long updatedAt = prefs.getLong("updatedAt", 0L);

                String avatarUrl = null;
                File avatarFile = new File(appContext.getFilesDir(), PROFILE_AVATAR_FILENAME);
                if (avatarFile.exists() && avatarFile.isFile() && avatarFile.length() > 0 && avatarFile.length() <= 6L * 1024L * 1024L) {
                    FileInputStream fis = null;
                    try {
                        fis = new FileInputStream(avatarFile);
                        ByteArrayOutputStream baos = new ByteArrayOutputStream((int) avatarFile.length());
                        byte[] buf = new byte[16 * 1024];
                        int n;
                        while ((n = fis.read(buf)) != -1) {
                            baos.write(buf, 0, n);
                        }
                        String rawAvatar = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                        if (rawAvatar.startsWith("data:image/")) {
                            avatarUrl = rawAvatar;
                        }
                    } finally {
                        if (fis != null) {
                            try { fis.close(); } catch (Exception ignored) {}
                        }
                    }
                }

                boolean exists = (nickname != null && !nickname.isEmpty()) || avatarUrl != null;
                res.put("exists", exists);
                if (deviceId != null && !deviceId.isEmpty()) res.put("deviceId", deviceId);
                if (nickname != null && !nickname.isEmpty()) res.put("nickname", nickname);
                if (avatarColor != null && !avatarColor.isEmpty()) res.put("avatarColor", avatarColor);
                if (avatarUrl != null) res.put("avatarUrl", avatarUrl);
                res.put("readReceiptsEnabled", readReceiptsEnabled);
                res.put("hasCustomProfile", hasCustomProfile);
                res.put("updatedAt", updatedAt);
            } catch (Exception e) {
                Log.w(TAG, "Failed to load native persistent profile", e);
                res.put("exists", false);
            }
            mainHandler.post(() -> call.resolve(res));
        });
    }

    @PluginMethod
    public void startScreenShare(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("error", "Activity unavailable for screen sharing.");
            call.resolve(res);
            return;
        }
        try {
            MediaProjectionManager manager =
                (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (manager == null) {
                JSObject res = new JSObject();
                res.put("started", false);
                res.put("error", "Screen sharing is not supported on this device.");
                call.resolve(res);
                return;
            }
            Intent captureIntent = manager.createScreenCaptureIntent();
            startActivityForResult(call, captureIntent, "screenSharePermissionCallback");
        } catch (Exception e) {
            Log.e(TAG, "Failed to request screen capture permission", e);
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("error", "Unable to start screen sharing.");
            call.resolve(res);
        }
    }

    @ActivityCallback
    private void screenSharePermissionCallback(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject res = new JSObject();
            res.put("started", false);
            res.put("cancelled", true);
            call.resolve(res);
            return;
        }

        final Context appContext = getContext().getApplicationContext();
        final AtomicBoolean resolved = new AtomicBoolean(false);
        final AtomicBoolean frameDispatching = new AtomicBoolean(false);

        ScreenShareForegroundService.setFrameListener(new ScreenShareForegroundService.FrameListener() {
            @Override
            public void onFrame(String base64Jpeg, int width, int height) {
                if (!frameDispatching.compareAndSet(false, true)) return;
                mainHandler.post(() -> {
                    try {
                        JSObject frame = new JSObject();
                        frame.put("base64", base64Jpeg);
                        frame.put("width", width);
                        frame.put("height", height);
                        notifyListeners("screenShareFrame", frame);
                    } finally {
                        frameDispatching.set(false);
                    }
                });
            }

            @Override
            public void onStopped() {
                mainHandler.post(() -> notifyListeners("screenShareStopped", new JSObject()));
            }
        });

        final Runnable timeoutTask = () -> {
            if (resolved.compareAndSet(false, true)) {
                ScreenShareForegroundService.clearPendingPermission();
                JSObject res = new JSObject();
                res.put("started", false);
                res.put("error", "Timed out starting Android screen capture service.");
                call.resolve(res);
            }
        };
        mainHandler.postDelayed(timeoutTask, 4500L);

        final boolean highSpeed = Boolean.TRUE.equals(call.getBoolean("highSpeed", false));
        ScreenShareForegroundService.setPendingPermission(
            result.getResultCode(),
            result.getData(),
            new ScreenShareForegroundService.StartCallback() {
                @Override
                public void onStarted(int width, int height) {
                    mainHandler.removeCallbacks(timeoutTask);
                    if (resolved.compareAndSet(false, true)) {
                        JSObject res = new JSObject();
                        res.put("started", true);
                        res.put("width", width);
                        res.put("height", height);
                        mainHandler.post(() -> call.resolve(res));
                    }
                }

                @Override
                public void onError(String message) {
                    mainHandler.removeCallbacks(timeoutTask);
                    if (resolved.compareAndSet(false, true)) {
                        ScreenShareForegroundService.setFrameListener(null);
                        JSObject res = new JSObject();
                        res.put("started", false);
                        res.put("error", message != null ? message : "Could not start screen sharing.");
                        mainHandler.post(() -> call.resolve(res));
                    }
                }
            },
            highSpeed
        );

        try {
            Intent svcIntent = new Intent(appContext, ScreenShareForegroundService.class);
            svcIntent.setAction(ScreenShareForegroundService.ACTION_START);
            svcIntent.putExtra(ScreenShareForegroundService.EXTRA_RESULT_CODE, result.getResultCode());
            svcIntent.putExtra(ScreenShareForegroundService.EXTRA_RESULT_DATA, result.getData());
            svcIntent.putExtra(ScreenShareForegroundService.EXTRA_HIGH_SPEED, highSpeed);
            ContextCompat.startForegroundService(appContext, svcIntent);
        } catch (Exception e) {
            Log.e(TAG, "Failed to launch ScreenShareForegroundService", e);
            mainHandler.removeCallbacks(timeoutTask);
            ScreenShareForegroundService.clearPendingPermission();
            ScreenShareForegroundService.setFrameListener(null);
            if (resolved.compareAndSet(false, true)) {
                JSObject res = new JSObject();
                res.put("started", false);
                res.put("error", "Could not start screen share service: " + e.getMessage());
                call.resolve(res);
            }
        }
    }

    @PluginMethod
    public void stopScreenShare(PluginCall call) {
        stopScreenShareInternal();
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    private void stopScreenShareInternal() {
        ScreenShareForegroundService.clearPendingPermission();
        ScreenShareForegroundService.setFrameListener(null);
        try {
            Context appContext = getContext().getApplicationContext();
            Intent stopIntent = new Intent(appContext, ScreenShareForegroundService.class);
            stopIntent.setAction(ScreenShareForegroundService.ACTION_STOP);
            appContext.stopService(stopIntent);
        } catch (Exception ignored) {}
    }

    @Override
    protected void handleOnDestroy() {
        StaticAssetHttpServer.clearWatchPartyVideo();
        stopScreenShareInternal();
        super.handleOnDestroy();
    }

    private long resolveFileSize(ContentResolver resolver, Uri uri) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri, new String[] { OpenableColumns.SIZE }, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !cursor.isNull(idx)) {
                    return cursor.getLong(idx);
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Exception ignored) {}
            }
        }
        return 0L;
    }

    private String resolveDisplayName(ContentResolver resolver, Uri uri) {
        String name = null;
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    name = cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {
            // Fall through to URI segment fallback
        } finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Exception ignored) {}
            }
        }
        if (name == null || name.trim().isEmpty()) {
            String segment = uri.getLastPathSegment();
            if (segment != null && !segment.trim().isEmpty()) {
                int slash = segment.lastIndexOf('/');
                name = slash >= 0 ? segment.substring(slash + 1) : segment;
                int colon = name.lastIndexOf(':');
                if (colon >= 0 && colon + 1 < name.length()) {
                    name = name.substring(colon + 1);
                }
            }
        }
        return (name == null || name.trim().isEmpty()) ? "Audio Track.mp3" : name.trim();
    }

    private void cleanupOldPickedAudioFiles(File cacheDir) {
        if (cacheDir == null || !cacheDir.isDirectory()) return;
        File[] files = cacheDir.listFiles();
        if (files == null) return;
        for (File f : files) {
            if (f != null && f.isFile() && f.getName().startsWith("sync_music_picked_")) {
                deleteQuietly(f);
            }
        }
    }

    private void deleteQuietly(File f) {
        if (f != null && f.exists()) {
            try {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            } catch (Exception ignored) {}
        }
    }

    private JSObject buildStatusPayload(boolean running) {
        if (!running) {
            return buildStatusPayload(
                false,
                new HostForegroundService.HotspotIpInfo(
                    "0.0.0.0",
                    "idle",
                    java.util.Collections.singletonList("0.0.0.0")
                ),
                false,
                HostForegroundService.HTTP_FALLBACK_PORT,
                HostForegroundService.WS_FALLBACK_PORT,
                null,
                null
            );
        }
        return buildStatusPayload(
            true,
            HostForegroundService.detectHotspotIp(),
            HostForegroundService.isTlsActive(),
            HostForegroundService.getActiveHttpPort(),
            HostForegroundService.getActiveWsPort(),
            HostForegroundService.getLastSslError(),
            null
        );
    }

    private JSObject buildStatusPayload(
        boolean running,
        HostForegroundService.HotspotIpInfo info,
        boolean tlsEnabled,
        int activePort,
        int activeWsPort,
        String sslError,
        String warning
    ) {
        if (!running) {
            JSObject idle = new JSObject();
            idle.put("running", false);
            idle.put("ip", "0.0.0.0");
            idle.put("hostIp", "0.0.0.0");
            idle.put("interfaceName", "idle");
            idle.put("protocol", "http");
            idle.put("httpPort", HostForegroundService.HTTP_FALLBACK_PORT);
            idle.put("wsPort", HostForegroundService.WS_FALLBACK_PORT);
            idle.put("port", HostForegroundService.HTTP_FALLBACK_PORT);
            idle.put("url", "http://0.0.0.0:" + HostForegroundService.HTTP_FALLBACK_PORT);
            idle.put("httpsUrl", "https://0.0.0.0:" + HostForegroundService.HTTPS_PORT);
            idle.put("httpUrl", "http://0.0.0.0:" + HostForegroundService.HTTP_FALLBACK_PORT);
            idle.put("wsUrl", "ws://0.0.0.0:" + HostForegroundService.WS_FALLBACK_PORT);
            idle.put("localWsUrl", "ws://127.0.0.1:" + HostForegroundService.WS_FALLBACK_PORT);
            idle.put("transport", "native-ws");
            idle.put("tlsEnabled", false);
            idle.put("httpFallbackActive", false);
            idle.put("certFingerprint", "Server Off");
            JSArray idleIps = new JSArray();
            idleIps.put("0.0.0.0");
            idle.put("allIps", idleIps);
            return idle;
        }

        int port = activePort > 0 ? activePort : HostForegroundService.HTTPS_PORT;
        int wsPort = activeWsPort > 0 ? activeWsPort : HostForegroundService.WSS_PORT;
        String scheme = tlsEnabled ? "https" : "http";

        String activeUrl = scheme + "://" + info.ip + ":" + port;
        String httpsUrl = "https://" + info.ip + ":" + HostForegroundService.HTTPS_PORT;
        String httpUrl = "http://" + info.ip + ":" + HostForegroundService.HTTP_FALLBACK_PORT;
        String wsUrl = tlsEnabled
            ? "wss://" + info.ip + ":" + HostForegroundService.HTTPS_PORT + "/ws"
            : "ws://" + info.ip + ":" + HostForegroundService.WS_FALLBACK_PORT;
        String localWsUrl = "ws://127.0.0.1:" + HostForegroundService.WS_FALLBACK_PORT;

        JSObject obj = new JSObject();
        obj.put("running", true);
        obj.put("ip", info.ip);
        obj.put("hostIp", info.ip);
        obj.put("interfaceName", info.interfaceName);
        obj.put("protocol", scheme);
        obj.put("httpPort", port);
        obj.put("wsPort", wsPort);
        obj.put("port", port);
        obj.put("url", activeUrl);
        obj.put("httpsUrl", httpsUrl);
        obj.put("httpUrl", httpUrl);
        obj.put("wsUrl", wsUrl);
        obj.put("localWsUrl", localWsUrl);
        obj.put("transport", "native-ws");
        obj.put("tlsEnabled", tlsEnabled);
        obj.put("httpFallbackActive", HostForegroundService.isHttpFallbackListening());
        obj.put("certFingerprint", tlsEnabled ? "Local TLS (PKCS12)" : "Plain HTTP Fallback");

        if (sslError != null && !sslError.isEmpty()) {
            obj.put("sslError", sslError);
        }
        if (warning != null && !warning.isEmpty()) {
            obj.put("warning", warning);
        }

        JSArray allIps = new JSArray();
        for (String candidate : info.allIps) {
            allIps.put(candidate);
        }
        obj.put("allIps", allIps);
        return obj;
    }
}
