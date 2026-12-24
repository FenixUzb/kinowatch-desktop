package io.github.fenixuzb.kinowatch.tv.ui.theme

import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.node.DelegatableNode
import io.github.fenixuzb.kinowatch.tv.ui.PHONE
import androidx.compose.ui.unit.sp

/** Neutral dark glass; the only colour comes from the artwork on the screen (see Ambient). */
object KwColors {
    val Bg = Color(0xFF07080A)
    val BgRaised = Color(0xFF0F1114)
    val PanelDeep = Color(0xF2121317)
    val Card = Color(0xFF17191D)
    val CardHover = Color(0xFF26292F)
    val Neutral = Color(0xFFE3E6EB)

    var Accent by mutableStateOf(Neutral)
    val AccentBright get() = lerp(Accent, Color.White, 0.35f)
    val AccentGlow get() = Accent
    val OnAccent get() = if (Accent.luminance() > 0.3f) Color(0xFF101114) else Color.White

    val Glass = Color(0x14FFFFFF)
    val GlassFocus = Color(0x3DFFFFFF)
    val AccentSurface = GlassFocus
    val Edge = Color(0xE6FFFFFF)

    val TextPrimary = Color(0xFFF1F3F6)
    val TextSecondary = Color(0xFFB4B8C0)
    val TextMuted = Color(0xFF868B95)
    val Hairline = Color(0x22FFFFFF)
    val HairlineStrong = Color(0x40FFFFFF)
    val Success = Color(0xFF7BD88F)
    val Warning = Color(0xFFFFC56B)
    val Error = Color(0xFFFF5F63)
    val Gold = Color(0xFFF4C562)
    val KpOrange = Color(0xFFFF7A29)
    val ImdbYellow = Color(0xFFF5C518)
}

private val DarkScheme = darkColorScheme(
    primary = KwColors.Neutral,
    onPrimary = Color(0xFF101114),
    secondary = KwColors.Neutral,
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
        // Material's body text is set wide apart; on a TV that reads as loose.
        content = {
            CompositionLocalProvider(
                LocalContentColor provides KwColors.TextPrimary,
                // Material shades whatever has the focus; with a remote the glass already shows it.
                LocalIndication provides if (PHONE) LocalIndication.current else NoShade,
                LocalTextStyle provides LocalTextStyle.current.copy(letterSpacing = 0.1.sp),
                content = content,
            )
        },
    )
}

private object NoShade : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = object : Modifier.Node() {}
    override fun equals(other: Any?) = other === this
    override fun hashCode() = 0
}
