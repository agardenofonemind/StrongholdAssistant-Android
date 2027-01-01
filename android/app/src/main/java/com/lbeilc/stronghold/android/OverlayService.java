// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-27, stage 3A); see PORTING.md.
package com.lbeilc.stronghold.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Display;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.text.SimpleDateFormat;

/**
 * 第三阶段 3A：Android 原生悬浮窗。
 *
 * 它只显示 JS 侧 OverlaySync 发来的小型只读快照，不加载 WebView/前端/图鉴；
 * 目标切换动作通过 OverlayBridge 回传给现有 App，由 App 唯一的 session/阵容状态完成。
 * 使用前台服务承载窗口（Android 8+ 需要），不设置 START_STICKY，不监听开机广播，也不保活。
 */
public class OverlayService extends Service {
    static final String ACTION_STOP = "com.lbeilc.stronghold.android.action.STOP_OVERLAY";
    private static final String CHANNEL_ID = "stronghold_overlay";
    private static final int NOTIFICATION_ID = 3203;
    private static final int MODE_COLLAPSED = 0;
    private static final int MODE_COMPACT = 1;
    private static final int MODE_EXPANDED = 2;
    private static final int CHECK_INTERVAL_MS = 2000;

    private static final int COLOR_MINT = 0xFF22E3B2;
    private static final int COLOR_TEXT = 0xFFECEDEE;
    private static final int COLOR_MUTED = 0xFF9AA4AD;
    private static final int COLOR_PANEL = 0xF2111417;
    private static final int COLOR_BUBBLE = 0xF2181C20;
    private static final int COLOR_ROW = 0xFF171B1F;
    private static final int COLOR_LINE = 0xFF2E353B;
    private static final int COLOR_DANGER = 0xFFFF6B6B;

    private static volatile OverlayService instance;
    private static volatile boolean hostForeground;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private WindowManager windowManager;
    private View root;
    private WindowManager.LayoutParams layoutParams;
    private OverlaySnapshot snapshot = new OverlaySnapshot();
    private int mode = MODE_COLLAPSED;
    private float scale = 1f;
    private float alpha = 0.94f;
    private boolean rightEdge = true;
    private float yFraction = 0.35f;
    private boolean foregroundStarted;
    private boolean destroyed;

    private final Runnable permissionCheck = new Runnable() {
        @Override
        public void run() {
            if (destroyed) return;
            if (!OverlayManager.canDraw(OverlayService.this)) {
                OverlayStore.setEnabled(OverlayService.this, false);
                removeWindow();
                stopSelf();
                return;
            }
            handler.postDelayed(this, CHECK_INTERVAL_MS);
        }
    };

    static boolean isRunning() {
        return instance != null;
    }

    /** 助手自己的 Activity 在前台时暂时隐藏，不停止前台服务；回到游戏/桌面后恢复显示。 */
    static void setHostForeground(boolean foreground) {
        hostForeground = foreground;
        OverlayService s = instance;
        if (s != null) s.handler.post(() -> s.applyVisibility());
    }

    /** 来自 MainActivity 桥接线程的快照；不在运行时不启动任何服务。 */
    static void updateSnapshot(String json) {
        OverlayService s = instance;
        if (s != null) s.handler.post(() -> s.onSnapshotJson(json));
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, OverlayService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
        mode = OverlayStore.getMode(this);
        scale = OverlayStore.getScale(this);
        alpha = OverlayStore.getAlpha(this);
        rightEdge = OverlayStore.isRightEdge(this);
        yFraction = OverlayStore.getYFraction(this);
        snapshot = OverlaySnapshot.parse(OverlayStore.getSnapshot(this));

        createNotificationChannel();
        if (!ensureForeground()) return;
        if (!OverlayManager.canDraw(this)) {
            OverlayStore.setEnabled(this, false);
            stopSelf();
            return;
        }
        handler.postDelayed(permissionCheck, CHECK_INTERVAL_MS);
        applyVisibility();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            OverlayStore.setEnabled(this, false);
            removeWindow();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!ensureForeground()) return START_NOT_STICKY;
        if (!OverlayManager.canDraw(this)) {
            OverlayStore.setEnabled(this, false);
            removeWindow();
            stopSelf();
            return START_NOT_STICKY;
        }
        handler.removeCallbacks(permissionCheck);
        handler.postDelayed(permissionCheck, CHECK_INTERVAL_MS);
        applyVisibility();
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        // 不对外暴露 binder；所有数据走 OverlayBridge/MainActivity 的窄接口。
        return null;
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // 横竖屏切换：按新的安全区和 yFraction 重新摆窗口；没有显示时下次显示再算。
        if (!destroyed && !hostForeground) rebuild();
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        handler.removeCallbacksAndMessages(null);
        removeWindow();
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
        }
        if (instance == this) instance = null;
        super.onDestroy();
    }

    private void applyVisibility() {
        if (destroyed) return;
        if (!OverlayManager.canDraw(this)) {
            OverlayStore.setEnabled(this, false);
            removeWindow();
            stopSelf();
            return;
        }
        if (hostForeground) {
            removeWindow();
            return;
        }
        if (root == null) rebuild();
    }

    private void onSnapshotJson(String json) {
        snapshot = OverlaySnapshot.parse(json);
        if (hostForeground) return;
        if (root == null) rebuild();
        else if (mode != MODE_COLLAPSED) rebuild();
        // 收起态只显示品牌浮标；数据在下次展开时直接读取这份最新 snapshot。
    }

    private void setMode(int next) {
        mode = next;
        OverlayStore.setMode(this, next);
        if (!hostForeground) rebuild();
    }

    private void changeAlpha(float delta) {
        alpha = clamp(alpha + delta, 0.55f, 1f);
        OverlayStore.setAlpha(this, alpha);
        if (!hostForeground) rebuild();
    }

    private void changeScale(float delta) {
        scale = clamp(scale + delta, 0.8f, 1.3f);
        OverlayStore.setScale(this, scale);
        if (!hostForeground) rebuild();
    }

    private void rebuild() {
        if (destroyed) return;
        if (!OverlayManager.canDraw(this)) {
            OverlayStore.setEnabled(this, false);
            removeWindow();
            stopSelf();
            return;
        }
        removeWindow();
        if (hostForeground) return;
        OverlayGeometry.Bounds safe = safeBounds();
        if (safe.width() <= 0 || safe.height() <= 0) return;
        int margin = px(8f);
        try {
            if (mode == MODE_COLLAPSED) {
                int size = bubbleSize();
                TextView bubble = buildBubble();
                int x = OverlayGeometry.edgeX(safe, size, rightEdge, margin);
                int y = OverlayGeometry.yForFraction(safe, size, yFraction, margin);
                bubble.setOnClickListener(v -> setMode(MODE_COMPACT));
                bubble.setOnTouchListener(new BubbleDrag(safe, size, margin));
                addWindow(bubble, newWindowParams(size, size, x, y));
                return;
            }
            Panel panel = buildPanel(safe, mode == MODE_EXPANDED);
            if (panel == null) return;
            int bubbleSize = bubbleSize();
            int anchorY = OverlayGeometry.yForFraction(safe, bubbleSize, yFraction, margin);
            int x = OverlayGeometry.edgeX(safe, panel.width, rightEdge, margin);
            int y = OverlayGeometry.panelY(safe, panel.height, anchorY, margin);
            addWindow(panel.view, newWindowParams(panel.width, panel.height, x, y));
        } catch (Throwable t) {
            // 权限在 addView 竞态中被撤销、或 OEM 拒绝窗口：不崩，清除开关并停止。
            OverlayStore.setEnabled(this, false);
            removeWindow();
            Toast.makeText(this, "无法显示悬浮窗，请检查悬浮窗权限", Toast.LENGTH_SHORT).show();
            stopSelf();
        }
    }

    private void addWindow(View view, WindowManager.LayoutParams params) {
        windowManager.addView(view, params);
        root = view;
        layoutParams = params;
    }

    private void removeWindow() {
        if (root != null && windowManager != null) {
            try {
                windowManager.removeViewImmediate(root);
            } catch (Exception ignored) {
            }
        }
        root = null;
        layoutParams = null;
    }

    private WindowManager.LayoutParams newWindowParams(int width, int height, int x, int y) {
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams p = new WindowManager.LayoutParams(
                width,
                height,
                type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        p.gravity = Gravity.TOP | Gravity.START;
        p.x = x;
        p.y = y;
        p.alpha = alpha;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            p.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_NEVER;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // 位置由 OverlayGeometry 按安全区手动夹住，避免系统二次平移窗口。
            p.setFitInsetsTypes(0);
        }
        return p;
    }

    private TextView buildBubble() {
        int size = bubbleSize();
        TextView bubble = new TextView(this);
        bubble.setText("雅");
        bubble.setTextColor(COLOR_MINT);
        bubble.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f * scale);
        bubble.setTypeface(Typeface.DEFAULT_BOLD);
        bubble.setGravity(Gravity.CENTER);
        bubble.setIncludeFontPadding(false);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(COLOR_BUBBLE);
        bg.setStroke(Math.max(1, px(1.5f)), 0xFF3AC9AC);
        bubble.setBackground(bg);
        bubble.setElevation(px(6f));
        bubble.setClickable(true);
        bubble.setFocusable(true);
        bubble.setContentDescription("高效雅雅悬浮窗：点击打开简洁视角，拖动移动");
        return bubble;
    }

    private int bubbleSize() {
        return Math.max(px(40f), px(54f));
    }

    /**
     * 收起浮标的拖动/点击。松手时按中线吸附最近边缘，把 edge 与 yFraction 持久化；
     * 旋转屏幕后 yFraction 会映射到新的可用高度，x 由边缘重新计算。
     */
    private final class BubbleDrag implements View.OnTouchListener {
        private final OverlayGeometry.Bounds safe;
        private final int size;
        private final int margin;
        private final int slop;
        private float downX;
        private float downY;
        private int startX;
        private int startY;
        private boolean moved;

        BubbleDrag(OverlayGeometry.Bounds safe, int size, int margin) {
            this.safe = safe;
            this.size = size;
            this.margin = margin;
            this.slop = ViewConfiguration.get(OverlayService.this).getScaledTouchSlop();
        }

        @Override
        public boolean onTouch(View v, MotionEvent event) {
            WindowManager.LayoutParams p = layoutParams;
            if (p == null) return false;
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX = event.getRawX();
                    downY = event.getRawY();
                    startX = p.x;
                    startY = p.y;
                    moved = false;
                    v.setPressed(true);
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    float dx = event.getRawX() - downX;
                    float dy = event.getRawY() - downY;
                    if (!moved && Math.hypot(dx, dy) > slop) moved = true;
                    if (moved) {
                        p.x = OverlayGeometry.clampX(safe, size, Math.round(startX + dx), margin);
                        p.y = OverlayGeometry.clampY(safe, size, Math.round(startY + dy), margin);
                        try {
                            windowManager.updateViewLayout(v, p);
                        } catch (Exception ignored) {
                        }
                    }
                    return true;
                }
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    v.setPressed(false);
                    if (!moved) {
                        if (event.getActionMasked() == MotionEvent.ACTION_UP) v.performClick();
                        return true;
                    }
                    rightEdge = OverlayGeometry.nearestRight(safe, size, p.x);
                    yFraction = OverlayGeometry.fractionY(safe, size, p.y, margin);
                    OverlayStore.setRightEdge(OverlayService.this, rightEdge);
                    OverlayStore.setYFraction(OverlayService.this, yFraction);
                    p.x = OverlayGeometry.edgeX(safe, size, rightEdge, margin);
                    p.y = OverlayGeometry.clampY(safe, size, p.y, margin);
                    try {
                        windowManager.updateViewLayout(v, p);
                    } catch (Exception ignored) {
                    }
                    return true;
                default:
                    return false;
            }
        }
    }

    private static final class Panel {
        final View view;
        final int width;
        final int height;

        Panel(View view, int width, int height) {
            this.view = view;
            this.width = width;
            this.height = height;
        }
    }

    private Panel buildPanel(OverlayGeometry.Bounds safe, boolean expanded) {
        int margin = px(8f);
        int width = Math.max(1, Math.min(px(expanded ? 360f : 300f), safe.width() - 2 * margin));
        int availableHeight = safe.height() - 2 * margin;
        if (availableHeight <= 0) return null;
        int maxHeight = Math.min(availableHeight, Math.max(px(120f), Math.round(safe.height() * (expanded ? 0.78f : 0.62f))));
        if (maxHeight <= 0) return null;

        MaxHeightScrollView scroll = new MaxHeightScrollView(this);
        scroll.setMaxHeight(maxHeight);
        scroll.setBackground(rounded(COLOR_PANEL, 18f, 1f, COLOR_LINE));
        scroll.setClipToOutline(true);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setFillViewport(false);

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(px(14f), px(11f), px(14f), px(13f));
        scroll.addView(content, new FrameLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        if (expanded) buildExpandedContent(content);
        else buildCompactContent(content);

        scroll.measure(
                View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(maxHeight, View.MeasureSpec.AT_MOST));
        int height = Math.max(1, Math.min(maxHeight, scroll.getMeasuredHeight()));
        return new Panel(scroll, width, height);
    }

    private void buildExpandedContent(LinearLayout content) {
        addHeader(content, true);
        boolean waiting = !snapshot.available || !snapshot.hasData;
        if (waiting) {
            addSection(content, "等待助手数据");
            addValue(content, "还没有收到本局的悬浮窗快照。", COLOR_MUTED);
            addNote(content, "回到助手同步目标、追踪和推荐后，这里会自动更新。");
        } else {
            addSection(content, "当前局势");
            addValue(content, economyText(), COLOR_TEXT);
            addValue(content, "实时识别：" + liveText(), COLOR_MUTED);
            if (snapshot.updatedAt > 0) {
                addNote(content, "上次同步 " + new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date(snapshot.updatedAt)));
            }

            addSection(content, "目标阵容");
            if (snapshot.target == null) {
                addValue(content, "尚未设为目标。", COLOR_MUTED);
            } else {
                addValue(content, targetLine(), COLOR_TEXT);
                addValue(content, "盟约：" + (snapshot.target.goals.isEmpty() ? "未设置" : join(snapshot.target.goals, "、")), COLOR_TEXT);
                addValue(content, "干员：" + membersText(snapshot.target.members), COLOR_TEXT);
                if (!snapshot.target.groups.isEmpty()) {
                    addValue(content, "一组：" + groupsText(snapshot.target.groups), COLOR_TEXT);
                }
                addValue(content, "装备：" + (snapshot.target.equipment.isEmpty() ? "未设置" : join(snapshot.target.equipment, "、")), COLOR_TEXT);
            }

            addSection(content, "重点追踪");
            addValue(content, trackedText(false), COLOR_TEXT);
            addValue(content, "追踪装备：" + (snapshot.trackedEquipment.isEmpty() ? "未选择" : join(snapshot.trackedEquipment, "、")), COLOR_TEXT);

            addSection(content, "推荐摘要");
            addValue(content, recommendationSummary(), COLOR_TEXT);
            if (snapshot.recommendation.ready && snapshot.recommendation.partial) {
                addNote(content, "本局信息还不完整，推荐仅供参考。");
            }

            addSection(content, "切换目标阵容");
            addTargetChoices(content);
        }

        addSection(content, "外观");
        addAppearanceRow(content, "透明度", Math.round(alpha * 100f) + "%", () -> changeAlpha(-0.1f), () -> changeAlpha(0.1f));
        addAppearanceRow(content, "尺寸", Math.round(scale * 100f) + "%", () -> changeScale(-0.1f), () -> changeScale(0.1f));

        addFooter(content);
    }

    private void buildCompactContent(LinearLayout content) {
        addHeader(content, false);
        if (!snapshot.available || !snapshot.hasData) {
            addText(content, "等待助手数据…", 13f, COLOR_MUTED, false, 6f);
            addNote(content, "回到助手同步本局后，这里会自动更新。");
            return;
        }
        addCompactRow(content, "当前局势", economyText());
        addCompactRow(content, "实时识别", liveText());
        addCompactRow(content, "目标阵容", targetLine());
        addCompactRow(content, "重点追踪", trackedText(true));
        addCompactRow(content, "推荐摘要", recommendationSummary());
        if (snapshot.updatedAt > 0) {
            addNote(content, "同步 " + new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date(snapshot.updatedAt)));
        }
    }

    private void addHeader(LinearLayout content, boolean expanded) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(this);
        title.setText(expanded ? "高效雅雅 · 详情" : "高效雅雅");
        title.setTextColor(COLOR_MINT);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f * scale);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setSingleLine(true);
        row.addView(title, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        if (expanded) {
            row.addView(headerButton("简洁", () -> setMode(MODE_COMPACT)), marginLeft(4f));
            row.addView(headerButton("浮标", () -> setMode(MODE_COLLAPSED)), marginLeft(4f));
        } else {
            row.addView(headerButton("收起", () -> setMode(MODE_COLLAPSED)), marginLeft(4f));
            row.addView(headerButton("展开", () -> setMode(MODE_EXPANDED)), marginLeft(4f));
        }
        content.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    }

    private void addCompactRow(LinearLayout content, String label, String value) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.TOP);

        TextView l = new TextView(this);
        l.setText(label);
        l.setTextColor(COLOR_MUTED);
        l.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f * scale);
        l.setSingleLine(true);
        l.setMinWidth(px(64f));
        l.setPadding(0, px(4f), px(6f), 0);
        row.addView(l, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView v = new TextView(this);
        v.setText(value == null || value.isEmpty() ? "等待" : value);
        v.setTextColor(COLOR_TEXT);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f * scale);
        v.setLineSpacing(px(1f), 1f);
        row.addView(v, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rp.topMargin = px(5f);
        content.addView(row, rp);
    }

    private void addSection(LinearLayout content, String text) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(COLOR_MINT);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f * scale);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setLetterSpacing(0.04f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = px(10f);
        content.addView(tv, lp);
    }

    private void addValue(LinearLayout content, String text, int color) {
        addText(content, text == null || text.isEmpty() ? "等待" : text, 13f, color, false, 3f);
    }

    private void addText(LinearLayout content, String text, float sp, int color, boolean bold, float topDp) {
        TextView tv = new TextView(this);
        tv.setText(text);
        tv.setTextColor(color);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp * scale);
        if (bold) tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setLineSpacing(px(1.5f), 1f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = px(topDp);
        content.addView(tv, lp);
    }

    private void addNote(LinearLayout content, String text) {
        addText(content, text, 10.5f, COLOR_MUTED, false, 3f);
    }

    private void addTargetChoices(LinearLayout content) {
        if (snapshot.targets.isEmpty()) {
            addNote(content, "还没有保存的阵容。");
            return;
        }
        String currentId = snapshot.target == null ? null : snapshot.target.id;
        for (OverlaySnapshot.TargetChoice choice : snapshot.targets) {
            boolean current = currentId != null && currentId.equals(choice.id);
            TextView row = new TextView(this);
            row.setText(choice.name);
            row.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f * scale);
            row.setTextColor(current ? 0xFF07110F : COLOR_TEXT);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(px(10f), px(7f), px(10f), px(7f));
            row.setBackground(rounded(current ? COLOR_MINT : COLOR_ROW, 8f, 0f, 0));
            row.setClickable(true);
            row.setFocusable(true);
            row.setContentDescription(current ? "当前目标阵容：" + choice.name : "切换目标阵容到 " + choice.name);
            row.setOnClickListener(v -> dispatchSelectTarget(choice.id));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.topMargin = px(4f);
            content.addView(row, lp);
        }
    }

    private void addAppearanceRow(LinearLayout content, String label, String value, Runnable minus, Runnable plus) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView l = new TextView(this);
        l.setText(label);
        l.setTextColor(COLOR_MUTED);
        l.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f * scale);
        row.addView(l, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        row.addView(headerButton("−", minus), marginLeft(4f));
        TextView v = new TextView(this);
        v.setText(value);
        v.setTextColor(COLOR_TEXT);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f * scale);
        v.setGravity(Gravity.CENTER);
        v.setMinWidth(px(44f));
        row.addView(v, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        row.addView(headerButton("+", plus), marginLeft(4f));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = px(5f);
        content.addView(row, lp);
    }

    private void addFooter(LinearLayout content) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        TextView back = button("返回助手", COLOR_MINT, 0xFF07110F, false, () -> {
            setMode(MODE_COLLAPSED);
            openAssistant();
        });
        TextView close = button("关闭悬浮窗", COLOR_ROW, COLOR_DANGER, true, this::closeOverlay);
        LinearLayout.LayoutParams a = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        a.topMargin = px(12f);
        a.rightMargin = px(4f);
        row.addView(back, a);
        LinearLayout.LayoutParams b = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        b.topMargin = px(12f);
        b.leftMargin = px(4f);
        row.addView(close, b);
        content.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
    }

    private TextView headerButton(String text, Runnable action) {
        return button(text, COLOR_ROW, COLOR_TEXT, false, action);
    }

    private TextView button(String text, int fill, int textColor, boolean danger, Runnable action) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setTextColor(textColor);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f * scale);
        b.setGravity(Gravity.CENTER);
        b.setIncludeFontPadding(false);
        b.setPadding(px(9f), px(6f), px(9f), px(6f));
        b.setBackground(rounded(fill, 8f, 0f, 0));
        b.setClickable(true);
        b.setFocusable(true);
        b.setMinHeight(px(30f));
        b.setOnClickListener(v -> action.run());
        if (danger) b.setContentDescription(text + "（不会退出助手）");
        return b;
    }

    private LinearLayout.LayoutParams marginLeft(float dp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = px(dp);
        return lp;
    }

    private GradientDrawable rounded(int fill, float radiusDp, float strokeDp, int strokeColor) {
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.RECTANGLE);
        g.setColor(fill);
        g.setCornerRadius(px(radiusDp));
        if (strokeDp > 0f) g.setStroke(Math.max(1, px(strokeDp)), strokeColor);
        return g;
    }

    private String targetLine() {
        if (snapshot.target == null) return "尚未设为目标";
        String name = snapshot.target.name == null || snapshot.target.name.isEmpty() ? "未命名阵容" : snapshot.target.name;
        return snapshot.target.stage == null || snapshot.target.stage.isEmpty() ? name : name + " · " + snapshot.target.stage;
    }

    private String economyText() {
        if (!snapshot.available) return "等待助手数据…";
        OverlaySnapshot.Economy e = snapshot.economy;
        if (e == null || !e.hasData) return "等待本局信息";
        StringBuilder sb = new StringBuilder();
        if (e.round != null) sb.append("回合 ").append(e.round);
        if (e.money != null) appendPart(sb, "资金 " + e.money);
        if (e.level != null) appendPart(sb, "等级 " + e.level);
        if (e.upgradeCost != null) appendPart(sb, "升级 " + e.upgradeCost);
        if (e.next != null) appendPart(sb, "下回合约 " + e.next);
        return sb.length() == 0 ? "等待本局信息" : sb.toString();
    }

    private static void appendPart(StringBuilder sb, String part) {
        if (sb.length() > 0) sb.append(" · ");
        sb.append(part);
    }

    private String trackedText(boolean compact) {
        if (snapshot.tracked.isEmpty()) return "尚未追踪";
        StringBuilder sb = new StringBuilder();
        int limit = compact ? 3 : snapshot.tracked.size();
        for (int i = 0; i < Math.min(limit, snapshot.tracked.size()); i++) {
            OverlaySnapshot.Tracked t = snapshot.tracked.get(i);
            if (i > 0) sb.append("、");
            sb.append(t.name);
            if (t.key) sb.append("★");
        }
        if (compact && snapshot.tracked.size() > limit) sb.append(" +").append(snapshot.tracked.size() - limit);
        return sb.toString();
    }

    private String membersText(List<OverlaySnapshot.Member> members) {
        if (members.isEmpty()) return "未设置";
        List<String> parts = new ArrayList<>();
        for (OverlaySnapshot.Member m : members) parts.add(m.name + (m.key ? "★" : ""));
        return TextUtils.join("、", parts);
    }

    private String groupsText(List<OverlaySnapshot.Group> groups) {
        List<String> parts = new ArrayList<>();
        for (OverlaySnapshot.Group g : groups) {
            parts.add("任 " + g.need + "：" + (g.members.isEmpty() ? "未设置" : TextUtils.join(" / ", g.members)));
        }
        return TextUtils.join("；", parts);
    }

    private String liveText() {
        OverlaySnapshot.Live live = snapshot.live;
        if (live == null || !live.available) return "未开启";
        if (live.label != null && !live.label.isEmpty()) return live.label;
        return "等待确认";
    }

    private String recommendationSummary() {
        if (!snapshot.available) return "等待助手数据…";
        if (!snapshot.recommendation.ready) return "等待本局信息";
        String s = snapshot.recommendation.summary;
        return s == null || s.isEmpty() ? "暂无可用推荐" : s;
    }

    private void dispatchSelectTarget(String id) {
        try {
            JSONObject action = new JSONObject();
            action.put("type", "selectTarget");
            action.put("id", id);
            if (!OverlayBridge.dispatch(action.toString())) {
                Toast.makeText(this, "打开助手后才能切换目标阵容", Toast.LENGTH_SHORT).show();
            }
        } catch (Exception e) {
            Toast.makeText(this, "暂时无法切换目标阵容", Toast.LENGTH_SHORT).show();
        }
    }

    private void openAssistant() {
        try {
            Intent intent = new Intent(this, MainActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(intent);
        } catch (Exception e) {
            Toast.makeText(this, "无法打开助手", Toast.LENGTH_SHORT).show();
        }
    }

    private void closeOverlay() {
        OverlayStore.setEnabled(this, false);
        removeWindow();
        stopSelf();
    }

    private OverlayGeometry.Bounds safeBounds() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowMetrics metrics = windowManager.getCurrentWindowMetrics();
            Rect b = metrics.getBounds();
            Insets i = metrics.getWindowInsets().getInsetsIgnoringVisibility(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            return new OverlayGeometry.Bounds(b.left + i.left, b.top + i.top, b.right - i.right, b.bottom - i.bottom);
        }
        return fallbackSafeBounds();
    }

    @SuppressWarnings("deprecation")
    private OverlayGeometry.Bounds fallbackSafeBounds() {
        Display display = windowManager.getDefaultDisplay();
        Point real = new Point();
        Point app = new Point();
        display.getRealSize(real);
        display.getSize(app);
        int top = statusBarHeight();
        int left = 0;
        int right = 0;
        int bottom = 0;
        int diffW = Math.max(0, real.x - app.x);
        int diffH = Math.max(0, real.y - app.y);
        if (getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE) {
            top = Math.max(top, diffH);
            right = diffW;
        } else {
            bottom = Math.max(0, diffH - top);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            DisplayCutout cutout = display.getCutout();
            if (cutout != null) {
                left = Math.max(left, cutout.getSafeInsetLeft());
                top = Math.max(top, cutout.getSafeInsetTop());
                right = Math.max(right, cutout.getSafeInsetRight());
                bottom = Math.max(bottom, cutout.getSafeInsetBottom());
            }
        }
        return new OverlayGeometry.Bounds(left, top, real.x - right, real.y - bottom);
    }

    private int statusBarHeight() {
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : 0;
    }

    private int px(float dp) {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        return Math.max(0, Math.round(dp * dm.density * scale));
    }

    private static float clamp(float v, float min, float max) {
        return Math.max(min, Math.min(max, v));
    }

    private static String join(List<String> items, String sep) {
        return TextUtils.join(sep, items);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        getString(R.string.overlay_channel_name),
                        NotificationManager.IMPORTANCE_LOW);
                channel.setDescription(getString(R.string.overlay_channel_description));
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private boolean ensureForeground() {
        if (foregroundStarted) return true;
        try {
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            foregroundStarted = true;
            return true;
        } catch (Exception e) {
            OverlayStore.setEnabled(this, false);
            stopSelf();
            return false;
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, OverlayService.class);
        stop.setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(
                this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_overlay_notification)
                .setContentTitle(getString(R.string.overlay_notification_title))
                .setContentText(getString(R.string.overlay_notification_text))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setContentIntent(openPi)
                .addAction(R.drawable.ic_overlay_notification, getString(R.string.overlay_notification_stop), stopPi);
        return b.build();
    }

    /** 面板内容可滚动，但窗口高度有上限，横屏/小屏不会顶出安全区。 */
    private static final class MaxHeightScrollView extends ScrollView {
        private int maxHeight;

        MaxHeightScrollView(Context context) {
            super(context);
        }

        void setMaxHeight(int height) {
            this.maxHeight = height;
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            if (maxHeight > 0) {
                int mode = MeasureSpec.getMode(heightMeasureSpec);
                int size = MeasureSpec.getSize(heightMeasureSpec);
                if (mode == MeasureSpec.UNSPECIFIED || size > maxHeight) {
                    heightMeasureSpec = MeasureSpec.makeMeasureSpec(maxHeight, MeasureSpec.AT_MOST);
                }
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec);
        }
    }
}
