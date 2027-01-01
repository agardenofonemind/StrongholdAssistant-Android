// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
package com.lbeilc.stronghold.android;

import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Rect;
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
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import android.view.Surface;
import android.view.WindowManager;
import android.view.WindowMetrics;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 第三阶段 3B：MediaProjection + VirtualDisplay + ImageReader 的实时画面捕获。
 *
 * 设计要点：
 * - 一次授权只调用一次 getMediaProjection、一次 createVirtualDisplay；旋转/切换应用只 resize + setSurface；
 * - 不缓存授权结果 Intent/令牌，不在后台或服务重建时偷偷重启；每次开始都重新请求系统授权；
 * - 默认 1 FPS（可设 1–5），ImageReader 最多排队 2 张，内存只留最新一张 JPEG；
 * - 帧在本机 HandlerThread 处理，停止/暂停/锁屏/系统停止/服务销毁都会关闭 ImageReader、Surface、VirtualDisplay、MediaProjection；
 * - 不写文件、不上传、不接入 OCR；3B 只提供捕获基础设施。
 */
public class ScreenCaptureService extends Service {
    static final String EXTRA_RESULT_CODE = "sa.capture.result_code";
    static final String EXTRA_RESULT_DATA = "sa.capture.result_data";
    static final String ACTION_PAUSE = "com.lbeilc.stronghold.android.action.PAUSE_SCREEN_CAPTURE";
    static final String ACTION_RESUME = "com.lbeilc.stronghold.android.action.RESUME_SCREEN_CAPTURE";
    static final String ACTION_STOP = "com.lbeilc.stronghold.android.action.STOP_SCREEN_CAPTURE";

    private static final String TAG = "StrongholdScreenCapture";
    private static final String CHANNEL_ID = "stronghold_screen_capture";
    private static final int NOTIFICATION_ID = 3304;
    private static final String DISPLAY_NAME = "StrongholdScreenCapture";
    private static final int JPEG_QUALITY = 80;

    private static final String STATE_IDLE = "idle";
    private static final String STATE_STARTING = "starting";
    private static final String STATE_CAPTURING = "capturing";
    private static final String STATE_PAUSED = "paused";
    private static final String STATE_STOPPED = "stopped";
    private static final String STATE_ERROR = "error";

    private static volatile ScreenCaptureService instance;

    private HandlerThread captureThread;
    private Handler captureHandler;
    private MediaProjectionManager projectionManager;
    private DisplayManager displayManager;
    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private Surface imageSurface;
    private DisplayManager.DisplayListener displayListener;
    private BroadcastReceiver screenOffReceiver;
    private boolean displayListenerRegistered;
    private boolean receiverRegistered;
    private boolean foregroundStarted;
    private boolean destroyed;

    private volatile boolean sessionStarting;
    private volatile String state = STATE_IDLE;
    private volatile int captureWidth;
    private volatile int captureHeight;
    private volatile int captureRotation;
    private volatile int densityDpi;
    private volatile long frameNumber;
    private volatile long lastFrameAt;
    private volatile long droppedFrames;
    private volatile float targetFps = CaptureRate.DEFAULT_FPS;
    private volatile float actualFps;
    private volatile boolean contentVisible;
    private volatile String sessionId;
    private volatile String lastError;
    private volatile String lastReason;
    private volatile FrameData latestFrame;
    private CaptureRate.Limiter rateLimiter;
    private volatile boolean resourceProjection;
    private volatile boolean resourceVirtualDisplay;
    private volatile boolean resourceImageReader;
    private volatile boolean resourceSurface;

    private static final class FrameData {
        final byte[] jpeg;
        final int width;
        final int height;
        final long timestamp;
        final long frameNumber;
        final int rotation;
        final String sessionId;

        FrameData(byte[] jpeg, int width, int height, long timestamp, long frameNumber, int rotation, String sessionId) {
            this.jpeg = jpeg;
            this.width = width;
            this.height = height;
            this.timestamp = timestamp;
            this.frameNumber = frameNumber;
            this.rotation = rotation;
            this.sessionId = sessionId;
        }
    }

    private static final class DisplayInfo {
        int width;
        int height;
        int rotation;
    }

    static ScreenCaptureService current() {
        return instance;
    }

    static boolean isRunning() {
        return instance != null;
    }

    static void requestPause() {
        ScreenCaptureService s = instance;
        if (s != null) s.post(() -> s.pauseOnCaptureThread());
    }

    static void requestResume() {
        ScreenCaptureService s = instance;
        if (s != null) s.post(() -> s.resumeOnCaptureThread());
    }

    static void requestStop() {
        ScreenCaptureService s = instance;
        if (s != null) s.post(() -> s.releaseSession(STATE_STOPPED, "user_stop", null, true));
    }

    static void requestTargetFps(float fps) {
        ScreenCaptureService s = instance;
        if (s != null) s.post(() -> s.applyTargetFps(fps));
        // 没有运行中的服务时也会由 Manager 持久化，下一次开始使用。
    }

    private boolean hasSessionResources() {
        return mediaProjection != null || virtualDisplay != null || imageReader != null || imageSurface != null;
    }

    private boolean isActiveState() {
        return STATE_STARTING.equals(state) || STATE_CAPTURING.equals(state) || STATE_PAUSED.equals(state);
    }

    private void post(Runnable action) {
        Handler h = captureHandler;
        if (h != null && !destroyed) h.post(action);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        targetFps = ScreenCaptureStore.getTargetFps(this);
        rateLimiter = new CaptureRate.Limiter(targetFps);
        projectionManager = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        displayManager = (DisplayManager) getSystemService(DISPLAY_SERVICE);
        captureThread = new HandlerThread("sa-screen-capture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());
        createNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String action = intent.getAction();
            if (ACTION_STOP.equals(action)) {
                if (!foregroundStarted) {
                    stopSelf();
                    return START_NOT_STICKY;
                }
                post(() -> releaseSession(STATE_STOPPED, "user_stop", null, true));
                return START_NOT_STICKY;
            }
            if (ACTION_PAUSE.equals(action)) {
                if (!foregroundStarted) {
                    stopSelf();
                    return START_NOT_STICKY;
                }
                post(this::pauseOnCaptureThread);
                return START_NOT_STICKY;
            }
            if (ACTION_RESUME.equals(action)) {
                if (!foregroundStarted) {
                    stopSelf();
                    return START_NOT_STICKY;
                }
                post(this::resumeOnCaptureThread);
                return START_NOT_STICKY;
            }
            if (intent.hasExtra(EXTRA_RESULT_DATA)) {
                if (sessionStarting || isActiveState()) {
                    // A second consent token must not be used while a capture session exists.
                    return START_NOT_STICKY;
                }
                sessionStarting = true;
                state = STATE_STARTING;
                ScreenCaptureStore.setLastState(this, STATE_STARTING, null, null);
                if (!ensureForeground()) {
                    sessionStarting = false;
                    return START_NOT_STICKY;
                }
                int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
                Intent resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);
                // Use the one-time consent result only in this service start; do not retain it.
                intent.removeExtra(EXTRA_RESULT_DATA);
                if (resultData == null) {
                    sessionStarting = false;
                    failSession("invalid_consent", "屏幕捕获授权数据无效；请重新开始授权", true);
                    return START_NOT_STICKY;
                }
                post(() -> startSession(resultCode, resultData));
                return START_NOT_STICKY;
            }
        }
        // Started without a valid consent result or notification action: never start capture in the background.
        if (!isActiveState() && !sessionStarting) {
            if (foregroundStarted) {
                post(() -> releaseSession(STATE_STOPPED, "invalid_start", null, true));
            } else {
                stopSelf();
            }
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        Handler h = captureHandler;
        if (h != null) {
            CountDownLatch latch = new CountDownLatch(1);
            boolean posted = h.post(() -> {
                if (isActiveState() || sessionStarting || hasSessionResources()) {
                    releaseSession(STATE_STOPPED, "service_destroyed", null, false);
                }
                latch.countDown();
            });
            if (posted) {
                try {
                    latch.await(1, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
        }
        if (captureThread != null) captureThread.quitSafely();
        if (foregroundStarted) {
            try {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } catch (Exception ignored) {
            }
            foregroundStarted = false;
        }
        if (instance == this) instance = null;
        super.onDestroy();
    }

    private boolean ensureForeground() {
        if (foregroundStarted) return true;
        try {
            Notification n = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
            foregroundStarted = true;
            return true;
        } catch (Exception e) {
            lastError = "无法启动捕获前台服务：" + messageOf(e);
            lastReason = "start_foreground_failed";
            state = STATE_ERROR;
            ScreenCaptureStore.setLastState(this, STATE_ERROR, lastReason, lastError);
            stopSelf();
            return false;
        }
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        getString(R.string.screen_capture_channel_name),
                        NotificationManager.IMPORTANCE_LOW);
                channel.setDescription(getString(R.string.screen_capture_channel_description));
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void updateNotification() {
        if (!foregroundStarted) return;
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFICATION_ID, buildNotification());
        } catch (Exception ignored) {
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent pause = new Intent(this, ScreenCaptureService.class);
        pause.setAction(STATE_PAUSED.equals(state) ? ACTION_RESUME : ACTION_PAUSE);
        PendingIntent pausePi = PendingIntent.getService(
                this, 2, pause, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, ScreenCaptureService.class);
        stop.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(
                this, 3, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_screen_capture_notification)
                .setContentTitle(getString(STATE_PAUSED.equals(state)
                        ? R.string.screen_capture_notification_paused_title
                        : STATE_CAPTURING.equals(state)
                        ? R.string.screen_capture_notification_running_title
                        : R.string.screen_capture_notification_preparing_title))
                .setContentText(getString(STATE_PAUSED.equals(state)
                        ? R.string.screen_capture_notification_paused_text
                        : R.string.screen_capture_notification_text))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setLocalOnly(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setContentIntent(openPi)
                .addAction(R.drawable.ic_screen_capture_notification,
                        getString(STATE_PAUSED.equals(state)
                                ? R.string.screen_capture_action_resume
                                : R.string.screen_capture_action_pause),
                        pausePi)
                .addAction(R.drawable.ic_screen_capture_notification,
                        getString(R.string.screen_capture_action_stop), stopPi);
        return b.build();
    }

    private void startSession(int resultCode, Intent resultData) {
        if (destroyed) {
            releaseSession(STATE_STOPPED, "service_destroyed", null, true);
            return;
        }
        try {
            MediaProjection projection = projectionManager.getMediaProjection(resultCode, resultData);
            if (projection == null) throw new IllegalStateException("系统没有返回 MediaProjection");
            // Android 14+: this callback must be registered before createVirtualDisplay.
            projectionCallback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    String reason = isScreenLocked() ? "screen_locked" : "system_stopped";
                    releaseSession(STATE_STOPPED, reason, null, true);
                }

                @Override
                public void onCapturedContentResize(int width, int height) {
                    handleContentResize(width, height);
                }

                @Override
                public void onCapturedContentVisibilityChanged(boolean isVisible) {
                    handleVisibilityChanged(isVisible);
                }
            };
            projection.registerCallback(projectionCallback, captureHandler);
            mediaProjection = projection;
            resourceProjection = true;

            latestFrame = null;
            frameNumber = 0;
            lastFrameAt = 0;
            droppedFrames = 0;
            actualFps = 0f;
            contentVisible = true;
            lastError = null;
            lastReason = null;
            sessionId = UUID.randomUUID().toString();
            rateLimiter = new CaptureRate.Limiter(targetFps);

            DisplayInfo info = readDisplayInfo();
            captureWidth = info.width;
            captureHeight = info.height;
            captureRotation = info.rotation;
            densityDpi = getResources().getDisplayMetrics().densityDpi;

            // Exactly one createVirtualDisplay() per MediaProjection. Resize/rotation uses resize()+setSurface().
            ImageReader reader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
            reader.setOnImageAvailableListener(this::onImageAvailable, captureHandler);
            imageReader = reader;
            imageSurface = reader.getSurface();
            resourceImageReader = true;
            resourceSurface = true;
            virtualDisplay = projection.createVirtualDisplay(
                    DISPLAY_NAME,
                    captureWidth,
                    captureHeight,
                    densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    imageSurface,
                    null,
                    captureHandler);
            if (virtualDisplay == null) throw new IllegalStateException("无法创建 VirtualDisplay");
            resourceVirtualDisplay = true;

            registerDisplayListener();
            registerScreenOffReceiver();
            sessionStarting = false;
            state = STATE_CAPTURING;
            ScreenCaptureStore.setLastState(this, STATE_CAPTURING, null, null);
            updateNotification();
        } catch (Throwable t) {
            sessionStarting = false;
            failSession("start_failed", "无法开始屏幕捕获：" + messageOf(t), true);
        }
    }

    private void failSession(String reason, String message, boolean stopService) {
        lastError = message;
        sessionStarting = false;
        releaseSession(STATE_ERROR, reason, message, stopService);
    }

    private void pauseOnCaptureThread() {
        if (STATE_STARTING.equals(state) || STATE_PAUSED.equals(state) || STATE_STOPPED.equals(state) || STATE_ERROR.equals(state)) {
            return;
        }
        if (mediaProjection == null || virtualDisplay == null || imageReader == null) return;
        try {
            virtualDisplay.setSurface(null);
        } catch (Exception e) {
            lastError = "暂停时释放画面输出失败：" + messageOf(e);
        }
        releaseImageReader();
        latestFrame = null;
        actualFps = 0f;
        state = STATE_PAUSED;
        ScreenCaptureStore.setLastState(this, STATE_PAUSED, null, null);
        updateNotification();
    }

    private void resumeOnCaptureThread() {
        if (!STATE_PAUSED.equals(state) || mediaProjection == null || virtualDisplay == null) return;
        try {
            ImageReader reader = ImageReader.newInstance(captureWidth, captureHeight, PixelFormat.RGBA_8888, 2);
            reader.setOnImageAvailableListener(this::onImageAvailable, captureHandler);
            imageReader = reader;
            imageSurface = reader.getSurface();
            resourceImageReader = true;
            resourceSurface = true;
            // A rotation/app-size callback may have arrived while paused; sync the existing VirtualDisplay
            // (never a second createVirtualDisplay) before attaching the new ImageReader surface.
            virtualDisplay.resize(captureWidth, captureHeight, densityDpi);
            virtualDisplay.setSurface(imageSurface);
            rateLimiter = new CaptureRate.Limiter(targetFps);
            latestFrame = null;
            actualFps = 0f;
            state = STATE_CAPTURING;
            ScreenCaptureStore.setLastState(this, STATE_CAPTURING, null, null);
            updateNotification();
        } catch (Throwable t) {
            failSession("resume_failed", "无法继续屏幕捕获：" + messageOf(t), true);
        }
    }

    private void applyTargetFps(float fps) {
        targetFps = CaptureRate.clampTargetFps(fps);
        if (rateLimiter != null) rateLimiter.setTargetFps(targetFps);
        ScreenCaptureStore.setTargetFps(this, targetFps);
    }

    private void releaseImageReader() {
        ImageReader reader = imageReader;
        imageReader = null;
        if (reader != null) {
            try {
                reader.setOnImageAvailableListener(null, null);
                reader.close();
            } catch (Exception ignored) {
            }
        }
        Surface surface = imageSurface;
        imageSurface = null;
        if (surface != null) {
            try {
                surface.release();
            } catch (Exception ignored) {
            }
        }
        resourceImageReader = false;
        resourceSurface = false;
    }

    private void updateCaptureSize(int width, int height) {
        if (width <= 0 || height <= 0) return;
        DisplayInfo info = readDisplayInfo();
        captureWidth = width;
        captureHeight = height;
        captureRotation = info.rotation;
        latestFrame = null;
    }

    private void handleContentResize(int width, int height) {
        if (width <= 0 || height <= 0) return;
        if (width == captureWidth && height == captureHeight) {
            captureRotation = displayRotation();
            return;
        }
        updateCaptureSize(width, height);
        if (STATE_PAUSED.equals(state) || imageReader == null || virtualDisplay == null) return;
        resizeCaptureSurface(width, height);
    }

    /**
     * Android 14+: VirtualDisplay#resize + a new ImageReader Surface；绝不再次 createVirtualDisplay。
     * 也用于 API <34 的显示旋转（由 DisplayListener 触发）。
     */
    private void resizeCaptureSurface(int width, int height) {
        if (width <= 0 || height <= 0 || virtualDisplay == null) return;
        ImageReader oldReader = imageReader;
        Surface oldSurface = imageSurface;
        ImageReader next = null;
        Surface nextSurface = null;
        try {
            next = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
            next.setOnImageAvailableListener(this::onImageAvailable, captureHandler);
            nextSurface = next.getSurface();
            virtualDisplay.resize(width, height, densityDpi);
            virtualDisplay.setSurface(nextSurface);
            imageReader = next;
            imageSurface = nextSurface;
            resourceImageReader = true;
            resourceSurface = true;
            if (oldReader != null) {
                try {
                    oldReader.setOnImageAvailableListener(null, null);
                    oldReader.close();
                } catch (Exception ignored) {
                }
            }
            if (oldSurface != null) {
                try {
                    oldSurface.release();
                } catch (Exception ignored) {
                }
            }
            latestFrame = null;
        } catch (Throwable t) {
            if (next != null) {
                try {
                    next.setOnImageAvailableListener(null, null);
                    next.close();
                } catch (Exception ignored) {
                }
            }
            if (nextSurface != null) {
                try {
                    nextSurface.release();
                } catch (Exception ignored) {
                }
            }
            failSession("resize_failed", "无法适应新的捕获尺寸：" + messageOf(t), true);
        }
    }

    private void handleVisibilityChanged(boolean visible) {
        contentVisible = visible;
        if (!visible) {
            latestFrame = null;
            actualFps = 0f;
        }
    }

    private void onImageAvailable(ImageReader reader) {
        if (reader != imageReader) return;
        Image image = null;
        Bitmap bitmap = null;
        try {
            image = reader.acquireLatestImage();
            if (image == null) return;
            if (!STATE_CAPTURING.equals(state) || !contentVisible) return;
            long now = SystemClock.elapsedRealtimeNanos();
            if (!rateLimiter.tryAccept(now)) {
                droppedFrames++;
                actualFps = rateLimiter.actualFps();
                return;
            }
            int w = image.getWidth();
            int h = image.getHeight();
            bitmap = imageToBitmap(image);
            if (bitmap == null) throw new IllegalStateException("图像转换失败");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)) {
                throw new IllegalStateException("JPEG 编码失败");
            }
            long ts = System.currentTimeMillis();
            frameNumber++;
            lastFrameAt = ts;
            actualFps = rateLimiter.actualFps();
            latestFrame = new FrameData(out.toByteArray(), w, h, ts, frameNumber, captureRotation, sessionId);
        } catch (Throwable t) {
            lastError = "读取画面失败：" + messageOf(t);
            Log.w(TAG, "读取画面失败", t);
        } finally {
            if (image != null) {
                try {
                    image.close();
                } catch (Exception ignored) {
                }
            }
            if (bitmap != null) bitmap.recycle();
        }
    }

    private Bitmap imageToBitmap(Image image) {
        int width = image.getWidth();
        int height = image.getHeight();
        Image.Plane plane = image.getPlanes()[0];
        ByteBuffer buffer = plane.getBuffer();
        int rowStride = plane.getRowStride();
        int pixelStride = plane.getPixelStride();
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        if (pixelStride == 4 && rowStride == width * 4) {
            buffer.rewind();
            bitmap.copyPixelsFromBuffer(buffer);
            return bitmap;
        }
        byte[] row = new byte[width * 4];
        ByteBuffer packed = ByteBuffer.allocate(width * height * 4);
        buffer.rewind();
        for (int y = 0; y < height; y++) {
            int rowStart = y * rowStride;
            if (pixelStride == 4) {
                buffer.position(rowStart);
                buffer.get(row, 0, width * 4);
            } else {
                for (int x = 0; x < width; x++) {
                    int p = rowStart + x * pixelStride;
                    row[x * 4] = buffer.get(p);
                    row[x * 4 + 1] = buffer.get(p + 1);
                    row[x * 4 + 2] = buffer.get(p + 2);
                    row[x * 4 + 3] = buffer.get(p + 3);
                }
            }
            packed.put(row, 0, width * 4);
        }
        packed.rewind();
        bitmap.copyPixelsFromBuffer(packed);
        return bitmap;
    }

    private void registerDisplayListener() {
        if (displayListenerRegistered || displayManager == null) return;
        displayListener = new DisplayManager.DisplayListener() {
            @Override
            public void onDisplayAdded(int displayId) {
            }

            @Override
            public void onDisplayRemoved(int displayId) {
            }

            @Override
            public void onDisplayChanged(int displayId) {
                if (displayId != Display.DEFAULT_DISPLAY) return;
                captureRotation = displayRotation();
                if (Build.VERSION.SDK_INT < 34 && isActiveState()) {
                    DisplayInfo info = readDisplayInfo();
                    if (info.width != captureWidth || info.height != captureHeight) {
                        updateCaptureSize(info.width, info.height);
                        if (!STATE_PAUSED.equals(state) && virtualDisplay != null) {
                            resizeCaptureSurface(info.width, info.height);
                        }
                    }
                }
            }
        };
        displayManager.registerDisplayListener(displayListener, captureHandler);
        displayListenerRegistered = true;
    }

    private void unregisterDisplayListener() {
        if (displayManager != null && displayListener != null && displayListenerRegistered) {
            try {
                displayManager.unregisterDisplayListener(displayListener);
            } catch (Exception ignored) {
            }
        }
        displayListener = null;
        displayListenerRegistered = false;
    }

    private void registerScreenOffReceiver() {
        if (receiverRegistered) return;
        screenOffReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent != null && Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) {
                    // The system also calls MediaProjection.Callback.onStop() on lock; this makes it explicit.
                    post(() -> {
                        if (isActiveState()) releaseSession(STATE_STOPPED, "screen_off", null, true);
                    });
                }
            }
        };
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        try {
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOffReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(screenOffReceiver, filter);
            receiverRegistered = true;
        } catch (Exception e) {
            Log.w(TAG, "无法监听锁屏", e);
        }
    }

    private void unregisterScreenOffReceiver() {
        if (screenOffReceiver != null && receiverRegistered) {
            try {
                unregisterReceiver(screenOffReceiver);
            } catch (Exception ignored) {
            }
        }
        screenOffReceiver = null;
        receiverRegistered = false;
    }

    private boolean isScreenLocked() {
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            return (km != null && km.isDeviceLocked()) || (pm != null && !pm.isInteractive());
        } catch (Exception e) {
            return false;
        }
    }

    private DisplayInfo readDisplayInfo() {
        DisplayInfo info = new DisplayInfo();
        int width = 0;
        int height = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
                if (wm != null) {
                    WindowMetrics metrics = wm.getMaximumWindowMetrics();
                    Rect bounds = metrics.getBounds();
                    width = bounds.width();
                    height = bounds.height();
                }
            } catch (Exception ignored) {
                // Fall through to the real display metrics below.
            }
        }
        if (width <= 0 || height <= 0) {
            Display display = displayManager == null ? null : displayManager.getDisplay(Display.DEFAULT_DISPLAY);
            if (display != null) {
                DisplayMetrics dm = new DisplayMetrics();
                display.getRealMetrics(dm);
                width = dm.widthPixels;
                height = dm.heightPixels;
            }
        }
        info.width = Math.max(1, width);
        info.height = Math.max(1, height);
        info.rotation = displayRotation();
        return info;
    }

    private int displayRotation() {
        try {
            Display display = displayManager == null ? null : displayManager.getDisplay(Display.DEFAULT_DISPLAY);
            if (display == null) return 0;
            switch (display.getRotation()) {
                case Surface.ROTATION_90:
                    return 90;
                case Surface.ROTATION_180:
                    return 180;
                case Surface.ROTATION_270:
                    return 270;
                default:
                    return 0;
            }
        } catch (Exception e) {
            return 0;
        }
    }

    private ScreenCaptureStatusData statusData() {
        ScreenCaptureStatusData d = new ScreenCaptureStatusData();
        d.supported = true;
        d.state = state;
        boolean active = STATE_STARTING.equals(state) || STATE_CAPTURING.equals(state) || STATE_PAUSED.equals(state);
        d.active = active;
        d.capturing = STATE_CAPTURING.equals(state);
        d.paused = STATE_PAUSED.equals(state);
        d.awaitingConsent = false;
        d.width = active && captureWidth > 0 ? captureWidth : null;
        d.height = active && captureHeight > 0 ? captureHeight : null;
        d.rotation = active ? captureRotation : 0;
        d.frameNumber = active ? frameNumber : 0;
        d.targetFps = rateLimiter == null ? targetFps : rateLimiter.getTargetFps();
        d.actualFps = STATE_CAPTURING.equals(state) ? actualFps : 0f;
        d.sessionId = active ? sessionId : null;
        d.lastFrameAt = active && lastFrameAt > 0 ? lastFrameAt : null;
        d.lastError = lastError;
        d.reason = lastReason;
        d.contentVisible = active && contentVisible;
        d.hasLatestFrame = latestFrame != null;
        d.mediaProjection = resourceProjection;
        d.virtualDisplay = resourceVirtualDisplay;
        d.imageReader = resourceImageReader;
        d.surface = resourceSurface;
        d.appSharing = Build.VERSION.SDK_INT >= 34;
        d.message = null;
        return d;
    }

    String statusJson() {
        return statusData().toJson();
    }

    String latestFrameJson() {
        FrameData frame = latestFrame;
        if (frame == null) return null;
        try {
            JSONObject o = new JSONObject();
            o.put("source", "live");
            o.put("image", "data:image/jpeg;base64," + Base64.encodeToString(frame.jpeg, Base64.NO_WRAP));
            o.put("width", frame.width);
            o.put("height", frame.height);
            o.put("timestamp", frame.timestamp);
            o.put("frameNumber", frame.frameNumber);
            o.put("rotation", frame.rotation);
            if (frame.sessionId != null) o.put("sessionId", frame.sessionId);
            return o.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private void releaseSession(String finalState, String reason, String error, boolean stopService) {
        // Idempotent: a second stop (e.g. MediaProjection.Callback after our own stop) must not overwrite
        // a more specific state/reason or keep resources alive.
        boolean hadResources = isActiveState() || sessionStarting || hasSessionResources();
        if (!hadResources) {
            if (stopService) stopSelf();
            return;
        }
        unregisterDisplayListener();
        unregisterScreenOffReceiver();
        latestFrame = null;
        actualFps = 0f;
        contentVisible = false;
        sessionStarting = false;

        try {
            if (virtualDisplay != null) virtualDisplay.setSurface(null);
        } catch (Exception ignored) {
        }
        releaseImageReader();
        if (virtualDisplay != null) {
            try {
                virtualDisplay.release();
            } catch (Exception ignored) {
            }
        }
        virtualDisplay = null;
        resourceVirtualDisplay = false;

        if (mediaProjection != null) {
            if (projectionCallback != null) {
                try {
                    mediaProjection.unregisterCallback(projectionCallback);
                } catch (Exception ignored) {
                }
            }
            try {
                mediaProjection.stop();
            } catch (Exception ignored) {
            }
        }
        mediaProjection = null;
        projectionCallback = null;
        resourceProjection = false;
        resourceImageReader = false;
        resourceSurface = false;

        state = finalState;
        lastReason = reason;
        lastError = error;
        ScreenCaptureStore.setLastState(this, finalState, reason, error);
        if (stopService) stopSelf();
    }

    private static String messageOf(Throwable e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }
}
