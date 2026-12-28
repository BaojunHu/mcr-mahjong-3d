package com.mcr.mahjong3d;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.List;
import java.util.Locale;

/** 原生层简易日志缓冲：记录更新检查等关键流程，可在摇一摇调试弹窗中复制 */
final class NativeLog {

    private static final int MAX_LINES = 400;
    private static final List<String> LINES = new ArrayList<>();

    private NativeLog() {}

    static synchronized void log(String tag, String message) {
        if (LINES.size() >= MAX_LINES) LINES.remove(0);
        LINES.add("[" + now() + "] " + tag + " " + message);
    }

    static synchronized void clear() {
        LINES.clear();
    }

    static synchronized int count() {
        return LINES.size();
    }

    static synchronized String dump() {
        if (LINES.isEmpty()) return "（暂无 APP 日志）";
        StringBuilder sb = new StringBuilder();
        for (String line : LINES) {
            sb.append(line).append('\n');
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
