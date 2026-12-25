package io.github.fenixuzb.kinowatch.tv.core

import android.content.Context
import io.github.fenixuzb.kinowatch.tv.BuildConfig
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

// A phone is often on mobile data: there it is switched on by hand.
private const val PREFETCH_GB = 2 // the most the read-ahead may hold in memory

data class TvSettings(
    val statsMode: String = "bar",          // "bar" | "always" | "off"
    val skipIntroAuto: Boolean = false,     // auto-skip intro from 4-DB
    val afrEnabled: Boolean = true,         // Auto Frame Rate (23.976/24/25/50/60 Hz on 4K TV)
    val audioLeveler: String = "off",       // "off" | "light" | "strong" (Night Mode DSP)
    val incognito: Boolean = false,         // do not save history/timecodes
    val preferredQuality: String = "",      // "" (Auto 4K) | "2160p" | "1080p" | "720p"
    val subSize: String = "md",             // "sm" | "md" | "lg"
    val hideAnimeOnHome: Boolean = false,
    val prefetchGb: Int = PREFETCH_GB,      // read-ahead in memory, 0 = off
    val remoteEnabled: Boolean = false,     // phone remote and shared room, open to the home network
    val seekPreview: Boolean = true,        // pictures over the seek bar
    val launcherRow: Boolean = true,        // "Continue watching" on the TV's home screen
)

class TvPrefs(context: Context) {
    private val sp = context.getSharedPreferences("kinowatch_tv_prefs", Context.MODE_PRIVATE)
    private val _settings = MutableStateFlow(load())
    val settings: StateFlow<TvSettings> = _settings.asStateFlow()

    private fun load(): TvSettings = TvSettings(
        statsMode = sp.getString("stats_mode", "bar") ?: "bar",
        skipIntroAuto = sp.getBoolean("skip_intro_auto", false),
        afrEnabled = sp.getBoolean("afr_enabled", true),
        audioLeveler = sp.getString("audio_leveler", "off") ?: "off",
        incognito = sp.getBoolean("incognito", false),
        preferredQuality = sp.getString("preferred_quality", "") ?: "",
        subSize = sp.getString("sub_size", "md") ?: "md",
        hideAnimeOnHome = sp.getBoolean("hide_anime", false),
        prefetchGb = sp.getInt("prefetch_gb", PREFETCH_GB).coerceIn(0, PREFETCH_GB),
        remoteEnabled = sp.getBoolean("remote_enabled", false),
        seekPreview = sp.getBoolean("seek_preview", true),
        launcherRow = sp.getBoolean("launcher_row", true),
    )

    fun update(transform: (TvSettings) -> TvSettings) {
        val next = transform(_settings.value)
        _settings.value = next
        sp.edit()
            .putString("stats_mode", next.statsMode)
            .putBoolean("skip_intro_auto", next.skipIntroAuto)
            .putBoolean("afr_enabled", next.afrEnabled)
            .putString("audio_leveler", next.audioLeveler)
            .putBoolean("incognito", next.incognito)
            .putString("preferred_quality", next.preferredQuality)
            .putString("sub_size", next.subSize)
            .putBoolean("hide_anime", next.hideAnimeOnHome)
            .putInt("prefetch_gb", next.prefetchGb)
            .putBoolean("remote_enabled", next.remoteEnabled)
            .putBoolean("seek_preview", next.seekPreview)
            .putBoolean("launcher_row", next.launcherRow)
            .apply()
    }

    fun getTitleZoom(itemId: String): Int = sp.getInt("zoom_$itemId", 0)
    fun setTitleZoom(itemId: String, mode: Int) {
        sp.edit().putInt("zoom_$itemId", mode).apply()
    }

    fun getRememberedAudio(itemId: String): String? =
        sp.getString("audio_$itemId", null) ?: sp.getString("audio_global", null)

    fun setRememberedAudio(itemId: String, audioKey: String) {
        sp.edit()
            .putString("audio_$itemId", audioKey)
            .putString("audio_global", audioKey)
            .apply()
    }

    // Per title; an empty string means "off" or "auto" was chosen.
    fun getRememberedSub(itemId: String): String? = sp.getString("sub_$itemId", null)
    fun setRememberedSub(itemId: String, label: String) {
        sp.edit().putString("sub_$itemId", label).apply()
    }

    fun getRememberedQuality(itemId: String): String? = sp.getString("quality_$itemId", null)
    fun setRememberedQuality(itemId: String, label: String) {
        sp.edit().putString("quality_$itemId", label).apply()
    }

    fun getPlaybackSpeed(): Float = sp.getFloat("playback_speed", 1.0f).coerceIn(0.25f, 2.0f)
    fun setPlaybackSpeed(speed: Float) {
        sp.edit().putFloat("playback_speed", speed).apply()
    }
}
