package com.offlineconnect.hub.viewmodel

import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import androidx.lifecycle.viewModelScope
import com.offlineconnect.hub.engines.BuiltInBeatGenerator
import com.offlineconnect.hub.engines.CameraFrameEncoder
import com.offlineconnect.hub.model.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

internal fun MainViewModel.handleFeatureAndCallEvent(event: String, data: JSONObject) {
    when (event) {
        // Universal Clipboard
        "clipboard:state" -> {
            val arr = data.optJSONArray("items") ?: JSONArray()
            val items = (0 until arr.length()).mapNotNull { i ->
                arr.optJSONObject(i)?.let { JsonParsers.parseClipboardEntry(it) }
            }
            _ui.update { it.copy(clipboardItems = items) }
        }
        "clipboard:added" -> {
            val item = (data.optJSONObject("item") ?: data).let { JsonParsers.parseClipboardEntry(it) }
            _ui.update { state ->
                val list = listOf(item) + state.clipboardItems.filterNot { it.id == item.id }
                state.copy(clipboardItems = list)
            }
        }
        "clipboard:deleted" -> {
            val id = data.optString("id", "")
            _ui.update { it.copy(clipboardItems = it.clipboardItems.filterNot { c -> c.id == id }) }
        }
        "clipboard:cleared" -> _ui.update { it.copy(clipboardItems = emptyList()) }

        // Multi-Cam
        "multicam:state" -> {
            val parts = parseMultiCamParts(data.optJSONArray("participants"))
            val caps = parseMultiCamCaps(data.optJSONArray("captures"))
            val torch = data.optBoolean("torchOn", false)
            _ui.update { it.copy(multiCamParticipants = parts, multiCamCaptures = caps, multiCamTorchOn = torch) }
        }
        "multicam:participants" -> {
            val parts = parseMultiCamParts(data.optJSONArray("participants"))
            _ui.update { it.copy(multiCamParticipants = parts) }
        }
        "multicam:invite" -> {
            val hostName = data.optString("hostName", "Host")
            if (_ui.value.activeFeature != FeatureDestination.MULTI_CAM) {
                _ui.update {
                    it.copy(
                        modals = it.modals.copy(
                            pendingActivityRequest = PendingActivityRequest(GroupActivityKey.MULTICAM, hostName, "Multi-Cam Capture")
                        )
                    )
                }
            }
        }
        "multicam:trigger_photo" -> {
            val delayMs = (data.optLong("executeAtServerMs", 0L) - ws.getEstimatedServerNow()).coerceIn(0L, 2500L)
            viewModelScope.launch {
                kotlinx.coroutines.delay(delayMs)
                _ui.update { it.copy(multiCamPhotoTriggerSeq = System.currentTimeMillis()) }
            }
        }
        "multicam:start_video" -> _ui.update { it.copy(multiCamRecording = true) }
        "multicam:stop_video" -> _ui.update { it.copy(multiCamRecording = false) }
        "multicam:media_added" -> {
            val item = (data.optJSONObject("item") ?: data).let { JsonParsers.parseMultiCamCapture(it) }
            _ui.update { state ->
                val list = listOf(item) + state.multiCamCaptures.filterNot { it.id == item.id }
                state.copy(multiCamCaptures = list)
            }
        }
        "multicam:torch" -> {
            val enabled = data.optBoolean("enabled", false)
            if (_ui.value.activeFeature == FeatureDestination.MULTI_CAM || _ui.value.multiCamArmed) {
                bridge.setTorchEnabled(enabled)
            }
            _ui.update { it.copy(multiCamTorchOn = enabled) }
        }
        "multicam:capture_deleted" -> {
            val id = data.optString("id", "")
            _ui.update { it.copy(multiCamCaptures = it.multiCamCaptures.filterNot { c -> c.id == id }) }
        }
        "multicam:captures_cleared" -> _ui.update { it.copy(multiCamCaptures = emptyList()) }

        // Light Show
        "lightshow:state" -> {
            val cfgObj = data.optJSONObject("config") ?: data
            val cfg = JsonParsers.parseLightShowConfig(cfgObj)
            val prevActive = _ui.value.lightShowConfig.active
            if (!cfg.active) bridge.setTorchEnabled(false)
            _ui.update { state ->
                val prompt = if (!prevActive && cfg.active && state.role == DeviceRole.USER && state.activeFeature != FeatureDestination.LIGHT_SYNC) {
                    PendingActivityRequest(GroupActivityKey.LIGHTSHOW, "Host", "Synced Light Show")
                } else state.modals.pendingActivityRequest
                state.copy(lightShowConfig = cfg, modals = state.modals.copy(pendingActivityRequest = prompt))
            }
        }

        // Sync Music
        "music:state" -> {
            val stObj = data.optJSONObject("state") ?: data
            val prevTrackId = _ui.value.syncMusicState.track?.trackId
            val next = JsonParsers.parseSyncMusicState(stObj)
            if (next.track == null) {
                musicChunksBuffer.clear()
                musicAssembledFile = null
            } else if (next.track.trackId != prevTrackId) {
                musicChunksBuffer.clear()
                musicAssembledFile = null
                if (next.track.isBuiltInBeat) {
                    musicAssembledFile = BuiltInBeatGenerator.ensureBuiltInBeatWav(getApplication<android.app.Application>().cacheDir, next.track.bpm)
                    ws.emit("music:peer_ready", JSONObject().put("trackId", next.track.trackId))
                } else if (next.track.totalChunks > 0 && _ui.value.role != DeviceRole.HOST) {
                    ws.emit("music:request_chunks", JSONObject().put("trackId", next.track.trackId))
                }
            }
            _ui.update { state ->
                val prompt = if (next.track != null && next.track.trackId != prevTrackId && state.role == DeviceRole.USER && state.activeFeature != FeatureDestination.SYNC_MUSIC) {
                    PendingActivityRequest(GroupActivityKey.SYNCMUSIC, "Host", next.track.title)
                } else state.modals.pendingActivityRequest
                state.copy(syncMusicState = next, modals = state.modals.copy(pendingActivityRequest = prompt))
            }
        }
        "music:track_chunk" -> handleIncomingMusicChunk(data)
        "music:volume" -> {
            val vol = data.optDouble("volume", 0.9)
            _ui.update { it.copy(syncMusicState = it.syncMusicState.copy(masterVolume = vol)) }
            if (_ui.value.activeFeature == FeatureDestination.SYNC_MUSIC) {
                bridge.setMediaVolume(vol.toFloat())
            }
        }

        // Watch Party
        "watch:state" -> {
            val stObj = data.optJSONObject("state") ?: data
            val next = JsonParsers.parseWatchPartyState(stObj)
            _ui.update { it.copy(watchPartyState = next) }
        }
        "watch:invited" -> {
            val hostName = data.optString("hostName", "Host")
            val title = data.optString("videoTitle", "Watch Party")
            if (_ui.value.activeFeature != FeatureDestination.WATCH_PARTY) {
                _ui.update {
                    it.copy(modals = it.modals.copy(pendingActivityRequest = PendingActivityRequest(GroupActivityKey.WATCHPARTY, hostName, title)))
                }
            }
        }
        "watch:reaction" -> {
            val rx = JsonParsers.parseWatchReaction(data)
            _ui.update { state ->
                val list = (state.watchPartyReactions + rx).takeLast(24)
                state.copy(watchPartyReactions = list)
            }
        }

        // CCTV
        "cctv:start" -> {
            val hostId = data.optString("hostPeerId", "")
            val hostName = data.optString("hostName", "Host")
            val quality = data.optString("quality", "grid")
            _ui.update {
                it.copy(modals = it.modals.copy(pendingCctvRequest = PendingCctvRequest(hostId, hostName, quality)))
            }
        }
        "cctv:stop" -> {
            bridge.setTorchEnabled(false)
            cctvAudioEngine.stopAll(getApplication())
            _ui.update { it.copy(cctvStealthHostId = null, cctvStealthTorchOn = false, modals = it.modals.copy(pendingCctvRequest = null)) }
            showToast("CCTV monitoring stopped")
        }
        "cctv:set_quality" -> {
            val q = data.optString("quality", "grid")
            _ui.update { it.copy(cctvStealthQuality = q) }
        }
        "cctv:control" -> {
            val action = data.optString("action", "")
            if (action == "toggle_torch") {
                val next = if (data.has("enabled")) data.optBoolean("enabled") else !_ui.value.cctvStealthTorchOn
                val ok = bridge.setTorchEnabled(next)
                val actual = if (ok) next else false
                _ui.update { it.copy(cctvStealthTorchOn = actual) }
                reportCctvCameraState()
            } else if (action == "switch_camera") {
                val nextFacing = if (_ui.value.cctvStealthFacing == "environment") "user" else "environment"
                if (nextFacing == "user") bridge.setTorchEnabled(false)
                _ui.update { it.copy(cctvStealthFacing = nextFacing, cctvStealthTorchOn = if (nextFacing == "user") false else it.cctvStealthTorchOn) }
                reportCctvCameraState()
            }
        }
        "cctv:camera_state" -> {
            val pid = data.optString("peerId", "")
            _ui.update { state ->
                val old = state.cctvFeeds[pid] ?: return@update state
                val next = old.copy(
                    torchOn = data.optBoolean("torchOn", old.torchOn),
                    torchSupported = data.optBoolean("torchSupported", old.torchSupported),
                    cameraFacing = data.optString("cameraFacing", old.cameraFacing)
                )
                state.copy(cctvFeeds = state.cctvFeeds + (pid to next))
            }
        }
        "cctv:video_frame" -> {
            val pid = data.optString("fromPeerId", "")
            val rawFrame = data.optString("frameBase64", "")
            if (pid.isNotBlank() && rawFrame.isNotBlank()) {
                viewModelScope.launch(Dispatchers.Default) {
                    val bmp = CameraFrameEncoder.decodeBase64ToBitmap(rawFrame) ?: return@launch
                    _ui.update { state ->
                        val old = state.cctvFeeds[pid]
                        val nextFeeds = if (old != null) state.cctvFeeds + (pid to old.copy(status = "live")) else state.cctvFeeds
                        state.copy(cctvFrames = state.cctvFrames + (pid to bmp), cctvFeeds = nextFeeds)
                    }
                }
            }
        }
        "cctv:audio_frame" -> {
            val pcm = data.optString("pcmBase64", "")
            if (pcm.isNotBlank()) cctvAudioEngine.playPcmBase64(pcm, speakerOn = true, context = getApplication())
        }
        "cctv:client_exited", "cctv:client_error" -> {
            val pid = data.optString("peerId", "")
            val msg = data.optString("message", data.optString("reason", "Disconnected"))
            _ui.update { state ->
                val old = state.cctvFeeds[pid] ?: return@update state
                val st = if (event == "cctv:client_error") "error" else "exited"
                state.copy(cctvFeeds = state.cctvFeeds + (pid to old.copy(status = st, errorMessage = msg)))
            }
        }

        // 1-to-1 Calls
        "webrtc:call_invite" -> {
            val fromId = data.optString("fromPeerId", "")
            val name = data.optString("fromPeerName", "Peer")
            val initials = data.optString("fromPeerInitials", "P")
            val avatar = data.optString("fromPeerAvatarUrl", "").takeIf { it.isNotBlank() && it != "null" }
            val mode = data.optString("mode", "video")
            if (_ui.value.activeCall != null) {
                ws.emit("webrtc:call_reject", JSONObject().put("targetPeerId", fromId).put("reason", "busy"))
            } else {
                _ui.update { it.copy(incomingCall = IncomingCallInvite(fromId, name, initials, avatar, mode)) }
            }
        }
        "webrtc:call_accept" -> {
            val cur = _ui.value.activeCall ?: return
            if (cur.peerId == data.optString("fromPeerId", "")) {
                _ui.update {
                    it.copy(activeCall = cur.copy(status = "connected", startedAtMs = System.currentTimeMillis()))
                }
                startCallAudioLoop(cur.peerId)
            }
        }
        "webrtc:call_reject" -> {
            callAudioEngine.stopAll(getApplication())
            _ui.update { it.copy(activeCall = null, remoteCallBitmap = null, remoteScreenBitmap = null) }
            showToast("Call declined")
        }
        "webrtc:call_end" -> {
            callAudioEngine.stopAll(getApplication())
            _ui.update { it.copy(activeCall = null, incomingCall = null, remoteCallBitmap = null, remoteScreenBitmap = null) }
        }
        "webrtc:video_frame" -> {
            val fromId = data.optString("fromPeerId", "")
            val rawFrame = data.optString("frameBase64", "")
            if (_ui.value.activeCall?.peerId == fromId && rawFrame.isNotBlank()) {
                viewModelScope.launch(Dispatchers.Default) {
                    val bmp = CameraFrameEncoder.decodeBase64ToBitmap(rawFrame) ?: return@launch
                    _ui.update { it.copy(remoteCallBitmap = bmp) }
                }
            }
        }
        "webrtc:screen_frame" -> {
            val fromId = data.optString("fromPeerId", "")
            val rawFrame = data.optString("dataUrl", "")
            if (_ui.value.activeCall?.peerId == fromId && rawFrame.isNotBlank()) {
                viewModelScope.launch(Dispatchers.Default) {
                    val bmp = CameraFrameEncoder.decodeBase64ToBitmap(rawFrame) ?: return@launch
                    _ui.update { it.copy(remoteScreenBitmap = bmp) }
                }
            }
        }
        "webrtc:screen_share" -> {
            val active = data.optBoolean("active", false)
            _ui.update { state ->
                state.copy(
                    activeCall = state.activeCall?.copy(remoteScreenSharing = active),
                    remoteScreenBitmap = if (!active) null else state.remoteScreenBitmap
                )
            }
        }
        "webrtc:media_state" -> {
            _ui.update { state ->
                val cur = state.activeCall ?: return@update state
                state.copy(
                    activeCall = cur.copy(
                        remoteMuted = data.optBoolean("muted", cur.remoteMuted),
                        remoteCameraOff = data.optBoolean("cameraOff", cur.remoteCameraOff)
                    )
                )
            }
        }
        "webrtc:audio_frame" -> {
            val pcm = data.optString("pcmBase64", "")
            val cur = _ui.value.activeCall
            if (cur != null && pcm.isNotBlank()) {
                callAudioEngine.playPcmBase64(pcm, cur.isSpeakerOn, getApplication())
            }
        }

        // Group Calls
        "gcall:rooms_sync" -> {
            val arr = data.optJSONArray("rooms") ?: JSONArray()
            val map = linkedMapOf<String, GroupCallRoomSnapshot>()
            for (i in 0 until arr.length()) {
                val room = JsonParsers.parseGroupCallRoom(arr.optJSONObject(i) ?: continue)
                if (room.groupId.isNotBlank()) map[room.groupId] = room
            }
            _ui.update { it.copy(groupCallRooms = map) }
        }
        "gcall:room_updated" -> {
            val roomObj = data.optJSONObject("room") ?: return
            val room = JsonParsers.parseGroupCallRoom(roomObj)
            _ui.update { it.copy(groupCallRooms = it.groupCallRooms + (room.groupId to room)) }
        }
        "gcall:ended" -> {
            val gid = data.optString("groupId", "")
            if (_ui.value.activeGroupCallId == gid) callAudioEngine.stopAll(getApplication())
            _ui.update { state ->
                state.copy(
                    groupCallRooms = state.groupCallRooms - gid,
                    activeGroupCallId = if (state.activeGroupCallId == gid) null else state.activeGroupCallId,
                    groupCallFrames = if (state.activeGroupCallId == gid) emptyMap() else state.groupCallFrames
                )
            }
        }
        "gcall:video_frame", "gcall:screen_frame" -> {
            val fromId = data.optString("fromPeerId", "")
            val raw = data.optString("frameBase64", data.optString("dataUrl", ""))
            if (fromId.isNotBlank() && raw.isNotBlank()) {
                viewModelScope.launch(Dispatchers.Default) {
                    val bmp = CameraFrameEncoder.decodeBase64ToBitmap(raw) ?: return@launch
                    _ui.update { it.copy(groupCallFrames = it.groupCallFrames + (fromId to bmp)) }
                }
            }
        }
        "gcall:audio_frame" -> {
            val pcm = data.optString("pcmBase64", "")
            if (_ui.value.activeGroupCallId != null && pcm.isNotBlank()) {
                callAudioEngine.playPcmBase64(pcm, speakerOn = true, context = getApplication())
            }
        }
    }
}

private fun parseMultiCamParts(arr: JSONArray?): List<MultiCamParticipant> = buildList {
    if (arr != null) {
        for (i in 0 until arr.length()) {
            arr.optJSONObject(i)?.let { add(JsonParsers.parseMultiCamParticipant(it)) }
        }
    }
}

private fun parseMultiCamCaps(arr: JSONArray?): List<MultiCamMediaItem> = buildList {
    if (arr != null) {
        for (i in 0 until arr.length()) {
            arr.optJSONObject(i)?.let { add(JsonParsers.parseMultiCamCapture(it)) }
        }
    }
}

// --- Walkie-Talkie ---
fun MainViewModel.startWalkieTalkie(groupId: String) {
    ws.emit("group:wt_start", JSONObject().put("groupId", groupId))
    _ui.update { it.copy(walkieIsTransmitting = true) }
    walkieAudioEngine.muted = false
    walkieAudioEngine.startCapture { b64 ->
        ws.emit(
            "group:wt_chunk",
            JSONObject()
                .put("groupId", groupId)
                .put("pcmBase64", b64)
                .put("sampleRate", 16000)
                .put("level", 0.7)
        )
    }
}

fun MainViewModel.stopWalkieTalkie(groupId: String) {
    walkieAudioEngine.stopCapture()
    _ui.update { it.copy(walkieIsTransmitting = false) }
    ws.emit("group:wt_stop", JSONObject().put("groupId", groupId))
}

// --- Peer Canvas ---
fun MainViewModel.openCanvas(room: String, title: String) {
    _ui.update { it.copy(activeCanvasRoom = room, activeCanvasTitle = title) }
    ws.emit("canvas:join", JSONObject().put("room", room))
}

fun MainViewModel.closeCanvas() {
    val room = _ui.value.activeCanvasRoom
    if (room != null) ws.emit("canvas:leave", JSONObject().put("room", room))
    _ui.update { it.copy(activeCanvasRoom = null, activeCanvasTitle = "") }
}

fun MainViewModel.emitCanvasStroke(stroke: CanvasStroke) {
    val ptsArr = JSONArray()
    var i = 0
    while (i + 1 < stroke.points.size) {
        ptsArr.put(JSONObject().put("x", stroke.points[i]).put("y", stroke.points[i + 1]))
        i += 2
    }
    _ui.update { state ->
        val list = state.canvasStrokes[stroke.room].orEmpty() + stroke
        state.copy(canvasStrokes = state.canvasStrokes + (stroke.room to list))
    }
    ws.emit(
        "canvas:draw",
        JSONObject()
            .put("id", stroke.id)
            .put("room", stroke.room)
            .put("points", ptsArr)
            .put("color", stroke.color)
            .put("width", stroke.width)
            .put("tool", stroke.tool)
            .put("authorId", _ui.value.profile.deviceId)
    )
}

fun MainViewModel.clearCanvas(room: String) {
    _ui.update { it.copy(canvasStrokes = it.canvasStrokes + (room to emptyList())) }
    ws.emit("canvas:clear", JSONObject().put("room", room))
}

// --- 1-to-1 Calls ---
fun MainViewModel.startDirectCall(peer: Peer, mode: String) {
    val call = ActiveCall(
        peerId = peer.id,
        peerName = resolvePeerDisplayName(peer),
        peerInitials = peer.initials,
        peerColor = peer.accentColor,
        peerAvatarUrl = peer.avatarUrl,
        mode = mode,
        status = "ringing-out",
        isCameraOff = mode == "audio"
    )
    _ui.update { it.copy(activeCall = call) }
    ws.emit("webrtc:call_invite", JSONObject().put("targetPeerId", peer.id).put("mode", mode))
}

fun MainViewModel.acceptIncomingCall() {
    val inc = _ui.value.incomingCall ?: return
    val call = ActiveCall(
        peerId = inc.peerId,
        peerName = inc.peerName,
        peerInitials = inc.peerInitials,
        peerAvatarUrl = inc.peerAvatarUrl,
        mode = inc.mode,
        status = "connected",
        startedAtMs = System.currentTimeMillis(),
        isCameraOff = inc.mode == "audio"
    )
    _ui.update { it.copy(incomingCall = null, activeCall = call) }
    ws.emit("webrtc:call_accept", JSONObject().put("targetPeerId", inc.peerId))
    startCallAudioLoop(inc.peerId)
}

fun MainViewModel.rejectIncomingCall() {
    val inc = _ui.value.incomingCall ?: return
    _ui.update { it.copy(incomingCall = null) }
    ws.emit("webrtc:call_reject", JSONObject().put("targetPeerId", inc.peerId))
}

fun MainViewModel.endActiveCall() {
    val cur = _ui.value.activeCall ?: return
    callAudioEngine.stopAll(getApplication())
    _ui.update { it.copy(activeCall = null, remoteCallBitmap = null, remoteScreenBitmap = null) }
    ws.emit("webrtc:call_end", JSONObject().put("targetPeerId", cur.peerId))
}

fun MainViewModel.toggleCallMute() {
    val cur = _ui.value.activeCall ?: return
    val nextMuted = !cur.isMuted
    callAudioEngine.muted = nextMuted
    _ui.update { it.copy(activeCall = cur.copy(isMuted = nextMuted)) }
    ws.emit("webrtc:media_state", JSONObject().put("targetPeerId", cur.peerId).put("muted", nextMuted).put("cameraOff", cur.isCameraOff))
}

fun MainViewModel.toggleCallCamera() {
    val cur = _ui.value.activeCall ?: return
    val nextOff = !cur.isCameraOff
    _ui.update { it.copy(activeCall = cur.copy(isCameraOff = nextOff)) }
    ws.emit("webrtc:media_state", JSONObject().put("targetPeerId", cur.peerId).put("muted", cur.isMuted).put("cameraOff", nextOff))
}

fun MainViewModel.flipCallCamera() {
    val cur = _ui.value.activeCall ?: return
    val nextFacing = if (cur.cameraFacing == "front") "back" else "front"
    _ui.update { it.copy(activeCall = cur.copy(cameraFacing = nextFacing)) }
}

fun MainViewModel.toggleCallSpeaker() {
    val cur = _ui.value.activeCall ?: return
    val nextSpeaker = !cur.isSpeakerOn
    callAudioEngine.updateSpeakerphone(getApplication(), nextSpeaker)
    _ui.update { it.copy(activeCall = cur.copy(isSpeakerOn = nextSpeaker)) }
}

fun MainViewModel.sendLocalCallVideoFrame(base64Jpeg: String) {
    val cur = _ui.value.activeCall ?: return
    if (cur.isCameraOff || cur.status != "connected") return
    val now = System.currentTimeMillis()
    if (now - localVideoSendThrottleMs < 110L) return
    localVideoSendThrottleMs = now
    ws.emit("webrtc:video_frame", JSONObject().put("targetPeerId", cur.peerId).put("frameBase64", base64Jpeg))
}

internal fun MainViewModel.startCallAudioLoop(targetPeerId: String) {
    callAudioEngine.muted = _ui.value.activeCall?.isMuted ?: false
    callAudioEngine.startCapture { b64 ->
        ws.emit("webrtc:audio_frame", JSONObject().put("targetPeerId", targetPeerId).put("pcmBase64", b64))
    }
}

// --- Group Calls ---
fun MainViewModel.joinGroupCall(groupId: String, groupName: String) {
    ws.emit(
        "gcall:join",
        JSONObject()
            .put("groupId", groupId)
            .put("groupName", groupName)
            .put("muted", false)
            .put("videoEnabled", true)
    )
    _ui.update {
        it.copy(
            activeGroupCallId = groupId,
            groupCallMinimized = false,
            groupCallMuted = false,
            groupCallVideoEnabled = true
        )
    }
    callAudioEngine.muted = false
    callAudioEngine.startCapture { b64 ->
        ws.emit("gcall:audio_frame", JSONObject().put("groupId", groupId).put("pcmBase64", b64))
    }
}

fun MainViewModel.leaveGroupCall() {
    val gid = _ui.value.activeGroupCallId ?: return
    callAudioEngine.stopAll(getApplication())
    ws.emit("gcall:leave", JSONObject().put("groupId", gid))
    _ui.update { it.copy(activeGroupCallId = null, groupCallMinimized = false, groupCallFrames = emptyMap()) }
}

fun MainViewModel.toggleGroupCallMute() {
    val gid = _ui.value.activeGroupCallId ?: return
    val next = !_ui.value.groupCallMuted
    callAudioEngine.muted = next
    _ui.update { it.copy(groupCallMuted = next) }
    ws.emit("gcall:media_state", JSONObject().put("groupId", gid).put("muted", next))
}

fun MainViewModel.toggleGroupCallVideo() {
    val gid = _ui.value.activeGroupCallId ?: return
    val next = !_ui.value.groupCallVideoEnabled
    _ui.update { it.copy(groupCallVideoEnabled = next) }
    ws.emit("gcall:media_state", JSONObject().put("groupId", gid).put("videoEnabled", next))
}

fun MainViewModel.flipGroupCallCamera() {
    _ui.update { it.copy(groupCallCameraFacing = if (it.groupCallCameraFacing == "front") "back" else "front") }
}

fun MainViewModel.setGroupCallMinimized(min: Boolean) {
    _ui.update { it.copy(groupCallMinimized = min) }
}

fun MainViewModel.sendGroupCallVideoFrame(base64Jpeg: String) {
    val gid = _ui.value.activeGroupCallId ?: return
    if (!_ui.value.groupCallVideoEnabled) return
    val now = System.currentTimeMillis()
    if (now - groupVideoSendThrottleMs < 130L) return
    groupVideoSendThrottleMs = now
    ws.emit("gcall:video_frame", JSONObject().put("groupId", gid).put("frameBase64", base64Jpeg))
}

// --- Universal Clipboard ---
fun MainViewModel.addClipboardItem(text: String) {
    val clean = text.trim()
    if (clean.isEmpty()) return
    ws.emit("clipboard:add", JSONObject().put("text", clean))
}

fun MainViewModel.deleteClipboardItem(id: String) {
    ws.emit("clipboard:delete", JSONObject().put("id", id))
}

fun MainViewModel.clearClipboard() {
    ws.emit("clipboard:clear")
}

// --- Multi-Cam ---
fun MainViewModel.joinMultiCam(armed: Boolean) {
    _ui.update { it.copy(multiCamArmed = armed) }
    if (armed) ws.emit("multicam:join", JSONObject().put("facing", "environment"))
    else ws.emit("multicam:leave")
}

fun MainViewModel.armAllMultiCam() = ws.emit("multicam:arm_all")
fun MainViewModel.triggerMultiCamPhoto() = ws.emit("multicam:trigger_photo", JSONObject().put("leadMs", 650))
fun MainViewModel.startMultiCamVideo() = ws.emit("multicam:start_video", JSONObject().put("leadMs", 650))
fun MainViewModel.stopMultiCamVideo() = ws.emit("multicam:stop_video")
fun MainViewModel.toggleMultiCamTorch() = ws.emit("multicam:torch", JSONObject().put("enabled", !_ui.value.multiCamTorchOn))
fun MainViewModel.deleteMultiCamCapture(id: String) = ws.emit("multicam:delete_capture", JSONObject().put("id", id))
fun MainViewModel.clearMultiCamCaptures() = ws.emit("multicam:clear_captures")

fun MainViewModel.publishMultiCamPhotoBytes(jpegBytes: ByteArray) {
    val b64 = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
    ws.emit(
        "multicam:media_ready",
        JSONObject()
            .put("id", "mc-${UUID.randomUUID().toString().take(8)}")
            .put("kind", "photo")
            .put("mimeType", "image/jpeg")
            .put("dataUrl", "data:image/jpeg;base64,$b64")
    )
}

// --- Light Show ---
fun MainViewModel.updateLightShow(
    active: Boolean? = null,
    mode: String? = null,
    solidColor: String? = null,
    speed: Int? = null,
    torchEnabled: Boolean? = null,
    waveSync: Boolean? = null,
    customPattern: String? = null
) {
    val cur = _ui.value.lightShowConfig
    val obj = JSONObject()
        .put("active", active ?: cur.active)
        .put("mode", mode ?: cur.mode)
        .put("solidColor", solidColor ?: cur.solidColor)
        .put("speed", speed ?: cur.speed)
        .put("torchEnabled", torchEnabled ?: cur.torchEnabled)
        .put("waveSync", waveSync ?: cur.waveSync)
        .put("customPattern", customPattern ?: cur.customPattern)
    ws.emit("lightshow:update", obj)
}

fun MainViewModel.setLightShowFullscreen(fs: Boolean) {
    _ui.update { it.copy(lightShowFullscreen = fs) }
}

// --- Sync Music ---
fun MainViewModel.startBuiltInBeatTrack() {
    val wav = BuiltInBeatGenerator.ensureBuiltInBeatWav(getApplication<android.app.Application>().cacheDir, 124)
    musicAssembledFile = wav
    val trackId = "beat-${System.currentTimeMillis()}"
    ws.emit(
        "music:track_init",
        JSONObject()
            .put("trackId", trackId)
            .put("title", "Sync Beat 124 BPM")
            .put("mimeType", "audio/wav")
            .put("sizeBytes", wav.length())
            .put("durationSec", 31.0)
            .put("totalChunks", 0)
            .put("isBuiltInBeat", true)
            .put("bpm", 124)
    )
}

fun MainViewModel.uploadSyncMusicUri(uri: Uri) {
    viewModelScope.launch(Dispatchers.IO) {
        val meta = bridge.readPickedFileMeta(uri)
        val cacheOut = File(getApplication<android.app.Application>().cacheDir, "sync_music_host_${System.currentTimeMillis()}")
        getApplication<android.app.Application>().contentResolver.openInputStream(uri)?.use { inp ->
            FileOutputStream(cacheOut).use { fos -> inp.copyTo(fos, 65536) }
        } ?: return@launch
        musicAssembledFile = cacheOut
        val totalSize = cacheOut.length()

        val durSec = runCatching {
            val mmr = MediaMetadataRetriever()
            mmr.setDataSource(cacheOut.absolutePath)
            val ms = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            mmr.release()
            ms / 1000.0
        }.getOrDefault(180.0)

        val chunkSize = 48 * 1024
        val totalChunks = ((totalSize + chunkSize - 1L) / chunkSize).toInt().coerceAtLeast(1)
        val trackId = "trk-${UUID.randomUUID().toString().take(8)}"

        ws.emit(
            "music:track_init",
            JSONObject()
                .put("trackId", trackId)
                .put("title", meta.name.substringBeforeLast("."))
                .put("mimeType", meta.mimeType)
                .put("sizeBytes", totalSize)
                .put("durationSec", durSec)
                .put("totalChunks", totalChunks)
                .put("isBuiltInBeat", false)
        )

        val buf = ByteArray(chunkSize)
        var idx = 0
        cacheOut.inputStream().use { inp ->
            while (true) {
                val read = inp.read(buf)
                if (read <= 0) break
                val slice = if (read == buf.size) buf else buf.copyOf(read)
                val b64 = Base64.encodeToString(slice, Base64.NO_WRAP)
                ws.emit("music:track_chunk", JSONObject().put("trackId", trackId).put("index", idx).put("dataBase64", b64))
                idx++
                kotlinx.coroutines.delay(4)
            }
        }
    }
}

private fun MainViewModel.handleIncomingMusicChunk(data: JSONObject) {
    val track = _ui.value.syncMusicState.track ?: return
    val trackId = data.optString("trackId", "")
    if (trackId != track.trackId) return
    val idx = data.optInt("index", -1)
    val b64 = data.optString("dataBase64", "")
    if (idx < 0 || b64.isBlank()) return
    musicChunksBuffer[idx] = b64
    val progress = (musicChunksBuffer.size.toFloat() / track.totalChunks.coerceAtLeast(1).toFloat()).coerceIn(0f, 1f)
    _ui.update { it.copy(syncMusicChunkProgress = progress) }
    if (musicChunksBuffer.size >= track.totalChunks && musicAssembledFile == null) {
        viewModelScope.launch(Dispatchers.IO) {
            val out = File(getApplication<android.app.Application>().cacheDir, "sync_music_${track.trackId}")
            FileOutputStream(out).use { fos ->
                for (i in 0 until track.totalChunks) {
                    val bytes = Base64.decode(musicChunksBuffer[i] ?: "", Base64.DEFAULT)
                    fos.write(bytes)
                }
            }
            musicAssembledFile = out
            ws.emit("music:peer_ready", JSONObject().put("trackId", track.trackId))
        }
    }
}

fun MainViewModel.getAssembledMusicFile(): File? = musicAssembledFile
fun MainViewModel.musicPlay(offsetSec: Double) = ws.emit("music:play", JSONObject().put("offsetSec", offsetSec).put("leadMs", 420))
fun MainViewModel.musicPause(offsetSec: Double) = ws.emit("music:pause", JSONObject().put("offsetSec", offsetSec))
fun MainViewModel.musicSeek(offsetSec: Double) = ws.emit("music:seek", JSONObject().put("offsetSec", offsetSec))
fun MainViewModel.musicSetVolume(vol: Double) = ws.emit("music:volume", JSONObject().put("volume", vol))
fun MainViewModel.musicClear() {
    musicAssembledFile = null
    musicChunksBuffer.clear()
    ws.emit("music:clear")
}

// --- Watch Party ---
fun MainViewModel.setWatchPartyVideoUri(uri: Uri) {
    viewModelScope.launch(Dispatchers.IO) {
        val meta = bridge.readPickedFileMeta(uri)
        val videoId = "wp-${UUID.randomUUID().toString().take(8)}"
        val durSec = runCatching {
            val mmr = MediaMetadataRetriever()
            mmr.setDataSource(getApplication(), uri)
            val ms = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            mmr.release()
            ms / 1000.0
        }.getOrDefault(0.0)

        if (_ui.value.role == DeviceRole.HOST) {
            bridge.setWatchPartyVideo(videoId, uri, meta.mimeType, meta.sizeBytes)
        } else {
            val url = URL("${_ui.value.localMediaBaseUrl}/api/watch-party/upload")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                setChunkedStreamingMode(65536)
                setRequestProperty("Content-Type", meta.mimeType)
                setRequestProperty("X-Video-Id", videoId)
                setRequestProperty("X-Video-Title", meta.name)
            }
            getApplication<android.app.Application>().contentResolver.openInputStream(uri)?.use { inp ->
                conn.outputStream.use { out -> inp.copyTo(out, 65536) }
            }
            conn.responseCode
        }
        ws.emit(
            "watch:video_set",
            JSONObject()
                .put("videoId", videoId)
                .put("title", meta.name.substringBeforeLast("."))
                .put("mimeType", meta.mimeType)
                .put("sizeBytes", meta.sizeBytes)
                .put("durationSec", durSec)
        )
    }
}

fun MainViewModel.watchPlay(offsetSec: Double, rate: Double = 1.0) =
    ws.emit("watch:play", JSONObject().put("offsetSec", offsetSec).put("playbackRate", rate).put("leadMs", 350))

fun MainViewModel.watchPause(offsetSec: Double) =
    ws.emit("watch:pause", JSONObject().put("offsetSec", offsetSec))

fun MainViewModel.watchSeek(offsetSec: Double) =
    ws.emit("watch:seek", JSONObject().put("offsetSec", offsetSec))

fun MainViewModel.watchRate(rate: Double, offsetSec: Double) =
    ws.emit("watch:rate", JSONObject().put("playbackRate", rate).put("offsetSec", offsetSec))

fun MainViewModel.watchReaction(emoji: String) =
    ws.emit("watch:reaction", JSONObject().put("emoji", emoji))

fun MainViewModel.watchInvitePeers(peerIds: List<String>) {
    ws.emit("watch:invite", JSONObject().put("targetPeerIds", JSONArray(peerIds)))
    showToast("Sent Watch Party invite")
}

fun MainViewModel.watchClear() {
    bridge.clearWatchPartyVideo()
    ws.emit("watch:clear")
}

// --- CCTV ---
fun MainViewModel.startCctvTargets(peerIds: List<String>) {
    val map = _ui.value.cctvFeeds.toMutableMap()
    peerIds.forEach { pid ->
        val p = _ui.value.peers.find { it.id == pid } ?: return@forEach
        map[pid] = CctvCameraFeed(
            peerId = p.id,
            peerName = resolvePeerDisplayName(p),
            peerIp = p.ipAddress,
            peerInitials = p.initials,
            peerColor = p.accentColor,
            status = "requesting"
        )
    }
    _ui.update { it.copy(cctvFeeds = map, modals = it.modals.copy(showCctvDeviceSelector = false)) }
    ws.emit("cctv:start", JSONObject().put("targetPeerIds", JSONArray(peerIds)).put("quality", "grid"))
}

fun MainViewModel.stopCctvTarget(peerId: String) {
    ws.emit("cctv:stop", JSONObject().put("targetPeerId", peerId))
    _ui.update { it.copy(cctvFeeds = it.cctvFeeds - peerId, cctvFrames = it.cctvFrames - peerId) }
}

fun MainViewModel.stopAllCctv() {
    ws.emit("cctv:stop_all")
    cctvAudioEngine.stopAll(getApplication())
    _ui.update { it.copy(cctvFeeds = emptyMap(), cctvFrames = emptyMap()) }
}

fun MainViewModel.toggleCctvRemoteTorch(peerId: String) {
    val cur = _ui.value.cctvFeeds[peerId] ?: return
    ws.emit("cctv:control", JSONObject().put("targetPeerId", peerId).put("action", "toggle_torch").put("enabled", !cur.torchOn))
}

fun MainViewModel.flipCctvRemoteCamera(peerId: String) {
    ws.emit("cctv:control", JSONObject().put("targetPeerId", peerId).put("action", "switch_camera"))
}

fun MainViewModel.acceptCctvStealthRequest() {
    val req = _ui.value.modals.pendingCctvRequest ?: return
    _ui.update {
        it.copy(
            cctvStealthHostId = req.hostPeerId,
            cctvStealthHostName = req.hostName,
            cctvStealthQuality = req.quality,
            modals = it.modals.copy(pendingCctvRequest = null)
        )
    }
    reportCctvCameraState()
    cctvAudioEngine.muted = false
    cctvAudioEngine.startCapture { b64 ->
        ws.emit("cctv:audio_frame", JSONObject().put("pcmBase64", b64))
    }
}

fun MainViewModel.declineCctvStealthRequest() {
    _ui.update { it.copy(modals = it.modals.copy(pendingCctvRequest = null)) }
    ws.emit("cctv:client_exit", JSONObject().put("reason", "Declined by device user"))
}

fun MainViewModel.exitCctvStealthMode() {
    bridge.setTorchEnabled(false)
    cctvAudioEngine.stopAll(getApplication())
    _ui.update { it.copy(cctvStealthHostId = null, cctvStealthTorchOn = false) }
    ws.emit("cctv:client_exit", JSONObject().put("reason", "Exited by device user"))
}

fun MainViewModel.toggleLocalStealthTorch() {
    val next = !_ui.value.cctvStealthTorchOn
    val ok = bridge.setTorchEnabled(next)
    _ui.update { it.copy(cctvStealthTorchOn = if (ok) next else false) }
    reportCctvCameraState()
}

fun MainViewModel.flipLocalStealthCamera() {
    val nextFacing = if (_ui.value.cctvStealthFacing == "environment") "user" else "environment"
    if (nextFacing == "user") bridge.setTorchEnabled(false)
    _ui.update { it.copy(cctvStealthFacing = nextFacing, cctvStealthTorchOn = if (nextFacing == "user") false else it.cctvStealthTorchOn) }
    reportCctvCameraState()
}

fun MainViewModel.sendCctvStealthFrame(base64Jpeg: String) {
    if (_ui.value.cctvStealthHostId == null) return
    val now = System.currentTimeMillis()
    if (now - cctvVideoSendThrottleMs < 135L) return
    cctvVideoSendThrottleMs = now
    ws.emit("cctv:video_frame", JSONObject().put("frameBase64", base64Jpeg))
}

private fun MainViewModel.reportCctvCameraState() {
    ws.emit(
        "cctv:camera_state",
        JSONObject()
            .put("torchOn", _ui.value.cctvStealthTorchOn)
            .put("torchSupported", _ui.value.cctvStealthFacing == "environment")
            .put("cameraFacing", _ui.value.cctvStealthFacing)
    )
}

// --- Settings, Modals, Nicknames ---
fun MainViewModel.updateSelfProfile(nickname: String, avatarUri: Uri? = null, clearAvatar: Boolean = false) {
    viewModelScope.launch {
        val current = _ui.value.profile
        val nextAvatar = when {
            clearAvatar -> null
            avatarUri != null -> bridge.compressImageUriToDataUrl(avatarUri, maxDim = 320, quality = 76) ?: current.avatarUrl
            else -> current.avatarUrl
        }
        val cleanName = nickname.trim().ifEmpty { current.nickname }.take(32)
        val updated = current.copy(nickname = cleanName, avatarUrl = nextAvatar)
        prefs.saveUserProfile(updated)
        _ui.update { it.copy(profile = updated, modals = it.modals.copy(showEditSelfProfile = false)) }
        val payload = JSONObject().put("name", cleanName)
        if (nextAvatar != null) payload.put("avatarUrl", nextAvatar) else payload.put("avatarUrl", JSONObject.NULL)
        ws.emit("peer:update_profile", payload)
    }
}

fun MainViewModel.setReadReceiptsEnabled(enabled: Boolean) {
    val updated = _ui.value.profile.copy(readReceiptsEnabled = enabled)
    prefs.saveUserProfile(updated)
    _ui.update { it.copy(profile = updated) }
}

fun MainViewModel.setPeerNickname(peerId: String, nickname: String) {
    val map = _ui.value.peerNicknames.toMutableMap()
    val clean = nickname.trim()
    if (clean.isEmpty()) map.remove(peerId) else map[peerId] = clean
    prefs.savePeerNicknames(map)
    _ui.update { it.copy(peerNicknames = map, modals = it.modals.copy(nicknameTargetPeer = null)) }
}

fun MainViewModel.togglePeerMuted(peerId: String) {
    val next = _ui.value.mutedPeerIds.toMutableSet()
    if (peerId in next) next.remove(peerId) else next.add(peerId)
    prefs.saveMutedPeerIds(next)
    _ui.update { it.copy(mutedPeerIds = next) }
}

fun MainViewModel.setDownloadTreeUri(uri: Uri) {
    val docId = runCatching { DocumentsContract.getTreeDocumentId(uri) }.getOrNull() ?: "Selected Folder"
    val label = docId.substringAfterLast(":").ifBlank { "Custom Folder" }
    prefs.setDownloadFolder(uri.toString(), label)
    _ui.update { it.copy(downloadTreeUri = uri.toString(), downloadFolderLabel = label) }
    showToast("Download folder set to $label")
}

fun MainViewModel.clearAllLocalChats() {
    viewModelScope.launch(Dispatchers.IO) {
        repo.clearAllChatData()
    }
    _ui.update {
        it.copy(
            directMessages = emptyMap(),
            groupMessages = emptyMap(),
            groups = it.groups.filter { g -> g.id == "group-broadcast" },
            selectedPeerId = null,
            selectedGroupId = null
        )
    }
    showToast("Cleared local chat history")
}

fun MainViewModel.updateModals(transform: (ActiveModalState) -> ActiveModalState) {
    _ui.update { it.copy(modals = transform(it.modals)) }
}

fun MainViewModel.acceptPendingActivity() {
    val req = _ui.value.modals.pendingActivityRequest ?: return
    _ui.update { it.copy(modals = it.modals.copy(pendingActivityRequest = null)) }
    val dest = when (req.activity) {
        GroupActivityKey.CLIPBOARD -> FeatureDestination.CLIPBOARD
        GroupActivityKey.MULTICAM -> FeatureDestination.MULTI_CAM
        GroupActivityKey.LIGHTSHOW -> FeatureDestination.LIGHT_SYNC
        GroupActivityKey.SYNCMUSIC -> FeatureDestination.SYNC_MUSIC
        GroupActivityKey.WATCHPARTY -> FeatureDestination.WATCH_PARTY
        GroupActivityKey.CCTV -> FeatureDestination.CCTV_ROOM
    }
    openFeature(dest)
}

fun MainViewModel.dismissPendingActivity() {
    _ui.update { it.copy(modals = it.modals.copy(pendingActivityRequest = null)) }
}
