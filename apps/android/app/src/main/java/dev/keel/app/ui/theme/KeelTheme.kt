package dev.keel.app.ui.theme

import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.toPath
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.center
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Matrix
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.graphics.shapes.Morph

/** Fixed semantic colors preserved across Obsidian, Porcelain, and Dynamic Color modes. */
data class KeelSemanticColors(
  val isDark: Boolean,
  val amber: Color,
  val amberContainer: Color,
  val onAmberContainer: Color,
  val emerald: Color,
  val emeraldContainer: Color,
  val onEmeraldContainer: Color,
  val danger: Color,
  val dangerContainer: Color,
  val onDangerContainer: Color,
  val cyan: Color,
  val cyanContainer: Color,
  val onCyanContainer: Color,
  val diffAddBg: Color,
  val diffAddFg: Color,
  val diffDelBg: Color,
  val diffDelFg: Color,
)

private val ObsidianColorScheme = darkColorScheme(
  primary = Color(0xFF90B8FF),
  onPrimary = Color(0xFF062961),
  primaryContainer = Color(0xFF193D7A),
  onPrimaryContainer = Color(0xFFDAE6FF),
  secondary = Color(0xFF7DD3FC),
  onSecondary = Color(0xFF003547),
  secondaryContainer = Color(0xFF133B4E),
  onSecondaryContainer = Color(0xFFC9EEFF),
  tertiary = Color(0xFFFFB951),
  onTertiary = Color(0xFF442B00),
  tertiaryContainer = Color(0xFF5B3B00),
  onTertiaryContainer = Color(0xFFFFDEA8),
  background = Color(0xFF0D1016),
  onBackground = Color(0xFFE8EDF5),
  surface = Color(0xFF0D1016),
  onSurface = Color(0xFFE8EDF5),
  surfaceVariant = Color(0xFF1F2633),
  onSurfaceVariant = Color(0xFFA5B0C2),
  surfaceContainerLowest = Color(0xFF090C11),
  surfaceContainerLow = Color(0xFF12161E),
  surfaceContainer = Color(0xFF171C26),
  surfaceContainerHigh = Color(0xFF1F2633),
  surfaceContainerHighest = Color(0xFF283141),
  outline = Color(0xFF717D91),
  outlineVariant = Color(0xFF2B3444),
  error = Color(0xFFFFB4AB),
  onError = Color(0xFF690005),
  errorContainer = Color(0xFF54171A),
  onErrorContainer = Color(0xFFFFDAD6),
)

private val PorcelainColorScheme = lightColorScheme(
  primary = Color(0xFF1F5BD6),
  onPrimary = Color(0xFFFFFFFF),
  primaryContainer = Color(0xFFD8E5FF),
  onPrimaryContainer = Color(0xFF072768),
  secondary = Color(0xFF0369A1),
  onSecondary = Color(0xFFFFFFFF),
  secondaryContainer = Color(0xFFD4EEFF),
  onSecondaryContainer = Color(0xFF002C44),
  tertiary = Color(0xFF9A5B00),
  onTertiary = Color(0xFFFFFFFF),
  tertiaryContainer = Color(0xFFFFE6BC),
  onTertiaryContainer = Color(0xFF381F00),
  background = Color(0xFFF7F9FC),
  onBackground = Color(0xFF111827),
  surface = Color(0xFFF7F9FC),
  onSurface = Color(0xFF111827),
  surfaceVariant = Color(0xFFE2E8F2),
  onSurfaceVariant = Color(0xFF4B5565),
  surfaceContainerLowest = Color(0xFFFFFFFF),
  surfaceContainerLow = Color(0xFFF1F4FA),
  surfaceContainer = Color(0xFFEAEFF7),
  surfaceContainerHigh = Color(0xFFE2E8F2),
  surfaceContainerHighest = Color(0xFFD8E0EE),
  outline = Color(0xFF737E91),
  outlineVariant = Color(0xFFCFD7E6),
  error = Color(0xFFBA1A1A),
  onError = Color(0xFFFFFFFF),
  errorContainer = Color(0xFFFFDAD6),
  onErrorContainer = Color(0xFF410002),
)

private val DarkSemantics = KeelSemanticColors(
  isDark = true,
  amber = Color(0xFFF59E0B),
  amberContainer = Color(0xFF3B2806),
  onAmberContainer = Color(0xFFFFDEA8),
  emerald = Color(0xFF4ADE80),
  emeraldContainer = Color(0xFF103421),
  onEmeraldContainer = Color(0xFFB7F7CC),
  danger = Color(0xFFF87171),
  dangerContainer = Color(0xFF43181A),
  onDangerContainer = Color(0xFFFFDAD6),
  cyan = Color(0xFF38BDF8),
  cyanContainer = Color(0xFF0E3446),
  onCyanContainer = Color(0xFFBAE6FD),
  diffAddBg = Color(0x2B22C55E),
  diffAddFg = Color(0xFF86EFAC),
  diffDelBg = Color(0x2BEF4444),
  diffDelFg = Color(0xFFFCA5A5),
)

private val LightSemantics = KeelSemanticColors(
  isDark = false,
  amber = Color(0xFFB45309),
  amberContainer = Color(0xFFFFE7C2),
  onAmberContainer = Color(0xFF3E1E00),
  emerald = Color(0xFF15803D),
  emeraldContainer = Color(0xFFD9F7E4),
  onEmeraldContainer = Color(0xFF05381A),
  danger = Color(0xFFB91C1C),
  dangerContainer = Color(0xFFFFDFDC),
  onDangerContainer = Color(0xFF410002),
  cyan = Color(0xFF0369A1),
  cyanContainer = Color(0xFFD6EFFF),
  onCyanContainer = Color(0xFF002B42),
  diffAddBg = Color(0x2216A34A),
  diffAddFg = Color(0xFF14532D),
  diffDelBg = Color(0x22DC2626),
  diffDelFg = Color(0xFF7F1D1D),
)

val LocalKeelSemantics = staticCompositionLocalOf { DarkSemantics }

fun isDarkTheme(themeId: String, systemDark: Boolean): Boolean = when (themeId) {
  "porcelain" -> false
  "dynamic" -> systemDark
  else -> true
}

val KeelShapes = Shapes(
  extraSmall = RoundedCornerShape(8.dp),
  small = RoundedCornerShape(14.dp),
  medium = RoundedCornerShape(20.dp),
  large = RoundedCornerShape(26.dp),
  extraLarge = RoundedCornerShape(32.dp),
)

val KeelTypography = Typography(
  headlineMedium = TextStyle(fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.4).sp),
  headlineMediumEmphasized = TextStyle(fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.5).sp),
  headlineSmall = TextStyle(fontSize = 21.sp, lineHeight = 28.sp, fontWeight = FontWeight.Medium, letterSpacing = (-0.2).sp),
  headlineSmallEmphasized = TextStyle(fontSize = 21.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
  titleLarge = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.25).sp),
  titleLargeEmphasized = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.35).sp),
  titleMedium = TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium, letterSpacing = (-0.1).sp),
  titleMediumEmphasized = TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.15).sp),
  titleSmall = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium),
  titleSmallEmphasized = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
  bodyLarge = TextStyle(fontSize = 15.sp, lineHeight = 22.sp, fontWeight = FontWeight.Normal),
  bodyMedium = TextStyle(fontSize = 13.5.sp, lineHeight = 19.sp, fontWeight = FontWeight.Normal),
  bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Normal),
  labelLarge = TextStyle(fontSize = 13.5.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium),
  labelLargeEmphasized = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.5.sp),
  labelMedium = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium),
  labelMediumEmphasized = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold),
  labelSmall = TextStyle(fontSize = 10.5.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.5.sp),
  labelSmallEmphasized = TextStyle(fontSize = 10.5.sp, lineHeight = 14.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.6.sp),
)

/** Animated Shape backed by a [Morph] between two Material 3 Expressive polygons. */
class MorphPolygonShape(
  private val morph: Morph,
  private val progress: Float,
) : Shape {
  override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
    val path = Path()
    morph.toPath(progress = progress, path = path)
    val scaleMatrix = Matrix().apply { scale(x = size.width, y = size.height) }
    path.transform(scaleMatrix)
    path.translate(size.center - path.getBounds().center)
    return Outline.Generic(path)
  }
}

@Composable
fun KeelTheme(themeId: String, content: @Composable () -> Unit) {
  val systemDark = isSystemInDarkTheme()
  val isDark = isDarkTheme(themeId, systemDark)
  val context = LocalContext.current

  val rawScheme: ColorScheme = when (themeId) {
    "porcelain" -> PorcelainColorScheme
    "dynamic" -> {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (systemDark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
      } else {
        if (systemDark) ObsidianColorScheme else PorcelainColorScheme
      }
    }
    else -> ObsidianColorScheme
  }

  val semantics = if (isDark) DarkSemantics else LightSemantics

  MaterialExpressiveTheme(
    colorScheme = rawScheme.copy(
      background = animateColorAsState(rawScheme.background, label = "bg").value,
      surface = animateColorAsState(rawScheme.surface, label = "surface").value,
      surfaceContainerLowest = animateColorAsState(rawScheme.surfaceContainerLowest, label = "scl0").value,
      surfaceContainerLow = animateColorAsState(rawScheme.surfaceContainerLow, label = "scl1").value,
      surfaceContainer = animateColorAsState(rawScheme.surfaceContainer, label = "sc").value,
      surfaceContainerHigh = animateColorAsState(rawScheme.surfaceContainerHigh, label = "sch").value,
      surfaceContainerHighest = animateColorAsState(rawScheme.surfaceContainerHighest, label = "schx").value,
      primary = animateColorAsState(rawScheme.primary, label = "primary").value,
      onPrimary = animateColorAsState(rawScheme.onPrimary, label = "onPrimary").value,
      primaryContainer = animateColorAsState(rawScheme.primaryContainer, label = "pc").value,
      onPrimaryContainer = animateColorAsState(rawScheme.onPrimaryContainer, label = "onPc").value,
      secondaryContainer = animateColorAsState(rawScheme.secondaryContainer, label = "secC").value,
      onSecondaryContainer = animateColorAsState(rawScheme.onSecondaryContainer, label = "onSecC").value,
    ),
    motionScheme = MotionScheme.expressive(),
    shapes = KeelShapes,
    typography = KeelTypography,
  ) {
    CompositionLocalProvider(LocalKeelSemantics provides semantics, content = content)
  }
}
