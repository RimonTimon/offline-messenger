package com.offlineconnect.hub.ui.screens

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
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
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.offlineconnect.hub.engines.ClockSyncMath
import com.offlineconnect.hub.engines.expectedPositionSec
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.components.PeerAvatar
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState
import kotlinx.coroutines.delay
import java.io.File
import java.util.Locale
import kotlin.math.sin

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WatchPartyScreen(
    ui: AppUiState,
    serverNowProvider: () -> Long,
    onPickVideo: () -> Unit,
    onPlay: (Double, Double) -> Unit,
    onPause: (Double) -> Unit,
    onSeek: (Double) -> Unit,
    onChangeRate: (Double, Double) -> Unit,
    onReaction: (String) -> Unit,
    onInvitePeers: (List<String>) -> Unit,
    onClearVideo: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val colors = LocalHubColors.current
    val state = ui.watchPartyState
    val isHost = ui.role == DeviceRole.HOST
    var showInviteDialog by remember { mutableStateOf(false) }

    val player = remember {
        ExoPlayer.Builder(context).build().apply {
            repeatMode = Player.REPEAT_MODE_OFF
        }
    }

    DisposableEffect(Unit) {
        onDispose { player.release() }
    }

    val video = state.video
    LaunchedEffect(video?.videoId, ui.localMediaBaseUrl) {
        if (video != null && video.streamPath.isNotBlank()) {
            val streamUrl = "${ui.localMediaBaseUrl.trimEnd('/')}${video.streamPath}"
            player.setMediaItem(MediaItem.fromUri(Uri.parse(streamUrl)))
            player.prepare()
        } else {
            player.stop()
            player.clearMediaItems()
        }
    }

    LaunchedEffect(state.playing, state.startAtServerMs, state.offsetSec, state.playbackRate, video?.videoId) {
        if (video == null) return@LaunchedEffect
        if (state.playing) {
            val now = serverNowProvider()
            if (state.startAtServerMs > now) {
                player.pause()
                delay((state.startAtServerMs - now).coerceAtMost(2000L))
            }
            val expectedMs = (state.expectedPositionSec(serverNowProvider()) * 1000.0).toLong()
            if (kotlin.math.abs(player.currentPosition - expectedMs) > 450L) {
                player.seekTo(expectedMs)
            }
            player.setPlaybackSpeed(state.playbackRate.toFloat())
            player.play()
        } else {
            player.pause()
            player.seekTo((state.offsetSec * 1000.0).toLong())
        }
    }

    // Periodic drift correction
    LaunchedEffect(state.playing, video?.videoId) {
        while (state.playing && video != null) {
            delay(1500)
            val expectedSec = state.expectedPositionSec(serverNowProvider())
            val actualSec = player.currentPosition / 1000.0
            val (action, value) = ClockSyncMath.computeDriftAction(actualSec, expectedSec, state.playbackRate)
            when (action) {
                ClockSyncMath.DriftAction.HARD_SEEK -> player.seekTo((value * 1000.0).toLong())
                ClockSyncMath.DriftAction.RATE_NUDGE -> player.setPlaybackSpeed(value.toFloat())
                ClockSyncMath.DriftAction.NONE -> player.setPlaybackSpeed(state.playbackRate.toFloat())
            }
        }
    }

    val reactions = listOf("❤️", "😂", "🔥", "😮", "👏", "🍿", "😭")

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("Watch Party") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("watch_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (isHost && video != null) {
                        IconButton(onClick = { showInviteDialog = true }, modifier = Modifier.testTag("watch_invite_button")) {
                            Icon(Icons.Default.PersonAdd, contentDescription = "Invite Peers")
                        }
                        IconButton(onClick = onClearVideo) {
                            Icon(Icons.Default.Close, contentDescription = "End Watch Party")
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
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
                    .clip(RoundedCornerShape(20.dp))
                    .background(Color.Black),
                contentAlignment = Alignment.Center
            ) {
                if (video != null) {
                    AndroidView(
                        factory = { ctx ->
                            PlayerView(ctx).apply {
                                this.player = player
                                useController = isHost
                            }
                        },
                        update = { pv ->
                            if (pv.player !== player) pv.player = player
                            pv.useController = isHost
                        },
                        modifier = Modifier.fillMaxSize()
                    )
                } else {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.Movie, contentDescription = null, tint = Color.White.copy(alpha = 0.7f), modifier = Modifier.size(44.dp))
                        Text(
                            if (isHost) "Pick a local video to stream to all devices" else "Waiting for Host to select a video...",
                            color = Color.White.copy(alpha = 0.85f),
                            style = MaterialTheme.typography.bodyMedium
                        )
                        if (isHost) {
                            Button(onClick = onPickVideo, modifier = Modifier.testTag("watch_pick_video_button")) {
                                Text("Choose Video")
                            }
                        }
                    }
                }

                // Floating live reaction pills
                LazyRow(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(10.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    items(ui.watchPartyReactions.takeLast(6), key = { it.id }) { rx ->
                        Surface(shape = RoundedCornerShape(50), color = Color.Black.copy(alpha = 0.58f)) {
                            Text(
                                "${rx.emoji} ${rx.senderName}",
                                color = Color.White,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                            )
                        }
                    }
                }
            }

            if (video != null) {
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = colors.surfaceElevated,
                    modifier = Modifier.fillMaxWidth().border(1.dp, colors.divider, RoundedCornerShape(18.dp))
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(video.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                            "${state.readyPeerIds.size} device(s) synced · ${state.playbackRate}x",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary
                        )
                        if (isHost) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Button(
                                    onClick = {
                                        val curSec = player.currentPosition / 1000.0
                                        if (state.playing) onPause(curSec) else onPlay(curSec, state.playbackRate)
                                    },
                                    modifier = Modifier.testTag("watch_play_pause_button")
                                ) {
                                    Icon(if (state.playing) Icons.Default.Pause else Icons.Default.PlayArrow, null)
                                    Spacer(Modifier.width(6.dp))
                                    Text(if (state.playing) "Pause All" else "Play All")
                                }
                                OutlinedButton(onClick = { onSeek((player.currentPosition / 1000.0 + 15.0)) }) {
                                    Text("+15s")
                                }
                                listOf(1.0, 1.25, 1.5).forEach { r ->
                                    FilterChip(
                                        selected = kotlin.math.abs(state.playbackRate - r) < 0.05,
                                        onClick = { onChangeRate(r, player.currentPosition / 1000.0) },
                                        label = { Text("${r}x") }
                                    )
                                }
                            }
                        }
                    }
                }

                // Reaction bar
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(reactions) { emoji ->
                        Surface(
                            shape = CircleShape,
                            color = colors.surfaceElevated,
                            modifier = Modifier
                                .size(48.dp)
                                .border(1.dp, colors.divider, CircleShape)
                                .clickable { onReaction(emoji) }
                        ) {
                            Box(contentAlignment = Alignment.Center) { Text(emoji, fontSize = 20.sp) }
                        }
                    }
                }
            }
        }
    }

    if (showInviteDialog) {
        val selected = remember { mutableStateListOf<String>() }
        AlertDialog(
            onDismissRequest = { showInviteDialog = false },
            title = { Text("Invite to Watch Party") },
            text = {
                LazyColumn(modifier = Modifier.heightIn(max = 220.dp)) {
                    items(ui.peers.filter { it.online }, key = { it.id }) { peer ->
                        val checked = peer.id in selected
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { if (checked) selected.remove(peer.id) else selected.add(peer.id) }
                                .padding(vertical = 6.dp)
                        ) {
                            Checkbox(checked = checked, onCheckedChange = null)
                            Spacer(Modifier.width(8.dp))
                            PeerAvatar(peer.name, peer.initials, peer.accentColor, peer.avatarUrl, size = 32.dp)
                            Spacer(Modifier.width(8.dp))
                            Text(peer.name)
                        }
                    }
                }
            },
            dismissButton = { TextButton(onClick = { showInviteDialog = false }) { Text("Cancel") } },
            confirmButton = {
                Button(onClick = { onInvitePeers(selected.toList()); showInviteDialog = false }) { Text("Send Invite") }
            }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SyncMusicScreen(
    ui: AppUiState,
    assembledFile: File?,
    serverNowProvider: () -> Long,
    onPickAudio: () -> Unit,
    onStartBeat: () -> Unit,
    onPlay: (Double) -> Unit,
    onPause: (Double) -> Unit,
    onSeek: (Double) -> Unit,
    onVolumeChange: (Double) -> Unit,
    onClear: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val colors = LocalHubColors.current
    val state = ui.syncMusicState
    val track = state.track
    val isHost = ui.role == DeviceRole.HOST

    val player = remember {
        ExoPlayer.Builder(context).build().apply {
            repeatMode = Player.REPEAT_MODE_ALL
        }
    }
    DisposableEffect(Unit) { onDispose { player.release() } }

    LaunchedEffect(track?.trackId, assembledFile?.absolutePath) {
        if (track != null && assembledFile != null && assembledFile.exists()) {
            player.setMediaItem(MediaItem.fromUri(Uri.fromFile(assembledFile)))
            player.prepare()
        } else {
            player.stop()
            player.clearMediaItems()
        }
    }

    LaunchedEffect(state.playing, state.startAtServerMs, state.offsetSec, track?.trackId, assembledFile?.absolutePath) {
        if (track == null || assembledFile == null) return@LaunchedEffect
        player.volume = state.masterVolume.toFloat().coerceIn(0f, 1f)
        if (state.playing) {
            val now = serverNowProvider()
            if (state.startAtServerMs > now) {
                player.pause()
                delay((state.startAtServerMs - now).coerceAtMost(2000L))
            }
            val expectedMs = (state.expectedPositionSec(serverNowProvider()) * 1000.0).toLong()
            player.seekTo(expectedMs)
            player.play()
        } else {
            player.pause()
            player.seekTo((state.offsetSec * 1000.0).toLong())
        }
    }

    var vizPhase by remember { mutableFloatStateOf(0f) }
    var positionSec by remember { mutableDoubleStateOf(0.0) }
    LaunchedEffect(state.playing) {
        while (state.playing) {
            vizPhase += 0.25f
            positionSec = player.currentPosition / 1000.0
            delay(50)
        }
    }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("Sync Music") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("music_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (isHost && track != null) {
                        IconButton(onClick = onClear) {
                            Icon(Icons.Default.DeleteOutline, contentDescription = "Clear track")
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
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Surface(
                shape = RoundedCornerShape(24.dp),
                color = colors.surfaceElevated,
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, colors.divider, RoundedCornerShape(24.dp))
            ) {
                Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(74.dp)
                    ) {
                        val bars = 24
                        val step = size.width / bars
                        val w = step * 0.56f
                        for (i in 0 until bars) {
                            val amp = if (state.playing) (0.28f + 0.65f * kotlin.math.abs(sin(vizPhase + i * 0.45f))) else 0.18f
                            val h = size.height * amp
                            drawRoundRect(
                                color = colors.brandAccent,
                                topLeft = Offset(i * step, size.height - h),
                                size = Size(w, h),
                                cornerRadius = CornerRadius(6f, 6f)
                            )
                        }
                    }

                    Text(
                        text = track?.title ?: "No track loaded",
                        style = MaterialTheme.typography.titleLarge,
                        color = colors.textPrimary
                    )
                    Text(
                        text = if (track != null) {
                            "${state.readyPeerIds.size} device(s) ready · ${if (track.isBuiltInBeat) "${track.bpm} BPM Beat" else "Shared Audio"}"
                        } else if (isHost) "Pick an audio file or launch the built-in 124 BPM beat." else "Waiting for Host to broadcast a track...",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )

                    if (track != null && !track.isBuiltInBeat && assembledFile == null) {
                        LinearProgressIndicator(progress = { ui.syncMusicChunkProgress }, modifier = Modifier.fillMaxWidth())
                    }

                    if (isHost) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            OutlinedButton(onClick = onPickAudio, modifier = Modifier.weight(1f).testTag("music_pick_button")) {
                                Icon(Icons.Default.AudioFile, null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Audio File")
                            }
                            Button(onClick = onStartBeat, modifier = Modifier.weight(1f).testTag("music_beat_button")) {
                                Icon(Icons.Default.GraphicEq, null, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("124 BPM Beat")
                            }
                        }
                    }
                }
            }

            if (track != null && isHost) {
                Surface(
                    shape = RoundedCornerShape(20.dp),
                    color = colors.surfaceElevated,
                    modifier = Modifier.fillMaxWidth().border(1.dp, colors.divider, RoundedCornerShape(20.dp))
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Button(
                                onClick = {
                                    if (state.playing) onPause(positionSec) else onPlay(positionSec)
                                },
                                modifier = Modifier.testTag("music_play_pause_button")
                            ) {
                                Icon(if (state.playing) Icons.Default.Pause else Icons.Default.PlayArrow, null)
                                Spacer(Modifier.width(6.dp))
                                Text(if (state.playing) "Pause" else "Play Synced")
                            }
                            Text(
                                String.format(Locale.US, "%.0fs", positionSec),
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.textSecondary
                            )
                            OutlinedButton(onClick = { onSeek(0.0) }) { Text("Restart") }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Default.VolumeUp, contentDescription = "Master volume", tint = colors.brandAccent)
                            Slider(
                                value = state.masterVolume.toFloat(),
                                onValueChange = { onVolumeChange(it.toDouble()) },
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }
                }
            }
        }
    }
}
