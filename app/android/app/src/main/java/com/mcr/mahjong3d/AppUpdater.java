package com.mcr.mahjong3d;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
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
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * 整包自动更新：从 GitHub Release 获取 update.json，下载并校验 APK 后拉起系统安装。
 * 仅在正式包启用，debug 包保持调试热更新流程。
 */
class AppUpdater {

    private static final String MANIFEST_URL =
            "https://github.com/BaojunHu/mcr-mahjong-3d/releases/latest/download/update.json";
    private static final String APK_MIME_TYPE = "application/vnd.android.package-archive";
    private static final int REQUEST_INSTALL_PERMISSION = 9502;
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 8000;
    private static final int READ_TIMEOUT_MS = 30000;
    private static final int MAX_MANIFEST_CHARS = 64 * 1024;
    private static final int DOWNLOAD_BUFFER_SIZE = 64 * 1024;
    private static final long PROGRESS_UPDATE_INTERVAL_MS = 200;

    private final Activity activity;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private boolean checking;
    private boolean downloading;
    private volatile boolean destroyed;
    private UpdateInfo pendingInstallInfo;
    private AlertDialog progressDialog;
    private ProgressBar progressBar;
    private TextView progressText;

    AppUpdater(Activity activity) {
        this.activity = activity;
    }

    /** 启动时静默检查版本，发现新版本弹窗提示 */
    void checkForUpdate() {
        if (checking || downloading) return;
        checking = true;
        executor.execute(() -> {
            UpdateInfo info = fetchManifest();
            if (destroyed) {
                checking = false;
                return;
            }
            activity.runOnUiThread(() -> {
                checking = false;
                if (destroyed || info == null) return;
                if (info.versionCode <= getCurrentVersionCode()) return;
                showUpdateDialog(info);
            });
        });
    }

    /** 由 Activity.onActivityResult 转发，返回 true 表示已消费 */
    boolean onActivityResult(int requestCode) {
        if (requestCode != REQUEST_INSTALL_PERMISSION || pendingInstallInfo == null) return false;
        UpdateInfo info = pendingInstallInfo;
        pendingInstallInfo = null;
        if (canInstallPackages()) {
            downloadAndInstall(info);
        } else {
            toast("请允许本应用安装未知应用后重试");
        }
        return true;
    }

    void destroy() {
        destroyed = true;
        dismissProgressDialog();
        executor.shutdownNow();
    }

    private UpdateInfo fetchManifest() {
        HttpURLConnection conn = null;
        try {
            conn = openConnection(MANIFEST_URL);
            StringBuilder sb = new StringBuilder();
            try (BufferedReader reader =
                    new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                char[] buffer = new char[1024];
                int len;
                while ((len = reader.read(buffer)) != -1) {
                    sb.append(buffer, 0, len);
                    if (sb.length() > MAX_MANIFEST_CHARS) throw new IllegalStateException("版本清单过大");
                }
            }
            JSONObject json = new JSONObject(sb.toString());
            UpdateInfo info = new UpdateInfo();
            info.versionCode = json.optInt("versionCode", 0);
            info.versionName = json.optString("versionName", "");
            info.apkUrl = json.optString("apkUrl", "");
            info.sha256 = json.optString("sha256", "").trim().toLowerCase(Locale.ROOT);
            info.notes = json.optString("notes", "");
            if (info.versionCode <= 0 || TextUtils.isEmpty(info.apkUrl) || TextUtils.isEmpty(info.sha256)) {
                return null;
            }
            return info;
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private HttpURLConnection openConnection(String urlString) throws Exception {
        URL current = new URL(urlString);
        for (int i = 0; i <= MAX_REDIRECTS; i++) {
            HttpURLConnection conn = (HttpURLConnection) current.openConnection();
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("User-Agent", "mcr-mahjong-3d-updater");
            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                    || code == HttpURLConnection.HTTP_MOVED_TEMP
                    || code == HttpURLConnection.HTTP_SEE_OTHER
                    || code == 307
                    || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null) throw new IllegalStateException("重定向缺少地址");
                current = new URL(current, location);
                continue;
            }
            if (code != HttpURLConnection.HTTP_OK) {
                conn.disconnect();
                throw new IllegalStateException("HTTP " + code);
            }
            return conn;
        }
        throw new IllegalStateException("重定向次数过多");
    }

    private long getCurrentVersionCode() {
        try {
            PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return info.getLongVersionCode();
            return info.versionCode;
        } catch (PackageManager.NameNotFoundException e) {
            return 0;
        }
    }

    private void showUpdateDialog(UpdateInfo info) {
        if (destroyed || activity.isFinishing()) return;
        String version = TextUtils.isEmpty(info.versionName) ? String.valueOf(info.versionCode) : info.versionName;
        String message = "新版本：" + version;
        if (!TextUtils.isEmpty(info.notes)) {
            message += "\n\n" + info.notes;
        }
        new AlertDialog.Builder(activity)
                .setTitle("发现新版本")
                .setMessage(message)
                .setPositiveButton("立即更新", (dialog, which) -> startInstall(info))
                .setNegativeButton("稍后", null)
                .show();
    }

    private boolean canInstallPackages() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || activity.getPackageManager().canRequestPackageInstalls();
    }

    private void startInstall(UpdateInfo info) {
        if (!canInstallPackages()) {
            try {
                Intent intent = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName()));
                pendingInstallInfo = info;
                activity.startActivityForResult(intent, REQUEST_INSTALL_PERMISSION);
            } catch (Exception e) {
                pendingInstallInfo = null;
                toast("无法打开安装权限设置");
            }
            return;
        }
        downloadAndInstall(info);
    }

    private void downloadAndInstall(UpdateInfo info) {
        if (destroyed || downloading) return;
        downloading = true;
        showProgressDialog();
        executor.execute(() -> {
            File apkFile = new File(new File(activity.getCacheDir(), "updates"), "mahjong-update.apk");
            String error = null;
            try {
                File dir = apkFile.getParentFile();
                if (dir != null && !dir.exists() && !dir.mkdirs()) {
                    throw new IllegalStateException("无法创建更新目录");
                }
                if (apkFile.exists() && !apkFile.delete()) {
                    throw new IllegalStateException("无法清理旧更新包");
                }
                downloadApk(info, apkFile);
                if (!hasSameSignature(apkFile)) {
                    throw new IllegalStateException("更新包签名不匹配");
                }
            } catch (Exception e) {
                if (apkFile.exists()) apkFile.delete();
                error = "更新失败：" + (e.getMessage() == null ? "网络异常" : e.getMessage());
            }
            if (destroyed) return;
            final String finalError = error;
            activity.runOnUiThread(() -> {
                downloading = false;
                dismissProgressDialog();
                if (destroyed) return;
                if (finalError != null) {
                    toast(finalError);
                    return;
                }
                installApk(apkFile);
            });
        });
    }

    private void downloadApk(UpdateInfo info, File apkFile) throws Exception {
        HttpURLConnection conn = openConnection(info.apkUrl);
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
                FileOutputStream out = new FileOutputStream(apkFile)) {
            long total = conn.getContentLengthLong();
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[DOWNLOAD_BUFFER_SIZE];
            long downloaded = 0;
            long lastNotifyAt = 0;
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
            }
            notifyProgress(downloaded, total);
            String actualSha256 = toHex(digest.digest());
            if (!info.sha256.equalsIgnoreCase(actualSha256)) {
                throw new IllegalStateException("更新包校验失败");
            }
        } finally {
            conn.disconnect();
        }
    }

    private boolean hasSameSignature(File apkFile) {
        try {
            PackageManager pm = activity.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? PackageManager.GET_SIGNING_CERTIFICATES
                    : PackageManager.GET_SIGNATURES;
            PackageInfo current = pm.getPackageInfo(activity.getPackageName(), flags);
            PackageInfo archive = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
            if (archive == null) return false;
            Signature[] currentSignatures = extractSignatures(current);
            Signature[] archiveSignatures = extractSignatures(archive);
            if (currentSignatures == null
                    || archiveSignatures == null
                    || currentSignatures.length == 0
                    || archiveSignatures.length != currentSignatures.length) {
                return false;
            }
            for (int i = 0; i < currentSignatures.length; i++) {
                if (!Arrays.equals(
                        currentSignatures[i].toByteArray(), archiveSignatures[i].toByteArray())) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private static Signature[] extractSignatures(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            return info.signingInfo.getApkContentsSigners();
        }
        return info.signatures;
    }

    private void showProgressDialog() {
        if (destroyed || activity.isFinishing()) return;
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

        progressDialog = new AlertDialog.Builder(activity)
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
            Uri uri = FileProvider.getUriForFile(
                    activity, activity.getPackageName() + ".fileprovider", apkFile);
            Intent intent = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, APK_MIME_TYPE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            intent.setClipData(ClipData.newRawUri("apk", uri));
            activity.startActivity(intent);
        } catch (Exception e) {
            toast("无法调起安装程序：" + (e.getMessage() == null ? "未知错误" : e.getMessage()));
        }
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

    private static class UpdateInfo {
        int versionCode;
        String versionName;
        String apkUrl;
        String sha256;
        String notes;
    }
}
