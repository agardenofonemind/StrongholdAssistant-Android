// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
package com.lbeilc.stronghold.android;

/** 3B 纯逻辑自测：FPS 夹取、1 FPS 限速、5 FPS 上限和实际频率。运行：tools/test-capture-rate.sh */
final class CaptureRateSelfTest {
    private static int checks;

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        check(CaptureRate.clampTargetFps(0.2f) == 1f, "低于 1 FPS 应夹到 1");
        check(CaptureRate.clampTargetFps(9f) == 5f, "高于 5 FPS 应夹到 5");
        check(CaptureRate.clampTargetFps(Float.NaN) == 1f, "NaN 应回默认 1");
        check(CaptureRate.intervalNanos(1f) == 1_000_000_000L, "1 FPS 间隔 1 秒");
        check(CaptureRate.intervalNanos(5f) == 200_000_000L, "5 FPS 间隔 200ms");

        CaptureRate.Limiter one = new CaptureRate.Limiter(1f);
        check(one.getTargetFps() == 1f, "默认目标");
        check(one.tryAccept(0L), "首帧应接受");
        check(!one.tryAccept(500_000_000L), "半秒内应限速");
        check(one.tryAccept(1_000_000_000L), "1 秒应接受");
        check(one.tryAccept(2_000_000_000L), "2 秒应接受");
        check(one.tryAccept(3_000_000_000L), "3 秒应接受");
        check(Math.abs(one.actualFps() - 1f) < 0.01f, "实际应为 1 FPS，实际=" + one.actualFps());
        check(!one.tryAccept(3_500_000_000L), "3.5 秒仍应限速");

        CaptureRate.Limiter five = new CaptureRate.Limiter(5f);
        check(five.tryAccept(0L), "5 FPS 首帧");
        check(!five.tryAccept(100_000_000L), "5 FPS 100ms 应限速");
        check(five.tryAccept(200_000_000L), "5 FPS 200ms 应接受");
        check(five.tryAccept(400_000_000L), "5 FPS 400ms 应接受");
        check(five.tryAccept(600_000_000L), "5 FPS 600ms 应接受");
        check(Math.abs(five.actualFps() - 5f) < 0.1f, "实际应约 5 FPS，实际=" + five.actualFps());

        CaptureRate.Limiter none = new CaptureRate.Limiter(2f);
        check(none.actualFps() == 0f, "没有两帧时不得报 FPS");
        check(none.tryAccept(1_000_000_000L), "首帧");
        check(none.actualFps() == 0f, "一帧时仍不得报 FPS");
        check(none.tryAccept(1_500_000_000L), "2 FPS 500ms");
        check(Math.abs(none.actualFps() - 2f) < 0.01f, "2 FPS 实际");

        System.out.println("CaptureRateSelfTest: " + checks + " checks passed");
    }
}
