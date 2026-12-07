package com.offlineconnect.hub.ui.components

import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.ui.theme.LocalHubColors

@Composable
fun QuickQRModal(
    networkInfo: NetworkInfo,
    serverRunning: Boolean,
    qrBitmap: Bitmap?,
    onCopyUrl: (String) -> Unit,
    onRefreshIp: () -> Unit,
    onOpenCertInfo: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = LocalHubColors.current
    val shareUrl = if (networkInfo.tlsEnabled) networkInfo.url else networkInfo.httpUrl.ifBlank { networkInfo.url }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Default.QrCode2, contentDescription = null, tint = colors.brandAccent)
                Text("Host Connect QR", style = MaterialTheme.typography.titleLarge)
            }
        },
        text = {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                if (qrBitmap != null) {
                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = Color.White,
                        tonalElevation = 2.dp,
                        modifier = Modifier.padding(4.dp)
                    ) {
                        Image(
                            bitmap = qrBitmap.asImageBitmap(),
                            contentDescription = "Host connection QR code",
                            modifier = Modifier
                                .size(200.dp)
                                .padding(12.dp)
                        )
                    }
                }
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = colors.surfaceSoft,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = shareUrl,
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.brandAccent
                        )
                        Text(
                            text = if (serverRunning) {
                                if (networkInfo.tlsEnabled) "HTTPS + WSS active (:8443) · HTTP fallback (:8080)"
                                else "Local HTTP + WS active (:8080 / :8081)"
                            } else "Host server stopped",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textSecondary
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    OutlinedButton(
                        onClick = onRefreshIp,
                        modifier = Modifier
                            .weight(1f)
                            .defaultMinSize(minHeight = 48.dp)
                            .testTag("qr_refresh_ip_button")
                    ) {
                        Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Refresh IP")
                    }
                    Button(
                        onClick = { onCopyUrl(shareUrl) },
                        modifier = Modifier
                            .weight(1f)
                            .defaultMinSize(minHeight = 48.dp)
                            .testTag("qr_copy_url_button")
                    ) {
                        Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("Copy Link")
                    }
                }
                TextButton(onClick = onOpenCertInfo) {
                    Icon(Icons.Default.VerifiedUser, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("HTTPS & Local Certificate Info")
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("qr_close_button")) {
                Text("Done")
            }
        }
    )
}

@Composable
fun CertSetupModal(
    networkInfo: NetworkInfo,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Default.Shield, contentDescription = null, tint = LocalHubColors.current.brandAccent)
                Text("Local HTTPS Security")
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    "Offline Connect Hub hosts a self-signed PKCS12 TLS proxy on port 8443 alongside an HTTP fallback on port 8080.",
                    style = MaterialTheme.typography.bodyMedium
                )
                Text(
                    "• Android User devices automatically bind over Wi-Fi and tunnel securely.\n" +
                        "• Browser guests scanning the QR can tap Advanced → Proceed on ${networkInfo.httpsUrl} or use ${networkInfo.httpUrl}.",
                    style = MaterialTheme.typography.bodySmall,
                    color = LocalHubColors.current.textSecondary
                )
            }
        },
        confirmButton = {
            Button(onClick = onDismiss, modifier = Modifier.testTag("cert_close_button")) {
                Text("Got it")
            }
        }
    )
}

@Composable
fun CreateGroupModal(
    peers: List<Peer>,
    resolveName: (Peer) -> String,
    onCreate: (name: String, memberIds: List<String>, description: String) -> Unit,
    onDismiss: () -> Unit
) {
    var groupName by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    val selected = remember { mutableStateListOf<String>() }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Create Group") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedTextField(
                    value = groupName,
                    onValueChange = { groupName = it.take(36) },
                    label = { Text("Group name") },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("create_group_name_input")
                )
                OutlinedTextField(
                    value = description,
                    onValueChange = { description = it.take(80) },
                    label = { Text("Description (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Text("Select Members (${selected.size})", style = MaterialTheme.typography.labelLarge)
                if (peers.isEmpty()) {
                    Text(
                        "No other peers connected yet — you can still create the group and add members later.",
                        style = MaterialTheme.typography.bodySmall,
                        color = LocalHubColors.current.textSecondary
                    )
                } else {
                    LazyColumn(modifier = Modifier.heightIn(max = 200.dp)) {
                        items(peers, key = { it.id }) { peer ->
                            val isChecked = peer.id in selected
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 48.dp)
                                    .clickable {
                                        if (isChecked) selected.remove(peer.id) else selected.add(peer.id)
                                    }
                                    .padding(vertical = 4.dp)
                            ) {
                                Checkbox(checked = isChecked, onCheckedChange = null)
                                Spacer(Modifier.width(8.dp))
                                PeerAvatar(resolveName(peer), peer.initials, peer.accentColor, peer.avatarUrl, size = 34.dp)
                                Spacer(Modifier.width(10.dp))
                                Text(resolveName(peer), style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
        confirmButton = {
            Button(
                onClick = {
                    if (groupName.isNotBlank()) {
                        onCreate(groupName, selected.toList(), description)
                        onDismiss()
                    }
                },
                enabled = groupName.isNotBlank(),
                modifier = Modifier.testTag("create_group_confirm_button")
            ) {
                Text("Create")
            }
        }
    )
}

@Composable
fun ForwardMessageModal(
    peers: List<Peer>,
    groups: List<GroupRoom>,
    resolveName: (Peer) -> String,
    onForward: (peerIds: List<String>, groupIds: List<String>) -> Unit,
    onDismiss: () -> Unit
) {
    val selectedPeers = remember { mutableStateListOf<String>() }
    val selectedGroups = remember { mutableStateListOf<String>() }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Forward Message") },
        text = {
            LazyColumn(modifier = Modifier.heightIn(max = 300.dp)) {
                items(groups, key = { "g_${it.id}" }) { g ->
                    val checked = g.id in selectedGroups
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                            .clickable { if (checked) selectedGroups.remove(g.id) else selectedGroups.add(g.id) }
                    ) {
                        Checkbox(checked = checked, onCheckedChange = null)
                        Spacer(Modifier.width(8.dp))
                        OpenLoungeIcon(size = 32.dp, accentHex = g.accentColor)
                        Spacer(Modifier.width(10.dp))
                        Text(g.name, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                items(peers, key = { "p_${it.id}" }) { p ->
                    val checked = p.id in selectedPeers
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                            .clickable { if (checked) selectedPeers.remove(p.id) else selectedPeers.add(p.id) }
                    ) {
                        Checkbox(checked = checked, onCheckedChange = null)
                        Spacer(Modifier.width(8.dp))
                        PeerAvatar(resolveName(p), p.initials, p.accentColor, p.avatarUrl, size = 32.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(resolveName(p), style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        confirmButton = {
            Button(
                onClick = { onForward(selectedPeers.toList(), selectedGroups.toList()) },
                enabled = selectedPeers.isNotEmpty() || selectedGroups.isNotEmpty(),
                modifier = Modifier.testTag("forward_send_button")
            ) {
                Text("Send")
            }
        }
    )
}

@Composable
fun EditProfileDialog(
    profile: UserProfile,
    onPickPhoto: () -> Unit,
    pickedUri: Uri?,
    onSave: (nickname: String, clearAvatar: Boolean) -> Unit,
    onDismiss: () -> Unit
) {
    var name by remember { mutableStateOf(profile.nickname) }
    var clearAvatar by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Edit Profile") },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                PeerAvatar(
                    name = name.ifBlank { profile.nickname },
                    initials = name.take(2).uppercase().ifBlank { "ME" },
                    accentHex = profile.avatarColor,
                    avatarUrl = if (clearAvatar) null else profile.avatarUrl,
                    size = 72.dp
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { clearAvatar = false; onPickPhoto() }) {
                        Text(if (pickedUri != null) "Photo Ready" else "Change Photo")
                    }
                    if (profile.avatarUrl != null && !clearAvatar) {
                        TextButton(onClick = { clearAvatar = true }) { Text("Remove") }
                    }
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(32) },
                    label = { Text("Display Name") },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("profile_name_input")
                )
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        confirmButton = {
            Button(
                onClick = { onSave(name, clearAvatar) },
                enabled = name.isNotBlank(),
                modifier = Modifier.testTag("profile_save_button")
            ) {
                Text("Save")
            }
        }
    )
}

@Composable
fun PeerNicknameDialog(
    peer: Peer,
    currentAlias: String,
    onSave: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var alias by remember { mutableStateOf(currentAlias) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Nickname for ${peer.name}") },
        text = {
            OutlinedTextField(
                value = alias,
                onValueChange = { alias = it.take(32) },
                label = { Text("Local Nickname (leave blank to reset)") },
                singleLine = true,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("peer_nickname_input")
            )
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
        confirmButton = {
            Button(onClick = { onSave(alias) }, modifier = Modifier.testTag("peer_nickname_save")) {
                Text("Save")
            }
        }
    )
}

@Composable
fun ActivityPermissionModal(
    request: PendingActivityRequest,
    onJoin: () -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = LocalHubColors.current.brandAccent) },
        title = { Text("${request.hostName} started ${request.title}") },
        text = { Text("Would you like to join this live session across the local Wi-Fi network?") },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Not Now") } },
        confirmButton = {
            Button(onClick = onJoin, modifier = Modifier.testTag("activity_join_button")) {
                Text("Join Now")
            }
        }
    )
}

@Composable
fun CctvPermissionDialog(
    request: PendingCctvRequest,
    onAccept: () -> Unit,
    onDecline: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDecline,
        icon = { Icon(Icons.Default.Videocam, contentDescription = null, tint = LocalHubColors.current.brandAccent) },
        title = { Text("CCTV Monitor Request") },
        text = {
            Text("${request.hostName} wants to view your camera feed inside the Host CCTV Room. You can stop streaming at any moment.")
        },
        dismissButton = { TextButton(onClick = onDecline) { Text("Decline") } },
        confirmButton = {
            Button(onClick = onAccept, modifier = Modifier.testTag("cctv_accept_button")) {
                Text("Start Camera Feed")
            }
        }
    )
}
