package com.offlineconnect.hub.model

import kotlinx.serialization.Serializable

enum class DeviceRole { HOST, USER }

enum class NavTab { CHATS, FEATURES, SETTINGS }

@Serializable
data class UserProfile(
    val deviceId: String,
    val nickname: String,
    val avatarColor: String,
    val avatarUrl: String? = null,
    val readReceiptsEnabled: Boolean = true,
    val deviceType: String = "mobile",
    val deviceModel: String = "Android Phone"
)

@Serializable
data class Peer(
    val id: String,
    val name: String,
    val shortName: String,
    val initials: String,
    val accentColor: String,
    val avatarUrl: String? = null,
    val ipAddress: String = "192.168.43.1",
    val deviceType: String = "mobile",
    val deviceModel: String = "Android Phone",
    val online: Boolean = true,
    val signalStrength: Int = 4,
    val latencyMs: Int? = null,
    val lastSeen: String = "Active now",
    val unreadCount: Int = 0,
    val muted: Boolean = false
)

@Serializable
data class ReplySnippet(
    val id: String,
    val senderName: String,
    val text: String? = null,
    val imageDataUrl: String? = null,
    val hasVoiceNote: Boolean = false,
    val fileName: String? = null
)

@Serializable
data class VoiceNote(
    val id: String,
    val audioBase64: String? = null,
    val mimeType: String = "audio/mp4",
    val durationSec: Float = 1f,
    val waveform: List<Float> = emptyList(),
    val localFilePath: String? = null
)

@Serializable
data class FileTransfer(
    val id: String,
    val name: String,
    val mimeType: String = "application/octet-stream",
    val sizeBytes: Long = 0L,
    val sizeMB: Double = 0.0,
    val transferredMB: Double = 0.0,
    val speedMBps: Double = 0.0,
    val totalChunks: Int = 1,
    val receivedChunks: Int = 0,
    val status: String = "transferring", // transferring | paused | completed | error
    val category: String = "document",   // archive | video | map | document | firmware | image
    val downloadUrl: String? = null,
    val localFilePath: String? = null,
    val relayMode: String = "chunked",
    val senderDeviceId: String = ""
)

@Serializable
data class DirectMessage(
    val id: String,
    val threadId: String,
    val senderId: String,
    val senderName: String,
    val text: String? = null,
    val imageDataUrl: String? = null,
    val imageName: String? = null,
    val voiceNote: VoiceNote? = null,
    val fileTransfer: FileTransfer? = null,
    val replyTo: ReplySnippet? = null,
    val reactions: Map<String, String> = emptyMap(),
    val forwarded: Boolean = false,
    val pinned: Boolean = false,
    val timestamp: String = "",
    val createdAt: Long = System.currentTimeMillis(),
    val status: String = "delivered" // queued | sent | delivered | read
)

@Serializable
data class GroupRoom(
    val id: String,
    val name: String,
    val description: String = "",
    val accentColor: String = "#007AFF",
    val avatarUrl: String? = null,
    val memberIds: List<String> = emptyList(),
    val createdBy: String = "system",
    val createdAt: Long = 0L,
    val pinned: Boolean = false,
    val unreadCount: Int = 0
)

@Serializable
data class GroupMessage(
    val id: String,
    val groupId: String,
    val senderId: String,
    val senderName: String,
    val senderColor: String = "#007AFF",
    val text: String? = null,
    val imageDataUrl: String? = null,
    val imageName: String? = null,
    val voiceNote: VoiceNote? = null,
    val fileTransfer: FileTransfer? = null,
    val replyTo: ReplySnippet? = null,
    val reactions: Map<String, String> = emptyMap(),
    val forwarded: Boolean = false,
    val pinned: Boolean = false,
    val timestamp: String = "",
    val createdAt: Long = System.currentTimeMillis()
)

@Serializable
data class CanvasStroke(
    val id: String,
    val room: String = "main-board",
    val points: List<Float> = emptyList(), // flat x,y normalized [0..1]
    val color: String = "#007AFF",
    val width: Float = 0.008f,
    val tool: String = "pen", // pen | eraser
    val authorId: String = ""
)

@Serializable
data class MultiCamParticipant(
    val peerId: String,
    val name: String,
    val initials: String = "P",
    val accentColor: String = "#007AFF",
    val armed: Boolean = false,
    val isRecording: Boolean = false
)

@Serializable
data class MultiCamMediaItem(
    val id: String,
    val peerId: String,
    val peerName: String,
    val kind: String = "photo", // photo | video
    val dataUrl: String? = null,
    val mimeType: String = "image/jpeg",
    val createdAt: Long = System.currentTimeMillis()
)

@Serializable
data class LightShowConfig(
    val active: Boolean = false,
    val mode: String = "rainbow", // solid | rainbow | strobe | music | custom
    val solidColor: String = "#007AFF",
    val speed: Int = 5,
    val torchEnabled: Boolean = true,
    val waveSync: Boolean = false,
    val customColors: List<String> = listOf("#FF1744", "#00E5FF", "#FFEA00", "#D500F9"),
    val customPattern: String = "smooth", // smooth | pulse | alternate
    val startedAtServerMs: Long = 0L,
    val hostDeviceId: String? = null
)

@Serializable
data class SyncMusicTrack(
    val trackId: String,
    val title: String,
    val mimeType: String = "audio/mpeg",
    val sizeBytes: Long = 0L,
    val durationSec: Double = 0.0,
    val totalChunks: Int = 0,
    val isBuiltInBeat: Boolean = false,
    val bpm: Int = 124
)

@Serializable
data class SyncMusicPlaybackState(
    val track: SyncMusicTrack? = null,
    val playing: Boolean = false,
    val startAtServerMs: Long = 0L,
    val offsetSec: Double = 0.0,
    val updatedAtServerMs: Long = 0L,
    val hostDeviceId: String? = null,
    val readyPeerIds: List<String> = emptyList(),
    val masterVolume: Double = 0.9
)

@Serializable
data class WatchPartyVideo(
    val videoId: String,
    val title: String,
    val mimeType: String = "video/mp4",
    val sizeBytes: Long = 0L,
    val durationSec: Double = 0.0,
    val streamPath: String = ""
)

@Serializable
data class WatchPartyPlaybackState(
    val video: WatchPartyVideo? = null,
    val playing: Boolean = false,
    val startAtServerMs: Long = 0L,
    val offsetSec: Double = 0.0,
    val playbackRate: Double = 1.0,
    val updatedAtServerMs: Long = 0L,
    val hostDeviceId: String? = null,
    val readyPeerIds: List<String> = emptyList()
)

@Serializable
data class WatchPartyReaction(
    val id: String,
    val emoji: String,
    val senderId: String = "",
    val senderName: String = "Peer",
    val createdAt: Long = System.currentTimeMillis()
)

@Serializable
data class VideoWallVideo(
    val videoId: String,
    val title: String,
    val mimeType: String = "video/mp4",
    val sizeBytes: Long = 0L,
    val durationSec: Double = 0.0,
    val streamPath: String = ""
)

@Serializable
data class VideoWallConfig(
    val cols: Int = 2,
    val rows: Int = 1,
    val orientation: String = "landscape", // landscape | portrait
    val bezelPercent: Double = 2.0,        // 0.0..8.0
    val deliveryMode: String = "auto",     // auto | precache | live
    val includeHostAsTile: Boolean = false,
    val audioMode: String = "host",        // host | tile | all | muted
    val audioTileIndex: Int = 0,
    val assignments: Map<Int, String> = emptyMap() // tileIndex -> deviceId
)

@Serializable
data class VideoWallPlaybackState(
    val video: VideoWallVideo? = null,
    val config: VideoWallConfig = VideoWallConfig(),
    val playing: Boolean = false,
    val startAtServerMs: Long = 0L,
    val offsetSec: Double = 0.0,
    val playbackRate: Double = 1.0,
    val updatedAtServerMs: Long = 0L,
    val hostDeviceId: String? = null,
    val joinedPeerIds: List<String> = emptyList(),
    val readyPeerIds: List<String> = emptyList()
)

@Serializable
data class ActiveCall(
    val peerId: String,
    val peerName: String,
    val peerInitials: String,
    val peerColor: String = "#007AFF",
    val peerAvatarUrl: String? = null,
    val mode: String = "video", // audio | video
    val status: String = "ringing-out", // ringing-out | connecting | connected
    val startedAtMs: Long? = null,
    val isMuted: Boolean = false,
    val isCameraOff: Boolean = false,
    val cameraFacing: String = "front",
    val isSpeakerOn: Boolean = true,
    val isScreenSharing: Boolean = false,
    val remoteScreenSharing: Boolean = false,
    val remoteMuted: Boolean = false,
    val remoteCameraOff: Boolean = false
)

@Serializable
data class IncomingCallInvite(
    val peerId: String,
    val peerName: String,
    val peerInitials: String,
    val peerAvatarUrl: String? = null,
    val mode: String = "video"
)

@Serializable
data class GroupCallParticipant(
    val peerId: String,
    val name: String,
    val initials: String = "P",
    val accentColor: String = "#007AFF",
    val avatarUrl: String? = null,
    val muted: Boolean = false,
    val videoEnabled: Boolean = true,
    val screenSharing: Boolean = false,
    val joinedAt: Long = System.currentTimeMillis()
)

@Serializable
data class GroupCallRoomSnapshot(
    val groupId: String,
    val groupName: String,
    val startedByPeerId: String = "",
    val startedByName: String = "Peer",
    val startedAt: Long = System.currentTimeMillis(),
    val participants: List<GroupCallParticipant> = emptyList()
)

data class CctvCameraFeed(
    val peerId: String,
    val peerName: String,
    val peerIp: String = "LAN",
    val peerInitials: String = "CM",
    val peerColor: String = "#007AFF",
    val status: String = "requesting", // requesting | connecting | live | paused | exited | error
    val quality: String = "grid",      // grid | focus | paused
    val signalBars: Int = 4,
    val latencyMs: Int? = null,
    val cameraFacing: String = "environment",
    val torchOn: Boolean = false,
    val torchSupported: Boolean = true,
    val errorMessage: String? = null
)

data class PendingCctvRequest(
    val hostPeerId: String,
    val hostName: String,
    val quality: String = "grid"
)

@Serializable
data class NetworkInfo(
    val ip: String = "192.168.43.1",
    val hostIp: String = "192.168.43.1",
    val port: Int = 8443,
    val wsPort: Int = 8443,
    val url: String = "https://192.168.43.1:8443",
    val httpsUrl: String = "https://192.168.43.1:8443",
    val httpUrl: String = "http://192.168.43.1:8080",
    val wsUrl: String = "wss://192.168.43.1:8443/ws",
    val interfaceName: String = "hotspot",
    val tlsEnabled: Boolean = false,
    val certFingerprint: String = "Local LAN",
    val allIps: List<String> = listOf("192.168.43.1")
)

data class OutboxRecord(
    val id: String,
    val kind: String, // "dm" | "group"
    val targetId: String,
    val payloadJson: String,
    val attempts: Int = 0,
    val createdAt: Long = System.currentTimeMillis()
)

data class ForwardablePayload(
    val text: String? = null,
    val imageDataUrl: String? = null,
    val imageName: String? = null,
    val voiceNote: VoiceNote? = null
)

enum class GroupActivityKey {
    MULTICAM, LIGHTSHOW, SYNCMUSIC, WATCHPARTY, VIDEOWALL, CCTV
}

data class PendingActivityRequest(
    val activity: GroupActivityKey,
    val hostName: String = "Host",
    val title: String = ""
)

data class WalkieFloorState(
    val speakerId: String? = null,
    val speakerName: String? = null,
    val groupId: String = ""
)
