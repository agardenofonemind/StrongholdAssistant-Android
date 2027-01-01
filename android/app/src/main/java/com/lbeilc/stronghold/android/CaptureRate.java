// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
package com.lbeilc.stronghold.android;

/**
 * 3B 的低频捕获限速与最近实际 FPS。纯 Java，不依赖 Android，便于主机自测。
 * 只用于限制处理帧（默认 1 FPS，可设 1–5 FPS），不影响 MediaProjection 的授权和生命周期。
 */
final class CaptureRate {
    static final float MIN_FPS = 1f;
    static final float MAX_FPS = 5f;
    static final float DEFAULT_FPS = 1f;

    private CaptureRate() {}

    static float clampTargetFps(float fps) {
        if (Float.isNaN(fps)) return DEFAULT_FPS;
        return Math.max(MIN_FPS, Math.min(MAX_FPS, fps));
    }

    static long intervalNanos(float fps) {
        return Math.round(1_000_000_000d / clampTargetFps(fps));
    }

    static final class Limiter {
        private final long[] stamps = new long[6];
        private int stampCount;
        private int nextStamp;
        private long lastAccepted;
        private boolean hasAccepted;
        private float targetFps = DEFAULT_FPS;

        Limiter(float fps) {
            setTargetFps(fps);
        }

        void setTargetFps(float fps) {
            targetFps = clampTargetFps(fps);
        }

        float getTargetFps() {
            return targetFps;
        }

        /** 返回 true 表示这一帧按目标频率应该处理；只处理最新帧，不排队。 */
        boolean tryAccept(long nowNanos) {
            long interval = intervalNanos(targetFps);
            if (hasAccepted && nowNanos >= lastAccepted && nowNanos - lastAccepted < interval) {
                return false;
            }
            lastAccepted = nowNanos;
            hasAccepted = true;
            stamps[nextStamp] = nowNanos;
            nextStamp = (nextStamp + 1) % stamps.length;
            if (stampCount < stamps.length) stampCount++;
            return true;
        }

        /** 最近几帧的平均实际频率；不足两帧返回 0，不能凭空报速度。 */
        float actualFps() {
            if (stampCount < 2) return 0f;
            int oldest = stampCount < stamps.length ? 0 : nextStamp;
            int newest = (nextStamp - 1 + stamps.length) % stamps.length;
            long span = stamps[newest] - stamps[oldest];
            if (span <= 0L) return 0f;
            return (stampCount - 1) * 1_000_000_000f / span;
        }
    }
}
