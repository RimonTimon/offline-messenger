package com.offlineconnect.hub.viewmodel

import com.offlineconnect.hub.model.CanvasStroke
import com.offlineconnect.hub.model.DirectMessage
import com.offlineconnect.hub.model.FileTransfer
import com.offlineconnect.hub.model.GroupCallParticipant
import com.offlineconnect.hub.model.GroupCallRoomSnapshot
import com.offlineconnect.hub.model.GroupMessage
import com.offlineconnect.hub.model.GroupRoom
import com.offlineconnect.hub.model.LightShowConfig
import com.offlineconnect.hub.model.MultiCamMediaItem
import com.offlineconnect.hub.model.MultiCamParticipant
import com.offlineconnect.hub.model.NetworkInfo
import com.offlineconnect.hub.model.Peer
import com.offlineconnect.hub.model.ReplySnippet
import com.offlineconnect.hub.model.SyncMusicPlaybackState
import com.offlineconnect.hub.model.SyncMusicTrack
import com.offlineconnect.hub.model.VideoWallConfig
import com.offlineconnect.hub.model.VideoWallPlaybackState
import com.offlineconnect.hub.model.VideoWallVideo
import com.offlineconnect.hub.model.VoiceNote
import com.offlineconnect.hub.model.WatchPartyPlaybackState
import com.offlineconnect.hub.model.WatchPartyReaction
import com.offlineconnect.hub.model.WatchPartyVideo
import org.json.JSONArray
import org.json.JSONObject

object JsonParsers {
    fun parsePeer(obj: JSONObject): Peer {
        val name = obj.optString("name", "Peer")
        return Peer(
            id = obj.optString("id", ""),
            name = name,
            shortName = obj.optString("shortName", name.take(14)),
            initials = obj.optString("initials", name.take(2).uppercase().ifEmpty { "P" }),
            accentColor = obj.optString("accentColor", "#007AFF"),
            avatarUrl = obj.optString("avatarUrl", "").takeIf { it.isNotBlank() && it != "null" },
            ipAddress = obj.optString("ipAddress", "192.168.43.1"),
            deviceType = obj.optString("deviceType", "mobile"),
            deviceModel = obj.optString("deviceModel", "Local Device"),
            online = obj.optBoolean("online", true),
            signalStrength = obj.optInt("signalStrength", 4),
            latencyMs = if (obj.has("latencyMs") && !obj.isNull("latencyMs")) obj.optInt("latencyMs") else null,
            lastSeen = obj.optString("lastSeen", "Active now")
        )
    }

    fun parseReplySnippet(obj: JSONObject?): ReplySnippet? {
        if (obj == null) return null
        val id = obj.optString("id", "")
        if (id.isBlank()) return null
        return ReplySnippet(
            id = id,
            senderName = obj.optString("senderName", "Peer"),
            text = obj.optString("text", "").takeIf { it.isNotBlank() },
            imageDataUrl = obj.optString("imageDataUrl", "").takeIf { it.isNotBlank() },
            hasVoiceNote = obj.optBoolean("hasVoiceNote", false),
            fileName = obj.optString("fileName", "").takeIf { it.isNotBlank() }
        )
    }

    fun parseVoiceNote(obj: JSONObject?): VoiceNote? {
        if (obj == null) return null
        val waveArr = obj.optJSONArray("waveform")
        val wave = buildList {
            if (waveArr != null) {
                for (i in 0 until waveArr.length()) {
                    add(waveArr.optDouble(i, 0.3).toFloat().coerceIn(0.08f, 1f))
                }
            }
        }
        return VoiceNote(
            id = obj.optString("id", "vn-${System.currentTimeMillis()}"),
            audioBase64 = obj.optString("audioBase64", "").takeIf { it.isNotBlank() },
            mimeType = obj.optString("mimeType", "audio/mp4"),
            durationSec = obj.optDouble("durationSec", 1.0).toFloat(),
            waveform = wave
        )
    }

    fun parseFileTransfer(obj: JSONObject?): FileTransfer? {
        if (obj == null) return null
        val id = obj.optString("id", "")
        if (id.isBlank()) return null
        return FileTransfer(
            id = id,
            name = obj.optString("name", "file.bin"),
            mimeType = obj.optString("mimeType", "application/octet-stream"),
            sizeBytes = obj.optLong("sizeBytes", 0L),
            sizeMB = obj.optDouble("sizeMB", 0.0),
            transferredMB = obj.optDouble("transferredMB", 0.0),
            speedMBps = obj.optDouble("speedMBps", 0.0),
            totalChunks = obj.optInt("totalChunks", 1).coerceAtLeast(1),
            receivedChunks = obj.optInt("receivedChunks", 0),
            status = obj.optString("status", "transferring"),
            category = obj.optString("category", "document"),
            downloadUrl = obj.optString("downloadUrl", "").takeIf { it.isNotBlank() && it != "null" },
            relayMode = obj.optString("relayMode", "chunked"),
            senderDeviceId = obj.optString("senderDeviceId", "")
        )
    }

    fun parseReactions(obj: JSONObject?): Map<String, String> {
        if (obj == null) return emptyMap()
        val map = linkedMapOf<String, String>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = obj.optString(k, "")
            if (v.isNotBlank()) map[k] = v
        }
        return map
    }

    fun parseDirectMessage(obj: JSONObject): DirectMessage {
        return DirectMessage(
            id = obj.optString("id", "dm-${System.currentTimeMillis()}"),
            threadId = obj.optString("threadId", ""),
            senderId = obj.optString("senderId", ""),
            senderName = obj.optString("senderName", "Peer"),
            text = obj.optString("text", "").takeIf { it.isNotBlank() && it != "null" },
            imageDataUrl = obj.optString("imageDataUrl", "").takeIf { it.isNotBlank() && it != "null" },
            imageName = obj.optString("imageName", "").takeIf { it.isNotBlank() && it != "null" },
            voiceNote = parseVoiceNote(obj.optJSONObject("voiceNote")),
            fileTransfer = parseFileTransfer(obj.optJSONObject("fileTransfer")),
            replyTo = parseReplySnippet(obj.optJSONObject("replyTo")),
            reactions = parseReactions(obj.optJSONObject("reactions")),
            forwarded = obj.optBoolean("forwarded", false),
            pinned = obj.optBoolean("pinned", false),
            timestamp = obj.optString("timestamp", ""),
            createdAt = obj.optLong("createdAt", System.currentTimeMillis()),
            status = obj.optString("status", "delivered")
        )
    }

    fun parseGroup(obj: JSONObject): GroupRoom {
        val membersArr = obj.optJSONArray("memberIds")
        val memberIds = buildList {
            if (membersArr != null) {
                for (i in 0 until membersArr.length()) {
                    membersArr.optString(i, "").takeIf { it.isNotBlank() }?.let { add(it) }
                }
            }
        }
        return GroupRoom(
            id = obj.optString("id", "group-broadcast"),
            name = obj.optString("name", "Hangout"),
            description = obj.optString("description", ""),
            accentColor = obj.optString("accentColor", "#0D7A72"),
            avatarUrl = obj.optString("avatarUrl", "").takeIf { it.isNotBlank() && it != "null" },
            memberIds = memberIds,
            createdBy = obj.optString("createdBy", "system"),
            createdAt = obj.optLong("createdAt", 0L),
            pinned = obj.optBoolean("pinned", false)
        )
    }

    fun parseGroupMessage(obj: JSONObject): GroupMessage {
        return GroupMessage(
            id = obj.optString("id", "gm-${System.currentTimeMillis()}"),
            groupId = obj.optString("groupId", "group-broadcast"),
            senderId = obj.optString("senderId", ""),
            senderName = obj.optString("senderName", "Peer"),
            senderColor = obj.optString("senderColor", "#007AFF"),
            text = obj.optString("text", "").takeIf { it.isNotBlank() && it != "null" },
            imageDataUrl = obj.optString("imageDataUrl", "").takeIf { it.isNotBlank() && it != "null" },
            imageName = obj.optString("imageName", "").takeIf { it.isNotBlank() && it != "null" },
            voiceNote = parseVoiceNote(obj.optJSONObject("voiceNote")),
            fileTransfer = parseFileTransfer(obj.optJSONObject("fileTransfer")),
            replyTo = parseReplySnippet(obj.optJSONObject("replyTo")),
            reactions = parseReactions(obj.optJSONObject("reactions")),
            forwarded = obj.optBoolean("forwarded", false),
            pinned = obj.optBoolean("pinned", false),
            timestamp = obj.optString("timestamp", ""),
            createdAt = obj.optLong("createdAt", System.currentTimeMillis())
        )
    }

    fun parseCanvasStroke(obj: JSONObject): CanvasStroke? {
        val id = obj.optString("id", "").ifBlank { "st-${System.currentTimeMillis()}" }
        val ptsArr = obj.optJSONArray("points") ?: return null
        val pts = mutableListOf<Float>()
        for (i in 0 until ptsArr.length()) {
            val item = ptsArr.opt(i)
            if (item is JSONObject) {
                pts.add(item.optDouble("x", 0.0).toFloat())
                pts.add(item.optDouble("y", 0.0).toFloat())
            } else {
                pts.add(ptsArr.optDouble(i, 0.0).toFloat())
            }
        }
        return CanvasStroke(
            id = id,
            room = obj.optString("room", "main-board"),
            points = pts,
            color = obj.optString("color", "#007AFF"),
            width = obj.optDouble("width", 0.008).toFloat(),
            tool = obj.optString("tool", "pen"),
            authorId = obj.optString("authorId", "")
        )
    }

    fun parseMultiCamParticipant(obj: JSONObject): MultiCamParticipant {
        val name = obj.optString("peerName", obj.optString("name", "Camera"))
        val initials = name.trim().split(Regex("\\s+")).take(2).mapNotNull { it.firstOrNull()?.uppercaseChar() }.joinToString("").ifEmpty { "C" }
        return MultiCamParticipant(
            peerId = obj.optString("peerId", ""),
            name = name,
            initials = initials,
            accentColor = obj.optString("accentColor", "#007AFF"),
            armed = obj.optBoolean("ready", obj.optBoolean("armed", true)),
            isRecording = obj.optBoolean("recording", obj.optBoolean("isRecording", false))
        )
    }

    fun parseMultiCamCapture(obj: JSONObject): MultiCamMediaItem {
        return MultiCamMediaItem(
            id = obj.optString("id", "mc-${System.currentTimeMillis()}"),
            peerId = obj.optString("peerId", ""),
            peerName = obj.optString("peerName", "Camera"),
            kind = obj.optString("kind", "photo"),
            dataUrl = obj.optString("dataUrl", "").takeIf { it.isNotBlank() },
            mimeType = obj.optString("mimeType", "image/jpeg"),
            createdAt = obj.optLong("createdAt", System.currentTimeMillis())
        )
    }

    fun parseLightShowConfig(obj: JSONObject): LightShowConfig {
        val colorsArr = obj.optJSONArray("customColors")
        val customColors = buildList {
            if (colorsArr != null) {
                for (i in 0 until colorsArr.length()) {
                    colorsArr.optString(i, "").takeIf { it.isNotBlank() }?.let { add(it) }
                }
            }
        }.ifEmpty { listOf("#FF1744", "#00E5FF", "#FFEA00", "#D500F9") }
        return LightShowConfig(
            active = obj.optBoolean("active", false),
            mode = obj.optString("mode", "rainbow"),
            solidColor = obj.optString("solidColor", "#007AFF"),
            speed = obj.optInt("speed", 5),
            torchEnabled = obj.optBoolean("torchEnabled", true),
            waveSync = obj.optBoolean("waveSync", false),
            customColors = customColors,
            customPattern = obj.optString("customPattern", "smooth"),
            startedAtServerMs = obj.optLong("startedAtServerMs", 0L),
            hostDeviceId = obj.optString("hostDeviceId", "").takeIf { it.isNotBlank() && it != "null" }
        )
    }

    fun parseSyncMusicState(obj: JSONObject): SyncMusicPlaybackState {
        val trackObj = obj.optJSONObject("track")
        val track = if (trackObj != null) {
            SyncMusicTrack(
                trackId = trackObj.optString("trackId", ""),
                title = trackObj.optString("title", "Track"),
                mimeType = trackObj.optString("mimeType", "audio/mpeg"),
                sizeBytes = trackObj.optLong("sizeBytes", 0L),
                durationSec = trackObj.optDouble("durationSec", 0.0),
                totalChunks = trackObj.optInt("totalChunks", 0),
                isBuiltInBeat = trackObj.optBoolean("isBuiltInBeat", false),
                bpm = trackObj.optInt("bpm", 124)
            )
        } else null
        val readyArr = obj.optJSONArray("readyPeerIds")
        val readyIds = buildList {
            if (readyArr != null) {
                for (i in 0 until readyArr.length()) {
                    readyArr.optString(i, "").takeIf { it.isNotBlank() }?.let { add(it) }
                }
            }
        }
        return SyncMusicPlaybackState(
            track = track,
            playing = obj.optBoolean("playing", false),
            startAtServerMs = obj.optLong("startAtServerMs", 0L),
            offsetSec = obj.optDouble("offsetSec", 0.0),
            updatedAtServerMs = obj.optLong("updatedAtServerMs", 0L),
            hostDeviceId = obj.optString("hostDeviceId", "").takeIf { it.isNotBlank() && it != "null" },
            readyPeerIds = readyIds,
            masterVolume = obj.optDouble("masterVolume", 0.9)
        )
    }

    fun parseWatchPartyState(obj: JSONObject): WatchPartyPlaybackState {
        val vidObj = obj.optJSONObject("video")
        val video = if (vidObj != null) {
            WatchPartyVideo(
                videoId = vidObj.optString("videoId", ""),
                title = vidObj.optString("title", "Local Video"),
                mimeType = vidObj.optString("mimeType", "video/mp4"),
                sizeBytes = vidObj.optLong("sizeBytes", 0L),
                durationSec = vidObj.optDouble("durationSec", 0.0),
                streamPath = vidObj.optString("streamPath", "")
            )
        } else null
        val readyArr = obj.optJSONArray("readyPeerIds")
        val readyIds = buildList {
            if (readyArr != null) {
                for (i in 0 until readyArr.length()) {
                    readyArr.optString(i, "").takeIf { it.isNotBlank() }?.let { add(it) }
                }
            }
        }
        return WatchPartyPlaybackState(
            video = video,
            playing = obj.optBoolean("playing", false),
            startAtServerMs = obj.optLong("startAtServerMs", 0L),
            offsetSec = obj.optDouble("offsetSec", 0.0),
            playbackRate = obj.optDouble("playbackRate", 1.0),
            updatedAtServerMs = obj.optLong("updatedAtServerMs", 0L),
            hostDeviceId = obj.optString("hostDeviceId", "").takeIf { it.isNotBlank() && it != "null" },
            readyPeerIds = readyIds
        )
    }

    fun parseWatchReaction(obj: JSONObject): WatchPartyReaction {
        return WatchPartyReaction(
            id = obj.optString("id", "wr-${System.currentTimeMillis()}"),
            emoji = obj.optString("emoji", "🔥"),
            senderId = obj.optString("senderId", ""),
            senderName = obj.optString("senderName", "Peer"),
            createdAt = obj.optLong("createdAt", System.currentTimeMillis())
        )
    }

    fun parseVideoWallConfig(obj: JSONObject?): VideoWallConfig {
        if (obj == null) return VideoWallConfig()
        val assignObj = obj.optJSONObject("assignments")
        val assignments = buildMap {
            if (assignObj != null) {
                val keys = assignObj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val idx = key.toIntOrNull() ?: continue
                    val devId = assignObj.optString(key, "")
                    if (devId.isNotBlank() && devId != "null") put(idx, devId)
                }
            }
        }
        return VideoWallConfig(
            cols = obj.optInt("cols", 2).coerceIn(1, 4),
            rows = obj.optInt("rows", 1).coerceIn(1, 4),
            orientation = obj.optString("orientation", "landscape").let {
                if (it == "portrait") "portrait" else "landscape"
            },
            bezelPercent = obj.optDouble("bezelPercent", 2.0).coerceIn(0.0, 8.0),
            deliveryMode = obj.optString("deliveryMode", "auto").let {
                when (it) {
                    "precache", "live" -> it
                    else -> "auto"
                }
            },
            includeHostAsTile = obj.optBoolean("includeHostAsTile", false),
            audioMode = obj.optString("audioMode", "host").let {
                when (it) {
                    "host", "tile", "all", "muted" -> it
                    else -> "host"
                }
            },
            audioTileIndex = obj.optInt("audioTileIndex", 0).coerceAtLeast(0),
            assignments = assignments
        )
    }

    fun videoWallConfigToJson(config: VideoWallConfig): JSONObject {
        val assignObj = JSONObject()
        config.assignments.forEach { (idx, devId) ->
            if (devId.isNotBlank()) assignObj.put(idx.toString(), devId)
        }
        return JSONObject()
            .put("cols", config.cols.coerceIn(1, 4))
            .put("rows", config.rows.coerceIn(1, 4))
            .put("orientation", config.orientation)
            .put("bezelPercent", config.bezelPercent.coerceIn(0.0, 8.0))
            .put("deliveryMode", config.deliveryMode)
            .put("includeHostAsTile", config.includeHostAsTile)
            .put("audioMode", config.audioMode)
            .put("audioTileIndex", config.audioTileIndex.coerceAtLeast(0))
            .put("assignments", assignObj)
    }

    fun parseVideoWallState(obj: JSONObject): VideoWallPlaybackState {
        val vidObj = obj.optJSONObject("video")
        val video = if (vidObj != null) {
            VideoWallVideo(
                videoId = vidObj.optString("videoId", ""),
                title = vidObj.optString("title", "Video Wall"),
                mimeType = vidObj.optString("mimeType", "video/mp4"),
                sizeBytes = vidObj.optLong("sizeBytes", 0L),
                durationSec = vidObj.optDouble("durationSec", 0.0),
                streamPath = vidObj.optString("streamPath", "")
            )
        } else null

        fun parseStringArray(arr: JSONArray?): List<String> = buildList {
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    arr.optString(i, "").takeIf { it.isNotBlank() && it != "null" }?.let { add(it) }
                }
            }
        }

        return VideoWallPlaybackState(
            video = video,
            config = parseVideoWallConfig(obj.optJSONObject("config")),
            playing = obj.optBoolean("playing", false),
            startAtServerMs = obj.optLong("startAtServerMs", 0L),
            offsetSec = obj.optDouble("offsetSec", 0.0),
            playbackRate = obj.optDouble("playbackRate", 1.0),
            updatedAtServerMs = obj.optLong("updatedAtServerMs", 0L),
            hostDeviceId = obj.optString("hostDeviceId", "").takeIf { it.isNotBlank() && it != "null" },
            joinedPeerIds = parseStringArray(obj.optJSONArray("joinedPeerIds")),
            readyPeerIds = parseStringArray(obj.optJSONArray("readyPeerIds"))
        )
    }

    fun parseGroupCallRoom(obj: JSONObject): GroupCallRoomSnapshot {
        val pArr = obj.optJSONArray("participants")
        val parts = buildList {
            if (pArr != null) {
                for (i in 0 until pArr.length()) {
                    val po = pArr.optJSONObject(i) ?: continue
                    add(
                        GroupCallParticipant(
                            peerId = po.optString("peerId", ""),
                            name = po.optString("name", "Member"),
                            initials = po.optString("initials", "M"),
                            accentColor = po.optString("accentColor", "#007AFF"),
                            avatarUrl = po.optString("avatarUrl", "").takeIf { it.isNotBlank() && it != "null" },
                            muted = po.optBoolean("muted", false),
                            videoEnabled = po.optBoolean("videoEnabled", true),
                            screenSharing = po.optBoolean("screenSharing", false),
                            joinedAt = po.optLong("joinedAt", System.currentTimeMillis())
                        )
                    )
                }
            }
        }
        return GroupCallRoomSnapshot(
            groupId = obj.optString("groupId", ""),
            groupName = obj.optString("groupName", "Hangout"),
            startedByPeerId = obj.optString("startedBy", obj.optString("startedByPeerId", "")),
            startedByName = obj.optString("startedByName", "Member"),
            startedAt = obj.optLong("startedAt", System.currentTimeMillis()),
            participants = parts
        )
    }

    fun parseNetworkInfo(obj: JSONObject): NetworkInfo {
        val ipsArr = obj.optJSONArray("allIps")
        val ips = buildList {
            if (ipsArr != null) {
                for (i in 0 until ipsArr.length()) {
                    ipsArr.optString(i, "").takeIf { it.isNotBlank() }?.let { add(it) }
                }
            }
        }
        return NetworkInfo(
            ip = obj.optString("ip", "192.168.43.1"),
            hostIp = obj.optString("ip", "192.168.43.1"),
            port = obj.optInt("port", 8443),
            wsPort = obj.optInt("wsPort", 8443),
            url = obj.optString("url", "https://192.168.43.1:8443"),
            httpsUrl = obj.optString("httpsUrl", obj.optString("url", "")),
            httpUrl = obj.optString("httpUrl", "http://192.168.43.1:8080"),
            wsUrl = obj.optString("wsUrl", "wss://192.168.43.1:8443/ws"),
            interfaceName = obj.optString("interfaceName", "hotspot"),
            tlsEnabled = obj.optBoolean("tlsEnabled", false),
            certFingerprint = if (obj.optBoolean("tlsEnabled", false)) "Local TLS (PKCS12)" else "HTTP Mode",
            allIps = ips.ifEmpty { listOf(obj.optString("ip", "192.168.43.1")) }
        )
    }

    fun replyToJson(reply: ReplySnippet?): JSONObject? {
        if (reply == null) return null
        val label = reply.text ?: when {
            reply.hasVoiceNote -> "Voice message"
            reply.fileName != null -> "File: ${reply.fileName}"
            reply.imageDataUrl != null -> "Photo"
            else -> "Message"
        }
        return JSONObject()
            .put("id", reply.id)
            .put("senderName", reply.senderName)
            .put("text", label)
    }

    fun groupToJson(g: GroupRoom): JSONObject = JSONObject()
        .put("id", g.id)
        .put("name", g.name)
        .put("description", g.description)
        .put("accentColor", g.accentColor)
        .put("createdBy", g.createdBy)
        .put("createdAt", g.createdAt)
        .put("pinned", g.pinned)
        .put("memberIds", JSONArray(g.memberIds))
}
