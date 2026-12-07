package com.offlineconnect.hub.viewmodel

import android.app.Application
import android.graphics.Bitmap
import android.net.Uri
import android.util.Base64
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.offlineconnect.hub.LocalWifiNetworkManager
import com.offlineconnect.hub.data.local.AppDatabase
import com.offlineconnect.hub.data.local.PreferencesStore
import com.offlineconnect.hub.data.repository.ChatRepository
import com.offlineconnect.hub.engines.ChunkedFileTransferEngine
import com.offlineconnect.hub.engines.DuplexPcmAudioEngine
import com.offlineconnect.hub.engines.VoiceNoteAudioPlayer
import com.offlineconnect.hub.engines.VoiceNoteRecorder
import com.offlineconnect.hub.model.*
import com.offlineconnect.hub.network.LocalNetworkBridge
import com.offlineconnect.hub.network.RealtimeClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

enum class AppScreen {
    SPLASH, ROLE_SELECTION, QR_SCANNER, MAIN
}

enum class FeatureDestination {
    NONE, WATCH_PARTY, VIDEO_WALL, SYNC_MUSIC, MULTI_CAM, CCTV_ROOM, LIGHT_SYNC
}

data class ActiveModalState(
    val showQuickQr: Boolean = false,
    val showCertSetup: Boolean = false,
    val showCreateGroup: Boolean = false,
    val forwardPayload: ForwardablePayload? = null,
    val nicknameTargetPeer: Peer? = null,
    val showEditSelfProfile: Boolean = false,
    val showCctvDeviceSelector: Boolean = false,
    val showWatchPartyInvite: Boolean = false,
    val pendingActivityRequest: PendingActivityRequest? = null,
    val pendingCctvRequest: PendingCctvRequest? = null
)

data class AppUiState(
    val screen: AppScreen = AppScreen.SPLASH,
    val activeTab: NavTab = NavTab.CHATS,
    val activeFeature: FeatureDestination = FeatureDestination.NONE,
    val selectedPeerId: String? = null,
    val selectedGroupId: String? = null,
    val activeCanvasRoom: String? = null,
    val activeCanvasTitle: String = "",
    val isDark: Boolean = false,
    val role: DeviceRole? = null,
    val isHostVerified: Boolean = false,
    val serverRunning: Boolean = false,
    val wsConnected: Boolean = false,
    val rttMs: Int? = null,
    val networkRoleHint: LocalWifiNetworkManager.NetworkRoleHint =
        LocalWifiNetworkManager.NetworkRoleHint(false, false, false, "unknown", "192.168.43.1", "hotspot"),
    val networkInfo: NetworkInfo = NetworkInfo(),
    val localHttpBaseUrl: String = "http://127.0.0.1:8080",
    val localMediaBaseUrl: String = "http://127.0.0.1:8080",
    val lastScannedHostUrl: String? = null,
    val isConnectingTunnel: Boolean = false,
    val connectError: String? = null,
    val profile: UserProfile = UserProfile("dev-init", "Mobile", "#2481CC"),
    val peers: List<Peer> = emptyList(),
    val typingPeers: Map<String, Boolean> = emptyMap(),
    val directMessages: Map<String, List<DirectMessage>> = emptyMap(),
    val groups: List<GroupRoom> = emptyList(),
    val groupMessages: Map<String, List<GroupMessage>> = emptyMap(),
    val unreadPeerCounts: Map<String, Int> = emptyMap(),
    val unreadGroupCounts: Map<String, Int> = emptyMap(),
    val mutedPeerIds: Set<String> = emptySet(),
    val peerNicknames: Map<String, String> = emptyMap(),
    val canvasStrokes: Map<String, List<CanvasStroke>> = emptyMap(),
    val multiCamParticipants: List<MultiCamParticipant> = emptyList(),
    val multiCamCaptures: List<MultiCamMediaItem> = emptyList(),
    val multiCamArmed: Boolean = false,
    val multiCamRecording: Boolean = false,
    val multiCamTorchOn: Boolean = false,
    val multiCamPhotoTriggerSeq: Long = 0L,
    val lightShowConfig: LightShowConfig = LightShowConfig(),
    val lightShowFullscreen: Boolean = false,
    val syncMusicState: SyncMusicPlaybackState = SyncMusicPlaybackState(),
    val syncMusicChunkProgress: Float = 0f,
    val watchPartyState: WatchPartyPlaybackState = WatchPartyPlaybackState(),
    val watchPartyReactions: List<WatchPartyReaction> = emptyList(),
    val videoWallState: VideoWallPlaybackState = VideoWallPlaybackState(),
    val videoWallCacheProgress: Float? = null,
    val videoWallCachedFilePath: String? = null,
    val videoWallFlashUntilMs: Long = 0L,
    val cctvFeeds: Map<String, CctvCameraFeed> = emptyMap(),
    val cctvFrames: Map<String, Bitmap> = emptyMap(),
    val cctvStealthHostId: String? = null,
    val cctvStealthHostName: String = "Host",
    val cctvStealthQuality: String = "grid",
    val cctvStealthFacing: String = "environment",
    val cctvStealthTorchOn: Boolean = false,
    val activeCall: ActiveCall? = null,
    val incomingCall: IncomingCallInvite? = null,
    val remoteCallBitmap: Bitmap? = null,
    val remoteScreenBitmap: Bitmap? = null,
    val groupCallRooms: Map<String, GroupCallRoomSnapshot> = emptyMap(),
    val activeGroupCallId: String? = null,
    val groupCallMinimized: Boolean = false,
    val groupCallMuted: Boolean = false,
    val groupCallVideoEnabled: Boolean = true,
    val groupCallCameraFacing: String = "front",
    val groupCallScreenSharing: Boolean = false,
    val groupCallFrames: Map<String, Bitmap> = emptyMap(),
    val walkieFloorByGroup: Map<String, WalkieFloorState> = emptyMap(),
    val walkieIsTransmitting: Boolean = false,
    val playingVoiceId: String? = null,
    val playingVoiceProgress: Float = 0f,
    val isRecordingVoice: Boolean = false,
    val downloadFolderLabel: String = "Downloads/Letter",
    val downloadTreeUri: String? = null,
    val searchQuery: String = "",
    val modals: ActiveModalState = ActiveModalState(),
    val toastMessage: String? = null
)

class MainViewModel(application: Application) : AndroidViewModel(application) {
    val prefs = PreferencesStore(application)
    val db = AppDatabase.getInstance(application)
    val repo = ChatRepository(db)
    val bridge = LocalNetworkBridge(application)
    val ws = RealtimeClient()
    val voiceRecorder = VoiceNoteRecorder(application)
    val voicePlayer = VoiceNoteAudioPlayer(application)
    val callAudioEngine = DuplexPcmAudioEngine()
    val walkieAudioEngine = DuplexPcmAudioEngine()
    val cctvAudioEngine = DuplexPcmAudioEngine()
    val fileEngine = ChunkedFileTransferEngine(application)

    internal val _ui = MutableStateFlow(AppUiState())
    val ui: StateFlow<AppUiState> = _ui.asStateFlow()

    internal val musicChunksBuffer = mutableMapOf<Int, String>()
    internal var musicAssembledFile: File? = null
    internal var localVideoSendThrottleMs = 0L
    internal var cctvVideoSendThrottleMs = 0L
    internal var groupVideoSendThrottleMs = 0L
    internal var toastJob: Job? = null
    internal var videoWallCacheJob: Job? = null

    init {
        val initialProfile = prefs.loadUserProfile()
        val isDark = prefs.isDarkMode()
        val muted = prefs.loadMutedPeerIds()
        val nicknames = prefs.loadPeerNicknames()
        val lastHost = prefs.loadLastScannedHostUrl()
        val roleHint = bridge.detectRoleHint()

        _ui.update {
            it.copy(
                isDark = isDark,
                profile = initialProfile,
                mutedPeerIds = muted,
                peerNicknames = nicknames,
                lastScannedHostUrl = lastHost,
                networkRoleHint = roleHint,
                downloadFolderLabel = prefs.getDownloadFolderLabel(),
                downloadTreeUri = prefs.getDownloadTreeUri()
            )
        }

        viewModelScope.launch(Dispatchers.IO) {
            repo.purgeExpired()
            val dms = repo.loadDirectMessagesMap()
            val storedGroups = repo.loadGroups()
            val gms = repo.loadGroupMessagesMap()
            val knownPeers = repo.loadKnownPeers().map { p -> p.copy(online = false, lastSeen = "Offline") }
            val defaultGroup = GroupRoom(
                id = "group-broadcast",
                name = "Hangout",
                description = "Everyone on this local Wi-Fi network",
                accentColor = "#0D7A72",
                createdBy = "system",
                createdAt = 0L,
                pinned = true
            )
            val baseGroups = if (storedGroups.any { it.id == "group-broadcast" }) storedGroups else listOf(defaultGroup) + storedGroups
            _ui.update { state ->
                val mergedDms = dms.toMutableMap()
                state.directMessages.forEach { (tid, liveList) ->
                    val existing = mergedDms[tid].orEmpty()
                    val byId = LinkedHashMap<String, DirectMessage>()
                    existing.forEach { byId[it.id] = it }
                    liveList.forEach { byId[it.id] = it }
                    mergedDms[tid] = byId.values.sortedBy { it.createdAt }
                }
                val mergedGms = gms.toMutableMap()
                state.groupMessages.forEach { (gid, liveList) ->
                    val existing = mergedGms[gid].orEmpty()
                    val byId = LinkedHashMap<String, GroupMessage>()
                    existing.forEach { byId[it.id] = it }
                    liveList.forEach { byId[it.id] = it }
                    mergedGms[gid] = byId.values.sortedBy { it.createdAt }
                }
                val mergedGroups = (baseGroups + state.groups).distinctBy { it.id }
                val mergedPeers = (state.peers + knownPeers).distinctBy { it.id }
                state.copy(
                    directMessages = mergedDms,
                    groups = mergedGroups,
                    groupMessages = mergedGms,
                    peers = mergedPeers
                )
            }
        }

        observeRealtimeEvents()
        viewModelScope.launch {
            ws.connected.collect { conn ->
                _ui.update { it.copy(wsConnected = conn) }
            }
        }
        viewModelScope.launch {
            ws.rttMs.collect { rtt ->
                _ui.update { it.copy(rttMs = rtt) }
            }
        }
    }

    fun finishSplash() {
        _ui.update { it.copy(screen = AppScreen.ROLE_SELECTION) }
    }

    fun showToast(msg: String) {
        toastJob?.cancel()
        _ui.update { it.copy(toastMessage = msg) }
        toastJob = viewModelScope.launch {
            delay(2800)
            _ui.update { it.copy(toastMessage = null) }
        }
    }

    fun clearToast() {
        _ui.update { it.copy(toastMessage = null) }
    }

    fun refreshNetworkRoleHint() {
        _ui.update { it.copy(networkRoleHint = bridge.detectRoleHint()) }
    }

    fun toggleTheme() {
        val next = !_ui.value.isDark
        prefs.setDarkMode(next)
        _ui.update { it.copy(isDark = next) }
    }

    fun selectHostRole() {
        _ui.update {
            it.copy(
                role = DeviceRole.HOST,
                screen = AppScreen.MAIN,
                activeTab = NavTab.CHATS,
                connectError = null
            )
        }
        startHostServerAndConnect()
    }

    fun selectUserRole() {
        _ui.update {
            it.copy(
                role = DeviceRole.USER,
                screen = AppScreen.QR_SCANNER,
                connectError = null
            )
        }
    }

    fun backToRoleSelection() {
        ws.disconnect()
        if (_ui.value.role == DeviceRole.HOST) {
            bridge.stopHostServer()
        } else {
            bridge.stopUserTunnel()
        }
        callAudioEngine.stopAll(getApplication())
        walkieAudioEngine.stopAll(getApplication())
        cctvAudioEngine.stopAll(getApplication())
        bridge.setTorchEnabled(false)
        _ui.update {
            it.copy(
                screen = AppScreen.ROLE_SELECTION,
                role = null,
                serverRunning = false,
                isHostVerified = false,
                selectedPeerId = null,
                selectedGroupId = null,
                activeFeature = FeatureDestination.NONE,
                activeCanvasRoom = null,
                activeCall = null,
                incomingCall = null,
                activeGroupCallId = null,
                cctvStealthHostId = null,
                connectError = null
            )
        }
    }

    fun startHostServerAndConnect() {
        viewModelScope.launch {
            val status = bridge.startHostServer()
            val netInfo = bridge.refreshHostNetworkInfo()
            _ui.update {
                it.copy(
                    serverRunning = status.running,
                    networkInfo = netInfo,
                    localHttpBaseUrl = status.localHttpUrl,
                    localMediaBaseUrl = status.localHttpUrl,
                    connectError = status.error
                )
            }
            if (status.running) {
                ws.connect(status.localWsUrl)
            } else if (!status.error.isNullOrBlank()) {
                showToast(status.error)
            }
        }
    }

    fun toggleHostServer(enable: Boolean) {
        if (enable) {
            startHostServerAndConnect()
        } else {
            ws.disconnect()
            bridge.stopHostServer()
            _ui.update { it.copy(serverRunning = false, wsConnected = false, isHostVerified = false) }
        }
    }

    fun refreshHostIp() {
        val netInfo = bridge.refreshHostNetworkInfo()
        _ui.update { it.copy(networkInfo = netInfo) }
        ws.emit("host:refresh_ip")
        showToast("Refreshed IP: ${netInfo.ip}")
    }

    fun connectToHostUrl(rawUrl: String) {
        if (_ui.value.isConnectingTunnel) return
        val normalized = bridge.normalizeTargetUrl(rawUrl)
        _ui.update { it.copy(isConnectingTunnel = true, connectError = null) }
        viewModelScope.launch {
            bridge.bindToWifi()
            val tunnel = bridge.connectUserTunnel(normalized)
            if (tunnel.connected && tunnel.localWsUrl.isNotBlank()) {
                prefs.saveLastScannedHostUrl(normalized)
                _ui.update {
                    it.copy(
                        isConnectingTunnel = false,
                        lastScannedHostUrl = normalized,
                        localHttpBaseUrl = tunnel.localHttpUrl.ifBlank { "http://127.0.0.1:8080" },
                        localMediaBaseUrl = tunnel.localMediaHttpUrl.ifBlank { tunnel.localHttpUrl },
                        networkInfo = it.networkInfo.copy(
                            ip = tunnel.hostIp.ifBlank { it.networkInfo.ip },
                            hostIp = tunnel.hostIp,
                            port = if (tunnel.hostPort > 0) tunnel.hostPort else it.networkInfo.port,
                            url = normalized
                        ),
                        screen = AppScreen.MAIN,
                        activeTab = NavTab.CHATS,
                        connectError = null
                    )
                }
                ws.connect(tunnel.localWsUrl)
            } else {
                _ui.update {
                    it.copy(
                        isConnectingTunnel = false,
                        connectError = tunnel.error ?: "Unable to connect to Host at $normalized"
                    )
                }
            }
        }
    }

    fun openQrScanner() {
        _ui.update { it.copy(screen = AppScreen.QR_SCANNER, connectError = null) }
    }

    fun closeQrScannerToMainIfConnected() {
        if (_ui.value.role == DeviceRole.USER && _ui.value.wsConnected) {
            _ui.update { it.copy(screen = AppScreen.MAIN) }
        } else {
            backToRoleSelection()
        }
    }

    private fun registerSelfOnSocket() {
        val p = _ui.value.profile
        val requestedRole = if (_ui.value.role == DeviceRole.HOST) "host" else "user"
        val payload = JSONObject()
            .put("deviceId", p.deviceId)
            .put("name", p.nickname)
            .put("accentColor", p.avatarColor)
            .put("deviceType", p.deviceType)
            .put("deviceModel", p.deviceModel)
            .put("requestedRole", requestedRole)
        p.avatarUrl?.let { payload.put("avatarUrl", it) }
        ws.emit("peer:register", payload)
    }

    private fun hydrateHostIfNeeded() {
        if (_ui.value.role != DeviceRole.HOST) return
        val groupsArr = JSONArray(_ui.value.groups.filter { it.id != "group-broadcast" }.map { JsonParsers.groupToJson(it) })
        ws.emit("host:hydrate_state", JSONObject().put("groups", groupsArr))
    }

    private fun flushOutbox() {
        viewModelScope.launch(Dispatchers.IO) {
            val pending = repo.loadOutbox()
            for (item in pending) {
                val obj = runCatching { JSONObject(item.payloadJson) }.getOrNull()
                if (obj != null) {
                    val event = obj.optString("_event", if (item.kind == "group") "group:send_text" else "chat:send")
                    ws.emit(event, obj)
                }
                repo.removeOutbox(item.id)
            }
        }
    }

    private fun observeRealtimeEvents() {
        viewModelScope.launch {
            ws.events.collect { (event, data) ->
                when (event) {
                    "connect" -> {
                        registerSelfOnSocket()
                        ws.emit("lightshow:sync_request")
                        ws.emit("music:sync_request")
                        ws.emit("watch:sync_request")
                        ws.emit("videowall:sync_request")
                        ws.emit("multicam:sync_request")
                        ws.emit("gcall:sync_request")
                    }
                    "disconnect" -> {
                        _ui.update { state ->
                            state.copy(peers = state.peers.map { it.copy(online = false, lastSeen = "Offline") })
                        }
                    }
                    "peer:reregister_required" -> registerSelfOnSocket()
                    "host:info" -> _ui.update { it.copy(networkInfo = JsonParsers.parseNetworkInfo(data)) }
                    "host:role" -> _ui.update { it.copy(isHostVerified = data.optBoolean("isHost", false)) }
                    "state:sync" -> handleStateSync(data)
                    "peers:updated" -> handlePeersUpdated(data)
                    "chat:typing" -> {
                        val pid = data.optString("fromPeerId", "")
                        val typing = data.optBoolean("isTyping", false)
                        if (pid.isNotBlank()) _ui.update { it.copy(typingPeers = it.typingPeers + (pid to typing)) }
                    }
                    "chat:message", "chat:ptt_receive" -> handleIncomingDirectMessage(JsonParsers.parseDirectMessage(data))
                    "chat:read_receipt" -> handleReadReceipt(data)
                    "chat:reaction_updated" -> handleDirectReactionUpdated(data)
                    "chat:message_deleted" -> handleDirectMessageDeleted(data)
                    "chat:message_pinned" -> handleDirectMessagePinned(data)
                    "chat:thread_deleted" -> handleDirectThreadDeleted(data)
                    "group:created", "group:updated" -> handleGroupUpsert(data)
                    "group:left" -> handleGroupLeft(data)
                    "group:message", "group:ptt_receive" -> handleIncomingGroupMessage(JsonParsers.parseGroupMessage(data))
                    "group:reaction_updated" -> handleGroupReactionUpdated(data)
                    "group:message_deleted" -> handleGroupMessageDeleted(data)
                    "group:message_pinned" -> handleGroupMessagePinned(data)
                    "group:wt_state" -> handleWalkieFloorState(data)
                    "group:wt_chunk" -> handleWalkieChunk(data)
                    "canvas:history" -> handleCanvasHistory(data)
                    "canvas:draw" -> handleCanvasDraw(data)
                    "canvas:clear" -> handleCanvasClear(data)
                    "file:offered" -> handleFileOffered(data)
                    "file:chunk" -> handleFileChunk(data)
                    "file:control" -> handleFileControl(data)
                    else -> handleFeatureAndCallEvent(event, data)
                }
            }
        }
    }

    private fun handleStateSync(data: JSONObject) {
        val isHost = data.optBoolean("isHost", false)
        hydrateHostIfNeeded()
        flushOutbox()

        val peersArr = data.optJSONArray("peers")
        val myId = _ui.value.profile.deviceId
        val remotePeers = buildList {
            if (peersArr != null) {
                for (i in 0 until peersArr.length()) {
                    val p = JsonParsers.parsePeer(peersArr.optJSONObject(i) ?: continue)
                    if (p.id.isNotBlank() && p.id != myId) add(p)
                }
            }
        }

        val groupsArr = data.optJSONArray("groups")
        val syncedGroups = buildList {
            if (groupsArr != null) {
                for (i in 0 until groupsArr.length()) {
                    add(JsonParsers.parseGroup(groupsArr.optJSONObject(i) ?: continue))
                }
            }
        }

        val dmObj = data.optJSONObject("directMessages")
        val syncedDms = mutableMapOf<String, MutableList<DirectMessage>>()
        if (dmObj != null) {
            val keys = dmObj.keys()
            while (keys.hasNext()) {
                val tid = keys.next()
                val arr = dmObj.optJSONArray(tid) ?: continue
                val list = mutableListOf<DirectMessage>()
                for (i in 0 until arr.length()) {
                    list.add(JsonParsers.parseDirectMessage(arr.optJSONObject(i) ?: continue))
                }
                syncedDms[tid] = list
            }
        }

        val gmObj = data.optJSONObject("groupMessages")
        val syncedGms = mutableMapOf<String, MutableList<GroupMessage>>()
        if (gmObj != null) {
            val keys = gmObj.keys()
            while (keys.hasNext()) {
                val gid = keys.next()
                val arr = gmObj.optJSONArray(gid) ?: continue
                val list = mutableListOf<GroupMessage>()
                for (i in 0 until arr.length()) {
                    list.add(JsonParsers.parseGroupMessage(arr.optJSONObject(i) ?: continue))
                }
                syncedGms[gid] = list
            }
        }

        viewModelScope.launch(Dispatchers.IO) {
            repo.saveKnownPeers(remotePeers)
            repo.saveGroupsBulk(syncedGroups)
            repo.saveDirectMessagesBulk(syncedDms.values.flatten())
            repo.saveGroupMessagesBulk(syncedGms.values.flatten())
        }

        _ui.update { state ->
            val mergedDms = state.directMessages.toMutableMap()
            syncedDms.forEach { (tid, incoming) ->
                val existing = mergedDms[tid].orEmpty().associateBy { it.id }.toMutableMap()
                incoming.forEach { existing[it.id] = it }
                mergedDms[tid] = existing.values.sortedBy { it.createdAt }
            }
            val mergedGms = state.groupMessages.toMutableMap()
            syncedGms.forEach { (gid, incoming) ->
                val existing = mergedGms[gid].orEmpty().associateBy { it.id }.toMutableMap()
                incoming.forEach { existing[it.id] = it }
                mergedGms[gid] = existing.values.sortedBy { it.createdAt }
            }
            val mergedGroups = (syncedGroups + state.groups).distinctBy { it.id }
                .sortedWith(compareByDescending<GroupRoom> { it.pinned }.thenBy { it.createdAt })

            state.copy(
                isHostVerified = isHost,
                peers = mergePeers(state.peers, remotePeers),
                groups = mergedGroups,
                directMessages = mergedDms,
                groupMessages = mergedGms
            )
        }
    }

    private fun handlePeersUpdated(data: JSONObject) {
        val arr = data.optJSONArray("peers") ?: return
        val myId = _ui.value.profile.deviceId
        val incoming = buildList {
            for (i in 0 until arr.length()) {
                val p = JsonParsers.parsePeer(arr.optJSONObject(i) ?: continue)
                if (p.id.isNotBlank() && p.id != myId) add(p)
            }
        }
        viewModelScope.launch(Dispatchers.IO) { repo.saveKnownPeers(incoming) }
        _ui.update { state -> state.copy(peers = mergePeers(state.peers, incoming)) }
    }

    private fun mergePeers(existing: List<Peer>, incoming: List<Peer>): List<Peer> {
        val map = existing.associateBy { it.id }.toMutableMap()
        incoming.forEach { p ->
            val old = map[p.id]
            map[p.id] = p.copy(muted = old?.muted ?: false)
        }
        return map.values.sortedWith(compareByDescending<Peer> { it.online }.thenBy { it.name })
    }

    private fun handleIncomingDirectMessage(msg: DirectMessage) {
        viewModelScope.launch(Dispatchers.IO) { repo.saveDirectMessage(msg) }
        _ui.update { state ->
            val list = state.directMessages[msg.threadId].orEmpty().toMutableList()
            val idx = list.indexOfFirst { it.id == msg.id }
            if (idx >= 0) list[idx] = msg else list.add(msg)
            val isViewing = state.selectedPeerId == msg.senderId || msg.senderId == state.profile.deviceId
            val nextUnread = if (!isViewing) {
                state.unreadPeerCounts + (msg.senderId to ((state.unreadPeerCounts[msg.senderId] ?: 0) + 1))
            } else state.unreadPeerCounts
            state.copy(
                directMessages = state.directMessages + (msg.threadId to list.sortedBy { it.createdAt }),
                unreadPeerCounts = nextUnread
            )
        }
    }

    private fun handleReadReceipt(data: JSONObject) {
        val tid = data.optString("threadId", "")
        val idsArr = data.optJSONArray("messageIds") ?: return
        val ids = (0 until idsArr.length()).map { idsArr.optString(it) }.toSet()
        _ui.update { state ->
            val updated = state.directMessages[tid]?.map { m ->
                if (m.id in ids) m.copy(status = "read") else m
            } ?: return@update state
            state.copy(directMessages = state.directMessages + (tid to updated))
        }
    }

    private fun handleDirectReactionUpdated(data: JSONObject) {
        val tid = data.optString("threadId", "")
        val msgId = data.optString("messageId", "")
        val reactions = JsonParsers.parseReactions(data.optJSONObject("reactions"))
        _ui.update { state ->
            val updated = state.directMessages[tid]?.map { m ->
                if (m.id == msgId) m.copy(reactions = reactions) else m
            } ?: return@update state
            updated.find { it.id == msgId }?.let { msg -> viewModelScope.launch(Dispatchers.IO) { repo.saveDirectMessage(msg) } }
            state.copy(directMessages = state.directMessages + (tid to updated))
        }
    }

    private fun handleDirectMessageDeleted(data: JSONObject) {
        val tid = data.optString("threadId", "")
        val msgId = data.optString("messageId", "")
        viewModelScope.launch(Dispatchers.IO) { repo.deleteDirectMessage(msgId) }
        _ui.update { state ->
            val list = state.directMessages[tid].orEmpty().filterNot { it.id == msgId }
            state.copy(directMessages = state.directMessages + (tid to list))
        }
    }

    private fun handleDirectMessagePinned(data: JSONObject) {
        val tid = data.optString("threadId", "")
        val msgId = data.optString("messageId", "")
        val pinned = data.optBoolean("pinned", false)
        _ui.update { state ->
            val updated = state.directMessages[tid]?.map { m ->
                m.copy(pinned = (m.id == msgId) && pinned)
            } ?: return@update state
            state.copy(directMessages = state.directMessages + (tid to updated))
        }
    }

    private fun handleDirectThreadDeleted(data: JSONObject) {
        val tid = data.optString("threadId", "")
        viewModelScope.launch(Dispatchers.IO) { repo.deleteDirectThread(tid) }
        _ui.update { state -> state.copy(directMessages = state.directMessages - tid) }
    }

    private fun handleGroupUpsert(data: JSONObject) {
        val gObj = data.optJSONObject("group") ?: data
        val group = JsonParsers.parseGroup(gObj)
        viewModelScope.launch(Dispatchers.IO) { repo.saveGroup(group) }
        _ui.update { state ->
            val others = state.groups.filterNot { it.id == group.id }
            val sorted = (others + group).sortedWith(compareByDescending<GroupRoom> { it.pinned }.thenBy { it.createdAt })
            state.copy(groups = sorted)
        }
    }

    private fun handleGroupLeft(data: JSONObject) {
        val gid = data.optString("groupId", "")
        viewModelScope.launch(Dispatchers.IO) { repo.deleteGroup(gid) }
        _ui.update { state ->
            state.copy(
                groups = state.groups.filterNot { it.id == gid },
                groupMessages = state.groupMessages - gid,
                selectedGroupId = if (state.selectedGroupId == gid) null else state.selectedGroupId
            )
        }
    }

    private fun handleIncomingGroupMessage(msg: GroupMessage) {
        viewModelScope.launch(Dispatchers.IO) { repo.saveGroupMessage(msg) }
        _ui.update { state ->
            val list = state.groupMessages[msg.groupId].orEmpty().toMutableList()
            val idx = list.indexOfFirst { it.id == msg.id }
            if (idx >= 0) list[idx] = msg else list.add(msg)
            val isViewing = state.selectedGroupId == msg.groupId || msg.senderId == state.profile.deviceId
            val nextUnread = if (!isViewing) {
                state.unreadGroupCounts + (msg.groupId to ((state.unreadGroupCounts[msg.groupId] ?: 0) + 1))
            } else state.unreadGroupCounts
            state.copy(
                groupMessages = state.groupMessages + (msg.groupId to list.sortedBy { it.createdAt }),
                unreadGroupCounts = nextUnread
            )
        }
    }

    private fun handleGroupReactionUpdated(data: JSONObject) {
        val gid = data.optString("groupId", "")
        val msgId = data.optString("messageId", "")
        val reactions = JsonParsers.parseReactions(data.optJSONObject("reactions"))
        _ui.update { state ->
            val updated = state.groupMessages[gid]?.map { m ->
                if (m.id == msgId) m.copy(reactions = reactions) else m
            } ?: return@update state
            updated.find { it.id == msgId }?.let { msg -> viewModelScope.launch(Dispatchers.IO) { repo.saveGroupMessage(msg) } }
            state.copy(groupMessages = state.groupMessages + (gid to updated))
        }
    }

    private fun handleGroupMessageDeleted(data: JSONObject) {
        val gid = data.optString("groupId", "")
        val msgId = data.optString("messageId", "")
        viewModelScope.launch(Dispatchers.IO) { repo.deleteGroupMessage(msgId) }
        _ui.update { state ->
            val list = state.groupMessages[gid].orEmpty().filterNot { it.id == msgId }
            state.copy(groupMessages = state.groupMessages + (gid to list))
        }
    }

    private fun handleGroupMessagePinned(data: JSONObject) {
        val gid = data.optString("groupId", "")
        val msgId = data.optString("messageId", "")
        val pinned = data.optBoolean("pinned", false)
        _ui.update { state ->
            val updated = state.groupMessages[gid]?.map { m ->
                m.copy(pinned = (m.id == msgId) && pinned)
            } ?: return@update state
            state.copy(groupMessages = state.groupMessages + (gid to updated))
        }
    }

    private fun handleWalkieFloorState(data: JSONObject) {
        val gid = data.optString("groupId", "")
        val speakerId = data.optString("activeSpeakerId", "").takeIf { it.isNotBlank() && it != "null" }
        val speakerName = data.optString("activeSpeakerName", "").takeIf { it.isNotBlank() && it != "null" }
        if (gid.isBlank()) return
        _ui.update { state ->
            state.copy(walkieFloorByGroup = state.walkieFloorByGroup + (gid to WalkieFloorState(speakerId, speakerName, gid)))
        }
    }

    private fun handleWalkieChunk(data: JSONObject) {
        val pcm = data.optString("pcmBase64", "")
        if (pcm.isNotBlank()) {
            walkieAudioEngine.playPcmBase64(pcm, speakerOn = true, context = getApplication())
        }
    }

    private fun handleCanvasHistory(data: JSONObject) {
        val room = data.optString("room", "")
        val arr = data.optJSONArray("strokes") ?: return
        val strokes = (0 until arr.length()).mapNotNull { JsonParsers.parseCanvasStroke(arr.optJSONObject(it) ?: return@mapNotNull null) }
        _ui.update { it.copy(canvasStrokes = it.canvasStrokes + (room to strokes)) }
    }

    private fun handleCanvasDraw(data: JSONObject) {
        val stroke = JsonParsers.parseCanvasStroke(data) ?: return
        _ui.update { state ->
            val current = state.canvasStrokes[stroke.room].orEmpty() + stroke
            state.copy(canvasStrokes = state.canvasStrokes + (stroke.room to current))
        }
    }

    private fun handleCanvasClear(data: JSONObject) {
        val room = data.optString("room", "")
        _ui.update { it.copy(canvasStrokes = it.canvasStrokes + (room to emptyList())) }
    }

    private fun handleFileOffered(data: JSONObject) {
        val scope = data.optString("scope", "dm")
        val meta = JsonParsers.parseFileTransfer(data.optJSONObject("meta"))
        if (scope == "group") {
            data.optJSONObject("groupMessage")?.let { handleIncomingGroupMessage(JsonParsers.parseGroupMessage(it)) }
        } else {
            data.optJSONObject("message")?.let { handleIncomingDirectMessage(JsonParsers.parseDirectMessage(it)) }
        }
        if (meta != null && meta.senderDeviceId != _ui.value.profile.deviceId) {
            val dlPath = meta.downloadUrl
            if (meta.relayMode == "http" && !dlPath.isNullOrBlank()) {
                val fullUrl = if (dlPath.startsWith("http")) dlPath else "${_ui.value.localHttpBaseUrl}$dlPath"
                viewModelScope.launch {
                    val destFile = fileEngine.downloadFromHostedHttp(
                        transferId = meta.id,
                        downloadUrl = fullUrl,
                        filename = meta.name,
                        totalSizeBytes = meta.sizeBytes,
                        onProgress = { bytesReceived, speed ->
                            val mb = bytesReceived / (1024.0 * 1024.0)
                            val chunkCount = (bytesReceived / com.offlineconnect.hub.engines.ChunkedFileTransferEngine.CHUNK_SIZE.toLong())
                                .toInt()
                                .coerceIn(1, meta.totalChunks.coerceAtLeast(1))
                            val st = if (meta.sizeBytes > 0L && bytesReceived >= meta.sizeBytes) "completed" else "transferring"
                            updateFileTransferProgress(meta.id, chunkCount, meta.totalChunks, mb, speed, st)
                        }
                    )
                    if (destFile != null) {
                        updateFileTransferProgress(
                            meta.id,
                            meta.totalChunks,
                            meta.totalChunks,
                            meta.sizeBytes / (1024.0 * 1024.0),
                            0.0,
                            "completed",
                            destFile.absolutePath
                        )
                    } else {
                        updateFileTransferStatus(meta.id, "error")
                    }
                }
            } else {
                fileEngine.prepareIncoming(meta)
            }
        }
    }

    private fun handleFileChunk(data: JSONObject) {
        val tid = data.optString("transferId", "")
        val chunkIdx = data.optInt("chunkIndex", 0)
        val b64 = data.optString("dataBase64", "")
        val totalChunks = data.optInt("totalChunks", 1)
        val transferredMB = data.optDouble("transferredMB", 0.0)
        val speed = data.optDouble("speedMBps", 0.0)
        val status = data.optString("status", "transferring")

        val existingSize = findTransferSizeBytes(tid)
        val assembled = fileEngine.writeIncomingChunk(tid, chunkIdx, b64, existingSize)
        if (assembled == null || assembled.emitUi || status == "completed") {
            updateFileTransferProgress(
                tid,
                assembled?.receivedChunks ?: (chunkIdx + 1),
                totalChunks,
                transferredMB,
                assembled?.speedMBps ?: speed,
                if (assembled?.completedFile != null) "completed" else status,
                assembled?.completedFile?.absolutePath
            )
        }
    }

    private fun handleFileControl(data: JSONObject) {
        val tid = data.optString("transferId", "")
        val status = data.optString("status", "paused")
        if (status == "paused") fileEngine.pauseOutgoing(tid) else fileEngine.resumeOutgoing(tid)
        updateFileTransferStatus(tid, status)
    }

    private fun findTransferSizeBytes(tid: String): Long {
        _ui.value.directMessages.values.forEach { list ->
            for (m in list) if (m.fileTransfer?.id == tid) return m.fileTransfer.sizeBytes
        }
        _ui.value.groupMessages.values.forEach { list ->
            for (m in list) if (m.fileTransfer?.id == tid) return m.fileTransfer.sizeBytes
        }
        return 0L
    }

    internal fun updateFileTransferProgress(
        tid: String,
        receivedChunks: Int,
        totalChunks: Int,
        transferredMB: Double,
        speedMBps: Double,
        status: String,
        localFilePath: String? = null
    ) {
        _ui.update { state ->
            var dmChanged = false
            var nextDms = state.directMessages
            for ((threadId, list) in state.directMessages) {
                val idx = list.indexOfFirst { it.fileTransfer?.id == tid }
                if (idx >= 0) {
                    val m = list[idx]
                    val ft = m.fileTransfer!!
                    val updatedList = list.toMutableList()
                    updatedList[idx] = m.copy(
                        fileTransfer = ft.copy(
                            receivedChunks = receivedChunks,
                            totalChunks = totalChunks.coerceAtLeast(1),
                            transferredMB = transferredMB,
                            speedMBps = speedMBps,
                            status = status,
                            localFilePath = localFilePath ?: ft.localFilePath
                        )
                    )
                    nextDms = state.directMessages + (threadId to updatedList)
                    dmChanged = true
                    break
                }
            }

            var gmChanged = false
            var nextGms = state.groupMessages
            for ((groupId, list) in state.groupMessages) {
                val idx = list.indexOfFirst { it.fileTransfer?.id == tid }
                if (idx >= 0) {
                    val m = list[idx]
                    val ft = m.fileTransfer!!
                    val updatedList = list.toMutableList()
                    updatedList[idx] = m.copy(
                        fileTransfer = ft.copy(
                            receivedChunks = receivedChunks,
                            totalChunks = totalChunks.coerceAtLeast(1),
                            transferredMB = transferredMB,
                            speedMBps = speedMBps,
                            status = status,
                            localFilePath = localFilePath ?: ft.localFilePath
                        )
                    )
                    nextGms = state.groupMessages + (groupId to updatedList)
                    gmChanged = true
                    break
                }
            }

            if (!dmChanged && !gmChanged) state
            else state.copy(directMessages = nextDms, groupMessages = nextGms)
        }
    }

    private fun updateFileTransferStatus(tid: String, status: String) {
        _ui.update { state ->
            var nextDms = state.directMessages
            for ((threadId, list) in state.directMessages) {
                val idx = list.indexOfFirst { it.fileTransfer?.id == tid }
                if (idx >= 0) {
                    val m = list[idx]
                    val updatedList = list.toMutableList()
                    updatedList[idx] = m.copy(fileTransfer = m.fileTransfer!!.copy(status = status))
                    nextDms = state.directMessages + (threadId to updatedList)
                    break
                }
            }
            var nextGms = state.groupMessages
            for ((groupId, list) in state.groupMessages) {
                val idx = list.indexOfFirst { it.fileTransfer?.id == tid }
                if (idx >= 0) {
                    val m = list[idx]
                    val updatedList = list.toMutableList()
                    updatedList[idx] = m.copy(fileTransfer = m.fileTransfer!!.copy(status = status))
                    nextGms = state.groupMessages + (groupId to updatedList)
                    break
                }
            }
            state.copy(directMessages = nextDms, groupMessages = nextGms)
        }
    }

    // --- Navigation & Chat Actions ---
    fun setActiveTab(tab: NavTab) {
        _ui.update { it.copy(activeTab = tab, activeFeature = FeatureDestination.NONE) }
    }

    fun openFeature(dest: FeatureDestination) {
        if (dest == FeatureDestination.VIDEO_WALL) {
            openVideoWallFeature()
            return
        }
        _ui.update { it.copy(activeFeature = dest, selectedPeerId = null, selectedGroupId = null) }
    }

    fun closeFeature() {
        if (_ui.value.activeFeature == FeatureDestination.VIDEO_WALL) {
            leaveVideoWallFeature()
        }
        _ui.update { it.copy(activeFeature = FeatureDestination.NONE, lightShowFullscreen = false) }
    }

    fun openPeerChat(peerId: String) {
        val myId = _ui.value.profile.deviceId
        val tid = ChatRepository.makeDirectThreadId(myId, peerId)
        _ui.update {
            it.copy(
                selectedPeerId = peerId,
                selectedGroupId = null,
                unreadPeerCounts = it.unreadPeerCounts - peerId
            )
        }
        if (_ui.value.profile.readReceiptsEnabled) {
            ws.emit("chat:mark_read", JSONObject().put("threadId", tid))
        }
    }

    fun openGroupChat(groupId: String) {
        _ui.update {
            it.copy(
                selectedGroupId = groupId,
                selectedPeerId = null,
                unreadGroupCounts = it.unreadGroupCounts - groupId
            )
        }
    }

    fun closeConversation() {
        _ui.update { it.copy(selectedPeerId = null, selectedGroupId = null) }
    }

    fun setSearchQuery(q: String) {
        _ui.update { it.copy(searchQuery = q) }
    }

    fun sendDirectText(peerId: String, text: String, replyTo: ReplySnippet? = null, forwarded: Boolean = false) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val me = _ui.value.profile
        val tid = ChatRepository.makeDirectThreadId(me.deviceId, peerId)
        val msgId = "dm-${UUID.randomUUID().toString().take(10)}"
        val payload = JSONObject()
            .put("id", msgId)
            .put("targetPeerId", peerId)
            .put("text", clean)
            .put("forwarded", forwarded)
        JsonParsers.replyToJson(replyTo)?.let { payload.put("replyTo", it) }

        if (_ui.value.wsConnected) {
            ws.emit("chat:send", payload)
        } else {
            val localMsg = DirectMessage(
                id = msgId,
                threadId = tid,
                senderId = me.deviceId,
                senderName = me.nickname,
                text = clean,
                replyTo = replyTo,
                forwarded = forwarded,
                timestamp = formatClockNow(),
                status = "queued"
            )
            handleIncomingDirectMessage(localMsg)
            viewModelScope.launch(Dispatchers.IO) {
                repo.enqueueOutbox(OutboxRecord(msgId, "dm", peerId, payload.put("_event", "chat:send").toString()))
            }
        }
    }

    fun sendDirectImageUri(peerId: String, uri: Uri, caption: String = "", replyTo: ReplySnippet? = null) {
        viewModelScope.launch {
            val dataUrl = bridge.compressImageUriToDataUrl(uri) ?: return@launch
            val meta = bridge.readPickedFileMeta(uri)
            val payload = JSONObject()
                .put("id", "dmimg-${UUID.randomUUID().toString().take(10)}")
                .put("targetPeerId", peerId)
                .put("imageDataUrl", dataUrl)
                .put("imageName", meta.name)
                .put("caption", caption.trim())
            JsonParsers.replyToJson(replyTo)?.let { payload.put("replyTo", it) }
            ws.emit("chat:send_image", payload)
        }
    }

    fun sendDirectImageDataUrl(peerId: String, dataUrl: String, imageName: String = "photo.jpg", forwarded: Boolean = false) {
        val payload = JSONObject()
            .put("id", "dmimg-${UUID.randomUUID().toString().take(10)}")
            .put("targetPeerId", peerId)
            .put("imageDataUrl", dataUrl)
            .put("imageName", imageName)
            .put("forwarded", forwarded)
        ws.emit("chat:send_image", payload)
    }

    fun sendGroupText(groupId: String, text: String, replyTo: ReplySnippet? = null, forwarded: Boolean = false) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val me = _ui.value.profile
        val msgId = "gm-${UUID.randomUUID().toString().take(10)}"
        val payload = JSONObject()
            .put("id", msgId)
            .put("groupId", groupId)
            .put("text", clean)
            .put("forwarded", forwarded)
        JsonParsers.replyToJson(replyTo)?.let { payload.put("replyTo", it) }

        if (_ui.value.wsConnected) {
            ws.emit("group:send_text", payload)
        } else {
            val localMsg = GroupMessage(
                id = msgId,
                groupId = groupId,
                senderId = me.deviceId,
                senderName = me.nickname,
                senderColor = me.avatarColor,
                text = clean,
                replyTo = replyTo,
                forwarded = forwarded,
                timestamp = formatClockNow()
            )
            handleIncomingGroupMessage(localMsg)
            viewModelScope.launch(Dispatchers.IO) {
                repo.enqueueOutbox(OutboxRecord(msgId, "group", groupId, payload.put("_event", "group:send_text").toString()))
            }
        }
    }

    fun sendGroupImageUri(groupId: String, uri: Uri, caption: String = "", replyTo: ReplySnippet? = null) {
        viewModelScope.launch {
            val dataUrl = bridge.compressImageUriToDataUrl(uri) ?: return@launch
            val meta = bridge.readPickedFileMeta(uri)
            val payload = JSONObject()
                .put("id", "gmimg-${UUID.randomUUID().toString().take(10)}")
                .put("groupId", groupId)
                .put("imageDataUrl", dataUrl)
                .put("imageName", meta.name)
                .put("caption", caption.trim())
            JsonParsers.replyToJson(replyTo)?.let { payload.put("replyTo", it) }
            ws.emit("group:send_image", payload)
        }
    }

    fun sendGroupImageDataUrl(groupId: String, dataUrl: String, imageName: String = "photo.jpg", forwarded: Boolean = false) {
        val payload = JSONObject()
            .put("id", "gmimg-${UUID.randomUUID().toString().take(10)}")
            .put("groupId", groupId)
            .put("imageDataUrl", dataUrl)
            .put("imageName", imageName)
            .put("forwarded", forwarded)
        ws.emit("group:send_image", payload)
    }

    fun startVoiceNoteRecording() {
        if (voiceRecorder.startRecording()) {
            _ui.update { it.copy(isRecordingVoice = true) }
        } else {
            showToast("Microphone unavailable")
        }
    }

    fun cancelVoiceNoteRecording() {
        voiceRecorder.cancelRecording()
        _ui.update { it.copy(isRecordingVoice = false) }
    }

    fun stopAndSendVoiceNote(targetPeerId: String?, targetGroupId: String?) {
        _ui.update { it.copy(isRecordingVoice = false) }
        viewModelScope.launch {
            val vn = voiceRecorder.stopAndBuildVoiceNote() ?: return@launch
            val b64 = vn.audioBase64 ?: return@launch
            val waveArr = JSONArray(vn.waveform)
            val payload = JSONObject()
                .put("id", vn.id)
                .put("audioBase64", b64)
                .put("mimeType", vn.mimeType)
                .put("durationSec", vn.durationSec.toDouble())
                .put("waveform", waveArr)
            if (!targetGroupId.isNullOrBlank()) {
                payload.put("groupId", targetGroupId)
                ws.emit("group:send_ptt", payload)
            } else if (!targetPeerId.isNullOrBlank()) {
                payload.put("targetPeerId", targetPeerId)
                ws.emit("chat:send_ptt", payload)
            }
        }
    }

    fun toggleVoicePlayback(voiceNote: VoiceNote) {
        voicePlayer.toggle(voiceNote) { id, progress ->
            _ui.update { it.copy(playingVoiceId = id, playingVoiceProgress = progress) }
        }
    }

    fun sendFileUri(uri: Uri, targetPeerId: String?, targetGroupId: String?) {
        viewModelScope.launch {
            val meta = bridge.readPickedFileMeta(uri)
            val transferId = "ft-${UUID.randomUUID().toString().take(10)}"
            val category = ChunkedFileTransferEngine.classifyCategory(meta.name, meta.mimeType)
            val totalChunks = fileEngine.computeTotalChunks(meta.sizeBytes)
            val useHttpBinaryFastPath = meta.sizeBytes >= ChunkedFileTransferEngine.HTTP_FAST_THRESHOLD_BYTES

            if (useHttpBinaryFastPath) {
                val downloadPath = if (_ui.value.role == DeviceRole.HOST) {
                    bridge.registerHostedFile(transferId, uri, meta.name, meta.mimeType, meta.sizeBytes)
                    "/api/files/download/$transferId"
                } else {
                    val preInit = JSONObject()
                        .put("transferId", transferId)
                        .put("name", meta.name)
                        .put("mimeType", meta.mimeType)
                        .put("sizeBytes", meta.sizeBytes)
                        .put("totalChunks", totalChunks)
                        .put("chunkSize", ChunkedFileTransferEngine.CHUNK_SIZE)
                        .put("category", category)
                        .put("relayMode", "http")
                    if (!targetGroupId.isNullOrBlank()) preInit.put("targetGroupId", targetGroupId)
                    if (!targetPeerId.isNullOrBlank()) preInit.put("targetPeerId", targetPeerId)
                    ws.emit("file:init", preInit)

                    fileEngine.uploadToHostedHttp(
                        localHttpBaseUrl = _ui.value.localHttpBaseUrl,
                        uri = uri,
                        fileName = meta.name,
                        mimeType = meta.mimeType,
                        transferId = transferId,
                        sizeBytes = meta.sizeBytes,
                        onProgress = { bytesSent, speed ->
                            val mb = bytesSent / (1024.0 * 1024.0)
                            val chunkDone = (bytesSent / ChunkedFileTransferEngine.CHUNK_SIZE.toLong())
                                .toInt()
                                .coerceIn(1, totalChunks)
                            val st = if (bytesSent >= meta.sizeBytes) "completed" else "transferring"
                            updateFileTransferProgress(transferId, chunkDone, totalChunks, mb, speed, st)
                        }
                    )
                }

                if (!downloadPath.isNullOrBlank()) {
                    val init = JSONObject()
                        .put("transferId", transferId)
                        .put("name", meta.name)
                        .put("mimeType", meta.mimeType)
                        .put("sizeBytes", meta.sizeBytes)
                        .put("totalChunks", totalChunks)
                        .put("chunkSize", ChunkedFileTransferEngine.CHUNK_SIZE)
                        .put("category", category)
                        .put("relayMode", "http")
                        .put("downloadUrl", downloadPath)
                    if (!targetGroupId.isNullOrBlank()) init.put("targetGroupId", targetGroupId)
                    if (!targetPeerId.isNullOrBlank()) init.put("targetPeerId", targetPeerId)
                    ws.emit("file:init", init)
                    updateFileTransferProgress(
                        transferId,
                        totalChunks,
                        totalChunks,
                        meta.sizeBytes / (1024.0 * 1024.0),
                        0.0,
                        "completed"
                    )
                    return@launch
                }
            }

            val init = JSONObject()
                .put("transferId", transferId)
                .put("name", meta.name)
                .put("mimeType", meta.mimeType)
                .put("sizeBytes", meta.sizeBytes)
                .put("totalChunks", totalChunks)
                .put("chunkSize", ChunkedFileTransferEngine.CHUNK_SIZE)
                .put("category", category)
                .put("relayMode", "chunked")
            if (!targetGroupId.isNullOrBlank()) init.put("targetGroupId", targetGroupId)
            if (!targetPeerId.isNullOrBlank()) init.put("targetPeerId", targetPeerId)
            ws.emit("file:init", init)

            var lastSpeed = 0.0
            fileEngine.streamOutgoingChunks(
                transferId = transferId,
                uri = uri,
                sizeBytes = meta.sizeBytes,
                onChunk = { index, b64, transferredMB, speed, emitUi ->
                    lastSpeed = speed
                    val chunkObj = JSONObject()
                        .put("transferId", transferId)
                        .put("chunkIndex", index)
                        .put("dataBase64", b64)
                        .put("speedMBps", speed)
                    ws.emit("file:chunk", chunkObj)
                    if (emitUi) {
                        val status = if (index + 1 >= totalChunks) "completed" else "transferring"
                        updateFileTransferProgress(transferId, index + 1, totalChunks, transferredMB, speed, status)
                    }
                },
                onCompleted = {
                    updateFileTransferProgress(
                        transferId,
                        totalChunks,
                        totalChunks,
                        meta.sizeBytes / (1024.0 * 1024.0),
                        lastSpeed.coerceAtLeast(1.0),
                        "completed"
                    )
                },
                onError = { err -> showToast(err) }
            )
        }
    }

    fun toggleFileTransferPause(transfer: FileTransfer) {
        val nextAction = if (transfer.status == "paused") "resume" else "pause"
        if (nextAction == "pause") fileEngine.pauseOutgoing(transfer.id) else fileEngine.resumeOutgoing(transfer.id)
        ws.emit("file:control", JSONObject().put("transferId", transfer.id).put("action", nextAction))
    }

    fun saveReceivedFileToDownloads(transfer: FileTransfer) {
        viewModelScope.launch {
            val file = transfer.localFilePath?.let { File(it) }
            val fullDownloadUrl = transfer.downloadUrl?.let { path ->
                if (path.startsWith("http")) path else "${_ui.value.localHttpBaseUrl}$path"
            }
            val saved = bridge.saveFileToConfiguredDownloads(
                filename = transfer.name,
                mimeType = transfer.mimeType,
                sourceFile = file,
                downloadUrl = fullDownloadUrl,
                treeUriString = _ui.value.downloadTreeUri
            )
            showToast(if (saved) "Saved ${transfer.name} to ${_ui.value.downloadFolderLabel}" else "Unable to save file")
        }
    }

    fun reactDirectMessage(threadId: String, messageId: String, emoji: String) {
        ws.emit("chat:react", JSONObject().put("threadId", threadId).put("messageId", messageId).put("emoji", emoji))
    }

    fun reactGroupMessage(groupId: String, messageId: String, emoji: String) {
        ws.emit("group:react", JSONObject().put("groupId", groupId).put("messageId", messageId).put("emoji", emoji))
    }

    fun pinDirectMessage(threadId: String, messageId: String) {
        ws.emit("chat:pin_message", JSONObject().put("threadId", threadId).put("messageId", messageId))
    }

    fun pinGroupMessage(groupId: String, messageId: String) {
        ws.emit("group:pin_message", JSONObject().put("groupId", groupId).put("messageId", messageId))
    }

    fun deleteDirectMessage(threadId: String, messageId: String) {
        ws.emit("chat:delete_message", JSONObject().put("threadId", threadId).put("messageId", messageId))
    }

    fun deleteGroupMessage(groupId: String, messageId: String) {
        ws.emit("group:delete_message", JSONObject().put("groupId", groupId).put("messageId", messageId))
    }

    fun deleteDirectThread(peerId: String) {
        val tid = ChatRepository.makeDirectThreadId(_ui.value.profile.deviceId, peerId)
        ws.emit("chat:delete_thread", JSONObject().put("threadId", tid).put("targetPeerId", peerId))
        viewModelScope.launch(Dispatchers.IO) { repo.deleteDirectThread(tid) }
        _ui.update { it.copy(directMessages = it.directMessages - tid, selectedPeerId = null) }
    }

    fun createGroup(name: String, memberIds: List<String>, description: String = "") {
        val clean = name.trim()
        if (clean.isEmpty()) return
        val colors = PreferencesStore.AVATAR_COLORS
        val accent = colors[kotlin.math.abs(clean.hashCode()) % colors.size]
        ws.emit(
            "group:create",
            JSONObject()
                .put("name", clean)
                .put("description", description.trim())
                .put("accentColor", accent)
                .put("memberIds", JSONArray(memberIds))
        )
    }

    fun leaveGroup(groupId: String) {
        ws.emit("group:leave", JSONObject().put("groupId", groupId))
    }

    fun forwardPayloadTo(payload: ForwardablePayload, peerIds: List<String>, groupIds: List<String>) {
        peerIds.forEach { pid ->
            payload.imageDataUrl?.let { sendDirectImageDataUrl(pid, it, payload.imageName ?: "photo.jpg", forwarded = true) }
            payload.text?.let { sendDirectText(pid, it, forwarded = true) }
        }
        groupIds.forEach { gid ->
            payload.imageDataUrl?.let { sendGroupImageDataUrl(gid, it, payload.imageName ?: "photo.jpg", forwarded = true) }
            payload.text?.let { sendGroupText(gid, it, forwarded = true) }
        }
        _ui.update { it.copy(modals = it.modals.copy(forwardPayload = null)) }
        showToast("Forwarded message")
    }

    fun resolvePeerDisplayName(peer: Peer): String =
        _ui.value.peerNicknames[peer.id]?.takeIf { it.isNotBlank() } ?: peer.name

    fun formatClockNow(): String = SimpleDateFormat("hh:mm a", Locale.US).format(Date())

    override fun onCleared() {
        super.onCleared()
        ws.disconnect()
        voicePlayer.stop()
        callAudioEngine.stopAll(getApplication())
        walkieAudioEngine.stopAll(getApplication())
        cctvAudioEngine.stopAll(getApplication())
        bridge.setTorchEnabled(false)
    }
}
