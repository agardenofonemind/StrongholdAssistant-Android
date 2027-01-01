// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

/**
 * 第三阶段 3A 的纯位置计算，不依赖 Android 类，便于在主机上做单元自测。
 * 坐标都使用系统屏幕坐标；safe 是去掉状态栏、导航栏和刘海后的可用区域。
 */
final class OverlayGeometry {
    private OverlayGeometry() {}

    static final class Bounds {
        final int left;
        final int top;
        final int right;
        final int bottom;

        Bounds(int left, int top, int right, int bottom) {
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
        }

        int width() {
            return Math.max(0, right - left);
        }

        int height() {
            return Math.max(0, bottom - top);
        }
    }

    static float clamp01(float v) {
        if (v <= 0f) return 0f;
        if (v >= 1f) return 1f;
        return v;
    }

    static int clamp(int value, int min, int max) {
        if (max < min) return min;
        if (value < min) return min;
        if (value > max) return max;
        return value;
    }

    /** 浮标松手时以其中线判断更靠近左还是右边缘。 */
    static boolean nearestRight(Bounds safe, int width, int x) {
        return x + width / 2f >= (safe.left + safe.right) / 2f;
    }

    /** 把窗口放在安全区的左/右边缘，并夹在屏幕内。 */
    static int edgeX(Bounds safe, int width, boolean right, int margin) {
        int left = safe.left + margin;
        int rightX = safe.right - margin - width;
        return clamp(right ? rightX : left, safe.left, Math.max(safe.left, safe.right - width));
    }

    /** 把浮标顶边 y 夹在安全区内。 */
    static int clampY(Bounds safe, int height, int y, int margin) {
        return clamp(y, safe.top + margin, safe.bottom - margin - height);
    }

    /** 拖动时夹住手指移动后的窗口位置。 */
    static int clampX(Bounds safe, int width, int x, int margin) {
        return clamp(x, safe.left + margin, safe.right - margin - width);
    }

    /** yFraction 表示浮标在可用高度内的相对位置，旋转后按新高度重新映射。 */
    static int yForFraction(Bounds safe, int height, float fraction, int margin) {
        int min = safe.top + margin;
        int max = safe.bottom - margin - height;
        if (max < min) return min;
        return min + Math.round(clamp01(fraction) * (max - min));
    }

    static float fractionY(Bounds safe, int height, int y, int margin) {
        int min = safe.top + margin;
        int max = safe.bottom - margin - height;
        if (max <= min) return 0f;
        return clamp01((y - min) / (float) (max - min));
    }

    /** 紧凑/展开面板贴在与浮标相同的边缘；竖直方向以浮标位置为基准，再按面板高度夹住。 */
    static int panelY(Bounds safe, int panelHeight, int anchorY, int margin) {
        return clamp(anchorY, safe.top + margin, safe.bottom - margin - panelHeight);
    }
}
