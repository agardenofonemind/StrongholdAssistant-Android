// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

import java.lang.ref.WeakReference;

/** 悬浮窗 Service → 当前 WebView 的窄接口。只转发“切换目标阵容”这类动作，不持有后台数据副本。 */
final class OverlayBridge {
    private static WeakReference<MainActivity> host;

    private OverlayBridge() {}

    static void attach(MainActivity activity) {
        host = new WeakReference<>(activity);
    }

    static void detach(MainActivity activity) {
        MainActivity current = host == null ? null : host.get();
        if (current == activity) host = null;
    }

    static boolean isAttached() {
        MainActivity a = host == null ? null : host.get();
        return a != null && !a.isFinishing() && !a.isDestroyed();
    }

    /** 返回 true 表示已交给 MainActivity（页面尚未加载时会先排队）。 */
    static boolean dispatch(String actionJson) {
        MainActivity a = host == null ? null : host.get();
        if (a == null || a.isFinishing() || a.isDestroyed()) return false;
        a.dispatchOverlayAction(actionJson);
        return true;
    }
}
