package io.github.fenixuzb.kinowatch.tv.ui.screens

import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import io.github.fenixuzb.kinowatch.tv.core.RemoteLink
import io.github.fenixuzb.kinowatch.tv.core.TvPrefs
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.failureText
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.launch

internal const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

/** The phone remote: a switch, the address as a QR code and a code for a computer. */
@Composable
internal fun RemoteCard(api: KinoApi, prefs: TvPrefs) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val on = prefs.settings.collectAsState().value.remoteEnabled
    var url by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    var code by remember { mutableStateOf<String?>(null) }

    fun enable(value: Boolean) = prefs.update { it.copy(remoteEnabled = value) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) enable(true) else note = "Без доступа к домашней сети телефон не увидит телевизор"
    }

    LaunchedEffect(on) {
        url = null
        code = null
        if (!on) return@LaunchedEffect
        note = null
        attempt { api.setRemoteAccess(true) }
            .onSuccess { access ->
                val ip = RemoteLink.homeAddress(context)
                if (access == null || ip == null) note = "Не удалось открыть доступ: проверьте, что телевизор в домашней сети"
                else url = "http://$ip:${access.port}${access.path}"
            }
            .onFailure { note = failureText(it) }
    }

    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SettingsCard(
            title = "Телефон-пульт и просмотр вместе",
            subtitle = "Поиск с телефона, «Включить на ТВ», пауза и озвучка. Работает в домашней сети, пока KinoWatch открыт на телевизоре",
            action = {
                TvActionButton(
                    text = if (on) "Включено" else "Выключено",
                    active = on,
                    onClick = {
                        when {
                            on -> enable(false)
                            Build.VERSION.SDK_INT >= 37 &&
                                context.checkSelfPermission(LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED ->
                                permission.launch(LOCAL_NETWORK)
                            else -> enable(true)
                        }
                    },
                )
            },
        )
        note?.let { Text(it, color = KwColors.Warning, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 20.dp)) }
        url?.let { link ->
            Row(
                modifier = Modifier.padding(horizontal = 20.dp),
                horizontalArrangement = Arrangement.spacedBy(24.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val qr = remember(link) { qrCode(link).asImageBitmap() }
                Image(qr, contentDescription = "QR-код с адресом пульта", modifier = Modifier.size(170.dp), filterQuality = FilterQuality.None)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Телефон: наведите камеру на код", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                    Text("Ссылка в коде содержит ключ: по ней пульт откроется у любого в вашей сети", color = KwColors.TextSecondary, fontSize = 13.sp)
                    Text(
                        "Компьютер: «Устройства и просмотр вместе», адрес ${link.substringAfter("//").substringBefore('/')}",
                        color = KwColors.TextSecondary,
                        fontSize = 13.sp,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        TvActionButton("Код для компьютера", onClick = {
                            scope.launch {
                                attempt { api.remoteCode() }.onSuccess { code = it }.onFailure { note = failureText(it) }
                            }
                        })
                        code?.let { Text(it, color = KwColors.AccentBright, fontSize = 26.sp, fontWeight = FontWeight.Bold, letterSpacing = 4.sp) }
                    }
                }
            }
        }
    }
}

internal fun qrCode(text: String): Bitmap {
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 2))
    val pixels = IntArray(m.width * m.height) { i ->
        if (m.get(i % m.width, i / m.width)) android.graphics.Color.BLACK else android.graphics.Color.WHITE
    }
    return Bitmap.createBitmap(pixels, m.width, m.height, Bitmap.Config.ARGB_8888)
}
