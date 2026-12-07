package com.offlineconnect.hub.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.offlineconnect.hub.R

val BrandBlueLight = Color(0xFF007AFF)
val BrandBlueDark = Color(0xFF4DA3FF)
val BrandTeal = Color(0xFF0D9488)
val OnlineGreen = Color(0xFF31A24C)
val DangerRed = Color(0xFFE53935)
val WarningAmber = Color(0xFFF59E0B)

data class HubExtendedColors(
    val canvasBackground: Color,
    val surfaceElevated: Color,
    val surfaceSoft: Color,
    val divider: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val brandAccent: Color,
    val incomingBubble: Color,
    val outgoingBubble: Color,
    val outgoingText: Color,
    val navPill: Color,
    val onlineBadge: Color,
    val warningSurface: Color,
    val dangerAccent: Color
)

private val LightExtended = HubExtendedColors(
    canvasBackground = Color(0xFFF6F7F9),
    surfaceElevated = Color(0xFFFFFFFF),
    surfaceSoft = Color(0xFFF0F2F5),
    divider = Color(0xFFE6E8EC),
    textPrimary = Color(0xFF111827),
    textSecondary = Color(0xFF65676B),
    brandAccent = BrandBlueLight,
    incomingBubble = Color(0xFFFFFFFF),
    outgoingBubble = BrandBlueLight,
    outgoingText = Color.White,
    navPill = Color(0xFF007AFF).copy(alpha = 0.12f),
    onlineBadge = OnlineGreen,
    warningSurface = Color(0xFFFEF3C7),
    dangerAccent = DangerRed
)

private val DarkExtended = HubExtendedColors(
    canvasBackground = Color(0xFF0E1117),
    surfaceElevated = Color(0xFF161B22),
    surfaceSoft = Color(0xFF21262D),
    divider = Color(0xFF282E37),
    textPrimary = Color(0xFFE9EDF2),
    textSecondary = Color(0xFF9CA3AF),
    brandAccent = BrandBlueDark,
    incomingBubble = Color(0xFF1C232D),
    outgoingBubble = Color(0xFF1A6ED8),
    outgoingText = Color.White,
    navPill = BrandBlueDark.copy(alpha = 0.18f),
    onlineBadge = Color(0xFF3FB950),
    warningSurface = Color(0xFF3B2E12),
    dangerAccent = Color(0xFFFF6B6B)
)

val LocalHubColors = staticCompositionLocalOf { LightExtended }

private val LightColorScheme = lightColorScheme(
    primary = BrandBlueLight,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFE3F1FF),
    onPrimaryContainer = Color(0xFF00325E),
    secondary = BrandTeal,
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFD5F5F0),
    onSecondaryContainer = Color(0xFF043732),
    background = Color(0xFFF6F7F9),
    onBackground = Color(0xFF111827),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF111827),
    surfaceVariant = Color(0xFFF0F2F5),
    onSurfaceVariant = Color(0xFF65676B),
    outline = Color(0xFFE6E8EC),
    error = DangerRed,
    onError = Color.White
)

private val DarkColorScheme = darkColorScheme(
    primary = BrandBlueDark,
    onPrimary = Color(0xFF081426),
    primaryContainer = Color(0xFF163253),
    onPrimaryContainer = Color(0xFFD6E9FF),
    secondary = Color(0xFF2DD4BF),
    onSecondary = Color(0xFF042F2E),
    secondaryContainer = Color(0xFF11443F),
    onSecondaryContainer = Color(0xFFCCFBF1),
    background = Color(0xFF0E1117),
    onBackground = Color(0xFFE9EDF2),
    surface = Color(0xFF161B22),
    onSurface = Color(0xFFE9EDF2),
    surfaceVariant = Color(0xFF21262D),
    onSurfaceVariant = Color(0xFF9CA3AF),
    outline = Color(0xFF282E37),
    error = Color(0xFFFF6B6B),
    onError = Color(0xFF3A0909)
)

val OutfitFontFamily = FontFamily(
    Font(R.font.outfit, FontWeight.Normal)
)

val PlusJakartaFontFamily = FontFamily(
    Font(R.font.plus_jakarta_sans, FontWeight.Normal)
)

val HubTypography = Typography(
    displaySmall = TextStyle(fontFamily = OutfitFontFamily, fontWeight = FontWeight.Bold, fontSize = 30.sp, lineHeight = 36.sp),
    headlineMedium = TextStyle(fontFamily = OutfitFontFamily, fontWeight = FontWeight.Bold, fontSize = 24.sp, lineHeight = 30.sp),
    headlineSmall = TextStyle(fontFamily = OutfitFontFamily, fontWeight = FontWeight.SemiBold, fontSize = 20.sp, lineHeight = 26.sp),
    titleLarge = TextStyle(fontFamily = OutfitFontFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, lineHeight = 24.sp),
    titleMedium = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, lineHeight = 22.sp),
    titleSmall = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, lineHeight = 20.sp),
    bodyLarge = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.Normal, fontSize = 15.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.Normal, fontSize = 14.sp, lineHeight = 20.sp),
    bodySmall = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.Normal, fontSize = 12.sp, lineHeight = 16.sp),
    labelLarge = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, lineHeight = 20.sp),
    labelMedium = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp),
    labelSmall = TextStyle(fontFamily = PlusJakartaFontFamily, fontWeight = FontWeight.Medium, fontSize = 11.sp, lineHeight = 14.sp)
)

val HubShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp)
)

@Composable
fun OfflineConnectTheme(
    darkTheme: Boolean = false,
    content: @Composable () -> Unit
) {
    val extended = if (darkTheme) DarkExtended else LightExtended
    CompositionLocalProvider(LocalHubColors provides extended) {
        MaterialTheme(
            colorScheme = if (darkTheme) DarkColorScheme else LightColorScheme,
            typography = HubTypography,
            shapes = HubShapes,
            content = content
        )
    }
}
