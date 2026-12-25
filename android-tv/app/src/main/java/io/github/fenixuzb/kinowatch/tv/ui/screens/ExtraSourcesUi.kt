package io.github.fenixuzb.kinowatch.tv.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.fenixuzb.kinowatch.tv.data.*
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import io.github.fenixuzb.kinowatch.tv.ui.components.TvActionButton
import io.github.fenixuzb.kinowatch.tv.ui.theme.KwColors
import kotlinx.coroutines.launch

data class ExtraSourceTarget(
    val title: String,
    val originalTitle: String = "",
    val year: Int = 0,
    val imdbId: String = "",
    val kinopoiskId: Int = 0,
    val poster: String = "",
    val isSerial: Boolean = false,
    val season: Int = 0,
    val episode: Int = 0,
    val missing: Boolean = false,
)

/**
 * Dialog that queries user-configured extra servers (Stremio, Jellyfin, Web URL templates).
 * Playable HTTP/HLS streams launch directly inside ExoPlayer; web URLs open in browser on Phone
 * or show a scannable QR code (plus optional TV browser launch) on Android TV.
 */
@Composable
internal fun ExtraSourcesDialog(
    target: ExtraSourceTarget,
    api: KinoApi,
    onDismiss: () -> Unit,
    onPlayStream: (title: String, poster: String, season: Int, episode: Int, stream: ExtraStream) -> Unit,
) {
    val context = LocalContext.current
    var season by remember(target) { mutableIntStateOf(if (target.isSerial) target.season.coerceAtLeast(1) else 0) }
    var episode by remember(target) { mutableIntStateOf(if (target.isSerial) target.episode.coerceAtLeast(1) else 0) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var data by remember { mutableStateOf<ResolveSourcesResponse?>(null) }
    var reloadSeq by remember { mutableIntStateOf(0) }
    var qrUrl by remember { mutableStateOf<Pair<String, String>?>(null) }
    var manageOpen by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }

    BackHandler {
        when {
            manageOpen -> {
                manageOpen = false
                reloadSeq++
            }
            qrUrl != null -> qrUrl = null
            else -> onDismiss()
        }
    }

    LaunchedEffect(target, season, episode, reloadSeq) {
        loading = true
        error = null
        attempt {
            api.resolveSources(
                title = target.title,
                originalTitle = target.originalTitle,
                year = target.year,
                imdbId = target.imdbId,
                kinopoiskId = target.kinopoiskId,
                isSerial = target.isSerial,
                season = if (target.isSerial) season else 0,
                episode = if (target.isSerial) episode else 0,
            )
        }
            .onSuccess { data = it }
            .onFailure { error = failureText(it) }
        loading = false
    }

    if (manageOpen) {
        ExtraServersManagerDialog(
            api = api,
            onDismiss = {
                manageOpen = false
                reloadSeq++
            },
        )
        return
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xC8000000))
            .pointerInput(Unit) { detectTapGestures { onDismiss() } }
            .padding(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = if (PHONE) 520.dp else 720.dp)
                .fillMaxWidth()
                .heightIn(max = if (PHONE) 680.dp else 580.dp)
                .pointerInput(Unit) { detectTapGestures { } }
                .clip(RoundedCornerShape(24.dp))
                .background(KwColors.PanelDeep)
                .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(24.dp))
                .padding(if (PHONE) 18.dp else 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val activeQr = qrUrl
            if (activeQr != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    TvActionButton("Назад", icon = Icons.AutoMirrored.Rounded.ArrowBack, onClick = { qrUrl = null })
                    Text(
                        activeQr.first,
                        color = Color.White,
                        fontSize = 19.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                val bmp = remember(activeQr.second) { qrCode(activeQr.second).asImageBitmap() }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Image(
                        bmp,
                        contentDescription = "QR-код ссылки",
                        modifier = Modifier.size(180.dp).clip(RoundedCornerShape(12.dp)),
                        filterQuality = FilterQuality.None,
                    )
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Откройте на телефоне", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                        Text(
                            "Наведите камеру телефона на QR-код, чтобы открыть страницу сразу с выбранным фильмом.",
                            color = KwColors.TextSecondary,
                            fontSize = 13.sp,
                        )
                        Text(
                            activeQr.second,
                            color = KwColors.TextMuted,
                            fontSize = 11.5.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            TvActionButton(
                                text = "Открыть в браузере",
                                icon = Icons.Rounded.OpenInBrowser,
                                onClick = {
                                    if (!openBrowserUrl(context, activeQr.second)) {
                                        note = "На этом устройстве не найден браузер — откройте ссылку по QR-коду с телефона"
                                    }
                                },
                            )
                            TvActionButton(
                                text = "Копировать",
                                icon = Icons.Rounded.ContentCopy,
                                onClick = {
                                    copyToClipboard(context, activeQr.second)
                                    note = "Ссылка скопирована"
                                },
                            )
                        }
                    }
                }
                note?.let { Text(it, color = KwColors.Warning, fontSize = 12.5.sp) }
                return@Column
            }

            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                    Text(
                        "Доп. серверы · ${target.title}",
                        color = Color.White,
                        fontSize = if (PHONE) 17.sp else 20.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val meta = listOfNotNull(
                        target.year.takeIf { it > 0 }?.toString(),
                        if (target.missing) "Нет в каталоге" else null,
                        target.imdbId.takeIf { it.isNotBlank() }?.let { "IMDb $it" },
                        target.kinopoiskId.takeIf { it > 0 }?.let { "КП $it" },
                    ).joinToString(" · ")
                    if (meta.isNotEmpty()) {
                        Text(meta, color = KwColors.TextMuted, fontSize = 12.sp)
                    }
                }
                TvActionButton(
                    text = "Серверы",
                    icon = Icons.Rounded.Settings,
                    onClick = { manageOpen = true },
                )
            }

            // Season / episode steppers for serials
            if (target.isSerial) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Сезон $season", color = KwColors.TextSecondary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    TvActionButton("−", onClick = { if (season > 1) season-- })
                    TvActionButton("+", onClick = { season++ })
                    Spacer(Modifier.width(8.dp))
                    Text("Серия $episode", color = KwColors.TextSecondary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    TvActionButton("−", onClick = { if (episode > 1) episode-- })
                    TvActionButton("+", onClick = { episode++ })
                }
            }

            note?.let { Text(it, color = KwColors.Warning, fontSize = 12.5.sp) }

            // Body
            Column(
                modifier = Modifier
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                when {
                    loading -> {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 24.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            CircularProgressIndicator(color = KwColors.Accent, modifier = Modifier.size(24.dp), strokeWidth = 2.5.dp)
                            Spacer(Modifier.width(12.dp))
                            Text("Опрос дополнительных серверов…", color = KwColors.TextSecondary, fontSize = 14.sp)
                        }
                    }
                    error != null -> {
                        Text(error!!, color = KwColors.Error, fontSize = 14.sp)
                    }
                    data == null || data!!.enabledCount == 0 -> {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(KwColors.Card)
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                if ((data?.configuredCount ?: 0) > 0) "Все дополнительные серверы выключены"
                                else "Дополнительные серверы ещё не добавлены",
                                color = Color.White,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                "Добавьте Stremio-аддон, свой сервер Jellyfin или веб-шаблон URL — потоки будут запускаться прямо во встроенном плеере.",
                                color = KwColors.TextSecondary,
                                fontSize = 13.sp,
                            )
                            TvActionButton(
                                text = "Настроить доп. серверы",
                                icon = Icons.Rounded.Add,
                                primary = true,
                                onClick = { manageOpen = true },
                            )
                        }
                    }
                    else -> {
                        data!!.results.forEach { res ->
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(KwColors.Card)
                                    .border(1.dp, KwColors.Hairline, RoundedCornerShape(16.dp))
                                    .padding(14.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(res.serverName, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                    Text(
                                        serverTypeBadge(res.serverType),
                                        color = KwColors.TextMuted,
                                        fontSize = 11.5.sp,
                                    )
                                }
                                when {
                                    !res.ok -> {
                                        Text(res.error.ifBlank { "Нет ответа от сервера" }, color = KwColors.Warning, fontSize = 13.sp)
                                    }
                                    res.webUrl.isNotBlank() -> {
                                        val handleOpen = {
                                            if (PHONE) {
                                                if (!openBrowserUrl(context, res.webUrl)) {
                                                    qrUrl = res.serverName to res.webUrl
                                                }
                                            } else {
                                                qrUrl = res.serverName to res.webUrl
                                            }
                                        }
                                        FlowRow(
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            verticalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            TvActionButton(
                                                text = if (PHONE) "Открыть в браузере" else "QR-код / открыть",
                                                icon = if (PHONE) Icons.Rounded.OpenInBrowser else Icons.Rounded.QrCode2,
                                                primary = true,
                                                onClick = handleOpen,
                                            )
                                            if (PHONE) {
                                                TvActionButton(
                                                    text = "Копировать",
                                                    icon = Icons.Rounded.ContentCopy,
                                                    onClick = {
                                                        copyToClipboard(context, res.webUrl)
                                                        note = "Ссылка скопирована"
                                                    },
                                                )
                                            }
                                        }
                                    }
                                    res.streams.isEmpty() -> {
                                        Text("Потоки не найдены", color = KwColors.TextMuted, fontSize = 13.sp)
                                    }
                                    else -> {
                                        res.streams.forEach { st ->
                                            val tag = if (st.streamType == "hls") "HLS" else "Прямой"
                                            val label = buildString {
                                                append(st.title)
                                                if (st.playUrl.isNotBlank()) append(" [$tag]")
                                                if (st.details.isNotBlank()) append(" · ${st.details}")
                                            }
                                            if (st.playUrl.isNotBlank()) {
                                                TvActionButton(
                                                    text = label,
                                                    icon = Icons.Rounded.PlayArrow,
                                                    modifier = Modifier.fillMaxWidth(),
                                                    onClick = {
                                                        val epTag = if (target.isSerial) " S${season}E${episode}" else ""
                                                        onDismiss()
                                                        onPlayStream(
                                                            "${target.title}$epTag · ${res.serverName}",
                                                            target.poster,
                                                            season,
                                                            episode,
                                                            st,
                                                        )
                                                    },
                                                )
                                            } else if (st.externalUrl.isNotBlank()) {
                                                TvActionButton(
                                                    text = label,
                                                    icon = if (PHONE) Icons.Rounded.OpenInBrowser else Icons.Rounded.QrCode2,
                                                    modifier = Modifier.fillMaxWidth(),
                                                    onClick = {
                                                        if (PHONE) {
                                                            if (!openBrowserUrl(context, st.externalUrl)) {
                                                                qrUrl = st.title to st.externalUrl
                                                            }
                                                        } else {
                                                            qrUrl = st.title to st.externalUrl
                                                        }
                                                    },
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Footer
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                TvActionButton(
                    text = "Обновить",
                    icon = Icons.Rounded.Refresh,
                    onClick = { reloadSeq++ },
                )
                Spacer(Modifier.weight(1f))
                TvActionButton(
                    text = "Закрыть",
                    primary = true,
                    onClick = onDismiss,
                )
            }
        }
    }
}

/** Card inside SettingsScreen for managing Extra Servers on Phone and TV. */
@Composable
internal fun ExtraServersSettingsSection(
    api: KinoApi,
    refreshKey: Int,
    onOpenManager: () -> Unit,
) {
    var servers by remember { mutableStateOf<List<ExtraServer>>(emptyList()) }
    var loaded by remember { mutableStateOf(false) }

    LaunchedEffect(refreshKey) {
        runCatching { api.extraServers() }.onSuccess {
            servers = it
            loaded = true
        }
    }

    val enabledCount = servers.count { it.enabled }
    val subtitle = when {
        !loaded -> "Stremio-аддоны, Jellyfin и внешние веб-шаблоны URL"
        servers.isEmpty() -> "Не добавлены · можно подключить Stremio, Jellyfin или веб-шаблоны"
        else -> "Подключено: ${servers.size} (активно: $enabledCount) · ${servers.joinToString(", ") { it.name }}"
    }

    SettingsCard(
        title = "Дополнительные серверы",
        subtitle = subtitle,
        action = {
            TvActionButton(
                text = if (servers.isEmpty()) "Добавить" else "Настроить (${servers.size})",
                icon = Icons.Rounded.Dns,
                active = enabledCount > 0,
                onClick = onOpenManager,
            )
        },
    )
}

@Composable
internal fun ExtraServersManagerDialog(
    api: KinoApi,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var servers by remember { mutableStateOf<List<ExtraServer>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var statusMsg by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<ExtraServer?>(null) }
    var editingIdx by remember { mutableStateOf<Int?>(null) }
    var testBusyId by remember { mutableStateOf<String?>(null) }

    BackHandler {
        if (editing != null) {
            editing = null
            editingIdx = null
        } else {
            onDismiss()
        }
    }

    LaunchedEffect(Unit) {
        loading = true
        runCatching { api.extraServers() }
            .onSuccess { servers = it }
            .onFailure { statusMsg = failureText(it) }
        loading = false
    }

    fun persist(next: List<ExtraServer>) {
        scope.launch {
            runCatching { api.saveExtraServers(next) }
                .onSuccess {
                    servers = it
                    statusMsg = "Сохранено"
                }
                .onFailure { statusMsg = failureText(it) }
        }
    }

    val curEdit = editing
    if (curEdit != null) {
        ExtraServerFormDialog(
            initial = curEdit,
            isNew = editingIdx == null,
            api = api,
            onCancel = {
                editing = null
                editingIdx = null
            },
            onSave = { savedItem ->
                val next = if (editingIdx != null) {
                    servers.mapIndexed { i, s -> if (i == editingIdx) savedItem else s }
                } else {
                    servers + savedItem
                }
                editing = null
                editingIdx = null
                persist(next)
            },
        )
        return
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xC8000000))
            .pointerInput(Unit) { detectTapGestures { onDismiss() } }
            .padding(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = if (PHONE) 520.dp else 720.dp)
                .fillMaxWidth()
                .heightIn(max = if (PHONE) 680.dp else 580.dp)
                .pointerInput(Unit) { detectTapGestures { } }
                .clip(RoundedCornerShape(24.dp))
                .background(KwColors.PanelDeep)
                .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(24.dp))
                .padding(if (PHONE) 18.dp else 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Дополнительные серверы", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                TvActionButton(
                    text = "Добавить",
                    icon = Icons.Rounded.Add,
                    primary = true,
                    onClick = {
                        editing = ExtraServer(type = "stremio", enabled = true)
                        editingIdx = null
                    },
                )
            }

            statusMsg?.let { Text(it, color = KwColors.AccentBright, fontSize = 13.sp) }

            Column(
                modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (loading) {
                    Box(Modifier.fillMaxWidth().padding(20.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = KwColors.Accent, modifier = Modifier.size(26.dp))
                    }
                } else if (servers.isEmpty()) {
                    Text(
                        "Серверов пока нет. Нажмите «Добавить», чтобы подключить Stremio-аддон, Jellyfin или веб-шаблон URL.",
                        color = KwColors.TextSecondary,
                        fontSize = 13.5.sp,
                    )
                } else {
                    servers.forEachIndexed { idx, srv ->
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(16.dp))
                                .background(KwColors.Card)
                                .border(1.dp, KwColors.Hairline, RoundedCornerShape(16.dp))
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f).padding(end = 10.dp)) {
                                    Text(
                                        "${srv.name} · ${serverTypeBadge(srv.type)}",
                                        color = if (srv.enabled) Color.White else KwColors.TextMuted,
                                        fontSize = 15.sp,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        srv.url,
                                        color = KwColors.TextMuted,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                TvActionButton(
                                    text = if (srv.enabled) "Вкл" else "Выкл",
                                    active = srv.enabled,
                                    onClick = {
                                        persist(servers.mapIndexed { i, s -> if (i == idx) s.copy(enabled = !s.enabled) else s })
                                    },
                                )
                                TvActionButton(
                                    text = if (testBusyId == srv.id) "Проверка…" else "Тест",
                                    onClick = {
                                        if (testBusyId == null) {
                                            scope.launch {
                                                testBusyId = srv.id
                                                val res = runCatching { api.testSource(srv) }.getOrElse {
                                                    TestSourceResponse(ok = false, error = failureText(it))
                                                }
                                                statusMsg = if (res.ok) {
                                                    "${srv.name}: OK" + listOf(res.name, res.details)
                                                        .filter { it.isNotBlank() }
                                                        .joinToString(" · ")
                                                        .let { if (it.isNotBlank()) " ($it)" else "" }
                                                } else {
                                                    "${srv.name}: ${res.error.ifBlank { "ошибка" }}"
                                                }
                                                testBusyId = null
                                            }
                                        }
                                    },
                                )
                                TvActionButton(
                                    text = "Изменить",
                                    onClick = {
                                        editing = srv
                                        editingIdx = idx
                                    },
                                )
                                TvActionButton(
                                    text = "Удалить",
                                    onClick = {
                                        persist(servers.filterIndexed { i, _ -> i != idx })
                                    },
                                )
                            }
                        }
                    }
                }
            }

            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TvActionButton("Готово", primary = true, onClick = onDismiss)
            }
        }
    }
}

@Composable
private fun ExtraServerFormDialog(
    initial: ExtraServer,
    isNew: Boolean,
    api: KinoApi,
    onCancel: () -> Unit,
    onSave: (ExtraServer) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var type by remember { mutableStateOf(initial.type.ifBlank { "stremio" }) }
    var name by remember { mutableStateOf(initial.name) }
    var url by remember { mutableStateOf(initial.url) }
    var apiKey by remember { mutableStateOf(initial.apiKey) }
    var testing by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    var msgOk by remember { mutableStateOf(false) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xD8000000))
            .pointerInput(Unit) { detectTapGestures { } }
            .padding(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = if (PHONE) 500.dp else 660.dp)
                .fillMaxWidth()
                .clip(RoundedCornerShape(24.dp))
                .background(KwColors.PanelDeep)
                .border(1.dp, KwColors.HairlineStrong, RoundedCornerShape(24.dp))
                .verticalScroll(rememberScrollState())
                .padding(if (PHONE) 18.dp else 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                if (isNew) "Новый сервер" else "Редактировать сервер",
                color = Color.White,
                fontSize = 19.sp,
                fontWeight = FontWeight.Bold,
            )

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf("stremio" to "Stremio", "jellyfin" to "Jellyfin / Emby", "web" to "Веб-шаблон").forEach { (k, lbl) ->
                    TvActionButton(lbl, active = type == k, onClick = { type = k; msg = null })
                }
            }

            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                singleLine = true,
                label = { Text("Название", color = KwColors.TextMuted) },
                placeholder = { Text(if (type == "jellyfin") "Домашний Jellyfin" else "Мой сервер", color = KwColors.TextMuted) },
                shape = RoundedCornerShape(14.dp),
                colors = fieldColors(),
                modifier = Modifier.fillMaxWidth(),
            )

            OutlinedTextField(
                value = url,
                onValueChange = { url = it; msg = null },
                singleLine = true,
                label = { Text(if (type == "web") "Шаблон URL ({kp}, {imdb}, {title})" else "Адрес сервера (http/https)", color = KwColors.TextMuted) },
                placeholder = {
                    Text(
                        when (type) {
                            "jellyfin" -> "http://192.168.1.10:8096"
                            "web" -> "https://www.kinopoisk.ru/film/{kp}/"
                            else -> "https://addon.example.com/manifest.json"
                        },
                        color = KwColors.TextMuted,
                    )
                },
                shape = RoundedCornerShape(14.dp),
                colors = fieldColors(),
                modifier = Modifier.fillMaxWidth(),
            )

            if (type == "jellyfin") {
                OutlinedTextField(
                    value = apiKey,
                    onValueChange = { apiKey = it },
                    singleLine = true,
                    label = { Text("API-ключ Jellyfin", color = KwColors.TextMuted) },
                    shape = RoundedCornerShape(14.dp),
                    colors = fieldColors(),
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            if (type == "web") {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    TvActionButton("КиноПоиск", onClick = {
                        if (name.isBlank()) name = "КиноПоиск"
                        url = "https://www.kinopoisk.ru/film/{kp}/"
                    })
                    TvActionButton("IMDb", onClick = {
                        if (name.isBlank()) name = "IMDb"
                        url = "https://www.imdb.com/title/{imdb}/"
                    })
                }
            }

            msg?.let {
                Text(it, color = if (msgOk) KwColors.Success else KwColors.Error, fontSize = 13.sp)
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                TvActionButton(
                    text = "Сохранить",
                    primary = true,
                    onClick = {
                        val trimmed = url.trim()
                        if (!trimmed.startsWith("http://", true) && !trimmed.startsWith("https://", true)) {
                            msgOk = false
                            msg = "Адрес должен начинаться с http:// или https://"
                            return@TvActionButton
                        }
                        onSave(
                            ExtraServer(
                                id = initial.id.ifBlank { "srv-${System.currentTimeMillis()}" },
                                name = name.trim(),
                                type = type,
                                url = if (type == "web") trimmed else trimmed.trimEnd('/'),
                                apiKey = if (type == "jellyfin") apiKey.trim() else "",
                                enabled = initial.enabled,
                            ),
                        )
                    },
                )
                TvActionButton(
                    text = if (testing) "Проверка…" else "Проверить",
                    onClick = {
                        if (!testing && url.isNotBlank()) {
                            scope.launch {
                                testing = true
                                msg = null
                                val res = runCatching {
                                    api.testSource(
                                        ExtraServer(type = type, url = url.trim(), apiKey = apiKey.trim(), enabled = true),
                                    )
                                }.getOrElse { TestSourceResponse(ok = false, error = failureText(it)) }
                                msgOk = res.ok
                                if (res.ok) {
                                    if (name.isBlank() && res.name.isNotBlank()) name = res.name
                                    msg = listOf(res.name, res.details).filter { it.isNotBlank() }.joinToString(" · ").ifBlank { "Проверка пройдена" }
                                } else {
                                    msg = res.error.ifBlank { "Ошибка подключения" }
                                }
                                testing = false
                            }
                        }
                    },
                )
                TvActionButton("Отмена", onClick = onCancel)
            }
        }
    }
}

private fun serverTypeBadge(type: String): String = when (type) {
    "jellyfin" -> "Jellyfin"
    "web" -> "Веб"
    else -> "Stremio"
}

private fun openBrowserUrl(context: Context, url: String): Boolean {
    return runCatching {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        true
    }.getOrDefault(false)
}

private fun copyToClipboard(context: Context, text: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cm.setPrimaryClip(ClipData.newPlainText("url", text))
}
