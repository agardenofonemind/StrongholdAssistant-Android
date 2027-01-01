// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

/**
 * 第三阶段 3A 纯逻辑自测（无 Android 依赖）。断言悬浮窗夹边、边缘吸附、旋转后的相对位置和面板边界。
 * 运行：tools/test-overlay-geometry.sh
 */
final class OverlayGeometrySelfTest {
    private static int checks;

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }

    private static void inside(OverlayGeometry.Bounds safe, int x, int y, int w, int h, int margin) {
        check(x >= safe.left + margin, "x 超过安全区左边界");
        check(y >= safe.top + margin, "y 超过安全区上边界");
        check(x + w <= safe.right - margin, "x 超过安全区右边界");
        check(y + h <= safe.bottom - margin, "y 超过安全区下边界");
    }

    public static void main(String[] args) {
        OverlayGeometry.Bounds portrait = new OverlayGeometry.Bounds(0, 80, 1080, 2400);
        OverlayGeometry.Bounds landscape = new OverlayGeometry.Bounds(80, 0, 2400, 1080);
        int margin = 24;
        int size = 140;

        check(OverlayGeometry.clamp(5, 10, 20) == 10, "低值应夹到 min");
        check(OverlayGeometry.clamp(25, 10, 20) == 20, "高值应夹到 max");
        check(OverlayGeometry.clamp(15, 10, 20) == 15, "区间内保持");
        check(OverlayGeometry.clamp(15, 20, 10) == 20, "反向区间回落 min");

        // 松手吸附最近边缘：中线在左半屏 -> 左，右半屏 -> 右。
        check(!OverlayGeometry.nearestRight(portrait, size, 0), "屏幕左半部应吸附左边");
        check(OverlayGeometry.nearestRight(portrait, size, 900), "屏幕右半部应吸附右边");
        check(OverlayGeometry.edgeX(portrait, size, false, margin) == portrait.left + margin, "左吸附 x");
        check(OverlayGeometry.edgeX(portrait, size, true, margin) == portrait.right - margin - size, "右吸附 x");

        // 浮标拖动夹边和相对高度。
        check(OverlayGeometry.clampX(portrait, size, -500, margin) == margin, "拖动 x 夹左边");
        check(OverlayGeometry.clampX(portrait, size, 5000, margin) == portrait.right - margin - size, "拖动 x 夹右边");
        check(OverlayGeometry.clampY(portrait, size, -500, margin) == portrait.top + margin, "拖动 y 夹上边");
        check(OverlayGeometry.clampY(portrait, size, 5000, margin) == portrait.bottom - margin - size, "拖动 y 夹下边");
        int midY = OverlayGeometry.yForFraction(portrait, size, 0.5f, margin);
        check(Math.abs(OverlayGeometry.fractionY(portrait, size, midY, margin) - 0.5f) < 0.001f, "yFraction 可逆");
        check(OverlayGeometry.yForFraction(portrait, size, 0f, margin) == portrait.top + margin, "yFraction=0 顶");
        check(OverlayGeometry.yForFraction(portrait, size, 1f, margin) == portrait.bottom - margin - size, "yFraction=1 底");

        // 横竖屏切换：同一相对位置/边缘重新映射，仍不越界。
        int landscapeX = OverlayGeometry.edgeX(landscape, size, true, margin);
        int landscapeY = OverlayGeometry.yForFraction(landscape, size, 0.5f, margin);
        inside(landscape, landscapeX, landscapeY, size, size, margin);
        check(landscapeX == landscape.right - margin - size, "横屏右边缘重新计算");

        // 刘海/安全区：left=80 的横屏里，左侧浮标不能进入刘海区域。
        check(OverlayGeometry.edgeX(landscape, size, false, margin) == landscape.left + margin, "刘海安全区左边距");

        // 面板高度可能超过浮标高度；以浮标位置为锚点，再按面板高度夹住。
        int panelW = 720;
        int panelH = 900;
        int anchorY = OverlayGeometry.yForFraction(portrait, size, 1f, margin);
        int panelY = OverlayGeometry.panelY(portrait, panelH, anchorY, margin);
        check(panelY + panelH <= portrait.bottom - margin, "面板不能超出底部");
        inside(portrait, OverlayGeometry.edgeX(portrait, panelW, true, margin), panelY, panelW, panelH, margin);

        // 可用高度很矮时也不能返回负数或越界位置。
        OverlayGeometry.Bounds tiny = new OverlayGeometry.Bounds(0, 50, 300, 130);
        check(OverlayGeometry.yForFraction(tiny, 200, 1f, 4) == 54, "极矮安全区返回可用顶部");
        check(OverlayGeometry.fractionY(tiny, 200, 100, 4) >= 0f, "极矮安全区相对位置不为负");

        System.out.println("OverlayGeometrySelfTest: " + checks + " checks passed");
    }
}
