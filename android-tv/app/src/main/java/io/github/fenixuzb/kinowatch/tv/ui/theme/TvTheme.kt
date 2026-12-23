package io.github.fenixuzb.kinowatch.tv.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object KwColors {
    val Bg = Color(0xFF06080C)
    val BgRaised = Color(0xFF0D1016)
    val Panel = Color(0xCC10141C)
    val PanelDeep = Color(0xEE0A0E16)
    val Card = Color(0xFF141B27)
    val CardHover = Color(0xFF1A2538)
    val Accent = Color(0xFF7FBCFF)
    val AccentBright = Color(0xFF9CD0FF)
    val AccentGlow = Color(0xFF5AA8FF)
    val AccentSurface = Color(0x66183A66)
    val OnAccent = Color(0xFF07101C)
    val TextPrimary = Color(0xFFF2F5FA)
    val TextSecondary = Color(0xFFA2B0C4)
    val TextMuted = Color(0xFF73829A)
    val Hairline = Color(0x22FFFFFF)
    val HairlineStrong = Color(0x44FFFFFF)
    val Success = Color(0xFF7BD88F)
    val Warning = Color(0xFFFFC56B)
    val Error = Color(0xFFFF7A7A)
    val Gold = Color(0xFFF4C562)
    val KpOrange = Color(0xFFFF7A29)
    val ImdbYellow = Color(0xFFF5C518)
}

private val DarkScheme = darkColorScheme(
    primary = KwColors.Accent,
    onPrimary = KwColors.OnAccent,
    secondary = KwColors.AccentBright,
    background = KwColors.Bg,
    onBackground = KwColors.TextPrimary,
    surface = KwColors.BgRaised,
    onSurface = KwColors.TextPrimary,
    surfaceVariant = KwColors.Card,
    onSurfaceVariant = KwColors.TextSecondary,
    error = KwColors.Error,
)

@Composable
fun KinoWatchTvTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkScheme,
        content = content,
    )
}
