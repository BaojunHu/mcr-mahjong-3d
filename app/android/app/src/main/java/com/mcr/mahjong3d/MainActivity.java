package com.mcr.mahjong3d;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.AccelerateInterpolator;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.appcompat.app.AlertDialog;
import androidx.core.graphics.Insets;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.CapConfig;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final int REQUEST_LOCAL_NETWORK = 9501;
    private static final String PERMISSION_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";

    /** 仅 Debug 包生效的调试入口：摇一摇设置 Web 资源地址（Vite 开发服务） */
    private static final String DEBUG_PREFS = "debug_settings";
    private static final String PREF_DEBUG_SERVER_URL = "debug_server_url";
    private static final String EXTRA_DEBUG_SERVER_URL = "debug_server_url";
    private static final String DEBUG_SERVER_LOCAL = "local";
    private static final float SHAKE_THRESHOLD_G = 2.2f;
    private static final long SHAKE_PEAK_INTERVAL_MS = 250;
    private static final long SHAKE_WINDOW_MS = 1500;
    private static final long SHAKE_COOLDOWN_MS = 2500;
    private static final long SPLASH_TIMEOUT_MS = 8000;
    private static final long DEBUG_LOAD_TIMEOUT_MS = 12000;

    private SensorManager sensorManager;
    private Sensor accelerometer;
    private AlertDialog debugDialog;
    private AlertDialog loadErrorDialog;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean mainFrameLoadFailed;
    private String failedMainFrameUrl;
    private boolean debugLoadCommitted;
    private Runnable debugLoadTimeoutTask;
    private AppUpdater appUpdater;
    private boolean webHostBridgeAdded;
    private NativeSplashView nativeSplashView;
    private boolean nativeSplashHidden;
    private int safeInsetLeftPx;
    private int safeInsetRightPx;
    private int shakePeakCount;
    private long shakeWindowStartAt;
    private long lastShakePeakAt;
    private long lastShakeTriggerAt;
    private int safeInsetTopCss;
    private int safeInsetRightCss;
    private int safeInsetBottomCss;
    private int safeInsetLeftCss;

    private final SensorEventListener shakeListener = new SensorEventListener() {
        @Override
        public void onSensorChanged(SensorEvent event) {
            if (event.sensor.getType() != Sensor.TYPE_ACCELEROMETER) return;
            float x = event.values[0];
            float y = event.values[1];
            float z = event.values[2];
            double g = Math.sqrt(x * x + y * y + z * z) / SensorManager.GRAVITY_EARTH;
            if (g < SHAKE_THRESHOLD_G) return;
            long now = SystemClock.elapsedRealtime();
            if (now - lastShakePeakAt < SHAKE_PEAK_INTERVAL_MS) return;
            lastShakePeakAt = now;
            if (now - shakeWindowStartAt > SHAKE_WINDOW_MS) {
                shakeWindowStartAt = now;
                shakePeakCount = 0;
            }
            shakePeakCount++;
            if (shakePeakCount < 2) return;
            shakePeakCount = 0;
            if (now - lastShakeTriggerAt < SHAKE_COOLDOWN_MS) return;
            lastShakeTriggerAt = now;
            showDebugServerDialog();
        }

        @Override
        public void onAccuracyChanged(Sensor sensor, int accuracy) {}
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        if (savedInstanceState == null) {
            NativeLog.clear();
        }
        nativeSplashHidden = false;
        SplashScreen.installSplashScreen(this);
        NativeLog.log("splash", "install: system splash + native overlay");
        // 必须在 super.onCreate 之前处理：BridgeActivity 在 onCreate 里创建 Bridge 并读取 config
        applyDebugServerUrlFromIntent(getIntent());
        applyDebugServerConfig();
        super.onCreate(savedInstanceState);
        NativeLog.log("app", "super.onCreate done");
        setupDebugLoadErrorClient();
        setupWebHostBridge();
        setupWebViewLogging();
        EdgeToEdge.enable(this);
        setupEdgeToEdgeInsets();
        applyImmersiveMode("create");
        addNativeSplashOverlay();
        // 主机模式对局期间保持屏幕常亮，避免锁屏后内嵌服务端被系统挂起
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        requestLocalNetworkPermissionIfNeeded();
        appUpdater = new AppUpdater(this);
        // 冷启动时记录版本信息并检查更新（debug 包仅提示不安装）
        if (savedInstanceState == null) {
            logAppInfo();
            appUpdater.checkForUpdate();
        }
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (!nativeSplashHidden) {
                NativeLog.log("splash", "timeout " + SPLASH_TIMEOUT_MS + "ms, hide native overlay");
                hideNativeSplash("timeout");
            }
        }, SPLASH_TIMEOUT_MS);
    }

    /** 原生水墨牌匾启动层：覆盖在 WebView 之上，直到 Web 加载层首帧就绪 */
    private void addNativeSplashOverlay() {
        ViewGroup content = findViewById(android.R.id.content);
        if (content == null) {
            NativeLog.log("splash", "content view not found, skip native overlay");
            return;
        }
        NativeSplashView overlay = new NativeSplashView(this);
        overlay.setSafeInsets(safeInsetLeftPx, safeInsetRightPx);
        content.addView(overlay, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        nativeSplashView = overlay;
        NativeLog.log("splash", "native overlay added");
    }

    /** Web 通知加载层已绘制或超时兜底时，淡出并移除原生启动层，露出同款 Web 加载页 */
    private synchronized void hideNativeSplash(String source) {
        if (nativeSplashHidden) return;
        nativeSplashHidden = true;
        NativeLog.log("splash", "hide native overlay from " + source);
        runOnUiThread(() -> {
            NativeSplashView overlay = nativeSplashView;
            if (overlay == null) {
                NativeLog.log("splash", "native overlay already removed");
                return;
            }
            float beforePercent = overlay.getProgressPercent();
            overlay.completeProgressBeforeHide();
            NativeLog.log(
                    "splash",
                    "native overlay progress "
                            + Math.round(beforePercent)
                            + "% -> "
                            + Math.round(overlay.getProgressPercent())
                            + "% before fade, source="
                            + source);
            overlay.animate()
                    .alpha(0f)
                    .setDuration(280)
                    .setInterpolator(new AccelerateInterpolator())
                    .withEndAction(() -> {
                        if (nativeSplashView == overlay) nativeSplashView = null;
                        if (overlay.getParent() instanceof ViewGroup) {
                            ((ViewGroup) overlay.getParent()).removeView(overlay);
                        }
                        NativeLog.log("splash", "native overlay removed");
                    })
                    .start();
        });
    }

    /**
     * 接管 WebViewClient：主文档加载失败 / HTTP 错误 / 超时时弹出原生提示，
     * 避免调试 Web 资源地址不可达（不在同一局域网、开发服务未启动等）时只看到白屏。
     */
    private void setupDebugLoadErrorClient() {
        Bridge bridge = getBridge();
        if (bridge == null) {
            NativeLog.log("webview", "bridge 为空，无法安装加载失败提示客户端");
            return;
        }
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                // 加载失败后 WebView 内部错误页可能以同一 URL 再次触发 onPageStarted，此时保留失败标记
                boolean sameFailedUrl = mainFrameLoadFailed
                        && failedMainFrameUrl != null
                        && failedMainFrameUrl.equals(url)
                        && loadErrorDialog != null;
                if (!sameFailedUrl) {
                    mainFrameLoadFailed = false;
                    failedMainFrameUrl = null;
                    debugLoadCommitted = false;
                }
                if (hasDebugServerUrl()) {
                    NativeLog.log("webview", "调试页面开始加载 " + briefUrl(url));
                    if (!sameFailedUrl) startDebugLoadWatchdog(url);
                } else {
                    cancelDebugLoadWatchdog();
                }
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                if (mainFrameLoadFailed) return;
                debugLoadCommitted = true;
                cancelDebugLoadWatchdog();
                dismissLoadErrorDialog("pageCommitVisible");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (mainFrameLoadFailed) return;
                debugLoadCommitted = true;
                cancelDebugLoadWatchdog();
                dismissLoadErrorDialog("pageFinished");
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request == null || !request.isForMainFrame()) return;
                mainFrameLoadFailed = true;
                int code = error == null ? 0 : error.getErrorCode();
                String desc = error == null || error.getDescription() == null
                        ? ""
                        : error.getDescription().toString();
                String url = request.getUrl() == null ? "" : request.getUrl().toString();
                failedMainFrameUrl = url;
                NativeLog.log(
                        "webview",
                        "主文档加载失败 url="
                                + briefUrl(url)
                                + " code="
                                + code
                                + " desc="
                                + desc
                                + " debugServer="
                                + hasDebugServerUrl());
                showLoadErrorDialog(url, "错误码 " + code + (desc.isEmpty() ? "" : " " + desc));
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                super.onReceivedHttpError(view, request, errorResponse);
                if (request == null || !request.isForMainFrame()) return;
                int status = errorResponse == null ? 0 : errorResponse.getStatusCode();
                if (status < 400) return;
                mainFrameLoadFailed = true;
                String url = request.getUrl() == null ? "" : request.getUrl().toString();
                failedMainFrameUrl = url;
                NativeLog.log(
                        "webview",
                        "主文档 HTTP 错误 url="
                                + briefUrl(url)
                                + " status="
                                + status
                                + " debugServer="
                                + hasDebugServerUrl());
                showLoadErrorDialog(url, "HTTP " + status);
            }
        });
        NativeLog.log("app", "已安装加载失败提示 WebViewClient");
    }

    private boolean hasDebugServerUrl() {
        String url = getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE).getString(PREF_DEBUG_SERVER_URL, "");
        return url != null && !url.isEmpty();
    }

    private void startDebugLoadWatchdog(String url) {
        cancelDebugLoadWatchdog();
        Runnable task = () -> {
            debugLoadTimeoutTask = null;
            if (debugLoadCommitted || mainFrameLoadFailed) return;
            NativeLog.log(
                    "webview",
                    "调试页面加载超时（"
                            + DEBUG_LOAD_TIMEOUT_MS
                            + "ms）url="
                            + briefUrl(url)
                            + " debugServer="
                            + hasDebugServerUrl());
            showLoadErrorDialog(url, "加载超时");
        };
        debugLoadTimeoutTask = task;
        mainHandler.postDelayed(task, DEBUG_LOAD_TIMEOUT_MS);
    }

    private void cancelDebugLoadWatchdog() {
        if (debugLoadTimeoutTask != null) {
            mainHandler.removeCallbacks(debugLoadTimeoutTask);
            debugLoadTimeoutTask = null;
        }
    }

    private void dismissLoadErrorDialog(String source) {
        if (loadErrorDialog == null) return;
        NativeLog.log("webview", "页面已恢复，关闭加载失败提示，来源=" + source);
        AlertDialog dialog = loadErrorDialog;
        loadErrorDialog = null;
        dialog.dismiss();
    }

    /** 加载失败提示：确认同一局域网 / 开发服务是否启动，并提供重试与恢复内置页面 */
    private void showLoadErrorDialog(String url, String detail) {
        cancelDebugLoadWatchdog();
        if (isFinishing() || isDestroyed()) {
            NativeLog.log("webview", "页面已销毁，跳过加载失败提示");
            return;
        }
        if (loadErrorDialog != null && loadErrorDialog.isShowing()) {
            NativeLog.log("webview", "加载失败提示已在显示，跳过重复弹窗");
            return;
        }
        hideNativeSplash("load-error");
        boolean debugServer = hasDebugServerUrl();
        String serverUrl = getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE)
                .getString(PREF_DEBUG_SERVER_URL, "");
        String title = debugServer ? "无法加载调试页面" : "页面加载失败";
        String message = debugServer
                ? "无法连接到调试服务：\n"
                        + serverUrl
                        + "\n\n原因："
                        + detail
                        + "\n\n请确认手机与电脑处于同一局域网，且电脑上的开发服务已启动、地址填写正确。\n也可以恢复到内置页面。"
                : "页面资源加载失败：" + detail + "\n请稍后重试。";
        NativeLog.log(
                "webview",
                "弹出加载失败提示 title="
                        + title
                        + " url="
                        + briefUrl(url)
                        + " detail="
                        + detail
                        + " debugServer="
                        + debugServer);
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton("重试", (d, which) -> {
                    NativeLog.log("webview", "用户选择重试，重新加载 url=" + briefUrl(url));
                    recreate();
                })
                .setNegativeButton("关闭", (d, which) -> NativeLog.log("webview", "用户关闭加载失败提示"))
                .setOnDismissListener(d -> {
                    if (loadErrorDialog == d) loadErrorDialog = null;
                });
        if (debugServer) {
            builder.setNeutralButton("恢复内置页面", (d, which) -> {
                NativeLog.log("webview", "用户选择恢复内置页面，当前调试地址=" + serverUrl);
                clearDebugServerUrlAndReload();
            });
        }
        AlertDialog dialog = builder.create();
        dialog.setCanceledOnTouchOutside(false);
        loadErrorDialog = dialog;
        dialog.show();
    }

    private void setupWebHostBridge() {
        if (webHostBridgeAdded || getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        webView.addJavascriptInterface(new WebHostBridge(), "MahjongHost");
        webHostBridgeAdded = true;
        NativeLog.log("app", "MahjongHost bridge added");
    }

    private void setupWebViewLogging() {
        if (getBridge() == null) return;
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                NativeLog.log("webview", "onPageStarted " + briefUrl(webView));
            }

            @Override
            public void onPageCommitVisible(WebView webView, String url) {
                NativeLog.log("webview", "onPageCommitVisible " + briefUrl(url));
            }

            @Override
            public void onPageLoaded(WebView webView) {
                NativeLog.log("webview", "onPageLoaded " + briefUrl(webView));
            }

            @Override
            public void onReceivedError(WebView webView) {
                NativeLog.log("webview", "onReceivedError " + briefUrl(webView));
            }
        });
    }

    private String briefUrl(WebView webView) {
        return webView == null ? "" : briefUrl(webView.getUrl());
    }

    private String briefUrl(String url) {
        if (url == null) return "";
        return url.length() > 120 ? url.substring(0, 120) + "…" : url;
    }

    /** 暴露给 Web 的轻量桥：转发调试日志与首帧就绪信号（供原生启动层淡出） */
    private final class WebHostBridge {
        @JavascriptInterface
        public void log(String message) {
            if (message != null) NativeLog.log("web", message);
        }

        @JavascriptInterface
        public void splashReady() {
            hideNativeSplash("web");
        }
    }

    private void logAppInfo() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            long versionCode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode;
            NativeLog.log(
                    "app",
                    "version="
                            + info.versionName
                            + "("
                            + versionCode
                            + ") debuggable="
                            + isDebuggable()
                            + " sdk="
                            + Build.VERSION.SDK_INT);
        } catch (Exception e) {
            NativeLog.log("app", "读取应用版本失败：" + e);
        }
    }

    @Override
    public void onDestroy() {
        cancelDebugLoadWatchdog();
        if (loadErrorDialog != null) {
            NativeLog.log("webview", "Activity 销毁，关闭加载失败提示");
            loadErrorDialog.dismiss();
            loadErrorDialog = null;
        }
        if (appUpdater != null) appUpdater.destroy();
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (appUpdater != null && appUpdater.onActivityResult(requestCode)) return;
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onResume() {
        super.onResume();
        // 从后台/多任务切回时系统会恢复系统栏，这里重新进入沉浸式全屏
        applyImmersiveMode("resume");
        if (!isDebuggable()) return;
        if (sensorManager == null) {
            sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        }
        if (accelerometer == null && sensorManager != null) {
            accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        }
        if (sensorManager != null && accelerometer != null) {
            sensorManager.registerListener(shakeListener, accelerometer, SensorManager.SENSOR_DELAY_UI);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // 弹窗关闭、下拉通知栏后返回等重新获得焦点时再次隐藏系统栏
        if (hasFocus) applyImmersiveMode("focus");
    }

    @Override
    public void onPause() {
        super.onPause();
        if (sensorManager != null) {
            sensorManager.unregisterListener(shakeListener);
        }
        if (debugDialog != null && debugDialog.isShowing()) {
            debugDialog.dismiss();
        }
    }

    /**
     * 接管窗口 Insets：WebView 铺满全屏（含刘海/状态栏区域），仅用下内边距避开输入法；
     * 系统栏与刘海安全区以 CSS 变量 --safe-area-inset-* 注入页面，由 Web 侧自行避让。
     * 旧版 WebView（<140）不支持 env(safe-area-inset-*)，必须由原生注入。
     */
    private void setupEdgeToEdgeInsets() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams params = getWindow().getAttributes();
            params.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(params);
        }
        View decorView = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, insets) -> {
            Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            safeInsetLeftPx = bars.left;
            safeInsetRightPx = bars.right;
            if (nativeSplashView != null) {
                nativeSplashView.setSafeInsets(safeInsetLeftPx, safeInsetRightPx);
            }
            boolean keyboardVisible = insets.isVisible(WindowInsetsCompat.Type.ime());
            float density = getResources().getDisplayMetrics().density;
            safeInsetTopCss = toCssPx(bars.top, density);
            safeInsetRightCss = toCssPx(bars.right, density);
            safeInsetLeftCss = toCssPx(bars.left, density);
            int bottomPx = keyboardVisible ? Math.max(0, bars.bottom - ime.bottom) : bars.bottom;
            safeInsetBottomCss = toCssPx(bottomPx, density);
            v.setPadding(0, 0, 0, keyboardVisible ? ime.bottom : 0);
            injectSafeAreaCss();
            if (!keyboardVisible && insets.isVisible(WindowInsetsCompat.Type.systemBars())) {
                // 状态栏/导航栏被系统重新拉出（切后台返回、顶边下拉等）时再次隐藏
                v.post(() -> applyImmersiveMode("insets"));
            }
            return new WindowInsetsCompat.Builder(insets)
                    .setInsets(
                            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                            Insets.of(0, 0, 0, 0))
                    .build();
        });
        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    injectSafeAreaCss();
                }

                @Override
                public void onPageLoaded(WebView webView) {
                    injectSafeAreaCss();
                }
            });
        }
        decorView.requestApplyInsets();
    }

    /**
     * 进入沉浸式全屏：隐藏状态栏/导航栏，顶边下滑最多只允许系统栏短暂浮出并自动收起，
     * 不展开通知中心；仅隐藏 systemBars，不影响输入法弹起与安全区注入。
     */
    private void applyImmersiveMode(String reason) {
        View decorView = getWindow().getDecorView();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), decorView);
        if (controller == null) {
            NativeLog.log("immersive", "controller=null, skip (" + reason + ")");
            return;
        }
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
        NativeLog.log("immersive", "hide systemBars (" + reason + ")");
    }

    private void injectSafeAreaCss() {
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        String script = String.format(
                Locale.US,
                "try{var s=document.documentElement.style;"
                        + "s.setProperty('--safe-area-inset-top','%dpx');"
                        + "s.setProperty('--safe-area-inset-right','%dpx');"
                        + "s.setProperty('--safe-area-inset-bottom','%dpx');"
                        + "s.setProperty('--safe-area-inset-left','%dpx');}catch(e){}",
                safeInsetTopCss,
                safeInsetRightCss,
                safeInsetBottomCss,
                safeInsetLeftCss);
        webView.evaluateJavascript(script, null);
    }

    private static int toCssPx(int px, float density) {
        return (int) Math.ceil(px / density);
    }

    @Override
    public void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (applyDebugServerUrlFromIntent(intent)) {
            setIntent(intent);
            recreate();
        }
    }

    private boolean isDebuggable() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    /** 处理 adb 传入的调试地址：--es debug_server_url http://<ip>:5173 或 local（恢复内置资源） */
    private boolean applyDebugServerUrlFromIntent(Intent intent) {
        if (!isDebuggable() || intent == null) return false;
        String raw = intent.getStringExtra(EXTRA_DEBUG_SERVER_URL);
        if (raw == null) return false;
        intent.removeExtra(EXTRA_DEBUG_SERVER_URL);
        String value = raw.trim();
        SharedPreferences prefs = getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE);
        if (value.isEmpty() || DEBUG_SERVER_LOCAL.equalsIgnoreCase(value)) {
            return prefs.edit().remove(PREF_DEBUG_SERVER_URL).commit();
        }
        return prefs.edit().putString(PREF_DEBUG_SERVER_URL, normalizeServerUrl(value)).commit();
    }

    /**
     * 覆盖 Capacitor 的 server.url：不能直接 webView.loadUrl，否则非 app origin 的页面拿不到 Bridge。
     * 这里把 assets 里的 capacitor.config.json 复制到 files 目录并注入 server.url，再交给 Bridge。
     */
    private void applyDebugServerConfig() {
        if (!isDebuggable()) return;
        SharedPreferences prefs = getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE);
        String serverUrl = prefs.getString(PREF_DEBUG_SERVER_URL, null);
        if (serverUrl == null || serverUrl.isEmpty()) return;
        try {
            JSONObject json = new JSONObject(readAssetText("capacitor.config.json"));
            JSONObject server = json.optJSONObject("server");
            if (server == null) {
                server = new JSONObject();
                json.put("server", server);
            }
            server.put("url", serverUrl);
            server.put("cleartext", true);

            File debugConfigDir = new File(getFilesDir(), "debug-capacitor");
            if (!debugConfigDir.exists() && !debugConfigDir.mkdirs()) {
                throw new IllegalStateException("无法创建调试配置目录");
            }
            File debugConfigFile = new File(debugConfigDir, "capacitor.config.json");
            try (FileOutputStream out = new FileOutputStream(debugConfigFile)) {
                out.write(json.toString().getBytes(StandardCharsets.UTF_8));
            }
            CapConfig debugConfig = CapConfig.loadFromFile(this, debugConfigDir.getAbsolutePath());
            if (!serverUrl.equals(debugConfig.getServerUrl())) {
                throw new IllegalStateException("调试配置解析失败");
            }
            config = debugConfig;
            NativeLog.log("app", "调试 Web 资源地址生效：" + serverUrl);
        } catch (Exception e) {
            // 调试地址配置异常时回退内置资源，避免应用无法启动
            NativeLog.log("app", "调试 Web 资源地址配置异常，回退内置页面：" + e);
            prefs.edit().remove(PREF_DEBUG_SERVER_URL).apply();
        }
    }

    private void showDebugServerDialog() {
        if (!isDebuggable()) return;
        if (debugDialog != null && debugDialog.isShowing()) return;
        SharedPreferences prefs = getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE);
        String current = prefs.getString(PREF_DEBUG_SERVER_URL, "");
        float density = getResources().getDisplayMetrics().density;
        int padding = (int) (20 * density);
        NativeLog.log("app", "摇一摇打开调试弹窗");

        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine(true);
        input.setHint("http://192.168.1.10:5173");
        input.setText(current);
        input.setSelection(input.getText().length());

        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(padding, (int) (8 * density), padding, 0);
        container.addView(input);

        LinearLayout actionRow = new LinearLayout(this);
        actionRow.setOrientation(LinearLayout.HORIZONTAL);
        Button copyLogsBtn = new Button(this);
        copyLogsBtn.setText("复制 APP 日志（" + NativeLog.count() + " 条）");
        copyLogsBtn.setAllCaps(false);
        copyLogsBtn.setOnClickListener(v -> copyNativeLogs());
        Button checkUpdateBtn = new Button(this);
        checkUpdateBtn.setText("检查更新");
        checkUpdateBtn.setAllCaps(false);
        checkUpdateBtn.setOnClickListener(v -> {
            NativeLog.log("app", "手动触发检查更新");
            if (appUpdater != null) appUpdater.checkForUpdate();
        });
        actionRow.addView(copyLogsBtn, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        actionRow.addView(
                checkUpdateBtn, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rowParams.topMargin = (int) (8 * density);
        container.addView(actionRow, rowParams);

        String message = current.isEmpty()
                ? "当前使用内置页面。输入电脑上 Vite 开发服务地址（需与手机处于同一局域网）。"
                : "当前：" + current + "\n输入新的 Vite 开发服务地址，或恢复内置页面。";
        debugDialog = new AlertDialog.Builder(this)
                .setTitle("调试：Web 资源地址")
                .setMessage(message)
                .setView(container)
                .setPositiveButton("加载", (dialog, which) -> {
                    String raw = input.getText().toString().trim();
                    if (raw.isEmpty()) {
                        clearDebugServerUrlAndReload();
                        return;
                    }
                    String normalized = normalizeServerUrl(raw);
                    NativeLog.log("app", "用户切换调试 Web 资源地址：" + normalized);
                    prefs.edit().putString(PREF_DEBUG_SERVER_URL, normalized).commit();
                    recreate();
                })
                .setNeutralButton("恢复内置", (dialog, which) -> clearDebugServerUrlAndReload())
                .setNegativeButton("取消", null)
                .create();
        debugDialog.show();
    }

    private void clearDebugServerUrlAndReload() {
        NativeLog.log("app", "恢复内置页面并移除调试 Web 资源地址");
        getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE).edit().remove(PREF_DEBUG_SERVER_URL).commit();
        recreate();
    }

    private void copyNativeLogs() {
        ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null) {
            Toast.makeText(this, "剪贴板不可用", Toast.LENGTH_SHORT).show();
            return;
        }
        clipboard.setPrimaryClip(ClipData.newPlainText("mahjong-app-log", NativeLog.dump()));
        Toast.makeText(this, "APP 日志已复制（" + NativeLog.count() + " 条）", Toast.LENGTH_SHORT).show();
    }

    private String readAssetText(String name) throws Exception {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int len;
            while ((len = in.read(buffer)) != -1) {
                out.write(buffer, 0, len);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String normalizeServerUrl(String url) {
        String normalized = url.trim();
        if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
            normalized = "http://" + normalized;
        }
        while (normalized.endsWith("/")) {
            normalized = normalized.substring(0, normalized.length() - 1);
        }
        return normalized;
    }

    /** Android 17 (API 37) 起访问局域网需要运行时权限，首次启动时申请 */
    private void requestLocalNetworkPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 37) return;
        if (checkSelfPermission(PERMISSION_ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[] { PERMISSION_ACCESS_LOCAL_NETWORK }, REQUEST_LOCAL_NETWORK);
    }
}
