package com.offlineconnect.hub.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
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
import com.offlineconnect.hub.engines.LightShowEngine
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.components.PeerAvatar
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState
import kotlinx.coroutines.delay
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MultiCamScreen(
    ui: AppUiState,
    onToggleArm: (Boolean) -> Unit,
    onArmAll: () -> Unit,
    onTriggerPhoto: () -> Unit,
    onToggleTorch: () -> Unit,
    onPhotoCapturedBytes: (ByteArray) -> Unit,
    onDeleteCapture: (String) -> Unit,
    onClearCaptures: () -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val colors = LocalHubColors.current
    val isHost = ui.role == DeviceRole.HOST

    var hasCameraPerm by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { hasCameraPerm = it }
    LaunchedEffect(Unit) { if (!hasCameraPerm) permLauncher.launch(Manifest.permission.CAMERA) }

    val imageCapture = remember { ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build() }
    val previewView = remember { PreviewView(context) }

    DisposableEffect(hasCameraPerm, ui.multiCamArmed) {
        if (hasCameraPerm && ui.multiCamArmed) {
            val future = ProcessCameraProvider.getInstance(context)
            val listener = Runnable {
                runCatching {
                    val provider = future.get()
                    val preview = Preview.Builder().build().apply { surfaceProvider = previewView.surfaceProvider }
                    provider.unbindAll()
                    provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_BACK_CAMERA, preview, imageCapture)
                }
            }
            future.addListener(listener, ContextCompat.getMainExecutor(context))
            onDispose { runCatching { future.get().unbindAll() } }
        } else onDispose {}
    }

    // Trigger synchronized photo capture when Host broadcasts multicam:trigger_photo
    LaunchedEffect(ui.multiCamPhotoTriggerSeq) {
        if (ui.multiCamPhotoTriggerSeq > 0L && hasCameraPerm && ui.multiCamArmed) {
            imageCapture.takePicture(
                ContextCompat.getMainExecutor(context),
                object : ImageCapture.OnImageCapturedCallback() {
                    override fun onCaptureSuccess(image: ImageProxy) {
                        val b64 = CameraFrameEncoder.imageProxyToJpegBase64(image, maxWidth = 1080, quality = 78)
                        image.close()
                        if (b64 != null) {
                            val bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT)
                            onPhotoCapturedBytes(bytes)
                        }
                    }
                    override fun onError(exception: ImageCaptureException) {}
                }
            )
        }
    }

    var previewItem by remember { mutableStateOf<MultiCamMediaItem?>(null) }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("Multi-Cam (${ui.multiCamParticipants.size})") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("multicam_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (isHost && ui.multiCamCaptures.isNotEmpty()) {
                        IconButton(onClick = onClearCaptures) {
                            Icon(Icons.Default.DeleteSweep, contentDescription = "Clear captures")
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
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(220.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(Color.Black),
                contentAlignment = Alignment.Center
            ) {
                if (hasCameraPerm && ui.multiCamArmed) {
                    AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
                } else {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Default.CameraAlt, null, tint = Color.White.copy(alpha = 0.7f), modifier = Modifier.size(38.dp))
                        Text(
                            if (!hasCameraPerm) "Camera permission required" else "Arm this camera to join the shoot",
                            color = Color.White,
                            style = MaterialTheme.typography.bodySmall
                        )
                        Button(onClick = {
                            if (!hasCameraPerm) permLauncher.launch(Manifest.permission.CAMERA) else onToggleArm(true)
                        }) { Text(if (!hasCameraPerm) "Grant Camera" else "Arm Camera") }
                    }
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                    onClick = { onToggleArm(!ui.multiCamArmed) },
                    modifier = Modifier.weight(1f).testTag("multicam_arm_self_button")
                ) {
                    Text(if (ui.multiCamArmed) "Disarm" else "Arm Camera")
                }
                if (isHost) {
                    OutlinedButton(onClick = onArmAll, modifier = Modifier.weight(1f)) { Text("Invite All") }
                    OutlinedButton(onClick = onToggleTorch) {
                        Icon(if (ui.multiCamTorchOn) Icons.Default.FlashOn else Icons.Default.FlashOff, contentDescription = "Torch")
                    }
                }
            }

            if (isHost) {
                Button(
                    onClick = onTriggerPhoto,
                    modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).testTag("multicam_shutter_button")
                ) {
                    Icon(Icons.Default.Camera, null)
                    Spacer(Modifier.width(8.dp))
                    Text("Trigger All Cameras")
                }
            }

            Text("Shared Captures (${ui.multiCamCaptures.size})", style = MaterialTheme.typography.titleSmall)

            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 110.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.weight(1f)
            ) {
                items(ui.multiCamCaptures, key = { it.id }) { cap ->
                    val capBmp = remember(cap.dataUrl) { CameraFrameEncoder.decodeBase64ToBitmap(cap.dataUrl) }
                    Box(
                        modifier = Modifier
                            .aspectRatio(1f)
                            .clip(RoundedCornerShape(14.dp))
                            .background(colors.surfaceSoft)
                            .clickable { previewItem = cap }
                    ) {
                        if (capBmp != null) {
                            Image(
                                bitmap = capBmp.asImageBitmap(),
                                contentDescription = cap.peerName,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize()
                            )
                        }
                        Surface(
                            color = Color.Black.copy(alpha = 0.56f),
                            modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth()
                        ) {
                            Text(
                                cap.peerName,
                                color = Color.White,
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp)
                            )
                        }
                    }
                }
            }
        }
    }

    previewItem?.let { item ->
        val bmp = remember(item.dataUrl) { CameraFrameEncoder.decodeBase64ToBitmap(item.dataUrl) }
        AlertDialog(
            onDismissRequest = { previewItem = null },
            title = { Text(item.peerName) },
            text = {
                if (bmp != null) {
                    Image(bitmap = bmp.asImageBitmap(), contentDescription = null, modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp))
                }
            },
            dismissButton = {
                if (isHost) {
                    TextButton(onClick = { onDeleteCapture(item.id); previewItem = null }) {
                        Text("Delete", color = colors.dangerAccent)
                    }
                }
            },
            confirmButton = { TextButton(onClick = { previewItem = null }) { Text("Close") } }
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CctvRoomScreen(
    ui: AppUiState,
    onOpenDeviceSelector: () -> Unit,
    onStopTarget: (String) -> Unit,
    onStopAll: () -> Unit,
    onToggleTorch: (String) -> Unit,
    onFlipCamera: (String) -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = onBack)
    val colors = LocalHubColors.current
    val isHost = ui.role == DeviceRole.HOST
    var focusPeerId by remember { mutableStateOf<String?>(null) }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("CCTV Monitor (${ui.cctvFeeds.size})") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("cctv_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (isHost) {
                        IconButton(onClick = onOpenDeviceSelector, modifier = Modifier.testTag("cctv_add_cameras_button")) {
                            Icon(Icons.Default.AddCircleOutline, contentDescription = "Select Cameras", tint = colors.brandAccent)
                        }
                        if (ui.cctvFeeds.isNotEmpty()) {
                            IconButton(onClick = onStopAll, modifier = Modifier.testTag("cctv_stop_all_button")) {
                                Icon(Icons.Default.StopCircle, contentDescription = "Stop All", tint = colors.dangerAccent)
                            }
                        }
                    }
                }
            )
        }
    ) { padding ->
        if (!isHost) {
            Box(modifier = Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Default.Security, null, tint = colors.textSecondary, modifier = Modifier.size(44.dp))
                    Text("CCTV Room is Host-only", style = MaterialTheme.typography.titleMedium)
                    Text(
                        "Switch role to Host to monitor connected cameras on your LAN.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.textSecondary
                    )
                }
            }
            return@Scaffold
        }

        val feeds = ui.cctvFeeds.values.toList()
        if (feeds.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Icon(Icons.Default.Videocam, null, tint = colors.brandAccent, modifier = Modifier.size(48.dp))
                    Text("No active CCTV feeds", style = MaterialTheme.typography.titleMedium)
                    Button(onClick = onOpenDeviceSelector, modifier = Modifier.testTag("cctv_select_devices_cta")) {
                        Text("Select Peer Cameras")
                    }
                }
            }
        } else {
            val focused = focusPeerId?.let { ui.cctvFeeds[it] }
            Column(modifier = Modifier.fillMaxSize().padding(padding).padding(12.dp)) {
                if (focused != null) {
                    val bmp = ui.cctvFrames[focused.peerId]
                    Surface(
                        shape = RoundedCornerShape(20.dp),
                        color = Color.Black,
                        modifier = Modifier.fillMaxWidth().weight(1f)
                    ) {
                        Box(modifier = Modifier.fillMaxSize()) {
                            if (bmp != null) {
                                Image(bitmap = bmp.asImageBitmap(), contentDescription = focused.peerName, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
                            } else {
                                Text(focused.status, color = Color.White, modifier = Modifier.align(Alignment.Center))
                            }
                            Row(
                                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color.Black.copy(alpha = 0.6f)).padding(10.dp),
                                horizontalArrangement = Arrangement.SpaceEvenly
                            ) {
                                IconButton(onClick = { onToggleTorch(focused.peerId) }) {
                                    Icon(if (focused.torchOn) Icons.Default.FlashOn else Icons.Default.FlashOff, "Torch", tint = Color.White)
                                }
                                IconButton(onClick = { onFlipCamera(focused.peerId) }) {
                                    Icon(Icons.Default.Cameraswitch, "Flip Camera", tint = Color.White)
                                }
                                IconButton(onClick = { focusPeerId = null }) {
                                    Icon(Icons.Default.GridView, "Grid View", tint = Color.White)
                                }
                                IconButton(onClick = { onStopTarget(focused.peerId); focusPeerId = null }) {
                                    Icon(Icons.Default.Stop, "Stop Feed", tint = colors.dangerAccent)
                                }
                            }
                        }
                    }
                } else {
                    LazyVerticalGrid(
                        columns = GridCells.Adaptive(minSize = 164.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxSize()
                    ) {
                        items(feeds, key = { it.peerId }) { feed ->
                            val bmp = ui.cctvFrames[feed.peerId]
                            Surface(
                                shape = RoundedCornerShape(18.dp),
                                color = Color.Black,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .aspectRatio(0.82f)
                                    .clickable { focusPeerId = feed.peerId }
                            ) {
                                Box(modifier = Modifier.fillMaxSize()) {
                                    if (bmp != null) {
                                        Image(bitmap = bmp.asImageBitmap(), contentDescription = feed.peerName, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                                    } else {
                                        Text(feed.errorMessage ?: feed.status, color = Color.White, style = MaterialTheme.typography.bodySmall, modifier = Modifier.align(Alignment.Center))
                                    }
                                    Row(
                                        modifier = Modifier.align(Alignment.TopStart).fillMaxWidth().background(Color.Black.copy(alpha = 0.55f)).padding(8.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Text(feed.peerName, color = Color.White, style = MaterialTheme.typography.labelMedium)
                                        Text(feed.status.uppercase(), color = Color(0xFF4ADE80), style = MaterialTheme.typography.labelSmall)
                                    }
                                    Row(
                                        modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color.Black.copy(alpha = 0.55f)).padding(4.dp),
                                        horizontalArrangement = Arrangement.SpaceEvenly
                                    ) {
                                        IconButton(onClick = { onToggleTorch(feed.peerId) }, modifier = Modifier.size(36.dp)) {
                                            Icon(if (feed.torchOn) Icons.Default.FlashOn else Icons.Default.FlashOff, "Torch", tint = Color.White, modifier = Modifier.size(18.dp))
                                        }
                                        IconButton(onClick = { onFlipCamera(feed.peerId) }, modifier = Modifier.size(36.dp)) {
                                            Icon(Icons.Default.Cameraswitch, "Flip", tint = Color.White, modifier = Modifier.size(18.dp))
                                        }
                                        IconButton(onClick = { onStopTarget(feed.peerId) }, modifier = Modifier.size(36.dp)) {
                                            Icon(Icons.Default.Close, "Stop", tint = colors.dangerAccent, modifier = Modifier.size(18.dp))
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
}

@Composable
fun CctvDeviceSelectorDialog(
    peers: List<Peer>,
    activeIds: Set<String>,
    resolveName: (Peer) -> String,
    onStartTargets: (List<String>) -> Unit,
    onDismiss: () -> Unit
) {
    val selected = remember { mutableStateListOf<String>().apply { addAll(activeIds) } }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Select Peer Cameras") },
        text = {
            val online = peers.filter { it.online }
            if (online.isEmpty()) {
                Text("No online peer devices available.")
            } else {
                LazyColumn(modifier = Modifier.heightIn(max = 260.dp)) {
                    items(online, key = { it.id }) { peer ->
                        val checked = peer.id in selected
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 48.dp)
                                .clickable { if (checked) selected.remove(peer.id) else selected.add(peer.id) }
                        ) {
                            Checkbox(checked = checked, onCheckedChange = null)
                            Spacer(Modifier.width(8.dp))
                            PeerAvatar(resolveName(peer), peer.initials, peer.accentColor, peer.avatarUrl, size = 34.dp)
                            Spacer(Modifier.width(10.dp))
                            Text(resolveName(peer))
                        }
                    }
                }
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        confirmButton = {
            Button(onClick = { onStartTargets(selected.toList()) }, enabled = selected.isNotEmpty()) {
                Text("Start Monitor (${selected.size})")
            }
        }
    )
}

@Composable
fun CctvStealthOverlay(
    hostName: String,
    facing: String,
    torchOn: Boolean,
    onToggleTorch: () -> Unit,
    onFlipCamera: () -> Unit,
    onFrameBase64: (String) -> Unit,
    onExit: () -> Unit
) {
    BackHandler(onBack = onExit)
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }

    DisposableEffect(facing) {
        val future = ProcessCameraProvider.getInstance(context)
        val listener = Runnable {
            runCatching {
                val provider = future.get()
                val preview = Preview.Builder().build().apply { surfaceProvider = previewView.surfaceProvider }
                val analyzer = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build().apply {
                        setAnalyzer(executor) { proxy ->
                            CameraFrameEncoder.imageProxyToJpegBase64(proxy, maxWidth = 360, quality = 52)?.let(onFrameBase64)
                            proxy.close()
                        }
                    }
                val selector = if (facing == "user") CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                provider.unbindAll()
                val cam = provider.bindToLifecycle(lifecycleOwner, selector, preview, analyzer)
                cam.cameraControl.enableTorch(torchOn && facing == "environment")
            }
        }
        future.addListener(listener, ContextCompat.getMainExecutor(context))
        onDispose { runCatching { future.get().unbindAll() } }
    }
    DisposableEffect(Unit) {
        onDispose { runCatching { executor.shutdown() } }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .fillMaxWidth()
                .background(Color.Black.copy(alpha = 0.65f))
                .padding(14.dp)
        ) {
            Text("CCTV Live Camera Active", color = Color.White, style = MaterialTheme.typography.titleMedium)
            Text("Streaming to $hostName", color = Color(0xFF9CA3AF), style = MaterialTheme.typography.bodySmall)
        }
        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .background(Color.Black.copy(alpha = 0.72f))
                .padding(16.dp),
            horizontalArrangement = Arrangement.SpaceEvenly
        ) {
            FilledTonalIconButton(onClick = onToggleTorch) {
                Icon(if (torchOn) Icons.Default.FlashOn else Icons.Default.FlashOff, "Torch")
            }
            FilledTonalIconButton(onClick = onFlipCamera) {
                Icon(Icons.Default.Cameraswitch, "Flip")
            }
            Button(
                onClick = onExit,
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFE53935)),
                modifier = Modifier.testTag("cctv_stealth_exit_button")
            ) {
                Text("Stop Stream")
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LightShowScreen(
    ui: AppUiState,
    serverNowProvider: () -> Long,
    onSetTorchHardware: (Boolean) -> Unit,
    onUpdateConfig: (active: Boolean?, mode: String?, solidColor: String?, speed: Int?, torch: Boolean?, wave: Boolean?) -> Unit,
    onSetFullscreen: (Boolean) -> Unit,
    onBack: () -> Unit
) {
    BackHandler(onBack = {
        if (ui.lightShowFullscreen) onSetFullscreen(false) else onBack()
    })
    val colors = LocalHubColors.current
    val cfg = ui.lightShowConfig
    val isHost = ui.role == DeviceRole.HOST

    var displayColor by remember { mutableStateOf(Color.Black) }
    LaunchedEffect(cfg) {
        if (!cfg.active) {
            displayColor = Color.Black
            onSetTorchHardware(false)
            return@LaunchedEffect
        }
        var lastTorch = false
        while (cfg.active) {
            val now = serverNowProvider()
            displayColor = LightShowEngine.computeColor(cfg, now, 0)
            val nextTorch = LightShowEngine.shouldTorchBeOn(cfg, now, 0)
            if (nextTorch != lastTorch) {
                lastTorch = nextTorch
                onSetTorchHardware(nextTorch)
            }
            delay(36)
        }
    }

    if (ui.lightShowFullscreen) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(if (cfg.active) displayColor else Color.Black)
                .clickable { onSetFullscreen(false) },
            contentAlignment = Alignment.BottomCenter
        ) {
            Text(
                "Tap anywhere to exit fullscreen",
                color = Color.White.copy(alpha = 0.72f),
                style = MaterialTheme.typography.labelMedium,
                modifier = Modifier.padding(bottom = 36.dp)
            )
        }
        return
    }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("Light Sync") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("light_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    IconButton(onClick = { onSetFullscreen(true) }, modifier = Modifier.testTag("light_fullscreen_button")) {
                        Icon(Icons.Default.Fullscreen, contentDescription = "Fullscreen")
                    }
                }
            )
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(170.dp)
                    .clip(RoundedCornerShape(22.dp))
                    .background(if (cfg.active) displayColor else colors.surfaceSoft)
                    .border(1.dp, colors.divider, RoundedCornerShape(22.dp))
                    .clickable { onSetFullscreen(true) },
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = if (cfg.active) "LIVE · ${cfg.mode.uppercase()} (Tap for Fullscreen)" else "Preview Offline",
                    color = if (cfg.active) Color.White else colors.textSecondary,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold
                )
            }

            if (isHost) {
                Button(
                    onClick = { onUpdateConfig(!cfg.active, null, null, null, null, null) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (cfg.active) colors.dangerAccent else colors.brandAccent
                    ),
                    modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 50.dp).testTag("light_toggle_button")
                ) {
                    Text(if (cfg.active) "Stop Light Show" else "Start Light Show on All Devices")
                }

                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(listOf("rainbow", "strobe", "music", "solid", "custom")) { mode ->
                        FilterChip(
                            selected = cfg.mode == mode,
                            onClick = { onUpdateConfig(null, mode, null, null, null, null) },
                            label = { Text(mode.replaceFirstChar { it.uppercase() }) }
                        )
                    }
                }

                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = colors.surfaceElevated,
                    modifier = Modifier.fillMaxWidth().border(1.dp, colors.divider, RoundedCornerShape(18.dp))
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Speed (${cfg.speed}/10)", style = MaterialTheme.typography.titleSmall)
                        Slider(
                            value = cfg.speed.toFloat(),
                            onValueChange = { onUpdateConfig(null, null, null, it.toInt(), null, null) },
                            valueRange = 1f..10f,
                            steps = 8
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Sync Rear Flashlight (Torch)")
                            Switch(checked = cfg.torchEnabled, onCheckedChange = { onUpdateConfig(null, null, null, null, it, null) })
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Wave Phase Offset")
                            Switch(checked = cfg.waveSync, onCheckedChange = { onUpdateConfig(null, null, null, null, null, it) })
                        }
                    }
                }
            } else {
                Text(
                    "Controlled by Host · Tap preview above for Fullscreen Light Sync",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary
                )
            }
        }
    }
}
