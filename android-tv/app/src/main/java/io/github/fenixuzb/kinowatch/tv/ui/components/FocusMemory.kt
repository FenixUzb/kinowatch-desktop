package io.github.fenixuzb.kinowatch.tv.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged

/** The last element the remote stood on, so that Back can put it there again. */
class FocusMemory {
    var last: FocusRequester? = null
}

val LocalFocusMemory = compositionLocalOf<FocusMemory?> { null }

/** Reports this element to the surrounding [FocusMemory]. Place it before clickable. */
@Composable
fun Modifier.rememberedFocus(): Modifier {
    val memory = LocalFocusMemory.current ?: return this
    val me = remember { FocusRequester() }
    return focusRequester(me).onFocusChanged { if (it.isFocused) memory.last = me }
}
