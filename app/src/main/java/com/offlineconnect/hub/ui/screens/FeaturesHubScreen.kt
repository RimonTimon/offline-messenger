package com.offlineconnect.hub.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.offlineconnect.hub.engines.LightShowEngine
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState
import com.offlineconnect.hub.viewmodel.FeatureDestination
import java.util.UUID

private data class FeatureCardMeta(
    val dest: FeatureDestination,
    val title: String,
    val subtitle: String,
    val icon: ImageVector,
    val accent: Color,
    val hostOnly: Boolean = false
)

@Composable
fun FeaturesHubScreen(
    ui: AppUiState,
    onOpenFeature: (FeatureDestination) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    val features = remember {
        listOf(
            FeatureCardMeta(FeatureDestination.WATCH_PARTY, "Watch Party", "Synchronized local cinema & reactions", Icons.Default.Movie, Color(0xFF7C3AED)),
            FeatureCardMeta(FeatureDestination.SYNC_MUSIC, "Sync Music", "Multi-phone synced audio & 124 BPM beat", Icons.Default.MusicNote, Color(0xFF0D9488)),
            FeatureCardMeta(FeatureDestination.MULTI_CAM, "Multi-Cam", "Simultaneous multi-device photo capture", Icons.Default.Cameraswitch, Color(0xFFE11D48)),
            FeatureCardMeta(FeatureDestination.CCTV_ROOM, "CCTV Room", "Host multi-camera live monitor grid", Icons.Default.Security, Color(0xFFD97706), hostOnly = true),
            FeatureCardMeta(FeatureDestination.LIGHT_SYNC, "Light Sync", "Synchronized strobe, rainbow & flashlight", Icons.Default.AutoAwesome, Color(0xFF007AFF)),
            FeatureCardMeta(FeatureDestination.CLIPBOARD, "Shared Clipboard", "Instant LAN copy-paste across devices", Icons.Default.ContentPaste, Color(0xFF059669))
        )
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.canvasBackground)
            .padding(horizontal = 16.dp)
    ) {
        Text(
            "Features",
            style = MaterialTheme.typography.headlineSmall,
            color = colors.textPrimary,
            modifier = Modifier.padding(top = 14.dp, bottom = 4.dp)
        )
        Text(
            "All tools work over your local Wi-Fi or hotspot with zero internet.",
            style = MaterialTheme.typography.bodySmall,
            color = colors.textSecondary,
            modifier = Modifier.padding(bottom = 14.dp)
        )

        LazyVerticalGrid(
            columns = GridCells.Adaptive(minSize = 156.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            contentPadding = PaddingValues(bottom = 104.dp),
            modifier = Modifier.fillMaxSize()
        ) {
            items(features) { item ->
                val restricted = item.hostOnly && ui.role != DeviceRole.HOST
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = colors.surfaceElevated,
                    shadowElevation = 2.dp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 146.dp)
                        .border(1.dp, colors.divider, RoundedCornerShape(20.dp))
                        .clip(RoundedCornerShape(20.dp))
                        .clickable { onOpenFeature(item.dest) }
                        .testTag("feature_card_${item.dest.name.lowercase()}")
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(44.dp)
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(item.accent.copy(alpha = 0.14f)),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(item.icon, contentDescription = item.title, tint = item.accent)
                            }
                            if (item.hostOnly) {
                                Surface(
                                    shape = RoundedCornerShape(50),
                                    color = if (restricted) colors.surfaceSoft else item.accent.copy(alpha = 0.14f)
                                ) {
                                    Text(
                                        text = if (restricted) "Host Only" else "Host",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (restricted) colors.textSecondary else item.accent,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(item.title, style = MaterialTheme.typography.titleMedium, color = colors.textPrimary)
                            Text(item.subtitle, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UniversalClipboardScreen(
    items: List<ClipboardEntry>,
    isHost: Boolean,
    myDeviceId: String,
    onAdd: (String) -> Unit,
    onCopy: (String) -> Unit,
    onDelete: (String) -> Unit,
    onClearAll: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)
    val colors = LocalHubColors.current
    var draft by remember { mutableStateOf("") }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("Shared Clipboard") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("clipboard_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (isHost && items.isNotEmpty()) {
                        IconButton(onClick = onClearAll, modifier = Modifier.testTag("clipboard_clear_button")) {
                            Icon(Icons.Default.DeleteSweep, contentDescription = "Clear all clips")
                        }
                    }
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = draft,
                    onValueChange = { draft = it },
                    placeholder = { Text("Paste text or link to share with LAN...") },
                    maxLines = 3,
                    modifier = Modifier
                        .weight(1f)
                        .testTag("clipboard_input")
                )
                Button(
                    onClick = {
                        if (draft.isNotBlank()) {
                            onAdd(draft)
                            draft = ""
                        }
                    },
                    enabled = draft.isNotBlank(),
                    modifier = Modifier
                        .defaultMinSize(minHeight = 52.dp)
                        .testTag("clipboard_add_button")
                ) {
                    Text("Share")
                }
            }

            if (items.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("No shared clips yet", style = MaterialTheme.typography.bodyMedium, color = colors.textSecondary)
                }
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxSize()) {
                    items(items, key = { it.id }) { clip ->
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = colors.surfaceElevated,
                            modifier = Modifier
                                .fillMaxWidth()
                                .border(1.dp, colors.divider, RoundedCornerShape(16.dp))
                        ) {
                            Row(
                                modifier = Modifier.padding(14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(clip.authorName, style = MaterialTheme.typography.labelMedium, color = colors.brandAccent)
                                    Text(clip.text, style = MaterialTheme.typography.bodyMedium, color = colors.textPrimary)
                                }
                                IconButton(onClick = { onCopy(clip.text) }) {
                                    Icon(Icons.Default.ContentCopy, contentDescription = "Copy clip")
                                }
                                if (isHost || clip.authorId == myDeviceId) {
                                    IconButton(onClick = { onDelete(clip.id) }) {
                                        Icon(Icons.Default.DeleteOutline, contentDescription = "Delete clip", tint = colors.dangerAccent)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PeerCanvasOverlay(
    room: String,
    title: String,
    strokes: List<CanvasStroke>,
    myDeviceId: String,
    onDrawStroke: (CanvasStroke) -> Unit,
    onClear: () -> Unit,
    onClose: () -> Unit
) {
    BackHandler(onBack = onClose)
    val colors = LocalHubColors.current
    val palette = remember { listOf("#007AFF", "#E11D48", "#10B981", "#F59E0B", "#7C3AED", "#111827") }
    var selectedColor by remember { mutableStateOf(palette.first()) }
    var isEraser by remember { mutableStateOf(false) }
    val activePoints = remember { mutableStateListOf<Float>() }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    IconButton(onClick = onClose, modifier = Modifier.testTag("canvas_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Close Canvas")
                    }
                },
                actions = {
                    IconButton(onClick = onClear, modifier = Modifier.testTag("canvas_clear_button")) {
                        Icon(Icons.Default.DeleteSweep, contentDescription = "Clear board")
                    }
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            // Canvas Board
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(12.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(Color.White)
                    .border(1.dp, colors.divider, RoundedCornerShape(20.dp))
            ) {
                Canvas(
                    modifier = Modifier
                        .fillMaxSize()
                        .pointerInput(room, selectedColor, isEraser) {
                            detectDragGestures(
                                onDragStart = { offset ->
                                    activePoints.clear()
                                    activePoints.add((offset.x / size.width).coerceIn(0f, 1f))
                                    activePoints.add((offset.y / size.height).coerceIn(0f, 1f))
                                },
                                onDrag = { change, _ ->
                                    change.consume()
                                    activePoints.add((change.position.x / size.width).coerceIn(0f, 1f))
                                    activePoints.add((change.position.y / size.height).coerceIn(0f, 1f))
                                },
                                onDragEnd = {
                                    if (activePoints.size >= 4) {
                                        onDrawStroke(
                                            CanvasStroke(
                                                id = "st-${UUID.randomUUID().toString().take(8)}",
                                                room = room,
                                                points = activePoints.toList(),
                                                color = if (isEraser) "#FFFFFF" else selectedColor,
                                                width = if (isEraser) 0.026f else 0.008f,
                                                tool = if (isEraser) "eraser" else "pen",
                                                authorId = myDeviceId
                                            )
                                        )
                                    }
                                    activePoints.clear()
                                }
                            )
                        }
                ) {
                    fun renderPoints(pts: List<Float>, color: Color, strokeWidthNorm: Float) {
                        if (pts.size < 4) return
                        val path = Path().apply {
                            moveTo(pts[0] * size.width, pts[1] * size.height)
                            var i = 2
                            while (i + 1 < pts.size) {
                                lineTo(pts[i] * size.width, pts[i + 1] * size.height)
                                i += 2
                            }
                        }
                        drawPath(
                            path = path,
                            color = color,
                            style = Stroke(
                                width = (strokeWidthNorm * size.minDimension).coerceAtLeast(3f),
                                cap = StrokeCap.Round,
                                join = StrokeJoin.Round
                            )
                        )
                    }

                    strokes.forEach { st ->
                        val c = if (st.tool == "eraser") Color.White else LightShowEngine.parseHexColor(st.color)
                        renderPoints(st.points, c, st.width)
                    }
                    if (activePoints.size >= 4) {
                        val c = if (isEraser) Color.White else LightShowEngine.parseHexColor(selectedColor)
                        renderPoints(activePoints, c, if (isEraser) 0.026f else 0.008f)
                    }
                }
            }

            // Toolbar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.surfaceElevated)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                    palette.forEach { hex ->
                        val active = !isEraser && selectedColor == hex
                        Box(
                            modifier = Modifier
                                .size(34.dp)
                                .clip(CircleShape)
                                .background(LightShowEngine.parseHexColor(hex))
                                .border(if (active) 3.dp else 1.dp, if (active) colors.textPrimary else colors.divider, CircleShape)
                                .clickable { isEraser = false; selectedColor = hex }
                        )
                    }
                }
                FilterChip(
                    selected = isEraser,
                    onClick = { isEraser = !isEraser },
                    label = { Text("Eraser") },
                    leadingIcon = { Icon(Icons.Default.CleaningServices, contentDescription = null, modifier = Modifier.size(16.dp)) }
                )
            }
        }
    }
}
