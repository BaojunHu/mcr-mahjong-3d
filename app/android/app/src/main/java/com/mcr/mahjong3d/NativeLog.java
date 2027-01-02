package com.mcr.mahjong3d;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;

/** 原生层日志缓冲：记录启动、更新检查、WebView 生命周期等关键流程，可在大厅复制或摇一摇调试弹窗中导出 */
final class NativeLog {

    private static final int MAX_LINES = 1200;

    private static final class Entry {
        final String line;
        final boolean fromWeb;

        Entry(String line, boolean fromWeb) {
            this.line = line;
            this.fromWeb = fromWeb;
        }
    }

    private static final List<Entry> LINES = new ArrayList<>();

    private NativeLog() {}

    static synchronized void log(String tag, String message) {
        if (LINES.size() >= MAX_LINES) LINES.remove(0);
        LINES.add(new Entry("[" + now() + "] " + tag + " " + message, "web".equals(tag)));
    }

    static synchronized void clear() {
        LINES.clear();
    }

    static synchronized int count() {
        return LINES.size();
    }

    static synchronized int nativeCount() {
        int count = 0;
        for (Entry entry : LINES) {
            if (!entry.fromWeb) count++;
        }
        return count;
    }

    static synchronized String dump() {
        if (LINES.isEmpty()) return "（暂无 APP 日志）";
        StringBuilder sb = new StringBuilder();
        for (Entry entry : LINES) {
            sb.append(entry.line).append('\n');
        }
        return sb.toString();
    }

    /** 仅导出原生侧日志（排除 Web debugLog 转发过来的行，避免与 Web 日志重复） */
    static synchronized String dumpNativeOnly() {
        StringBuilder sb = new StringBuilder();
        for (Entry entry : LINES) {
            if (entry.fromWeb) continue;
            sb.append(entry.line).append('\n');
        }
        return sb.toString();
    }

    private static String now() {
        Calendar c = Calendar.getInstance();
        return String.format(
                Locale.US,
                "%02d:%02d:%02d.%03d",
                c.get(Calendar.HOUR_OF_DAY),
                c.get(Calendar.MINUTE),
                c.get(Calendar.SECOND),
                c.get(Calendar.MILLISECOND));
    }
}
