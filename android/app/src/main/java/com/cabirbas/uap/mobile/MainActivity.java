package com.cabirbas.uap.mobile;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private WebView webView;
    private final Map<String, String> assets = new HashMap<>();

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(17, 17, 27));
        getWindow().setNavigationBarColor(Color.rgb(17, 17, 27));
        registerAssets();
        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(17, 17, 27));
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        webView.setWebViewClient(new LocalClient());
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        setContentView(webView);
        webView.loadUrl("https://" + HOST + "/messages");
    }

    private void registerAssets() {
        assets.put("/messages", "messages.html");
        assets.put("/messages.html", "messages.html");
        assets.put("/messages.css", "messages.css");
        assets.put("/android-mobile.css", "android-mobile.css");
        assets.put("/messages.js", "messages.js");
        assets.put("/internal-navigation-guard.js", "internal-navigation-guard.js");
        assets.put("/ui/dashboard.css", "dashboard.css");
        assets.put("/ui/appearance.js", "appearance.js");
        assets.put("/", "mobile-unavailable.html");
        assets.put("/mobile-unavailable", "mobile-unavailable.html");
        String[] modules = {
            "peer-room-controller.js", "peer-browser-room.js", "peer-browser-session.js", "peer-webcrypto.js",
            "peer-negotiation.js", "peer-sdp.js", "http-signaling.js", "http-signaling-protocol.js",
            "peer-owner-group.js", "peer-group-controller.js", "peer-sdk.js", "peer-ice-config.js", "peer-ice-path.js",
            "peer-file-share-contract.js", "peer-file-wire-contract.js", "peer-file-sender.js", "experimental-file-receiver-v4.js",
            "device-proof-vault.js", "device-provisioning-proof.js", "device-grant-client.js"
        };
        for (String module : modules) assets.put("/peer-sdk/" + module, "peer-sdk/" + module);
    }

    private final class LocalClient extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            android.net.Uri uri = request.getUrl();
            if (!"https".equals(uri.getScheme())) return blocked();
            // Let the WebView's normal fetch+CORS path handle explicitly selected
            // HTTPS signaling origins. The page CSP still limits network access
            // to HTTPS, and top-level navigation is separately denied below.
            if (!HOST.equals(uri.getHost())) return null;
            String path = uri.getPath();
            String asset = assets.get(path);
            if (asset == null) asset = "mobile-unavailable.html";
            String mime = mime(path);
            try {
                InputStream stream = getAssets().open("local/" + asset);
                Map<String, String> headers = new HashMap<>();
                headers.put("Cache-Control", "no-store");
                headers.put("X-Content-Type-Options", "nosniff");
                headers.put("Referrer-Policy", "no-referrer");
                headers.put("Cross-Origin-Resource-Policy", "same-origin");
                if (path.equals("/messages") || path.equals("/messages.html")) {
                    headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
                    headers.put("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
                }
                return new WebResourceResponse(mime, "UTF-8", 200, "OK", headers, stream);
            } catch (IOException error) {
                return blocked();
            }
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            android.net.Uri uri = request.getUrl();
            if ("https".equals(uri.getScheme()) && HOST.equals(uri.getHost())) return false;
            Toast.makeText(MainActivity.this, "Dış sayfalar bu uygulamadan açılmıyor.", Toast.LENGTH_SHORT).show();
            return true;
        }
    }

    private static String mime(String path) {
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".html") || path.equals("/messages")) return "text/html";
        return "application/octet-stream";
    }

    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null,
                new ByteArrayInputStream(new byte[0]));
    }

    @Override public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        if (webView.canGoBack()) { webView.goBack(); return; }
        webView.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(!d)return false;d.close();return true;})()", result -> {
            if (isFinishing() || isDestroyed()) return;
            if ("true".equals(result)) return;
            if (webView != null && webView.canGoBack()) webView.goBack();
            else finish();
        });
    }

    @Override protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override protected void onDestroy() {
        if (webView != null) {
            webView.stopLoading();
            webView.setWebViewClient(null);
            webView.loadUrl("about:blank");
            webView.removeAllViews();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
