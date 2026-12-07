package com.offlineconnect.hub.ui.screens

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.offlineconnect.hub.R
import com.offlineconnect.hub.data.repository.ChatRepository
import com.offlineconnect.hub.engines.CameraFrameEncoder
import com.offlineconnect.hub.engines.LightShowEngine
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.components.*
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DirectChatScreen(
    peer: Peer,
    displayName: String,
    ui: AppUiState,
    onBack: () -> Unit,
    onSendText: (String, ReplySnippet?) -> Unit,
    onPickPhoto: () -> Unit,
    onOpenCamera: () -> Unit,
    onPickFile: () -> Unit,
    onStartVoice: () -> Unit,
    onStopVoice: () -> Unit,
    onCancelVoice: () -> Unit,
    onToggleVoicePlay: (VoiceNote) -> Unit,
    onToggleFilePause: (FileTransfer) -> Unit,
    onSaveFile: (FileTransfer) -> Unit,
    onReact: (threadId: String, msgId: String, emoji: String) -> Unit,
    onPin: (threadId: String, msgId: String) -> Unit,
    onDelete: (threadId: String, msgId: String) -> Unit,
    onCopy: (String) -> Unit,
    onForward: (ForwardablePayload) -> Unit,
    onStartCall: (mode: String) -> Unit,
    onOpenCanvas: (room: String, title: String) -> Unit,
    onTypingChanged: (Boolean) -> Unit
) {
    BackHandler(onBack = onBack)
    val colors = LocalHubColors.current
    val tid = remember(ui.profile.deviceId, peer.id) { ChatRepository.makeDirectThreadId(ui.profile.deviceId, peer.id) }
    val messages = ui.directMessages[tid].orEmpty()
    val pinned = messages.lastOrNull { it.pinned }
    val listState = rememberLazyListState()

    var inputText by remember { mutableStateOf("") }
    var replyTarget by remember { mutableStateOf<ReplySnippet?>(null) }
    var actionTarget by remember { mutableStateOf<DirectMessage?>(null) }
    var imagePreviewDataUrl by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex)
    }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.surfaceElevated),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("dm_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        PeerAvatar(displayName, peer.initials, peer.accentColor, peer.avatarUrl, peer.online, size = 38.dp)
                        Column {
                            Text(displayName, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            val sub = if (ui.typingPeers[peer.id] == true) "typing..." else if (peer.online) "Online · ${peer.ipAddress}" else peer.lastSeen
                            Text(sub, style = MaterialTheme.typography.labelSmall, color = if (peer.online) colors.onlineBadge else colors.textSecondary)
                        }
                    }
                },
                actions = {
                    IconButton(onClick = { onOpenCanvas(tid, "Canvas · $displayName") }, modifier = Modifier.testTag("dm_canvas_button")) {
                        Icon(Icons.Default.Draw, contentDescription = "Open Shared Canvas")
                    }
                    IconButton(onClick = { onStartCall("audio") }, modifier = Modifier.testTag("dm_audio_call_button")) {
                        Icon(Icons.Default.Call, contentDescription = "Voice Call")
                    }
                    IconButton(onClick = { onStartCall("video") }, modifier = Modifier.testTag("dm_video_call_button")) {
                        Icon(Icons.Default.Videocam, contentDescription = "Video Call")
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
        ) {
            if (pinned != null) {
                PinnedBanner(
                    text = pinned.text ?: pinned.fileTransfer?.name ?: "Pinned message",
                    onUnpin = { onPin(tid, pinned.id) }
                )
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                Image(
                    painter = painterResource(if (ui.isDark) R.drawable.bg_chat_dark else R.drawable.bg_chat_light),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxSize()
                        .alpha(if (ui.isDark) 0.24f else 0.18f)
                )

                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(messages, key = { it.id }) { msg ->
                        val isOut = msg.senderId == ui.profile.deviceId
                        ChatBubbleItem(
                            isOutgoing = isOut,
                            senderName = if (isOut) null else displayName,
                            senderColorHex = peer.accentColor,
                            text = msg.text,
                            imageDataUrl = msg.imageDataUrl,
                            voiceNote = msg.voiceNote,
                            fileTransfer = msg.fileTransfer,
                            replyTo = msg.replyTo,
                            reactions = msg.reactions,
                            forwarded = msg.forwarded,
                            pinned = msg.pinned,
                            timestamp = msg.timestamp,
                            statusText = if (isOut) msg.status else null,
                            playingVoiceId = ui.playingVoiceId,
                            playingVoiceProgress = ui.playingVoiceProgress,
                            onToggleVoicePlay = onToggleVoicePlay,
                            onToggleFilePause = onToggleFilePause,
                            onSaveFile = onSaveFile,
                            onImageClick = { imagePreviewDataUrl = it },
                            onLongPress = { actionTarget = msg }
                        )
                    }
                }
            }

            ChatComposerBar(
                inputText = inputText,
                onInputChanged = {
                    inputText = it
                    onTypingChanged(it.isNotBlank())
                },
                replyTo = replyTarget,
                onClearReply = { replyTarget = null },
                isRecordingVoice = ui.isRecordingVoice,
                onSendText = {
                    onSendText(inputText, replyTarget)
                    inputText = ""
                    replyTarget = null
                    onTypingChanged(false)
                },
                onPickPhoto = onPickPhoto,
                onOpenCamera = onOpenCamera,
                onPickFile = onPickFile,
                onStartVoice = onStartVoice,
                onStopVoice = onStopVoice,
                onCancelVoice = onCancelVoice
            )
        }
    }

    actionTarget?.let { target ->
        MessageActionDialog(
            text = target.text,
            isPinned = target.pinned,
            onReact = { emoji -> onReact(tid, target.id, emoji); actionTarget = null },
            onReply = {
                replyTarget = ReplySnippet(target.id, target.senderName, target.text, target.imageDataUrl, target.voiceNote != null, target.fileTransfer?.name)
                actionTarget = null
            },
            onPin = { onPin(tid, target.id); actionTarget = null },
            onForward = {
                onForward(ForwardablePayload(target.text, target.imageDataUrl, target.imageName, target.voiceNote))
                actionTarget = null
            },
            onCopy = { target.text?.let(onCopy); actionTarget = null },
            onDelete = { onDelete(tid, target.id); actionTarget = null },
            onDismiss = { actionTarget = null }
        )
    }

    imagePreviewDataUrl?.let { url ->
        ImageLightboxDialog(dataUrl = url, onDismiss = { imagePreviewDataUrl = null })
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GroupChatScreen(
    group: GroupRoom,
    ui: AppUiState,
    onBack: () -> Unit,
    onSendText: (String, ReplySnippet?) -> Unit,
    onPickPhoto: () -> Unit,
    onOpenCamera: () -> Unit,
    onPickFile: () -> Unit,
    onStartVoice: () -> Unit,
    onStopVoice: () -> Unit,
    onCancelVoice: () -> Unit,
    onToggleVoicePlay: (VoiceNote) -> Unit,
    onToggleFilePause: (FileTransfer) -> Unit,
    onSaveFile: (FileTransfer) -> Unit,
    onReact: (groupId: String, msgId: String, emoji: String) -> Unit,
    onPin: (groupId: String, msgId: String) -> Unit,
    onDelete: (groupId: String, msgId: String) -> Unit,
    onCopy: (String) -> Unit,
    onForward: (ForwardablePayload) -> Unit,
    onJoinGroupCall: () -> Unit,
    onStartWalkie: () -> Unit,
    onStopWalkie: () -> Unit,
    onOpenCanvas: (room: String, title: String) -> Unit
) {
    BackHandler(onBack = onBack)
    val colors = LocalHubColors.current
    val messages = ui.groupMessages[group.id].orEmpty()
    val pinned = messages.lastOrNull { it.pinned }
    val liveCall = ui.groupCallRooms[group.id]
    val walkieFloor = ui.walkieFloorByGroup[group.id]
    val listState = rememberLazyListState()

    var inputText by remember { mutableStateOf("") }
    var replyTarget by remember { mutableStateOf<ReplySnippet?>(null) }
    var actionTarget by remember { mutableStateOf<GroupMessage?>(null) }
    var showWalkieDrawer by remember { mutableStateOf(false) }
    var imagePreviewDataUrl by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(messages.size) {
        if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex)
    }

    Scaffold(
        containerColor = colors.canvasBackground,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = colors.surfaceElevated),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag("grp_back_button")) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OpenLoungeIcon(size = 38.dp, accentHex = group.accentColor)
                        Column {
                            Text(group.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                "${ui.peers.count { it.online } + 1} online",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.textSecondary
                            )
                        }
                    }
                },
                actions = {
                    IconButton(
                        onClick = { showWalkieDrawer = !showWalkieDrawer },
                        modifier = Modifier.testTag("grp_walkie_toggle_button")
                    ) {
                        Icon(
                            Icons.Default.SettingsInputAntenna,
                            contentDescription = "Walkie-Talkie",
                            tint = if (showWalkieDrawer || walkieFloor?.speakerId != null) colors.brandAccent else colors.textPrimary
                        )
                    }
                    IconButton(
                        onClick = { onOpenCanvas(group.id, "Canvas · ${group.name}") },
                        modifier = Modifier.testTag("grp_canvas_button")
                    ) {
                        Icon(Icons.Default.Draw, contentDescription = "Group Canvas")
                    }
                    IconButton(
                        onClick = onJoinGroupCall,
                        modifier = Modifier.testTag("grp_call_button")
                    ) {
                        Icon(Icons.Default.VideoCall, contentDescription = "Start Group Call", tint = colors.brandAccent)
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
        ) {
            if (liveCall != null && ui.activeGroupCallId != group.id) {
                Surface(
                    color = colors.onlineBadge.copy(alpha = 0.14f),
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onJoinGroupCall)
                        .testTag("group_call_banner")
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Default.Videocam, contentDescription = null, tint = colors.onlineBadge)
                            Text(
                                "Group call active · ${liveCall.participants.size} joined",
                                style = MaterialTheme.typography.labelLarge,
                                color = colors.textPrimary
                            )
                        }
                        Surface(shape = RoundedCornerShape(50), color = colors.onlineBadge) {
                            Text(
                                "Join",
                                style = MaterialTheme.typography.labelMedium,
                                color = Color.White,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp)
                            )
                        }
                    }
                }
            }

            if (pinned != null) {
                PinnedBanner(
                    text = pinned.text ?: pinned.fileTransfer?.name ?: "Pinned message",
                    onUnpin = { onPin(group.id, pinned.id) }
                )
            }

            if (showWalkieDrawer || walkieFloor?.speakerId != null) {
                Surface(
                    color = colors.surfaceElevated,
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, colors.divider)
                ) {
                    val lockedByOther = walkieFloor?.speakerId != null && walkieFloor.speakerId != ui.profile.deviceId
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = when {
                                    ui.walkieIsTransmitting -> "Transmitting live voice..."
                                    lockedByOther -> "${walkieFloor?.speakerName ?: "Peer"} is speaking..."
                                    else -> "Walkie-Talkie · Hold button to talk"
                                },
                                style = MaterialTheme.typography.labelLarge,
                                color = if (ui.walkieIsTransmitting || lockedByOther) colors.brandAccent else colors.textPrimary
                            )
                            Text("Live 16kHz LAN push-to-talk", style = MaterialTheme.typography.bodySmall, color = colors.textSecondary)
                        }
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(50))
                                .background(
                                    when {
                                        ui.walkieIsTransmitting -> colors.dangerAccent
                                        lockedByOther -> colors.surfaceSoft
                                        else -> colors.brandAccent
                                    }
                                )
                                .pointerInput(lockedByOther) {
                                    detectTapGestures(
                                        onPress = {
                                            if (!lockedByOther) {
                                                onStartWalkie()
                                                tryAwaitRelease()
                                                onStopWalkie()
                                            }
                                        }
                                    )
                                }
                                .padding(horizontal = 16.dp, vertical = 10.dp)
                                .testTag("walkie_ptt_hold_button")
                        ) {
                            Text(
                                text = if (ui.walkieIsTransmitting) "LIVE" else if (lockedByOther) "BUSY" else "HOLD TO TALK",
                                style = MaterialTheme.typography.labelMedium,
                                color = if (lockedByOther) colors.textSecondary else Color.White,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                }
            }

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                Image(
                    painter = painterResource(if (ui.isDark) R.drawable.bg_chat_dark else R.drawable.bg_chat_light),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxSize()
                        .alpha(if (ui.isDark) 0.24f else 0.18f)
                )

                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(messages, key = { it.id }) { msg ->
                        val isOut = msg.senderId == ui.profile.deviceId
                        ChatBubbleItem(
                            isOutgoing = isOut,
                            senderName = if (isOut) null else msg.senderName,
                            senderColorHex = msg.senderColor,
                            text = msg.text,
                            imageDataUrl = msg.imageDataUrl,
                            voiceNote = msg.voiceNote,
                            fileTransfer = msg.fileTransfer,
                            replyTo = msg.replyTo,
                            reactions = msg.reactions,
                            forwarded = msg.forwarded,
                            pinned = msg.pinned,
                            timestamp = msg.timestamp,
                            statusText = null,
                            playingVoiceId = ui.playingVoiceId,
                            playingVoiceProgress = ui.playingVoiceProgress,
                            onToggleVoicePlay = onToggleVoicePlay,
                            onToggleFilePause = onToggleFilePause,
                            onSaveFile = onSaveFile,
                            onImageClick = { imagePreviewDataUrl = it },
                            onLongPress = { actionTarget = msg }
                        )
                    }
                }
            }

            ChatComposerBar(
                inputText = inputText,
                onInputChanged = { inputText = it },
                replyTo = replyTarget,
                onClearReply = { replyTarget = null },
                isRecordingVoice = ui.isRecordingVoice,
                onSendText = {
                    onSendText(inputText, replyTarget)
                    inputText = ""
                    replyTarget = null
                },
                onPickPhoto = onPickPhoto,
                onOpenCamera = onOpenCamera,
                onPickFile = onPickFile,
                onStartVoice = onStartVoice,
                onStopVoice = onStopVoice,
                onCancelVoice = onCancelVoice
            )
        }
    }

    actionTarget?.let { target ->
        MessageActionDialog(
            text = target.text,
            isPinned = target.pinned,
            onReact = { emoji -> onReact(group.id, target.id, emoji); actionTarget = null },
            onReply = {
                replyTarget = ReplySnippet(target.id, target.senderName, target.text, target.imageDataUrl, target.voiceNote != null, target.fileTransfer?.name)
                actionTarget = null
            },
            onPin = { onPin(group.id, target.id); actionTarget = null },
            onForward = {
                onForward(ForwardablePayload(target.text, target.imageDataUrl, target.imageName, target.voiceNote))
                actionTarget = null
            },
            onCopy = { target.text?.let(onCopy); actionTarget = null },
            onDelete = { onDelete(group.id, target.id); actionTarget = null },
            onDismiss = { actionTarget = null }
        )
    }

    imagePreviewDataUrl?.let { url ->
        ImageLightboxDialog(dataUrl = url, onDismiss = { imagePreviewDataUrl = null })
    }
}

@Composable
private fun PinnedBanner(text: String, onUnpin: () -> Unit) {
    val colors = LocalHubColors.current
    Surface(color = colors.surfaceElevated, modifier = Modifier.fillMaxWidth().border(1.dp, colors.divider)) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(Icons.Default.PushPin, contentDescription = null, tint = colors.brandAccent, modifier = Modifier.size(16.dp))
            Text(text, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            IconButton(onClick = onUnpin, modifier = Modifier.size(28.dp)) {
                Icon(Icons.Default.Close, contentDescription = "Unpin", modifier = Modifier.size(16.dp))
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ChatBubbleItem(
    isOutgoing: Boolean,
    senderName: String?,
    senderColorHex: String,
    text: String?,
    imageDataUrl: String?,
    voiceNote: VoiceNote?,
    fileTransfer: FileTransfer?,
    replyTo: ReplySnippet?,
    reactions: Map<String, String>,
    forwarded: Boolean,
    pinned: Boolean,
    timestamp: String,
    statusText: String?,
    playingVoiceId: String?,
    playingVoiceProgress: Float,
    onToggleVoicePlay: (VoiceNote) -> Unit,
    onToggleFilePause: (FileTransfer) -> Unit,
    onSaveFile: (FileTransfer) -> Unit,
    onImageClick: (String) -> Unit,
    onLongPress: () -> Unit
) {
    val colors = LocalHubColors.current
    val bubbleColor = if (isOutgoing) colors.outgoingBubble else colors.incomingBubble
    val fgColor = if (isOutgoing) colors.outgoingText else colors.textPrimary
    val subColor = if (isOutgoing) colors.outgoingText.copy(alpha = 0.78f) else colors.textSecondary
    val bmp = remember(imageDataUrl) { CameraFrameEncoder.decodeBase64ToBitmap(imageDataUrl) }

    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (isOutgoing) Alignment.End else Alignment.Start
    ) {
        Surface(
            shape = RoundedCornerShape(
                topStart = 18.dp,
                topEnd = 18.dp,
                bottomStart = if (isOutgoing) 18.dp else 5.dp,
                bottomEnd = if (isOutgoing) 5.dp else 18.dp
            ),
            color = bubbleColor,
            shadowElevation = 1.dp,
            modifier = Modifier
                .widthIn(max = 310.dp)
                .combinedClickable(onClick = {}, onLongClick = onLongPress)
        ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                if (senderName != null) {
                    Text(
                        text = senderName,
                        style = MaterialTheme.typography.labelMedium,
                        color = LightShowEngine.parseHexColor(senderColorHex, colors.brandAccent),
                        fontWeight = FontWeight.Bold
                    )
                }
                if (forwarded) {
                    Text("Forwarded", style = MaterialTheme.typography.labelSmall, color = subColor)
                }
                if (replyTo != null) {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = if (isOutgoing) Color.White.copy(alpha = 0.16f) else colors.surfaceSoft,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)) {
                            Text(replyTo.senderName, style = MaterialTheme.typography.labelSmall, color = fgColor, fontWeight = FontWeight.Bold)
                            Text(
                                replyTo.text ?: "Attachment",
                                style = MaterialTheme.typography.bodySmall,
                                color = subColor,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
                if (bmp != null && imageDataUrl != null) {
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "Shared photo",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .clickable { onImageClick(imageDataUrl) }
                    )
                }
                if (voiceNote != null) {
                    VoiceMessagePlayer(
                        voiceNote = voiceNote,
                        isOutgoing = isOutgoing,
                        isPlaying = playingVoiceId == voiceNote.id,
                        progress = if (playingVoiceId == voiceNote.id) playingVoiceProgress else 0f,
                        onTogglePlay = { onToggleVoicePlay(voiceNote) }
                    )
                }
                if (fileTransfer != null) {
                    FileTransferCard(
                        transfer = fileTransfer,
                        isOutgoing = isOutgoing,
                        onTogglePause = { onToggleFilePause(fileTransfer) },
                        onSaveToDownloads = { onSaveFile(fileTransfer) }
                    )
                }
                if (!text.isNullOrBlank()) {
                    Text(text, style = MaterialTheme.typography.bodyLarge, color = fgColor)
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.align(Alignment.End)
                ) {
                    if (pinned) {
                        Icon(Icons.Default.PushPin, contentDescription = "Pinned", tint = subColor, modifier = Modifier.size(12.dp))
                    }
                    Text(timestamp, style = MaterialTheme.typography.labelSmall, color = subColor)
                    if (statusText != null) {
                        Text(
                            text = when (statusText) {
                                "read" -> "✓✓"
                                "delivered" -> "✓✓"
                                "queued" -> "◷"
                                else -> "✓"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = if (statusText == "read") Color(0xFF93E2FF) else subColor
                        )
                    }
                }
            }
        }
        if (reactions.isNotEmpty()) {
            val grouped = reactions.values.groupingBy { it }.eachCount()
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 3.dp)) {
                grouped.forEach { (emoji, count) ->
                    Surface(
                        shape = RoundedCornerShape(50),
                        color = colors.surfaceElevated,
                        modifier = Modifier.border(1.dp, colors.divider, RoundedCornerShape(50))
                    ) {
                        Text(
                            text = if (count > 1) "$emoji $count" else emoji,
                            fontSize = 12.sp,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatComposerBar(
    inputText: String,
    onInputChanged: (String) -> Unit,
    replyTo: ReplySnippet?,
    onClearReply: () -> Unit,
    isRecordingVoice: Boolean,
    onSendText: () -> Unit,
    onPickPhoto: () -> Unit,
    onOpenCamera: () -> Unit,
    onPickFile: () -> Unit,
    onStartVoice: () -> Unit,
    onStopVoice: () -> Unit,
    onCancelVoice: () -> Unit
) {
    val colors = LocalHubColors.current
    var showAttachMenu by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.surfaceElevated)
            .border(1.dp, colors.divider)
            .padding(horizontal = 8.dp, vertical = 8.dp)
    ) {
        if (replyTo != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 6.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.surfaceSoft)
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Replying to ${replyTo.senderName}", style = MaterialTheme.typography.labelSmall, color = colors.brandAccent)
                    Text(replyTo.text ?: "Attachment", style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                IconButton(onClick = onClearReply, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.Default.Close, contentDescription = "Cancel reply", modifier = Modifier.size(16.dp))
                }
            }
        }

        if (isRecordingVoice) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(modifier = Modifier.size(10.dp).clip(CircleShape).background(colors.dangerAccent))
                    Text("Recording voice message...", style = MaterialTheme.typography.titleSmall, color = colors.dangerAccent)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = onCancelVoice, modifier = Modifier.testTag("voice_cancel_button")) { Text("Cancel") }
                    Button(onClick = onStopVoice, modifier = Modifier.testTag("voice_send_button")) { Text("Send Voice") }
                }
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box {
                    IconButton(onClick = { showAttachMenu = true }, modifier = Modifier.testTag("chat_attach_button")) {
                        Icon(Icons.Default.AddCircleOutline, contentDescription = "Attach media or file", tint = colors.brandAccent)
                    }
                    DropdownMenu(expanded = showAttachMenu, onDismissRequest = { showAttachMenu = false }) {
                        DropdownMenuItem(
                            text = { Text("Photo from Gallery") },
                            leadingIcon = { Icon(Icons.Default.PhotoLibrary, contentDescription = null) },
                            onClick = { showAttachMenu = false; onPickPhoto() }
                        )
                        DropdownMenuItem(
                            text = { Text("Take Photo") },
                            leadingIcon = { Icon(Icons.Default.CameraAlt, contentDescription = null) },
                            onClick = { showAttachMenu = false; onOpenCamera() }
                        )
                        DropdownMenuItem(
                            text = { Text("Send File") },
                            leadingIcon = { Icon(Icons.Default.AttachFile, contentDescription = null) },
                            onClick = { showAttachMenu = false; onPickFile() }
                        )
                    }
                }

                OutlinedTextField(
                    value = inputText,
                    onValueChange = onInputChanged,
                    placeholder = { Text("Message...") },
                    maxLines = 4,
                    shape = RoundedCornerShape(22.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = colors.surfaceSoft,
                        unfocusedContainerColor = colors.surfaceSoft,
                        focusedBorderColor = colors.brandAccent,
                        unfocusedBorderColor = Color.Transparent
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("chat_message_input")
                )

                if (inputText.isNotBlank()) {
                    IconButton(
                        onClick = onSendText,
                        modifier = Modifier
                            .size(46.dp)
                            .clip(CircleShape)
                            .background(colors.brandAccent)
                            .testTag("chat_send_button")
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send", tint = Color.White)
                    }
                } else {
                    IconButton(
                        onClick = onStartVoice,
                        modifier = Modifier
                            .size(46.dp)
                            .clip(CircleShape)
                            .background(colors.surfaceSoft)
                            .testTag("chat_voice_record_button")
                    ) {
                        Icon(Icons.Default.Mic, contentDescription = "Record voice note", tint = colors.brandAccent)
                    }
                }
            }
        }
    }
}

@Composable
private fun MessageActionDialog(
    text: String?,
    isPinned: Boolean,
    onReact: (String) -> Unit,
    onReply: () -> Unit,
    onPin: () -> Unit,
    onForward: () -> Unit,
    onCopy: () -> Unit,
    onDelete: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { QuickEmojiBar(onPick = onReact) },
        text = {
            Column {
                ListItem(headlineContent = { Text("Reply") }, leadingContent = { Icon(Icons.Default.Reply, null) }, modifier = Modifier.clickable(onClick = onReply))
                ListItem(headlineContent = { Text(if (isPinned) "Unpin" else "Pin") }, leadingContent = { Icon(Icons.Default.PushPin, null) }, modifier = Modifier.clickable(onClick = onPin))
                ListItem(headlineContent = { Text("Forward") }, leadingContent = { Icon(Icons.Default.Forward, null) }, modifier = Modifier.clickable(onClick = onForward))
                if (!text.isNullOrBlank()) {
                    ListItem(headlineContent = { Text("Copy Text") }, leadingContent = { Icon(Icons.Default.ContentCopy, null) }, modifier = Modifier.clickable(onClick = onCopy))
                }
                ListItem(
                    headlineContent = { Text("Delete", color = LocalHubColors.current.dangerAccent) },
                    leadingContent = { Icon(Icons.Default.Delete, null, tint = LocalHubColors.current.dangerAccent) },
                    modifier = Modifier.clickable(onClick = onDelete)
                )
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}

@Composable
private fun ImageLightboxDialog(dataUrl: String, onDismiss: () -> Unit) {
    val bmp = remember(dataUrl) { CameraFrameEncoder.decodeBase64ToBitmap(dataUrl) }
    AlertDialog(
        onDismissRequest = onDismiss,
        text = {
            if (bmp != null) {
                Image(
                    bitmap = bmp.asImageBitmap(),
                    contentDescription = "Full photo",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp)
                )
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } }
    )
}
