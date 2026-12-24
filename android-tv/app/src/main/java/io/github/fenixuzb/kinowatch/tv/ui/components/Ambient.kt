package io.github.fenixuzb.kinowatch.tv.ui.components

import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import io.github.fenixuzb.kinowatch.tv.KinoWatchTvApp
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A picture reduced to a few soft spots of light, and its leading colour. */
class Art(val soft: ImageBitmap, val accent: Color)

/** The light behind every screen: it follows the title in focus. */
object Ambient {
    var art by mutableStateOf<Art?>(null)
        private set

    private val known = LruCache<String, Art>(48)
    private var wanted: String? = null
    private var job: Job? = null

    /** Null puts the light out. Passing by quickly loads nothing. */
    fun show(url: String?) {
        if (url == wanted) return
        wanted = url
        job?.cancel()
        job = KinoWatchTvApp.instance.appScope.launch {
            delay(if (url != null && known[url] != null) 90 else 240)
            val found = url?.let { known[it] ?: load(it)?.also { art -> known.put(url, art) } }
            art = found
            KwColors.Accent = found?.accent ?: KwColors.Neutral
        }
    }

    private suspend fun load(url: String): Art? {
        val context = KinoWatchTvApp.instance
        val request = ImageRequest.Builder(context).data(url).size(WIDTH).allowHardware(false).build()
        val image = (SingletonImageLoader.get(context).execute(request) as? SuccessResult)?.image ?: return null
        return withContext(Dispatchers.Default) {
            val source = image.toBitmap()
            val height = (WIDTH * source.height / source.width).coerceIn(24, WIDTH * 2)
            val small = Bitmap.createScaledBitmap(source, WIDTH, height, true)
            val pixels = IntArray(WIDTH * height)
            small.getPixels(pixels, 0, WIDTH, 0, 0, WIDTH, height)
            val accent = leadingColor(pixels)
            blur(pixels, WIDTH, height, WIDTH / 14)
            Art(Bitmap.createBitmap(pixels, WIDTH, height, Bitmap.Config.ARGB_8888).asImageBitmap(), accent)
        }
    }

    private const val WIDTH = 96
}

@Composable
fun AmbientLight() {
    Box(Modifier.fillMaxSize().background(KwColors.Bg)) {
        Crossfade(Ambient.art, animationSpec = tween(700), label = "ambient") { art ->
            if (art != null) {
                Image(
                    art.soft,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    alpha = 0.5f,
                    filterQuality = FilterQuality.Medium,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(
                    0f to KwColors.Bg.copy(alpha = 0.3f),
                    0.45f to KwColors.Bg.copy(alpha = 0.55f),
                    1f to KwColors.Bg,
                ),
            ),
        )
    }
}
