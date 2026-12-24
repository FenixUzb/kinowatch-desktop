package io.github.fenixuzb.kinowatch.tv.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.PlayCircle
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.KpStatus
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.APP_NAME
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors

@Composable
fun AuthScreen(
    api: KinoApi,
    onSignedIn: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<KpStatus?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    fun requestNewCode() {
        scope.launch {
            busy = true
            error = null
            runCatching { api.kpLogin() }
                .onSuccess { st ->
                    status = st
                    if (st.loggedIn) onSignedIn()
                }
                .onFailure { error = it.message ?: "Не удалось получить код авторизации" }
            busy = false
        }
    }

    LaunchedEffect(Unit) {
        val current = runCatching { api.kpStatus() }.getOrNull()
        if (current?.loggedIn == true) {
            onSignedIn()
            return@LaunchedEffect
        }
        if (current?.pending == true && current.userCode.isNotBlank()) {
            status = current
        } else {
            requestNewCode()
        }
    }

    // Poll every 2.5s while awaiting device activation on kino.watch/device
    LaunchedEffect(status?.userCode) {
        while (true) {
            delay(2500)
            val st = runCatching { api.kpStatus() }.getOrNull() ?: continue
            status = st
            if (st.loggedIn) {
                onSignedIn()
                break
            }
            if (st.error.isNotBlank()) {
                error = st.error
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0xFF102038), KwColors.Bg),
                ),
            ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .padding(if (PHONE) 16.dp else 0.dp)
                .widthIn(max = 620.dp)
                .clip(RoundedCornerShape(28.dp))
                .background(KwColors.PanelDeep)
                .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(28.dp))
                .verticalScroll(rememberScrollState())
                .padding(horizontal = if (PHONE) 20.dp else 44.dp, vertical = if (PHONE) 28.dp else 38.dp),
        ) {
            Icon(
                imageVector = if (PHONE) Icons.Rounded.PlayCircle else Icons.Rounded.Tv,
                contentDescription = null,
                tint = KwColors.Accent,
                modifier = Modifier.size(48.dp),
            )
            Spacer(Modifier.height(14.dp))
            Text(
                text = APP_NAME,
                color = Color.White,
                fontSize = 30.sp,
                fontWeight = FontWeight.Bold,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                text = if (PHONE) "Вход через сайт kino.watch" else "Активация телевизора без ввода пароля с пульта",
                color = KwColors.TextSecondary,
                fontSize = 15.sp,
                textAlign = TextAlign.Center,
            )

            Spacer(Modifier.height(28.dp))

            val uri = status?.verificationUri?.ifBlank { "https://kino.watch/device" } ?: "https://kino.watch/device"
            val code = status?.userCode.orEmpty()

            if (busy && code.isBlank()) {
                CircularProgressIndicator(color = KwColors.Accent, modifier = Modifier.size(40.dp))
                Spacer(Modifier.height(12.dp))
                Text("Запрос кода у kino.watch…", color = KwColors.TextSecondary, fontSize = 14.sp)
            } else if (code.isNotBlank()) {
                Text(
                    text = if (PHONE) "1. Откройте страницу:" else "1. Откройте на телефоне или ПК:",
                    color = KwColors.TextSecondary,
                    fontSize = 14.sp,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = uri,
                    color = KwColors.AccentBright,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(20.dp))
                Text(
                    text = "2. Введите код устройства:",
                    color = KwColors.TextSecondary,
                    fontSize = 14.sp,
                )
                Spacer(Modifier.height(10.dp))
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(18.dp))
                        .background(Color(0x33183A66))
                        .border(2.dp, KwColors.Accent, RoundedCornerShape(18.dp))
                        .padding(horizontal = if (PHONE) 24.dp else 36.dp, vertical = 16.dp),
                ) {
                    Text(
                        text = code,
                        color = Color.White,
                        fontSize = if (PHONE) 34.sp else 44.sp,
                        fontWeight = FontWeight.ExtraBold,
                        fontFamily = FontFamily.Monospace,
                        letterSpacing = 6.sp,
                    )
                }
                if (PHONE) {
                    // The page opens on this very phone, so nothing needs retyping.
                    val context = LocalContext.current
                    Spacer(Modifier.height(16.dp))
                    TvActionButton("Скопировать код и открыть сайт", icon = Icons.Rounded.OpenInBrowser, primary = true, onClick = {
                        copyCode(context, code)
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri))) }
                            .onFailure { error = "Не нашёлся браузер. Откройте страницу на другом устройстве" }
                    })
                    Spacer(Modifier.height(10.dp))
                    TvActionButton("Скопировать код", icon = Icons.Rounded.ContentCopy, onClick = { copyCode(context, code) })
                }
                Spacer(Modifier.height(16.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(
                        color = KwColors.Accent,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(10.dp))
                    Text(
                        text = if (PHONE) "Жду подтверждения, вход произойдёт сам" else "Ожидание подтверждения… (вход произойдёт автоматически)",
                        color = KwColors.TextMuted,
                        fontSize = 13.sp,
                    )
                }
            }

            if (!error.isNullOrBlank()) {
                Spacer(Modifier.height(16.dp))
                Text(
                    text = error!!,
                    color = KwColors.Error,
                    fontSize = 13.5.sp,
                    textAlign = TextAlign.Center,
                )
            }

            Spacer(Modifier.height(26.dp))
            TvActionButton(
                text = "Получить новый код",
                icon = Icons.Rounded.Refresh,
                primary = code.isBlank(),
                onClick = { requestNewCode() },
            )
        }
    }
}

private fun copyCode(context: Context, code: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("Код kino.watch", code))
}
