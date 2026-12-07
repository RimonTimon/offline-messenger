package com.offlineconnect.hub.viewmodel

import android.app.Application
import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.lifecycle.viewModelScope
import com.offlineconnect.hub.engines.VideoWallEngine
import com.offlineconnect.hub.model.DeviceRole
import com.offlineconnect.hub.model.GroupActivityKey
import com.offlineconnect.hub.model.PendingActivityRequest
import com.offlineconnect.hub.model.VideoWallConfig
import com.offlineconnect.hub.model.VideoWallPlaybackState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

internal fun MainViewModel.handleVideoWallEvent(event: String, data: JSONObject) {
    when (event) {
        "videowall:state" -> {
            val stObj = data.optJSONObject("state") ?: data
            val prevVideoId = _ui.value.videoWallState.video?.videoId
            val next = JsonParsers.parseVideoWallState(stObj)
            val videoChanged = next.video?.videoId != prevVideoId
            if (videoChanged) {
                videoWallCacheJob?.cancel()
                videoWallCacheJob = null
                _ui.update {
                    it.copy(
                        videoWallState = next,
                        videoWallCacheProgress = null,
                        videoWallCachedFilePath = null
                    )
                }
                if (next.video != null) {
                    maybeStartVideoWallPreCache(next)
                }
            } else {
                _ui.update { it.copy(videoWallState = next) }
                val activeCached = _ui.value.videoWallCachedFilePath
                val activeTiles = next.config.assignments.values.distinct().size.coerceAtLeast(next.joinedPeerIds.size)
                val wantsPreCache = VideoWallEngine.shouldUsePreCache(next.config, activeTiles)
                if (!wantsPreCache && videoWallCacheJob != null) {
                    videoWallCacheJob?.cancel()
                    videoWallCacheJob = null
                    _ui.update { it.copy(videoWallCacheProgress = null) }
                } else if (next.video != null && wantsPreCache && activeCached == null && videoWallCacheJob == null) {
                    maybeStartVideoWallPreCache(next)
                }
            }
        }

        "videowall:invited" -> {
            val hostName = data.optString("hostName", "Host")
            val title = data.optString("videoTitle", "Video Wall")
            if (_ui.value.activeFeature != FeatureDestination.VIDEO_WALL) {
                _ui.update {
                    it.copy(
                        modals = it.modals.copy(
                            pendingActivityRequest = PendingActivityRequest(
                                activity = GroupActivityKey.VIDEOWALL,
                                hostName = hostName,
                                title = title
                            )
                        )
                    )
                }
            }
        }

        "videowall:flash" -> {
            val tileIndex = data.optInt("tileIndex", -1)
            val until = System.currentTimeMillis() + 1400L
            _ui.update { it.copy(videoWallFlashUntilMs = until) }
            if (tileIndex >= 0) {
                showToast("Screen Tile #${tileIndex + 1} highlighted")
            }
        }
    }
}

fun MainViewModel.openVideoWallFeature() {
    _ui.update {
        it.copy(
            activeFeature = FeatureDestination.VIDEO_WALL,
            selectedPeerId = null,
            selectedGroupId = null
        )
    }
    ws.emit("videowall:join")
    ws.emit("videowall:sync_request")
    syncVideoWallClockBurst()
}

fun MainViewModel.leaveVideoWallFeature() {
    videoWallCacheJob?.cancel()
    videoWallCacheJob = null
    ws.emit("videowall:leave")
}

fun MainViewModel.syncVideoWallClockBurst() {
    viewModelScope.launch {
        repeat(5) { idx ->
            ws.emit("clock:ping", JSONObject().put("clientSendMs", System.currentTimeMillis()))
            if (idx < 4) delay(75L)
        }
    }
}

internal val MainViewModel.isVideoWallHost: Boolean
    get() = _ui.value.role == DeviceRole.HOST || (_ui.value.role != DeviceRole.USER && _ui.value.isHostVerified)

fun MainViewModel.setVideoWallVideoUri(uri: Uri) {
    if (!isVideoWallHost) {
        showToast("Only the Host can choose the Video Wall movie")
        return
    }
    viewModelScope.launch(Dispatchers.IO) {
        val meta = bridge.readPickedFileMeta(uri)
        val videoId = "vw-${UUID.randomUUID().toString().take(8)}"
        val durSec = runCatching {
            val mmr = MediaMetadataRetriever()
            try {
                mmr.setDataSource(getApplication(), uri)
                val ms = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                ms / 1000.0
            } finally {
                runCatching { mmr.release() }
            }
        }.getOrDefault(0.0)

        bridge.setVideoWallVideo(videoId, uri, meta.mimeType, meta.sizeBytes)
        _ui.update { it.copy(videoWallCacheProgress = null, videoWallCachedFilePath = null) }

        ws.emit(
            "videowall:video_set",
            JSONObject()
                .put("videoId", videoId)
                .put("title", meta.name.substringBeforeLast(".").ifBlank { "Video Wall" })
                .put("mimeType", meta.mimeType)
                .put("sizeBytes", meta.sizeBytes)
                .put("durationSec", durSec)
        )
    }
}

fun MainViewModel.maybeStartVideoWallPreCache(state: VideoWallPlaybackState = _ui.value.videoWallState) {
    val video = state.video ?: return
    if (isVideoWallHost) return // Host reads its local ContentResolver URI directly

    val activeTiles = state.config.assignments.values.distinct().size.coerceAtLeast(state.joinedPeerIds.size)
    if (!VideoWallEngine.shouldUsePreCache(state.config, activeTiles)) {
        return
    }
    if (video.streamPath.isBlank()) return

    val cacheDir = File(getApplication<Application>().cacheDir, "videowall").apply { mkdirs() }
    val targetFile = File(cacheDir, "${video.videoId}.mp4")

    // Clean stale cached files from prior Video Wall sessions to protect device storage
    cacheDir.listFiles()?.forEach { f ->
        if (f.name != "${video.videoId}.mp4") {
            runCatching { f.delete() }
        }
    }

    // Reuse valid cached movie immediately
    if (video.sizeBytes > 0L && targetFile.exists() && targetFile.length() == video.sizeBytes) {
        _ui.update { it.copy(videoWallCachedFilePath = targetFile.absolutePath, videoWallCacheProgress = 1f) }
        notifyVideoWallTileReady(video.videoId)
        return
    }

    videoWallCacheJob?.cancel()
    videoWallCacheJob = viewModelScope.launch(Dispatchers.IO) {
        _ui.update { it.copy(videoWallCacheProgress = 0.01f, videoWallCachedFilePath = null) }
        val ok = runCatching {
            val base = _ui.value.localMediaBaseUrl.trimEnd('/')
            val conn = (URL("$base${video.streamPath}").openConnection() as HttpURLConnection).apply {
                connectTimeout = 8000
                readTimeout = 20000
            }
            try {
                val total = conn.contentLengthLong.takeIf { it > 0L } ?: video.sizeBytes.coerceAtLeast(1L)
                val tmpFile = File(cacheDir, "${video.videoId}.tmp")
                var downloaded = 0L
                var lastEmitMs = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(tmpFile).use { output ->
                        val buf = ByteArray(256 * 1024)
                        while (isActive) {
                            val read = input.read(buf)
                            if (read <= 0) break
                            output.write(buf, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            if (now - lastEmitMs >= 120L) {
                                lastEmitMs = now
                                val frac = (downloaded.toFloat() / total.toFloat()).coerceIn(0.01f, 0.99f)
                                _ui.update { it.copy(videoWallCacheProgress = frac) }
                            }
                        }
                        output.flush()
                    }
                }
                if (!isActive) {
                    tmpFile.delete()
                    return@runCatching false
                }
                if (targetFile.exists()) targetFile.delete()
                tmpFile.renameTo(targetFile)
                true
            } finally {
                conn.disconnect()
            }
        }.getOrDefault(false)

        if (ok && targetFile.exists()) {
            _ui.update { it.copy(videoWallCachedFilePath = targetFile.absolutePath, videoWallCacheProgress = 1f) }
            notifyVideoWallTileReady(video.videoId)
        } else {
            _ui.update { it.copy(videoWallCacheProgress = null, videoWallCachedFilePath = null) }
        }
    }
}

fun MainViewModel.notifyVideoWallTileReady(videoId: String) {
    if (videoId.isBlank()) return
    ws.emit("videowall:peer_ready", JSONObject().put("videoId", videoId))
}

fun MainViewModel.updateVideoWallConfig(config: VideoWallConfig) {
    if (!isVideoWallHost) return
    // Optimistically update local state for snappy UI responsiveness
    _ui.update { it.copy(videoWallState = it.videoWallState.copy(config = config)) }
    ws.emit("videowall:config_update", JSONObject().put("config", JsonParsers.videoWallConfigToJson(config)))
}

fun MainViewModel.assignDeviceToVideoWallTile(tileIndex: Int, deviceId: String?) {
    if (!isVideoWallHost) return
    val cur = _ui.value.videoWallState.config
    val nextMap = cur.assignments.toMutableMap()
    if (deviceId.isNullOrBlank()) {
        nextMap.remove(tileIndex)
    } else {
        // Ensure each device occupies at most one tile slot cleanly
        nextMap.entries.removeAll { it.value == deviceId }
        nextMap[tileIndex] = deviceId
    }
    updateVideoWallConfig(cur.copy(assignments = nextMap))
}

fun MainViewModel.autoArrangeVideoWallGrid() {
    if (!isVideoWallHost) return
    val state = _ui.value
    val cfg = state.videoWallState.config
    val onlinePeerIds = state.peers.filter { it.online }.map { it.id }
    val candidates = buildList {
        if (cfg.includeHostAsTile) add(state.profile.deviceId)
        addAll(onlinePeerIds)
    }.distinct()

    val (cols, rows) = VideoWallEngine.suggestGridForCount(candidates.size.coerceAtLeast(2))
    val totalSlots = cols * rows
    val assignments = buildMap {
        candidates.take(totalSlots).forEachIndexed { idx, id -> put(idx, id) }
    }
    updateVideoWallConfig(cfg.copy(cols = cols, rows = rows, assignments = assignments))
}

fun MainViewModel.videoWallPlay(offsetSec: Double, rate: Double = 1.0) {
    syncVideoWallClockBurst()
    ws.emit(
        "videowall:play",
        JSONObject()
            .put("offsetSec", offsetSec.coerceAtLeast(0.0))
            .put("playbackRate", rate)
            .put("leadMs", 500)
    )
}

fun MainViewModel.videoWallPause(offsetSec: Double) =
    ws.emit("videowall:pause", JSONObject().put("offsetSec", offsetSec.coerceAtLeast(0.0)))

fun MainViewModel.videoWallSeek(offsetSec: Double) =
    ws.emit("videowall:seek", JSONObject().put("offsetSec", offsetSec.coerceAtLeast(0.0)))

fun MainViewModel.videoWallRate(rate: Double, offsetSec: Double) =
    ws.emit("videowall:rate", JSONObject().put("playbackRate", rate).put("offsetSec", offsetSec.coerceAtLeast(0.0)))

fun MainViewModel.videoWallResync(offsetSec: Double) {
    syncVideoWallClockBurst()
    val playing = _ui.value.videoWallState.playing
    if (playing) {
        videoWallPlay(offsetSec, _ui.value.videoWallState.playbackRate)
    } else {
        videoWallSeek(offsetSec)
    }
    showToast("Re-syncing all wall screens...")
}

fun MainViewModel.videoWallFlashTile(tileIndex: Int, peerId: String) {
    if (!isVideoWallHost || peerId.isBlank()) return
    if (peerId == _ui.value.profile.deviceId) {
        _ui.update { it.copy(videoWallFlashUntilMs = System.currentTimeMillis() + 1400L) }
    } else {
        ws.emit(
            "videowall:flash_tile",
            JSONObject().put("tileIndex", tileIndex).put("targetPeerId", peerId)
        )
    }
}

fun MainViewModel.videoWallInviteAllPeers() {
    val targetIds = _ui.value.peers.filter { it.online }.map { it.id }
    ws.emit("videowall:invite", JSONObject().put("targetPeerIds", JSONArray(targetIds)))
    showToast("Invited ${targetIds.size} peer(s) to Video Wall")
}

fun MainViewModel.videoWallClear() {
    videoWallCacheJob?.cancel()
    videoWallCacheJob = null
    bridge.clearVideoWallVideo()
    _ui.update { it.copy(videoWallCacheProgress = null, videoWallCachedFilePath = null) }
    ws.emit("videowall:clear")
}
