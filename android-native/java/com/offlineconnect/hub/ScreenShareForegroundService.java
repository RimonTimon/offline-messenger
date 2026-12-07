package com.offlineconnect.hub;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * Native Android MediaProjection foreground service for Messenger-style screen sharing
 * inside Wi-Chat audio & video calls (Android 10 - Android 16 compliant).
 */
public class ScreenShareForegroundService extends Service {
    private static final String TAG = "WiChatScreenShare";
    public static final String ACTION_START = "com.offlineconnect.hub.ACTION_START_SCREEN_SHARE";
    public static final String ACTION_STOP = "com.offlineconnect.hub.ACTION_STOP_SCREEN_SHARE";
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";
    public static final String EXTRA_HIGH_SPEED = "highSpeed";

    private static final String CHANNEL_ID = "wichat_screen_share";
    private static final int NOTIFICATION_ID = 48444;
    private static final int MAX_CAPTURE_DIM_STANDARD = 640;
    private static final int MAX_CAPTURE_DIM_ASSIST = 720;
    private static final long MIN_FRAME_INTERVAL_STANDARD_MS = 85L; // ~12 FPS for call screen share
    private static final long MIN_FRAME_INTERVAL_ASSIST_MS = 33L;   // ~30 FPS ultra-low-latency Remote Assist
    private static final int JPEG_QUALITY_STANDARD = 62;
    private static final int JPEG_QUALITY_ASSIST = 52;
    private static final long STATIC_KEEPALIVE_MS = 1000L; // Re-emit static screen every 1s

    public interface FrameListener {
        void onFrame(String base64Jpeg, int width, int height);
        void onStopped();
    }

    public interface StartCallback {
        void onStarted(int width, int height);
        void onError(String message);
    }

    private static volatile FrameListener frameListener = null;
    private static volatile StartCallback pendingStartCallback = null;
    private static volatile int pendingResultCode = Activity.RESULT_CANCELED;
    private static volatile Intent pendingResultData = null;
    private static volatile boolean pendingHighSpeed = false;
    private static volatile boolean sharing = false;

    public static void setFrameListener(FrameListener listener) {
        frameListener = listener;
    }

    public static void setPendingPermission(int resultCode, Intent resultData, StartCallback callback) {
        setPendingPermission(resultCode, resultData, callback, false);
    }

    public static void setPendingPermission(
        int resultCode,
        Intent resultData,
        StartCallback callback,
        boolean highSpeed
    ) {
        pendingResultCode = resultCode;
        pendingResultData = resultData;
        pendingStartCallback = callback;
        pendingHighSpeed = highSpeed;
    }

    public static void clearPendingPermission() {
        pendingResultCode = Activity.RESULT_CANCELED;
        pendingResultData = null;
        pendingStartCallback = null;
        pendingHighSpeed = false;
    }

    public static boolean isSharing() {
        return sharing;
    }

    private MediaProjection mediaProjection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private long lastFrameEmitMs = 0L;
    private int captureWidth = 360;
    private int captureHeight = 640;
    private long activeMinFrameIntervalMs = MIN_FRAME_INTERVAL_STANDARD_MS;
    private int activeJpegQuality = JPEG_QUALITY_STANDARD;
    private volatile String lastEncodedBase64 = null;
    private Bitmap reusablePaddedBitmap = null;
    private int reusablePaddedWidth = 0;
    private int reusablePaddedHeight = 0;
    private final ByteArrayOutputStream reusableJpegStream = new ByteArrayOutputStream(32 * 1024);

    private final Runnable keepAliveRunnable = new Runnable() {
        @Override
        public void run() {
            if (!sharing) return;
            long now = System.currentTimeMillis();
            String cached = lastEncodedBase64;
            FrameListener listener = frameListener;
            if (cached != null && listener != null && (now - lastFrameEmitMs) >= STATIC_KEEPALIVE_MS) {
                lastFrameEmitMs = now;
                try {
                    listener.onFrame(cached, captureWidth, captureHeight);
                } catch (Exception ignored) {}
            }
            Handler h = captureHandler;
            if (sharing && h != null) {
                h.postDelayed(this, STATIC_KEEPALIVE_MS);
            }
        }
    };

    private final MediaProjection.Callback projectionCallback = new MediaProjection.Callback() {
        @Override
        public void onStop() {
            Log.i(TAG, "MediaProjection stopped by system/user");
            stopCaptureAndForeground(true);
            stopSelf();
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            notifyStartError("Screen sharing stopped.");
            stopCaptureAndForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (intent == null || !ACTION_START.equals(action)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        // 1. MUST enter foreground with MEDIA_PROJECTION type BEFORE calling getMediaProjection (Android 10-16)
        try {
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Throwable t) {
            Log.e(TAG, "Failed to enter mediaProjection foreground service", t);
            notifyStartError("Screen share service blocked: " + t.getMessage());
            stopCaptureAndForeground(false);
            stopSelf();
            return START_NOT_STICKY;
        }

        // 2. Prefer direct in-process permission handoff (preserves MediaProjection Binder token on all OEMs)
        int resultCode = pendingResultCode;
        Intent resultData = pendingResultData;
        boolean highSpeed = pendingHighSpeed || intent.getBooleanExtra(EXTRA_HIGH_SPEED, false);
        pendingResultCode = Activity.RESULT_CANCELED;
        pendingResultData = null;
        pendingHighSpeed = false;

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent.class);
            } else {
                //noinspection deprecation
                resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);
            }
        }

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            Log.w(TAG, "Invalid MediaProjection permission result");
            notifyStartError("Screen share permission was not granted.");
            stopCaptureAndForeground(false);
            stopSelf();
            return START_NOT_STICKY;
        }

        startCapture(resultCode, resultData, highSpeed);
        return START_NOT_STICKY;
    }

    private void startCapture(int resultCode, Intent resultData, boolean highSpeed) {
        // Release any previous projection resources WITHOUT dropping foreground status!
        releaseProjectionResources();

        try {
            MediaProjectionManager manager =
                (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (manager == null) {
                notifyStartError("MediaProjection service unavailable on this device.");
                stopCaptureAndForeground(false);
                stopSelf();
                return;
            }

            DisplayMetrics metrics = getResources().getDisplayMetrics();
            int rawW = Math.max(360, metrics.widthPixels);
            int rawH = Math.max(360, metrics.heightPixels);
            int densityDpi = Math.max(120, metrics.densityDpi);

            int maxDim = highSpeed ? MAX_CAPTURE_DIM_ASSIST : MAX_CAPTURE_DIM_STANDARD;
            activeMinFrameIntervalMs = highSpeed
                ? MIN_FRAME_INTERVAL_ASSIST_MS
                : MIN_FRAME_INTERVAL_STANDARD_MS;
            activeJpegQuality = highSpeed ? JPEG_QUALITY_ASSIST : JPEG_QUALITY_STANDARD;

            float scale = Math.min(1.0f, (float) maxDim / (float) Math.max(rawW, rawH));
            captureWidth = Math.max(240, ((int) Math.round(rawW * scale)) & ~1);
            captureHeight = Math.max(240, ((int) Math.round(rawH * scale)) & ~1);

            captureThread = new HandlerThread("WiChatScreenCapture");
            captureThread.start();
            captureHandler = new Handler(captureThread.getLooper());

            mediaProjection = manager.getMediaProjection(resultCode, resultData);
            if (mediaProjection == null) {
                Log.e(TAG, "getMediaProjection returned null");
                notifyStartError("Android denied screen capture session.");
                stopCaptureAndForeground(false);
                stopSelf();
                return;
            }

            // Mandatory on Android 14 (API 34)+ BEFORE createVirtualDisplay
            mediaProjection.registerCallback(projectionCallback, captureHandler);

            imageReader = ImageReader.newInstance(
                captureWidth,
                captureHeight,
                PixelFormat.RGBA_8888,
                2
            );
            imageReader.setOnImageAvailableListener(reader -> {
                Image image = null;
                try {
                    image = reader.acquireLatestImage();
                    if (image == null) return;

                    long now = System.currentTimeMillis();
                    if (lastFrameEmitMs > 0L && (now - lastFrameEmitMs) < activeMinFrameIntervalMs) {
                        return;
                    }

                    Image.Plane[] planes = image.getPlanes();
                    if (planes == null || planes.length == 0) return;

                    ByteBuffer buffer = planes[0].getBuffer();
                    int pixelStride = planes[0].getPixelStride();
                    int rowStride = planes[0].getRowStride();
                    int rowPadding = rowStride - pixelStride * captureWidth;
                    int paddedWidth = captureWidth + (pixelStride > 0 ? rowPadding / pixelStride : 0);

                    int targetPaddedWidth = Math.max(captureWidth, paddedWidth);
                    if (
                        reusablePaddedBitmap == null ||
                        reusablePaddedBitmap.isRecycled() ||
                        reusablePaddedWidth != targetPaddedWidth ||
                        reusablePaddedHeight != captureHeight
                    ) {
                        if (reusablePaddedBitmap != null && !reusablePaddedBitmap.isRecycled()) {
                            reusablePaddedBitmap.recycle();
                        }
                        reusablePaddedBitmap = Bitmap.createBitmap(
                            targetPaddedWidth,
                            captureHeight,
                            Bitmap.Config.ARGB_8888
                        );
                        reusablePaddedWidth = targetPaddedWidth;
                        reusablePaddedHeight = captureHeight;
                    }
                    reusablePaddedBitmap.copyPixelsFromBuffer(buffer);

                    Bitmap cleanBitmap = paddedWidth > captureWidth
                        ? Bitmap.createBitmap(reusablePaddedBitmap, 0, 0, captureWidth, captureHeight)
                        : reusablePaddedBitmap;

                    reusableJpegStream.reset();
                    cleanBitmap.compress(Bitmap.CompressFormat.JPEG, activeJpegQuality, reusableJpegStream);

                    if (cleanBitmap != reusablePaddedBitmap) {
                        cleanBitmap.recycle();
                    }

                    String b64 = Base64.encodeToString(reusableJpegStream.toByteArray(), Base64.NO_WRAP);
                    lastEncodedBase64 = b64;
                    lastFrameEmitMs = now;

                    FrameListener listener = frameListener;
                    if (listener != null && sharing) {
                        listener.onFrame(b64, captureWidth, captureHeight);
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "Frame capture skipped: " + t.getMessage());
                } finally {
                    if (image != null) {
                        try {
                            image.close();
                        } catch (Exception ignored) {}
                    }
                }
            }, captureHandler);

            virtualDisplay = mediaProjection.createVirtualDisplay(
                "WiChatScreenShare",
                captureWidth,
                captureHeight,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
            );

            sharing = true;
            lastFrameEmitMs = 0L;
            lastEncodedBase64 = null;
            captureHandler.postDelayed(keepAliveRunnable, STATIC_KEEPALIVE_MS);

            Log.i(TAG, "Screen share started at " + captureWidth + "x" + captureHeight);
            notifyStartSuccess(captureWidth, captureHeight);
        } catch (Throwable t) {
            Log.e(TAG, "Failed to start MediaProjection screen capture", t);
            notifyStartError("Screen capture error: " + (t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName()));
            stopCaptureAndForeground(false);
            stopSelf();
        }
    }

    private void notifyStartSuccess(int width, int height) {
        StartCallback cb = pendingStartCallback;
        pendingStartCallback = null;
        if (cb != null) {
            try { cb.onStarted(width, height); } catch (Exception ignored) {}
        }
    }

    private void notifyStartError(String message) {
        StartCallback cb = pendingStartCallback;
        pendingStartCallback = null;
        if (cb != null) {
            try { cb.onError(message); } catch (Exception ignored) {}
        }
    }

    private synchronized void releaseProjectionResources() {
        lastEncodedBase64 = null;
        lastFrameEmitMs = 0L;

        if (captureHandler != null) {
            try { captureHandler.removeCallbacks(keepAliveRunnable); } catch (Exception ignored) {}
        }
        if (virtualDisplay != null) {
            try { virtualDisplay.release(); } catch (Exception ignored) {}
            virtualDisplay = null;
        }
        if (imageReader != null) {
            try { imageReader.setOnImageAvailableListener(null, null); } catch (Exception ignored) {}
            try { imageReader.close(); } catch (Exception ignored) {}
            imageReader = null;
        }
        if (mediaProjection != null) {
            try { mediaProjection.unregisterCallback(projectionCallback); } catch (Exception ignored) {}
            try { mediaProjection.stop(); } catch (Exception ignored) {}
            mediaProjection = null;
        }
        if (reusablePaddedBitmap != null) {
            try {
                if (!reusablePaddedBitmap.isRecycled()) {
                    reusablePaddedBitmap.recycle();
                }
            } catch (Exception ignored) {}
            reusablePaddedBitmap = null;
            reusablePaddedWidth = 0;
            reusablePaddedHeight = 0;
        }
        if (captureThread != null) {
            try { captureThread.quitSafely(); } catch (Exception ignored) {}
            captureThread = null;
            captureHandler = null;
        }
    }

    private synchronized void stopCaptureAndForeground(boolean notifyJs) {
        boolean wasSharing = sharing;
        sharing = false;

        releaseProjectionResources();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try { stopForeground(STOP_FOREGROUND_REMOVE); } catch (Exception ignored) {}
        } else {
            try { stopForeground(true); } catch (Exception ignored) {}
        }

        if (notifyJs && wasSharing) {
            FrameListener listener = frameListener;
            if (listener != null) {
                try { listener.onStopped(); } catch (Exception ignored) {}
            }
        }
    }

    @Override
    public void onDestroy() {
        notifyStartError("Screen share service terminated.");
        stopCaptureAndForeground(true);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "letter Screen Share",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Active while sharing your screen in a letter call");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification() {
        int pendingFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
            ? PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
            : PendingIntent.FLAG_UPDATE_CURRENT;

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, openIntent, pendingFlags);

        Intent stopIntent = new Intent(this, ScreenShareForegroundService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPendingIntent = PendingIntent.getService(this, 1, stopIntent, pendingFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("letter is sharing your screen")
            .setContentText("Tap Stop to end screen sharing")
            .setSmallIcon(android.R.drawable.ic_menu_share)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(contentIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPendingIntent)
            .build();
    }
}
