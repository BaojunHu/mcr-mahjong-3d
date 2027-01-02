package com.mcr.mahjong3d;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.FileProvider;
import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import javax.net.ssl.SSLException;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 整包自动更新：从 GitHub Release 获取 update.json，下载并校验 APK 后拉起系统安装。
 * 检查与下载都在后台线程执行，所有分支均写入 NativeLog 并通过 Listener 通知 Web 展示提示弹窗。
 */
class AppUpdater {

    private static final String MANIFEST_URL =
            "https://github.com/BaojunHu/mcr-mahjong-3d/releases/latest/download/update.json";
    private static final String APK_MIME_TYPE = "application/vnd.android.package-archive";
    private static final int REQUEST_INSTALL_PERMISSION = 9502;
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 8000;
    private static final int READ_TIMEOUT_MS = 15000;
    private static final int DOWNLOAD_CONNECT_TIMEOUT_MS = 8000;
    private static final int DOWNLOAD_READ_TIMEOUT_MS = 30000;
    /** 单次检查更新的整体超时上限，避免重定向/慢响应导致界面长时间停在“检查中” */
    private static final long CHECK_OVERALL_TIMEOUT_MS = 20000;
    private static final int MAX_MANIFEST_CHARS = 64 * 1024;
    private static final int DOWNLOAD_BUFFER_SIZE = 64 * 1024;
    private static final long PROGRESS_UPDATE_INTERVAL_MS = 200;
    private static final int MANIFEST_LOG_LIMIT = 500;

    interface Listener {
        void onUpdateEvent(String eventJson);
    }

    private final Activity activity;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean destroyed;
    private boolean checking;
    private boolean downloading;
    private int attemptSeq;
    private int activeAttempt = -1;
    private long activeCheckStartedElapsed;
    private Runnable pendingTimeoutTask;
    private UpdateInfo latestInfo;
    private UpdateInfo pendingInstallInfo;
    private AlertDialog progressDialog;
    private ProgressBar progressBar;
    private TextView progressText;

    private final Object stateLock = new Object();
    private UpdateState state = new UpdateState();
    private volatile Listener listener;

    AppUpdater(Activity activity) {
        this.activity = activity;
        boolean debugBuild = isDebuggable();
        long versionCode = getCurrentVersionCode();
        String versionName = getCurrentVersionName();
        synchronized (stateLock) {
            state.debuggable = debugBuild;
            state.sdkInt = Build.VERSION.SDK_INT;
            state.currentVersionCode = versionCode;
            state.currentVersionName = versionName;
        }
        NativeLog.log(
                "update",
                "初始化 AppUpdater version="
                        + versionName
                        + "("
                        + versionCode
                        + ") debug="
                        + debugBuild
                        + " sdk="
                        + Build.VERSION.SDK_INT
                        + " manifest="
                        + MANIFEST_URL);
    }

    void setListener(Listener listener) {
        this.listener = listener;
    }

    /** 启动/手动检查版本，发现新版本时通知 Web 弹窗提示；debug 包仅提示不安装 */
    void checkForUpdate(String trigger) {
        if (destroyed) {
            NativeLog.log("update", "忽略检查：Activity 已销毁 trigger=" + trigger);
            return;
        }
        if (downloading) {
            NativeLog.log("update", "已有下载/安装任务进行中，跳过本次检查 trigger=" + trigger);
            emitEvent("checking_skipped");
            return;
        }
        if (checking) {
            NativeLog.log("update", "已有检查任务进行中，跳过本次触发 trigger=" + trigger);
            if ("manual".equals(trigger)) {
                synchronized (stateLock) {
                    state.trigger = "manual";
                }
                NativeLog.log("update", "update#" + activeAttempt + " 升级为手动检查（结果返回时弹出提示）");
            }
            emitEvent("checking");
            return;
        }
        attemptSeq += 1;
        final int attempt = attemptSeq;
        activeAttempt = attempt;
        checking = true;
        latestInfo = null;
        long startedElapsed = SystemClock.elapsedRealtime();
        activeCheckStartedElapsed = startedElapsed;
        boolean debugBuild = isDebuggable();
        long currentVersionCode = getCurrentVersionCode();
        String currentVersionName = getCurrentVersionName();
        synchronized (stateLock) {
            state = new UpdateState();
            state.status = "checking";
            state.stage = "check";
            state.trigger = trigger;
            state.attempt = attempt;
            state.currentVersionCode = currentVersionCode;
            state.currentVersionName = currentVersionName;
            state.debuggable = debugBuild;
            state.sdkInt = Build.VERSION.SDK_INT;
            state.message = "正在检查更新…";
            state.elapsedMs = 0;
            state.progress = -1;
            state.updatedAt = System.currentTimeMillis();
        }
        NativeLog.log(
                "update",
                "update#"
                        + attempt
                        + " 开始检查 trigger="
                        + trigger
                        + " debug="
                        + debugBuild
                        + " currentVersion="
                        + currentVersionName
                        + "("
                        + currentVersionCode
                        + ") overallTimeout="
                        + CHECK_OVERALL_TIMEOUT_MS
                        + "ms");
        logNetworkState("update#" + attempt);
        emitEvent("checking");
        final Runnable timeoutTask = () -> onCheckTimeout(attempt);
        pendingTimeoutTask = timeoutTask;
        mainHandler.postDelayed(timeoutTask, CHECK_OVERALL_TIMEOUT_MS);
        try {
            executor.execute(() -> runCheckAttempt(attempt, trigger, startedElapsed));
        } catch (RejectedExecutionException e) {
            NativeLog.log(
                    "update",
                    "update#" + attempt + " 提交后台检查任务失败：" + describeError(e));
            finishCheckFailed(
                    attempt,
                    trigger,
                    "unknown",
                    "无法启动检查任务，请重启应用后重试",
                    0,
                    startedElapsed,
                    e);
        }
    }

    private void runCheckAttempt(int attempt, String trigger, long startedElapsed) {
        String tag = "update#" + attempt;
        NativeLog.log("update", tag + " 后台检查线程启动 trigger=" + trigger);
        CheckResult result = fetchManifest(tag, startedElapsed);
        if (destroyed) {
            NativeLog.log("update", tag + " 检查完成但 Activity 已销毁，丢弃结果");
            return;
        }
        activity.runOnUiThread(() -> {
            if (destroyed) {
                NativeLog.log("update", tag + " 回到主线程时 Activity 已销毁，丢弃结果");
                return;
            }
            if (attempt != activeAttempt || !checking) {
                NativeLog.log("update", tag + " 回到主线程时任务已超时或被新任务取代，忽略结果");
                return;
            }
            checking = false;
            activeAttempt = -1;
            cancelPendingTimeout();
            long elapsed = SystemClock.elapsedRealtime() - startedElapsed;
            if (!result.ok) {
                String errorType = result.errorType;
                int httpStatus = result.httpStatus;
                String message = result.message;
                synchronized (stateLock) {
                    state.status = "failed";
                    state.stage = "check";
                    state.trigger = trigger;
                    state.attempt = attempt;
                    state.errorType = errorType;
                    state.httpStatus = httpStatus;
                    state.message = message;
                    state.elapsedMs = elapsed;
                    state.progress = -1;
                    state.updatedAt = System.currentTimeMillis();
                }
                NativeLog.log(
                        "update",
                        tag
                                + " 检查失败 type="
                                + errorType
                                + " http="
                                + httpStatus
                                + " elapsed="
                                + elapsed
                                + "ms msg="
                                + message);
                emitEvent("failed");
                return;
            }
            UpdateInfo info = result.info;
            long currentVersionCode = getCurrentVersionCode();
            String currentVersionName = getCurrentVersionName();
            synchronized (stateLock) {
                state.currentVersionCode = currentVersionCode;
                state.currentVersionName = currentVersionName;
                state.latestVersionCode = info.versionCode;
                state.latestVersionName = info.versionName;
                state.latestNotes = info.notes;
                state.apkUrl = info.apkUrl;
                state.elapsedMs = elapsed;
                state.updatedAt = System.currentTimeMillis();
            }
            if (info.versionCode <= currentVersionCode) {
                latestInfo = null;
                synchronized (stateLock) {
                    state.status = "up_to_date";
                    state.stage = "check";
                    state.message = "当前已是最新版本（" + currentVersionName + "）";
                    state.errorType = "";
                    state.httpStatus = 0;
                    state.progress = -1;
                    state.promptShown = false;
                }
                NativeLog.log(
                        "update",
                        tag
                                + " 已是最新版本 current="
                                + currentVersionCode
                                + " remote="
                                + info.versionCode
                                + " elapsed="
                                + elapsed
                                + "ms");
                emitEvent("up_to_date");
                return;
            }
            latestInfo = info;
            synchronized (stateLock) {
                state.status = "available";
                state.stage = "check";
                state.message = "发现新版本 " + info.versionName;
                state.errorType = "";
                state.httpStatus = 0;
                state.progress = -1;
                state.promptShown = false;
            }
            NativeLog.log(
                    "update",
                    tag
                            + " 发现新版本 current="
                            + currentVersionCode
                            + " remote="
                            + info.versionCode
                            + " name="
                            + info.versionName
                            + " elapsed="
                            + elapsed
                            + "ms");
            emitEvent("available");
        });
    }

    private void onCheckTimeout(int attempt) {
        if (destroyed) return;
        if (!checking || attempt != activeAttempt) {
            NativeLog.log("update", "update#" + attempt + " 超时回调已失效（检查已完成或已取消）");
            return;
        }
        long elapsed = SystemClock.elapsedRealtime() - activeCheckStartedElapsed;
        activeAttempt = -1;
        checking = false;
        pendingTimeoutTask = null;
        String trigger;
        synchronized (stateLock) {
            trigger = state.trigger;
            state.status = "failed";
            state.stage = "check";
            state.errorType = "timeout";
            state.httpStatus = 0;
            state.message = "检查更新超时，请检查网络后重试";
            state.elapsedMs = elapsed;
            state.progress = -1;
            state.updatedAt = System.currentTimeMillis();
        }
        NativeLog.log(
                "update",
                "update#"
                        + attempt
                        + " 检查整体超时（"
                        + CHECK_OVERALL_TIMEOUT_MS
                        + "ms），放弃等待 trigger="
                        + trigger
                        + " elapsed="
                        + elapsed
                        + "ms");
        emitEvent("failed");
    }

    private void finishCheckFailed(
            int attempt,
            String trigger,
            String errorType,
            String message,
            int httpStatus,
            long startedElapsed,
            Throwable cause) {
        if (destroyed) {
            NativeLog.log("update", "update#" + attempt + " 失败回调时 Activity 已销毁，忽略");
            if (attempt == activeAttempt) checking = false;
            return;
        }
        if (attempt != activeAttempt) {
            NativeLog.log("update", "update#" + attempt + " 失败结果已过期，忽略");
            return;
        }
        checking = false;
        activeAttempt = -1;
        cancelPendingTimeout();
        long elapsed = SystemClock.elapsedRealtime() - startedElapsed;
        synchronized (stateLock) {
            state.status = "failed";
            state.stage = "check";
            state.trigger = trigger;
            state.attempt = attempt;
            state.errorType = errorType;
            state.httpStatus = httpStatus;
            state.message = message;
            state.elapsedMs = elapsed;
            state.progress = -1;
            state.updatedAt = System.currentTimeMillis();
        }
        NativeLog.log(
                "update",
                "update#"
                        + attempt
                        + " 检查失败 type="
                        + errorType
                        + " http="
                        + httpStatus
                        + " elapsed="
                        + elapsed
                        + "ms msg="
                        + message
                        + (cause != null ? " detail=" + describeError(cause) : ""));
        emitEvent("failed");
    }

    /** 由 Activity.onActivityResult 转发，返回 true 表示已消费 */
    boolean onActivityResult(int requestCode) {
        if (requestCode != REQUEST_INSTALL_PERMISSION || pendingInstallInfo == null) return false;
        UpdateInfo info = pendingInstallInfo;
        pendingInstallInfo = null;
        boolean granted = canInstallPackages();
        NativeLog.log("update", "返回安装未知应用授权页，已授权=" + granted);
        if (granted) {
            downloadAndInstall(info);
        } else {
            NativeLog.log("update", "未授予安装未知应用权限，取消更新");
            setInstallFailed("permission", "未授予安装未知应用权限，无法自动更新", null);
            toast("请允许本应用安装未知应用后重试");
        }
        return true;
    }

    void destroy() {
        destroyed = true;
        cancelPendingTimeout();
        dismissProgressDialog();
        executor.shutdownNow();
        NativeLog.log("update", "AppUpdater 销毁，取消未完成的检查/下载任务");
    }

    /** 客户端已展示“发现新版本”弹窗后标记，避免重连/刷新重复弹出 */
    void markPromptShown() {
        synchronized (stateLock) {
            if ("available".equals(state.status) && !state.promptShown) {
                state.promptShown = true;
                NativeLog.log("update", "update#" + state.attempt + " 客户端已展示更新提示");
            }
        }
    }

    boolean hasAvailableUpdate() {
        return latestInfo != null;
    }

    /** Web 弹窗点击“立即更新”后调用 */
    void installLatest() {
        if (destroyed) {
            NativeLog.log("update", "忽略安装：Activity 已销毁");
            return;
        }
        UpdateInfo info = latestInfo;
        if (info == null) {
            NativeLog.log("update", "无法开始安装：尚未发现可用新版本（latestInfo=null）");
            return;
        }
        NativeLog.log(
                "update",
                "收到 Web 安装指令 versionName=" + info.versionName + " versionCode=" + info.versionCode);
        startInstall(info);
    }

    String getStateJson() {
        return buildStateObject().toString();
    }

    String getVersionInfoJson() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("versionName", getCurrentVersionName());
            obj.put("versionCode", getCurrentVersionCode());
            obj.put("debuggable", isDebuggable());
            obj.put("sdkInt", Build.VERSION.SDK_INT);
            obj.put("packageName", activity.getPackageName());
        } catch (JSONException e) {
            NativeLog.log("update", "序列化版本信息失败：" + describeError(e));
        }
        return obj.toString();
    }

    private JSONObject buildStateObject() {
        JSONObject obj = new JSONObject();
        synchronized (stateLock) {
            try {
                obj.put("status", state.status);
                obj.put("stage", state.stage);
                obj.put("trigger", state.trigger);
                obj.put("attempt", state.attempt);
                obj.put("currentVersionCode", state.currentVersionCode);
                obj.put("currentVersionName", state.currentVersionName);
                obj.put("latestVersionCode", state.latestVersionCode);
                obj.put("latestVersionName", state.latestVersionName);
                obj.put("latestNotes", state.latestNotes);
                obj.put("apkUrl", state.apkUrl);
                obj.put("message", state.message);
                obj.put("errorType", state.errorType);
                obj.put("httpStatus", state.httpStatus);
                obj.put("elapsedMs", state.elapsedMs);
                obj.put("progress", state.progress);
                obj.put("promptShown", state.promptShown);
                obj.put("debuggable", state.debuggable);
                obj.put("sdkInt", state.sdkInt);
                obj.put("updatedAt", state.updatedAt);
            } catch (JSONException e) {
                NativeLog.log("update", "序列化更新状态失败：" + describeError(e));
            }
        }
        return obj;
    }

    private void emitEvent(String event) {
        Listener current = listener;
        JSONObject obj = buildStateObject();
        try {
            obj.put("event", event);
        } catch (JSONException e) {
            NativeLog.log("update", "写入更新事件类型失败：" + describeError(e));
        }
        final String json = obj.toString();
        NativeLog.log("update", "推送更新事件 event=" + event + " state=" + json);
        if (current == null) return;
        if (Looper.myLooper() == Looper.getMainLooper()) {
            if (!destroyed) current.onUpdateEvent(json);
        } else {
            activity.runOnUiThread(() -> {
                if (!destroyed) current.onUpdateEvent(json);
            });
        }
    }

    private void cancelPendingTimeout() {
        if (pendingTimeoutTask != null) {
            mainHandler.removeCallbacks(pendingTimeoutTask);
            pendingTimeoutTask = null;
        }
    }

    private void logNetworkState(String tag) {
        try {
            ConnectivityManager cm =
                    (ConnectivityManager) activity.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) {
                NativeLog.log("update", tag + " 网络状态：ConnectivityManager 不可用");
                return;
            }
            Network active = cm.getActiveNetwork();
            if (active == null) {
                NativeLog.log("update", tag + " 网络状态：activeNetwork=null（当前无可用网络）");
                return;
            }
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            boolean hasInternet =
                    caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            boolean validated =
                    caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
            boolean wifi =
                    caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
            boolean cellular =
                    caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
            boolean vpn =
                    caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN);
            NativeLog.log(
                    "update",
                    tag
                            + " 网络状态 hasInternet="
                            + hasInternet
                            + " validated="
                            + validated
                            + " wifi="
                            + wifi
                            + " cellular="
                            + cellular
                            + " notVpn="
                            + vpn);
        } catch (Exception e) {
            NativeLog.log("update", tag + " 读取网络状态异常：" + describeError(e));
        }
    }

    private CheckResult fetchManifest(String tag, long startedElapsed) {
        HttpURLConnection conn = null;
        try {
            ConnectivityManager cm =
                    (ConnectivityManager) activity.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active == null) {
                    NativeLog.log("update", tag + " 无可用网络（activeNetwork=null），提前失败");
                    return CheckResult.fail("network", "当前无网络连接，请检查网络后重试", 0);
                }
                NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                boolean hasInternet =
                        caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                if (!hasInternet) {
                    NativeLog.log("update", tag + " 当前网络不具备 INTERNET 能力，提前失败");
                    return CheckResult.fail("network", "当前无网络连接，请检查网络后重试", 0);
                }
            }
            long deadlineElapsed = startedElapsed + CHECK_OVERALL_TIMEOUT_MS;
            conn = openConnection(MANIFEST_URL, tag, deadlineElapsed, CONNECT_TIMEOUT_MS, READ_TIMEOUT_MS);
            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader =
                    new BufferedReader(
                            new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                char[] buffer = new char[1024];
                int len;
                while ((len = reader.read(buffer)) != -1) {
                    sb.append(buffer, 0, len);
                    if (sb.length() > MAX_MANIFEST_CHARS) {
                        throw new ManifestException("版本清单过大（>" + MAX_MANIFEST_CHARS + " 字符）");
                    }
                }
            }
            String raw = sb.toString();
            NativeLog.log(
                    "update",
                    tag
                            + " 清单响应 chars="
                            + raw.length()
                            + " body="
                            + truncate(raw.replace('\r', ' ').replace('\n', ' '), MANIFEST_LOG_LIMIT));
            if (TextUtils.isEmpty(raw.trim())) {
                throw new ManifestException("版本清单为空");
            }
            JSONObject json = new JSONObject(raw);
            UpdateInfo info = new UpdateInfo();
            info.versionCode = json.optInt("versionCode", 0);
            info.versionName = json.optString("versionName", "");
            info.apkUrl = json.optString("apkUrl", "");
            info.sha256 = json.optString("sha256", "").trim().toLowerCase(Locale.ROOT);
            info.notes = json.optString("notes", "");
            NativeLog.log(
                    "update",
                    tag
                            + " 清单字段 versionCode="
                            + info.versionCode
                            + " versionName="
                            + info.versionName
                            + " apkUrl="
                            + info.apkUrl
                            + " sha256="
                            + (info.sha256.isEmpty()
                                    ? "(空)"
                                    : info.sha256.substring(0, Math.min(12, info.sha256.length()))
                                            + "…len="
                                            + info.sha256.length())
                            + " notesLen="
                            + info.notes.length());
            if (info.versionCode <= 0) {
                throw new ManifestException("versionCode 无效：" + info.versionCode);
            }
            if (TextUtils.isEmpty(info.versionName)) {
                info.versionName = String.valueOf(info.versionCode);
            }
            if (TextUtils.isEmpty(info.apkUrl)
                    || !(info.apkUrl.startsWith("http://") || info.apkUrl.startsWith("https://"))) {
                throw new ManifestException("apkUrl 无效：" + info.apkUrl);
            }
            if (!info.sha256.matches("[0-9a-f]{64}")) {
                throw new ManifestException("sha256 格式无效（长度 " + info.sha256.length() + "）");
            }
            NativeLog.log(
                    "update",
                    tag
                            + " 清单解析成功 elapsed="
                            + (SystemClock.elapsedRealtime() - startedElapsed)
                            + "ms");
            return CheckResult.ok(info);
        } catch (Exception e) {
            int httpStatus = e instanceof HttpStatusException ? ((HttpStatusException) e).statusCode : 0;
            String errorType = classifyCheckError(e);
            String message = userMessageForCheckError(errorType, httpStatus, e);
            NativeLog.log(
                    "update",
                    tag
                            + " 拉取版本清单失败 type="
                            + errorType
                            + " http="
                            + httpStatus
                            + " elapsed="
                            + (SystemClock.elapsedRealtime() - startedElapsed)
                            + "ms detail="
                            + describeError(e));
            return CheckResult.fail(errorType, message, httpStatus);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private HttpURLConnection openConnection(
            String urlString,
            String tag,
            long deadlineElapsed,
            int connectTimeoutMs,
            int readTimeoutMs)
            throws IOException {
        URL current = new URL(urlString);
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            long remaining =
                    deadlineElapsed > 0
                            ? deadlineElapsed - SystemClock.elapsedRealtime()
                            : Long.MAX_VALUE;
            if (remaining <= 0) {
                throw new SocketTimeoutException("已超过请求总时限");
            }
            int connectTimeout = (int) Math.max(1000, Math.min(connectTimeoutMs, remaining));
            int readTimeout = (int) Math.max(1000, Math.min(readTimeoutMs, remaining));
            HttpURLConnection conn = (HttpURLConnection) current.openConnection();
            conn.setConnectTimeout(connectTimeout);
            conn.setReadTimeout(readTimeout);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", "mcr-mahjong-3d-updater");
            NativeLog.log(
                    "update",
                    tag
                            + " 请求["
                            + i
                            + "] "
                            + current
                            + " connectTimeout="
                            + connectTimeout
                            + "ms readTimeout="
                            + readTimeout
                            + "ms");
            long hopStart = SystemClock.elapsedRealtime();
            int code;
            try {
                code = conn.getResponseCode();
            } catch (Exception e) {
                NativeLog.log(
                        "update",
                        tag
                                + " 请求["
                                + i
                                + "] 异常 after "
                                + (SystemClock.elapsedRealtime() - hopStart)
                                + "ms: "
                                + describeError(e));
                conn.disconnect();
                if (e instanceof IOException) throw (IOException) e;
                throw new IOException(describeError(e), e);
            }
            long hopElapsed = SystemClock.elapsedRealtime() - hopStart;
            String location = conn.getHeaderField("Location");
            NativeLog.log(
                    "update",
                    tag
                            + " 响应["
                            + i
                            + "] HTTP "
                            + code
                            + " elapsed="
                            + hopElapsed
                            + "ms"
                            + (location != null ? " location=" + location : ""));
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("重定向缺少 Location 地址");
                }
                URL next = new URL(current, location);
                String protocol = next.getProtocol();
                if (!"http".equals(protocol) && !"https".equals(protocol)) {
                    throw new IOException("不支持的重定向协议：" + protocol);
                }
                NativeLog.log("update", tag + " 重定向 " + current + " -> " + next);
                current = next;
                continue;
            }
            if (code != HttpURLConnection.HTTP_OK) {
                conn.disconnect();
                throw new HttpStatusException(code, "HTTP " + code);
            }
            return conn;
        }
        throw new IOException("重定向次数过多（>" + MAX_REDIRECTS + "）");
    }

    private void startInstall(UpdateInfo info) {
        NativeLog.log("update", "开始安装流程 versionName=" + info.versionName);
        if (!canInstallPackages()) {
            try {
                NativeLog.log("update", "无安装未知应用权限，跳转授权页");
                synchronized (stateLock) {
                    state.status = "permission";
                    state.stage = "install";
                    state.errorType = "permission";
                    state.message = "等待授予安装未知应用权限…";
                    state.updatedAt = System.currentTimeMillis();
                }
                emitEvent("permission");
                Intent intent =
                        new Intent(
                                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                Uri.parse("package:" + activity.getPackageName()));
                pendingInstallInfo = info;
                activity.startActivityForResult(intent, REQUEST_INSTALL_PERMISSION);
            } catch (Exception e) {
                pendingInstallInfo = null;
                NativeLog.log("update", "跳转安装授权页失败：" + describeError(e));
                setInstallFailed("permission", "无法打开安装权限设置", e);
                toast("无法打开安装权限设置");
            }
            return;
        }
        downloadAndInstall(info);
    }

    private void downloadAndInstall(UpdateInfo info) {
        if (destroyed) {
            NativeLog.log("update", "忽略下载：Activity 已销毁");
            return;
        }
        if (downloading) {
            NativeLog.log("update", "已有下载任务进行中，忽略重复触发");
            return;
        }
        downloading = true;
        final long startedElapsed = SystemClock.elapsedRealtime();
        synchronized (stateLock) {
            state.status = "downloading";
            state.stage = "download";
            state.progress = 0;
            state.errorType = "";
            state.message = "正在下载更新…";
            state.elapsedMs = 0;
            state.updatedAt = System.currentTimeMillis();
        }
        NativeLog.log("update", "开始下载 " + info.apkUrl);
        emitEvent("downloading");
        showProgressDialog();
        try {
            executor.execute(() -> {
                File apkFile = new File(new File(activity.getCacheDir(), "updates"), "mahjong-update.apk");
                String errorType = "";
                String errorMessage = null;
                Throwable cause = null;
                try {
                    File dir = apkFile.getParentFile();
                    if (dir != null && !dir.exists() && !dir.mkdirs()) {
                        throw new StorageException("无法创建更新目录");
                    }
                    if (apkFile.exists() && !apkFile.delete()) {
                        throw new StorageException("无法清理旧更新包");
                    }
                    downloadApk(info, apkFile, startedElapsed);
                    NativeLog.log("update", "下载完成，开始校验签名");
                    SignatureCheck sig = verifySignature(apkFile);
                    if (!sig.ok) {
                        throw new SignatureException("更新包签名校验失败：" + sig.detail);
                    }
                    NativeLog.log("update", "签名校验通过");
                } catch (Exception e) {
                    cause = e;
                    errorType = classifyDownloadError(e);
                    errorMessage = userMessageForDownloadError(errorType, e);
                    NativeLog.log(
                            "update",
                            "下载/校验失败 type="
                                    + errorType
                                    + " elapsed="
                                    + (SystemClock.elapsedRealtime() - startedElapsed)
                                    + "ms detail="
                                    + describeError(e));
                    if (apkFile.exists()) apkFile.delete();
                }
                if (destroyed) {
                    NativeLog.log("update", "下载任务完成但 Activity 已销毁，丢弃结果");
                    return;
                }
                final String finalErrorType = errorType;
                final String finalErrorMessage = errorMessage;
                final Throwable finalCause = cause;
                activity.runOnUiThread(() -> {
                    downloading = false;
                    dismissProgressDialog();
                    if (destroyed) return;
                    long elapsed = SystemClock.elapsedRealtime() - startedElapsed;
                    if (finalErrorMessage != null) {
                        synchronized (stateLock) {
                            state.status = "failed";
                            state.stage = "download";
                            state.errorType = finalErrorType;
                            state.message = finalErrorMessage;
                            state.elapsedMs = elapsed;
                            state.updatedAt = System.currentTimeMillis();
                        }
                        NativeLog.log(
                                "update",
                                "更新失败 stage=download type="
                                        + finalErrorType
                                        + " elapsed="
                                        + elapsed
                                        + "ms msg="
                                        + finalErrorMessage
                                        + (finalCause != null
                                                ? " detail=" + describeError(finalCause)
                                                : ""));
                        emitEvent("failed");
                        toast(finalErrorMessage);
                        return;
                    }
                    synchronized (stateLock) {
                        state.status = "installing";
                        state.stage = "install";
                        state.progress = 100;
                        state.message = "下载完成，正在安装…";
                        state.elapsedMs = elapsed;
                        state.updatedAt = System.currentTimeMillis();
                    }
                    emitEvent("installing");
                    installApk(apkFile);
                });
            });
        } catch (RejectedExecutionException e) {
            downloading = false;
            dismissProgressDialog();
            NativeLog.log("update", "提交下载任务失败：" + describeError(e));
            setInstallFailed("unknown", "无法启动下载任务，请重启应用后重试", e);
        }
    }

    private void setInstallFailed(String errorType, String message, Throwable cause) {
        synchronized (stateLock) {
            state.status = "failed";
            state.stage = "install";
            state.errorType = errorType;
            state.message = message;
            state.updatedAt = System.currentTimeMillis();
        }
        NativeLog.log(
                "update",
                "更新失败 stage=install type="
                        + errorType
                        + " msg="
                        + message
                        + (cause != null ? " detail=" + describeError(cause) : ""));
        emitEvent("failed");
    }

    private void downloadApk(UpdateInfo info, File apkFile, long startedElapsed) throws Exception {
        HttpURLConnection conn =
                openConnection(
                        info.apkUrl,
                        "download",
                        0,
                        DOWNLOAD_CONNECT_TIMEOUT_MS,
                        DOWNLOAD_READ_TIMEOUT_MS);
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
                FileOutputStream out = new FileOutputStream(apkFile)) {
            long total = conn.getContentLengthLong();
            NativeLog.log("update", "下载响应 HTTP 200 contentLength=" + total + " url=" + info.apkUrl);
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[DOWNLOAD_BUFFER_SIZE];
            long downloaded = 0;
            long lastNotifyAt = 0;
            int lastLoggedBucket = -1;
            int len;
            while ((len = in.read(buffer)) != -1) {
                out.write(buffer, 0, len);
                digest.update(buffer, 0, len);
                downloaded += len;
                long now = SystemClock.elapsedRealtime();
                if (now - lastNotifyAt >= PROGRESS_UPDATE_INTERVAL_MS) {
                    lastNotifyAt = now;
                    notifyProgress(downloaded, total);
                }
                int percent = total > 0 ? (int) Math.min(100, downloaded * 100 / total) : -1;
                if (percent >= 0) {
                    int bucket = (percent / 25) * 25;
                    if (bucket > lastLoggedBucket) {
                        lastLoggedBucket = bucket;
                        NativeLog.log(
                                "update",
                                "下载进度 "
                                        + percent
                                        + "% ("
                                        + downloaded
                                        + "/"
                                        + total
                                        + ")");
                        synchronized (stateLock) {
                            state.progress = percent;
                            state.elapsedMs = SystemClock.elapsedRealtime() - startedElapsed;
                        }
                        emitEvent("progress");
                    }
                }
            }
            NativeLog.log(
                    "update",
                    "下载流读取完成 bytes="
                            + downloaded
                            + " elapsed="
                            + (SystemClock.elapsedRealtime() - startedElapsed)
                            + "ms");
            notifyProgress(downloaded, total);
            String actualSha256 = toHex(digest.digest());
            if (!info.sha256.equalsIgnoreCase(actualSha256)) {
                NativeLog.log(
                        "update",
                        "SHA-256 校验失败 expected=" + info.sha256 + " actual=" + actualSha256);
                throw new VerifyException("更新包 SHA-256 校验失败");
            }
            NativeLog.log("update", "SHA-256 校验通过，大小=" + downloaded + " bytes");
        } finally {
            conn.disconnect();
        }
    }

    private SignatureCheck verifySignature(File apkFile) {
        try {
            PackageManager pm = activity.getPackageManager();
            int flags =
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                            ? PackageManager.GET_SIGNING_CERTIFICATES
                            : PackageManager.GET_SIGNATURES;
            PackageInfo current = pm.getPackageInfo(activity.getPackageName(), flags);
            PackageInfo archive = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
            if (archive == null) {
                NativeLog.log("update", "签名校验失败：无法解析更新包 " + apkFile.getAbsolutePath());
                return SignatureCheck.fail("无法解析更新包");
            }
            Signature[] currentSignatures = extractSignatures(current);
            Signature[] archiveSignatures = extractSignatures(archive);
            int currentCount = currentSignatures == null ? 0 : currentSignatures.length;
            int archiveCount = archiveSignatures == null ? 0 : archiveSignatures.length;
            if (currentSignatures == null
                    || archiveSignatures == null
                    || currentCount == 0
                    || archiveCount != currentCount) {
                NativeLog.log(
                        "update",
                        "签名校验失败：签名数量不一致 current="
                                + currentCount
                                + " archive="
                                + archiveCount);
                return SignatureCheck.fail("签名数量不一致");
            }
            for (int i = 0; i < currentCount; i++) {
                if (!Arrays.equals(
                        currentSignatures[i].toByteArray(), archiveSignatures[i].toByteArray())) {
                    NativeLog.log("update", "签名校验失败：第 " + i + " 个签名内容不一致");
                    return SignatureCheck.fail("签名内容不一致");
                }
            }
            NativeLog.log("update", "签名校验通过，签名数量=" + currentCount);
            return SignatureCheck.ok();
        } catch (Exception e) {
            NativeLog.log("update", "签名校验异常：" + describeError(e));
            return SignatureCheck.fail(describeError(e));
        }
    }

    private boolean isDebuggable() {
        return (activity.getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)
                != 0;
    }

    private long getCurrentVersionCode() {
        try {
            PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return info.getLongVersionCode();
            return info.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            NativeLog.log("update", "读取当前 versionCode 失败：" + describeError(e));
            return 0;
        }
    }

    private String getCurrentVersionName() {
        try {
            PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            return info.versionName == null ? "" : info.versionName;
        } catch (PackageManager.NameNotFoundException e) {
            NativeLog.log("update", "读取当前 versionName 失败：" + describeError(e));
            return "";
        }
    }

    private boolean canInstallPackages() {
        boolean allowed =
                Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                        || activity.getPackageManager().canRequestPackageInstalls();
        NativeLog.log("update", "检查安装未知应用权限 allowed=" + allowed);
        return allowed;
    }

    private void showProgressDialog() {
        if (destroyed || activity.isFinishing()) {
            NativeLog.log("update", "跳过下载进度弹窗：destroyed=" + destroyed + " finishing=" + activity.isFinishing());
            return;
        }
        float density = activity.getResources().getDisplayMetrics().density;
        int padding = (int) (20 * density);

        progressBar = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setIndeterminate(true);
        progressBar.setMax(100);

        progressText = new TextView(activity);
        progressText.setText("正在下载更新…");
        progressText.setGravity(Gravity.START);

        LinearLayout container = new LinearLayout(activity);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(padding, padding / 2, padding, 0);
        container.addView(
                progressBar,
                new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams textParams =
                new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        textParams.topMargin = (int) (8 * density);
        container.addView(progressText, textParams);

        progressDialog =
                new AlertDialog.Builder(activity)
                        .setTitle("正在更新")
                        .setView(container)
                        .setCancelable(false)
                        .create();
        progressDialog.show();
    }

    private void notifyProgress(long downloaded, long total) {
        if (destroyed) return;
        int percent = total > 0 ? (int) Math.min(100, downloaded * 100 / total) : -1;
        activity.runOnUiThread(() -> {
            if (destroyed || progressDialog == null || progressBar == null || progressText == null) return;
            if (percent >= 0) {
                progressBar.setIndeterminate(false);
                progressBar.setProgress(percent);
            }
            if (total > 0) {
                progressText.setText(
                        String.format(
                                Locale.CHINA,
                                "正在下载更新… %d%%（%.1f / %.1f MB）",
                                percent,
                                downloaded / 1048576.0,
                                total / 1048576.0));
            } else {
                progressText.setText(
                        String.format(Locale.CHINA, "正在下载更新… %.1f MB", downloaded / 1048576.0));
            }
        });
    }

    private void dismissProgressDialog() {
        if (progressDialog != null && progressDialog.isShowing()) {
            progressDialog.dismiss();
        }
        progressDialog = null;
        progressBar = null;
        progressText = null;
    }

    private void installApk(File apkFile) {
        try {
            NativeLog.log(
                    "update",
                    "拉起系统安装器 apk=" + apkFile.getAbsolutePath() + " size=" + apkFile.length());
            Uri uri =
                    FileProvider.getUriForFile(
                            activity, activity.getPackageName() + ".fileprovider", apkFile);
            NativeLog.log("update", "FileProvider URI=" + uri);
            Intent intent =
                    new Intent(Intent.ACTION_VIEW)
                            .setDataAndType(uri, APK_MIME_TYPE)
                            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            intent.setClipData(android.content.ClipData.newRawUri("apk", uri));
            activity.startActivity(intent);
            NativeLog.log("update", "系统安装器已拉起");
        } catch (Exception e) {
            NativeLog.log("update", "拉起安装器失败：" + describeError(e));
            String message = "无法调起安装程序：" + (e.getMessage() == null ? "未知错误" : e.getMessage());
            setInstallFailed("install", message, e);
            toast(message);
        }
    }

    private static String classifyCheckError(Exception e) {
        if (e instanceof SocketTimeoutException) return "timeout";
        if (e instanceof HttpStatusException) return "http";
        if (e instanceof UnknownHostException) return "network";
        if (e instanceof SSLException) return "network";
        if (e instanceof JSONException) return "parse";
        if (e instanceof ManifestException) return "manifest";
        if (e instanceof IOException) return "network";
        return "unknown";
    }

    private static String userMessageForCheckError(String errorType, int httpStatus, Exception e) {
        if ("timeout".equals(errorType)) return "检查更新超时，请检查网络后重试";
        if ("http".equals(errorType)) {
            if (httpStatus == 404) return "更新清单不存在（HTTP 404），请稍后重试";
            if (httpStatus == 403 || httpStatus == 429) {
                return "更新服务器拒绝访问（HTTP " + httpStatus + "），请稍后重试";
            }
            if (httpStatus >= 500) return "更新服务器异常（HTTP " + httpStatus + "），请稍后重试";
            return "检查更新失败（HTTP " + httpStatus + "），请稍后重试";
        }
        if ("parse".equals(errorType)) return "更新清单解析失败，请稍后重试";
        if ("manifest".equals(errorType)) {
            String detail = e.getMessage();
            return TextUtils.isEmpty(detail) ? "更新清单内容不完整，请稍后重试" : "更新清单异常：" + detail;
        }
        if ("network".equals(errorType)) return "网络连接失败，请检查网络后重试";
        return "检查更新失败，请稍后重试";
    }

    private static String classifyDownloadError(Exception e) {
        if (e instanceof VerifyException) return "verify";
        if (e instanceof SignatureException) return "signature";
        if (e instanceof StorageException) return "storage";
        if (e instanceof SocketTimeoutException) return "timeout";
        if (e instanceof HttpStatusException) return "http";
        if (e instanceof UnknownHostException) return "network";
        if (e instanceof SSLException) return "network";
        if (e instanceof IOException) return "network";
        return "unknown";
    }

    private static String userMessageForDownloadError(String errorType, Exception e) {
        if ("verify".equals(errorType)) return "更新包校验失败，请重试";
        if ("signature".equals(errorType)) return "更新包签名不匹配，请重试";
        if ("storage".equals(errorType)) return "无法保存更新包，请检查存储空间后重试";
        if ("timeout".equals(errorType)) return "下载更新超时，请检查网络后重试";
        if ("http".equals(errorType)) {
            int status = e instanceof HttpStatusException ? ((HttpStatusException) e).statusCode : 0;
            return "更新包下载失败（HTTP " + status + "），请稍后重试";
        }
        if ("network".equals(errorType)) return "更新包下载失败，请检查网络后重试";
        return "更新失败，请稍后重试";
    }

    private static String describeError(Throwable e) {
        if (e == null) return "";
        String message = e.getMessage();
        return e.getClass().getSimpleName() + (TextUtils.isEmpty(message) ? "" : ": " + message);
    }

    private static String truncate(String text, int maxLength) {
        if (text == null) return "";
        if (text.length() <= maxLength) return text;
        return text.substring(0, maxLength) + "…（已截断）";
    }

    @SuppressWarnings("deprecation")
    private static Signature[] extractSignatures(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            return info.signingInfo.getApkContentsSigners();
        }
        return info.signatures;
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b));
        }
        return sb.toString();
    }

    private void toast(String message) {
        if (destroyed) return;
        activity.runOnUiThread(
                () -> Toast.makeText(activity, message, Toast.LENGTH_LONG).show());
    }

    private static final class UpdateInfo {
        int versionCode;
        String versionName;
        String apkUrl;
        String sha256;
        String notes;
    }

    private static final class UpdateState {
        String status = "idle";
        String stage = "check";
        String trigger = "";
        int attempt = 0;
        long currentVersionCode = 0;
        String currentVersionName = "";
        int latestVersionCode = 0;
        String latestVersionName = "";
        String latestNotes = "";
        String apkUrl = "";
        String message = "";
        String errorType = "";
        int httpStatus = 0;
        long elapsedMs = 0;
        int progress = -1;
        boolean promptShown = false;
        boolean debuggable = false;
        int sdkInt = 0;
        long updatedAt = 0;
    }

    private static final class CheckResult {
        boolean ok;
        UpdateInfo info;
        String errorType = "";
        String message = "";
        int httpStatus = 0;

        static CheckResult ok(UpdateInfo info) {
            CheckResult result = new CheckResult();
            result.ok = true;
            result.info = info;
            return result;
        }

        static CheckResult fail(String errorType, String message, int httpStatus) {
            CheckResult result = new CheckResult();
            result.ok = false;
            result.errorType = errorType;
            result.message = message;
            result.httpStatus = httpStatus;
            return result;
        }
    }

    private static final class SignatureCheck {
        final boolean ok;
        final String detail;

        private SignatureCheck(boolean ok, String detail) {
            this.ok = ok;
            this.detail = detail;
        }

        static SignatureCheck ok() {
            return new SignatureCheck(true, "");
        }

        static SignatureCheck fail(String detail) {
            return new SignatureCheck(false, detail);
        }
    }

    private static final class HttpStatusException extends IOException {
        final int statusCode;

        HttpStatusException(int statusCode, String message) {
            super(message);
            this.statusCode = statusCode;
        }
    }

    private static final class ManifestException extends Exception {
        ManifestException(String message) {
            super(message);
        }
    }

    private static final class VerifyException extends Exception {
        VerifyException(String message) {
            super(message);
        }
    }

    private static final class SignatureException extends Exception {
        SignatureException(String message) {
            super(message);
        }
    }

    private static final class StorageException extends IOException {
        StorageException(String message) {
            super(message);
        }
    }
}
