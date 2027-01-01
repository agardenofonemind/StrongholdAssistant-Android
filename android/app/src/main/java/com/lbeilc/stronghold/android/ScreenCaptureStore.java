// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
package com.lbeilc.stronghold.android;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * 3B 的小型持久化：目标 FPS 和最近状态/原因/错误。**不保存任何帧图像、路径或可恢复授权令牌。**
 * 帧只在 ScreenCaptureService 的内存里（最多一帧），服务停止即清空。
 */
final class ScreenCaptureStore {
    private static final String PREFS = "sa_screen_capture";
    private static final String K_FPS = "target_fps";
    private static final String K_STATE = "last_state";
    private static final String K_REASON = "last_reason";
    private static final String K_ERROR = "last_error";

    private ScreenCaptureStore() {}

    private static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static float getTargetFps(Context c) {
        return CaptureRate.clampTargetFps(p(c).getFloat(K_FPS, CaptureRate.DEFAULT_FPS));
    }

    static void setTargetFps(Context c, float fps) {
        p(c).edit().putFloat(K_FPS, CaptureRate.clampTargetFps(fps)).apply();
    }

    static String getLastState(Context c) {
        return p(c).getString(K_STATE, "idle");
    }

    static String getLastReason(Context c) {
        return p(c).getString(K_REASON, null);
    }

    static String getLastError(Context c) {
        return p(c).getString(K_ERROR, null);
    }

    static void setLastState(Context c, String state, String reason, String error) {
        SharedPreferences.Editor e = p(c).edit();
        if (state == null) e.remove(K_STATE); else e.putString(K_STATE, state);
        if (reason == null) e.remove(K_REASON); else e.putString(K_REASON, reason);
        if (error == null) e.remove(K_ERROR); else e.putString(K_ERROR, error);
        e.apply();
    }
}
