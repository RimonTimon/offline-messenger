package com.offlineconnect.hub.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.offlineconnect.hub.data.repository.ChatRepository
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.components.LiveSignalIndicator
import com.offlineconnect.hub.ui.components.OpenLoungeIcon
import com.offlineconnect.hub.ui.components.PeerAvatar
import com.offlineconnect.hub.ui.theme.LocalHubColors
import com.offlineconnect.hub.viewmodel.AppUiState

@Composable
fun ChatsTabScreen(
    ui: AppUiState,
    resolvePeerName: (Peer) -> String,
    onSearchChanged: (String) -> Unit,
    onOpenGroup: (String) -> Unit,
    onOpenPeer: (String) -> Unit,
    onOpenClipboard: () -> Unit,
    onOpenQuickQr: () -> Unit,
    onOpenScanner: () -> Unit,
    onOpenCreateGroup: () -> Unit,
    onToggleMutePeer: (String) -> Unit,
    onEditPeerNickname: (Peer) -> Unit,
    onDeleteDirectThread: (String) -> Unit,
    onLeaveGroup: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val colors = LocalHubColors.current
    val q = ui.searchQuery.trim().lowercase()

    val filteredGroups = remember(ui.groups, q) {
        if (q.isEmpty()) ui.groups else ui.groups.filter { it.name.lowercase().contains(q) }
    }
    val filteredPeers = remember(ui.peers, ui.peerNicknames, q) {
        if (q.isEmpty()) ui.peers else ui.peers.filter {
            resolvePeerName(it).lowercase().contains(q) || it.ipAddress.contains(q)
        }
    }

    var peerMenuTarget by remember { mutableStateOf<Peer?>(null) }
    var groupMenuTarget by remember { mutableStateOf<GroupRoom?>(null) }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.canvasBackground)
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Column {
                Text("letter", style = MaterialTheme.typography.headlineSmall, color = colors.textPrimary)
                LiveSignalIndicator(rttMs = ui.rttMs, connected = ui.wsConnected)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    onClick = onOpenClipboard,
                    modifier = Modifier.testTag("header_clipboard_button")
                ) {
                    Icon(Icons.Default.ContentPaste, contentDescription = "Shared Clipboard", tint = colors.textPrimary)
                }
                if (ui.role == DeviceRole.HOST) {
                    IconButton(
                        onClick = onOpenQuickQr,
                        modifier = Modifier.testTag("header_qr_button")
                    ) {
                        Icon(Icons.Default.QrCode2, contentDescription = "Show Host QR", tint = colors.brandAccent)
                    }
                } else {
                    IconButton(
                        onClick = onOpenScanner,
                        modifier = Modifier.testTag("header_scan_qr_button")
                    ) {
                        Icon(Icons.Default.QrCodeScanner, contentDescription = "Scan Host QR", tint = colors.brandAccent)
                    }
                }
                IconButton(
                    onClick = onOpenCreateGroup,
                    modifier = Modifier.testTag("header_new_group_button")
                ) {
                    Icon(Icons.Default.GroupAdd, contentDescription = "Create Group", tint = colors.textPrimary)
                }
            }
        }

        // Search
        OutlinedTextField(
            value = ui.searchQuery,
            onValueChange = onSearchChanged,
            placeholder = { Text("Search people or groups...") },
            leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
            trailingIcon = {
                if (ui.searchQuery.isNotEmpty()) {
                    IconButton(onClick = { onSearchChanged("") }) {
                        Icon(Icons.Default.Close, contentDescription = "Clear search")
                    }
                }
            },
            singleLine = true,
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = colors.surfaceElevated,
                unfocusedContainerColor = colors.surfaceElevated,
                focusedBorderColor = colors.brandAccent,
                unfocusedBorderColor = colors.divider
            ),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .testTag("chats_search_input")
        )

        Spacer(Modifier.height(10.dp))

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 104.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (filteredGroups.isNotEmpty()) {
                item {
                    Text(
                        "Groups & Lounges",
                        style = MaterialTheme.typography.labelMedium,
                        color = colors.textSecondary,
                        modifier = Modifier.padding(vertical = 4.dp)
                    )
                }
                items(filteredGroups, key = { "grp_${it.id}" }) { group ->
                    val msgs = ui.groupMessages[group.id].orEmpty()
                    val last = msgs.lastOrNull()
                    val preview = when {
                        last == null -> group.description.ifBlank { "Local Wi-Fi group" }
                        last.voiceNote != null -> "${last.senderName}: Voice message"
                        last.fileTransfer != null -> "${last.senderName}: ${last.fileTransfer.name}"
                        last.imageDataUrl != null -> "${last.senderName}: Photo"
                        else -> "${last.senderName}: ${last.text.orEmpty()}"
                    }
                    GroupRowCard(
                        group = group,
                        preview = preview,
                        timestamp = last?.timestamp ?: "",
                        unread = ui.unreadGroupCounts[group.id] ?: 0,
                        selected = ui.selectedGroupId == group.id,
                        hasLiveCall = ui.groupCallRooms.containsKey(group.id),
                        onClick = { onOpenGroup(group.id) },
                        onLongClick = { if (group.id != "group-broadcast") groupMenuTarget = group }
                    )
                }
            }

            item {
                Text(
                    "Nearby Devices (${filteredPeers.size})",
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textSecondary,
                    modifier = Modifier.padding(top = 8.dp, bottom = 4.dp)
                )
            }

            if (filteredPeers.isEmpty()) {
                item {
                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = colors.surfaceElevated,
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, colors.divider, RoundedCornerShape(18.dp))
                    ) {
                        Column(
                            modifier = Modifier.padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(Icons.Default.WifiFind, contentDescription = null, tint = colors.brandAccent, modifier = Modifier.size(36.dp))
                            Text("Waiting for peers on local Wi-Fi", style = MaterialTheme.typography.titleSmall)
                            Text(
                                if (ui.role == DeviceRole.HOST) "Tap the QR button above so other phones can scan and join instantly."
                                else "Once connected to the Host, online peers will appear here automatically.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.textSecondary
                            )
                        }
                    }
                }
            } else {
                items(filteredPeers, key = { "peer_${it.id}" }) { peer ->
                    val tid = ChatRepository.makeDirectThreadId(ui.profile.deviceId, peer.id)
                    val msgs = ui.directMessages[tid].orEmpty()
                    val last = msgs.lastOrNull()
                    val isTyping = ui.typingPeers[peer.id] == true
                    val preview = when {
                        isTyping -> "typing..."
                        last == null -> if (peer.online) "${peer.deviceModel} · Ready" else peer.lastSeen
                        last.voiceNote != null -> "Voice message"
                        last.fileTransfer != null -> "File: ${last.fileTransfer.name}"
                        last.imageDataUrl != null -> "Photo"
                        else -> last.text.orEmpty()
                    }
                    PeerRowCard(
                        peer = peer,
                        displayName = resolvePeerName(peer),
                        preview = preview,
                        timestamp = last?.timestamp ?: "",
                        unread = ui.unreadPeerCounts[peer.id] ?: 0,
                        muted = peer.id in ui.mutedPeerIds,
                        selected = ui.selectedPeerId == peer.id,
                        onClick = { onOpenPeer(peer.id) },
                        onLongClick = { peerMenuTarget = peer }
                    )
                }
            }
        }
    }

    peerMenuTarget?.let { target ->
        val isMuted = target.id in ui.mutedPeerIds
        AlertDialog(
            onDismissRequest = { peerMenuTarget = null },
            title = { Text(resolvePeerName(target)) },
            text = {
                Column {
                    ListItem(
                        headlineContent = { Text("Set Nickname") },
                        leadingContent = { Icon(Icons.Default.Edit, contentDescription = null) },
                        modifier = Modifier.clickable {
                            peerMenuTarget = null
                            onEditPeerNickname(target)
                        }
                    )
                    ListItem(
                        headlineContent = { Text(if (isMuted) "Unmute Notifications" else "Mute Notifications") },
                        leadingContent = { Icon(if (isMuted) Icons.Default.Notifications else Icons.Default.NotificationsOff, contentDescription = null) },
                        modifier = Modifier.clickable {
                            peerMenuTarget = null
                            onToggleMutePeer(target.id)
                        }
                    )
                    ListItem(
                        headlineContent = { Text("Clear Chat History", color = colors.dangerAccent) },
                        leadingContent = { Icon(Icons.Default.Delete, contentDescription = null, tint = colors.dangerAccent) },
                        modifier = Modifier.clickable {
                            peerMenuTarget = null
                            onDeleteDirectThread(target.id)
                        }
                    )
                }
            },
            confirmButton = { TextButton(onClick = { peerMenuTarget = null }) { Text("Close") } }
        )
    }

    groupMenuTarget?.let { g ->
        AlertDialog(
            onDismissRequest = { groupMenuTarget = null },
            title = { Text(g.name) },
            text = { Text("Leave this group? Messages on your device for this group will be removed.") },
            dismissButton = { TextButton(onClick = { groupMenuTarget = null }) { Text("Cancel") } },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = colors.dangerAccent),
                    onClick = {
                        groupMenuTarget = null
                        onLeaveGroup(g.id)
                    }
                ) { Text("Leave Group") }
            }
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun GroupRowCard(
    group: GroupRoom,
    preview: String,
    timestamp: String,
    unread: Int,
    selected: Boolean,
    hasLiveCall: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit
) {
    val colors = LocalHubColors.current
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = if (selected) colors.navPill else colors.surfaceElevated,
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, if (selected) colors.brandAccent.copy(alpha = 0.4f) else colors.divider, RoundedCornerShape(18.dp))
            .clip(RoundedCornerShape(18.dp))
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
            .testTag("chat_group_${group.id}")
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            OpenLoungeIcon(size = 46.dp, accentHex = group.accentColor)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(group.name, style = MaterialTheme.typography.titleMedium, color = colors.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (hasLiveCall) {
                        Surface(shape = RoundedCornerShape(50), color = colors.onlineBadge.copy(alpha = 0.16f)) {
                            Text(
                                "LIVE",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.onlineBadge,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                            )
                        }
                    }
                }
                Text(preview, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (timestamp.isNotBlank()) {
                    Text(timestamp, style = MaterialTheme.typography.labelSmall, color = colors.textSecondary)
                }
                if (unread > 0) {
                    Box(
                        modifier = Modifier
                            .defaultMinSize(minWidth = 22.dp, minHeight = 22.dp)
                            .clip(CircleShape)
                            .background(colors.brandAccent)
                            .padding(horizontal = 6.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(unread.toString(), style = MaterialTheme.typography.labelSmall, color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PeerRowCard(
    peer: Peer,
    displayName: String,
    preview: String,
    timestamp: String,
    unread: Int,
    muted: Boolean,
    selected: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit
) {
    val colors = LocalHubColors.current
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = if (selected) colors.navPill else colors.surfaceElevated,
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, if (selected) colors.brandAccent.copy(alpha = 0.4f) else colors.divider, RoundedCornerShape(18.dp))
            .clip(RoundedCornerShape(18.dp))
            .combinedClickable(onClick = onClick, onLongClick = onLongClick)
            .testTag("chat_peer_${peer.id}")
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            PeerAvatar(
                name = displayName,
                initials = peer.initials,
                accentHex = peer.accentColor,
                avatarUrl = peer.avatarUrl,
                online = peer.online,
                size = 46.dp
            )
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(displayName, style = MaterialTheme.typography.titleMedium, color = colors.textPrimary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (muted) {
                        Icon(Icons.Default.VolumeOff, contentDescription = "Muted", tint = colors.textSecondary, modifier = Modifier.size(14.dp))
                    }
                }
                Text(preview, style = MaterialTheme.typography.bodySmall, color = colors.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (timestamp.isNotBlank()) {
                    Text(timestamp, style = MaterialTheme.typography.labelSmall, color = colors.textSecondary)
                }
                if (unread > 0) {
                    Box(
                        modifier = Modifier
                            .defaultMinSize(minWidth = 22.dp, minHeight = 22.dp)
                            .clip(CircleShape)
                            .background(colors.brandAccent)
                            .padding(horizontal = 6.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Text(unread.toString(), style = MaterialTheme.typography.labelSmall, color = Color.White, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}
