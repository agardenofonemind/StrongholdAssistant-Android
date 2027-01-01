// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;

import org.json.JSONObject;

/** 悬浮窗开关与状态查询。权限申请本身由 MainActivity 打开系统设置页。 */
final class OverlayManager {
    private OverlayManager() {}

    static boolean canDraw(Context c) {
        return Settings.canDrawOverlays(c);
    }

    /** 在已有权限时启动前台服务；没有权限则什么也不做。 */
    static void start(Context c) {
        if (!canDraw(c)) return;
        OverlayStore.setEnabled(c, true);
        if (OverlayService.isRunning()) return;
        Intent intent = new Intent(c, OverlayService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(intent);
            else c.startService(intent);
        } catch (RuntimeException e) {
            OverlayStore.setEnabled(c, false);
            throw e;
        }
    }

    static void stop(Context c) {
        OverlayStore.setEnabled(c, false);
        OverlayService.stop(c);
    }

    static String statusJson(Context c, boolean permissionRequested) {
        try {
            boolean canDraw = canDraw(c);
            boolean enabled = OverlayStore.isEnabled(c);
            boolean running = OverlayService.isRunning();
            JSONObject o = new JSONObject();
            o.put("supported", true);
            o.put("canDrawOverlays", canDraw);
            o.put("enabled", enabled);
            o.put("running", running);
            o.put("snapshotAvailable", OverlayStore.hasSnapshot(c));
            o.put("hostConnected", OverlayBridge.isAttached());
            o.put("permissionRequested", permissionRequested);
            String message;
            if (permissionRequested) message = "已打开系统授权页；授权后返回助手会自动开启悬浮窗。";
            else if (!canDraw) message = "需要悬浮窗权限；未授权时不会显示悬浮窗。";
            else if (enabled && running) message = "悬浮窗已开启；切到游戏后显示，回到助手时暂时隐藏。";
            else if (enabled) message = "悬浮窗已开启；服务正在启动或等待恢复。";
            else message = "悬浮窗未开启。";
            o.put("message", message);
            return o.toString();
        } catch (Exception e) {
            return "{\"supported\":false,\"canDrawOverlays\":false,\"enabled\":false,\"running\":false,\"snapshotAvailable\":false,\"message\":\"无法读取悬浮窗状态\"}";
        }
    }
}
