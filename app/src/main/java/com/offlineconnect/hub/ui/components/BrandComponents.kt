package com.offlineconnect.hub.ui.components

import android.graphics.Bitmap
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.offlineconnect.hub.engines.CameraFrameEncoder
import com.offlineconnect.hub.engines.LightShowEngine
import com.offlineconnect.hub.model.FileTransfer
import com.offlineconnect.hub.model.NavTab
import com.offlineconnect.hub.model.VoiceNote
import com.offlineconnect.hub.ui.theme.LocalHubColors
import java.util.Locale

@Composable
fun AppLogo(size: Dp = 44.dp, modifier: Modifier = Modifier) {
    val colors = LocalHubColors.current
    Canvas(modifier = modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val grad = Brush.linearGradient(
            colors = listOf(Color(0xFF007AFF), Color(0xFF0055CC)),
            start = Offset.Zero,
            end = Offset(w, h)
        )
        drawRoundRect(
            brush = grad,
            cornerRadius = CornerRadius(w * 0.28f, w * 0.28f),
            size = Size(w, h)
        )
        // Speech bubble outline
        val bubble = Path().apply {
            moveTo(w * 0.22f, h * 0.30f)
            lineTo(w * 0.78f, h * 0.30f)
            lineTo(w * 0.78f, h * 0.68f)
            lineTo(w * 0.44f, h * 0.68f)
            lineTo(w * 0.28f, h * 0.80f)
            lineTo(w * 0.28f, h * 0.68f)
            lineTo(w * 0.22f, h * 0.68f)
            close()
        }
        drawPath(
            path = bubble,
            color = Color.White.copy(alpha = 0.24f)
        )
        // Paper plane icon
        val plane = Path().apply {
            moveTo(w * 0.28f, h * 0.48f)
            lineTo(w * 0.74f, h * 0.33f)
            lineTo(w * 0.56f, h * 0.70f)
            lineTo(w * 0.47f, h * 0.54f)
            close()
        }
        drawPath(path = plane, color = Color.White)
        drawLine(
            color = colors.brandAccent,
            start = Offset(w * 0.47f, h * 0.54f),
            end = Offset(w * 0.72f, h * 0.35f),
            strokeWidth = w * 0.03f,
            cap = StrokeCap.Round
        )
    }
}

@Composable
fun OpenLoungeIcon(size: Dp = 44.dp, accentHex: String = "#0D7A72") {
    val accent = remember(accentHex) { LightShowEngine.parseHexColor(accentHex, Color(0xFF0D7A72)) }
    Box(
        modifier = Modifier
            .size(size)
            .clip(RoundedCornerShape(14.dp))
            .background(
                Brush.linearGradient(
                    listOf(accent, accent.copy(alpha = 0.75f))
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Icon(
            imageVector = Icons.Default.WifiTethering,
            contentDescription = "Hangout Lounge",
            tint = Color.White,
            modifier = Modifier.size(size * 0.56f)
        )
    }
}

@Composable
fun PeerAvatar(
    name: String,
    initials: String,
    accentHex: String,
    avatarUrl: String? = null,
    online: Boolean? = null,
    size: Dp = 46.dp,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    val baseColor = remember(accentHex) { LightShowEngine.parseHexColor(accentHex, colors.brandAccent) }
    val bmp: Bitmap? = remember(avatarUrl) { CameraFrameEncoder.decodeBase64ToBitmap(avatarUrl) }

    Box(modifier = modifier.size(size)) {
        if (bmp != null) {
            Image(
                bitmap = bmp.asImageBitmap(),
                contentDescription = "$name avatar",
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .clip(CircleShape)
            )
        } else {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .clip(CircleShape)
                    .background(
                        Brush.linearGradient(
                            listOf(baseColor, baseColor.copy(alpha = 0.78f))
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = initials.ifBlank { name.take(2).uppercase() }.take(2),
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = (size.value * 0.36f).sp
                )
            }
        }
        if (online != null) {
            Box(
                modifier = Modifier
                    .size(13.dp)
                    .align(Alignment.BottomEnd)
                    .clip(CircleShape)
                    .background(colors.surfaceElevated)
                    .padding(2.dp)
                    .clip(CircleShape)
                    .background(if (online) colors.onlineBadge else Color(0xFF9CA3AF))
            )
        }
    }
}

@Composable
fun LiveSignalIndicator(rttMs: Int?, connected: Boolean, modifier: Modifier = Modifier) {
    val colors = LocalHubColors.current
    val bars = when {
        !connected -> 0
        rttMs == null -> 4
        rttMs < 35 -> 4
        rttMs < 100 -> 3
        rttMs < 220 -> 2
        else -> 1
    }
    val activeColor = when {
        !connected -> colors.dangerAccent
        bars >= 3 -> colors.onlineBadge
        bars == 2 -> Color(0xFFF59E0B)
        else -> colors.dangerAccent
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(colors.surfaceSoft)
            .padding(horizontal = 10.dp, vertical = 5.dp)
    ) {
        Canvas(modifier = Modifier.size(16.dp, 12.dp)) {
            val barW = size.width / 7f
            for (i in 0 until 4) {
                val hRatio = 0.35f + i * 0.21f
                val h = size.height * hRatio
                drawRoundRect(
                    color = if (i < bars) activeColor else colors.divider,
                    topLeft = Offset(i * barW * 1.8f, size.height - h),
                    size = Size(barW, h),
                    cornerRadius = CornerRadius(2f, 2f)
                )
            }
        }
        Text(
            text = if (!connected) "Offline" else "${rttMs ?: 4}ms",
            style = MaterialTheme.typography.labelSmall,
            color = if (connected) colors.textPrimary else colors.dangerAccent,
            fontWeight = FontWeight.SemiBold
        )
    }
}

@Composable
fun FloatingBottomNav(
    activeTab: NavTab,
    unreadChatsCount: Int,
    onSelectTab: (NavTab) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    Surface(
        shape = RoundedCornerShape(28.dp),
        color = colors.surfaceElevated.copy(alpha = 0.96f),
        shadowElevation = 10.dp,
        tonalElevation = 2.dp,
        modifier = modifier
            .border(1.dp, colors.divider, RoundedCornerShape(28.dp))
            .padding(horizontal = 4.dp)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            NavPillItem(
                label = "Chats",
                icon = Icons.Default.ChatBubbleOutline,
                selectedIcon = Icons.Default.ChatBubble,
                selected = activeTab == NavTab.CHATS,
                badgeCount = unreadChatsCount,
                testTag = "nav_tab_chats",
                onClick = { onSelectTab(NavTab.CHATS) }
            )
            NavPillItem(
                label = "Features",
                icon = Icons.Default.GridView,
                selectedIcon = Icons.Default.GridView,
                selected = activeTab == NavTab.FEATURES,
                badgeCount = 0,
                testTag = "nav_tab_features",
                onClick = { onSelectTab(NavTab.FEATURES) }
            )
            NavPillItem(
                label = "Settings",
                icon = Icons.Default.Settings,
                selectedIcon = Icons.Default.Settings,
                selected = activeTab == NavTab.SETTINGS,
                badgeCount = 0,
                testTag = "nav_tab_settings",
                onClick = { onSelectTab(NavTab.SETTINGS) }
            )
        }
    }
}

@Composable
private fun NavPillItem(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    selectedIcon: androidx.compose.ui.graphics.vector.ImageVector,
    selected: Boolean,
    badgeCount: Int,
    testTag: String,
    onClick: () -> Unit
) {
    val colors = LocalHubColors.current
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .defaultMinSize(minHeight = 48.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(if (selected) colors.navPill else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp)
            .testTag(testTag)
    ) {
        BadgedBox(
            badge = {
                if (badgeCount > 0) {
                    Badge(containerColor = colors.brandAccent, contentColor = Color.White) {
                        Text(if (badgeCount > 99) "99+" else badgeCount.toString())
                    }
                }
            }
        ) {
            Icon(
                imageVector = if (selected) selectedIcon else icon,
                contentDescription = label,
                tint = if (selected) colors.brandAccent else colors.textSecondary,
                modifier = Modifier.size(21.dp)
            )
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            color = if (selected) colors.brandAccent else colors.textSecondary,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium
        )
    }
}

@Composable
fun FileTransferCard(
    transfer: FileTransfer,
    isOutgoing: Boolean,
    onTogglePause: () -> Unit,
    onSaveToDownloads: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    val progress = (transfer.receivedChunks.toFloat() / transfer.totalChunks.coerceAtLeast(1).toFloat()).coerceIn(0f, 1f)
    val animatedProgress by animateFloatAsState(targetValue = if (transfer.status == "completed") 1f else progress, label = "ft")

    val catIcon = when (transfer.category) {
        "archive" -> Icons.Default.FolderZip
        "video" -> Icons.Default.VideoFile
        "image" -> Icons.Default.Image
        "map" -> Icons.Default.Map
        "firmware" -> Icons.Default.Memory
        else -> Icons.AutoMirrored.Filled.InsertDriveFile
    }

    val fg = if (isOutgoing) colors.outgoingText else colors.textPrimary
    val subFg = if (isOutgoing) colors.outgoingText.copy(alpha = 0.78f) else colors.textSecondary

    Column(
        modifier = modifier
            .widthIn(min = 210.dp, max = 280.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(if (isOutgoing) Color.White.copy(alpha = 0.14f) else colors.surfaceSoft)
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(40.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(if (isOutgoing) Color.White.copy(alpha = 0.18f) else colors.brandAccent.copy(alpha = 0.14f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = catIcon,
                    contentDescription = transfer.category,
                    tint = if (isOutgoing) Color.White else colors.brandAccent
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = transfer.name,
                    style = MaterialTheme.typography.labelLarge,
                    color = fg,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                val statusText = when (transfer.status) {
                    "completed" -> String.format(Locale.US, "%.2f MB · Completed", transfer.sizeMB)
                    "paused" -> String.format(Locale.US, "%.2f / %.2f MB · Paused", transfer.transferredMB, transfer.sizeMB)
                    else -> String.format(Locale.US, "%.2f / %.2f MB · %.1f MB/s", transfer.transferredMB, transfer.sizeMB, transfer.speedMBps)
                }
                Text(text = statusText, style = MaterialTheme.typography.bodySmall, color = subFg)
            }
        }
        LinearProgressIndicator(
            progress = { animatedProgress },
            modifier = Modifier
                .fillMaxWidth()
                .height(5.dp)
                .clip(RoundedCornerShape(50)),
            color = if (isOutgoing) Color.White else colors.brandAccent,
            trackColor = if (isOutgoing) Color.White.copy(alpha = 0.25f) else colors.divider
        )
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (transfer.status != "completed") {
                TextButton(
                    onClick = onTogglePause,
                    modifier = Modifier.testTag("file_pause_${transfer.id}")
                ) {
                    Text(
                        text = if (transfer.status == "paused") "Resume" else "Pause",
                        color = if (isOutgoing) Color.White else colors.brandAccent
                    )
                }
            } else {
                TextButton(
                    onClick = onSaveToDownloads,
                    modifier = Modifier.testTag("file_save_${transfer.id}")
                ) {
                    Icon(
                        Icons.Default.Download,
                        contentDescription = "Save file",
                        tint = if (isOutgoing) Color.White else colors.brandAccent,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(Modifier.width(4.dp))
                    Text(
                        text = "Save",
                        color = if (isOutgoing) Color.White else colors.brandAccent
                    )
                }
            }
        }
    }
}

@Composable
fun VoiceMessagePlayer(
    voiceNote: VoiceNote,
    isOutgoing: Boolean,
    isPlaying: Boolean,
    progress: Float,
    onTogglePlay: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    val fg = if (isOutgoing) Color.White else colors.textPrimary
    val bars = remember(voiceNote.id) {
        if (voiceNote.waveform.isNotEmpty()) voiceNote.waveform else List(22) { i -> 0.25f + ((i * 7) % 10) / 14f }
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
            .widthIn(min = 190.dp, max = 260.dp)
            .padding(vertical = 2.dp)
    ) {
        IconButton(
            onClick = onTogglePlay,
            modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .background(if (isOutgoing) Color.White.copy(alpha = 0.2f) else colors.brandAccent.copy(alpha = 0.14f))
                .testTag("voice_play_${voiceNote.id}")
        ) {
            Icon(
                imageVector = if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                contentDescription = if (isPlaying) "Pause voice note" else "Play voice note",
                tint = if (isOutgoing) Color.White else colors.brandAccent
            )
        }
        Canvas(
            modifier = Modifier
                .weight(1f)
                .height(26.dp)
        ) {
            val count = bars.size.coerceAtLeast(1)
            val step = size.width / count
            val barW = (step * 0.56f).coerceAtLeast(2f)
            bars.forEachIndexed { idx, amp ->
                val frac = idx.toFloat() / count.toFloat()
                val active = isPlaying && frac <= progress
                val h = (size.height * amp.coerceIn(0.16f, 1f)).coerceAtLeast(4f)
                drawRoundRect(
                    color = when {
                        active && isOutgoing -> Color.White
                        active -> colors.brandAccent
                        isOutgoing -> Color.White.copy(alpha = 0.48f)
                        else -> colors.textSecondary.copy(alpha = 0.4f)
                    },
                    topLeft = Offset(idx * step, (size.height - h) / 2f),
                    size = Size(barW, h),
                    cornerRadius = CornerRadius(3f, 3f)
                )
            }
        }
        val secs = voiceNote.durationSec.toInt().coerceAtLeast(1)
        Text(
            text = String.format(Locale.US, "%d:%02d", secs / 60, secs % 60),
            style = MaterialTheme.typography.labelSmall,
            color = fg.copy(alpha = 0.85f)
        )
    }
}

@Composable
fun QuickEmojiBar(
    onPick: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val emojis = remember { listOf("❤️", "😂", "👍", "🔥", "😮", "👏", "😢", "🙏") }
    LazyRow(
        modifier = modifier,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp)
    ) {
        items(emojis) { emoji ->
            Surface(
                shape = CircleShape,
                color = LocalHubColors.current.surfaceSoft,
                modifier = Modifier
                    .size(40.dp)
                    .clickable { onPick(emoji) }
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Text(emoji, fontSize = 18.sp)
                }
            }
        }
    }
}
