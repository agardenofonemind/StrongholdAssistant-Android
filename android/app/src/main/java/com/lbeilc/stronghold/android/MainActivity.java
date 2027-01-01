package com.lbeilc.stronghold.android;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;

/**
 * 高效雅雅·卫戍协议助手 Android 移植版的主界面。
 *
 * 页面资源由 WebViewAssetLoader 从 https://app.local/assets/ 提供（等同桌面版 WebView2 的本地页面），
 * 界面沿用上游 v1.5.0 的 Svelte 代码；与 Windows 相关的宿主能力改由这里和独立 JS 宿主（standalone）实现。
 */
public class MainActivity extends Activity {
    private static final String TAG = "StrongholdAndroid";
    private static final String HOME_URL = "https://app.local/assets/www/index.html";
    private static final int REQ_SAVE = 4101;
    private static final int REQ_OPEN = 4102;
    private static final int REQ_PLAZA_LOGIN = 4103;
    private static final int REQ_IMAGE = 4104;
    private static final int REQ_SCREEN_CAPTURE = 4105;
    private static final long MAX_BACKUP_BYTES = 8L * 1024 * 1024;

    private WebView webView;
    private WebViewAssetLoader assetLoader;
    private boolean pageLoaded;
    private String pendingDeepLink;

    private String pendingSaveId;
    private String pendingSaveName;
    private String pendingSaveText;
    private String pendingOpenId;
    private String pendingLoginId;
    private String pendingImageId;
    private String pendingOverlayAction;
    private boolean overlayPendingEnable;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        OverlayService.setHostForeground(true);
        Window window = getWindow();
        window.setStatusBarColor(0xFF0B0C0D);
        window.setNavigationBarColor(0xFF0B0C0D);

        assetLoader = new WebViewAssetLoader.Builder()
                .setDomain("app.local")
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView = new WebView(this);
        webView.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(0xFF0B0C0D);
        webView.setVerticalScrollBarEnabled(false);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUserAgentString(settings.getUserAgentString() + " StrongholdAssistantAndroid/1.5.0-android.6-dev");

        webView.addJavascriptInterface(new Bridge(), "SAAndroid");
        OverlayBridge.attach(this);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("app.local".equals(uri.getHost())) return false;
                String scheme = uri.getScheme();
                if ("http".equals(scheme) || "https".equals(scheme) || "mailto".equals(scheme)) {
                    openExternal(uri);
                } else if ("stronghold".equals(scheme) || "stronghold-assistant".equals(scheme)) {
                    pendingDeepLink = uri.toString();
                    deliverPendingDeepLink();
                } else {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception e) {
                        Log.w(TAG, "无法打开链接: " + uri, e);
                    }
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                deliverPendingDeepLink();
                deliverPendingOverlayAction();
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.d(TAG, "[web] " + message.message() + " @" + message.sourceId() + ":" + message.lineNumber());
                return true;
            }
        });

        handleDeepLinkIntent(getIntent());
        pageLoaded = false;
        webView.loadUrl(HOME_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLinkIntent(intent);
        deliverPendingDeepLink();
    }

    private void handleDeepLinkIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data == null) return;
        String scheme = data.getScheme();
        if ("stronghold".equals(scheme) || "stronghold-assistant".equals(scheme)) {
            pendingDeepLink = data.toString();
        }
    }

    private void deliverPendingDeepLink() {
        if (!pageLoaded || pendingDeepLink == null || webView == null) return;
        String url = pendingDeepLink;
        pendingDeepLink = null;
        String js = "window.__saDeepLink && window.__saDeepLink(" + JSONObject.quote(url) + ")";
        webView.evaluateJavascript(js, null);
    }

    /** 悬浮窗点击目标阵容后，经窄接口交回 WebView 的 App 根状态。 */
    void dispatchOverlayAction(String action) {
        if (action == null) return;
        runOnUiThread(() -> {
            if (!pageLoaded || webView == null) {
                pendingOverlayAction = action;
                return;
            }
            String js = "window.__saOverlayAction && window.__saOverlayAction(" + safeQuote(action) + ")";
            webView.evaluateJavascript(js, null);
        });
    }

    private void deliverPendingOverlayAction() {
        if (!pageLoaded || pendingOverlayAction == null || webView == null) return;
        String action = pendingOverlayAction;
        pendingOverlayAction = null;
        String js = "window.__saOverlayAction && window.__saOverlayAction(" + safeQuote(action) + ")";
        webView.evaluateJavascript(js, null);
    }

    private void resumeOverlayIfEnabled() {
        boolean startedNow = false;
        if (overlayPendingEnable) {
            overlayPendingEnable = false;
            if (OverlayManager.canDraw(this)) {
                try {
                    OverlayManager.start(this);
                    startedNow = true;
                } catch (Exception e) {
                    Log.w(TAG, "恢复悬浮窗失败", e);
                }
            }
        }
        if (startedNow || !OverlayStore.isEnabled(this)) return;
        if (!OverlayManager.canDraw(this)) {
            // 权限在后台被撤销：清掉开关并停止服务，不在没有授权时显示替代方案。
            OverlayStore.setEnabled(this, false);
            OverlayService.stop(this);
            return;
        }
        if (!OverlayService.isRunning()) {
            try {
                OverlayManager.start(this);
            } catch (Exception e) {
                Log.w(TAG, "恢复悬浮窗失败", e);
            }
        }
    }

    private boolean requestOverlayPermission() {
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
            return true;
        } catch (Exception first) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
                return true;
            } catch (Exception second) {
                try {
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                    return true;
                } catch (Exception third) {
                    Toast.makeText(this, "无法打开悬浮窗授权设置，请到系统设置中允许显示在其他应用上层", Toast.LENGTH_LONG).show();
                    return false;
                }
            }
        }
    }

    private void overlayStatus(String id) {
        runOnUiThread(() -> bridgeResult(id, true, OverlayManager.statusJson(this, false)));
    }

    private void overlayEnable(String id) {
        runOnUiThread(() -> {
            if (!OverlayManager.canDraw(this)) {
                overlayPendingEnable = true;
                boolean requested = requestOverlayPermission();
                if (!requested) overlayPendingEnable = false;
                bridgeResult(id, true, OverlayManager.statusJson(this, requested));
                return;
            }
            overlayPendingEnable = false;
            try {
                OverlayManager.start(this);
                bridgeResult(id, true, OverlayManager.statusJson(this, false));
            } catch (Exception e) {
                bridgeResult(id, false, "无法开启悬浮窗：" + messageOf(e));
            }
        });
    }

    private void overlayDisable(String id) {
        runOnUiThread(() -> {
            overlayPendingEnable = false;
            try {
                OverlayManager.stop(this);
                bridgeResult(id, true, OverlayManager.statusJson(this, false));
            } catch (Exception e) {
                bridgeResult(id, false, "无法关闭悬浮窗：" + messageOf(e));
            }
        });
    }

    private void overlayUpdate(String json) {
        if (json == null) return;
        OverlayStore.setSnapshot(this, json);
        OverlayService.updateSnapshot(json);
    }

    private void screenCaptureStart(String id) {
        runOnUiThread(() -> {
            if (ScreenCaptureService.isRunning() || ScreenCaptureManager.isAwaitingConsent()) {
                bridgeResult(id, true, ScreenCaptureManager.statusJson(this));
                return;
            }
            try {
                MediaProjectionManager manager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
                if (manager == null) throw new IllegalStateException("系统不支持屏幕捕获");
                Intent intent = Build.VERSION.SDK_INT >= 34
                        ? manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForUserChoice())
                        : manager.createScreenCaptureIntent();
                ScreenCaptureManager.setAwaitingConsent(true);
                startActivityForResult(intent, REQ_SCREEN_CAPTURE);
                bridgeResult(id, true, ScreenCaptureManager.statusJson(this));
            } catch (Exception e) {
                ScreenCaptureManager.setAwaitingConsent(false);
                ScreenCaptureManager.recordConsentDenied(this);
                bridgeResult(id, false, "无法请求屏幕捕获授权：" + messageOf(e));
            }
        });
    }

    private void screenCaptureStatus(String id) {
        runOnUiThread(() -> bridgeResult(id, true, ScreenCaptureManager.statusJson(this)));
    }

    private void screenCapturePause(String id) {
        runOnUiThread(() -> {
            ScreenCaptureManager.pause();
            bridgeResult(id, true, ScreenCaptureManager.statusJson(this));
        });
    }

    private void screenCaptureResume(String id) {
        runOnUiThread(() -> {
            ScreenCaptureManager.resume();
            bridgeResult(id, true, ScreenCaptureManager.statusJson(this));
        });
    }

    private void screenCaptureStop(String id) {
        runOnUiThread(() -> {
            ScreenCaptureManager.stop(this);
            bridgeResult(id, true, ScreenCaptureManager.statusJson(this));
        });
    }

    private void screenCaptureSetFps(String id, String fps) {
        runOnUiThread(() -> {
            try {
                float value = Float.parseFloat(fps);
                ScreenCaptureManager.setTargetFps(this, value);
                bridgeResult(id, true, ScreenCaptureManager.statusJson(this));
            } catch (Exception e) {
                bridgeResult(id, false, "捕获频率无效");
            }
        });
    }

    private void screenCaptureLatestFrame(String id) {
        // Called on the WebView bridge thread: JPEG/Base64 must stay off the main thread.
        try {
            bridgeResult(id, true, ScreenCaptureManager.latestFrameJson());
        } catch (Exception e) {
            bridgeResult(id, false, "读取最新帧失败：" + messageOf(e));
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        // 助手自己退到后台（包括进入游戏）：让原生悬浮窗恢复显示；服务不因此停止。
        OverlayService.setHostForeground(false);
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
        OverlayService.setHostForeground(true);
        resumeOverlayIfEnabled();
    }

    @Override
    protected void onDestroy() {
        if (ScreenCaptureManager.isAwaitingConsent()) {
            ScreenCaptureManager.setAwaitingConsent(false);
            if (isFinishing()) ScreenCaptureManager.recordConsentDenied(this);
        }
        // Explicit app exit (Back finishing the task) stops capturing. Simply switching to the game
        // (Home / another app) does not finish this Activity, so capture continues there.
        if (isFinishing() && ScreenCaptureService.isRunning()) ScreenCaptureManager.stop(this);
        OverlayBridge.detach(this);
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.removeAllViews();
                webView.destroy();
            } catch (Exception ignored) {
            }
            webView = null;
        }
        super.onDestroy();
    }

    // ── 原生桥 ──────────────────────────────────────────────────────────────

    private void bridgeResult(String id, boolean ok, String value) {
        if (id == null) return;
        final String arg;
        try {
            arg = value == null ? "null" : JSONObject.quote(value);
        } catch (Exception e) {
            bridgeResult(id, false, "内部错误");
            return;
        }
        runOnUiThread(() -> {
            if (webView == null) return;
            String js = "window.__saBridgeDone&&window.__saBridgeDone(" + safeQuote(id) + "," + (ok ? "true" : "false") + "," + arg + ")";
            webView.evaluateJavascript(js, null);
        });
    }

    private static String safeQuote(String s) {
        try {
            return JSONObject.quote(s);
        } catch (Exception e) {
            return "\"\"";
        }
    }

    private static String messageOf(Throwable e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }

    private void openExternal(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            startActivity(intent);
        } catch (Exception e) {
            Toast.makeText(this, "没有可以打开这个链接的应用", Toast.LENGTH_SHORT).show();
        }
    }

    private void copyToClipboard(String text) {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("高效雅雅", text));
                Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show();
            }
        } catch (Exception e) {
            Log.w(TAG, "写入剪贴板失败", e);
        }
    }

    private void shareText(String text) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_TEXT, text);
        try {
            startActivity(Intent.createChooser(send, "分享"));
        } catch (Exception e) {
            copyToClipboard(text);
        }
    }

    private void saveTextFile(String id, String name, String text, String mime) {
        if (pendingSaveId != null) {
            bridgeResult(id, false, "上一次保存还没有结束");
            return;
        }
        pendingSaveId = id;
        pendingSaveName = name;
        pendingSaveText = text;
        runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mime == null || mime.isEmpty() ? "application/json" : mime);
            intent.putExtra(Intent.EXTRA_TITLE, name);
            try {
                startActivityForResult(intent, REQ_SAVE);
            } catch (Exception e) {
                pendingSaveId = null;
                pendingSaveText = null;
                bridgeResult(id, false, "无法打开保存对话框：" + messageOf(e));
            }
        });
    }

    private void openTextFile(String id) {
        pendingOpenId = id;
        runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("*/*");
            try {
                startActivityForResult(intent, REQ_OPEN);
            } catch (Exception e) {
                pendingOpenId = null;
                bridgeResult(id, false, "无法打开文件选择器：" + messageOf(e));
            }
        });
    }

    private void pickImage(String id) {
        if (pendingImageId != null) {
            bridgeResult(id, false, "上一次选择图片还没有结束");
            return;
        }
        pendingImageId = id;
        runOnUiThread(() -> {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            try {
                startActivityForResult(intent, REQ_IMAGE);
            } catch (Exception e) {
                pendingImageId = null;
                bridgeResult(id, false, "无法打开相册：" + messageOf(e));
            }
        });
    }

    private void plazaLogin(String id) {
        pendingLoginId = id;
        runOnUiThread(() -> {
            try {
                startActivityForResult(new Intent(this, PlazaLoginActivity.class), REQ_PLAZA_LOGIN);
            } catch (Exception e) {
                pendingLoginId = null;
                bridgeResult(id, false, "无法打开登录窗口：" + messageOf(e));
            }
        });
    }

    private void writePendingSave(Uri uri) {
        final String id = pendingSaveId;
        final String name = pendingSaveName;
        final String text = pendingSaveText;
        pendingSaveId = null;
        pendingSaveName = null;
        pendingSaveText = null;
        if (id == null) return;
        new Thread(() -> {
            try (OutputStreamWriter writer = new OutputStreamWriter(getContentResolver().openOutputStream(uri), StandardCharsets.UTF_8)) {
                writer.write(text == null ? "" : text);
                bridgeResult(id, true, name);
            } catch (Exception e) {
                bridgeResult(id, false, "保存失败：" + messageOf(e));
            }
        }, "sa-save-file").start();
    }

    private void readPendingOpen(Uri uri) {
        final String id = pendingOpenId;
        pendingOpenId = null;
        if (id == null) return;
        new Thread(() -> {
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) throw new java.io.IOException("无法读取文件");
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                long total = 0;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_BACKUP_BYTES) throw new java.io.IOException("备份文件太大（上限 8 MB）");
                    out.write(buf, 0, n);
                }
                bridgeResult(id, true, out.toString("UTF-8"));
            } catch (Exception e) {
                bridgeResult(id, false, "读取失败：" + messageOf(e));
            }
        }, "sa-open-file").start();
    }

    private void readPendingImage(Uri uri) {
        final String id = pendingImageId;
        pendingImageId = null;
        if (id == null) return;
        new Thread(() -> {
            try {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                try (InputStream probe = getContentResolver().openInputStream(uri)) {
                    if (probe == null) throw new java.io.IOException("无法读取图片");
                    BitmapFactory.decodeStream(probe, null, bounds);
                }
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new java.io.IOException("图片解码失败");
                int sample = 1;
                while (Math.max(bounds.outWidth, bounds.outHeight) / sample > 2560) sample *= 2;
                BitmapFactory.Options options = new BitmapFactory.Options();
                options.inSampleSize = sample;
                options.inPreferredConfig = Bitmap.Config.ARGB_8888;
                Bitmap decoded;
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    if (in == null) throw new java.io.IOException("无法读取图片");
                    decoded = BitmapFactory.decodeStream(in, null, options);
                }
                if (decoded == null) throw new java.io.IOException("图片解码失败");
                int orientation = ExifInterface.ORIENTATION_NORMAL;
                try (InputStream exifIn = getContentResolver().openInputStream(uri)) {
                    if (exifIn != null) orientation = new ExifInterface(exifIn).getAttributeInt(
                        ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
                } catch (Exception ignored) {
                }
                Bitmap oriented = orient(decoded, orientation);
                if (oriented != decoded) decoded.recycle();
                int longest = Math.max(oriented.getWidth(), oriented.getHeight());
                Bitmap result = oriented;
                if (longest > 2560) {
                    float scale = 2560f / longest;
                    result = Bitmap.createScaledBitmap(oriented, Math.max(1, Math.round(oriented.getWidth() * scale)),
                        Math.max(1, Math.round(oriented.getHeight() * scale)), true);
                    oriented.recycle();
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                result.compress(Bitmap.CompressFormat.JPEG, 92, out);
                result.recycle();
                String encoded = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                // 仅在内存里交给 WebView，不默认把用户相册里的截图另存一份。
                bridgeResult(id, true, "data:image/jpeg;base64," + encoded);
            } catch (Exception e) {
                bridgeResult(id, false, "读取图片失败：" + messageOf(e));
            }
        }, "sa-pick-image").start();
    }

    private static Bitmap orient(Bitmap bitmap, int orientation) {
        Matrix matrix = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:
                matrix.setScale(-1, 1);
                break;
            case ExifInterface.ORIENTATION_ROTATE_180:
                matrix.setRotate(180);
                break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL:
                matrix.setScale(1, -1);
                break;
            case ExifInterface.ORIENTATION_TRANSPOSE:
                matrix.setRotate(90);
                matrix.postScale(-1, 1);
                break;
            case ExifInterface.ORIENTATION_ROTATE_90:
                matrix.setRotate(90);
                break;
            case ExifInterface.ORIENTATION_TRANSVERSE:
                matrix.setRotate(-90);
                matrix.postScale(-1, 1);
                break;
            case ExifInterface.ORIENTATION_ROTATE_270:
                matrix.setRotate(-90);
                break;
            default:
                return bitmap;
        }
        Bitmap rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
        return rotated == null ? bitmap : rotated;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        switch (requestCode) {
            case REQ_SAVE: {
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    writePendingSave(data.getData());
                } else {
                    String id = pendingSaveId;
                    pendingSaveId = null;
                    pendingSaveName = null;
                    pendingSaveText = null;
                    bridgeResult(id, true, null);
                }
                break;
            }
            case REQ_OPEN: {
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    readPendingOpen(data.getData());
                } else {
                    String id = pendingOpenId;
                    pendingOpenId = null;
                    bridgeResult(id, true, null);
                }
                break;
            }
            case REQ_PLAZA_LOGIN: {
                String id = pendingLoginId;
                pendingLoginId = null;
                String token = (resultCode == RESULT_OK && data != null) ? data.getStringExtra("token") : null;
                bridgeResult(id, true, token);
                break;
            }
            case REQ_IMAGE: {
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    readPendingImage(data.getData());
                } else {
                    String id = pendingImageId;
                    pendingImageId = null;
                    bridgeResult(id, true, null);
                }
                break;
            }
            case REQ_SCREEN_CAPTURE: {
                ScreenCaptureManager.setAwaitingConsent(false);
                if (resultCode == RESULT_OK && data != null) {
                    try {
                        // The result Intent is one-time. It is handed to ScreenCaptureService, which calls
                        // getMediaProjection once; the Activity never caches it for another session.
                        ScreenCaptureManager.startCapture(this, resultCode, data);
                    } catch (Exception e) {
                        Log.w(TAG, "启动屏幕捕获失败", e);
                        Toast.makeText(this, "无法启动屏幕捕获：" + messageOf(e), Toast.LENGTH_LONG).show();
                    }
                } else {
                    ScreenCaptureManager.recordConsentDenied(this);
                }
                break;
            }
            default:
                break;
        }
    }

    /** JS 里的 window.SAAndroid 就是这个对象。方法都在 WebView 的后台线程上调用，界面/文件操作要转到主线程。 */
    private final class Bridge {
        @JavascriptInterface
        public void openUrl(String url) {
            if (url == null) return;
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            if ("http".equals(scheme) || "https".equals(scheme) || "mailto".equals(scheme)) {
                runOnUiThread(() -> openExternal(uri));
            }
        }

        @JavascriptInterface
        public void copyText(String text) {
            runOnUiThread(() -> copyToClipboard(text == null ? "" : text));
        }

        @JavascriptInterface
        public void shareText(String text) {
            runOnUiThread(() -> shareText(text == null ? "" : text));
        }

        @JavascriptInterface
        public void saveTextFile(String id, String name, String text, String mime) {
            MainActivity.this.saveTextFile(id, name, text, mime);
        }

        @JavascriptInterface
        public void openTextFile(String id) {
            MainActivity.this.openTextFile(id);
        }

        @JavascriptInterface
        public void pickImage(String id) {
            MainActivity.this.pickImage(id);
        }

        @JavascriptInterface
        public void plazaLogin(String id) {
            MainActivity.this.plazaLogin(id);
        }

        @JavascriptInterface
        public void overlayStatus(String id) {
            MainActivity.this.overlayStatus(id);
        }

        @JavascriptInterface
        public void overlayEnable(String id) {
            MainActivity.this.overlayEnable(id);
        }

        @JavascriptInterface
        public void overlayDisable(String id) {
            MainActivity.this.overlayDisable(id);
        }

        @JavascriptInterface
        public void overlayUpdate(String json) {
            MainActivity.this.overlayUpdate(json);
        }

        @JavascriptInterface
        public void screenCaptureStatus(String id) {
            MainActivity.this.screenCaptureStatus(id);
        }

        @JavascriptInterface
        public void screenCaptureStart(String id) {
            MainActivity.this.screenCaptureStart(id);
        }

        @JavascriptInterface
        public void screenCapturePause(String id) {
            MainActivity.this.screenCapturePause(id);
        }

        @JavascriptInterface
        public void screenCaptureResume(String id) {
            MainActivity.this.screenCaptureResume(id);
        }

        @JavascriptInterface
        public void screenCaptureStop(String id) {
            MainActivity.this.screenCaptureStop(id);
        }

        @JavascriptInterface
        public void screenCaptureSetFps(String id, String fps) {
            MainActivity.this.screenCaptureSetFps(id, fps);
        }

        @JavascriptInterface
        public void screenCaptureLatestFrame(String id) {
            MainActivity.this.screenCaptureLatestFrame(id);
        }

        @JavascriptInterface
        public String getVersion() {
            return BuildConfig.VERSION_NAME;
        }
    }
}
