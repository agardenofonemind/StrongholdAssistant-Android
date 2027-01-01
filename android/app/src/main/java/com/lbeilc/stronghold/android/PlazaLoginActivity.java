package com.lbeilc.stronghold.android;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.util.Collections;

/**
 * 阵容广场登录窗口：打开 https://sa.lubeiluchen.com/login?app=1，
 * 注入与 WebView2 相同形状的 window.chrome.webview.postMessage，登录成功后拿回 Bearer token。
 * 只用于安卓端把广场账号登录打通；登录凭据最终由主界面的 localStorage 保存。
 */
public class PlazaLoginActivity extends Activity {
    private static final String TAG = "StrongholdPlazaLogin";
    private static final String LOGIN_URL = "https://sa.lubeiluchen.com/login?app=1";

    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#0B0C0D"));
        getWindow().setNavigationBarColor(Color.parseColor("#0B0C0D"));

        float density = getResources().getDisplayMetrics().density;
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0B0C0D"));

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBackgroundColor(Color.parseColor("#111315"));
        header.setPadding(dp(14, density), dp(8, density), dp(8, density), dp(8, density));

        TextView title = new TextView(this);
        title.setText("登录阵容广场");
        title.setTextColor(Color.parseColor("#ECEDEE"));
        title.setTextSize(16);
        title.setLayoutParams(new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        header.addView(title);

        Button close = new Button(this);
        close.setText("关闭");
        close.setAllCaps(false);
        close.setTextColor(Color.parseColor("#22E3B2"));
        close.setBackgroundColor(Color.TRANSPARENT);
        close.setOnClickListener(v -> {
            setResult(RESULT_CANCELED);
            finish();
        });
        header.addView(close);
        root.addView(header, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48, density)));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0B0C0D"));
        root.addView(webView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void postMessage(String json) {
                handleWebMessage(json);
            }
        }, "SAWebLogin");

        // 登录页在模块初始化时就读 window.chrome?.webview，必须在页面脚本之前注入。
        String shim = "(function(){"
                + "if(!window.chrome)window.chrome={};"
                + "window.chrome.webview={"
                + "postMessage:function(message){"
                + "try{window.SAWebLogin&&window.SAWebLogin.postMessage(JSON.stringify(message));}catch(e){}"
                + "}"
                + "};"
                + "})();";
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(webView, shim, Collections.singleton("*"));
            } catch (Exception e) {
                Log.w(TAG, "文档开始脚本注入失败，登录页将按普通网页处理", e);
            }
        } else {
            Log.w(TAG, "当前 WebView 不支持文档开始脚本，登录可能无法自动交回 token");
        }

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                // 文档开始脚本在部分 WebView 版本上不可用时的补充注入。
                view.evaluateJavascript(shim, null);
                super.onPageStarted(view, url, favicon);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String host = request.getUrl().getHost();
                if ("sa.lubeiluchen.com".equals(host)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                } catch (Exception ignored) {
                }
                return true;
            }
        });

        webView.loadUrl(LOGIN_URL);
    }

    private int dp(int value, float density) {
        return Math.round(value * density);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void handleWebMessage(String json) {
        try {
            JSONObject root = new JSONObject(json);
            if (!"plaza-login".equals(root.optString("type"))) return;
            String token = root.optString("token", null);
            if (token == null || token.isEmpty()) return;
            Intent result = new Intent();
            result.putExtra("token", token);
            runOnUiThread(() -> {
                setResult(RESULT_OK, result);
                finish();
            });
        } catch (Exception e) {
            Log.w(TAG, "登录消息解析失败: " + json, e);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else {
            setResult(RESULT_CANCELED);
            super.onBackPressed();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 助手自己的登录窗口也在前台时暂时隐藏悬浮窗。
        OverlayService.setHostForeground(true);
    }

    @Override
    protected void onPause() {
        OverlayService.setHostForeground(false);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.destroy();
            } catch (Exception ignored) {
            }
        }
        super.onDestroy();
    }
}
