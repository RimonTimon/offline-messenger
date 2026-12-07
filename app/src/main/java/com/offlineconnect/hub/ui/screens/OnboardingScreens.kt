package com.offlineconnect.hub.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.offlineconnect.hub.LocalWifiNetworkManager
import com.offlineconnect.hub.engines.QrBarcodeAnalyzer
import com.offlineconnect.hub.ui.components.AppLogo
import com.offlineconnect.hub.ui.theme.LocalHubColors
import kotlinx.coroutines.delay
import java.util.concurrent.Executors

@Composable
fun SplashScreen(onDone: () -> Unit) {
    val colors = LocalHubColors.current
    val scale = remember { Animatable(0.84f) }
    val alpha = remember { Animatable(0f) }

    LaunchedEffect(Unit) {
        scale.animateTo(1f, animationSpec = tween(420, easing = FastOutSlowInEasing))
        alpha.animateTo(1f, animationSpec = tween(320))
        delay(850)
        onDone()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvasBackground)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .clickable(onClick = onDone),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier
                .scale(scale.value)
                .alpha(alpha.value)
        ) {
            AppLogo(size = 84.dp)
            Spacer(Modifier.height(18.dp))
            Text(
                text = "letter",
                style = MaterialTheme.typography.displaySmall,
                color = colors.textPrimary
            )
            Spacer(Modifier.height(4.dp))
            Text(
                text = "Local Wi-Fi Messenger",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.textSecondary
            )
        }
        Text(
            text = "Developed by Rimon",
            style = MaterialTheme.typography.labelMedium,
            color = colors.textSecondary.copy(alpha = 0.72f),
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 28.dp)
        )
    }
}

@Composable
fun RoleSelectionScreen(
    isDark: Boolean,
    networkRoleHint: LocalWifiNetworkManager.NetworkRoleHint,
    onToggleTheme: () -> Unit,
    onSelectHost: () -> Unit,
    onSelectUser: () -> Unit
) {
    val colors = LocalHubColors.current

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            IconButton(
                onClick = onToggleTheme,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(12.dp)
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(colors.surfaceElevated)
                    .border(1.dp, colors.divider, CircleShape)
                    .testTag("role_theme_toggle")
            ) {
                Icon(
                    imageVector = if (isDark) Icons.Default.LightMode else Icons.Default.DarkMode,
                    contentDescription = "Toggle theme",
                    tint = colors.textPrimary
                )
            }

            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .widthIn(max = 560.dp)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 24.dp, vertical = 20.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                AppLogo(size = 64.dp)
                Spacer(Modifier.height(14.dp))
                Text(
                    text = "letter",
                    style = MaterialTheme.typography.headlineMedium,
                    color = colors.textPrimary
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "Offline hotspot communication hub.\nChoose your device role on this network.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.textSecondary,
                    textAlign = TextAlign.Center
                )

                Spacer(Modifier.height(28.dp))

                RoleChoiceCard(
                    title = "Host",
                    subtitle = "Create the local hub & display a QR code for nearby phones to join.",
                    badgeText = if (networkRoleHint.hotspotActive) "Hotspot ready" else null,
                    icon = Icons.Default.WifiTethering,
                    accent = colors.brandAccent,
                    testTag = "role_host_card",
                    onClick = onSelectHost
                )

                Spacer(Modifier.height(14.dp))

                RoleChoiceCard(
                    title = "User",
                    subtitle = "Join a Host's hotspot by scanning their QR code or entering their IP.",
                    badgeText = if (networkRoleHint.wifiConnected) "Wi-Fi detected" else null,
                    icon = Icons.Default.QrCodeScanner,
                    accent = Color(0xFF0D9488),
                    testTag = "role_user_card",
                    onClick = onSelectUser
                )
            }
        }
    }
}

@Composable
private fun RoleChoiceCard(
    title: String,
    subtitle: String,
    badgeText: String?,
    icon: ImageVector,
    accent: Color,
    testTag: String,
    onClick: () -> Unit
) {
    val colors = LocalHubColors.current
    Surface(
        shape = RoundedCornerShape(22.dp),
        color = colors.surfaceElevated,
        tonalElevation = 1.dp,
        shadowElevation = 2.dp,
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, colors.divider, RoundedCornerShape(22.dp))
            .clip(RoundedCornerShape(22.dp))
            .clickable(onClick = onClick)
            .testTag(testTag)
    ) {
        Row(
            modifier = Modifier.padding(18.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(54.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(accent.copy(alpha = 0.13f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(icon, contentDescription = title, tint = accent, modifier = Modifier.size(28.dp))
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(title, style = MaterialTheme.typography.titleLarge, color = colors.textPrimary)
                    if (badgeText != null) {
                        Surface(
                            shape = RoundedCornerShape(50),
                            color = accent.copy(alpha = 0.14f)
                        ) {
                            Text(
                                text = badgeText,
                                style = MaterialTheme.typography.labelSmall,
                                color = accent,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                            )
                        }
                    }
                }
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
            }
            Icon(
                imageVector = Icons.Default.ChevronRight,
                contentDescription = null,
                tint = colors.textSecondary
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InAppQRScannerView(
    lastScannedUrl: String?,
    isConnecting: Boolean,
    errorText: String?,
    onConnectUrl: (String) -> Unit,
    onBack: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val colors = LocalHubColors.current

    BackHandler(onBack = onBack)

    var hasCameraPerm by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        )
    }
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        hasCameraPerm = granted
    }
    LaunchedEffect(Unit) {
        if (!hasCameraPerm) permLauncher.launch(Manifest.permission.CAMERA)
    }

    var manualUrl by remember { mutableStateOf(lastScannedUrl ?: "192.168.43.1:8080") }
    var useFront by remember { mutableStateOf(false) }
    var torchOn by remember { mutableStateOf(false) }
    var boundCamera by remember { mutableStateOf<Camera?>(null) }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = { Text("Join Host") },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("scanner_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    IconButton(onClick = {
                        torchOn = !torchOn
                        boundCamera?.cameraControl?.enableTorch(torchOn)
                    }) {
                        Icon(
                            if (torchOn) Icons.Default.FlashlightOn else Icons.Default.FlashlightOff,
                            contentDescription = "Toggle flashlight"
                        )
                    }
                    IconButton(onClick = { useFront = !useFront }) {
                        Icon(Icons.Default.Cameraswitch, contentDescription = "Switch camera")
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
            verticalArrangement = Arrangement.spacedBy(14.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 460.dp)
                    .height(290.dp)
                    .clip(RoundedCornerShape(22.dp))
                    .background(Color.Black),
                contentAlignment = Alignment.Center
            ) {
                if (hasCameraPerm) {
                    val previewView = remember { PreviewView(context) }
                    val executor = remember { Executors.newSingleThreadExecutor() }
                    DisposableEffect(useFront, hasCameraPerm) {
                        val future = ProcessCameraProvider.getInstance(context)
                        val listener = Runnable {
                            runCatching {
                                val provider = future.get()
                                val preview = Preview.Builder().build().apply {
                                    surfaceProvider = previewView.surfaceProvider
                                }
                                val analyzer = ImageAnalysis.Builder()
                                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                                    .build().apply {
                                        setAnalyzer(executor, QrBarcodeAnalyzer { raw ->
                                            if (!isConnecting) onConnectUrl(raw)
                                        })
                                    }
                                val selector = if (useFront) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                                provider.unbindAll()
                                val cam = provider.bindToLifecycle(lifecycleOwner, selector, preview, analyzer)
                                boundCamera = cam
                                cam.cameraControl.enableTorch(torchOn && !useFront)
                            }
                        }
                        future.addListener(listener, ContextCompat.getMainExecutor(context))
                        onDispose {
                            runCatching { future.get().unbindAll() }
                        }
                    }
                    DisposableEffect(Unit) {
                        onDispose { runCatching { executor.shutdown() } }
                    }
                    AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
                    Box(
                        modifier = Modifier
                            .size(190.dp)
                            .border(2.dp, colors.brandAccent, RoundedCornerShape(18.dp))
                    )
                } else {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.padding(16.dp)
                    ) {
                        Icon(Icons.Default.QrCodeScanner, contentDescription = null, tint = Color.White, modifier = Modifier.size(44.dp))
                        Text(
                            "Camera permission needed to scan Host QR codes",
                            color = Color.White,
                            style = MaterialTheme.typography.bodySmall,
                            textAlign = TextAlign.Center
                        )
                        Button(onClick = { permLauncher.launch(Manifest.permission.CAMERA) }) {
                            Text("Grant Camera")
                        }
                    }
                }
            }

            if (!lastScannedUrl.isNullOrBlank()) {
                OutlinedButton(
                    onClick = { onConnectUrl(lastScannedUrl) },
                    enabled = !isConnecting,
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = 48.dp)
                        .testTag("scanner_reconnect_last_button")
                ) {
                    Icon(Icons.Default.History, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Reconnect to $lastScannedUrl")
                }
            }

            Surface(
                shape = RoundedCornerShape(18.dp),
                color = colors.surfaceElevated,
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, colors.divider, RoundedCornerShape(18.dp))
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Or enter Host IP / URL manually", style = MaterialTheme.typography.titleSmall)
                    OutlinedTextField(
                        value = manualUrl,
                        onValueChange = { manualUrl = it },
                        label = { Text("Host Address") },
                        placeholder = { Text("192.168.43.1:8080") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("scanner_manual_url_input")
                    )
                    if (!errorText.isNullOrBlank()) {
                        Text(errorText, style = MaterialTheme.typography.bodySmall, color = colors.dangerAccent)
                    }
                    Button(
                        onClick = { onConnectUrl(manualUrl) },
                        enabled = manualUrl.isNotBlank() && !isConnecting,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                            .testTag("scanner_connect_button")
                    ) {
                        if (isConnecting) {
                            CircularProgressIndicator(modifier = Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                            Spacer(Modifier.width(8.dp))
                            Text("Connecting...")
                        } else {
                            Text("Connect to Host")
                        }
                    }
                }
            }
        }
    }
}
