package com.studiomd.dashboard;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.studiomd.dashboard.widget.MdNotificationManager;
import com.studiomd.dashboard.widget.WidgetBridge;
import io.capawesome.capacitorjs.plugins.firebase.authentication.FirebaseAuthenticationPlugin;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final int REQ_POST_NOTIFICATIONS = 4012;
    private OnBackPressedCallback backCallback;
    private volatile boolean canExitOnBack = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Register native plugins after Capacitor initializes bridge
        registerPlugin(WidgetBridge.class);
        registerPlugin(FirebaseAuthenticationPlugin.class);

        WebView webView = getBridge().getWebView();
        if (webView != null) {
            webView.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
            webView.getSettings().setDomStorageEnabled(true);
            webView.getSettings().setJavaScriptEnabled(true);
        }

        // Intercept Android hardware back, 3-button back, and gesture back so the
        // web app's LIFO navigation/overlay stack pops before allowing app exit.
        backCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                Bridge bridge = getBridge();
                WebView wv = bridge != null ? bridge.getWebView() : null;
                if (wv == null) {
                    exitViaSystemBack();
                    return;
                }
                wv.evaluateJavascript(
                    "(function(){ if (typeof window.__mdHandleBackButton === 'function') { return window.__mdHandleBackButton() ? 'handled' : 'exit'; } return 'exit'; })()",
                    result -> {
                        if ("\"handled\"".equals(result) || "handled".equals(result)) {
                            return;
                        }
                        exitViaSystemBack();
                    }
                );
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backCallback);

        // Schedule periodic native checks for scheduled posts, countdown target dates, and MD Memo feed
        MdNotificationManager.INSTANCE.schedulePeriodicChecks(this);
        requestNotificationPermissionIfNeeded();

        // Handle incoming deep link intent on cold launch
        handleWidgetDeepLink(getIntent());
    }

    public void setCanExitOnBack(final boolean canExit) {
        runOnUiThread(() -> {
            canExitOnBack = canExit;
            if (backCallback != null) {
                backCallback.setEnabled(!canExit);
            }
        });
    }

    private void exitViaSystemBack() {
        if (backCallback != null) {
            backCallback.setEnabled(false);
        }
        getOnBackPressedDispatcher().onBackPressed();
        if (backCallback != null && !isFinishing()) {
            backCallback.setEnabled(!canExitOnBack);
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    REQ_POST_NOTIFICATIONS
                );
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // Handle incoming deep link intent when app is already open in background
        handleWidgetDeepLink(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (backCallback != null) {
            backCallback.setEnabled(!canExitOnBack);
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().postDelayed(() -> {
                getBridge().getWebView().evaluateJavascript(
                    "if (typeof window !== 'undefined' && window.dispatchEvent) { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow')); }",
                    null
                );
            }, 300);
        }
    }

    private String extractQueryParam(String uriStr, String key) {
        String marker = key + "=";
        int idx = uriStr.indexOf(marker);
        if (idx == -1) return "";
        String rest = uriStr.substring(idx + marker.length());
        int amp = rest.indexOf('&');
        int hash = rest.indexOf('#');
        int end = rest.length();
        if (amp != -1 && amp < end) end = amp;
        if (hash != -1 && hash < end) end = hash;
        return rest.substring(0, end);
    }

    private void handleWidgetDeepLink(Intent intent) {
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView wv = getBridge().getWebView();

            // Clear stale PWA service worker cache on startup to avoid "Clear Data" requirement
            wv.post(() -> {
                wv.evaluateJavascript(
                    "if ('serviceWorker' in navigator) { " +
                    "  navigator.serviceWorker.getRegistrations().then(function(regs) { " +
                    "    for (var r of regs) { r.unregister(); } " +
                    "  }); " +
                    "} " +
                    "if ('caches' in window) { " +
                    "  caches.keys().then(function(names) { " +
                    "    for (var name of names) { caches.delete(name); } " +
                    "  }); " +
                    "}", null
                );
            });

            if (intent == null) return;
            Uri data = intent.getData();
            if (data == null) return;
            String uriStr = data.toString();

            if (uriStr.contains("#/") || uriStr.contains("?post=") || uriStr.contains("?countdown=")) {
                String postId = extractQueryParam(uriStr, "post");
                String countdownId = extractQueryParam(uriStr, "countdown");
                String chNum = extractQueryParam(uriStr, "ch");
                String tabName = "";
                if (uriStr.contains("#/")) {
                    String rawRoute = uriStr.substring(uriStr.indexOf("#/") + 2);
                    tabName = rawRoute.split("\\?")[0];
                }
                if (tabName.isEmpty() && !countdownId.isEmpty()) {
                    tabName = "next";
                }

                final String finalTab = tabName;
                final String finalCh = chNum;
                final String finalPost = postId;
                final String finalCountdown = countdownId;

                wv.postDelayed(() -> {
                    try {
                        JSONObject payload = new JSONObject();
                        if (!finalTab.isEmpty()) payload.put("view", finalTab);
                        if (!finalCh.isEmpty()) payload.put("channel", finalCh);
                        if (!finalPost.isEmpty()) payload.put("postId", finalPost);
                        if (!finalCountdown.isEmpty()) payload.put("countdownId", finalCountdown);
                        String jsonLiteral = payload.toString();

                        String fallbackJs = "";
                        if (!finalPost.isEmpty()) {
                            fallbackJs = "window.location.href = '/?post=" + Uri.encode(finalPost) + "';";
                        } else if (!finalTab.isEmpty()) {
                            fallbackJs =
                                "window.localStorage.setItem('md_active_view', " + JSONObject.quote(finalTab) + "); " +
                                "window.location.hash = " + JSONObject.quote("#/" + finalTab) + "; " +
                                "window.dispatchEvent(new HashChangeEvent('hashchange'));";
                        }

                        String js =
                            "try { " +
                            "  var dl = " + jsonLiteral + "; " +
                            "  if (typeof window.__mdHandleDeepLink === 'function') { " +
                            "    window.__mdHandleDeepLink(dl); " +
                            "  } else { " +
                            "    window.__mdPendingDeepLink = dl; " +
                            "    " + fallbackJs +
                            "  } " +
                            "} catch(e) {}";
                        wv.evaluateJavascript(js, null);
                    } catch (Exception ignored) {
                    }
                }, 600);
            }
        }
    }
}
