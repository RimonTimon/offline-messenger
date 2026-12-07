package com.offlineconnect.hub

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.material3.windowsizeclass.ExperimentalMaterial3WindowSizeClassApi
import androidx.compose.material3.windowsizeclass.WindowWidthSizeClass
import androidx.compose.material3.windowsizeclass.calculateWindowSizeClass
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.offlineconnect.hub.engines.CameraFrameEncoder
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.components.*
import com.offlineconnect.hub.ui.screens.*
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.ui.theme.OfflineConnectTheme
import com.offlineconnect.hub.viewmodel.*
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val viewModel: MainViewModel by viewModels()

    @OptIn(ExperimentalMaterial3WindowSizeClassApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        setContent {
            val ui by viewModel.ui.collectAsStateWithLifecycle()
            val windowSize = calculateWindowSizeClass(this)
            val isWideScreen = windowSize.widthSizeClass != WindowWidthSizeClass.Compact

            OfflineConnectTheme(darkTheme = ui.isDark) {
                OfflineConnectAppRoot(
                    ui = ui,
                    isWideScreen = isWideScreen,
                    vm = viewModel
                )
            }
        }
    }
}

@Composable
private fun OfflineConnectAppRoot(
    ui: AppUiState,
    isWideScreen: Boolean,
    vm: MainViewModel
) {
    val context = LocalContext.current
    val colors = LocalHubColors.current

    // Activity Result Launchers
    var pendingPhotoTargetPeer by remember { mutableStateOf<String?>(null) }
    var pendingPhotoTargetGroup by remember { mutableStateOf<String?>(null) }
    var pendingAvatarUri by remember { mutableStateOf<Uri?>(null) }
    var showInAppCamera by remember { mutableStateOf(false) }

    val chatPhotoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            pendingPhotoTargetPeer?.let { vm.sendDirectImageUri(it, uri) }
            pendingPhotoTargetGroup?.let { vm.sendGroupImageUri(it, uri) }
        }
    }
    val avatarPhotoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) pendingAvatarUri = uri
    }
    val watchVideoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) vm.setWatchPartyVideoUri(uri)
    }
    val videoWallVideoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) vm.setVideoWallVideoUri(uri)
    }
    val generalFilePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) vm.sendFileUri(uri, pendingPhotoTargetPeer, pendingPhotoTargetGroup)
    }
    val musicAudioPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) vm.uploadSyncMusicUri(uri)
    }
    val downloadFolderPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            runCatching {
                val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                context.contentResolver.takePersistableUriPermission(uri, flags)
            }
            vm.setDownloadTreeUri(uri)
        }
    }

    var pendingAudioAction by remember { mutableStateOf<(() -> Unit)?>(null) }
    val audioPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) pendingAudioAction?.invoke() else vm.showToast("Microphone permission denied")
        pendingAudioAction = null
    }
    val notifPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}

    fun ensureAudioPermission(action: () -> Unit) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            action()
        } else {
            pendingAudioAction = action
            audioPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    LaunchedEffect(ui.role) {
        if (ui.role == DeviceRole.HOST && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize().background(colors.canvasBackground)) {
        when (ui.screen) {
            AppScreen.SPLASH -> SplashScreen(onDone = vm::finishSplash)
            AppScreen.ROLE_SELECTION -> RoleSelectionScreen(
                isDark = ui.isDark,
                networkRoleHint = ui.networkRoleHint,
                onToggleTheme = vm::toggleTheme,
                onSelectHost = vm::selectHostRole,
                onSelectUser = vm::selectUserRole
            )
            AppScreen.QR_SCANNER -> InAppQRScannerView(
                lastScannedUrl = ui.lastScannedHostUrl,
                isConnecting = ui.isConnectingTunnel,
                errorText = ui.connectError,
                onConnectUrl = vm::connectToHostUrl,
                onBack = vm::closeQrScannerToMainIfConnected
            )
            AppScreen.MAIN -> {
                MainShellLayout(
                    ui = ui,
                    isWideScreen = isWideScreen,
                    vm = vm,
                    onPickChatPhoto = { peerId, groupId ->
                        pendingPhotoTargetPeer = peerId
                        pendingPhotoTargetGroup = groupId
                        chatPhotoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                    onOpenInAppCamera = { peerId, groupId ->
                        pendingPhotoTargetPeer = peerId
                        pendingPhotoTargetGroup = groupId
                        showInAppCamera = true
                    },
                    onPickChatFile = { peerId, groupId ->
                        pendingPhotoTargetPeer = peerId
                        pendingPhotoTargetGroup = groupId
                        generalFilePicker.launch(arrayOf("*/*"))
                    },
                    onStartVoiceNote = { ensureAudioPermission { vm.startVoiceNoteRecording() } },
                    onStartWalkie = { gid -> ensureAudioPermission { vm.startWalkieTalkie(gid) } },
                    onPickWatchVideo = { watchVideoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) },
                    onPickVideoWallVideo = { videoWallVideoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) },
                    onPickMusicAudio = { musicAudioPicker.launch(arrayOf("audio/*")) },
                    onPickDownloadFolder = { downloadFolderPicker.launch(null) }
                )
            }
        }

        // Minimized Group Call Bar
        val activeGroupCall = ui.activeGroupCallId?.let { ui.groupCallRooms[it] }
        if (activeGroupCall != null && ui.groupCallMinimized) {
            Surface(
                shape = RoundedCornerShape(50),
                color = colors.brandAccent,
                shadowElevation = 6.dp,
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .windowInsetsPadding(WindowInsets.statusBars)
                    .padding(top = 8.dp)
                    .clickable { vm.setGroupCallMinimized(false) }
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(Icons.Default.Videocam, null, tint = Color.White, modifier = Modifier.size(18.dp))
                    Text("${activeGroupCall.groupName} · Tap to return", color = Color.White, style = MaterialTheme.typography.labelLarge)
                }
            }
        }

        // Fullscreen Overlays
        if (ui.activeCanvasRoom != null) {
            PeerCanvasOverlay(
                room = ui.activeCanvasRoom,
                title = ui.activeCanvasTitle,
                strokes = ui.canvasStrokes[ui.activeCanvasRoom].orEmpty(),
                myDeviceId = ui.profile.deviceId,
                onDrawStroke = vm::emitCanvasStroke,
                onClear = { vm.clearCanvas(ui.activeCanvasRoom) },
                onClose = vm::closeCanvas
            )
        }

        if (ui.cctvStealthHostId != null) {
            CctvStealthOverlay(
                hostName = ui.cctvStealthHostName,
                facing = ui.cctvStealthFacing,
                torchOn = ui.cctvStealthTorchOn,
                onToggleTorch = vm::toggleLocalStealthTorch,
                onFlipCamera = vm::flipLocalStealthCamera,
                onFrameBase64 = vm::sendCctvStealthFrame,
                onExit = vm::exitCctvStealthMode
            )
        }

        if (activeGroupCall != null && !ui.groupCallMinimized) {
            GroupCallOverlayScreen(
                room = activeGroupCall,
                ui = ui,
                onToggleMute = vm::toggleGroupCallMute,
                onToggleVideo = vm::toggleGroupCallVideo,
                onFlipCamera = vm::flipGroupCallCamera,
                onMinimize = { vm.setGroupCallMinimized(true) },
                onSendVideoFrame = vm::sendGroupCallVideoFrame,
                onLeave = vm::leaveGroupCall
            )
        }

        ui.activeCall?.let { call ->
            CallOverlayScreen(
                call = call,
                remoteVideoBitmap = ui.remoteCallBitmap,
                remoteScreenBitmap = ui.remoteScreenBitmap,
                onToggleMute = vm::toggleCallMute,
                onToggleCamera = vm::toggleCallCamera,
                onFlipCamera = vm::flipCallCamera,
                onToggleSpeaker = vm::toggleCallSpeaker,
                onSendVideoFrame = vm::sendLocalCallVideoFrame,
                onEndCall = vm::endActiveCall
            )
        }

        // Modals & Dialogs
        ui.incomingCall?.let { inc ->
            IncomingCallDialog(invite = inc, onAccept = vm::acceptIncomingCall, onReject = vm::rejectIncomingCall)
        }

        if (ui.modals.showQuickQr) {
            val shareUrl = if (ui.networkInfo.tlsEnabled) ui.networkInfo.url else ui.networkInfo.httpUrl.ifBlank { ui.networkInfo.url }
            val qrBmp = remember(shareUrl) { vm.bridge.generateQrBitmap(shareUrl) }
            QuickQRModal(
                networkInfo = ui.networkInfo,
                serverRunning = ui.serverRunning,
                qrBitmap = qrBmp,
                onCopyUrl = { vm.bridge.copyToClipboard("Host URL", it); vm.showToast("Copied link") },
                onRefreshIp = vm::refreshHostIp,
                onOpenCertInfo = { vm.updateModals { it.copy(showQuickQr = false, showCertSetup = true) } },
                onDismiss = { vm.updateModals { it.copy(showQuickQr = false) } }
            )
        }

        if (ui.modals.showCertSetup) {
            CertSetupModal(
                networkInfo = ui.networkInfo,
                onDismiss = { vm.updateModals { it.copy(showCertSetup = false) } }
            )
        }

        if (ui.modals.showCreateGroup) {
            CreateGroupModal(
                peers = ui.peers,
                resolveName = vm::resolvePeerDisplayName,
                onCreate = vm::createGroup,
                onDismiss = { vm.updateModals { it.copy(showCreateGroup = false) } }
            )
        }

        ui.modals.forwardPayload?.let { payload ->
            ForwardMessageModal(
                peers = ui.peers,
                groups = ui.groups,
                resolveName = vm::resolvePeerDisplayName,
                onForward = { pIds, gIds -> vm.forwardPayloadTo(payload, pIds, gIds) },
                onDismiss = { vm.updateModals { it.copy(forwardPayload = null) } }
            )
        }

        if (ui.modals.showEditSelfProfile) {
            EditProfileDialog(
                profile = ui.profile,
                onPickPhoto = { avatarPhotoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                pickedUri = pendingAvatarUri,
                onSave = { name, clearAvatar ->
                    vm.updateSelfProfile(name, pendingAvatarUri, clearAvatar)
                    pendingAvatarUri = null
                },
                onDismiss = {
                    pendingAvatarUri = null
                    vm.updateModals { it.copy(showEditSelfProfile = false) }
                }
            )
        }

        ui.modals.nicknameTargetPeer?.let { target ->
            PeerNicknameDialog(
                peer = target,
                currentAlias = ui.peerNicknames[target.id].orEmpty(),
                onSave = { vm.setPeerNickname(target.id, it) },
                onDismiss = { vm.updateModals { it.copy(nicknameTargetPeer = null) } }
            )
        }

        if (ui.modals.showCctvDeviceSelector) {
            CctvDeviceSelectorDialog(
                peers = ui.peers,
                activeIds = ui.cctvFeeds.keys,
                resolveName = vm::resolvePeerDisplayName,
                onStartTargets = vm::startCctvTargets,
                onDismiss = { vm.updateModals { it.copy(showCctvDeviceSelector = false) } }
            )
        }

        ui.modals.pendingActivityRequest?.let { req ->
            ActivityPermissionModal(
                request = req,
                onJoin = vm::acceptPendingActivity,
                onDismiss = vm::dismissPendingActivity
            )
        }

        ui.modals.pendingCctvRequest?.let { req ->
            CctvPermissionDialog(
                request = req,
                onAccept = vm::acceptCctvStealthRequest,
                onDecline = vm::declineCctvStealthRequest
            )
        }

        if (showInAppCamera) {
            InAppPhotoCaptureDialog(
                onCaptured = { b64 ->
                    showInAppCamera = false
                    val dataUrl = "data:image/jpeg;base64,$b64"
                    pendingPhotoTargetPeer?.let { vm.sendDirectImageDataUrl(it, dataUrl) }
                    pendingPhotoTargetGroup?.let { vm.sendGroupImageDataUrl(it, dataUrl) }
                },
                onDismiss = { showInAppCamera = false }
            )
        }

        // Toast Banner
        ui.toastMessage?.let { msg ->
            Surface(
                shape = RoundedCornerShape(50),
                color = colors.textPrimary,
                shadowElevation = 6.dp,
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .windowInsetsPadding(WindowInsets.statusBars)
                    .padding(top = 12.dp)
            ) {
                Text(
                    text = msg,
                    color = colors.surfaceElevated,
                    style = MaterialTheme.typography.labelLarge,
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp)
                )
            }
        }
    }
}

@Composable
private fun MainShellLayout(
    ui: AppUiState,
    isWideScreen: Boolean,
    vm: MainViewModel,
    onPickChatPhoto: (peerId: String?, groupId: String?) -> Unit,
    onOpenInAppCamera: (peerId: String?, groupId: String?) -> Unit,
    onPickChatFile: (peerId: String?, groupId: String?) -> Unit,
    onStartVoiceNote: () -> Unit,
    onStartWalkie: (String) -> Unit,
    onPickWatchVideo: () -> Unit,
    onPickVideoWallVideo: () -> Unit,
    onPickMusicAudio: () -> Unit,
    onPickDownloadFolder: () -> Unit
) {
    val colors = LocalHubColors.current
    val totalUnread = ui.unreadPeerCounts.values.sum() + ui.unreadGroupCounts.values.sum()

    // Dedicated sub-feature screens
    when (ui.activeFeature) {
        FeatureDestination.WATCH_PARTY -> {
            WatchPartyScreen(
                ui = ui,
                serverNowProvider = vm.ws::getEstimatedServerNow,
                onPickVideo = onPickWatchVideo,
                onPlay = vm::watchPlay,
                onPause = vm::watchPause,
                onSeek = vm::watchSeek,
                onChangeRate = vm::watchRate,
                onReaction = vm::watchReaction,
                onInvitePeers = vm::watchInvitePeers,
                onClearVideo = vm::watchClear,
                onBack = vm::closeFeature
            )
            return
        }
        FeatureDestination.VIDEO_WALL -> {
            VideoWallScreen(
                ui = ui,
                serverNowProvider = vm.ws::getEstimatedServerNow,
                onPickVideo = onPickVideoWallVideo,
                onUpdateConfig = vm::updateVideoWallConfig,
                onAutoArrange = vm::autoArrangeVideoWallGrid,
                onAssignTile = vm::assignDeviceToVideoWallTile,
                onFlashTile = vm::videoWallFlashTile,
                onPlay = vm::videoWallPlay,
                onPause = vm::videoWallPause,
                onSeek = vm::videoWallSeek,
                onChangeRate = vm::videoWallRate,
                onResync = vm::videoWallResync,
                onTileReady = vm::notifyVideoWallTileReady,
                onInviteAll = vm::videoWallInviteAllPeers,
                onClearVideo = vm::videoWallClear,
                onBack = vm::closeFeature
            )
            return
        }
        FeatureDestination.SYNC_MUSIC -> {
            SyncMusicScreen(
                ui = ui,
                assembledFile = vm.getAssembledMusicFile(),
                serverNowProvider = vm.ws::getEstimatedServerNow,
                onPickAudio = onPickMusicAudio,
                onStartBeat = vm::startBuiltInBeatTrack,
                onPlay = vm::musicPlay,
                onPause = vm::musicPause,
                onSeek = vm::musicSeek,
                onVolumeChange = vm::musicSetVolume,
                onClear = vm::musicClear,
                onBack = vm::closeFeature
            )
            return
        }
        FeatureDestination.MULTI_CAM -> {
            MultiCamScreen(
                ui = ui,
                onToggleArm = vm::joinMultiCam,
                onArmAll = vm::armAllMultiCam,
                onTriggerPhoto = vm::triggerMultiCamPhoto,
                onToggleTorch = vm::toggleMultiCamTorch,
                onPhotoCapturedBytes = vm::publishMultiCamPhotoBytes,
                onDeleteCapture = vm::deleteMultiCamCapture,
                onClearCaptures = vm::clearMultiCamCaptures,
                onBack = vm::closeFeature
            )
            return
        }
        FeatureDestination.CCTV_ROOM -> {
            CctvRoomScreen(
                ui = ui,
                onOpenDeviceSelector = { vm.updateModals { it.copy(showCctvDeviceSelector = true) } },
                onStopTarget = vm::stopCctvTarget,
                onStopAll = vm::stopAllCctv,
                onToggleTorch = vm::toggleCctvRemoteTorch,
                onFlipCamera = vm::flipCctvRemoteCamera,
                onBack = vm::closeFeature
            )
            return
        }
        FeatureDestination.LIGHT_SYNC -> {
            LightShowScreen(
                ui = ui,
                serverNowProvider = vm.ws::getEstimatedServerNow,
                onSetTorchHardware = { vm.bridge.setTorchEnabled(it) },
                onUpdateConfig = vm::updateLightShow,
                onSetFullscreen = vm::setLightShowFullscreen,
                onBack = vm::closeFeature
            )
            return
        }
        FeatureDestination.NONE -> Unit
    }

    val selectedPeer = ui.selectedPeerId?.let { pid -> ui.peers.find { it.id == pid } }
    val selectedGroup = ui.selectedGroupId?.let { gid -> ui.groups.find { it.id == gid } }

    // On compact screens, open DirectChat / GroupChat fullscreen
    if (!isWideScreen && selectedPeer != null) {
        DirectChatScreen(
            peer = selectedPeer,
            displayName = vm.resolvePeerDisplayName(selectedPeer),
            ui = ui,
            onBack = vm::closeConversation,
            onSendText = { text, reply -> vm.sendDirectText(selectedPeer.id, text, reply) },
            onPickPhoto = { onPickChatPhoto(selectedPeer.id, null) },
            onOpenCamera = { onOpenInAppCamera(selectedPeer.id, null) },
            onPickFile = { onPickChatFile(selectedPeer.id, null) },
            onStartVoice = onStartVoiceNote,
            onStopVoice = { vm.stopAndSendVoiceNote(selectedPeer.id, null) },
            onCancelVoice = vm::cancelVoiceNoteRecording,
            onToggleVoicePlay = vm::toggleVoicePlayback,
            onToggleFilePause = vm::toggleFileTransferPause,
            onSaveFile = vm::saveReceivedFileToDownloads,
            onReact = vm::reactDirectMessage,
            onPin = vm::pinDirectMessage,
            onDelete = vm::deleteDirectMessage,
            onCopy = { vm.bridge.copyToClipboard("Message", it); vm.showToast("Copied") },
            onForward = { payload -> vm.updateModals { it.copy(forwardPayload = payload) } },
            onStartCall = { mode -> vm.startDirectCall(selectedPeer, mode) },
            onOpenCanvas = vm::openCanvas,
            onTypingChanged = { typing ->
                vm.ws.emit("chat:typing", JSONObject().put("targetPeerId", selectedPeer.id).put("isTyping", typing))
            }
        )
        return
    }

    if (!isWideScreen && selectedGroup != null) {
        GroupChatScreen(
            group = selectedGroup,
            ui = ui,
            onBack = vm::closeConversation,
            onSendText = { text, reply -> vm.sendGroupText(selectedGroup.id, text, reply) },
            onPickPhoto = { onPickChatPhoto(null, selectedGroup.id) },
            onOpenCamera = { onOpenInAppCamera(null, selectedGroup.id) },
            onPickFile = { onPickChatFile(null, selectedGroup.id) },
            onStartVoice = onStartVoiceNote,
            onStopVoice = { vm.stopAndSendVoiceNote(null, selectedGroup.id) },
            onCancelVoice = vm::cancelVoiceNoteRecording,
            onToggleVoicePlay = vm::toggleVoicePlayback,
            onToggleFilePause = vm::toggleFileTransferPause,
            onSaveFile = vm::saveReceivedFileToDownloads,
            onReact = vm::reactGroupMessage,
            onPin = vm::pinGroupMessage,
            onDelete = vm::deleteGroupMessage,
            onCopy = { vm.bridge.copyToClipboard("Message", it); vm.showToast("Copied") },
            onForward = { payload -> vm.updateModals { it.copy(forwardPayload = payload) } },
            onJoinGroupCall = { vm.joinGroupCall(selectedGroup.id, selectedGroup.name) },
            onStartWalkie = { onStartWalkie(selectedGroup.id) },
            onStopWalkie = { vm.stopWalkieTalkie(selectedGroup.id) },
            onOpenCanvas = vm::openCanvas
        )
        return
    }

    if (isWideScreen) {
        Row(modifier = Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
            NavigationRail(containerColor = colors.surfaceElevated) {
                Spacer(Modifier.height(12.dp))
                NavigationRailItem(
                    selected = ui.activeTab == NavTab.CHATS,
                    onClick = { vm.setActiveTab(NavTab.CHATS) },
                    icon = { Icon(Icons.Default.ChatBubble, "Chats") },
                    label = { Text("Chats") }
                )
                NavigationRailItem(
                    selected = ui.activeTab == NavTab.FEATURES,
                    onClick = { vm.setActiveTab(NavTab.FEATURES) },
                    icon = { Icon(Icons.Default.GridView, "Features") },
                    label = { Text("Features") }
                )
                NavigationRailItem(
                    selected = ui.activeTab == NavTab.SETTINGS,
                    onClick = { vm.setActiveTab(NavTab.SETTINGS) },
                    icon = { Icon(Icons.Default.Settings, "Settings") },
                    label = { Text("Settings") }
                )
            }
            when (ui.activeTab) {
                NavTab.CHATS -> {
                    Row(modifier = Modifier.fillMaxSize()) {
                        ChatsTabScreen(
                            ui = ui,
                            resolvePeerName = vm::resolvePeerDisplayName,
                            onSearchChanged = vm::setSearchQuery,
                            onOpenGroup = vm::openGroupChat,
                            onOpenPeer = vm::openPeerChat,
                            onOpenQuickQr = { vm.updateModals { it.copy(showQuickQr = true) } },
                            onOpenScanner = vm::openQrScanner,
                            onOpenCreateGroup = { vm.updateModals { it.copy(showCreateGroup = true) } },
                            onToggleMutePeer = vm::togglePeerMuted,
                            onEditPeerNickname = { p -> vm.updateModals { it.copy(nicknameTargetPeer = p) } },
                            onDeleteDirectThread = vm::deleteDirectThread,
                            onLeaveGroup = vm::leaveGroup,
                            modifier = Modifier.width(340.dp)
                        )
                        VerticalDivider(color = colors.divider)
                        Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                            when {
                                selectedPeer != null -> DirectChatScreen(
                                    peer = selectedPeer,
                                    displayName = vm.resolvePeerDisplayName(selectedPeer),
                                    ui = ui,
                                    onBack = vm::closeConversation,
                                    onSendText = { text, reply -> vm.sendDirectText(selectedPeer.id, text, reply) },
                                    onPickPhoto = { onPickChatPhoto(selectedPeer.id, null) },
                                    onOpenCamera = { onOpenInAppCamera(selectedPeer.id, null) },
                                    onPickFile = { onPickChatFile(selectedPeer.id, null) },
                                    onStartVoice = onStartVoiceNote,
                                    onStopVoice = { vm.stopAndSendVoiceNote(selectedPeer.id, null) },
                                    onCancelVoice = vm::cancelVoiceNoteRecording,
                                    onToggleVoicePlay = vm::toggleVoicePlayback,
                                    onToggleFilePause = vm::toggleFileTransferPause,
                                    onSaveFile = vm::saveReceivedFileToDownloads,
                                    onReact = vm::reactDirectMessage,
                                    onPin = vm::pinDirectMessage,
                                    onDelete = vm::deleteDirectMessage,
                                    onCopy = { vm.bridge.copyToClipboard("Message", it); vm.showToast("Copied") },
                                    onForward = { payload -> vm.updateModals { it.copy(forwardPayload = payload) } },
                                    onStartCall = { mode -> vm.startDirectCall(selectedPeer, mode) },
                                    onOpenCanvas = vm::openCanvas,
                                    onTypingChanged = { typing ->
                                        vm.ws.emit("chat:typing", JSONObject().put("targetPeerId", selectedPeer.id).put("isTyping", typing))
                                    }
                                )
                                selectedGroup != null -> GroupChatScreen(
                                    group = selectedGroup,
                                    ui = ui,
                                    onBack = vm::closeConversation,
                                    onSendText = { text, reply -> vm.sendGroupText(selectedGroup.id, text, reply) },
                                    onPickPhoto = { onPickChatPhoto(null, selectedGroup.id) },
                                    onOpenCamera = { onOpenInAppCamera(null, selectedGroup.id) },
                                    onPickFile = { onPickChatFile(null, selectedGroup.id) },
                                    onStartVoice = onStartVoiceNote,
                                    onStopVoice = { vm.stopAndSendVoiceNote(null, selectedGroup.id) },
                                    onCancelVoice = vm::cancelVoiceNoteRecording,
                                    onToggleVoicePlay = vm::toggleVoicePlayback,
                                    onToggleFilePause = vm::toggleFileTransferPause,
                                    onSaveFile = vm::saveReceivedFileToDownloads,
                                    onReact = vm::reactGroupMessage,
                                    onPin = vm::pinGroupMessage,
                                    onDelete = vm::deleteGroupMessage,
                                    onCopy = { vm.bridge.copyToClipboard("Message", it); vm.showToast("Copied") },
                                    onForward = { payload -> vm.updateModals { it.copy(forwardPayload = payload) } },
                                    onJoinGroupCall = { vm.joinGroupCall(selectedGroup.id, selectedGroup.name) },
                                    onStartWalkie = { onStartWalkie(selectedGroup.id) },
                                    onStopWalkie = { vm.stopWalkieTalkie(selectedGroup.id) },
                                    onOpenCanvas = vm::openCanvas
                                )
                                else -> Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                    Text("Select a conversation to start messaging", color = colors.textSecondary)
                                }
                            }
                        }
                    }
                }
                NavTab.FEATURES -> FeaturesHubScreen(ui = ui, onOpenFeature = vm::openFeature)
                NavTab.SETTINGS -> SettingsScreen(
                    ui = ui,
                    onEditProfile = { vm.updateModals { it.copy(showEditSelfProfile = true) } },
                    onToggleHostServer = vm::toggleHostServer,
                    onShowQr = { vm.updateModals { it.copy(showQuickQr = true) } },
                    onRefreshIp = vm::refreshHostIp,
                    onOpenCertInfo = { vm.updateModals { it.copy(showCertSetup = true) } },
                    onOpenScanner = vm::openQrScanner,
                    onToggleDarkMode = vm::toggleTheme,
                    onToggleReadReceipts = vm::setReadReceiptsEnabled,
                    onPickDownloadFolder = onPickDownloadFolder,
                    onSwitchRole = vm::backToRoleSelection,
                    onClearChats = vm::clearAllLocalChats
                )
            }
        }
    } else {
        // Compact handheld shell
        if (ui.activeTab != NavTab.CHATS) {
            BackHandler { vm.setActiveTab(NavTab.CHATS) }
        }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            when (ui.activeTab) {
                NavTab.CHATS -> ChatsTabScreen(
                    ui = ui,
                    resolvePeerName = vm::resolvePeerDisplayName,
                    onSearchChanged = vm::setSearchQuery,
                    onOpenGroup = vm::openGroupChat,
                    onOpenPeer = vm::openPeerChat,
                    onOpenQuickQr = { vm.updateModals { it.copy(showQuickQr = true) } },
                    onOpenScanner = vm::openQrScanner,
                    onOpenCreateGroup = { vm.updateModals { it.copy(showCreateGroup = true) } },
                    onToggleMutePeer = vm::togglePeerMuted,
                    onEditPeerNickname = { p -> vm.updateModals { it.copy(nicknameTargetPeer = p) } },
                    onDeleteDirectThread = vm::deleteDirectThread,
                    onLeaveGroup = vm::leaveGroup
                )
                NavTab.FEATURES -> FeaturesHubScreen(ui = ui, onOpenFeature = vm::openFeature)
                NavTab.SETTINGS -> SettingsScreen(
                    ui = ui,
                    onEditProfile = { vm.updateModals { it.copy(showEditSelfProfile = true) } },
                    onToggleHostServer = vm::toggleHostServer,
                    onShowQr = { vm.updateModals { it.copy(showQuickQr = true) } },
                    onRefreshIp = vm::refreshHostIp,
                    onOpenCertInfo = { vm.updateModals { it.copy(showCertSetup = true) } },
                    onOpenScanner = vm::openQrScanner,
                    onToggleDarkMode = vm::toggleTheme,
                    onToggleReadReceipts = vm::setReadReceiptsEnabled,
                    onPickDownloadFolder = onPickDownloadFolder,
                    onSwitchRole = vm::backToRoleSelection,
                    onClearChats = vm::clearAllLocalChats
                )
            }

            FloatingBottomNav(
                activeTab = ui.activeTab,
                unreadChatsCount = totalUnread,
                onSelectTab = vm::setActiveTab,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 14.dp)
            )
        }
    }
}

@Composable
private fun InAppPhotoCaptureDialog(
    onCaptured: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var hasPerm by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { hasPerm = it }
    LaunchedEffect(Unit) { if (!hasPerm) permLauncher.launch(Manifest.permission.CAMERA) }

    var useFront by remember { mutableStateOf(false) }
    val imageCapture = remember { ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build() }
    val previewView = remember { PreviewView(context) }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(modifier = Modifier.fillMaxSize().background(Color.Black).windowInsetsPadding(WindowInsets.safeDrawing)) {
            if (hasPerm) {
                DisposableEffect(useFront) {
                    val future = ProcessCameraProvider.getInstance(context)
                    val listener = Runnable {
                        runCatching {
                            val provider = future.get()
                            val preview = Preview.Builder().build().apply { surfaceProvider = previewView.surfaceProvider }
                            val selector = if (useFront) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                            provider.unbindAll()
                            provider.bindToLifecycle(lifecycleOwner, selector, preview, imageCapture)
                        }
                    }
                    future.addListener(listener, ContextCompat.getMainExecutor(context))
                    onDispose { runCatching { future.get().unbindAll() } }
                }
                AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
            } else {
                Button(onClick = { permLauncher.launch(Manifest.permission.CAMERA) }, modifier = Modifier.align(Alignment.Center)) {
                    Text("Grant Camera Permission")
                }
            }

            IconButton(
                onClick = onDismiss,
                modifier = Modifier.align(Alignment.TopStart).padding(16.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.5f))
            ) { Icon(Icons.Default.Close, "Close camera", tint = Color.White) }

            IconButton(
                onClick = { useFront = !useFront },
                modifier = Modifier.align(Alignment.TopEnd).padding(16.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.5f))
            ) { Icon(Icons.Default.Cameraswitch, "Flip camera", tint = Color.White) }

            if (hasPerm) {
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 32.dp)
                        .size(72.dp)
                        .clip(CircleShape)
                        .background(Color.White)
                        .clickable {
                            imageCapture.takePicture(
                                ContextCompat.getMainExecutor(context),
                                object : ImageCapture.OnImageCapturedCallback() {
                                    override fun onCaptureSuccess(image: ImageProxy) {
                                        val b64 = CameraFrameEncoder.imageProxyToJpegBase64(image, maxWidth = 1080, quality = 78, mirrorHorizontal = useFront)
                                        image.close()
                                        if (b64 != null) onCaptured(b64)
                                    }
                                    override fun onError(exception: ImageCaptureException) {}
                                }
                            )
                        }
                        .testTag("camera_shutter_button")
                )
            }
        }
    }
}
