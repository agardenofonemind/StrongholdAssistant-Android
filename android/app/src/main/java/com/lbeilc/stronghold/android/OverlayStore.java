// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

import android.content.Context;
import android.content.SharedPreferences;

/** 悬浮窗的轻量本机持久化：只保存开关、快照缓存、位置和外观，不保存游戏数据库。 */
final class OverlayStore {
    private static final String PREFS = "sa_overlay";
    private static final String K_ENABLED = "enabled";
    private static final String K_SNAPSHOT = "snapshot";
    private static final String K_RIGHT = "edge_right";
    private static final String K_Y = "y_fraction";
    private static final String K_ALPHA = "alpha";
    private static final String K_SCALE = "scale";
    private static final String K_MODE = "mode";
    private static final int MAX_SNAPSHOT = 64 * 1024;

    private OverlayStore() {}

    private static SharedPreferences p(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean isEnabled(Context c) {
        return p(c).getBoolean(K_ENABLED, false);
    }

    static void setEnabled(Context c, boolean enabled) {
        p(c).edit().putBoolean(K_ENABLED, enabled).apply();
    }

    static String getSnapshot(Context c) {
        return p(c).getString(K_SNAPSHOT, "");
    }

    static boolean hasSnapshot(Context c) {
        return !getSnapshot(c).isEmpty();
    }

    static void setSnapshot(Context c, String json) {
        if (json == null || json.length() > MAX_SNAPSHOT) return;
        p(c).edit().putString(K_SNAPSHOT, json).apply();
    }

    static boolean isRightEdge(Context c) {
        return p(c).getBoolean(K_RIGHT, true);
    }

    static void setRightEdge(Context c, boolean right) {
        p(c).edit().putBoolean(K_RIGHT, right).apply();
    }

    static float getYFraction(Context c) {
        return clamp(p(c).getFloat(K_Y, 0.35f), 0f, 1f);
    }

    static void setYFraction(Context c, float value) {
        p(c).edit().putFloat(K_Y, clamp(value, 0f, 1f)).apply();
    }

    static float getAlpha(Context c) {
        return clamp(p(c).getFloat(K_ALPHA, 0.94f), 0.55f, 1f);
    }

    static void setAlpha(Context c, float value) {
        p(c).edit().putFloat(K_ALPHA, clamp(value, 0.55f, 1f)).apply();
    }

    static float getScale(Context c) {
        return clamp(p(c).getFloat(K_SCALE, 1f), 0.8f, 1.3f);
    }

    static void setScale(Context c, float value) {
        p(c).edit().putFloat(K_SCALE, clamp(value, 0.8f, 1.3f)).apply();
    }

    /** 0 收起、1 简洁、2 展开；进程重建后恢复用户最后停留的状态。 */
    static int getMode(Context c) {
        int v = p(c).getInt(K_MODE, 0);
        return v < 0 || v > 2 ? 0 : v;
    }

    static void setMode(Context c, int mode) {
        p(c).edit().putInt(K_MODE, mode < 0 || mode > 2 ? 0 : mode).apply();
    }

    private static float clamp(float value, float min, float max) {
        return Math.max(min, Math.min(max, value));
    }
}
