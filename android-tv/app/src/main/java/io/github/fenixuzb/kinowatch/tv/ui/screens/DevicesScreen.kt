package io.github.fenixuzb.kinowatch.tv.ui.screens

import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.core.JoinedRoom
import io.github.fenixuzb.kinowatch.tv.core.RemoteLink
import io.github.fenixuzb.kinowatch.tv.core.TvPrefs
import io.github.fenixuzb.kinowatch.tv.data.HomeDevice
import io.github.fenixuzb.kinowatch.tv.data.KinoApi
import io.github.fenixuzb.kinowatch.tv.data.attempt
import io.github.fenixuzb.kinowatch.tv.data.failureText
import io.github.fenixuzb.kinowatch.tv.ui.EDGE
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.launch

/** The other KinoWatch devices at home: pair with one and watch together. */
@Composable
fun DevicesScreen(api: KinoApi, prefs: TvPrefs, remote: RemoteLink) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val joined by remote.joined.collectAsState()
    val people by remote.people.collectAsState()
    var devices by remember { mutableStateOf<List<HomeDevice>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf("") }
    var adding by remember { mutableStateOf<String?>(null) } // the address being paired
    var code by remember { mutableStateOf("") }

    fun run(job: suspend () -> Unit) {
        if (busy) return
        busy = true
        note = ""
        scope.launch {
            attempt { job() }.onFailure { note = failureText(it) }
            busy = false
        }
    }
    LaunchedEffect(Unit) { attempt { api.devices() }.onSuccess { devices = it } }

    fun find() = run {
        val ip = RemoteLink.homeAddress(context) ?: throw IllegalStateException("Нет домашней сети: подключитесь к Wi-Fi")
        devices = api.devices(ip)
        if (devices.none { it.online }) note = "Никого не нашлось. Включите доступ на втором устройстве и проверьте, что оно в той же сети"
    }
    // Android 17 asks before an app may talk to the devices at home.
    var allowed by remember { mutableStateOf<(() -> Unit)?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) allowed?.invoke() else note = "Без доступа к домашней сети устройства не найти"
    }
    fun atHome(action: () -> Unit) {
        if (Build.VERSION.SDK_INT >= 37 && context.checkSelfPermission(LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED) {
            allowed = action
            permission.launch(LOCAL_NETWORK)
        } else {
            action()
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = EDGE, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        if (!PHONE) item { RemoteCard(api, prefs) }
        item {
            SettingsCard(
                title = "Устройства дома",
                subtitle = "Компьютеры и телевизоры с KinoWatch. Подключите один раз, и фильм пойдёт у всех одновременно",
                action = {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        TvActionButton(if (busy) "Подождите…" else "Найти в сети", icon = Icons.Rounded.Search, onClick = { atHome(::find) })
                        TvActionButton("Ввести адрес", onClick = { adding = "" })
                    }
                },
            )
        }
        if (note.isNotEmpty()) item { Text(note, color = KwColors.Warning, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 20.dp)) }

        adding?.let { addr ->
            item(key = "pair") {
                Column(Modifier.padding(horizontal = if (PHONE) 4.dp else 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        "Код показывает второе устройство: на телевизоре «Настройки → Телефон-пульт», на компьютере «Устройства → Показать код»",
                        color = KwColors.TextSecondary,
                        fontSize = 13.sp,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                        itemVerticalAlignment = Alignment.CenterVertically,
                    ) {
                        Field(addr, "Адрес, например 192.168.1.20", KeyboardType.Uri, 280) { adding = it.trim() }
                        Field(code, "Код", KeyboardType.Number, 130) { code = it.filter(Char::isDigit).take(6) }
                        TvActionButton("Подключить", primary = true, onClick = {
                            if (addr.isEmpty() || code.length != 6) {
                                note = "Нужны адрес и шесть цифр кода"
                            } else {
                                atHome {
                                    run {
                                        api.pairDevice(addr, code)
                                        adding = null
                                        code = ""
                                        devices = api.devices()
                                    }
                                }
                            }
                        })
                        TvActionButton("Отмена", onClick = { adding = null })
                    }
                }
            }
        }

        items(devices, key = { it.addr }) { d ->
            val here = joined?.addr == d.addr
            SettingsCard(
                title = d.name.ifBlank { if (d.tv) "Телевизор" else "Компьютер" },
                subtitle = when {
                    here -> people?.let { "Вы в комнате, всего устройств: $it" } ?: "Подключаюсь к комнате…"
                    d.online -> (if (d.tv) "Телевизор" else "Компьютер") + " · ${d.addr}"
                    else -> "Не отвечает: откройте там KinoWatch"
                },
                action = {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        when {
                            !d.paired -> TvActionButton("Подключить", onClick = { adding = d.addr })
                            here -> TvActionButton("Выйти", active = true, onClick = { remote.join(null) })
                            else -> TvActionButton("Смотреть вместе", icon = Icons.Rounded.Groups, onClick = {
                                atHome { remote.join(JoinedRoom(d.addr, d.name)) }
                            })
                        }
                        if (d.paired) {
                            TvActionButton("Убрать", onClick = {
                                run {
                                    if (here) remote.join(null)
                                    api.forgetDevice(d.addr)
                                    devices = api.devices()
                                }
                            })
                        }
                    }
                },
            )
        }
    }
}

@Composable
private fun Field(value: String, hint: String, type: KeyboardType, width: Int, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        singleLine = true,
        placeholder = { Text(hint, color = KwColors.TextMuted, fontSize = 14.sp, maxLines = 1) },
        keyboardOptions = KeyboardOptions(keyboardType = type, imeAction = ImeAction.Done),
        shape = RoundedCornerShape(16.dp),
        colors = fieldColors(),
        modifier = Modifier.width(width.dp),
    )
}
