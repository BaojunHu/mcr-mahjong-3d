package com.mcr.mahjong3d;

import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final int REQUEST_LOCAL_NETWORK = 9501;
    private static final String PERMISSION_ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // 主机模式对局期间保持屏幕常亮，避免锁屏后内嵌服务端被系统挂起
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        requestLocalNetworkPermissionIfNeeded();
    }

    /** Android 17 (API 37) 起访问局域网需要运行时权限，首次启动时申请 */
    private void requestLocalNetworkPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < 37) return;
        if (checkSelfPermission(PERMISSION_ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[] { PERMISSION_ACCESS_LOCAL_NETWORK }, REQUEST_LOCAL_NETWORK);
    }
}
