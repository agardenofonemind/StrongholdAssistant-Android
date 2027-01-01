// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
package com.lbeilc.stronghold.android;

import android.content.Context;
import android.content.Intent;
import android.os.Build;

/**
 * 3B 控制/状态入口。授权由 MainActivity 打开系统对话框；开始、暂停、继续、停止都由用户动作触发。
 * 这里不缓存 resultData / MediaProjection token，也不在后台自动重启捕获。
 */
final class ScreenCaptureManager {
    private static volatile boolean awaitingConsent;

    private ScreenCaptureManager() {}

    static boolean isAwaitingConsent() {
        return awaitingConsent;
    }

    static void setAwaitingConsent(boolean waiting) {
        awaitingConsent = waiting;
    }

    /** 用本次系统授权结果启动前台捕获服务；结果 Intent 只传给服务一次，绝不保存复用。 */
    static void startCapture(Context c, int resultCode, Intent data) {
        if (data == null) throw new IllegalArgumentException("缺少屏幕捕获授权结果");
        if (ScreenCaptureService.isRunning()) throw new IllegalStateException("已有屏幕捕获会话");
        awaitingConsent = false;
        ScreenCaptureStore.setLastState(c, "starting", null, null);
        Intent intent = new Intent(c, ScreenCaptureService.class);
        intent.putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, resultCode);
        intent.putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, data);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(intent);
            else c.startService(intent);
        } catch (RuntimeException e) {
            ScreenCaptureStore.setLastState(c, "error", "start_service_failed", "无法启动屏幕捕获服务：" + e.getMessage());
            throw e;
        }
    }

    static void recordConsentDenied(Context c) {
        awaitingConsent = false;
        ScreenCaptureStore.setLastState(c, "denied", "consent_denied", "未授予屏幕捕获权限（拒绝或取消）。");
    }

    static void pause() {
        ScreenCaptureService.requestPause();
    }

    static void resume() {
        ScreenCaptureService.requestResume();
    }

    static void stop(Context c) {
        if (ScreenCaptureService.isRunning()) {
            ScreenCaptureService.requestStop();
        } else {
            ScreenCaptureStore.setLastState(c, "stopped", "user_stop", null);
        }
    }

    static void setTargetFps(Context c, float fps) {
        float value = CaptureRate.clampTargetFps(fps);
        ScreenCaptureStore.setTargetFps(c, value);
        ScreenCaptureService.requestTargetFps(value);
    }

    static String latestFrameJson() {
        ScreenCaptureService svc = ScreenCaptureService.current();
        return svc == null ? null : svc.latestFrameJson();
    }

    static String statusJson(Context c) {
        ScreenCaptureService svc = ScreenCaptureService.current();
        if (svc != null) return svc.statusJson();

        ScreenCaptureStatusData d = new ScreenCaptureStatusData();
        d.appSharing = Build.VERSION.SDK_INT >= 34;
        d.targetFps = ScreenCaptureStore.getTargetFps(c);
        d.supported = true;
        d.active = false;
        d.capturing = false;
        d.paused = false;
        d.resourcesAllFalse();

        if (awaitingConsent) {
            d.state = "awaiting_consent";
            d.awaitingConsent = true;
            d.message = "等待系统屏幕捕获授权；拒绝或取消后不会启动。";
            return d.toJson();
        }

        String last = ScreenCaptureStore.getLastState(c);
        String reason = ScreenCaptureStore.getLastReason(c);
        String error = ScreenCaptureStore.getLastError(c);
        if ("capturing".equals(last) || "paused".equals(last)) {
            d.state = "stopped";
            d.reason = "service_terminated";
            d.lastError = "屏幕捕获服务已终止；请重新开始并授权。";
        } else if ("starting".equals(last)) {
            d.state = "stopped";
            d.reason = "start_interrupted";
            d.lastError = "屏幕捕获启动被中断；请重新开始并授权。";
        } else {
            d.state = last == null ? "idle" : last;
            d.reason = reason;
            d.lastError = error;
        }
        if ("denied".equals(d.state)) d.awaitingConsent = false;
        d.message = "denied".equals(d.state) ? "未授予屏幕捕获权限（拒绝或取消）。" : null;
        return d.toJson();
    }
}
