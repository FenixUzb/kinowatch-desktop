package io.github.fenixuzb.kinowatch.tv.ui.components

import android.graphics.Bitmap
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.layer.GraphicsLayer
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.min

/**
 * The colour a picture is remembered by: the strongest hue among its vivid pixels,
 * brought to a lightness that reads on a dark screen. Grey pictures give a neutral one.
 */
internal fun leadingColor(pixels: IntArray): Color {
    val weight = FloatArray(HUES)
    val hueSum = FloatArray(HUES)
    val satSum = FloatArray(HUES)
    for (p in pixels) {
        val r = (p shr 16 and 255) / 255f
        val g = (p shr 8 and 255) / 255f
        val b = (p and 255) / 255f
        val top = max(r, max(g, b))
        val low = min(r, min(g, b))
        val span = top - low
        if (top < 0.18f || span < 0.12f) continue
        val sat = span / top
        val sector = when (top) {
            r -> ((g - b) / span + 6f) % 6f
            g -> (b - r) / span + 2f
            else -> (r - g) / span + 4f
        }
        val hue = sector * 60f
        val w = sat * span
        val i = (hue / (360f / HUES)).toInt().coerceIn(0, HUES - 1)
        weight[i] += w
        hueSum[i] += hue * w
        satSum[i] += sat * w
    }
    val best = weight.indices.maxBy { weight[it] }
    if (weight[best] < pixels.size * 0.004f) return KwColors.Neutral
    val hue = hueSum[best] / weight[best]
    val sat = (satSum[best] / weight[best]).coerceIn(0.35f, 0.72f)
    return Color.hsl(hue.coerceIn(0f, 360f), sat, 0.64f)
}

private const val HUES = 18

/** What a layer shows, softened: the glass of a panel over it. Null when it cannot be read. */
suspend fun frosted(layer: GraphicsLayer): ImageBitmap? = runCatching {
    val shot = layer.toImageBitmap().asAndroidBitmap()
    withContext(Dispatchers.Default) {
        val plain = if (shot.config == Bitmap.Config.HARDWARE) shot.copy(Bitmap.Config.ARGB_8888, false) else shot
        val width = 160
        val height = (width * plain.height / plain.width).coerceAtLeast(1)
        val small = Bitmap.createScaledBitmap(plain, width, height, true)
        val pixels = IntArray(width * height)
        small.getPixels(pixels, 0, width, 0, 0, width, height)
        blur(pixels, width, height, 4)
        Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888).asImageBitmap()
    }
}.getOrNull()

/** Three box passes each way, in place: close to a Gaussian, and works on any Android. */
internal fun blur(pixels: IntArray, width: Int, height: Int, radius: Int) {
    if (radius < 1) return
    val line = IntArray(max(width, height))
    repeat(3) {
        for (y in 0 until height) boxPass(pixels, line, y * width, 1, width, radius)
        for (x in 0 until width) boxPass(pixels, line, x, width, height, radius)
    }
}

private fun boxPass(pixels: IntArray, line: IntArray, start: Int, step: Int, count: Int, radius: Int) {
    for (i in 0 until count) line[i] = pixels[start + i * step]
    val size = radius * 2 + 1
    var r = 0
    var g = 0
    var b = 0
    fun add(i: Int, sign: Int) {
        val p = line[i.coerceIn(0, count - 1)]
        r += sign * (p shr 16 and 255)
        g += sign * (p shr 8 and 255)
        b += sign * (p and 255)
    }
    for (i in -radius..radius) add(i, 1)
    for (i in 0 until count) {
        pixels[start + i * step] = (255 shl 24) or (r / size shl 16) or (g / size shl 8) or (b / size)
        add(i + radius + 1, 1)
        add(i - radius, -1)
    }
}
