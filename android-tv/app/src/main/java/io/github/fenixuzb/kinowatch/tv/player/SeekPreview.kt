package io.github.fenixuzb.kinowatch.tv.player

import android.app.ActivityManager
import android.content.Context
import android.net.Uri
import android.util.Log
import android.view.TextureView
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.hls.HlsManifest
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import okhttp3.OkHttpClient

/** Marks a link as "not what is being watched", see servePassive in hlsproxy.go. */
internal fun passiveUrl(url: String): String =
    if (url.contains("/api/hls?p=1")) url else url.replace("/api/hls?", "/api/hls?p=1&")

/**
 * The picture over the seek bar: a second player with the lowest quality, no
 * sound and a software decoder, since many TVs have hardware for one video only.
 * It exists while the viewer is seeking; one failure switches it off for good.
 */
@OptIn(UnstableApi::class)
class SeekPreview(
    private val context: Context,
    private val http: OkHttpClient,
    private val onFrame: (Boolean) -> Unit,
) {
    /** Width to height of the picture. */
    var aspect by mutableFloatStateOf(16f / 9f)
        private set
    private var player: ExoPlayer? = null
    private var source = ""
    private var view: TextureView? = null
    private var wantedMs = -1L
    private var broken by mutableStateOf(
        (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).isLowRamDevice,
    )

    val available get() = !broken

    fun attach(v: TextureView) {
        view = v
        player?.setVideoTextureView(v)
    }

    fun show(main: ExoPlayer, positionMs: Long) {
        if (broken) return
        val p = player ?: create(main) ?: return
        // One request at a time: the newest wish waits for the picture before it.
        if (p.playbackState == Player.STATE_BUFFERING) wantedMs = positionMs else p.seekTo(positionMs)
    }

    private fun create(main: ExoPlayer): ExoPlayer? {
        val manifest = main.currentManifest as? HlsManifest ?: return null
        val variants = manifest.multivariantPlaylist.variants
        val lowest = variants
            .filter { v -> v.format.codecs.orEmpty().let { !it.contains("hvc") && !it.contains("hev") && !it.contains("av01") } }
            .minByOrNull { if (it.format.height > 0) it.format.height else it.format.bitrate }
        source = lowest?.url?.toString() ?: return null
        val software = MediaCodecSelector { mime, secure, tunneling ->
            MediaCodecSelector.DEFAULT.getDecoderInfos(mime, secure, tunneling).filter {
                // Android's own decoders run on the processor even where the flag is missing.
                it.softwareOnly || it.name.startsWith("OMX.google.") || it.name.startsWith("c2.android.")
            }
        }
        val p = ExoPlayer.Builder(context, DefaultRenderersFactory(context).setMediaCodecSelector(software))
            .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(http)))
            .setLoadControl(DefaultLoadControl.Builder().setBufferDurationsMs(1_000, 1_000, 0, 0).build())
            .setSeekParameters(SeekParameters.CLOSEST_SYNC)
            .build()
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        p.addListener(object : Player.Listener {
            override fun onRenderedFirstFrame() = onFrame(true)

            override fun onVideoSizeChanged(size: VideoSize) {
                if (size.width > 0 && size.height > 0) aspect = size.width * size.pixelWidthHeightRatio / size.height
            }

            override fun onTracksChanged(tracks: Tracks) {
                // No software decoder for this video: better no window than an empty one.
                if (!tracks.isEmpty && !tracks.isTypeSelected(C.TRACK_TYPE_VIDEO)) giveUp("no software decoder")
            }

            override fun onPlaybackStateChanged(state: Int) {
                if (state != Player.STATE_READY || wantedMs < 0) return
                val next = wantedMs
                wantedMs = -1
                p.seekTo(next)
            }

            override fun onPlayerError(error: PlaybackException) = giveUp("${error.errorCodeName}: ${error.cause}")
        })
        view?.let(p::setVideoTextureView)
        p.setMediaItem(
            MediaItem.Builder().setUri(Uri.parse(passiveUrl(source))).setMimeType(MimeTypes.APPLICATION_M3U8).build(),
        )
        p.playWhenReady = false
        p.prepare()
        player = p
        return p
    }

    private fun giveUp(why: String) {
        Log.w("SeekPreview", "off: $why")
        broken = true
        release()
    }

    fun release() {
        player?.release()
        player = null
        wantedMs = -1
        onFrame(false)
    }
}
