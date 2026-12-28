package com.mcr.mahjong3d;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.os.SystemClock;
import android.view.View;
import android.view.animation.LinearInterpolator;

/**
 * 原生启动层：方案 A 水墨牌匾（横屏）。
 * 在 WebView 加载与 JS 初始化期间覆盖在 WebView 之上，待 Web 加载层首帧就绪后由页面淡出移除，
 * 避免主线程阻塞导致的白屏/空白页。
 */
class NativeSplashView extends View {

    private static final int COLOR_PAPER = Color.parseColor("#F5EDDC");
    private static final int COLOR_INK = Color.parseColor("#3A2C22");
    private static final int COLOR_INK_SOFT = Color.parseColor("#786352");
    private static final int COLOR_INK_FAINT = Color.parseColor("#9C8674");
    private static final int COLOR_RULE = Color.parseColor("#B8914A");
    private static final int COLOR_SEAL_END = Color.parseColor("#9A3226");
    private static final int COLOR_HILL_1 = Color.parseColor("#EADFC8");
    private static final int COLOR_HILL_2 = Color.parseColor("#E0D2B6");
    private static final int COLOR_HILL_3 = Color.parseColor("#E8DCC4");

    private static final long STAMP_DURATION_MS = 460;
    private static final long RISE_DURATION_MS = 520;
    private static final long WIND_DURATION_MS = 500;
    private static final long[] WIND_DELAYS = { 220, 300, 380, 460 };
    private static final String[] WINDS = { "東", "南", "西", "北" };

    private final float density;
    private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint barPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Typeface serifBold;
    private final Typeface serif;
    private final Typeface sans;
    private final Drawable sealDrawable;
    private final Path hill1 = new Path();
    private final Path hill2 = new Path();
    private final Path hill3 = new Path();
    private final Rect sealBounds = new Rect();
    private final RectF rectF = new RectF();
    private final ValueAnimator loopAnimator;

    private float shimmer;
    private long animStartAt;
    private int safeLeftPx;
    private int safeRightPx;

    NativeSplashView(Context context) {
        super(context);
        density = getResources().getDisplayMetrics().density;
        serifBold = Typeface.create("serif", Typeface.BOLD);
        serif = Typeface.create("serif", Typeface.NORMAL);
        sans = Typeface.create("sans-serif", Typeface.NORMAL);
        sealDrawable = context.getDrawable(R.drawable.ic_splash_mark);
        setClickable(true);
        setFocusable(false);
        loopAnimator = ValueAnimator.ofFloat(0f, 1f);
        loopAnimator.setDuration(1600);
        loopAnimator.setRepeatCount(ValueAnimator.INFINITE);
        loopAnimator.setInterpolator(new LinearInterpolator());
        loopAnimator.addUpdateListener(animation -> {
            shimmer = (float) animation.getAnimatedValue();
            invalidate();
        });
    }

    void setSafeInsets(int leftPx, int rightPx) {
        if (safeLeftPx == leftPx && safeRightPx == rightPx) return;
        safeLeftPx = leftPx;
        safeRightPx = rightPx;
        invalidate();
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        animStartAt = SystemClock.uptimeMillis();
        if (!loopAnimator.isStarted()) loopAnimator.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        loopAnimator.cancel();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        hill1.reset();
        hill1.moveTo(0, h * 0.80f);
        hill1.quadTo(w * 0.18f, h * 0.68f, w * 0.38f, h * 0.80f);
        hill1.quadTo(w * 0.55f, h * 0.90f, w * 0.75f, h * 0.77f);
        hill1.quadTo(w * 0.90f, h * 0.68f, w, h * 0.78f);
        hill1.lineTo(w, h);
        hill1.lineTo(0, h);
        hill1.close();

        hill2.reset();
        hill2.moveTo(0, h * 0.90f);
        hill2.quadTo(w * 0.32f, h * 0.80f, w * 0.58f, h * 0.93f);
        hill2.quadTo(w * 0.80f, h * 1.02f, w, h * 0.86f);
        hill2.lineTo(w, h);
        hill2.lineTo(0, h);
        hill2.close();

        hill3.reset();
        hill3.moveTo(0, h);
        hill3.lineTo(0, h * 0.84f);
        hill3.quadTo(w * 0.28f, h * 0.78f, w * 0.52f, h * 0.89f);
        hill3.quadTo(w * 0.78f, h * 0.98f, w, h * 0.90f);
        hill3.lineTo(w, h);
        hill3.close();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float w = getWidth();
        float h = getHeight();
        if (w <= 0 || h <= 0) return;
        float hDp = h / density;
        float elapsed = SystemClock.uptimeMillis() - animStartAt;

        drawBackground(canvas, w, h);
        drawWinds(canvas, w, h, hDp, elapsed);

        // 尺寸按 Web LoadingOverlay 的 vmin 比例换算，保证原生与 Web 版式一致
        float sealSize = dp(clamp(52f, hDp * 0.21f, 92f));
        float gap = dp(clamp(16f, hDp * 0.034f, 32f));
        float titleSize = dp(clamp(25f, hDp * 0.094f, 44f));
        float ruleWidth = dp(clamp(150f, hDp * 0.38f, 320f));
        float taglineSize = dp(clamp(10f, hDp * 0.025f, 13f));
        float progressWidth = dp(clamp(150f, hDp * 0.38f, 320f));
        float countSize = dp(clamp(10f, hDp * 0.024f, 12f));
        float subSize = dp(clamp(10f, hDp * 0.023f, 12f));
        float itemGap = dp(clamp(4f, hDp * 0.013f, 9f));

        // 标题宽度（4 个字含 0.12em 字间距）
        textPaint.setTypeface(serifBold);
        textPaint.setTextSize(titleSize);
        textPaint.setLetterSpacing(0.12f);
        float titleWidth = textPaint.measureText("国标麻将");

        float progressGap = dp(10f);
        textPaint.setTypeface(sans);
        textPaint.setTextSize(countSize);
        textPaint.setLetterSpacing(0f);
        float countWidth = Math.max(textPaint.measureText("0%"), countSize * 2.8f);
        float barWidth = Math.max(0f, progressWidth - progressGap - countWidth);

        float titleLineH = titleSize * 1.08f;
        float ruleH = Math.max(1f, density);
        float tagLineH = taglineSize * 1.4f;
        float progressLineH = countSize * 1.4f;
        float subLineH = subSize * 1.4f;
        float copyHeight = titleLineH + itemGap + ruleH + itemGap + tagLineH + itemGap + progressLineH + itemGap + subLineH;
        float copyWidth = Math.max(Math.max(titleWidth, ruleWidth), progressWidth);

        float safeLeft = safeLeftPx;
        float safeRight = safeRightPx;
        float contentLeft = safeLeft;
        float contentWidth = Math.max(0f, w - safeLeft - safeRight);
        float brandWidth = sealSize + gap + copyWidth;
        float startX = contentLeft + Math.max(0f, (contentWidth - brandWidth) / 2f);
        float centerY = h / 2f;

        // 首帧即保持可见（不做从 0 透明开始），避免系统启动屏退出瞬间露出空白宣纸
        float stampT = easeOutCubic(clamp01(elapsed / (float) STAMP_DURATION_MS));
        float sealAlpha = 0.85f + 0.15f * clamp01(elapsed / 220f);
        float sealScale = 1.06f - 0.06f * stampT;
        float sealRotation = 0f;
        float sealCenterX = startX + sealSize / 2f;
        float sealCenterY = centerY;
        drawSeal(canvas, sealDrawable, sealCenterX, sealCenterY, sealSize, sealAlpha, sealScale, sealRotation);

        // 文案组轻微上浮并淡入到完全清晰
        float riseT = easeOutCubic(clamp01(elapsed / (float) RISE_DURATION_MS));
        float copyAlpha = 0.72f + 0.28f * clamp01(elapsed / 280f);
        float riseOffset = (1f - riseT) * dp(4f);
        float copyX = startX + sealSize + gap;
        float copyTop = centerY - copyHeight / 2f + riseOffset;
        int alphaInt = (int) (copyAlpha * 255f);
        int y = 0;

        float titleBaseline = copyTop + centerTextBaseline(titleSize * 1.08f, titleSize, serifBold);
        textPaint.setTypeface(serifBold);
        textPaint.setTextSize(titleSize);
        textPaint.setLetterSpacing(0.12f);
        textPaint.setColor(withAlpha(COLOR_INK, alphaInt));
        canvas.drawText("国标麻将", copyX, titleBaseline, textPaint);
        y = (int) (copyTop + titleLineH + itemGap);

        // 金线
        rectF.set(copyX, y, copyX + ruleWidth, y + ruleH);
        fillPaint.setShader(new LinearGradient(
                copyX, y, copyX + ruleWidth, y,
                withAlpha(COLOR_RULE, (int) (0.9f * alphaInt)),
                withAlpha(COLOR_RULE, (int) (0.04f * alphaInt)),
                Shader.TileMode.CLAMP));
        fillPaint.setAlpha(255);
        canvas.drawRect(rectF, fillPaint);
        fillPaint.setShader(null);
        y = (int) (y + ruleH + itemGap);

        // 副标题
        textPaint.setTypeface(serif);
        textPaint.setTextSize(taglineSize);
        textPaint.setLetterSpacing(0.14f);
        textPaint.setColor(withAlpha(COLOR_INK_SOFT, alphaInt));
        float tagBaseline = y + centerTextBaseline(tagLineH, taglineSize, serif);
        canvas.drawText("国标四人牌桌 · 东南西北", copyX, tagBaseline, textPaint);
        y = (int) (y + tagLineH + itemGap);

        // 进度条（等待阶段用流光提示加载中）
        float barTop = y + (progressLineH - dp(3f)) / 2f;
        float barH = dp(3f);
        rectF.set(copyX, barTop, copyX + barWidth, barTop + barH);
        fillPaint.setShader(null);
        fillPaint.setColor(withAlpha(COLOR_INK, (int) (0.14f * alphaInt)));
        canvas.drawRoundRect(rectF, barH / 2f, barH / 2f, fillPaint);
        float sweep = (shimmer * 1.4f - 0.2f) * barWidth;
        float sweepW = Math.max(barWidth * 0.28f, dp(18f));
        float sweepLeft = Math.max(copyX, Math.min(copyX + barWidth - sweepW, copyX + sweep - sweepW / 2f));
        if (barWidth > 1f) {
            rectF.set(sweepLeft, barTop, sweepLeft + sweepW, barTop + barH);
            fillPaint.setShader(new LinearGradient(
                    sweepLeft, barTop, sweepLeft + sweepW, barTop,
                    withAlpha(Color.parseColor("#D4664F"), 0),
                    withAlpha(Color.parseColor("#D4664F"), (int) (0.85f * alphaInt)),
                    Shader.TileMode.CLAMP));
            canvas.drawRoundRect(rectF, barH / 2f, barH / 2f, fillPaint);
            fillPaint.setShader(null);
        }
        textPaint.setTypeface(sans);
        textPaint.setTextSize(countSize);
        textPaint.setLetterSpacing(0f);
        textPaint.setColor(withAlpha(COLOR_INK_SOFT, alphaInt));
        Paint.Align oldAlign = textPaint.getTextAlign();
        textPaint.setTextAlign(Paint.Align.RIGHT);
        canvas.drawText("0%", copyX + progressWidth, y + centerTextBaseline(progressLineH, countSize, sans), textPaint);
        textPaint.setTextAlign(oldAlign);
        y = (int) (y + progressLineH + itemGap);

        // 加载状态
        textPaint.setTypeface(sans);
        textPaint.setTextSize(subSize);
        textPaint.setLetterSpacing(0.04f);
        textPaint.setColor(withAlpha(COLOR_INK_SOFT, (int) (0.82f * alphaInt)));
        canvas.drawText("正在加载语音资源…", copyX, y + centerTextBaseline(subLineH, subSize, sans), textPaint);
        textPaint.setLetterSpacing(0f);
    }

    private void drawBackground(Canvas canvas, float w, float h) {
        canvas.drawColor(COLOR_PAPER);
        fillPaint.setShader(new RadialGradient(
                w * 0.12f, 0f, Math.max(w, h) * 0.75f,
                Color.parseColor("#FFFAF0"), withAlpha(Color.parseColor("#FFFAF0"), 0),
                Shader.TileMode.CLAMP));
        fillPaint.setAlpha(220);
        canvas.drawRect(0, 0, w, h, fillPaint);
        fillPaint.setShader(null);
        fillPaint.setAlpha(255);

        fillPaint.setColor(COLOR_HILL_3);
        canvas.drawPath(hill3, fillPaint);
        fillPaint.setColor(COLOR_HILL_1);
        canvas.drawPath(hill1, fillPaint);
        fillPaint.setColor(COLOR_HILL_2);
        canvas.drawPath(hill2, fillPaint);
    }

    private void drawWinds(Canvas canvas, float w, float h, float hDp, float elapsed) {
        float windSize = dp(clamp(11f, hDp * 0.026f, 15f));
        float windGap = dp(clamp(6f, hDp * 0.02f, 15f));
        float lineH = windSize * 1.4f;
        float totalH = lineH * WINDS.length + windGap * (WINDS.length - 1);
        float top = h / 2f - totalH / 2f;

        textPaint.setTypeface(serif);
        textPaint.setTextSize(windSize);
        textPaint.setLetterSpacing(0f);
        textPaint.setTextAlign(Paint.Align.CENTER);
        float windWidth = 0f;
        for (String wind : WINDS) {
            windWidth = Math.max(windWidth, textPaint.measureText(wind));
        }
        float rightPad = Math.max(
                dp(clamp(20f, hDp * 0.05f, 44f)),
                safeRightPx + dp(12f));
        float centerX = w - rightPad - windWidth / 2f;
        for (int i = 0; i < WINDS.length; i++) {
            float t = clamp01((elapsed - WIND_DELAYS[i]) / (float) WIND_DURATION_MS);
            float eased = easeOutCubic(t);
            float alpha = clamp01(t * 1.5f);
            float offsetY = (1f - eased) * dp(4f);
            float baseline = top + i * (lineH + windGap) + centerTextBaseline(lineH, windSize, serif) + offsetY;
            textPaint.setColor(withAlpha(COLOR_INK_FAINT, (int) (0.72f * alpha)));
            canvas.drawText(WINDS[i], centerX, baseline, textPaint);
        }
        textPaint.setTextAlign(Paint.Align.LEFT);
    }

    private void drawSeal(
            Canvas canvas,
            Drawable drawable,
            float centerX,
            float centerY,
            float sealSize,
            float alpha,
            float scale,
            float rotationDeg) {
        if (drawable == null) return;
        // 矢量图里印章占画布 72/108，故按 1.5 倍尺寸绘制才能得到 sealSize 的可见印章
        float boundsSize = sealSize * 1.5f;
        int half = Math.round(boundsSize / 2f);
        int cx = Math.round(centerX);
        int cy = Math.round(centerY);
        sealBounds.set(cx - half, cy - half, cx + half, cy + half);

        // 柔和投影
        fillPaint.setShader(null);
        fillPaint.setColor(Color.parseColor("#28B84535"));
        rectF.set(
                cx - sealSize / 2f,
                cy - sealSize / 2f + dp(8f),
                cx + sealSize / 2f,
                cy + sealSize / 2f + dp(8f));
        canvas.drawRoundRect(rectF, sealSize * 0.21f, sealSize * 0.21f, fillPaint);
        fillPaint.setColor(Color.WHITE);

        canvas.save();
        canvas.translate(centerX, centerY);
        canvas.rotate(rotationDeg);
        canvas.scale(scale, scale);
        canvas.translate(-centerX, -centerY);
        drawable.setAlpha((int) (alpha * 255f));
        drawable.setBounds(sealBounds);
        drawable.draw(canvas);
        canvas.restore();
    }

    private float centerTextBaseline(float lineHeight, float textSize, Typeface typeface) {
        textPaint.setTypeface(typeface);
        textPaint.setTextSize(textSize);
        textPaint.setLetterSpacing(0f);
        Paint.FontMetrics fm = textPaint.getFontMetrics();
        float textHeight = fm.descent - fm.ascent;
        return (lineHeight - textHeight) / 2f - fm.ascent;
    }

    private float dp(float value) {
        return value * density;
    }

    private static float clamp(float min, float value, float max) {
        return Math.max(min, Math.min(max, value));
    }

    private static float clamp01(float value) {
        return Math.max(0f, Math.min(1f, value));
    }

    private static float easeOutCubic(float t) {
        float p = 1f - t;
        return 1f - p * p * p;
    }

    private static int withAlpha(int color, int alpha) {
        return (color & 0x00FFFFFF) | (Math.max(0, Math.min(255, alpha)) << 24);
    }
}
