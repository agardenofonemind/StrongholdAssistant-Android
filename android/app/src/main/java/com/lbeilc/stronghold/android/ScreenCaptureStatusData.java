// SPDX-License-Identifier: GPL-3.0-only
// Android port addition (2026-12-28, stage 3B); see PORTING.md.
package com.lbeilc.stronghold.android;

import org.json.JSONObject;

/** 3B 状态模型；只含元数据，不含帧图像。由 Service 实时填充或 Manager 回退填充。 */
final class ScreenCaptureStatusData {
    boolean supported = true;
    String state = "idle";
    boolean active;
    boolean capturing;
    boolean paused;
    boolean awaitingConsent;
    Integer width;
    Integer height;
    int rotation;
    long frameNumber;
    float targetFps = CaptureRate.DEFAULT_FPS;
    float actualFps;
    String sessionId;
    Long lastFrameAt;
    String lastError;
    String reason;
    boolean contentVisible;
    boolean hasLatestFrame;
    boolean appSharing;
    boolean mediaProjection;
    boolean virtualDisplay;
    boolean imageReader;
    boolean surface;
    String message;

    void resourcesAllFalse() {
        mediaProjection = false;
        virtualDisplay = false;
        imageReader = false;
        surface = false;
    }

    String toJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("supported", supported);
            o.put("state", state == null ? "idle" : state);
            o.put("active", active);
            o.put("capturing", capturing);
            o.put("paused", paused);
            o.put("awaitingConsent", awaitingConsent);
            o.put("width", width == null ? JSONObject.NULL : width);
            o.put("height", height == null ? JSONObject.NULL : height);
            o.put("rotation", rotation);
            o.put("frameNumber", frameNumber);
            o.put("targetFps", targetFps);
            o.put("actualFps", actualFps);
            o.put("sessionId", sessionId == null ? JSONObject.NULL : sessionId);
            o.put("lastFrameAt", lastFrameAt == null ? JSONObject.NULL : lastFrameAt);
            o.put("lastError", lastError == null ? JSONObject.NULL : lastError);
            o.put("reason", reason == null ? JSONObject.NULL : reason);
            o.put("contentVisible", contentVisible);
            o.put("hasLatestFrame", hasLatestFrame);
            JSONObject r = new JSONObject();
            r.put("mediaProjection", mediaProjection);
            r.put("virtualDisplay", virtualDisplay);
            r.put("imageReader", imageReader);
            r.put("surface", surface);
            o.put("resources", r);
            o.put("appSharing", appSharing);
            if (message != null) o.put("message", message);
            return o.toString();
        } catch (Exception e) {
            return "{\"supported\":false,\"state\":\"error\",\"active\":false,\"capturing\":false,\"paused\":false,\"awaitingConsent\":false,\"width\":null,\"height\":null,\"rotation\":0,\"frameNumber\":0,\"targetFps\":1,\"actualFps\":0,\"sessionId\":null,\"lastFrameAt\":null,\"lastError\":\"状态编码失败\",\"reason\":null,\"contentVisible\":false,\"hasLatestFrame\":false,\"resources\":{\"mediaProjection\":false,\"virtualDisplay\":false,\"imageReader\":false,\"surface\":false},\"appSharing\":false}";
        }
    }
}
