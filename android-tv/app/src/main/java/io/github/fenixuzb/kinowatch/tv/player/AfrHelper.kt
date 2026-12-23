package io.github.fenixuzb.kinowatch.tv.player

import android.app.Activity
import android.media.audiofx.LoudnessEnhancer
import android.os.Build
import android.util.Log
import android.view.Display
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Auto Frame Rate (AFR) controller for 4K Android TVs.
 * Matches display refresh rate (23.976 / 24 / 25 / 29.97 / 30 / 50 / 59.94 / 60 Hz)
 * at the TV's native resolution so 4K movies play without 3:2 pulldown judder.
 */
class AfrController(private val activity: Activity) {
    private var originalModeId: Int = 0
    private var appliedFps: Float = 0f

    fun applyForFps(videoFps: Float, enabled: Boolean): Float {
        if (!enabled || videoFps < 10f || videoFps > 125f) return currentRefreshRate()
        if (abs(videoFps - appliedFps) < 0.05f) return currentRefreshRate()

        val display = getCurrentDisplay() ?: return 60f
        val currentMode = display.mode
        if (originalModeId == 0) {
            originalModeId = currentMode.modeId
        }

        // Only pick modes matching the TV's current physical resolution (e.g. 3840x2160)
        val sameRes = display.supportedModes.filter {
            it.physicalWidth == currentMode.physicalWidth &&
                it.physicalHeight == currentMode.physicalHeight
        }
        if (sameRes.size <= 1) return currentMode.refreshRate

        val best = findBestMode(sameRes, videoFps) ?: return currentMode.refreshRate
        if (best.modeId != currentMode.modeId) {
            runCatching {
                val lp = activity.window.attributes
                lp.preferredDisplayModeId = best.modeId
                activity.window.attributes = lp
                appliedFps = videoFps
                Log.i("KinoAFR", "Switched TV mode: ${currentMode.refreshRate}Hz -> ${best.refreshRate}Hz for ${videoFps}fps")
            }
            return best.refreshRate
        }
        appliedFps = videoFps
        return currentMode.refreshRate
    }

    fun restore() {
        if (originalModeId == 0) return
        runCatching {
            val lp = activity.window.attributes
            lp.preferredDisplayModeId = originalModeId
            activity.window.attributes = lp
        }
        originalModeId = 0
        appliedFps = 0f
    }

    fun currentRefreshRate(): Float = getCurrentDisplay()?.mode?.refreshRate ?: 60f

    @Suppress("DEPRECATION")
    private fun getCurrentDisplay(): Display? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            activity.display
        } else {
            activity.windowManager.defaultDisplay
        }
    }

    private fun findBestMode(modes: List<Display.Mode>, fps: Float): Display.Mode? {
        // Exact match (within 0.12 Hz) has highest priority; otherwise integer multiple (2x, 3x, 5x).
        var best: Display.Mode? = null
        var bestScore = Float.MAX_VALUE
        for (m in modes) {
            val hz = m.refreshRate
            if (hz < fps - 0.5f) continue
            val mult = (hz / fps).roundToInt().coerceAtLeast(1)
            val err = abs(hz - fps * mult)
            if (err <= 0.18f) {
                // Prefer exact 1x match (23.976Hz), then 2x (48Hz), then 5x (120Hz)
                val score = err * 100f + (mult - 1) * 5f
                if (score < bestScore) {
                    bestScore = score
                    best = m
                }
            }
        }
        return best
    }
}

/**
 * Night Mode DSP audio normalizer (off / light +4.5dB / strong +9dB)
 * attached directly to ExoPlayer's hardware audioSessionId.
 */
class AudioLevelerController {
    private var enhancer: LoudnessEnhancer? = null
    private var attachedSessionId: Int = 0

    fun apply(audioSessionId: Int, mode: String) {
        if (audioSessionId <= 0) return
        if (mode == "off") {
            runCatching { enhancer?.enabled = false }
            return
        }
        runCatching {
            if (enhancer == null || attachedSessionId != audioSessionId) {
                enhancer?.release()
                enhancer = LoudnessEnhancer(audioSessionId)
                attachedSessionId = audioSessionId
            }
            val gainMb = when (mode) {
                "strong" -> 900  // +9.0 dB
                "light" -> 450   // +4.5 dB
                else -> 0
            }
            enhancer?.setTargetGain(gainMb)
            enhancer?.enabled = gainMb > 0
        }.onFailure {
            Log.w("KinoDSP", "Audio leveler unavailable on this output: ${it.message}")
        }
    }

    fun release() {
        runCatching {
            enhancer?.enabled = false
            enhancer?.release()
        }
        enhancer = null
        attachedSessionId = 0
    }
}
