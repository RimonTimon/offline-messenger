package com.offlineconnect.hub.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.offlineconnect.hub.engines.CameraFrameEncoder
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.components.PeerAvatar
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState
import kotlinx.coroutines.delay
import java.util.Locale
import java.util.concurrent.Executors

@Composable
fun CallOverlayScreen(
    call: ActiveCall,
    remoteVideoBitmap: Bitmap?,
    remoteScreenBitmap: Bitmap?,
    onToggleMute: () -> Unit,
    onToggleCamera: () -> Unit,
    onFlipCamera: () -> Unit,
    onToggleSpeaker: () -> Unit,
    onSendVideoFrame: (String) -> Unit,
    onEndCall: () -> Unit
) {
    BackHandler(onBack = onEndCall)
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var elapsedSec by remember { mutableIntStateOf(0) }

    LaunchedEffect(call.status, call.startedAtMs) {
        while (call.status == "connected" && call.startedAtMs != null) {
            elapsedSec = ((System.currentTimeMillis() - call.startedAtMs) / 1000L).toInt().coerceAtLeast(0)
            delay(1000)
        }
    }

    var hasAudioPerm by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
    }
    var hasCameraPerm by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { res ->
        hasAudioPerm = res[Manifest.permission.RECORD_AUDIO] ?: hasAudioPerm
        hasCameraPerm = res[Manifest.permission.CAMERA] ?: hasCameraPerm
    }
    LaunchedEffect(Unit) {
        val needed = buildList {
            if (!hasAudioPerm) add(Manifest.permission.RECORD_AUDIO)
            if (!hasCameraPerm && call.mode == "video") add(Manifest.permission.CAMERA)
        }
        if (needed.isNotEmpty()) permLauncher.launch(needed.toTypedArray())
    }

    val previewView = remember { PreviewView(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }

    DisposableEffect(call.mode, call.isCameraOff, call.cameraFacing, hasCameraPerm) {
        if (hasCameraPerm && !call.isCameraOff) {
            val future = ProcessCameraProvider.getInstance(context)
            val listener = Runnable {
                runCatching {
                    val provider = future.get()
                    val preview = Preview.Builder().build().apply { surfaceProvider = previewView.surfaceProvider }
                    val analyzer = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build().apply {
                            setAnalyzer(executor) { proxy ->
                                CameraFrameEncoder.imageProxyToJpegBase64(
                                    proxy,
                                    maxWidth = 340,
                                    quality = 54,
                                    mirrorHorizontal = call.cameraFacing == "front"
                                )?.let(onSendVideoFrame)
                                proxy.close()
                            }
                        }
                    val selector = if (call.cameraFacing == "front") CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                    provider.unbindAll()
                    provider.bindToLifecycle(lifecycleOwner, selector, preview, analyzer)
                }
            }
            future.addListener(listener, ContextCompat.getMainExecutor(context))
            onDispose { runCatching { future.get().unbindAll() } }
        } else onDispose {}
    }
    DisposableEffect(Unit) {
        onDispose { runCatching { executor.shutdown() } }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B1018))
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        val displayRemote = remoteScreenBitmap ?: remoteVideoBitmap
        if (displayRemote != null && (!call.remoteCameraOff || call.remoteScreenSharing)) {
            Image(
                bitmap = displayRemote.asImageBitmap(),
                contentDescription = "${call.peerName} video",
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            Column(
                modifier = Modifier.align(Alignment.Center),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                PeerAvatar(call.peerName, call.peerInitials, call.peerColor, call.peerAvatarUrl, size = 96.dp)
                Text(call.peerName, color = Color.White, style = MaterialTheme.typography.headlineSmall)
                Text(
                    text = if (call.status == "connected") {
                        String.format(Locale.US, "%02d:%02d", elapsedSec / 60, elapsedSec % 60)
                    } else "Calling over LAN...",
                    color = Color(0xFF9CA3AF),
                    style = MaterialTheme.typography.bodyMedium
                )
            }
        }

        if (hasCameraPerm && !call.isCameraOff) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                shadowElevation = 6.dp,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(16.dp)
                    .size(104.dp, 144.dp)
                    .border(1.dp, Color.White.copy(alpha = 0.25f), RoundedCornerShape(16.dp))
            ) {
                AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
            }
        }

        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 28.dp),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically
        ) {
            CallControlCircle(
                icon = if (call.isMuted) Icons.Default.MicOff else Icons.Default.Mic,
                label = "Mute",
                active = call.isMuted,
                onClick = onToggleMute,
                testTag = "call_mute_button"
            )
            CallControlCircle(
                icon = if (call.isSpeakerOn) Icons.Default.VolumeUp else Icons.Default.Hearing,
                label = "Speaker",
                active = call.isSpeakerOn,
                onClick = onToggleSpeaker
            )
            CallControlCircle(
                icon = if (call.isCameraOff) Icons.Default.VideocamOff else Icons.Default.Videocam,
                label = "Camera",
                active = !call.isCameraOff,
                onClick = onToggleCamera,
                testTag = "call_camera_button"
            )
            if (!call.isCameraOff) {
                CallControlCircle(
                    icon = Icons.Default.Cameraswitch,
                    label = "Flip",
                    active = false,
                    onClick = onFlipCamera
                )
            }
            IconButton(
                onClick = onEndCall,
                modifier = Modifier
                    .size(58.dp)
                    .clip(CircleShape)
                    .background(Color(0xFFE53935))
                    .testTag("call_end_button")
            ) {
                Icon(Icons.Default.CallEnd, contentDescription = "End call", tint = Color.White)
            }
        }
    }
}

@Composable
private fun CallControlCircle(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    active: Boolean,
    onClick: () -> Unit,
    testTag: String = ""
) {
    IconButton(
        onClick = onClick,
        modifier = Modifier
            .size(52.dp)
            .clip(CircleShape)
            .background(if (active) Color.White else Color.White.copy(alpha = 0.16f))
            .then(if (testTag.isNotEmpty()) Modifier.testTag(testTag) else Modifier)
    ) {
        Icon(icon, contentDescription = label, tint = if (active) Color.Black else Color.White)
    }
}

@Composable
fun IncomingCallDialog(
    invite: IncomingCallInvite,
    onAccept: () -> Unit,
    onReject: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onReject,
        icon = { PeerAvatar(invite.peerName, invite.peerInitials, "#007AFF", invite.peerAvatarUrl, size = 56.dp) },
        title = { Text("${invite.peerName} is calling") },
        text = { Text("Incoming ${invite.mode} call over local Wi-Fi") },
        dismissButton = {
            Button(
                onClick = onReject,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFE53935)),
                modifier = Modifier.testTag("incoming_call_decline")
            ) { Text("Decline") }
        },
        confirmButton = {
            Button(
                onClick = onAccept,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF16A34A)),
                modifier = Modifier.testTag("incoming_call_accept")
            ) { Text("Accept") }
        }
    )
}

@Composable
fun GroupCallOverlayScreen(
    room: GroupCallRoomSnapshot,
    ui: AppUiState,
    onToggleMute: () -> Unit,
    onToggleVideo: () -> Unit,
    onFlipCamera: () -> Unit,
    onMinimize: () -> Unit,
    onSendVideoFrame: (String) -> Unit,
    onLeave: () -> Unit
) {
    BackHandler(onBack = onMinimize)
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }

    val hasCameraPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
    DisposableEffect(ui.groupCallVideoEnabled, ui.groupCallCameraFacing, hasCameraPerm) {
        if (hasCameraPerm && ui.groupCallVideoEnabled) {
            val future = ProcessCameraProvider.getInstance(context)
            val listener = Runnable {
                runCatching {
                    val provider = future.get()
                    val preview = Preview.Builder().build().apply { surfaceProvider = previewView.surfaceProvider }
                    val analyzer = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build().apply {
                            setAnalyzer(executor) { proxy ->
                                CameraFrameEncoder.imageProxyToJpegBase64(
                                    proxy,
                                    maxWidth = 300,
                                    quality = 50,
                                    mirrorHorizontal = ui.groupCallCameraFacing == "front"
                                )?.let(onSendVideoFrame)
                                proxy.close()
                            }
                        }
                    val selector = if (ui.groupCallCameraFacing == "front") CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                    provider.unbindAll()
                    provider.bindToLifecycle(lifecycleOwner, selector, preview, analyzer)
                }
            }
            future.addListener(listener, ContextCompat.getMainExecutor(context))
            onDispose { runCatching { future.get().unbindAll() } }
        } else onDispose {}
    }
    DisposableEffect(Unit) {
        onDispose { runCatching { executor.shutdown() } }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0E131D))
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text(room.groupName, color = Color.White, style = MaterialTheme.typography.titleMedium)
                    Text("${room.participants.size} in call", color = Color(0xFF9CA3AF), style = MaterialTheme.typography.bodySmall)
                }
                IconButton(onClick = onMinimize) {
                    Icon(Icons.Default.KeyboardArrowDown, contentDescription = "Minimize", tint = Color.White)
                }
            }

            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 156.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                contentPadding = PaddingValues(12.dp),
                modifier = Modifier.weight(1f)
            ) {
                items(room.participants, key = { it.peerId }) { part ->
                    val isSelf = part.peerId == ui.profile.deviceId
                    val frame = ui.groupCallFrames[part.peerId]
                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = Color(0xFF1A2232),
                        modifier = Modifier.aspectRatio(0.85f)
                    ) {
                        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            if (isSelf && ui.groupCallVideoEnabled && hasCameraPerm) {
                                AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
                            } else if (!isSelf && frame != null && part.videoEnabled) {
                                Image(bitmap = frame.asImageBitmap(), contentDescription = part.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                            } else {
                                PeerAvatar(part.name, part.initials, part.accentColor, part.avatarUrl, size = 56.dp)
                            }
                            Row(
                                modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Color.Black.copy(alpha = 0.55f)).padding(8.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(if (isSelf) "You" else part.name, color = Color.White, style = MaterialTheme.typography.labelMedium)
                                if (part.muted) Icon(Icons.Default.MicOff, "Muted", tint = Color(0xFFFF6B6B), modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth().padding(18.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically
            ) {
                CallControlCircle(if (ui.groupCallMuted) Icons.Default.MicOff else Icons.Default.Mic, "Mute", ui.groupCallMuted, onToggleMute)
                CallControlCircle(if (ui.groupCallVideoEnabled) Icons.Default.Videocam else Icons.Default.VideocamOff, "Video", ui.groupCallVideoEnabled, onToggleVideo)
                CallControlCircle(Icons.Default.Cameraswitch, "Flip", false, onFlipCamera)
                IconButton(
                    onClick = onLeave,
                    modifier = Modifier.size(54.dp).clip(CircleShape).background(Color(0xFFE53935)).testTag("gcall_leave_button")
                ) {
                    Icon(Icons.Default.CallEnd, "Leave Group Call", tint = Color.White)
                }
            }
        }
    }
}

@Composable
fun SettingsScreen(
    ui: AppUiState,
    onEditProfile: () -> Unit,
    onToggleHostServer: (Boolean) -> Unit,
    onShowQr: () -> Unit,
    onRefreshIp: () -> Unit,
    onOpenCertInfo: () -> Unit,
    onOpenScanner: () -> Unit,
    onToggleDarkMode: () -> Unit,
    onToggleReadReceipts: (Boolean) -> Unit,
    onPickDownloadFolder: () -> Unit,
    onSwitchRole: () -> Unit,
    onClearChats: () -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    var confirmClear by remember { mutableStateOf(false) }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.canvasBackground)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text("Settings", style = MaterialTheme.typography.headlineSmall, color = colors.textPrimary)

        // Profile Card
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = colors.surfaceElevated,
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, colors.divider, RoundedCornerShape(20.dp))
                .clickable(onClick = onEditProfile)
                .testTag("settings_profile_card")
        ) {
            Row(
                modifier = Modifier.padding(16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                PeerAvatar(
                    name = ui.profile.nickname,
                    initials = ui.profile.nickname.take(2).uppercase(),
                    accentHex = ui.profile.avatarColor,
                    avatarUrl = ui.profile.avatarUrl,
                    size = 56.dp
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(ui.profile.nickname, style = MaterialTheme.typography.titleMedium)
                    Text(
                        "${if (ui.role == DeviceRole.HOST) "Host" else "User"} · ${ui.profile.deviceModel}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
                Icon(Icons.Default.Edit, contentDescription = "Edit profile", tint = colors.brandAccent)
            }
        }

        // Network & Host/User Controls
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = colors.surfaceElevated,
            modifier = Modifier.fillMaxWidth().border(1.dp, colors.divider, RoundedCornerShape(20.dp))
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Local Network", style = MaterialTheme.typography.titleSmall, color = colors.brandAccent)
                if (ui.role == DeviceRole.HOST) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("Host Hub Server", style = MaterialTheme.typography.bodyLarge)
                            Text(ui.networkInfo.url, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                        }
                        Switch(checked = ui.serverRunning, onCheckedChange = onToggleHostServer, modifier = Modifier.testTag("settings_host_switch"))
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(onClick = onShowQr, modifier = Modifier.weight(1f)) { Text("Show QR") }
                        OutlinedButton(onClick = onRefreshIp, modifier = Modifier.weight(1f)) { Text("Refresh IP") }
                    }
                    TextButton(onClick = onOpenCertInfo) { Text("HTTPS Certificate Details") }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(if (ui.wsConnected) "Connected to Host" else "Disconnected", style = MaterialTheme.typography.bodyLarge)
                            Text(ui.lastScannedHostUrl ?: "No Host scanned", style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                        }
                        Button(onClick = onOpenScanner) { Text("Scan QR") }
                    }
                }
            }
        }

        // Preferences
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = colors.surfaceElevated,
            modifier = Modifier.fillMaxWidth().border(1.dp, colors.divider, RoundedCornerShape(20.dp))
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Dark Mode", style = MaterialTheme.typography.bodyLarge)
                    Switch(checked = ui.isDark, onCheckedChange = { onToggleDarkMode() }, modifier = Modifier.testTag("settings_dark_switch"))
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Read Receipts", style = MaterialTheme.typography.bodyLarge)
                    Switch(checked = ui.profile.readReceiptsEnabled, onCheckedChange = onToggleReadReceipts)
                }
                Row(
                    modifier = Modifier.fillMaxWidth().clickable(onClick = onPickDownloadFolder).padding(vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Download Folder", style = MaterialTheme.typography.bodyLarge)
                        Text(ui.downloadFolderLabel, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                    }
                    Icon(Icons.Default.FolderOpen, contentDescription = "Pick folder", tint = colors.brandAccent)
                }
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("24-Hour Auto-Delete", style = MaterialTheme.typography.bodyLarge)
                    Text("Active", style = MaterialTheme.typography.labelMedium, color = colors.onlineBadge, fontWeight = FontWeight.Bold)
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(
                onClick = onSwitchRole,
                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp).testTag("settings_switch_role_button")
            ) {
                Text("Switch Role")
            }
            OutlinedButton(
                onClick = { confirmClear = true },
                colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.dangerAccent),
                modifier = Modifier.weight(1f).defaultMinSize(minHeight = 48.dp).testTag("settings_clear_chats_button")
            ) {
                Text("Clear Chats")
            }
        }
        Spacer(Modifier.height(92.dp))
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear Local Chats?") },
            text = { Text("This deletes all saved direct & group messages and custom groups on this device.") },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = colors.dangerAccent),
                    onClick = { confirmClear = false; onClearChats() }
                ) { Text("Clear All") }
            }
        )
    }
}
