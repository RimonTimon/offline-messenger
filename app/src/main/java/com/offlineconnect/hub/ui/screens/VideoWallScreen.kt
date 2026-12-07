package com.offlineconnect.hub.ui.screens

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.net.Uri
import android.view.TextureView
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.net.toUri
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import com.offlineconnect.hub.engines.ClockSyncMath
import com.offlineconnect.hub.engines.VideoWallEngine
import com.offlineconnect.hub.engines.expectedPositionSec
import com.offlineconnect.hub.model.DeviceRole
import com.offlineconnect.hub.model.Peer
import com.offlineconnect.hub.model.VideoWallConfig
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState
import kotlinx.coroutines.delay
import java.io.File
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VideoWallScreen(
    ui: AppUiState,
    serverNowProvider: () -> Long,
    onPickVideo: () -> Unit,
    onUpdateConfig: (VideoWallConfig) -> Unit,
    onAutoArrange: () -> Unit,
    onAssignTile: (Int, String?) -> Unit,
    onFlashTile: (Int, String) -> Unit,
    onPlay: (Double, Double) -> Unit,
    onPause: (Double) -> Unit,
    onSeek: (Double) -> Unit,
    onChangeRate: (Double, Double) -> Unit,
    onResync: (Double) -> Unit,
    onTileReady: (String) -> Unit,
    onInviteAll: () -> Unit,
    onClearVideo: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val colors = LocalHubColors.current
    val state = ui.videoWallState
    val config = state.config
    val video = state.video
    val isHost = ui.role == DeviceRole.HOST || (ui.role != DeviceRole.USER && ui.isHostVerified)
    val myDeviceId = ui.profile.deviceId

    // Host can switch between pure remote control and tile preview when includeHostAsTile = true
    var hostViewAsTile by remember(config.includeHostAsTile) { mutableStateOf(config.includeHostAsTile) }
    val showingTileMode = !isHost || (config.includeHostAsTile && hostViewAsTile)

    val myTileIndex = remember(config, myDeviceId) {
        VideoWallEngine.resolveTileIndexForDevice(config, myDeviceId)
    }

    // Shared ExoPlayer instance: plays on Host (audio/sync preview) or Tile screen
    val player = remember {
        ExoPlayer.Builder(context).build().apply {
            repeatMode = Player.REPEAT_MODE_OFF
        }
    }
    var videoDimensions by remember { mutableStateOf(16f to 9f) }
    var currentPosMs by remember { mutableLongStateOf(0L) }
    var totalDurMs by remember { mutableLongStateOf(0L) }

    DisposableEffect(Unit) {
        val listener = object : Player.Listener {
            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width > 0 && videoSize.height > 0) {
                    videoDimensions = videoSize.width.toFloat() to videoSize.height.toFloat()
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_READY) {
                    video?.videoId?.let { if (it.isNotBlank()) onTileReady(it) }
                }
            }
        }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            player.release()
        }
    }

    val totalSlotsPreCache = (config.cols.coerceIn(1, 4) * config.rows.coerceIn(1, 4))
    val activeTilesForCache = remember(config, totalSlotsPreCache, state.joinedPeerIds) {
        (0 until totalSlotsPreCache).mapNotNull { config.assignments[it] }.distinct().size.coerceAtLeast(state.joinedPeerIds.size)
    }
    val waitForPreCache = !isHost && VideoWallEngine.shouldUsePreCache(config, activeTilesForCache)

    // Load MediaItem cleanly: prefer pre-cached local file when ready; when pre-cache mode is active
    // on a client, wait for local cache completion to avoid duplicate hotspot streams.
    val mediaSourceKey = remember(video?.videoId, ui.videoWallCachedFilePath, ui.localMediaBaseUrl, waitForPreCache) {
        val vid = video ?: return@remember null
        val cachedPath = ui.videoWallCachedFilePath
        if (!cachedPath.isNullOrBlank() && File(cachedPath).exists()) {
            Uri.fromFile(File(cachedPath)).toString()
        } else if (waitForPreCache) {
            null
        } else if (vid.streamPath.isNotBlank()) {
            "${ui.localMediaBaseUrl.trimEnd('/')}${vid.streamPath}"
        } else null
    }

    LaunchedEffect(mediaSourceKey) {
        if (!mediaSourceKey.isNullOrBlank()) {
            player.setMediaItem(MediaItem.fromUri(mediaSourceKey.toUri()))
            player.prepare()
            if (isHost && video != null) {
                onTileReady(video.videoId)
            }
        } else {
            player.stop()
            player.clearMediaItems()
            currentPosMs = 0L
            totalDurMs = 0L
        }
    }

    // Single-source echo-free audio policy
    val shouldPlayAudio = remember(config, myTileIndex, isHost) {
        VideoWallEngine.shouldTilePlayAudio(config, myTileIndex, isHost)
    }
    LaunchedEffect(shouldPlayAudio) {
        player.volume = if (shouldPlayAudio) 1f else 0f
    }

    // Scheduled play/pause/seek coordination
    LaunchedEffect(state.playing, state.startAtServerMs, state.offsetSec, state.playbackRate, video?.videoId) {
        if (video == null) return@LaunchedEffect
        if (state.playing) {
            val now = serverNowProvider()
            if (state.startAtServerMs > now) {
                player.pause()
                delay((state.startAtServerMs - now).coerceAtMost(2200L))
            }
            val expectedMs = (state.expectedPositionSec(serverNowProvider()) * 1000.0).toLong()
            if (kotlin.math.abs(player.currentPosition - expectedMs) > 250L) {
                player.seekTo(expectedMs)
            }
            player.setPlaybackSpeed(state.playbackRate.toFloat())
            player.play()
        } else {
            player.pause()
            player.seekTo((state.offsetSec * 1000.0).toLong())
        }
    }

    // Tight <30ms Video Wall drift correction loop + live scrubber ticker
    LaunchedEffect(state.playing, state.playbackRate, video?.videoId) {
        var lastAppliedSpeed = state.playbackRate.toFloat()
        while (video != null) {
            currentPosMs = player.currentPosition.coerceAtLeast(0L)
            val d = player.duration
            if (d > 0L) totalDurMs = d
            if (state.playing) {
                val expectedSec = state.expectedPositionSec(serverNowProvider())
                val actualSec = player.currentPosition / 1000.0
                val (action, value) = VideoWallEngine.computeTightDriftAction(actualSec, expectedSec, state.playbackRate)
                when (action) {
                    ClockSyncMath.DriftAction.HARD_SEEK -> player.seekTo((value * 1000.0).toLong())
                    ClockSyncMath.DriftAction.RATE_NUDGE -> {
                        val targetSpeed = value.toFloat()
                        if (abs(targetSpeed - lastAppliedSpeed) > 0.005f) {
                            player.setPlaybackSpeed(targetSpeed)
                            lastAppliedSpeed = targetSpeed
                        }
                    }
                    ClockSyncMath.DriftAction.NONE -> {
                        val baseSpeed = state.playbackRate.toFloat()
                        if (abs(baseSpeed - lastAppliedSpeed) > 0.005f) {
                            player.setPlaybackSpeed(baseSpeed)
                            lastAppliedSpeed = baseSpeed
                        }
                    }
                }
            }
            delay(450L)
        }
    }

    if (showingTileMode) {
        VideoWallTilePlayerView(
            ui = ui,
            player = player,
            videoWidth = videoDimensions.first,
            videoHeight = videoDimensions.second,
            myTileIndex = myTileIndex ?: 0,
            isAssigned = myTileIndex != null,
            shouldPlayAudio = shouldPlayAudio,
            isHost = isHost,
            onTogglePlayPause = {
                val sec = player.currentPosition / 1000.0
                if (state.playing) onPause(sec) else onPlay(sec, state.playbackRate)
            },
            onSwitchToRemote = { hostViewAsTile = false },
            onExit = onBack
        )
        return
    }

    // Host Remote Controller View (Clean Minimal M3 UI)
    var pickingSlot by remember { mutableStateOf<Int?>(null) }
    val totalSlots = (config.cols.coerceIn(1, 4) * config.rows.coerceIn(1, 4))
    val activeTileDeviceIds = remember(config, totalSlots) {
        (0 until totalSlots).mapNotNull { config.assignments[it] }.distinct()
    }
    val readyCount = remember(state.readyPeerIds, activeTileDeviceIds) {
        if (activeTileDeviceIds.isEmpty()) state.readyPeerIds.size
        else activeTileDeviceIds.count { it in state.readyPeerIds }
    }
    val preCacheActive = VideoWallEngine.shouldUsePreCache(config, activeTileDeviceIds.size.coerceAtLeast(state.joinedPeerIds.size))

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text("Video Wall", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "${config.cols}×${config.rows} · ${activeTileDeviceIds.size}/$totalSlots assigned",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.textSecondary
                        )
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("videowall_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    IconButton(onClick = onInviteAll, modifier = Modifier.testTag("videowall_invite_button")) {
                        Icon(Icons.Default.GroupAdd, contentDescription = "Invite devices")
                    }
                    if (video != null) {
                        IconButton(onClick = onClearVideo, modifier = Modifier.testTag("videowall_clear_button")) {
                            Icon(Icons.Default.Close, contentDescription = "Clear video")
                        }
                    }
                }
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            // 1. Minimal Visual Wall Preview & Tile Slots
            item {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = colors.surfaceElevated,
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, colors.divider, RoundedCornerShape(20.dp))
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Screen Layout", style = MaterialTheme.typography.titleSmall, color = colors.textPrimary)
                            TextButton(
                                onClick = onAutoArrange,
                                modifier = Modifier.testTag("videowall_auto_arrange")
                            ) {
                                Icon(Icons.Default.AutoFixHigh, contentDescription = null, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("Auto Fit")
                            }
                        }

                        // Preset grid chips (2, 4, 6, 8 screens)
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(VideoWallEngine.GRID_PRESETS) { (c, r) ->
                                val selected = config.cols == c && config.rows == r
                                FilterChip(
                                    selected = selected,
                                    onClick = { onUpdateConfig(config.copy(cols = c, rows = r)) },
                                    label = { Text("${c}×$r (${c * r})") },
                                    modifier = Modifier.testTag("videowall_preset_${c}x$r")
                                )
                            }
                        }

                        // Interactive tile preview grid
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            for (r in 0 until config.rows) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    for (c in 0 until config.cols) {
                                        val idx = r * config.cols + c
                                        val assignedId = config.assignments[idx]
                                        val peer = ui.peers.find { it.id == assignedId }
                                        val isMe = assignedId == myDeviceId
                                        val label = when {
                                            isMe -> "Host (Me)"
                                            peer != null -> peer.shortName
                                            else -> "Tap to assign"
                                        }
                                        val isReady = assignedId != null && assignedId in state.readyPeerIds
                                        val isAudioTile = config.audioMode == "tile" && config.audioTileIndex == idx

                                        Surface(
                                            shape = RoundedCornerShape(14.dp),
                                            color = if (assignedId != null) colors.brandAccent.copy(alpha = 0.10f) else colors.surfaceSoft,
                                            modifier = Modifier
                                                .weight(1f)
                                                .heightIn(min = 66.dp)
                                                .border(
                                                    width = if (assignedId != null) 1.5.dp else 1.dp,
                                                    color = if (assignedId != null) colors.brandAccent.copy(alpha = 0.45f) else colors.divider,
                                                    shape = RoundedCornerShape(14.dp)
                                                )
                                                .clip(RoundedCornerShape(14.dp))
                                                .clickable { pickingSlot = idx }
                                                .testTag("videowall_tile_slot_$idx")
                                        ) {
                                            Column(
                                                modifier = Modifier.padding(8.dp),
                                                verticalArrangement = Arrangement.SpaceBetween
                                            ) {
                                                Row(
                                                    modifier = Modifier.fillMaxWidth(),
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                    verticalAlignment = Alignment.CenterVertically
                                                ) {
                                                    Text(
                                                        "#${idx + 1}",
                                                        style = MaterialTheme.typography.labelMedium,
                                                        fontWeight = FontWeight.Bold,
                                                        color = colors.brandAccent
                                                    )
                                                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                                                        if (isAudioTile) {
                                                            Icon(
                                                                Icons.AutoMirrored.Filled.VolumeUp,
                                                                contentDescription = "Audio tile",
                                                                tint = colors.brandAccent,
                                                                modifier = Modifier.size(14.dp)
                                                            )
                                                        }
                                                        if (assignedId != null && video != null) {
                                                            Box(
                                                                modifier = Modifier
                                                                    .size(8.dp)
                                                                    .clip(CircleShape)
                                                                    .background(if (isReady) Color(0xFF10B981) else Color(0xFFF59E0B))
                                                            )
                                                        }
                                                        if (assignedId != null) {
                                                            Icon(
                                                                Icons.Default.FlashOn,
                                                                contentDescription = "Flash tile",
                                                                tint = colors.textSecondary,
                                                                modifier = Modifier
                                                                    .size(16.dp)
                                                                    .clickable { onFlashTile(idx, assignedId) }
                                                            )
                                                        }
                                                    }
                                                }
                                                Spacer(Modifier.height(4.dp))
                                                Text(
                                                    text = label,
                                                    style = MaterialTheme.typography.bodySmall,
                                                    color = if (assignedId != null) colors.textPrimary else colors.textSecondary,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Orientation + Host-as-Tile row
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                FilterChip(
                                    selected = config.orientation == "landscape",
                                    onClick = { onUpdateConfig(config.copy(orientation = "landscape")) },
                                    label = { Text("Landscape") }
                                )
                                FilterChip(
                                    selected = config.orientation == "portrait",
                                    onClick = { onUpdateConfig(config.copy(orientation = "portrait")) },
                                    label = { Text("Portrait") }
                                )
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text("Host screen", style = MaterialTheme.typography.labelMedium, color = colors.textSecondary)
                                Switch(
                                    checked = config.includeHostAsTile,
                                    onCheckedChange = { checked ->
                                        val nextAssigns = config.assignments.toMutableMap()
                                        if (checked && !nextAssigns.values.contains(myDeviceId)) {
                                            val firstFree = (0 until totalSlots).firstOrNull { !nextAssigns.containsKey(it) } ?: 0
                                            nextAssigns[firstFree] = myDeviceId
                                        } else if (!checked) {
                                            nextAssigns.entries.removeAll { it.value == myDeviceId }
                                        }
                                        onUpdateConfig(config.copy(includeHostAsTile = checked, assignments = nextAssigns))
                                    }
                                )
                            }
                        }

                        if (config.includeHostAsTile && myTileIndex != null) {
                            OutlinedButton(
                                onClick = { hostViewAsTile = true },
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Icon(Icons.Default.Fullscreen, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Enter Tile #${myTileIndex + 1} Display Mode")
                            }
                        }
                    }
                }
            }

            // 2. Movie & Transport Remote Controller
            item {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = colors.surfaceElevated,
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, colors.divider, RoundedCornerShape(20.dp))
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    video?.title ?: "No video selected",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = colors.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    if (video != null) {
                                        val modeTag = if (preCacheActive) "Pre-Cached" else "Live Stream"
                                        "$modeTag · $readyCount/${activeTileDeviceIds.size.coerceAtLeast(1)} ready"
                                    } else {
                                        "Pick a video to stream or pre-cache across phones"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.textSecondary
                                )
                            }
                            FilledTonalButton(
                                onClick = onPickVideo,
                                modifier = Modifier.testTag("videowall_pick_video_button")
                            ) {
                                Icon(Icons.Default.VideoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text(if (video == null) "Choose" else "Change")
                            }
                        }

                        if (video != null) {
                            val durSec = (totalDurMs / 1000.0).takeIf { it > 1.0 } ?: video.durationSec.coerceAtLeast(1.0)
                            val curSec = (currentPosMs / 1000.0).coerceIn(0.0, durSec)
                            var isDragging by remember { mutableStateOf(false) }
                            var dragSec by remember { mutableFloatStateOf(0f) }

                            Slider(
                                value = if (isDragging) dragSec else curSec.toFloat(),
                                onValueChange = { isDragging = true; dragSec = it },
                                onValueChangeFinished = {
                                    isDragging = false
                                    onSeek(dragSec.toDouble())
                                },
                                valueRange = 0f..durSec.toFloat().coerceAtLeast(1f)
                            )

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(formatTimeSec(if (isDragging) dragSec.toDouble() else curSec), style = MaterialTheme.typography.labelSmall, color = colors.textSecondary)
                                Text(formatTimeSec(durSec), style = MaterialTheme.typography.labelSmall, color = colors.textSecondary)
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                OutlinedButton(
                                    onClick = { onSeek((curSec - 10.0).coerceAtLeast(0.0)) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                ) { Text("-10s") }

                                Button(
                                    onClick = {
                                        if (state.playing) onPause(curSec) else onPlay(curSec, state.playbackRate)
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .defaultMinSize(minHeight = 48.dp)
                                        .testTag("videowall_play_pause_button")
                                ) {
                                    Icon(if (state.playing) Icons.Default.Pause else Icons.Default.PlayArrow, null)
                                    Spacer(Modifier.width(6.dp))
                                    Text(if (state.playing) "Pause Wall" else "Play Wall")
                                }

                                OutlinedButton(
                                    onClick = { onSeek((curSec + 10.0).coerceAtMost(durSec)) },
                                    modifier = Modifier.defaultMinSize(minHeight = 48.dp)
                                ) { Text("+10s") }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    listOf(1.0, 1.25, 1.5).forEach { r ->
                                        FilterChip(
                                            selected = kotlin.math.abs(state.playbackRate - r) < 0.05,
                                            onClick = { onChangeRate(r, curSec) },
                                            label = { Text("${r}x") }
                                        )
                                    }
                                }
                                TextButton(
                                    onClick = { onResync(curSec) },
                                    modifier = Modifier.testTag("videowall_resync_button")
                                ) {
                                    Icon(Icons.Default.Sync, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(4.dp))
                                    Text("Re-Sync")
                                }
                            }
                        }
                    }
                }
            }

            // 3. Minimal Calibration, Delivery & Audio Routing Card
            item {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = colors.surfaceElevated,
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, colors.divider, RoundedCornerShape(20.dp))
                ) {
                    Column(
                        modifier = Modifier.padding(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text("Sync & Audio", style = MaterialTheme.typography.titleSmall, color = colors.textPrimary)

                        // Delivery mode
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(
                                listOf(
                                    "auto" to "Auto Delivery",
                                    "precache" to "Pre-Cache (4-8 Phones)",
                                    "live" to "Live Stream"
                                )
                            ) { (mode, label) ->
                                FilterChip(
                                    selected = config.deliveryMode == mode,
                                    onClick = { onUpdateConfig(config.copy(deliveryMode = mode)) },
                                    label = { Text(label) }
                                )
                            }
                        }

                        // Audio output policy
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(
                                listOf(
                                    "host" to "Audio: Host",
                                    "tile" to "Audio: Tile #${config.audioTileIndex + 1}",
                                    "all" to "Audio: All",
                                    "muted" to "Mute Wall"
                                )
                            ) { (mode, label) ->
                                FilterChip(
                                    selected = config.audioMode == mode,
                                    onClick = { onUpdateConfig(config.copy(audioMode = mode)) },
                                    label = { Text(label) }
                                )
                            }
                        }

                        // Bezel gap slider (debounced: commit on drag release to avoid WS flood)
                        var isBezelDragging by remember { mutableStateOf(false) }
                        var bezelDraft by remember(config.bezelPercent) { mutableFloatStateOf(config.bezelPercent.toFloat()) }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Bezel Compensation", style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                            Text("${(if (isBezelDragging) bezelDraft else config.bezelPercent.toFloat()).roundToInt()}%", style = MaterialTheme.typography.labelMedium, color = colors.brandAccent)
                        }
                        Slider(
                            value = if (isBezelDragging) bezelDraft else config.bezelPercent.toFloat(),
                            onValueChange = { v -> isBezelDragging = true; bezelDraft = v },
                            onValueChangeFinished = {
                                isBezelDragging = false
                                onUpdateConfig(config.copy(bezelPercent = bezelDraft.roundToInt().toDouble()))
                            },
                            valueRange = 0f..8f,
                            steps = 7
                        )
                    }
                }
            }
        }
    }

    // Tile slot device picker modal
    pickingSlot?.let { slotIdx ->
        TileDevicePickerDialog(
            slotIndex = slotIdx,
            currentDeviceId = config.assignments[slotIdx],
            includeHost = true,
            myDeviceId = myDeviceId,
            peers = ui.peers,
            audioSelected = config.audioMode == "tile" && config.audioTileIndex == slotIdx,
            onSelectDevice = { devId ->
                if (devId == myDeviceId && !config.includeHostAsTile) {
                    val nextMap = config.assignments.toMutableMap().apply {
                        entries.removeAll { it.value == myDeviceId }
                        put(slotIdx, myDeviceId)
                    }
                    onUpdateConfig(config.copy(includeHostAsTile = true, assignments = nextMap))
                } else {
                    onAssignTile(slotIdx, devId)
                }
                pickingSlot = null
            },
            onSetAsAudioTile = {
                onUpdateConfig(config.copy(audioMode = "tile", audioTileIndex = slotIdx))
                pickingSlot = null
            },
            onDismiss = { pickingSlot = null }
        )
    }
}

@Composable
private fun VideoWallTilePlayerView(
    ui: AppUiState,
    player: ExoPlayer,
    videoWidth: Float,
    videoHeight: Float,
    myTileIndex: Int,
    isAssigned: Boolean,
    shouldPlayAudio: Boolean,
    isHost: Boolean,
    onTogglePlayPause: () -> Unit,
    onSwitchToRemote: () -> Unit,
    onExit: () -> Unit
) {
    val context = LocalContext.current
    val view = LocalView.current
    val state = ui.videoWallState
    val config = state.config
    val video = state.video
    var flashActive by remember { mutableStateOf(false) }
    LaunchedEffect(ui.videoWallFlashUntilMs) {
        val remaining = ui.videoWallFlashUntilMs - System.currentTimeMillis()
        if (remaining > 0L) {
            flashActive = true
            delay(remaining)
        }
        flashActive = false
    }
    var showOverlayControls by remember { mutableStateOf(false) }

    // Force immersive full-screen + Host-dictated orientation + uniform brightness + keep-screen-on
    DisposableEffect(config.orientation) {
        val activity = context.findActivity()
        val window = activity?.window
        val prevOrientation = activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        val prevBrightness = window?.attributes?.screenBrightness ?: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE

        activity?.requestedOrientation = if (config.orientation == "portrait") {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        } else {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        window?.attributes = window?.attributes?.apply { screenBrightness = 0.9f }
        if (window != null) {
            val controller = WindowCompat.getInsetsController(window, view)
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        }

        onDispose {
            activity?.requestedOrientation = prevOrientation
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            window?.attributes = window?.attributes?.apply { screenBrightness = prevBrightness }
            if (window != null) {
                WindowCompat.getInsetsController(window, view).show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    val slice = remember(myTileIndex, config.cols, config.rows, config.bezelPercent) {
        VideoWallEngine.computeTileSlice(myTileIndex, config.cols, config.rows, config.bezelPercent)
    }

    var textureViewRef by remember { mutableStateOf<TextureView?>(null) }

    // Apply GPU TextureView matrix whenever size, video dimensions, or slice change
    LaunchedEffect(textureViewRef, videoWidth, videoHeight, slice) {
        val tv = textureViewRef ?: return@LaunchedEffect
        val applyMatrix = {
            if (tv.width > 0 && tv.height > 0) {
                tv.setTransform(
                    VideoWallEngine.computeMatrixForTextureView(
                        tv.width.toFloat(),
                        tv.height.toFloat(),
                        videoWidth,
                        videoHeight,
                        slice
                    )
                )
            }
        }
        tv.post { applyMatrix() }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .pointerInput(Unit) {
                detectTapGestures(
                    onDoubleTap = { showOverlayControls = !showOverlayControls },
                    onLongPress = { showOverlayControls = true }
                )
            }
    ) {
        if (video != null && isAssigned) {
            AndroidView(
                factory = { ctx ->
                    TextureView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                        player.setVideoTextureView(this)
                        addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
                            if (v.width > 0 && v.height > 0) {
                                setTransform(
                                    VideoWallEngine.computeMatrixForTextureView(
                                        v.width.toFloat(),
                                        v.height.toFloat(),
                                        videoWidth,
                                        videoHeight,
                                        slice
                                    )
                                )
                            }
                        }
                        textureViewRef = this
                    }
                },
                update = { tv ->
                    textureViewRef = tv
                    if (tv.width > 0 && tv.height > 0) {
                        tv.setTransform(
                            VideoWallEngine.computeMatrixForTextureView(
                                tv.width.toFloat(),
                                tv.height.toFloat(),
                                videoWidth,
                                videoHeight,
                                slice
                            )
                        )
                    }
                },
                modifier = Modifier.fillMaxSize()
            )
        }

        // Idle / Pre-cache / Unassigned State Overlay
        if (video == null || !isAssigned || (ui.videoWallCacheProgress != null && ui.videoWallCacheProgress < 1f)) {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = if (isAssigned) "#${myTileIndex + 1}" else "WALL",
                    color = Color.White,
                    fontSize = 54.sp,
                    fontWeight = FontWeight.Bold
                )
                val cachePct = ui.videoWallCacheProgress
                val subtitle = when {
                    !isAssigned -> "Waiting for Host to assign this phone to a grid tile"
                    cachePct != null && cachePct < 1f -> "Pre-caching video ${(cachePct * 100).roundToInt()}% for zero-lag sync..."
                    video == null -> "Tile #${myTileIndex + 1} (${config.cols}×${config.rows}) · Waiting for Host video"
                    else -> ""
                }
                if (subtitle.isNotBlank()) {
                    Text(
                        subtitle,
                        color = Color.White.copy(alpha = 0.78f),
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center
                    )
                }
                if (cachePct != null && cachePct < 1f) {
                    LinearProgressIndicator(
                        progress = { cachePct },
                        modifier = Modifier.width(180.dp)
                    )
                }
                Text(
                    "Double-tap screen anytime to exit",
                    color = Color.White.copy(alpha = 0.45f),
                    style = MaterialTheme.typography.labelSmall
                )
            }
        }

        // Flash Tile identification pulse
        AnimatedVisibility(visible = flashActive, enter = fadeIn(), exit = fadeOut()) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color(0xFF007AFF).copy(alpha = 0.45f))
                    .border(8.dp, Color.White),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    "TILE #${myTileIndex + 1}",
                    color = Color.White,
                    fontSize = 44.sp,
                    fontWeight = FontWeight.ExtraBold
                )
            }
        }

        // Subtle corner HUD when double-tapped (or Host mini remote controls)
        AnimatedVisibility(
            visible = showOverlayControls || (isHost && video == null),
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.TopCenter)
                .windowInsetsPadding(WindowInsets.statusBars)
                .padding(12.dp)
        ) {
            Surface(
                shape = RoundedCornerShape(50),
                color = Color.Black.copy(alpha = 0.72f)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text("Tile #${myTileIndex + 1}", color = Color.White, style = MaterialTheme.typography.labelLarge)
                    Icon(
                        if (shouldPlayAudio) Icons.AutoMirrored.Filled.VolumeUp else Icons.AutoMirrored.Filled.VolumeOff,
                        contentDescription = null,
                        tint = Color.White.copy(alpha = 0.8f),
                        modifier = Modifier.size(16.dp)
                    )
                    if (isHost) {
                        IconButton(onClick = onTogglePlayPause, modifier = Modifier.size(36.dp)) {
                            Icon(if (state.playing) Icons.Default.Pause else Icons.Default.PlayArrow, "Play/Pause", tint = Color.White)
                        }
                        TextButton(onClick = onSwitchToRemote) {
                            Text("Remote", color = Color(0xFF60A5FA))
                        }
                    }
                    TextButton(onClick = onExit) {
                        Text("Exit", color = Color(0xFFF87171))
                    }
                }
            }
        }
    }
}

@Composable
private fun TileDevicePickerDialog(
    slotIndex: Int,
    currentDeviceId: String?,
    includeHost: Boolean,
    myDeviceId: String,
    peers: List<Peer>,
    audioSelected: Boolean,
    onSelectDevice: (String?) -> Unit,
    onSetAsAudioTile: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Assign Tile #${slotIndex + 1}") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (includeHost) {
                    ListItem(
                        headlineContent = { Text("Host (This Device)") },
                        leadingContent = { Icon(Icons.Default.PhoneAndroid, null) },
                        trailingContent = { if (currentDeviceId == myDeviceId) Icon(Icons.Default.Check, null) },
                        modifier = Modifier.clickable { onSelectDevice(myDeviceId) }
                    )
                }
                peers.filter { it.online }.forEach { peer ->
                    ListItem(
                        headlineContent = { Text(peer.name) },
                        leadingContent = { Icon(Icons.Default.Smartphone, null) },
                        trailingContent = { if (currentDeviceId == peer.id) Icon(Icons.Default.Check, null) },
                        modifier = Modifier.clickable { onSelectDevice(peer.id) }
                    )
                }
                if (currentDeviceId != null) {
                    HorizontalDivider()
                    ListItem(
                        headlineContent = { Text(if (audioSelected) "Audio plays here" else "Play wall audio on Tile #${slotIndex + 1}") },
                        leadingContent = { Icon(Icons.AutoMirrored.Filled.VolumeUp, null) },
                        modifier = Modifier.clickable(onClick = onSetAsAudioTile)
                    )
                    ListItem(
                        headlineContent = { Text("Clear Slot") },
                        leadingContent = { Icon(Icons.Default.Clear, null) },
                        modifier = Modifier.clickable { onSelectDevice(null) }
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("Close") }
        }
    )
}

private fun formatTimeSec(sec: Double): String {
    val total = sec.roundToInt().coerceAtLeast(0)
    val mins = total / 60
    val rem = total % 60
    return String.format(Locale.US, "%d:%02d", mins, rem)
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
