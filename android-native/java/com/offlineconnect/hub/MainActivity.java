package com.offlineconnect.hub;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final int LAUNCH_PERMISSIONS_REQUEST_CODE = 1042;
    private static final int WEBVIEW_MEDIA_PERMISSIONS_REQUEST_CODE = 1043;

    private PermissionRequest pendingWebViewPermissionRequest;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LocalServerPlugin.class);
        super.onCreate(savedInstanceState);

        applySystemBarStyle(false);
        requestLaunchPermissions();
        configureWebViewForLocalHttpsAndMedia();
        registerNativeBackButtonHandler();
    }

    public void applySystemBarStyle(final boolean isDark) {
        runOnUiThread(() -> {
            try {
                Window window = getWindow();
                if (window == null) return;
                window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                int barColor = isDark ? Color.parseColor("#0B131E") : Color.parseColor("#FFFFFF");
                window.setStatusBarColor(barColor);
                window.setNavigationBarColor(barColor);

                View decor = window.getDecorView();
                WindowInsetsControllerCompat controller = new WindowInsetsControllerCompat(window, decor);
                controller.setAppearanceLightStatusBars(!isDark);
                controller.setAppearanceLightNavigationBars(!isDark);
            } catch (Exception ignored) {
                // Ignore on devices with restricted system bar controllers
            }
        });
    }

    private void registerNativeBackButtonHandler() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                Bridge bridge = getBridge();
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView == null) {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    return;
                }

                webView.evaluateJavascript(
                    "(function(){ try { return typeof window.__wichatHandleBack === 'function' ? String(Boolean(window.__wichatHandleBack())) : 'false'; } catch (e) { return 'false'; } })()",
                    result -> {
                        boolean handled = result != null && result.contains("true");
                        if (!handled) {
                            runOnUiThread(() -> moveTaskToBack(true));
                        }
                    }
                );
            }
        });
    }

    private void requestLaunchPermissions() {
        List<String> needed = new ArrayList<>();
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS);
        }

        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(
                this,
                needed.toArray(new String[0]),
                LAUNCH_PERMISSIONS_REQUEST_CODE
            );
        }
    }

    private void configureWebViewForLocalHttpsAndMedia() {
        Bridge bridge = getBridge();
        if (bridge == null) return;
        WebView webView = bridge.getWebView();
        if (webView == null) return;

        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setHapticFeedbackEnabled(true);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setTextZoom(100);

        // Allow self-signed certificates on local hotspot/LAN hosts inside Capacitor WebView
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                if (isLocalHostUrl(error != null ? error.getUrl() : null)) {
                    handler.proceed();
                } else {
                    super.onReceivedSslError(view, handler, error);
                }
            }
        });

        // Grant WebRTC camera & microphone requests, prompting Android OS permissions on-demand if needed
        webView.setWebChromeClient(new BridgeWebChromeClient(bridge) {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                if (request == null) return;
                runOnUiThread(() -> handleWebViewPermissionRequest(request));
            }
        });
    }

    private void handleWebViewPermissionRequest(final PermissionRequest request) {
        String[] resources = request.getResources();
        if (resources == null || resources.length == 0) {
            try { request.grant(new String[0]); } catch (Exception ignored) {}
            return;
        }

        List<String> missingOsPermissions = new ArrayList<>();
        for (String res : resources) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                        != PackageManager.PERMISSION_GRANTED) {
                    missingOsPermissions.add(Manifest.permission.RECORD_AUDIO);
                }
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                        != PackageManager.PERMISSION_GRANTED) {
                    missingOsPermissions.add(Manifest.permission.CAMERA);
                }
            }
        }

        if (missingOsPermissions.isEmpty()) {
            try {
                request.grant(resources);
            } catch (Exception ignored) {}
            return;
        }

        // Deny any stale pending request before prompting Android OS for the new one
        if (pendingWebViewPermissionRequest != null) {
            try { pendingWebViewPermissionRequest.deny(); } catch (Exception ignored) {}
        }
        pendingWebViewPermissionRequest = request;
        ActivityCompat.requestPermissions(
            this,
            missingOsPermissions.toArray(new String[0]),
            WEBVIEW_MEDIA_PERMISSIONS_REQUEST_CODE
        );
    }

    @Override
    public void onRequestPermissionsResult(
        int requestCode,
        @NonNull String[] permissions,
        @NonNull int[] grantResults
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == WEBVIEW_MEDIA_PERMISSIONS_REQUEST_CODE && pendingWebViewPermissionRequest != null) {
            PermissionRequest req = pendingWebViewPermissionRequest;
            pendingWebViewPermissionRequest = null;

            List<String> grantedResources = new ArrayList<>();
            for (String res : req.getResources()) {
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                    if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                            == PackageManager.PERMISSION_GRANTED) {
                        grantedResources.add(res);
                    }
                } else {
                    grantedResources.add(res);
                }
            }

            try {
                if (!grantedResources.isEmpty()) {
                    req.grant(grantedResources.toArray(new String[0]));
                } else {
                    req.deny();
                }
            } catch (Exception ignored) {}
        }
    }

    private boolean isLocalHostUrl(String url) {
        if (url == null || url.isEmpty()) return true;
        try {
            Uri uri = Uri.parse(url);
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return true;
            return "localhost".equalsIgnoreCase(host)
                || "127.0.0.1".equals(host)
                || "::1".equals(host)
                || host.startsWith("192.168.")
                || host.startsWith("10.")
                || isPrivate172Host(host)
                || host.endsWith(".local");
        } catch (Exception ignored) {
            return true;
        }
    }

    private boolean isPrivate172Host(String host) {
        String[] parts = host.split("\\.");
        if (parts.length != 4 || !"172".equals(parts[0])) return false;
        try {
            int second = Integer.parseInt(parts[1]);
            return second >= 16 && second <= 31;
        } catch (NumberFormatException ignored) {
            return false;
        }
    }
}
