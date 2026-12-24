package io.github.fenixuzb.kinowatch.tv.ui

import androidx.compose.ui.unit.dp
import io.github.fenixuzb.kinowatch.tv.BuildConfig

/** The phone build shares every screen with the TV one; these are the differences. */
val PHONE = BuildConfig.PHONE

val APP_NAME = if (PHONE) "KinoWatch" else "KinoWatch TV"

/** Space at the sides of a screen. */
val EDGE = if (PHONE) 16.dp else 44.dp

/** A poster in a shelf, and the narrowest one in a grid (three in a row on a phone). */
val POSTER_WIDTH = if (PHONE) 124.dp else 154.dp
val GRID_POSTER = if (PHONE) 100.dp else 154.dp
val GRID_GAP = if (PHONE) 12.dp else 16.dp
