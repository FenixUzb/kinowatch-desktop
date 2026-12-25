package io.github.fenixuzb.kinowatch.tv.core

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import io.github.fenixuzb.kinowatch.tv.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.util.UUID

sealed class CoreState {
    data object Starting : CoreState()
    data class Ready(val baseUrl: String) : CoreState()
    data class Error(val message: String) : CoreState()
}

/**
 * Manages the embedded native Go engine (libkinowatch.so) running on loopback.
 * Provides persistent machine-id for encrypted credstore tokens across TV reboots,
 * tuned TV RAM budgets, and automatic restart if the OS kills the helper process.
 */
class GoCoreManager(
    private val context: Context,
    private val httpClient: OkHttpClient,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _state = MutableStateFlow<CoreState>(CoreState.Starting)
    val state: StateFlow<CoreState> = _state.asStateFlow()

    @Volatile
    private var process: Process? = null

    @Volatile
    private var baseUrl: String = "http://127.0.0.1:$DEFAULT_PORT"

    fun currentBaseUrl(): String = baseUrl

    fun startAsync() {
        scope.launch { ensureRunning() }
    }

    @Synchronized
    fun stop() {
        val running = process
        process = null // first, so that its exit is not taken for a crash
        runCatching { running?.destroy() }
    }

    private val starting = Mutex()
    private var revivals = 0
    private var lastRevival = 0L

    suspend fun ensureRunning(): Boolean = starting.withLock { startCore() }

    // The system may kill the helper to free memory; bring it back without
    // taking the screen away, a few times at most.
    private suspend fun revive(dead: Process) {
        if (process !== dead || _state.value !is CoreState.Ready) return
        val now = SystemClock.elapsedRealtime()
        if (now - lastRevival > 60_000) revivals = 0
        if (revivals >= 3) {
            _state.value = CoreState.Error("Локальное ядро KinoWatch постоянно завершается")
            return
        }
        lastRevival = now
        delay(500L shl revivals++)
        ensureRunning()
    }

    private suspend fun startCore(): Boolean {
        val current = process
        if (current != null && isProcessAlive(current) && probeHealth(baseUrl)) {
            if (_state.value !is CoreState.Ready) {
                _state.value = CoreState.Ready(baseUrl)
            }
            return true
        }

        // Two engines would share one sign-in and spoil each other's tokens: a slow
        // one gets time to answer, and is gone before another is started.
        if (current != null && isProcessAlive(current)) {
            repeat(4) {
                delay(1_000)
                if (probeHealth(baseUrl)) {
                    _state.value = CoreState.Ready(baseUrl)
                    return true
                }
            }
            process = null
            current.destroy()
            repeat(30) { if (isProcessAlive(current)) delay(100) }
        }

        // Check if an instance from a warm launch is already serving healthily.
        if (probeHealth("http://127.0.0.1:$DEFAULT_PORT")) {
            baseUrl = "http://127.0.0.1:$DEFAULT_PORT"
            _state.value = CoreState.Ready(baseUrl)
            return true
        }

        if (_state.value !is CoreState.Ready) _state.value = CoreState.Starting
        return try {
            val bin = File(context.applicationInfo.nativeLibraryDir, "libkinowatch.so")
            if (!bin.exists()) {
                _state.value = CoreState.Error("Не найден нативный модуль ядра: ${bin.absolutePath}")
                return false
            }
            bin.setExecutable(true, false)

            ensurePersistentMachineId()

            val configDir = File(context.filesDir, "config").apply { mkdirs() }
            val cacheTmp = File(context.cacheDir, "go-tmp").apply { mkdirs() }

            val pb = ProcessBuilder(bin.absolutePath, "-addr", "127.0.0.1:$DEFAULT_PORT")
            pb.directory(context.filesDir)
            pb.redirectErrorStream(true)
            pb.environment().apply {
                put("HOME", context.filesDir.absolutePath)
                put("PREFIX", context.filesDir.absolutePath)
                put("XDG_CONFIG_HOME", configDir.absolutePath)
                put("TMPDIR", cacheTmp.absolutePath)
                // TV-safe RAM budget (works smoothly on 2 GB - 8 GB 4K Android TVs)
                put("KINOWATCH_IMG_CACHE_MB", "48")
                put("KINOWATCH_API_CACHE_MB", "12")
                put("KINOWATCH_HLS_CONCURRENCY", "4")
                put("KINOWATCH_DEVICE_NAME", deviceName())
            }

            val proc = pb.start()
            process = proc

            // Drain stdout/stderr asynchronously and capture READY http://127.0.0.1:<port>
            scope.launch {
                try {
                    BufferedReader(InputStreamReader(proc.inputStream)).use { reader ->
                        var line: String?
                        while (reader.readLine().also { line = it } != null) {
                            val text = line ?: continue
                            if (text.startsWith("READY ")) {
                                val url = text.removePrefix("READY ").trim()
                                if (url.startsWith("http://127.0.0.1:")) {
                                    baseUrl = url
                                    _state.value = CoreState.Ready(url)
                                }
                            } else {
                                Log.d(TAG, text)
                            }
                        }
                    }
                } catch (t: Throwable) {
                    Log.w(TAG, "Core stream closed: ${t.message}")
                }
                runCatching { proc.waitFor() }
                revive(proc)
            }

            // Wait up to 8s for READY signal or /api/health
            repeat(80) {
                if (_state.value is CoreState.Ready && probeHealth(baseUrl)) {
                    return true
                }
                if (probeHealth(baseUrl)) {
                    _state.value = CoreState.Ready(baseUrl)
                    return true
                }
                if (!isProcessAlive(proc)) {
                    _state.value = CoreState.Error("Локальное ядро KinoWatch завершилось при запуске")
                    return false
                }
                delay(100)
            }

            _state.value = CoreState.Error("Таймаут запуска локального ядра KinoWatch")
            false
        } catch (t: Throwable) {
            Log.e(TAG, "Failed to start Go core", t)
            _state.value = CoreState.Error("Ошибка запуска ядра: ${t.message ?: t.javaClass.simpleName}")
            false
        }
    }

    @SuppressLint("HardwareIds")
    private fun ensurePersistentMachineId() {
        val etcDir = File(context.filesDir, "etc").apply { mkdirs() }
        val idFile = File(etcDir, "machine-id")
        if (idFile.exists() && idFile.readText().trim().isNotEmpty()) return
        val androidId = runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        }.getOrNull()?.trim().orEmpty()
        val seed = if (androidId.length >= 8) "kinowatch-tv-$androidId" else "kinowatch-tv-${UUID.randomUUID()}"
        idFile.writeText(seed)
    }

    private fun deviceName(): String {
        val given = if (Build.VERSION.SDK_INT >= 25) {
            Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
        } else null
        return given?.takeIf { it.isNotBlank() } ?: Build.MODEL ?: if (BuildConfig.PHONE) "Телефон" else "Телевизор"
    }

    private fun probeHealth(url: String): Boolean {
        return try {
            val req = Request.Builder().url("$url/api/health").get().build()
            httpClient.newCall(req).execute().use { it.isSuccessful }
        } catch (_: Throwable) {
            false
        }
    }

    private fun isProcessAlive(p: Process): Boolean {
        return try {
            p.exitValue()
            false
        } catch (_: IllegalThreadStateException) {
            true
        }
    }

    companion object {
        private const val TAG = "KinoWatchCore"
        // Each app has its own engine and sign-in, also when both are on one device.
        private val DEFAULT_PORT = if (BuildConfig.PHONE) 18792 else 18791
    }
}
