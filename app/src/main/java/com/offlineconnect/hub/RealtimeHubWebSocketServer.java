package com.offlineconnect.hub;

import android.util.Log;

import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONArray;
import org.json.JSONObject;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Embedded Java-WebSocket server bound to 0.0.0.0 inside Android.
 * Supports both WSS (port 8444) and plain WS fallback (port 8081) sharing a single hub state
 * so HTTPS/WSS and HTTP/WS hotspot peers communicate seamlessly.
 */
public class RealtimeHubWebSocketServer extends WebSocketServer {
    private static final String TAG = "OfflineHubWS";
    private static final long MESSAGE_TTL_MS = 24L * 60L * 60L * 1000L; // Strict 1-day (24h) auto-delete
    private static final int MAX_CANVAS_STROKES = 4000;
    private static final int MAX_MESSAGES_PER_THREAD = 180;
    private static final int MAX_AVATAR_DATA_URL_BYTES = 400 * 1024;
    private static final int MAX_GROUP_AVATAR_BYTES = 520 * 1024;
    private static final int MAX_IMAGE_DATA_URL_BYTES = 6 * 1024 * 1024;

    // Shared across WSS (:8444) and WS fallback (:8081) instances
    private static final Set<WebSocket> allOpenConnections = ConcurrentHashMap.newKeySet();
    private static final Map<WebSocket, String> deviceIdByConn = new ConcurrentHashMap<>();
    private static final Map<String, WebSocket> connByDeviceId = new ConcurrentHashMap<>();
    private static final Map<String, JSONObject> peersByDeviceId = new ConcurrentHashMap<>();
    private static final Map<String, List<JSONObject>> directThreads = new ConcurrentHashMap<>();
    private static final Map<String, JSONObject> groups = new ConcurrentHashMap<>();
    private static final Map<String, Set<String>> groupLeftMembers = new ConcurrentHashMap<>();
    private static final Map<String, List<JSONObject>> groupMessages = new ConcurrentHashMap<>();
    private static final Map<String, List<JSONObject>> canvasStrokesByRoom = new ConcurrentHashMap<>();
    private static final Map<String, Set<WebSocket>> canvasSubscribersByRoom = new ConcurrentHashMap<>();
    private static final Map<String, JSONObject> activeTransfers = new ConcurrentHashMap<>();
    private static final Map<String, JSONObject> walkieFloorByGroup = new ConcurrentHashMap<>();
    private static final long WT_FLOOR_TIMEOUT_MS = 45000L;
    private static final int MAX_WT_CHUNK_BASE64_LEN = 65536;

    // Host Lock, Heartbeat & Reconnection State (shared across WSS & WS instances)
    private static final long HOST_GRACE_PERIOD_MS = 30_000L;
    private static volatile String lockedHostDeviceId = null;
    private static volatile String hostDeviceId = null;
    private static volatile WebSocket hostConn = null;
    private static volatile long hostLastHeartbeatMs = 0L;
    private static volatile long hostDisconnectedAtMs = 0L;
    private static final Map<WebSocket, String> proxiedClientIpByConn = new ConcurrentHashMap<>();
    private static final Set<String> cctvActiveTargets = ConcurrentHashMap.newKeySet();

    // Shared Feature State (Multi-Cam, Light Show, Sync Music, Watch Party, Video Wall)
    private static final int MAX_MULTICAM_CAPTURES = 24;
    private static final int MAX_MUSIC_CHUNKS = 1024;
    private static final Map<String, JSONObject> multiCamParticipants = new ConcurrentHashMap<>();
    private static final List<JSONObject> multiCamCaptures = Collections.synchronizedList(new ArrayList<>());
    private static volatile JSONObject lightShowConfig = createDefaultLightShowConfig();
    private static volatile JSONObject syncMusicState = createDefaultSyncMusicState();
    private static final Map<Integer, String> syncMusicChunks = new ConcurrentHashMap<>();
    private static volatile JSONObject watchPartyState = createDefaultWatchPartyState();
    private static volatile JSONObject videoWallState = createDefaultVideoWallState();
    private static final int MAX_GROUP_CALL_PARTICIPANTS = 12;
    private static final Map<String, JSONObject> groupCallRooms = new ConcurrentHashMap<>();
    private static final Map<String, Map<String, JSONObject>> groupCallParticipantsByGroup = new ConcurrentHashMap<>();

    private static JSONObject createDefaultLightShowConfig() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("active", false);
            obj.put("mode", "rainbow");
            obj.put("speed", 5);
            obj.put("torchEnabled", true);
            obj.put("waveSync", false);
            JSONArray colors = new JSONArray();
            colors.put("#FF1744");
            colors.put("#00E5FF");
            colors.put("#FFEA00");
            colors.put("#D500F9");
            obj.put("customColors", colors);
            obj.put("customPattern", "smooth");
            obj.put("startedAtServerMs", 0L);
            obj.put("hostDeviceId", JSONObject.NULL);
        } catch (Exception ignored) {}
        return obj;
    }

    private static JSONObject createDefaultSyncMusicState() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("track", JSONObject.NULL);
            obj.put("playing", false);
            obj.put("startAtServerMs", 0L);
            obj.put("offsetSec", 0.0);
            obj.put("updatedAtServerMs", 0L);
            obj.put("hostDeviceId", JSONObject.NULL);
            obj.put("readyPeerIds", new JSONArray());
            obj.put("masterVolume", 0.9);
        } catch (Exception ignored) {}
        return obj;
    }

    private static JSONObject createDefaultWatchPartyState() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("video", JSONObject.NULL);
            obj.put("playing", false);
            obj.put("startAtServerMs", 0L);
            obj.put("offsetSec", 0.0);
            obj.put("playbackRate", 1.0);
            obj.put("updatedAtServerMs", 0L);
            obj.put("hostDeviceId", JSONObject.NULL);
            obj.put("readyPeerIds", new JSONArray());
        } catch (Exception ignored) {}
        return obj;
    }

    private static JSONObject createDefaultVideoWallState() {
        JSONObject obj = new JSONObject();
        try {
            JSONObject cfg = new JSONObject();
            cfg.put("cols", 2);
            cfg.put("rows", 1);
            cfg.put("orientation", "landscape");
            cfg.put("bezelPercent", 2.0);
            cfg.put("deliveryMode", "auto");
            cfg.put("includeHostAsTile", false);
            cfg.put("audioMode", "host");
            cfg.put("audioTileIndex", 0);
            cfg.put("assignments", new JSONObject());
            obj.put("video", JSONObject.NULL);
            obj.put("config", cfg);
            obj.put("playing", false);
            obj.put("startAtServerMs", 0L);
            obj.put("offsetSec", 0.0);
            obj.put("playbackRate", 1.0);
            obj.put("updatedAtServerMs", 0L);
            obj.put("hostDeviceId", JSONObject.NULL);
            obj.put("joinedPeerIds", new JSONArray());
            obj.put("readyPeerIds", new JSONArray());
        } catch (Exception ignored) {}
        return obj;
    }

    public static void resetHostLockOnShutdown() {
        lockedHostDeviceId = null;
        hostDeviceId = null;
        hostConn = null;
        hostLastHeartbeatMs = 0L;
        hostDisconnectedAtMs = 0L;
        cctvActiveTargets.clear();
        proxiedClientIpByConn.clear();
        multiCamParticipants.clear();
        lightShowConfig = createDefaultLightShowConfig();
        syncMusicChunks.clear();
        syncMusicState = createDefaultSyncMusicState();
        watchPartyState = createDefaultWatchPartyState();
        StaticAssetHttpServer.clearWatchPartyVideo();
        videoWallState = createDefaultVideoWallState();
        StaticAssetHttpServer.clearVideoWallVideo();
        groupCallRooms.clear();
        groupCallParticipantsByGroup.clear();
        activeCallPeerByDeviceId.clear();
        multiCamTorchOn = false;
    }

    private static volatile boolean multiCamTorchOn = false;
    private static final Map<String, String> activeCallPeerByDeviceId = new ConcurrentHashMap<>();

    // Room PIN feature removed (always open local Wi-Fi room)
    private static volatile boolean roomPinEnabled = false;
    private static volatile byte[] roomPinSalt = null;
    private static volatile byte[] roomPinHash = null;
    private static final Set<WebSocket> pinVerifiedConns = ConcurrentHashMap.newKeySet();
    private static final Map<WebSocket, JSONObject> pendingRegisterByConn = new ConcurrentHashMap<>();
    private static final Map<WebSocket, Integer> pinAttemptsByConn = new ConcurrentHashMap<>();
    private static final Map<WebSocket, Long> pinLockUntilByConn = new ConcurrentHashMap<>();
    private static final Map<String, Integer> pinAttemptsByIp = new ConcurrentHashMap<>();
    private static final Map<String, Long> pinLockUntilByIp = new ConcurrentHashMap<>();
    private static final SecureRandom secureRandom = new SecureRandom();

    private final boolean tlsMode;
    private final CountDownLatch startLatch = new CountDownLatch(1);
    private volatile boolean started = false;
    private volatile Exception startError = null;

    public RealtimeHubWebSocketServer(int port) {
        this("0.0.0.0", port, true);
    }

    public RealtimeHubWebSocketServer(String host, int port, boolean tlsMode) {
        super(new InetSocketAddress(host, port));
        this.tlsMode = tlsMode;
        seedDefaultGroup();
    }

    public boolean awaitStarted(long timeoutMs) {
        try {
            startLatch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        return started && startError == null;
    }

    public Exception getStartError() {
        return startError;
    }

    private void seedDefaultGroup() {
        if (groups.containsKey("group-broadcast")) return;
        try {
            JSONObject g = new JSONObject();
            g.put("id", "group-broadcast");
            g.put("name", "Hangout");
            g.put("description", "Everyone on this local Wi-Fi network");
            g.put("accentColor", "#0D7A72");
            g.put("createdBy", "system");
            g.put("createdAt", 0);
            g.put("pinned", true);
            groups.putIfAbsent("group-broadcast", g);
            groupMessages.putIfAbsent("group-broadcast", Collections.synchronizedList(new ArrayList<>()));
        } catch (Exception ignored) {}
    }

    @Override
    public void onStart() {
        started = true;
        startLatch.countDown();
        Log.i(TAG, "RealtimeHubWebSocketServer (" + (tlsMode ? "WSS" : "WS") + ") listening on 0.0.0.0:" + getPort());
    }

    @Override
    public void onOpen(WebSocket conn, ClientHandshake handshake) {
        if (conn != null) {
            allOpenConnections.add(conn);
            boolean fromLoopback = conn.getRemoteSocketAddress() != null
                && conn.getRemoteSocketAddress().getAddress() != null
                && conn.getRemoteSocketAddress().getAddress().isLoopbackAddress();
            // Only trust LocalTlsProxyServer forwarding headers when the TCP socket itself came from loopback
            if (fromLoopback && handshake != null) {
                String proxied = handshake.getFieldValue("X-OfflineHub-Proxied");
                String forwardedFor = handshake.getFieldValue("X-Forwarded-For");
                if ("1".equals(proxied) || (forwardedFor != null && !forwardedFor.trim().isEmpty())) {
                    String realIp = forwardedFor != null && !forwardedFor.trim().isEmpty()
                        ? forwardedFor.split(",")[0].trim()
                        : "remote";
                    proxiedClientIpByConn.put(conn, realIp);
                }
            }
        }
        sendEvent(conn, "host:info", buildHostInfoObject(HostForegroundService.detectHotspotIp()));
    }

    @Override
    public void onClose(WebSocket conn, int code, String reason, boolean remote) {
        if (conn != null) {
            allOpenConnections.remove(conn);
            proxiedClientIpByConn.remove(conn);
            pinVerifiedConns.remove(conn);
            pendingRegisterByConn.remove(conn);
            pinAttemptsByConn.remove(conn);
            pinLockUntilByConn.remove(conn);
        }
        for (Set<WebSocket> subs : canvasSubscribersByRoom.values()) {
            subs.remove(conn);
        }
        String deviceId = deviceIdByConn.remove(conn);
        if (deviceId != null) {
            WebSocket current = connByDeviceId.get(deviceId);
            if (current == conn) {
                connByDeviceId.remove(deviceId);
                JSONObject peer = peersByDeviceId.get(deviceId);
                if (peer != null) {
                    try {
                        peer.put("online", false);
                        peer.put("lastSeen", formatClockNow());
                    } catch (Exception ignored) {}
                }
                broadcastPeers();
            }
            // Release any active Walkie-Talkie floor held by disconnected device
            for (Map.Entry<String, JSONObject> entry : walkieFloorByGroup.entrySet()) {
                JSONObject floor = entry.getValue();
                if (floor != null && deviceId.equals(floor.optString("activeSpeakerId", ""))) {
                    String gid = entry.getKey();
                    walkieFloorByGroup.remove(gid);
                    try {
                        JSONObject cleared = new JSONObject();
                        cleared.put("groupId", gid);
                        cleared.put("activeSpeakerId", JSONObject.NULL);
                        JSONObject grp = groups.get(gid);
                        if (grp != null) {
                            broadcastToGroupMembers(grp, "group:wt_state", cleared, null);
                        } else {
                            broadcastEvent("group:wt_state", cleared);
                        }
                    } catch (Exception ignored) {}
                }
            }

            // Host Lock preservation on temporary disconnect: keep lockedHostDeviceId & hostDeviceId
            // locked so no client can hijack Host role during temporary disconnects/reconnections.
            if (conn == hostConn && deviceId.equals(hostDeviceId)) {
                hostConn = null;
                hostDisconnectedAtMs = System.currentTimeMillis();
                List<String> targets = new ArrayList<>(cctvActiveTargets);
                cctvActiveTargets.clear();
                for (String targetId : targets) {
                    WebSocket target = connByDeviceId.get(targetId);
                    if (target != null && target.isOpen()) {
                        try {
                            JSONObject stop = new JSONObject();
                            stop.put("hostPeerId", deviceId);
                            stop.put("reason", "host_disconnected");
                            sendEvent(target, "cctv:stop", stop);
                        } catch (Exception ignored) {}
                    }
                }
            } else if (cctvActiveTargets.remove(deviceId)) {
                WebSocket hConn = hostConn;
                if (hConn != null && hConn.isOpen()) {
                    try {
                        JSONObject exited = new JSONObject();
                        exited.put("peerId", deviceId);
                        exited.put("reason", "Device went offline");
                        sendEvent(hConn, "cctv:client_exited", exited);
                    } catch (Exception ignored) {}
                }
            }
            if (multiCamParticipants.remove(deviceId) != null) {
                broadcastMultiCamParticipants();
            }
            removeReadyPeerFromSyncMusic(deviceId);
            removeReadyPeerFromWatchParty(deviceId);
            removePeerFromVideoWall(deviceId);
            if (current == conn || current == null) {
                removePeerFromAllGroupCalls(deviceId);
                String activeCallPartner = activeCallPeerByDeviceId.remove(deviceId);
                if (activeCallPartner != null) {
                    if (deviceId.equals(activeCallPeerByDeviceId.get(activeCallPartner))) {
                        activeCallPeerByDeviceId.remove(activeCallPartner);
                    }
                    WebSocket partnerConn = connByDeviceId.get(activeCallPartner);
                    if (partnerConn != null && partnerConn.isOpen()) {
                        try {
                            JSONObject endPayload = new JSONObject();
                            endPayload.put("fromPeerId", deviceId);
                            endPayload.put("reason", "peer_disconnected");
                            sendEvent(partnerConn, "webrtc:call_end", endPayload);
                        } catch (Exception ignored) {}
                    }
                }
            }
        }
    }

    @Override
    public void onError(WebSocket conn, Exception ex) {
        Log.w(TAG, "WebSocket error (" + (tlsMode ? "WSS" : "WS") + ":" + getPort() + "): " + (ex != null ? ex.getMessage() : "unknown"));
        if (conn == null && !started) {
            startError = ex != null ? ex : new IllegalStateException("WebSocket server failed to bind port " + getPort());
            startLatch.countDown();
        }
    }

    @Override
    public void onMessage(WebSocket conn, String message) {
        if (message == null || message.isEmpty()) return;
        try {
            JSONObject envelope = new JSONObject(message);
            String event = envelope.optString("event", "");
            String ackId = envelope.optString("ackId", "");
            JSONObject data = envelope.optJSONObject("data");
            if (data == null) data = new JSONObject();

            if ("peer:register".equals(event)) {
                handlePeerRegister(conn, data);
                return;
            }
            if ("auth:verify_pin".equals(event)) {
                handleAuthVerifyPin(conn, data);
                return;
            }
            if ("heartbeat:ping".equals(event)) {
                handleHeartbeat(conn, data);
                return;
            }
            if ("sync:time_ping".equals(event)) {
                handleSyncTimePing(conn, data);
                return;
            }

            // Block all other events from unverified non-host sockets when Room PIN is enabled
            if (!isConnAuthorized(conn)) {
                return;
            }

            switch (event) {
                case "room:set_pin":
                    handleRoomSetPin(conn, data);
                    break;
                case "host:hydrate_state":
                    handleHostHydrateState(conn, data);
                    break;
                case "host:release":
                    handleHostRelease(conn);
                    break;
                case "peer:update_profile":
                    handlePeerUpdateProfile(conn, data);
                    break;
                case "host:refresh_ip":
                    broadcastHostInfo(HostForegroundService.detectHotspotIp());
                    break;

                // 1-to-1 Messaging
                case "chat:typing":
                    handleChatTyping(conn, data);
                    break;
                case "chat:send":
                    handleChatSend(conn, data);
                    break;
                case "chat:send_image":
                    handleChatSendImage(conn, data);
                    break;
                case "chat:send_ptt":
                    handleChatSendPtt(conn, data);
                    break;
                case "chat:mark_read":
                    handleChatMarkRead(conn, data);
                    break;
                case "chat:react":
                    handleChatReact(conn, data);
                    break;
                case "chat:delete_message":
                    handleChatDeleteMessage(conn, data);
                    break;
                case "chat:pin_message":
                    handleChatPinMessage(conn, data);
                    break;
                case "chat:delete_thread":
                    handleChatDeleteThread(conn, data);
                    break;

                // Groups
                case "group:create":
                    handleGroupCreate(conn, data);
                    break;
                case "group:add_members":
                    handleGroupAddMembers(conn, data);
                    break;
                case "group:update_avatar":
                    handleGroupUpdateAvatar(conn, data);
                    break;
                case "group:send_text":
                    handleGroupSendText(conn, data);
                    break;
                case "group:send_image":
                    handleGroupSendImage(conn, data);
                    break;
                case "group:send_ptt":
                    handleGroupSendPtt(conn, data);
                    break;
                case "group:react":
                    handleGroupReact(conn, data);
                    break;
                case "group:delete_message":
                    handleGroupDeleteMessage(conn, data);
                    break;
                case "group:pin_message":
                    handleGroupPinMessage(conn, data);
                    break;
                case "group:leave":
                    handleGroupLeave(conn, data);
                    break;
                case "group:wt_start":
                    handleGroupWtStart(conn, data);
                    break;
                case "group:wt_chunk":
                    handleGroupWtChunk(conn, data);
                    break;
                case "group:wt_stop":
                    handleGroupWtStop(conn, data);
                    break;

                // Collaborative Canvas
                case "canvas:join":
                    handleCanvasJoin(conn, data);
                    break;
                case "canvas:leave":
                    handleCanvasLeave(conn, data);
                    break;
                case "canvas:draw":
                    handleCanvasDraw(conn, data);
                    break;
                case "canvas:clear":
                    handleCanvasClear(conn, data);
                    break;

                // Chunked File Transfer
                case "file:init":
                    handleFileInit(conn, data);
                    break;
                case "file:chunk":
                    handleFileChunk(conn, data, ackId);
                    break;
                case "file:control":
                    handleFileControl(conn, data);
                    break;
                case "file:resume_request":
                    handleFileResumeRequest(conn, data);
                    break;

                // WebRTC Signaling
                case "webrtc:call_invite":
                case "webrtc:call_accept":
                case "webrtc:call_reject":
                case "webrtc:offer":
                case "webrtc:answer":
                case "webrtc:ice":
                case "webrtc:call_end":
                case "webrtc:screen_share":
                case "webrtc:screen_frame":
                case "webrtc:video_frame":
                case "webrtc:audio_frame":
                case "webrtc:media_state":
                    handleWebRtcRelay(conn, event, data);
                    break;

                // Host-Only CCTV Monitoring Signaling
                case "cctv:start":
                    handleCctvStart(conn, data);
                    break;
                case "cctv:stop":
                    handleCctvStop(conn, data);
                    break;
                case "cctv:stop_all":
                    handleCctvStopAll(conn);
                    break;
                case "cctv:set_quality":
                    handleCctvSetQuality(conn, data);
                    break;
                case "cctv:control":
                    handleCctvControl(conn, data);
                    break;
                case "cctv:camera_state":
                    handleCctvCameraState(conn, data);
                    break;
                case "cctv:offer":
                    handleCctvOffer(conn, data);
                    break;
                case "cctv:answer":
                    handleCctvAnswer(conn, data);
                    break;
                case "cctv:ice":
                    handleCctvIce(conn, data);
                    break;
                case "cctv:client_exit":
                    handleCctvClientExit(conn, data);
                    break;
                case "cctv:client_error":
                    handleCctvClientError(conn, data);
                    break;
                case "cctv:video_frame":
                case "cctv:audio_frame":
                    handleCctvMediaRelay(conn, event, data);
                    break;

                // Multi-Cam Capture
                case "multicam:sync_request":
                    handleMultiCamSyncRequest(conn);
                    break;
                case "multicam:join":
                    handleMultiCamJoin(conn, data);
                    break;
                case "multicam:leave":
                    handleMultiCamLeave(conn);
                    break;
                case "multicam:arm_all":
                    handleMultiCamArmAll(conn);
                    break;
                case "multicam:trigger_photo":
                    handleMultiCamTriggerPhoto(conn, data);
                    break;
                case "multicam:start_video":
                    handleMultiCamStartVideo(conn, data);
                    break;
                case "multicam:stop_video":
                    handleMultiCamStopVideo(conn, data);
                    break;
                case "multicam:media_ready":
                    handleMultiCamMediaReady(conn, data);
                    break;
                case "multicam:torch":
                    handleMultiCamTorch(conn, data);
                    break;
                case "multicam:delete_capture":
                    handleMultiCamDeleteCapture(conn, data);
                    break;
                case "multicam:clear_captures":
                    handleMultiCamClearCaptures(conn);
                    break;

                // Multi-Phone Light Show
                case "lightshow:sync_request":
                    handleLightShowSyncRequest(conn);
                    break;
                case "lightshow:update":
                    handleLightShowUpdate(conn, data);
                    break;
                case "lightshow:beat":
                    handleLightShowBeat(conn, data);
                    break;

                // Multi-Phone Sync Music
                case "music:sync_request":
                    handleMusicSyncRequest(conn);
                    break;
                case "music:track_init":
                    handleMusicTrackInit(conn, data, ackId);
                    break;
                case "music:track_chunk":
                    handleMusicTrackChunk(conn, data, ackId);
                    break;
                case "music:request_chunks":
                    handleMusicRequestChunks(conn, data);
                    break;
                case "music:peer_ready":
                    handleMusicPeerReady(conn, data);
                    break;
                case "music:peer_leave":
                    handleMusicPeerLeave(conn);
                    break;
                case "music:play":
                    handleMusicPlay(conn, data);
                    break;
                case "music:pause":
                    handleMusicPause(conn, data);
                    break;
                case "music:seek":
                    handleMusicSeek(conn, data);
                    break;
                case "music:volume":
                    handleMusicVolume(conn, data);
                    break;
                case "music:clear":
                    handleMusicClear(conn);
                    break;

                // Synchronized Local Cinema (Watch Party)
                case "watch:sync_request":
                    handleWatchSyncRequest(conn);
                    break;
                case "watch:video_set":
                    handleWatchVideoSet(conn, data, ackId);
                    break;
                case "watch:play":
                    handleWatchPlay(conn, data);
                    break;
                case "watch:pause":
                    handleWatchPause(conn, data);
                    break;
                case "watch:seek":
                    handleWatchSeek(conn, data);
                    break;
                case "watch:rate":
                    handleWatchRate(conn, data);
                    break;
                case "watch:peer_ready":
                    handleWatchPeerReady(conn, data);
                    break;
                case "watch:peer_leave":
                    handleWatchPeerLeave(conn);
                    break;
                case "watch:reaction":
                    handleWatchReaction(conn, data);
                    break;
                case "watch:invite":
                    handleWatchInvite(conn, data);
                    break;
                case "watch:clear":
                    handleWatchClear(conn);
                    break;

                // Multi-Device Combined Screen (Video Wall)
                case "videowall:sync_request":
                    handleVideoWallSyncRequest(conn);
                    break;
                case "videowall:join":
                    handleVideoWallJoin(conn);
                    break;
                case "videowall:leave":
                    handleVideoWallLeave(conn);
                    break;
                case "videowall:config_update":
                    handleVideoWallConfigUpdate(conn, data);
                    break;
                case "videowall:video_set":
                    handleVideoWallVideoSet(conn, data, ackId);
                    break;
                case "videowall:play":
                    handleVideoWallPlay(conn, data);
                    break;
                case "videowall:pause":
                    handleVideoWallPause(conn, data);
                    break;
                case "videowall:seek":
                    handleVideoWallSeek(conn, data);
                    break;
                case "videowall:rate":
                    handleVideoWallRate(conn, data);
                    break;
                case "videowall:peer_ready":
                    handleVideoWallPeerReady(conn, data);
                    break;
                case "videowall:flash_tile":
                    handleVideoWallFlashTile(conn, data);
                    break;
                case "videowall:invite":
                    handleVideoWallInvite(conn, data);
                    break;
                case "videowall:clear":
                    handleVideoWallClear(conn);
                    break;

                // Multi-User Group Video Call (Google Meet / Zoom style)
                case "gcall:sync_request":
                    handleGroupCallSyncRequest(conn);
                    break;
                case "gcall:join":
                    handleGroupCallJoin(conn, data, ackId);
                    break;
                case "gcall:leave":
                    handleGroupCallLeave(conn, data);
                    break;
                case "gcall:media_state":
                    handleGroupCallMediaState(conn, data);
                    break;
                case "gcall:offer":
                case "gcall:answer":
                case "gcall:ice":
                    handleGroupCallSignalingRelay(conn, event, data);
                    break;
                case "gcall:screen_frame":
                    handleGroupCallScreenFrame(conn, data);
                    break;
                case "gcall:video_frame":
                case "gcall:audio_frame":
                    handleGroupCallMediaFrame(conn, event, data);
                    break;

                default:
                    break;
            }
        } catch (Exception e) {
            Log.w(TAG, "Malformed WS message", e);
        }
    }

    public void broadcastHostInfo(HostForegroundService.HotspotIpInfo info) {
        broadcastEvent("host:info", buildHostInfoObject(info));
    }

    private JSONObject buildHostInfoObject(HostForegroundService.HotspotIpInfo info) {
        JSONObject obj = new JSONObject();
        try {
            boolean useTls = HostForegroundService.isTlsActive();
            int httpPort = HostForegroundService.getActiveHttpPort();
            int wsPort = HostForegroundService.getActiveWsPort();
            String scheme = useTls ? "https" : "http";

            String activeUrl = scheme + "://" + info.ip + ":" + httpPort;
            String httpsUrl = "https://" + info.ip + ":" + HostForegroundService.HTTPS_PORT;
            String httpUrl = "http://" + info.ip + ":" + HostForegroundService.HTTP_FALLBACK_PORT;
            String wsUrl = useTls
                ? "wss://" + info.ip + ":" + HostForegroundService.HTTPS_PORT + "/ws"
                : "ws://" + info.ip + ":" + HostForegroundService.WS_FALLBACK_PORT;

            obj.put("ip", info.ip);
            obj.put("hostIp", info.ip);
            obj.put("port", httpPort);
            obj.put("wsPort", wsPort);
            obj.put("url", activeUrl);
            obj.put("httpsUrl", httpsUrl);
            obj.put("httpUrl", httpUrl);
            obj.put("wsUrl", wsUrl);
            obj.put("transport", "native-ws");
            obj.put("interfaceName", info.interfaceName);
            obj.put("tlsEnabled", useTls);
            obj.put("certFingerprint", useTls ? "Local TLS (PKCS12)" : "Plain HTTP Fallback");
            JSONArray arr = new JSONArray();
            for (String ip : info.allIps) arr.put(ip);
            obj.put("allIps", arr);
        } catch (Exception ignored) {}
        return obj;
    }

    private static byte[] hashPinWithSalt(String pin, byte[] salt) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update(salt);
        md.update(pin.getBytes(StandardCharsets.UTF_8));
        byte[] digest = md.digest();
        // Key-stretching iterations for local PIN hardening
        for (int i = 0; i < 4096; i++) {
            md.reset();
            md.update(salt);
            md.update(digest);
            digest = md.digest();
        }
        return digest;
    }

    private static boolean setRoomPinValue(String rawPin) {
        roomPinEnabled = false;
        roomPinSalt = null;
        roomPinHash = null;
        pinAttemptsByConn.clear();
        pinLockUntilByConn.clear();
        pinAttemptsByIp.clear();
        pinLockUntilByIp.clear();
        return true;
    }

    private static boolean verifyRoomPinValue(String candidate) {
        return true;
    }

    private boolean isConnAuthorized(WebSocket conn) {
        return conn != null;
    }

    private void handleAuthVerifyPin(WebSocket conn, JSONObject data) throws Exception {
        if (!roomPinEnabled) {
            pinVerifiedConns.add(conn);
            JSONObject ok = new JSONObject();
            ok.put("enabled", false);
            sendEvent(conn, "auth:pin_ok", ok);
            JSONObject pending = pendingRegisterByConn.remove(conn);
            if (pending != null) handlePeerRegister(conn, pending);
            return;
        }

        long now = System.currentTimeMillis();
        String clientIpKey = resolveClientIp(conn);
        Long lockedUntilConn = pinLockUntilByConn.get(conn);
        Long lockedUntilIp = pinLockUntilByIp.get(clientIpKey);
        long lockedUntil = Math.max(
            lockedUntilConn != null ? lockedUntilConn : 0L,
            lockedUntilIp != null ? lockedUntilIp : 0L
        );
        if (lockedUntil > now) {
            JSONObject req = new JSONObject();
            req.put("required", true);
            req.put("error", "Too many attempts. Please wait a few seconds.");
            req.put("lockedUntilMs", lockedUntil);
            sendEvent(conn, "auth:pin_required", req);
            return;
        }

        String candidate = cleanStr(data.optString("pin", ""), 12);
        if (verifyRoomPinValue(candidate)) {
            pinVerifiedConns.add(conn);
            pinAttemptsByConn.remove(conn);
            pinLockUntilByConn.remove(conn);
            pinAttemptsByIp.remove(clientIpKey);
            pinLockUntilByIp.remove(clientIpKey);
            JSONObject ok = new JSONObject();
            ok.put("enabled", true);
            sendEvent(conn, "auth:pin_ok", ok);
            JSONObject pending = pendingRegisterByConn.remove(conn);
            if (pending != null) {
                handlePeerRegister(conn, pending);
            }
        } else {
            int nextCount = Math.max(
                pinAttemptsByConn.getOrDefault(conn, 0),
                pinAttemptsByIp.getOrDefault(clientIpKey, 0)
            ) + 1;
            long nextLock = nextCount >= 5 ? now + 15000L : 0L;
            if (nextLock > 0L) {
                pinAttemptsByConn.put(conn, 0);
                pinLockUntilByConn.put(conn, nextLock);
                pinAttemptsByIp.put(clientIpKey, 0);
                pinLockUntilByIp.put(clientIpKey, nextLock);
            } else {
                pinAttemptsByConn.put(conn, nextCount);
                pinAttemptsByIp.put(clientIpKey, nextCount);
            }
            JSONObject req = new JSONObject();
            req.put("required", true);
            req.put("error", nextLock > 0L
                ? "Too many incorrect PIN attempts. Wait 15s."
                : "Incorrect PIN (" + (5 - nextCount) + " tries left).");
            if (nextLock > 0L) req.put("lockedUntilMs", nextLock);
            sendEvent(conn, "auth:pin_required", req);
        }
    }

    private void handleRoomSetPin(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            JSONObject err = new JSONObject();
            err.put("message", "Only the Host can configure the Room PIN.");
            sendEvent(conn, "room:pin_error", err);
            return;
        }

        String rawPin = data.isNull("pin") ? null : cleanStr(data.optString("pin", ""), 12);
        if (rawPin != null && rawPin.isEmpty()) rawPin = null;
        if (rawPin != null && !rawPin.matches("^\\d{4}$")) {
            JSONObject err = new JSONObject();
            err.put("message", "Room PIN must be exactly 4 digits.");
            sendEvent(conn, "room:pin_error", err);
            return;
        }

        setRoomPinValue(rawPin);
        JSONObject status = new JSONObject();
        status.put("enabled", roomPinEnabled);
        sendEvent(conn, "room:pin_status", status);

        if (roomPinEnabled) {
            for (WebSocket client : allOpenConnections) {
                if (client != null && client != conn && client.isOpen() && !isLoopbackConnection(client)) {
                    JSONObject req = new JSONObject();
                    req.put("required", true);
                    sendEvent(client, "auth:pin_required", req);
                }
            }
        } else {
            JSONObject ok = new JSONObject();
            ok.put("enabled", false);
            for (WebSocket client : allOpenConnections) {
                if (client != null && client.isOpen()) {
                    sendEvent(client, "auth:pin_ok", ok);
                }
            }
        }
    }

    private void handleHostHydrateState(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        long now = System.currentTimeMillis();
        long cutoff = now - MESSAGE_TTL_MS;

        JSONArray rawGroups = data.optJSONArray("groups");
        if (rawGroups != null) {
            int limit = Math.min(rawGroups.length(), 40);
            for (int i = 0; i < limit; i++) {
                JSONObject g = rawGroups.optJSONObject(i);
                if (g == null) continue;
                String gid = cleanStr(g.optString("id", ""), 64);
                if (gid.isEmpty() || "group-broadcast".equals(gid) || groups.containsKey(gid)) continue;
                long createdAt = g.optLong("createdAt", now);
                if (createdAt <= cutoff) continue;
                String hydratedAv = g.optString("avatarUrl", "");
                if (!isSafeRasterImageDataUrl(hydratedAv, MAX_GROUP_AVATAR_BYTES, false)) {
                    g.remove("avatarUrl");
                }
                groups.put(gid, g);
                groupMessages.putIfAbsent(gid, Collections.synchronizedList(new ArrayList<>()));
            }
        }

        JSONObject rawGroupMsgs = data.optJSONObject("groupMessages");
        if (rawGroupMsgs != null) {
            Iterator<String> keys = rawGroupMsgs.keys();
            while (keys.hasNext()) {
                String gid = cleanStr(keys.next(), 64);
                if (gid.isEmpty() || !groups.containsKey(gid)) continue;
                JSONArray arr = rawGroupMsgs.optJSONArray(gid);
                if (arr == null) continue;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject m = arr.optJSONObject(i);
                    if (m == null) continue;
                    long createdAt = m.optLong("createdAt", now);
                    if (createdAt <= cutoff) continue;
                    appendGroupMessage(gid, m);
                }
            }
        }

        JSONObject rawDms = data.optJSONObject("directMessages");
        if (rawDms != null) {
            Iterator<String> keys = rawDms.keys();
            while (keys.hasNext()) {
                String tid = cleanStr(keys.next(), 140);
                if (!tid.startsWith("dm:")) continue;
                JSONArray arr = rawDms.optJSONArray(tid);
                if (arr == null) continue;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject m = arr.optJSONObject(i);
                    if (m == null) continue;
                    long createdAt = m.optLong("createdAt", now);
                    if (createdAt <= cutoff) continue;
                    appendThreadMessage(tid, m);
                }
            }
        }
    }

    private void handlePeerRegister(WebSocket conn, JSONObject data) throws Exception {
        pruneExpiredMessages();
        String requestedRole = cleanStr(data.optString("requestedRole", ""), 16).toLowerCase(Locale.US);
        boolean isLoopbackHost = isLoopbackConnection(conn) && !"user".equals(requestedRole);

        // Enforce 4-Digit Room PIN for non-host hotspot clients before revealing any state
        if (!isLoopbackHost && roomPinEnabled && !pinVerifiedConns.contains(conn)) {
            String clientIpKey = resolveClientIp(conn);
            Long ipLockedUntil = pinLockUntilByIp.get(clientIpKey);
            if (ipLockedUntil != null && ipLockedUntil > System.currentTimeMillis()) {
                pendingRegisterByConn.put(conn, data);
                JSONObject req = new JSONObject();
                req.put("required", true);
                req.put("error", "Too many attempts. Please wait a few seconds.");
                req.put("lockedUntilMs", ipLockedUntil);
                sendEvent(conn, "auth:pin_required", req);
                return;
            }
            String providedPin = cleanStr(data.optString("pin", ""), 12);
            if (!providedPin.isEmpty() && verifyRoomPinValue(providedPin)) {
                pinVerifiedConns.add(conn);
                pinAttemptsByConn.remove(conn);
                pinLockUntilByConn.remove(conn);
                pinAttemptsByIp.remove(clientIpKey);
                pinLockUntilByIp.remove(clientIpKey);
            } else {
                pendingRegisterByConn.put(conn, data);
                JSONObject req = new JSONObject();
                req.put("required", true);
                if (!providedPin.isEmpty()) {
                    long now = System.currentTimeMillis();
                    int attempts = pinAttemptsByConn.getOrDefault(conn, 0) + 1;
                    int ipAttempts = pinAttemptsByIp.getOrDefault(clientIpKey, 0) + 1;
                    pinAttemptsByConn.put(conn, attempts);
                    pinAttemptsByIp.put(clientIpKey, ipAttempts);
                    if (attempts >= 5 || ipAttempts >= 5) {
                        long lockUntil = now + 15_000L;
                        pinLockUntilByConn.put(conn, lockUntil);
                        pinLockUntilByIp.put(clientIpKey, lockUntil);
                        pinAttemptsByConn.put(conn, 0);
                        pinAttemptsByIp.put(clientIpKey, 0);
                        req.put("error", "Too many attempts. Please wait 15 seconds.");
                        req.put("lockedUntilMs", lockUntil);
                    } else {
                        req.put("error", "Incorrect 4-digit PIN.");
                    }
                }
                sendEvent(conn, "auth:pin_required", req);
                return;
            }
        }

        if (isLoopbackHost) {
            pinVerifiedConns.add(conn);
        }
        pendingRegisterByConn.remove(conn);

        String deviceId = cleanStr(data.optString("deviceId", ""), 64);
        if (deviceId.isEmpty()) deviceId = "dev-" + UUID.randomUUID().toString().substring(0, 8);

        String name = cleanStr(data.optString("name", "Peer"), 32);
        if (name.isEmpty()) name = "Peer";
        String accentColor = cleanStr(data.optString("accentColor", "#0D7A72"), 16);
        String avatarUrl = data.optString("avatarUrl", "");
        String deviceType = "mobile".equals(data.optString("deviceType")) ? "mobile" : "laptop";
        String deviceModel = cleanStr(data.optString("deviceModel", "Local Device"), 40);

        String proxiedIp = proxiedClientIpByConn.get(conn);
        String ip = proxiedIp != null && !proxiedIp.isEmpty() && !"remote".equals(proxiedIp)
            ? proxiedIp
            : "192.168.43.1";
        if ((proxiedIp == null || proxiedIp.isEmpty() || "remote".equals(proxiedIp))
            && conn.getRemoteSocketAddress() != null
            && conn.getRemoteSocketAddress().getAddress() != null) {
            ip = conn.getRemoteSocketAddress().getAddress().getHostAddress();
        }

        deviceIdByConn.put(conn, deviceId);
        connByDeviceId.put(deviceId, conn);

        JSONObject peer = new JSONObject();
        peer.put("id", deviceId);
        peer.put("name", name);
        peer.put("shortName", name.length() > 14 ? name.substring(0, 14) : name);
        peer.put("initials", makeInitials(name));
        peer.put("accentColor", accentColor.isEmpty() ? "#0D7A72" : accentColor);
        if (isSafeRasterImageDataUrl(avatarUrl, MAX_AVATAR_DATA_URL_BYTES, false)) {
            peer.put("avatarUrl", avatarUrl.trim());
        }
        peer.put("deviceType", deviceType);
        peer.put("deviceModel", deviceModel);
        peer.put("ipAddress", ip);
        peer.put("signalStrength", 4);
        peer.put("latencyMs", 4);
        peer.put("online", true);
        peer.put("lastSeen", "Active now");

        peersByDeviceId.put(deviceId, peer);

        // Strictly authorize & lock Host ONLY for the genuine local loopback Host APK connection.
        // Remote hotspot clients (even over WSS proxy) NEVER overwrite or steal Host lock.
        long nowMs = System.currentTimeMillis();
        boolean grantedHost = false;
        if (isLoopbackHost) {
            boolean canClaim = lockedHostDeviceId == null
                || lockedHostDeviceId.equals(deviceId)
                || (hostConn == null && hostDisconnectedAtMs > 0 && (nowMs - hostDisconnectedAtMs) > HOST_GRACE_PERIOD_MS);
            if (canClaim) {
                lockedHostDeviceId = deviceId;
                hostDeviceId = deviceId;
                hostConn = conn;
                hostLastHeartbeatMs = nowMs;
                hostDisconnectedAtMs = 0L;
                grantedHost = true;
                for (WebSocket other : allOpenConnections) {
                    if (other != null && other != conn && other.isOpen() && isConnAuthorized(other)) {
                        try {
                            JSONObject roleNotice = new JSONObject();
                            roleNotice.put("isHost", false);
                            roleNotice.put("hostDeviceId", hostDeviceId);
                            sendEvent(other, "host:role", roleNotice);
                        } catch (Exception ignored) {}
                    }
                }
            }
        }

        // Send full state:sync to this newly registered peer
        JSONObject sync = new JSONObject();
        sync.put("isHost", grantedHost);
        sync.put("roomPinEnabled", roomPinEnabled);
        if (hostDeviceId != null) {
            sync.put("hostDeviceId", hostDeviceId);
        } else if (lockedHostDeviceId != null) {
            sync.put("hostDeviceId", lockedHostDeviceId);
        }
        sync.put("peers", buildPeersArray());

        JSONObject myThreads = new JSONObject();
        for (Map.Entry<String, List<JSONObject>> entry : directThreads.entrySet()) {
            String tid = entry.getKey();
            if (isParticipantInThread(tid, deviceId)) {
                myThreads.put(tid, listToJsonArray(entry.getValue()));
            }
        }
        sync.put("directMessages", myThreads);

        JSONArray groupsArr = new JSONArray();
        Set<String> allowedGroupIds = new LinkedHashSet<>();
        for (JSONObject g : groups.values()) {
            String gid = g.optString("id", "");
            if (!isGroupMember(g, deviceId)) continue;
            groupsArr.put(g);
            allowedGroupIds.add(gid);
        }
        sync.put("groups", groupsArr);

        JSONObject groupMsgsObj = new JSONObject();
        for (Map.Entry<String, List<JSONObject>> entry : groupMessages.entrySet()) {
            if (!allowedGroupIds.contains(entry.getKey())) continue;
            groupMsgsObj.put(entry.getKey(), listToJsonArray(entry.getValue()));
        }
        sync.put("groupMessages", groupMsgsObj);

        sendEvent(conn, "state:sync", sync);
        broadcastPeers();
    }

    private void handlePeerUpdateProfile(WebSocket conn, JSONObject data) throws Exception {
        String deviceId = deviceIdByConn.get(conn);
        if (deviceId == null) return;
        JSONObject peer = peersByDeviceId.get(deviceId);
        if (peer == null) return;

        String name = cleanStr(data.optString("name", ""), 32);
        if (!name.isEmpty()) {
            peer.put("name", name);
            peer.put("shortName", name.length() > 14 ? name.substring(0, 14) : name);
            peer.put("initials", makeInitials(name));
        }
        if (data.has("avatarUrl")) {
            if (data.isNull("avatarUrl") || data.optString("avatarUrl", "").trim().isEmpty()) {
                peer.remove("avatarUrl");
            } else {
                String av = data.optString("avatarUrl", "");
                if (isSafeRasterImageDataUrl(av, MAX_AVATAR_DATA_URL_BYTES, false)) {
                    peer.put("avatarUrl", av.trim());
                }
            }
        }
        broadcastPeers();
    }

    private void handleHostRelease(WebSocket conn) {
        if (!isVerifiedHost(conn)) return;
        lockedHostDeviceId = null;
        hostDeviceId = null;
        hostConn = null;
        hostLastHeartbeatMs = 0L;
        hostDisconnectedAtMs = 0L;
        for (WebSocket client : allOpenConnections) {
            if (client == null || !client.isOpen() || !isConnAuthorized(client)) continue;
            String pid = deviceIdByConn.get(client);
            if (pid == null) continue;
            try {
                JSONObject roleNotice = new JSONObject();
                roleNotice.put("isHost", false);
                roleNotice.put("hostDeviceId", JSONObject.NULL);
                sendEvent(client, "host:role", roleNotice);
            } catch (Exception ignored) {}
        }
    }

    private void handleHeartbeat(WebSocket conn, JSONObject data) throws Exception {
        long sentAt = data.optLong("sentAt", System.currentTimeMillis());
        int rtt = Math.max(1, Math.min(999, data.optInt("lastRttMs", 5)));
        String deviceId = deviceIdByConn.get(conn);
        boolean shouldBroadcast = false;
        if (deviceId != null) {
            if (conn == hostConn && deviceId.equals(hostDeviceId)) {
                hostLastHeartbeatMs = System.currentTimeMillis();
                hostDisconnectedAtMs = 0L;
            }
            JSONObject peer = peersByDeviceId.get(deviceId);
            if (peer != null) {
                int prevBars = peer.optInt("signalStrength", 4);
                int prevLatency = peer.optInt("latencyMs", rtt);
                int nextBars = rtt < 35 ? 4 : rtt < 100 ? 3 : rtt < 220 ? 2 : 1;
                peer.put("latencyMs", rtt);
                peer.put("signalStrength", nextBars);
                peer.put("online", true);
                peer.put("lastSeen", "Active now");
                if (prevBars != nextBars || Math.abs(prevLatency - rtt) >= 12) {
                    shouldBroadcast = true;
                }
            }
        }
        JSONObject pong = new JSONObject();
        pong.put("sentAt", sentAt);
        pong.put("isHost", isVerifiedHost(conn));
        if (hostDeviceId != null) {
            pong.put("hostDeviceId", hostDeviceId);
        } else if (lockedHostDeviceId != null) {
            pong.put("hostDeviceId", lockedHostDeviceId);
        }
        sendEvent(conn, "heartbeat:pong", pong);
        if (shouldBroadcast) {
            broadcastPeers();
        }
    }

    private void handleChatTyping(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        if (senderId == null || targetId.isEmpty()) return;
        WebSocket target = connByDeviceId.get(targetId);
        if (target != null && target.isOpen()) {
            JSONObject out = new JSONObject();
            out.put("fromPeerId", senderId);
            out.put("isTyping", data.optBoolean("isTyping", false));
            sendEvent(target, "chat:typing", out);
        }
    }

    private JSONObject sanitizeReplyPreview(JSONObject data) throws Exception {
        if (data == null) return null;
        JSONObject raw = data.optJSONObject("replyTo");
        if (raw == null) return null;
        String id = cleanStr(raw.optString("id", ""), 80);
        String senderName = cleanStr(raw.optString("senderName", ""), 60);
        String text = cleanStr(raw.optString("text", ""), 240);
        if (id.isEmpty() || senderName.isEmpty() || text.isEmpty()) return null;
        JSONObject clean = new JSONObject();
        clean.put("id", id);
        String senderId = cleanStr(raw.optString("senderId", ""), 64);
        if (!senderId.isEmpty()) clean.put("senderId", senderId);
        clean.put("senderName", senderName);
        clean.put("text", text);
        return clean;
    }

    private void handleChatSend(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null) {
            sendEvent(conn, "peer:reregister_required", new JSONObject().put("reason", "unregistered"));
            return;
        }
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        String text = cleanStr(data.optString("text", ""), 4000);
        if (targetId.isEmpty() || text.isEmpty()) return;

        JSONObject sender = peersByDeviceId.get(senderId);
        String tid = makeThreadId(senderId, targetId);
        WebSocket targetConn = connByDeviceId.get(targetId);
        boolean delivered = targetConn != null && targetConn.isOpen();

        JSONObject msg = new JSONObject();
        msg.put("id", nonEmptyOrUuid(data.optString("id", ""), "dm"));
        msg.put("threadId", tid);
        msg.put("senderId", senderId);
        msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
        msg.put("text", text);
        msg.put("timestamp", formatClockNow());
        msg.put("createdAt", System.currentTimeMillis());
        msg.put("status", delivered ? "delivered" : "sent");
        JSONObject replyTo = sanitizeReplyPreview(data);
        if (replyTo != null) msg.put("replyTo", replyTo);
        if (data.optBoolean("forwarded", false)) msg.put("forwarded", true);

        boolean inserted = appendThreadMessage(tid, msg);
        sendEvent(conn, "chat:message", msg);
        if (inserted && delivered && targetConn != conn) {
            sendEvent(targetConn, "chat:message", msg);
        }
    }

    private void handleChatSendImage(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null) {
            sendEvent(conn, "peer:reregister_required", new JSONObject().put("reason", "unregistered"));
            return;
        }
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        String imgUrl = data.optString("imageDataUrl", "").trim();
        if (targetId.isEmpty() || !isSafeRasterImageDataUrl(imgUrl, MAX_IMAGE_DATA_URL_BYTES, true)) return;

        JSONObject sender = peersByDeviceId.get(senderId);
        String tid = makeThreadId(senderId, targetId);
        WebSocket targetConn = connByDeviceId.get(targetId);
        boolean delivered = targetConn != null && targetConn.isOpen();

        JSONObject msg = new JSONObject();
        msg.put("id", nonEmptyOrUuid(data.optString("id", ""), "dmimg"));
        msg.put("threadId", tid);
        msg.put("senderId", senderId);
        msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
        msg.put("imageDataUrl", imgUrl);
        msg.put("imageName", cleanStr(data.optString("imageName", "photo.jpg"), 120));
        String caption = cleanStr(data.optString("caption", ""), 500);
        if (!caption.isEmpty()) msg.put("text", caption);
        msg.put("timestamp", formatClockNow());
        msg.put("createdAt", System.currentTimeMillis());
        msg.put("status", delivered ? "delivered" : "sent");
        JSONObject replyTo = sanitizeReplyPreview(data);
        if (replyTo != null) msg.put("replyTo", replyTo);
        if (data.optBoolean("forwarded", false)) msg.put("forwarded", true);

        boolean inserted = appendThreadMessage(tid, msg);
        sendEvent(conn, "chat:message", msg);
        if (inserted && delivered && targetConn != conn) {
            sendEvent(targetConn, "chat:message", msg);
        }
    }

    private void handleChatSendPtt(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        String audioBase64 = data.optString("audioBase64", "");
        if (senderId == null || targetId.isEmpty() || audioBase64.isEmpty()) return;

        JSONObject sender = peersByDeviceId.get(senderId);
        String tid = makeThreadId(senderId, targetId);
        WebSocket targetConn = connByDeviceId.get(targetId);
        boolean delivered = targetConn != null && targetConn.isOpen();

        JSONObject voice = new JSONObject();
        voice.put("durationSec", data.optDouble("durationSec", 1.0));
        voice.put("mimeType", data.optString("mimeType", "audio/webm"));
        voice.put("waveform", data.optJSONArray("waveform") != null ? data.optJSONArray("waveform") : new JSONArray());
        voice.put("audioBase64", audioBase64);

        JSONObject msg = new JSONObject();
        msg.put("id", nonEmptyOrUuid(data.optString("id", ""), "dmptt"));
        msg.put("threadId", tid);
        msg.put("senderId", senderId);
        msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
        msg.put("voiceNote", voice);
        msg.put("timestamp", formatClockNow());
        msg.put("createdAt", System.currentTimeMillis());
        msg.put("status", delivered ? "delivered" : "sent");
        JSONObject replyTo = sanitizeReplyPreview(data);
        if (replyTo != null) msg.put("replyTo", replyTo);
        if (data.optBoolean("forwarded", false)) msg.put("forwarded", true);

        boolean inserted = appendThreadMessage(tid, msg);
        sendEvent(conn, "chat:ptt_receive", msg);
        if (inserted && delivered && targetConn != conn) {
            sendEvent(targetConn, "chat:ptt_receive", msg);
        }
    }

    private void handleChatMarkRead(WebSocket conn, JSONObject data) throws Exception {
        String readerId = deviceIdByConn.get(conn);
        String tid = cleanStr(data.optString("threadId", ""), 140);
        if (readerId == null || tid.isEmpty()) return;

        List<JSONObject> list = directThreads.get(tid);
        if (list == null) return;

        JSONArray readIds = new JSONArray();
        String otherPeerId = null;
        synchronized (list) {
            for (JSONObject m : list) {
                String sid = m.optString("senderId", "");
                if (!sid.equals(readerId) && !"read".equals(m.optString("status"))) {
                    m.put("status", "read");
                    readIds.put(m.optString("id"));
                    otherPeerId = sid;
                }
            }
        }
        if (readIds.length() > 0 && otherPeerId != null) {
            JSONObject receipt = new JSONObject();
            receipt.put("threadId", tid);
            receipt.put("messageIds", readIds);
            sendEvent(conn, "chat:read_receipt", receipt);
            WebSocket other = connByDeviceId.get(otherPeerId);
            if (other != null && other.isOpen() && other != conn) {
                sendEvent(other, "chat:read_receipt", receipt);
            }
        }
    }

    private void handleChatReact(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String tid = cleanStr(data.optString("threadId", ""), 140);
        String messageId = cleanStr(data.optString("messageId", ""), 80);
        String emoji = cleanStr(data.optString("emoji", ""), 16);
        if (actorId == null || tid.isEmpty() || messageId.isEmpty() || emoji.isEmpty()) return;

        List<JSONObject> list = directThreads.get(tid);
        JSONObject updatedReactions = null;
        if (list != null) {
            synchronized (list) {
                for (JSONObject m : list) {
                    if (messageId.equals(m.optString("id"))) {
                        JSONObject reactions = m.optJSONObject("reactions");
                        if (reactions == null) reactions = new JSONObject();
                        if (emoji.equals(reactions.optString(actorId, ""))) {
                            reactions.remove(actorId);
                        } else {
                            reactions.put(actorId, emoji);
                        }
                        m.put("reactions", reactions);
                        updatedReactions = reactions;
                        break;
                    }
                }
            }
        }

        JSONObject payload = new JSONObject();
        payload.put("threadId", tid);
        payload.put("messageId", messageId);
        payload.put("actorId", actorId);
        payload.put("emoji", emoji);
        if (updatedReactions != null) {
            payload.put("reactions", updatedReactions);
        } else {
            payload.put("toggleOnly", true);
        }

        for (String pid : extractThreadParticipants(tid)) {
            WebSocket target = connByDeviceId.get(pid);
            if (target != null && target.isOpen()) {
                sendEvent(target, "chat:reaction_updated", payload);
            }
        }
    }

    private void handleChatDeleteMessage(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String tid = cleanStr(data.optString("threadId", ""), 140);
        String messageId = cleanStr(data.optString("messageId", ""), 80);
        if (actorId == null || tid.isEmpty() || messageId.isEmpty()) return;
        if (!isParticipantInThread(tid, actorId)) return;

        List<JSONObject> list = directThreads.get(tid);
        if (list != null) {
            synchronized (list) {
                Iterator<JSONObject> it = list.iterator();
                while (it.hasNext()) {
                    if (messageId.equals(it.next().optString("id"))) {
                        it.remove();
                        break;
                    }
                }
            }
        }

        JSONObject payload = new JSONObject();
        payload.put("threadId", tid);
        payload.put("messageId", messageId);
        for (String pid : extractThreadParticipants(tid)) {
            WebSocket target = connByDeviceId.get(pid);
            if (target != null && target.isOpen()) {
                sendEvent(target, "chat:message_deleted", payload);
            }
        }
    }

    private void handleChatPinMessage(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String tid = cleanStr(data.optString("threadId", ""), 140);
        String messageId = cleanStr(data.optString("messageId", ""), 80);
        if (actorId == null || tid.isEmpty() || messageId.isEmpty()) return;
        if (!isParticipantInThread(tid, actorId)) return;

        boolean hasExplicitPinned = data.has("pinned");
        boolean nextPinned = hasExplicitPinned ? data.optBoolean("pinned", true) : true;
        List<JSONObject> list = directThreads.get(tid);
        if (list != null) {
            synchronized (list) {
                if (!hasExplicitPinned) {
                    for (JSONObject m : list) {
                        if (messageId.equals(m.optString("id"))) {
                            nextPinned = !m.optBoolean("pinned", false);
                            break;
                        }
                    }
                }
                for (JSONObject m : list) {
                    m.put("pinned", messageId.equals(m.optString("id")) && nextPinned);
                }
            }
        }

        JSONObject payload = new JSONObject();
        payload.put("threadId", tid);
        payload.put("messageId", messageId);
        payload.put("pinned", nextPinned);
        for (String pid : extractThreadParticipants(tid)) {
            WebSocket target = connByDeviceId.get(pid);
            if (target != null && target.isOpen()) {
                sendEvent(target, "chat:message_pinned", payload);
            }
        }
    }

    private void handleChatDeleteThread(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String tid = cleanStr(data.optString("threadId", ""), 140);
        if (tid.isEmpty()) {
            String targetPeerId = cleanStr(data.optString("targetPeerId", ""), 64);
            if (actorId != null && !targetPeerId.isEmpty()) {
                tid = makeThreadId(actorId, targetPeerId);
            }
        }
        if (actorId == null || tid.isEmpty() || !isParticipantInThread(tid, actorId)) return;

        directThreads.remove(tid);
        List<JSONObject> canvasStrokes = canvasStrokesByRoom.get(tid);
        if (canvasStrokes != null) canvasStrokes.clear();

        String[] participants = extractThreadParticipants(tid);
        JSONArray peerIds = new JSONArray();
        for (String pid : participants) peerIds.put(pid);

        JSONObject payload = new JSONObject();
        payload.put("threadId", tid);
        payload.put("peerIds", peerIds);
        for (String pid : participants) {
            WebSocket target = connByDeviceId.get(pid);
            if (target != null && target.isOpen()) {
                sendEvent(target, "chat:thread_deleted", payload);
            }
        }
    }

    private static boolean isSafeRasterImageDataUrl(String val, int maxLen, boolean allowGif) {
        if (val == null) return false;
        String trimmed = val.trim();
        if (trimmed.isEmpty() || trimmed.length() > maxLen) return false;
        int commaIdx = trimmed.indexOf(',');
        if (commaIdx <= 0) return false;
        String header = trimmed.substring(0, commaIdx).toLowerCase(Locale.US);
        boolean validMime = "data:image/png;base64".equals(header)
            || "data:image/jpeg;base64".equals(header)
            || "data:image/jpg;base64".equals(header)
            || "data:image/webp;base64".equals(header)
            || (allowGif && "data:image/gif;base64".equals(header));
        if (!validMime) return false;
        String b64 = trimmed.substring(commaIdx + 1);
        if (b64.isEmpty()) return false;
        for (int i = 0; i < b64.length(); i++) {
            char ch = b64.charAt(i);
            boolean ok = (ch >= 'A' && ch <= 'Z')
                || (ch >= 'a' && ch <= 'z')
                || (ch >= '0' && ch <= '9')
                || ch == '+' || ch == '/' || ch == '=' || ch == '\n' || ch == '\r';
            if (!ok) return false;
        }
        return true;
    }

    private boolean isGroupMember(JSONObject group, String deviceId) {
        if (group == null || deviceId == null || deviceId.isEmpty()) return false;
        String gid = group.optString("id", "");
        Set<String> leftSet = groupLeftMembers.get(gid);
        if (leftSet != null && leftSet.contains(deviceId)) return false;
        if ("group-broadcast".equals(gid)) return true;
        JSONArray memberIds = group.optJSONArray("memberIds");
        if (memberIds == null || memberIds.length() == 0) return true;
        for (int i = 0; i < memberIds.length(); i++) {
            if (deviceId.equals(memberIds.optString(i, ""))) {
                return true;
            }
        }
        return false;
    }

    private void broadcastToGroupMembers(JSONObject group, String event, Object data, WebSocket exclude) {
        if (group == null) return;
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("event", event);
            envelope.put("data", data);
            String payload = envelope.toString();
            for (WebSocket client : allOpenConnections) {
                if (client == null || client == exclude) continue;
                if (!client.isOpen()) {
                    allOpenConnections.remove(client);
                    continue;
                }
                if (!isConnAuthorized(client)) continue;
                String pid = deviceIdByConn.get(client);
                if (pid == null || !isGroupMember(group, pid)) continue;
                try {
                    client.send(payload);
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
    }

    private JSONObject ensureGroupExists(String groupId, String actorId, String fallbackName, String fallbackColor) throws Exception {
        JSONObject existing = groups.get(groupId);
        if (existing != null) return existing;
        // Non-host clients cannot spawn arbitrary new groups
        if (!"group-broadcast".equals(groupId) && (hostDeviceId == null || !hostDeviceId.equals(actorId))) {
            return null;
        }
        JSONObject g = new JSONObject();
        g.put("id", groupId);
        g.put("name", fallbackName != null && !fallbackName.isEmpty() ? fallbackName : "Group Chat");
        g.put("description", "Local group chat");
        g.put("accentColor", fallbackColor != null && !fallbackColor.isEmpty() ? fallbackColor : "#0D7A72");
        g.put("createdBy", actorId != null ? actorId : "system");
        g.put("createdAt", System.currentTimeMillis());
        JSONArray members = new JSONArray();
        if (actorId != null) members.put(actorId);
        g.put("memberIds", members);
        groups.put(groupId, g);
        groupMessages.putIfAbsent(groupId, Collections.synchronizedList(new ArrayList<>()));
        JSONObject created = new JSONObject();
        created.put("group", g);
        broadcastToGroupMembers(g, "group:created", created, null);
        return g;
    }

    private void sendGroupUnauthorized(WebSocket conn, String message) {
        try {
            JSONObject err = new JSONObject();
            err.put("code", "FORBIDDEN");
            err.put("message", message);
            sendEvent(conn, "group:error", err);
        } catch (Exception ignored) {}
    }

    private void handleGroupCreate(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendGroupUnauthorized(conn, "Only the Host can create groups.");
            return;
        }
        String actorId = deviceIdByConn.get(conn);
        if (actorId == null) return;
        String id = nonEmptyOrUuid(data.optString("id", ""), "group");
        if (groups.containsKey(id)) return;
        String name = cleanStr(data.optString("name", "New Group"), 40);
        if (name.isEmpty()) name = "New Group";

        Set<String> memberSet = new LinkedHashSet<>();
        memberSet.add(actorId);
        JSONArray rawMembers = data.optJSONArray("memberIds");
        if (rawMembers != null) {
            for (int i = 0; i < rawMembers.length(); i++) {
                String mid = cleanStr(rawMembers.optString(i, ""), 64);
                if (!mid.isEmpty()) memberSet.add(mid);
            }
        }
        JSONArray memberIds = new JSONArray();
        for (String mid : memberSet) memberIds.put(mid);

        JSONObject g = new JSONObject();
        g.put("id", id);
        g.put("name", name);
        g.put("description", memberSet.size() + " members");
        g.put("accentColor", cleanStr(data.optString("accentColor", "#0D7A72"), 16));
        String avatarUrl = data.optString("avatarUrl", "");
        if (isSafeRasterImageDataUrl(avatarUrl, MAX_GROUP_AVATAR_BYTES, false)) {
            g.put("avatarUrl", avatarUrl.trim());
        }
        g.put("createdBy", actorId);
        g.put("createdAt", System.currentTimeMillis());
        g.put("memberIds", memberIds);

        groups.put(id, g);
        groupMessages.putIfAbsent(id, Collections.synchronizedList(new ArrayList<>()));

        JSONObject out = new JSONObject();
        out.put("group", g);
        broadcastToGroupMembers(g, "group:created", out, null);
    }

    private void handleGroupAddMembers(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendGroupUnauthorized(conn, "Only the Host can add group members.");
            return;
        }
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        if (actorId == null || groupId.isEmpty()) return;

        JSONObject g = ensureGroupExists(groupId, actorId, data.optString("groupName", ""), data.optString("groupAccentColor", ""));
        if (g == null) return;
        Set<String> memberSet = new LinkedHashSet<>();
        JSONArray current = g.optJSONArray("memberIds");
        if (current != null) {
            for (int i = 0; i < current.length(); i++) memberSet.add(current.optString(i));
        }
        JSONArray toAdd = data.optJSONArray("memberIds");
        Set<String> leftSet = groupLeftMembers.get(groupId);
        if (toAdd != null) {
            for (int i = 0; i < toAdd.length(); i++) {
                String mid = cleanStr(toAdd.optString(i, ""), 64);
                if (!mid.isEmpty()) {
                    memberSet.add(mid);
                    if (leftSet != null) leftSet.remove(mid);
                }
            }
        }
        JSONArray updatedMembers = new JSONArray();
        for (String mid : memberSet) updatedMembers.put(mid);
        g.put("memberIds", updatedMembers);
        g.put("description", memberSet.size() + " members");

        JSONObject out = new JSONObject();
        out.put("group", g);
        broadcastToGroupMembers(g, "group:updated", out, null);
    }

    private void handleGroupUpdateAvatar(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendGroupUnauthorized(conn, "Only the Host can manage groups.");
            return;
        }
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        if (actorId == null || groupId.isEmpty()) return;

        JSONObject g = ensureGroupExists(groupId, actorId, data.optString("groupName", ""), data.optString("groupAccentColor", ""));
        if (g == null) return;
        if (data.isNull("avatarUrl") || data.optString("avatarUrl", "").trim().isEmpty()) {
            g.remove("avatarUrl");
        } else {
            String av = data.optString("avatarUrl", "");
            if (!isSafeRasterImageDataUrl(av, MAX_GROUP_AVATAR_BYTES, false)) return;
            g.put("avatarUrl", av.trim());
        }
        JSONObject out = new JSONObject();
        out.put("group", g);
        broadcastToGroupMembers(g, "group:updated", out, null);
    }

    private void handleGroupSendText(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        if (actorId == null) {
            sendEvent(conn, "peer:reregister_required", new JSONObject().put("reason", "unregistered"));
            return;
        }
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String text = cleanStr(data.optString("text", ""), 4000);
        if (groupId.isEmpty() || text.isEmpty()) return;

        JSONObject g = ensureGroupExists(groupId, actorId, data.optString("groupName", ""), data.optString("groupAccentColor", ""));
        if (g == null || !isGroupMember(g, actorId)) return;
        JSONObject sender = peersByDeviceId.get(actorId);

        JSONObject msg = new JSONObject();
        msg.put("id", nonEmptyOrUuid(data.optString("id", ""), "gmsg"));
        msg.put("groupId", groupId);
        msg.put("senderId", actorId);
        msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
        msg.put("senderColor", sender != null ? sender.optString("accentColor", "#0D7A72") : "#0D7A72");
        msg.put("text", text);
        msg.put("timestamp", formatClockNow());
        msg.put("createdAt", System.currentTimeMillis());
        JSONObject replyTo = sanitizeReplyPreview(data);
        if (replyTo != null) msg.put("replyTo", replyTo);
        if (data.optBoolean("forwarded", false)) msg.put("forwarded", true);

        boolean inserted = appendGroupMessage(groupId, msg);
        if (inserted) {
            broadcastToGroupMembers(g, "group:message", msg, null);
        } else {
            sendEvent(conn, "group:message", msg);
        }
    }

    private void handleGroupSendImage(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        if (actorId == null) {
            sendEvent(conn, "peer:reregister_required", new JSONObject().put("reason", "unregistered"));
            return;
        }
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String imgUrl = data.optString("imageDataUrl", "").trim();
        if (groupId.isEmpty() || !isSafeRasterImageDataUrl(imgUrl, MAX_IMAGE_DATA_URL_BYTES, true)) return;

        JSONObject g = ensureGroupExists(groupId, actorId, data.optString("groupName", ""), data.optString("groupAccentColor", ""));
        if (g == null || !isGroupMember(g, actorId)) return;
        JSONObject sender = peersByDeviceId.get(actorId);

        JSONObject msg = new JSONObject();
        msg.put("id", nonEmptyOrUuid(data.optString("id", ""), "gimg"));
        msg.put("groupId", groupId);
        msg.put("senderId", actorId);
        msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
        msg.put("senderColor", sender != null ? sender.optString("accentColor", "#0D7A72") : "#0D7A72");
        msg.put("imageDataUrl", imgUrl);
        msg.put("imageName", cleanStr(data.optString("imageName", "photo.jpg"), 120));
        String caption = cleanStr(data.optString("caption", ""), 500);
        if (!caption.isEmpty()) msg.put("text", caption);
        msg.put("timestamp", formatClockNow());
        msg.put("createdAt", System.currentTimeMillis());
        JSONObject replyTo = sanitizeReplyPreview(data);
        if (replyTo != null) msg.put("replyTo", replyTo);
        if (data.optBoolean("forwarded", false)) msg.put("forwarded", true);

        boolean inserted = appendGroupMessage(groupId, msg);
        if (inserted) {
            broadcastToGroupMembers(g, "group:message", msg, null);
        } else {
            sendEvent(conn, "group:message", msg);
        }
    }

    private void handleGroupSendPtt(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String audioBase64 = data.optString("audioBase64", "");
        if (actorId == null || groupId.isEmpty() || audioBase64.isEmpty() || audioBase64.length() > 4 * 1024 * 1024) return;

        JSONObject g = ensureGroupExists(groupId, actorId, data.optString("groupName", ""), data.optString("groupAccentColor", ""));
        if (g == null || !isGroupMember(g, actorId)) return;
        JSONObject sender = peersByDeviceId.get(actorId);

        JSONObject voice = new JSONObject();
        voice.put("durationSec", data.optDouble("durationSec", 1.0));
        String rawMime = cleanStr(data.optString("mimeType", "audio/webm"), 64);
        String safeMime = rawMime.matches("(?i)^audio/[a-z0-9.+-]+(;.*)?$") ? rawMime : "audio/webm";
        voice.put("mimeType", safeMime);
        voice.put("waveform", data.optJSONArray("waveform") != null ? data.optJSONArray("waveform") : new JSONArray());
        voice.put("audioBase64", audioBase64);

        JSONObject msg = new JSONObject();
        msg.put("id", nonEmptyOrUuid(data.optString("id", ""), "gptt"));
        msg.put("groupId", groupId);
        msg.put("senderId", actorId);
        msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
        msg.put("senderColor", sender != null ? sender.optString("accentColor", "#0D7A72") : "#0D7A72");
        msg.put("voiceNote", voice);
        msg.put("timestamp", formatClockNow());
        msg.put("createdAt", System.currentTimeMillis());
        JSONObject replyTo = sanitizeReplyPreview(data);
        if (replyTo != null) msg.put("replyTo", replyTo);
        if (data.optBoolean("forwarded", false)) msg.put("forwarded", true);

        boolean inserted = appendGroupMessage(groupId, msg);
        if (inserted) {
            broadcastToGroupMembers(g, "group:ptt_receive", msg, null);
        } else {
            sendEvent(conn, "group:ptt_receive", msg);
        }
    }

    private void handleGroupReact(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String messageId = cleanStr(data.optString("messageId", ""), 80);
        String emoji = cleanStr(data.optString("emoji", ""), 16);
        if (actorId == null || groupId.isEmpty() || messageId.isEmpty() || emoji.isEmpty()) return;

        JSONObject g = groups.get(groupId);
        if (g == null || !isGroupMember(g, actorId)) return;

        List<JSONObject> list = groupMessages.get(groupId);
        JSONObject updatedReactions = null;
        if (list != null) {
            synchronized (list) {
                for (JSONObject m : list) {
                    if (messageId.equals(m.optString("id"))) {
                        JSONObject reactions = m.optJSONObject("reactions");
                        if (reactions == null) reactions = new JSONObject();
                        if (emoji.equals(reactions.optString(actorId, ""))) {
                            reactions.remove(actorId);
                        } else {
                            reactions.put(actorId, emoji);
                        }
                        m.put("reactions", reactions);
                        updatedReactions = reactions;
                        break;
                    }
                }
            }
        }

        JSONObject payload = new JSONObject();
        payload.put("groupId", groupId);
        payload.put("messageId", messageId);
        payload.put("actorId", actorId);
        payload.put("emoji", emoji);
        if (updatedReactions != null) {
            payload.put("reactions", updatedReactions);
        } else {
            payload.put("toggleOnly", true);
        }
        broadcastToGroupMembers(g, "group:reaction_updated", payload, null);
    }

    private void handleGroupDeleteMessage(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String messageId = cleanStr(data.optString("messageId", ""), 80);
        if (actorId == null || groupId.isEmpty() || messageId.isEmpty()) return;

        JSONObject g = groups.get(groupId);
        if (g == null || !isGroupMember(g, actorId)) return;

        List<JSONObject> list = groupMessages.get(groupId);
        if (list != null) {
            synchronized (list) {
                Iterator<JSONObject> it = list.iterator();
                while (it.hasNext()) {
                    JSONObject m = it.next();
                    if (messageId.equals(m.optString("id"))) {
                        String senderId = m.optString("senderId", "");
                        if (!senderId.equals(actorId) && !isVerifiedHost(conn)) {
                            return;
                        }
                        it.remove();
                        break;
                    }
                }
            }
        }

        JSONObject payload = new JSONObject();
        payload.put("groupId", groupId);
        payload.put("messageId", messageId);
        broadcastToGroupMembers(g, "group:message_deleted", payload, null);
    }

    private void handleGroupPinMessage(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String messageId = cleanStr(data.optString("messageId", ""), 80);
        if (actorId == null || groupId.isEmpty() || messageId.isEmpty()) return;

        JSONObject g = groups.get(groupId);
        if (g == null || !isGroupMember(g, actorId)) return;

        boolean hasExplicitPinned = data.has("pinned");
        boolean nextPinned = hasExplicitPinned ? data.optBoolean("pinned", true) : true;
        List<JSONObject> list = groupMessages.get(groupId);
        if (list != null) {
            synchronized (list) {
                if (!hasExplicitPinned) {
                    for (JSONObject m : list) {
                        if (messageId.equals(m.optString("id"))) {
                            nextPinned = !m.optBoolean("pinned", false);
                            break;
                        }
                    }
                }
                for (JSONObject m : list) {
                    m.put("pinned", messageId.equals(m.optString("id")) && nextPinned);
                }
            }
        }

        JSONObject payload = new JSONObject();
        payload.put("groupId", groupId);
        payload.put("messageId", messageId);
        payload.put("pinned", nextPinned);
        broadcastToGroupMembers(g, "group:message_pinned", payload, null);
    }

    private void handleGroupLeave(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        if (actorId == null || groupId.isEmpty()) return;

        groupLeftMembers.computeIfAbsent(groupId, k -> ConcurrentHashMap.newKeySet()).add(actorId);

        JSONObject g = groups.get(groupId);
        if (g != null) {
            JSONArray current = g.optJSONArray("memberIds");
            if (current != null) {
                JSONArray nextMembers = new JSONArray();
                for (int i = 0; i < current.length(); i++) {
                    String mid = current.optString(i, "");
                    if (!mid.isEmpty() && !mid.equals(actorId)) {
                        nextMembers.put(mid);
                    }
                }
                g.put("memberIds", nextMembers);
                if (!g.optBoolean("pinned", false)) {
                    g.put("description", nextMembers.length() + " members");
                }
            }
            JSONObject updated = new JSONObject();
            updated.put("group", g);
            broadcastToGroupMembers(g, "group:updated", updated, conn);
        }

        JSONObject leftPayload = new JSONObject();
        leftPayload.put("groupId", groupId);
        leftPayload.put("peerId", actorId);
        sendEvent(conn, "group:left", leftPayload);
    }

    private void handleGroupWtStart(WebSocket conn, JSONObject data) throws Exception {
        String speakerId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        if (speakerId == null || groupId.isEmpty()) return;
        JSONObject g = groups.get(groupId);
        if (g == null || !isGroupMember(g, speakerId)) return;
        JSONObject speaker = peersByDeviceId.get(speakerId);
        if (speaker == null) return;

        long now = System.currentTimeMillis();
        JSONObject existing = walkieFloorByGroup.get(groupId);
        if (existing != null) {
            String currentSpeaker = existing.optString("activeSpeakerId", "");
            long lastAct = existing.optLong("lastActivityAt", 0L);
            if (!currentSpeaker.isEmpty() && !currentSpeaker.equals(speakerId) && (now - lastAct) < WT_FLOOR_TIMEOUT_MS) {
                sendEvent(conn, "group:wt_state", existing);
                return;
            }
        }

        JSONObject floor = new JSONObject();
        floor.put("groupId", groupId);
        floor.put("activeSpeakerId", speakerId);
        floor.put("activeSpeakerName", speaker.optString("name", "Peer"));
        floor.put("activeSpeakerColor", speaker.optString("accentColor", "#2589FF"));
        floor.put("startedAt", now);
        floor.put("lastActivityAt", now);
        walkieFloorByGroup.put(groupId, floor);
        broadcastToGroupMembers(g, "group:wt_state", floor, null);
    }

    private void handleGroupWtChunk(WebSocket conn, JSONObject data) throws Exception {
        String speakerId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        String pcmBase64 = data.optString("pcmBase64", "");
        if (speakerId == null || groupId.isEmpty() || pcmBase64.isEmpty() || pcmBase64.length() > MAX_WT_CHUNK_BASE64_LEN) {
            return;
        }
        JSONObject g = groups.get(groupId);
        if (g == null || !isGroupMember(g, speakerId)) return;

        JSONObject floor = walkieFloorByGroup.get(groupId);
        if (floor == null || !speakerId.equals(floor.optString("activeSpeakerId", ""))) {
            return;
        }
        floor.put("lastActivityAt", System.currentTimeMillis());

        int sampleRate = Math.max(8000, Math.min(48000, data.optInt("sampleRate", 16000)));
        double level = Math.max(0.1, Math.min(1.0, data.optDouble("level", 0.35)));

        JSONObject out = new JSONObject();
        out.put("groupId", groupId);
        out.put("speakerId", speakerId);
        out.put("speakerName", floor.optString("activeSpeakerName", "Peer"));
        out.put("pcmBase64", pcmBase64);
        out.put("sampleRate", sampleRate);
        out.put("level", level);

        broadcastToGroupMembers(g, "group:wt_chunk", out, conn);
    }

    private void handleGroupWtStop(WebSocket conn, JSONObject data) throws Exception {
        String speakerId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 80);
        if (speakerId == null || groupId.isEmpty()) return;

        JSONObject floor = walkieFloorByGroup.get(groupId);
        if (floor != null && speakerId.equals(floor.optString("activeSpeakerId", ""))) {
            walkieFloorByGroup.remove(groupId);
            JSONObject cleared = new JSONObject();
            cleared.put("groupId", groupId);
            cleared.put("activeSpeakerId", JSONObject.NULL);
            JSONObject g = groups.get(groupId);
            if (g != null) {
                broadcastToGroupMembers(g, "group:wt_state", cleared, null);
            } else {
                broadcastEvent("group:wt_state", cleared);
            }
        }
    }

    private boolean isDmParticipant(String roomOrThreadId, String deviceId) {
        if (roomOrThreadId == null || deviceId == null || deviceId.isEmpty()) return false;
        if (!roomOrThreadId.startsWith("dm:")) return true;
        String[] parts = roomOrThreadId.split(":");
        return parts.length == 3 && (deviceId.equals(parts[1]) || deviceId.equals(parts[2]));
    }

    private void handleCanvasJoin(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String room = cleanStr(data.optString("room", ""), 140);
        if (actorId == null || room.isEmpty()) return;
        if (room.startsWith("dm:") && !isDmParticipant(room, actorId)) return;
        canvasSubscribersByRoom.computeIfAbsent(room, k -> ConcurrentHashMap.newKeySet()).add(conn);
        List<JSONObject> strokes = canvasStrokesByRoom.computeIfAbsent(room, k -> Collections.synchronizedList(new ArrayList<>()));
        JSONObject history = new JSONObject();
        history.put("room", room);
        history.put("strokes", listToJsonArray(strokes));
        sendEvent(conn, "canvas:history", history);
    }

    private void handleCanvasLeave(WebSocket conn, JSONObject data) {
        String room = cleanStr(data.optString("room", ""), 140);
        Set<WebSocket> subs = canvasSubscribersByRoom.get(room);
        if (subs != null) subs.remove(conn);
    }

    private void handleCanvasDraw(WebSocket conn, JSONObject data) {
        String actorId = deviceIdByConn.get(conn);
        String room = cleanStr(data.optString("room", ""), 140);
        if (actorId == null || room.isEmpty()) return;
        if (room.startsWith("dm:") && !isDmParticipant(room, actorId)) return;
        List<JSONObject> strokes = canvasStrokesByRoom.computeIfAbsent(room, k -> Collections.synchronizedList(new ArrayList<>()));
        synchronized (strokes) {
            strokes.add(data);
            if (strokes.size() > MAX_CANVAS_STROKES) {
                strokes.remove(0);
            }
        }
        Set<WebSocket> subs = canvasSubscribersByRoom.get(room);
        if (subs != null) {
            for (WebSocket sub : subs) {
                if (sub != conn && sub.isOpen()) {
                    sendEvent(sub, "canvas:draw", data);
                }
            }
        }
    }

    private void handleCanvasClear(WebSocket conn, JSONObject data) {
        String actorId = deviceIdByConn.get(conn);
        String room = cleanStr(data.optString("room", ""), 140);
        if (actorId == null || room.isEmpty()) return;
        if (room.startsWith("dm:") && !isDmParticipant(room, actorId)) return;
        List<JSONObject> strokes = canvasStrokesByRoom.get(room);
        if (strokes != null) strokes.clear();
        Set<WebSocket> subs = canvasSubscribersByRoom.get(room);
        if (subs != null) {
            for (WebSocket sub : subs) {
                if (sub != conn && sub.isOpen()) {
                    sendEvent(sub, "canvas:clear", data);
                }
            }
        }
    }

    private void handleFileInit(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        String targetGroupId = cleanStr(data.optString("targetGroupId", ""), 64);
        String transferId = cleanStr(data.optString("transferId", ""), 80);
        if (senderId == null || (targetId.isEmpty() && targetGroupId.isEmpty()) || transferId.isEmpty()) return;

        JSONObject targetGroup = null;
        if (!targetGroupId.isEmpty()) {
            targetGroup = groups.get(targetGroupId);
            if (targetGroup == null || !isGroupMember(targetGroup, senderId)) return;
        }

        JSONObject sender = peersByDeviceId.get(senderId);
        String tid = targetGroupId.isEmpty() ? makeThreadId(senderId, targetId) : "";
        long sizeBytes = data.optLong("sizeBytes", 0);
        double sizeMB = Math.round((sizeBytes / (1024.0 * 1024.0)) * 100.0) / 100.0;

        JSONObject meta = new JSONObject();
        meta.put("id", transferId);
        meta.put("name", cleanStr(data.optString("name", "file.bin"), 160));
        meta.put("mimeType", cleanStr(data.optString("mimeType", "application/octet-stream"), 100));
        meta.put("sizeBytes", sizeBytes);
        meta.put("sizeMB", sizeMB);
        meta.put("totalChunks", Math.max(1, data.optInt("totalChunks", 1)));
        meta.put("chunkSize", data.optInt("chunkSize", 524288));
        meta.put("receivedChunks", 0);
        meta.put("transferredMB", 0);
        meta.put("speedMBps", 0);
        meta.put("status", "transferring");
        meta.put("category", cleanStr(data.optString("category", "document"), 24));
        meta.put("senderDeviceId", senderId);
        meta.put("targetPeerId", targetId);
        meta.put("targetThreadId", tid);
        if (!targetGroupId.isEmpty()) {
            meta.put("targetGroupId", targetGroupId);
        }
        meta.put("relayMode", "chunked");

        activeTransfers.put(transferId, meta);

        if (targetGroup != null) {
            JSONObject gmsg = new JSONObject();
            gmsg.put("id", nonEmptyOrUuid(data.optString("messageId", ""), "gmsg-ft"));
            gmsg.put("groupId", targetGroupId);
            gmsg.put("senderId", senderId);
            gmsg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
            gmsg.put("senderColor", sender != null ? sender.optString("accentColor", "#007AFF") : "#007AFF");
            gmsg.put("timestamp", formatClockNow());
            gmsg.put("createdAt", System.currentTimeMillis());
            gmsg.put("fileTransfer", meta);

            appendGroupMessage(targetGroupId, gmsg);

            JSONObject offered = new JSONObject();
            offered.put("scope", "group");
            offered.put("groupMessage", gmsg);
            offered.put("meta", meta);
            broadcastToGroupMembers(targetGroup, "file:offered", offered, null);
        } else {
            JSONObject msg = new JSONObject();
            msg.put("id", nonEmptyOrUuid(data.optString("messageId", ""), "msg-ft"));
            msg.put("threadId", tid);
            msg.put("senderId", senderId);
            msg.put("senderName", sender != null ? sender.optString("name", "Peer") : "Peer");
            msg.put("timestamp", formatClockNow());
            msg.put("createdAt", System.currentTimeMillis());
            msg.put("status", "delivered");
            msg.put("fileTransfer", meta);

            appendThreadMessage(tid, msg);

            JSONObject offered = new JSONObject();
            offered.put("scope", "dm");
            offered.put("message", msg);
            offered.put("meta", meta);
            sendEvent(conn, "file:offered", offered);
            WebSocket target = connByDeviceId.get(targetId);
            if (target != null && target.isOpen() && target != conn) {
                sendEvent(target, "file:offered", offered);
            }
        }
    }

    private void handleFileChunk(WebSocket conn, JSONObject data, String ackId) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String transferId = cleanStr(data.optString("transferId", ""), 80);
        JSONObject meta = activeTransfers.get(transferId);
        if (actorId == null || meta == null || !actorId.equals(meta.optString("senderDeviceId", ""))) {
            sendAck(conn, ackId, false);
            return;
        }
        int chunkIndex = data.optInt("chunkIndex", 0);
        int totalChunks = Math.max(1, meta.optInt("totalChunks", 1));
        int nextCount = Math.min(totalChunks, chunkIndex + 1);
        double sizeMB = meta.optDouble("sizeMB", 0);
        double transferredMB = Math.round((sizeMB * nextCount / (double) totalChunks) * 100.0) / 100.0;
        String status = nextCount >= totalChunks ? "completed" : "transferring";
        meta.put("receivedChunks", nextCount);
        meta.put("transferredMB", transferredMB);
        meta.put("status", status);

        JSONObject out = new JSONObject();
        out.put("transferId", transferId);
        out.put("chunkIndex", chunkIndex);
        out.put("totalChunks", totalChunks);
        out.put("transferredMB", transferredMB);
        out.put("speedMBps", Math.max(2.5, data.optDouble("speedMBps", 8.0)));
        out.put("status", status);
        out.put("dataBase64", data.optString("dataBase64", ""));

        String targetGroupId = meta.optString("targetGroupId", "");
        if (!targetGroupId.isEmpty()) {
            JSONObject g = groups.get(targetGroupId);
            if (g != null) {
                broadcastToGroupMembers(g, "file:chunk", out, conn);
            }
        } else {
            String targetId = meta.optString("targetPeerId", "");
            WebSocket target = connByDeviceId.get(targetId);
            if (target != null && target.isOpen()) {
                sendEvent(target, "file:chunk", out);
            }
        }
        if ("completed".equals(status)) {
            activeTransfers.remove(transferId);
        }
        sendAck(conn, ackId, true);
    }

    private void handleFileControl(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String transferId = cleanStr(data.optString("transferId", ""), 80);
        JSONObject meta = activeTransfers.get(transferId);
        if (actorId == null || meta == null) return;
        String senderId = meta.optString("senderDeviceId", "");
        String targetId = meta.optString("targetPeerId", "");
        String targetGroupId = meta.optString("targetGroupId", "");
        JSONObject targetGroup = targetGroupId.isEmpty() ? null : groups.get(targetGroupId);
        if (targetGroup != null) {
            if (!isGroupMember(targetGroup, actorId)) return;
        } else if (!actorId.equals(senderId) && !actorId.equals(targetId)) {
            return;
        }

        String action = data.optString("action", "pause");
        String status = "resume".equals(action) ? "transferring" : "paused";
        meta.put("status", status);

        JSONObject out = new JSONObject();
        out.put("transferId", transferId);
        out.put("status", status);
        if (data.has("fromChunkIndex")) out.put("fromChunkIndex", data.optInt("fromChunkIndex", 0));

        if (targetGroup != null) {
            broadcastToGroupMembers(targetGroup, "file:control", out, null);
        } else {
            WebSocket sender = connByDeviceId.get(senderId);
            WebSocket target = connByDeviceId.get(targetId);
            if (sender != null && sender.isOpen()) sendEvent(sender, "file:control", out);
            if (target != null && target.isOpen() && target != sender) sendEvent(target, "file:control", out);
        }
    }

    private void handleFileResumeRequest(WebSocket conn, JSONObject data) throws Exception {
        String actorId = deviceIdByConn.get(conn);
        String transferId = cleanStr(data.optString("transferId", ""), 80);
        JSONObject meta = activeTransfers.get(transferId);
        if (actorId == null || meta == null) return;
        String senderId = meta.optString("senderDeviceId", "");
        String targetId = meta.optString("targetPeerId", "");
        String targetGroupId = meta.optString("targetGroupId", "");
        JSONObject targetGroup = targetGroupId.isEmpty() ? null : groups.get(targetGroupId);
        if (targetGroup != null) {
            if (!isGroupMember(targetGroup, actorId)) return;
        } else if (!actorId.equals(senderId) && !actorId.equals(targetId)) {
            return;
        }

        WebSocket sender = connByDeviceId.get(senderId);
        if (sender != null && sender.isOpen()) {
            JSONObject out = new JSONObject();
            out.put("transferId", transferId);
            out.put("fromChunkIndex", data.optInt("fromChunkIndex", 0));
            sendEvent(sender, "file:resume_from", out);
        }
    }

    private void handleWebRtcRelay(WebSocket conn, String event, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        if (senderId == null || targetId.isEmpty()) return;

        if ("webrtc:call_invite".equals(event) || "webrtc:call_accept".equals(event)) {
            activeCallPeerByDeviceId.put(senderId, targetId);
            activeCallPeerByDeviceId.put(targetId, senderId);
        } else if ("webrtc:call_reject".equals(event) || "webrtc:call_end".equals(event)) {
            if (targetId.equals(activeCallPeerByDeviceId.get(senderId))) {
                activeCallPeerByDeviceId.remove(senderId);
            }
            if (senderId.equals(activeCallPeerByDeviceId.get(targetId))) {
                activeCallPeerByDeviceId.remove(targetId);
            }
        }

        WebSocket target = connByDeviceId.get(targetId);
        if (target == null || !target.isOpen()) return;

        JSONObject sender = peersByDeviceId.get(senderId);
        JSONObject relay = new JSONObject(data.toString());
        relay.put("fromPeerId", senderId);
        if ("webrtc:call_invite".equals(event) && sender != null) {
            relay.put("fromPeerName", sender.optString("name", "Peer"));
            relay.put("fromPeerInitials", sender.optString("initials", "P"));
            if (sender.has("avatarUrl")) relay.put("fromPeerAvatarUrl", sender.optString("avatarUrl"));
            relay.put("fromPeerIp", sender.optString("ipAddress", "192.168.43.1"));
        }
        sendEvent(target, event, relay);
    }

    private String resolveClientIp(WebSocket conn) {
        if (conn == null) return "unknown";
        String proxied = proxiedClientIpByConn.get(conn);
        if (proxied != null && !proxied.isEmpty()) return proxied;
        if (conn.getRemoteSocketAddress() != null && conn.getRemoteSocketAddress().getAddress() != null) {
            return conn.getRemoteSocketAddress().getAddress().getHostAddress();
        }
        return "unknown";
    }

    private boolean isLoopbackConnection(WebSocket conn) {
        if (conn == null || conn.getRemoteSocketAddress() == null || conn.getRemoteSocketAddress().getAddress() == null) {
            return false;
        }
        // Connections forwarded by LocalTlsProxyServer arrive on 127.0.0.1 but are REMOTE hotspot clients!
        if (proxiedClientIpByConn.containsKey(conn)) {
            return false;
        }
        return conn.getRemoteSocketAddress().getAddress().isLoopbackAddress();
    }

    private boolean isVerifiedHost(WebSocket conn) {
        if (conn == null || hostConn == null || hostDeviceId == null) return false;
        String senderId = deviceIdByConn.get(conn);
        return conn == hostConn && isLoopbackConnection(conn) && hostDeviceId.equals(senderId);
    }

    private void sendCctvUnauthorized(WebSocket conn) {
        try {
            JSONObject err = new JSONObject();
            err.put("code", "FORBIDDEN");
            err.put("message", "Only the verified Host device can control CCTV monitoring.");
            sendEvent(conn, "cctv:error", err);
        } catch (Exception ignored) {}
    }

    private void handleCctvStart(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendCctvUnauthorized(conn);
            return;
        }
        String hId = hostDeviceId;
        JSONObject hostPeer = hId != null ? peersByDeviceId.get(hId) : null;
        String hostName = hostPeer != null ? hostPeer.optString("name", "Host") : "Host";
        String quality = cleanStr(data.optString("quality", "grid"), 16);
        if (!"grid".equals(quality) && !"focus".equals(quality) && !"paused".equals(quality)) {
            quality = "grid";
        }

        JSONArray rawTargets = data.optJSONArray("targetPeerIds");
        JSONArray started = new JSONArray();
        if (rawTargets != null) {
            int limit = Math.min(rawTargets.length(), 16);
            for (int i = 0; i < limit; i++) {
                String targetId = cleanStr(rawTargets.optString(i, ""), 64);
                if (targetId.isEmpty() || targetId.equals(hId)) continue;
                WebSocket targetConn = connByDeviceId.get(targetId);
                if (targetConn == null || !targetConn.isOpen()) continue;

                cctvActiveTargets.add(targetId);
                started.put(targetId);

                JSONObject cmd = new JSONObject();
                cmd.put("hostPeerId", hId);
                cmd.put("hostName", hostName);
                cmd.put("quality", quality);
                sendEvent(targetConn, "cctv:start", cmd);
            }
        }

        JSONObject updated = new JSONObject();
        JSONArray activeArr = new JSONArray();
        for (String id : cctvActiveTargets) activeArr.put(id);
        updated.put("activeTargets", activeArr);
        updated.put("startedTargets", started);
        sendEvent(conn, "cctv:session_updated", updated);
    }

    private void handleCctvStop(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendCctvUnauthorized(conn);
            return;
        }
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        if (targetId.isEmpty()) return;
        cctvActiveTargets.remove(targetId);

        WebSocket targetConn = connByDeviceId.get(targetId);
        if (targetConn != null && targetConn.isOpen()) {
            JSONObject stop = new JSONObject();
            stop.put("hostPeerId", hostDeviceId);
            stop.put("reason", "stopped_by_host");
            sendEvent(targetConn, "cctv:stop", stop);
        }

        JSONObject updated = new JSONObject();
        JSONArray activeArr = new JSONArray();
        for (String id : cctvActiveTargets) activeArr.put(id);
        updated.put("activeTargets", activeArr);
        sendEvent(conn, "cctv:session_updated", updated);
    }

    private void handleCctvStopAll(WebSocket conn) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendCctvUnauthorized(conn);
            return;
        }
        List<String> targets = new ArrayList<>(cctvActiveTargets);
        cctvActiveTargets.clear();
        for (String targetId : targets) {
            WebSocket targetConn = connByDeviceId.get(targetId);
            if (targetConn != null && targetConn.isOpen()) {
                JSONObject stop = new JSONObject();
                stop.put("hostPeerId", hostDeviceId);
                stop.put("reason", "ended_by_host");
                sendEvent(targetConn, "cctv:stop", stop);
            }
        }
        JSONObject updated = new JSONObject();
        updated.put("activeTargets", new JSONArray());
        sendEvent(conn, "cctv:session_updated", updated);
    }

    private void handleCctvSetQuality(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendCctvUnauthorized(conn);
            return;
        }
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        String quality = cleanStr(data.optString("quality", ""), 16);
        if (targetId.isEmpty() || !cctvActiveTargets.contains(targetId)) return;
        if (!"grid".equals(quality) && !"focus".equals(quality) && !"paused".equals(quality)) return;

        WebSocket targetConn = connByDeviceId.get(targetId);
        if (targetConn != null && targetConn.isOpen()) {
            JSONObject cmd = new JSONObject();
            cmd.put("hostPeerId", hostDeviceId);
            cmd.put("quality", quality);
            sendEvent(targetConn, "cctv:set_quality", cmd);
        }
    }

    private void handleCctvControl(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendCctvUnauthorized(conn);
            return;
        }
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        String action = cleanStr(data.optString("action", ""), 24);
        if (targetId.isEmpty() || !cctvActiveTargets.contains(targetId)) return;
        if (!"toggle_torch".equals(action) && !"switch_camera".equals(action)) return;

        WebSocket targetConn = connByDeviceId.get(targetId);
        if (targetConn != null && targetConn.isOpen()) {
            JSONObject cmd = new JSONObject();
            cmd.put("hostPeerId", hostDeviceId);
            cmd.put("action", action);
            if (data.has("enabled")) {
                cmd.put("enabled", data.optBoolean("enabled", false));
            }
            if (data.has("facing")) {
                String facing = cleanStr(data.optString("facing", "environment"), 16);
                if ("user".equals(facing) || "environment".equals(facing)) {
                    cmd.put("facing", facing);
                }
            }
            sendEvent(targetConn, "cctv:control", cmd);
        }
    }

    private void handleCctvCameraState(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null || !cctvActiveTargets.contains(senderId)) return;
        WebSocket hConn = hostConn;
        if (hConn == null || !hConn.isOpen()) return;

        JSONObject out = new JSONObject();
        out.put("peerId", senderId);
        out.put("torchOn", data.optBoolean("torchOn", false));
        out.put("torchSupported", data.optBoolean("torchSupported", false));
        String facing = cleanStr(data.optString("cameraFacing", "environment"), 16);
        out.put("cameraFacing", "user".equals(facing) ? "user" : "environment");
        sendEvent(hConn, "cctv:camera_state", out);
    }

    private void handleCctvOffer(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null || !cctvActiveTargets.contains(senderId) || !data.has("sdp")) return;
        WebSocket hConn = hostConn;
        if (hConn == null || !hConn.isOpen()) return;

        JSONObject relay = new JSONObject();
        relay.put("fromPeerId", senderId);
        relay.put("sdp", data.get("sdp"));
        sendEvent(hConn, "cctv:offer", relay);
    }

    private void handleCctvAnswer(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn) || !data.has("sdp")) return;
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        if (targetId.isEmpty() || !cctvActiveTargets.contains(targetId)) return;

        WebSocket targetConn = connByDeviceId.get(targetId);
        if (targetConn != null && targetConn.isOpen()) {
            JSONObject relay = new JSONObject();
            relay.put("fromPeerId", hostDeviceId);
            relay.put("sdp", data.get("sdp"));
            sendEvent(targetConn, "cctv:answer", relay);
        }
    }

    private void handleCctvIce(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        if (senderId == null || targetId.isEmpty() || !data.has("candidate") || hostDeviceId == null) return;

        boolean fromHost = isVerifiedHost(conn);
        boolean allowed = (fromHost && cctvActiveTargets.contains(targetId))
                || (cctvActiveTargets.contains(senderId) && hostDeviceId.equals(targetId));
        if (!allowed) return;

        WebSocket targetConn = fromHost ? connByDeviceId.get(targetId) : hostConn;
        if (targetConn != null && targetConn.isOpen()) {
            JSONObject relay = new JSONObject();
            relay.put("fromPeerId", senderId);
            relay.put("candidate", data.get("candidate"));
            sendEvent(targetConn, "cctv:ice", relay);
        }
    }

    private void handleCctvClientExit(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null || !cctvActiveTargets.remove(senderId)) return;
        WebSocket hConn = hostConn;
        if (hConn != null && hConn.isOpen()) {
            JSONObject out = new JSONObject();
            out.put("peerId", senderId);
            out.put("reason", cleanStr(data.optString("reason", "Exited by device user"), 80));
            sendEvent(hConn, "cctv:client_exited", out);
        }
    }

    private void handleCctvClientError(WebSocket conn, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null || !cctvActiveTargets.remove(senderId)) return;
        WebSocket hConn = hostConn;
        if (hConn != null && hConn.isOpen()) {
            JSONObject out = new JSONObject();
            out.put("peerId", senderId);
            out.put("message", cleanStr(data.optString("message", "Camera unavailable on client device"), 160));
            sendEvent(hConn, "cctv:client_error", out);
        }
    }

    private void handleCctvMediaRelay(WebSocket conn, String event, JSONObject data) throws Exception {
        String senderId = deviceIdByConn.get(conn);
        if (senderId == null || !cctvActiveTargets.contains(senderId)) return;
        WebSocket hConn = hostConn;
        if (hConn != null && hConn.isOpen()) {
            JSONObject relay = new JSONObject(data.toString());
            relay.put("fromPeerId", senderId);
            sendEvent(hConn, event, relay);
        }
    }

    private boolean appendThreadMessage(String tid, JSONObject msg) {
        List<JSONObject> list = directThreads.computeIfAbsent(tid, k -> Collections.synchronizedList(new ArrayList<>()));
        String newId = msg.optString("id", "");
        synchronized (list) {
            if (!newId.isEmpty()) {
                for (JSONObject existing : list) {
                    if (newId.equals(existing.optString("id", ""))) {
                        return false;
                    }
                }
            }
            list.add(msg);
            if (list.size() > MAX_MESSAGES_PER_THREAD) list.remove(0);
            return true;
        }
    }

    private boolean appendGroupMessage(String gid, JSONObject msg) {
        List<JSONObject> list = groupMessages.computeIfAbsent(gid, k -> Collections.synchronizedList(new ArrayList<>()));
        String newId = msg.optString("id", "");
        synchronized (list) {
            if (!newId.isEmpty()) {
                for (JSONObject existing : list) {
                    if (newId.equals(existing.optString("id", ""))) {
                        return false;
                    }
                }
            }
            list.add(msg);
            if (list.size() > MAX_MESSAGES_PER_THREAD) list.remove(0);
            return true;
        }
    }

    private void pruneExpiredMessages() {
        long cutoff = System.currentTimeMillis() - MESSAGE_TTL_MS;
        pruneMap(directThreads, cutoff);
        pruneMap(groupMessages, cutoff);
        // Also prune expired non-pinned custom groups older than 24h with no fresh messages
        Iterator<Map.Entry<String, JSONObject>> it = groups.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, JSONObject> entry = it.next();
            String gid = entry.getKey();
            JSONObject grp = entry.getValue();
            if ("group-broadcast".equals(gid) || grp.optBoolean("pinned", false)) continue;
            long created = grp.optLong("createdAt", System.currentTimeMillis());
            List<JSONObject> msgs = groupMessages.get(gid);
            boolean hasMsgs = msgs != null && !msgs.isEmpty();
            if (!hasMsgs && created > 0 && created <= cutoff) {
                it.remove();
                groupMessages.remove(gid);
                groupLeftMembers.remove(gid);
            }
        }
    }

    private void pruneMap(Map<String, List<JSONObject>> map, long cutoff) {
        for (List<JSONObject> list : map.values()) {
            synchronized (list) {
                Iterator<JSONObject> it = list.iterator();
                while (it.hasNext()) {
                    JSONObject m = it.next();
                    long created = m.optLong("createdAt", System.currentTimeMillis());
                    if (created <= cutoff) it.remove();
                }
            }
        }
    }

    private void broadcastPeers() {
        broadcastEvent("peers:updated", buildPeersArray());
    }

    private JSONArray buildPeersArray() {
        JSONArray arr = new JSONArray();
        for (JSONObject p : peersByDeviceId.values()) {
            arr.put(p);
        }
        return arr;
    }

    private void sendEvent(WebSocket conn, String event, Object data) {
        if (conn == null || !conn.isOpen()) return;
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("event", event);
            envelope.put("data", data);
            conn.send(envelope.toString());
        } catch (Exception ignored) {}
    }

    private void sendAck(WebSocket conn, String ackId, boolean ok) {
        sendAck(conn, ackId, ok, null);
    }

    private void sendAck(WebSocket conn, String ackId, boolean ok, String error) {
        if (conn == null || !conn.isOpen() || ackId == null || ackId.isEmpty()) return;
        try {
            JSONObject ackData = new JSONObject();
            ackData.put("ok", ok);
            if (error != null && !error.isEmpty()) {
                ackData.put("error", error);
            }
            sendAck(conn, ackId, ackData);
        } catch (Exception ignored) {}
    }

    private void sendAck(WebSocket conn, String ackId, JSONObject ackData) {
        if (conn == null || !conn.isOpen() || ackId == null || ackId.isEmpty()) return;
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("ackId", ackId);
            envelope.put("data", ackData != null ? ackData : new JSONObject());
            conn.send(envelope.toString());
        } catch (Exception ignored) {}
    }

    private void broadcastEvent(String event, Object data) {
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("event", event);
            envelope.put("data", data);
            String payload = envelope.toString();
            for (WebSocket client : allOpenConnections) {
                if (client != null && client.isOpen()) {
                    if (!"host:info".equals(event) && !isConnAuthorized(client)) {
                        continue;
                    }
                    try {
                        client.send(payload);
                    } catch (Exception ignored) {}
                } else if (client != null) {
                    allOpenConnections.remove(client);
                }
            }
        } catch (Exception ignored) {}
    }

    private void broadcastEventExcept(WebSocket exclude, String event, Object data) {
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("event", event);
            envelope.put("data", data);
            String payload = envelope.toString();
            for (WebSocket client : allOpenConnections) {
                if (client == null || client == exclude) continue;
                if (client.isOpen()) {
                    if (!isConnAuthorized(client)) continue;
                    try {
                        client.send(payload);
                    } catch (Exception ignored) {}
                } else {
                    allOpenConnections.remove(client);
                }
            }
        } catch (Exception ignored) {}
    }

    // =========================================================================
    // Clock Sync, Multi-Cam, Light Show, Sync Music
    // =========================================================================

    private void handleSyncTimePing(WebSocket conn, JSONObject data) throws Exception {
        JSONObject pong = new JSONObject();
        pong.put("clientSentAt", data.optLong("clientSentAt", System.currentTimeMillis()));
        pong.put("serverNow", System.currentTimeMillis());
        sendEvent(conn, "sync:time_pong", pong);
    }

    private void broadcastMultiCamParticipants() {
        try {
            JSONArray arr = new JSONArray();
            for (JSONObject p : multiCamParticipants.values()) arr.put(p);
            JSONObject payload = new JSONObject();
            payload.put("participants", arr);
            broadcastEvent("multicam:participants", payload);
        } catch (Exception ignored) {}
    }

    private void handleMultiCamSyncRequest(WebSocket conn) throws Exception {
        JSONArray parts = new JSONArray();
        for (JSONObject p : multiCamParticipants.values()) parts.put(p);
        JSONObject payload = new JSONObject();
        payload.put("participants", parts);
        payload.put("captures", listToJsonArray(multiCamCaptures));
        payload.put("torchOn", multiCamTorchOn);
        sendEvent(conn, "multicam:state", payload);
    }

    private void handleMultiCamJoin(WebSocket conn, JSONObject data) throws Exception {
        String peerId = deviceIdByConn.get(conn);
        if (peerId == null) return;
        JSONObject peer = peersByDeviceId.get(peerId);
        String facing = "user".equals(data.optString("facing", "environment")) ? "user" : "environment";
        JSONObject p = new JSONObject();
        p.put("peerId", peerId);
        p.put("peerName", peer != null ? peer.optString("name", "Camera") : "Camera");
        p.put("facing", facing);
        p.put("ready", true);
        p.put("recording", data.optBoolean("recording", false));
        multiCamParticipants.put(peerId, p);
        broadcastMultiCamParticipants();
    }

    private void handleMultiCamLeave(WebSocket conn) {
        String peerId = deviceIdByConn.get(conn);
        if (peerId != null && multiCamParticipants.remove(peerId) != null) {
            broadcastMultiCamParticipants();
        }
    }

    private void handleMultiCamArmAll(WebSocket conn) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String hostId = deviceIdByConn.getOrDefault(conn, hostDeviceId != null ? hostDeviceId : "");
        JSONObject hostPeer = peersByDeviceId.get(hostId);
        JSONObject invite = new JSONObject();
        invite.put("hostPeerId", hostId);
        invite.put("hostName", hostPeer != null ? hostPeer.optString("name", "Host") : "Host");
        broadcastEventExcept(conn, "multicam:invite", invite);
    }

    private void handleMultiCamTriggerPhoto(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String captureId = nonEmptyOrUuid(data.optString("captureId", ""), "cap");
        long leadMs = Math.max(250L, Math.min(3000L, data.optLong("leadMs", 700L)));
        JSONObject payload = new JSONObject();
        payload.put("captureId", captureId);
        payload.put("executeAtServerMs", System.currentTimeMillis() + leadMs);
        payload.put("hostDeviceId", hostDeviceId);
        broadcastEvent("multicam:trigger_photo", payload);
    }

    private void handleMultiCamStartVideo(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String captureId = nonEmptyOrUuid(data.optString("captureId", ""), "vid");
        long leadMs = Math.max(250L, Math.min(3000L, data.optLong("leadMs", 700L)));
        for (JSONObject p : multiCamParticipants.values()) {
            try { p.put("recording", true); } catch (Exception ignored) {}
        }
        broadcastMultiCamParticipants();
        JSONObject payload = new JSONObject();
        payload.put("captureId", captureId);
        payload.put("executeAtServerMs", System.currentTimeMillis() + leadMs);
        payload.put("hostDeviceId", hostDeviceId);
        broadcastEvent("multicam:start_video", payload);
    }

    private void handleMultiCamStopVideo(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String captureId = cleanStr(data.optString("captureId", ""), 80);
        for (JSONObject p : multiCamParticipants.values()) {
            try { p.put("recording", false); } catch (Exception ignored) {}
        }
        broadcastMultiCamParticipants();
        JSONObject payload = new JSONObject();
        payload.put("captureId", captureId);
        payload.put("stopAtServerMs", System.currentTimeMillis() + 250L);
        payload.put("hostDeviceId", hostDeviceId);
        broadcastEvent("multicam:stop_video", payload);
    }

    private void handleMultiCamMediaReady(WebSocket conn, JSONObject data) throws Exception {
        String dataUrl = data.optString("dataUrl", "");
        if (dataUrl.isEmpty() || dataUrl.length() > 15 * 1024 * 1024) return;
        if (!dataUrl.startsWith("data:image/") && !dataUrl.startsWith("data:video/")) return;

        String peerId = deviceIdByConn.getOrDefault(conn, "unknown");
        JSONObject peer = peersByDeviceId.get(peerId);
        String id = nonEmptyOrUuid(data.optString("id", ""), "mc");

        synchronized (multiCamCaptures) {
            for (JSONObject existing : multiCamCaptures) {
                if (id.equals(existing.optString("id", ""))) return;
            }
            JSONObject item = new JSONObject();
            item.put("id", id);
            item.put("captureId", nonEmptyOrUuid(data.optString("captureId", ""), id));
            item.put("kind", "video".equals(data.optString("kind", "photo")) ? "video" : "photo");
            item.put("peerId", peerId);
            item.put("peerName", peer != null ? peer.optString("name", "Camera") : "Camera");
            item.put("mimeType", cleanStr(data.optString("mimeType", "image/jpeg"), 80));
            item.put("dataUrl", dataUrl);
            if (data.has("durationSec") && !data.isNull("durationSec")) {
                item.put("durationSec", data.optDouble("durationSec", 0.0));
            }
            item.put("createdAt", System.currentTimeMillis());

            multiCamCaptures.add(0, item);
            while (multiCamCaptures.size() > MAX_MULTICAM_CAPTURES) {
                multiCamCaptures.remove(multiCamCaptures.size() - 1);
            }
            JSONObject payload = new JSONObject();
            payload.put("item", item);
            broadcastEvent("multicam:media_added", payload);
        }
    }

    private void handleMultiCamTorch(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        multiCamTorchOn = data.optBoolean("enabled", false);
        JSONObject payload = new JSONObject();
        payload.put("enabled", multiCamTorchOn);
        broadcastEvent("multicam:torch", payload);
    }

    private void handleMultiCamDeleteCapture(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String id = cleanStr(data.optString("id", ""), 80);
        if (id.isEmpty()) return;
        boolean removed = false;
        synchronized (multiCamCaptures) {
            removed = multiCamCaptures.removeIf(item -> id.equals(item.optString("id", "")));
        }
        if (removed) {
            JSONObject payload = new JSONObject();
            payload.put("id", id);
            broadcastEvent("multicam:capture_deleted", payload);
        }
    }

    private void handleMultiCamClearCaptures(WebSocket conn) {
        if (!isVerifiedHost(conn)) return;
        multiCamCaptures.clear();
        broadcastEvent("multicam:captures_cleared", new JSONObject());
    }

    private void handleLightShowSyncRequest(WebSocket conn) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("config", lightShowConfig);
        sendEvent(conn, "lightshow:state", payload);
    }

    private void handleLightShowUpdate(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        JSONObject prev = lightShowConfig;
        boolean prevActive = prev.optBoolean("active", false);
        String prevMode = prev.optString("mode", "rainbow");

        boolean nextActive = data.has("active") ? data.optBoolean("active", prevActive) : prevActive;
        String nextMode = cleanStr(data.optString("mode", prevMode), 20);
        if (nextMode.isEmpty()) nextMode = prevMode;
        int nextSpeed = Math.max(1, Math.min(10, data.optInt("speed", prev.optInt("speed", 5))));
        boolean nextTorch = data.has("torchEnabled") ? data.optBoolean("torchEnabled", true) : prev.optBoolean("torchEnabled", true);
        boolean nextWave = data.has("waveSync") ? data.optBoolean("waveSync", false) : prev.optBoolean("waveSync", false);
        String nextPattern = cleanStr(data.optString("customPattern", prev.optString("customPattern", "smooth")), 20);

        JSONArray nextColors = data.optJSONArray("customColors");
        if (nextColors == null || nextColors.length() < 2) {
            nextColors = prev.optJSONArray("customColors");
        }

        long startedAt = (!prevActive && nextActive) || !nextMode.equals(prevMode) || prev.optLong("startedAtServerMs", 0L) == 0L
            ? System.currentTimeMillis()
            : prev.optLong("startedAtServerMs", System.currentTimeMillis());

        JSONObject next = new JSONObject();
        next.put("active", nextActive);
        next.put("mode", nextMode);
        next.put("speed", nextSpeed);
        next.put("torchEnabled", nextTorch);
        next.put("waveSync", nextWave);
        next.put("customColors", nextColors != null ? nextColors : new JSONArray());
        next.put("customPattern", nextPattern.isEmpty() ? "smooth" : nextPattern);
        next.put("startedAtServerMs", startedAt);
        next.put("hostDeviceId", hostDeviceId != null ? hostDeviceId : JSONObject.NULL);

        lightShowConfig = next;
        JSONObject payload = new JSONObject();
        payload.put("config", next);
        broadcastEvent("lightshow:state", payload);
    }

    private void handleLightShowBeat(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (!lightShowConfig.optBoolean("active", false) || !"music".equals(lightShowConfig.optString("mode", ""))) {
            return;
        }
        double energy = Math.max(0.0, Math.min(1.0, data.optDouble("energy", 0.0)));
        JSONObject payload = new JSONObject();
        payload.put("energy", energy);
        payload.put("serverNow", System.currentTimeMillis());
        broadcastEventExcept(conn, "lightshow:beat", payload);
    }

    private void handleMusicSyncRequest(WebSocket conn) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("state", syncMusicState);
        sendEvent(conn, "music:state", payload);
    }

    private void handleMusicTrackInit(WebSocket conn, JSONObject data, String ackId) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendAck(conn, ackId, false, "Only the active Host can upload music.");
            return;
        }
        String trackId = nonEmptyOrUuid(data.optString("trackId", ""), "trk");
        String title = cleanStr(data.optString("title", "Track"), 120);
        int rawTotal = data.optInt("totalChunks", 0);
        if (rawTotal > MAX_MUSIC_CHUNKS) {
            sendAck(conn, ackId, false, "Audio file exceeds maximum size limit (64 MB).");
            return;
        }
        int totalChunks = Math.max(0, Math.min(MAX_MUSIC_CHUNKS, rawTotal));

        syncMusicChunks.clear();
        String hostId = deviceIdByConn.getOrDefault(conn, hostDeviceId);
        JSONObject track = new JSONObject();
        track.put("trackId", trackId);
        track.put("title", title.isEmpty() ? "Track" : title);
        track.put("mimeType", cleanStr(data.optString("mimeType", "audio/mpeg"), 80));
        track.put("sizeBytes", Math.max(0L, data.optLong("sizeBytes", 0L)));
        track.put("durationSec", Math.max(0.0, data.optDouble("durationSec", 0.0)));
        track.put("totalChunks", totalChunks);
        track.put("isBuiltInBeat", data.optBoolean("isBuiltInBeat", false));
        if (data.has("bpm") && !data.isNull("bpm")) {
            track.put("bpm", data.optInt("bpm", 120));
        }

        JSONArray ready = new JSONArray();
        if (hostId != null) ready.put(hostId);

        JSONObject next = new JSONObject();
        next.put("track", track);
        next.put("playing", false);
        next.put("startAtServerMs", 0L);
        next.put("offsetSec", 0.0);
        double prevMasterVol = syncMusicState != null ? syncMusicState.optDouble("masterVolume", 0.9) : 0.9;
        next.put("updatedAtServerMs", System.currentTimeMillis());
        next.put("hostDeviceId", hostId != null ? hostId : JSONObject.NULL);
        next.put("readyPeerIds", ready);
        next.put("masterVolume", Math.max(0.0, Math.min(1.0, prevMasterVol)));

        syncMusicState = next;
        JSONObject payload = new JSONObject();
        payload.put("state", next);
        broadcastEvent("music:state", payload);
        sendAck(conn, ackId, true);
    }

    private void handleMusicTrackChunk(WebSocket conn, JSONObject data, String ackId) throws Exception {
        if (!isVerifiedHost(conn)) {
            sendAck(conn, ackId, false, "Not authorized as Host.");
            return;
        }
        JSONObject track = syncMusicState.optJSONObject("track");
        String trackId = data.optString("trackId", "");
        int index = data.optInt("index", -1);
        String base64 = data.optString("dataBase64", "");
        if (track == null || !trackId.equals(track.optString("trackId", "")) || index < 0 || index >= MAX_MUSIC_CHUNKS || base64.isEmpty()) {
            sendAck(conn, ackId, false, "Invalid chunk payload.");
            return;
        }
        syncMusicChunks.put(index, base64);
        JSONObject forward = new JSONObject();
        forward.put("trackId", trackId);
        forward.put("index", index);
        forward.put("dataBase64", base64);
        broadcastEventExcept(conn, "music:track_chunk", forward);
        sendAck(conn, ackId, true);
    }

    private void handleMusicRequestChunks(WebSocket conn, JSONObject data) throws Exception {
        JSONObject track = syncMusicState.optJSONObject("track");
        if (track == null) return;
        final String trackId = track.optString("trackId", "");
        String requestedId = data.optString("trackId", "");
        if (!requestedId.isEmpty() && !requestedId.equals(trackId)) return;

        final List<Integer> keys = new ArrayList<>();
        JSONArray missingArr = data.optJSONArray("missingIndices");
        if (missingArr != null && missingArr.length() > 0) {
            Set<Integer> unique = new LinkedHashSet<>();
            for (int i = 0; i < missingArr.length(); i++) {
                int idx = missingArr.optInt(i, -1);
                if (idx >= 0 && idx < MAX_MUSIC_CHUNKS && syncMusicChunks.containsKey(idx)) {
                    unique.add(idx);
                }
            }
            keys.addAll(unique);
        } else {
            keys.addAll(syncMusicChunks.keySet());
        }
        Collections.sort(keys);
        if (keys.isEmpty()) return;

        // Stream chunks on a lightweight background thread with gentle pacing so large tracks
        // never block the WebSocket I/O thread or overflow mobile buffers.
        Thread sender = new Thread(() -> {
            int sent = 0;
            for (Integer idx : keys) {
                if (conn == null || !conn.isOpen()) return;
                JSONObject liveTrack = syncMusicState.optJSONObject("track");
                if (liveTrack == null || !trackId.equals(liveTrack.optString("trackId", ""))) return;
                String base64 = syncMusicChunks.get(idx);
                if (base64 != null) {
                    try {
                        JSONObject chunk = new JSONObject();
                        chunk.put("trackId", trackId);
                        chunk.put("index", idx);
                        chunk.put("dataBase64", base64);
                        sendEvent(conn, "music:track_chunk", chunk);
                        sent++;
                        if (sent % 10 == 0) {
                            Thread.sleep(10);
                        }
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        return;
                    } catch (Exception ignored) {}
                }
            }
        }, "OfflineHub-MusicChunkStream");
        sender.setDaemon(true);
        sender.start();
    }

    private void handleMusicPeerReady(WebSocket conn, JSONObject data) throws Exception {
        JSONObject track = syncMusicState.optJSONObject("track");
        String peerId = deviceIdByConn.get(conn);
        if (track == null || peerId == null) return;
        if (!data.optString("trackId", "").equals(track.optString("trackId", ""))) return;

        JSONArray ready = syncMusicState.optJSONArray("readyPeerIds");
        if (ready == null) ready = new JSONArray();
        for (int i = 0; i < ready.length(); i++) {
            if (peerId.equals(ready.optString(i, ""))) return;
        }
        ready.put(peerId);
        syncMusicState.put("readyPeerIds", ready);
        JSONObject payload = new JSONObject();
        payload.put("state", syncMusicState);
        broadcastEvent("music:state", payload);
    }

    private void handleMusicPeerLeave(WebSocket conn) {
        if (!isConnAuthorized(conn)) return;
        String peerId = deviceIdByConn.get(conn);
        if (peerId != null) {
            removeReadyPeerFromSyncMusic(peerId);
        }
    }

    private void removeReadyPeerFromSyncMusic(String peerId) {
        try {
            JSONArray ready = syncMusicState.optJSONArray("readyPeerIds");
            if (ready == null || ready.length() == 0) return;
            JSONArray next = new JSONArray();
            boolean changed = false;
            for (int i = 0; i < ready.length(); i++) {
                String id = ready.optString(i, "");
                if (peerId.equals(id)) {
                    changed = true;
                } else if (!id.isEmpty()) {
                    next.put(id);
                }
            }
            if (changed) {
                syncMusicState.put("readyPeerIds", next);
                JSONObject payload = new JSONObject();
                payload.put("state", syncMusicState);
                broadcastEvent("music:state", payload);
            }
        } catch (Exception ignored) {}
    }

    private void handleMusicPlay(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (syncMusicState.isNull("track")) return;
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        long leadMs = Math.max(150L, Math.min(2000L, data.optLong("leadMs", 450L)));
        long now = System.currentTimeMillis();

        syncMusicState.put("playing", true);
        syncMusicState.put("offsetSec", offsetSec);
        syncMusicState.put("startAtServerMs", now + leadMs);
        syncMusicState.put("updatedAtServerMs", now);

        JSONObject payload = new JSONObject();
        payload.put("state", syncMusicState);
        broadcastEvent("music:state", payload);
    }

    private void handleMusicPause(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (syncMusicState.isNull("track")) return;
        long now = System.currentTimeMillis();
        syncMusicState.put("playing", false);
        syncMusicState.put("offsetSec", Math.max(0.0, data.optDouble("offsetSec", 0.0)));
        syncMusicState.put("startAtServerMs", 0L);
        syncMusicState.put("updatedAtServerMs", now);

        JSONObject payload = new JSONObject();
        payload.put("state", syncMusicState);
        broadcastEvent("music:state", payload);
    }

    private void handleMusicSeek(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (syncMusicState.isNull("track")) return;
        long now = System.currentTimeMillis();
        boolean playing = syncMusicState.optBoolean("playing", false);
        syncMusicState.put("offsetSec", Math.max(0.0, data.optDouble("offsetSec", 0.0)));
        syncMusicState.put("startAtServerMs", playing ? now + 260L : 0L);
        syncMusicState.put("updatedAtServerMs", now);

        JSONObject payload = new JSONObject();
        payload.put("state", syncMusicState);
        broadcastEvent("music:state", payload);
    }

    private void handleMusicVolume(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        double raw = data.optDouble("volume", Double.NaN);
        if (Double.isNaN(raw) || Double.isInfinite(raw)) return;
        double clamped = Math.max(0.0, Math.min(1.0, Math.round(raw * 100.0) / 100.0));
        long now = System.currentTimeMillis();
        syncMusicState.put("masterVolume", clamped);
        syncMusicState.put("updatedAtServerMs", now);

        JSONObject payload = new JSONObject();
        payload.put("volume", clamped);
        payload.put("updatedAtServerMs", now);
        broadcastEvent("music:volume", payload);
    }

    private void handleMusicClear(WebSocket conn) {
        if (!isVerifiedHost(conn)) return;
        double prevMasterVol = syncMusicState != null ? syncMusicState.optDouble("masterVolume", 0.9) : 0.9;
        syncMusicChunks.clear();
        syncMusicState = createDefaultSyncMusicState();
        try {
            syncMusicState.put("hostDeviceId", hostDeviceId != null ? hostDeviceId : JSONObject.NULL);
            syncMusicState.put("masterVolume", Math.max(0.0, Math.min(1.0, prevMasterVol)));
            JSONObject payload = new JSONObject();
            payload.put("state", syncMusicState);
            broadcastEvent("music:state", payload);
        } catch (Exception ignored) {}
    }

    // -------------------------------------------------------------------------
    // Synchronized Local Cinema (Watch Party watch:*) handlers
    // -------------------------------------------------------------------------
    private static double normalizeWatchRate(double raw) {
        if (Math.abs(raw - 0.75) < 0.01) return 0.75;
        if (Math.abs(raw - 1.25) < 0.01) return 1.25;
        if (Math.abs(raw - 1.5) < 0.01) return 1.5;
        if (Math.abs(raw - 2.0) < 0.01) return 2.0;
        return 1.0;
    }

    private void broadcastWatchState() {
        try {
            JSONObject payload = new JSONObject();
            payload.put("state", watchPartyState);
            broadcastEvent("watch:state", payload);
        } catch (Exception ignored) {}
    }

    private void handleWatchSyncRequest(WebSocket conn) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("state", watchPartyState);
        sendEvent(conn, "watch:state", payload);
    }

    private void handleWatchVideoSet(WebSocket conn, JSONObject data, String ackId) throws Exception {
        if (!isVerifiedHost(conn)) {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", "Only the active Host can start a Watch Party video.");
            sendAck(conn, ackId, err);
            return;
        }
        String rawVideoId = cleanStr(data.optString("videoId", ""), 64).replaceAll("[^a-zA-Z0-9_-]", "");
        String videoId = rawVideoId.isEmpty() ? ("wp-" + Long.toHexString(System.currentTimeMillis())) : rawVideoId;
        String title = cleanStr(data.optString("title", "Local Video"), 160);
        if (title.isEmpty()) title = "Local Video";
        String mimeType = cleanStr(data.optString("mimeType", "video/mp4"), 80);
        if (mimeType.isEmpty()) mimeType = "video/mp4";
        long sizeBytes = Math.max(0L, data.optLong("sizeBytes", 0L));
        double durationSec = Math.max(0.0, data.optDouble("durationSec", 0.0));
        String streamPath = "/api/watch-party/stream/" + videoId;

        JSONObject video = new JSONObject();
        video.put("videoId", videoId);
        video.put("title", title);
        video.put("mimeType", mimeType);
        video.put("sizeBytes", sizeBytes);
        video.put("durationSec", durationSec);
        video.put("streamPath", streamPath);

        String hostId = deviceIdByConn.get(conn);
        JSONArray ready = new JSONArray();
        if (hostId != null && !hostId.isEmpty()) ready.put(hostId);

        JSONObject next = new JSONObject();
        next.put("video", video);
        next.put("playing", false);
        next.put("startAtServerMs", 0L);
        next.put("offsetSec", 0.0);
        next.put("playbackRate", 1.0);
        next.put("updatedAtServerMs", System.currentTimeMillis());
        next.put("hostDeviceId", hostId != null ? hostId : JSONObject.NULL);
        next.put("readyPeerIds", ready);
        watchPartyState = next;

        broadcastWatchState();
        JSONObject ok = new JSONObject();
        ok.put("ok", true);
        sendAck(conn, ackId, ok);
    }

    private void handleWatchPlay(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (watchPartyState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        double rate = data.has("playbackRate")
            ? normalizeWatchRate(data.optDouble("playbackRate", 1.0))
            : watchPartyState.optDouble("playbackRate", 1.0);
        long leadMs = Math.max(120L, Math.min(1800L, data.optLong("leadMs", 350L)));

        watchPartyState.put("playing", true);
        watchPartyState.put("offsetSec", offsetSec);
        watchPartyState.put("playbackRate", rate);
        watchPartyState.put("startAtServerMs", now + leadMs);
        watchPartyState.put("updatedAtServerMs", now);
        broadcastWatchState();
    }

    private void handleWatchPause(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (watchPartyState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        watchPartyState.put("playing", false);
        watchPartyState.put("offsetSec", offsetSec);
        watchPartyState.put("startAtServerMs", 0L);
        watchPartyState.put("updatedAtServerMs", now);
        broadcastWatchState();
    }

    private void handleWatchSeek(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (watchPartyState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        boolean isPlaying = watchPartyState.optBoolean("playing", false);
        watchPartyState.put("offsetSec", offsetSec);
        watchPartyState.put("startAtServerMs", isPlaying ? (now + 260L) : 0L);
        watchPartyState.put("updatedAtServerMs", now);
        broadcastWatchState();
    }

    private void handleWatchRate(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        if (watchPartyState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double rate = normalizeWatchRate(data.optDouble("playbackRate", 1.0));
        double offsetSec = data.has("offsetSec")
            ? Math.max(0.0, data.optDouble("offsetSec", 0.0))
            : watchPartyState.optDouble("offsetSec", 0.0);
        boolean isPlaying = watchPartyState.optBoolean("playing", false);
        watchPartyState.put("playbackRate", rate);
        watchPartyState.put("offsetSec", offsetSec);
        watchPartyState.put("startAtServerMs", isPlaying ? (now + 220L) : 0L);
        watchPartyState.put("updatedAtServerMs", now);
        broadcastWatchState();
    }

    private void handleWatchPeerReady(WebSocket conn, JSONObject data) throws Exception {
        String peerId = deviceIdByConn.get(conn);
        if (peerId == null || watchPartyState.isNull("video")) return;
        JSONObject video = watchPartyState.optJSONObject("video");
        String activeId = video != null ? video.optString("videoId", "") : "";
        String reqId = data.optString("videoId", "");
        if (!reqId.isEmpty() && !reqId.equals(activeId)) return;

        JSONArray arr = watchPartyState.optJSONArray("readyPeerIds");
        if (arr == null) arr = new JSONArray();
        boolean exists = false;
        for (int i = 0; i < arr.length(); i++) {
            if (peerId.equals(arr.optString(i))) {
                exists = true;
                break;
            }
        }
        if (!exists) {
            arr.put(peerId);
            watchPartyState.put("readyPeerIds", arr);
            broadcastWatchState();
        }
    }

    private void handleWatchPeerLeave(WebSocket conn) {
        String peerId = deviceIdByConn.get(conn);
        if (peerId != null) {
            removeReadyPeerFromWatchParty(peerId);
        }
    }

    private void removeReadyPeerFromWatchParty(String peerId) {
        if (peerId == null) return;
        try {
            JSONArray arr = watchPartyState.optJSONArray("readyPeerIds");
            if (arr == null || arr.length() == 0) return;
            JSONArray next = new JSONArray();
            boolean removed = false;
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, "");
                if (peerId.equals(id)) {
                    removed = true;
                } else if (!id.isEmpty()) {
                    next.put(id);
                }
            }
            if (removed) {
                watchPartyState.put("readyPeerIds", next);
                broadcastWatchState();
            }
        } catch (Exception ignored) {}
    }

    private void handleWatchReaction(WebSocket conn, JSONObject data) throws Exception {
        if (watchPartyState.isNull("video")) return;
        String peerId = deviceIdByConn.get(conn);
        if (peerId == null) return;
        String emoji = cleanStr(data.optString("emoji", ""), 12);
        if (!("❤️".equals(emoji) || "😍".equals(emoji) || "😂".equals(emoji)
                || "🔥".equals(emoji) || "👏".equals(emoji) || "😮".equals(emoji)
                || "😭".equals(emoji) || "😢".equals(emoji) || "😡".equals(emoji)
                || "🍿".equals(emoji))) {
            return;
        }
        JSONObject peer = peersByDeviceId.get(peerId);
        String name = peer != null ? peer.optString("shortName", peer.optString("name", "Guest")) : "Guest";

        JSONObject ev = new JSONObject();
        ev.put("id", "wr-" + Long.toHexString(System.currentTimeMillis()) + "-" + Integer.toHexString(secureRandom.nextInt(4096)));
        ev.put("emoji", emoji);
        ev.put("senderId", peerId);
        ev.put("senderName", name);
        ev.put("createdAt", System.currentTimeMillis());
        broadcastEvent("watch:reaction", ev);
    }

    private void handleWatchInvite(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String hostId = deviceIdByConn.get(conn);
        JSONObject hostPeer = hostId != null ? peersByDeviceId.get(hostId) : null;
        String hostName = hostPeer != null
                ? hostPeer.optString("shortName", hostPeer.optString("name", "Host"))
                : "Host";
        JSONObject videoObj = watchPartyState.optJSONObject("video");
        String videoTitle = videoObj != null ? videoObj.optString("title", "") : "";

        Set<String> targetSet = new HashSet<>();
        JSONArray targets = data.optJSONArray("targetPeerIds");
        if (targets != null) {
            for (int i = 0; i < targets.length(); i++) {
                String tid = cleanStr(targets.optString(i, ""), 64);
                if (!tid.isEmpty() && !tid.equals(hostId)) {
                    targetSet.add(tid);
                }
            }
        }

        JSONObject invitePayload = new JSONObject();
        invitePayload.put("hostDeviceId", hostId != null ? hostId : JSONObject.NULL);
        invitePayload.put("hostName", hostName);
        invitePayload.put("videoTitle", videoTitle);
        invitePayload.put("invitedAt", System.currentTimeMillis());

        for (WebSocket client : allOpenConnections) {
            if (client == null || !client.isOpen() || client == conn || !isConnAuthorized(client)) continue;
            String peerId = deviceIdByConn.get(client);
            if (peerId == null) continue;
            if (!targetSet.isEmpty() && !targetSet.contains(peerId)) continue;
            sendEvent(client, "watch:invited", invitePayload);
        }
    }

    private void handleWatchClear(WebSocket conn) {
        if (!isVerifiedHost(conn)) return;
        StaticAssetHttpServer.clearWatchPartyVideo();
        watchPartyState = createDefaultWatchPartyState();
        try {
            watchPartyState.put("hostDeviceId", hostDeviceId != null ? hostDeviceId : JSONObject.NULL);
            watchPartyState.put("updatedAtServerMs", System.currentTimeMillis());
        } catch (Exception ignored) {}
        broadcastWatchState();
    }

    // -------------------------------------------------------------------------
    // Multi-Device Video Wall (videowall:*) handlers
    // -------------------------------------------------------------------------
    private synchronized void broadcastVideoWallState() {
        try {
            JSONObject payload = new JSONObject();
            payload.put("state", videoWallState);
            broadcastEvent("videowall:state", payload);
        } catch (Exception ignored) {}
    }

    private synchronized void handleVideoWallSyncRequest(WebSocket conn) throws Exception {
        JSONObject payload = new JSONObject();
        payload.put("state", videoWallState);
        sendEvent(conn, "videowall:state", payload);
    }

    private synchronized void handleVideoWallJoin(WebSocket conn) throws Exception {
        String peerId = deviceIdByConn.get(conn);
        if (peerId == null || peerId.isEmpty()) return;
        JSONArray joined = videoWallState.optJSONArray("joinedPeerIds");
        if (joined == null) joined = new JSONArray();
        boolean exists = false;
        for (int i = 0; i < joined.length(); i++) {
            if (peerId.equals(joined.optString(i))) {
                exists = true;
                break;
            }
        }
        if (!exists) {
            joined.put(peerId);
            videoWallState.put("joinedPeerIds", joined);
        }

        // Auto-assign newly joined non-host screen peers to first free slot if not yet assigned
        JSONObject cfg = videoWallState.optJSONObject("config");
        if (cfg != null) {
            boolean includeHost = cfg.optBoolean("includeHostAsTile", false);
            boolean isHostPeer = peerId.equals(hostDeviceId);
            if (!isHostPeer || includeHost) {
                int cols = Math.max(1, Math.min(4, cfg.optInt("cols", 2)));
                int rows = Math.max(1, Math.min(4, cfg.optInt("rows", 1)));
                int totalSlots = cols * rows;
                JSONObject assigns = cfg.optJSONObject("assignments");
                if (assigns == null) assigns = new JSONObject();
                boolean alreadyAssigned = false;
                for (int i = 0; i < totalSlots; i++) {
                    if (peerId.equals(assigns.optString(String.valueOf(i), ""))) {
                        alreadyAssigned = true;
                        break;
                    }
                }
                if (!alreadyAssigned) {
                    for (int i = 0; i < totalSlots; i++) {
                        String existing = assigns.optString(String.valueOf(i), "");
                        if (existing.isEmpty() || "null".equals(existing)) {
                            assigns.put(String.valueOf(i), peerId);
                            cfg.put("assignments", assigns);
                            break;
                        }
                    }
                }
            }
        }
        videoWallState.put("updatedAtServerMs", System.currentTimeMillis());
        broadcastVideoWallState();
    }

    private synchronized void handleVideoWallLeave(WebSocket conn) {
        String peerId = deviceIdByConn.get(conn);
        if (peerId != null) {
            removePeerFromVideoWall(peerId);
        }
    }

    private synchronized void removePeerFromVideoWall(String peerId) {
        if (peerId == null || peerId.isEmpty()) return;
        boolean changed = false;
        try {
            JSONArray joined = videoWallState.optJSONArray("joinedPeerIds");
            if (joined != null) {
                JSONArray nextJoined = new JSONArray();
                for (int i = 0; i < joined.length(); i++) {
                    String id = joined.optString(i, "");
                    if (peerId.equals(id)) changed = true;
                    else if (!id.isEmpty()) nextJoined.put(id);
                }
                if (changed) videoWallState.put("joinedPeerIds", nextJoined);
            }
            JSONArray ready = videoWallState.optJSONArray("readyPeerIds");
            if (ready != null) {
                JSONArray nextReady = new JSONArray();
                boolean readyRemoved = false;
                for (int i = 0; i < ready.length(); i++) {
                    String id = ready.optString(i, "");
                    if (peerId.equals(id)) readyRemoved = true;
                    else if (!id.isEmpty()) nextReady.put(id);
                }
                if (readyRemoved) {
                    videoWallState.put("readyPeerIds", nextReady);
                    changed = true;
                }
            }
            if (changed) {
                videoWallState.put("updatedAtServerMs", System.currentTimeMillis());
                broadcastVideoWallState();
            }
        } catch (Exception ignored) {}
    }

    private synchronized void handleVideoWallConfigUpdate(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        JSONObject incoming = data.has("config") ? data.optJSONObject("config") : data;
        if (incoming == null) return;

        int cols = Math.max(1, Math.min(4, incoming.optInt("cols", 2)));
        int rows = Math.max(1, Math.min(4, incoming.optInt("rows", 1)));
        String orientation = "portrait".equals(incoming.optString("orientation", "landscape")) ? "portrait" : "landscape";
        double bezel = Math.max(0.0, Math.min(8.0, incoming.optDouble("bezelPercent", 2.0)));
        String delivery = incoming.optString("deliveryMode", "auto");
        if (!"precache".equals(delivery) && !"live".equals(delivery)) delivery = "auto";
        boolean includeHost = incoming.optBoolean("includeHostAsTile", false);
        String audioMode = incoming.optString("audioMode", "host");
        if (!"tile".equals(audioMode) && !"all".equals(audioMode) && !"muted".equals(audioMode)) audioMode = "host";
        int audioTile = Math.max(0, Math.min((cols * rows) - 1, incoming.optInt("audioTileIndex", 0)));

        JSONObject cleanAssigns = new JSONObject();
        JSONObject rawAssigns = incoming.optJSONObject("assignments");
        if (rawAssigns != null) {
            int maxSlots = cols * rows;
            for (int i = 0; i < maxSlots; i++) {
                String k = String.valueOf(i);
                String devId = cleanStr(rawAssigns.optString(k, ""), 64);
                if (!devId.isEmpty() && !"null".equals(devId)) {
                    cleanAssigns.put(k, devId);
                }
            }
        }

        JSONObject cfg = new JSONObject();
        cfg.put("cols", cols);
        cfg.put("rows", rows);
        cfg.put("orientation", orientation);
        cfg.put("bezelPercent", bezel);
        cfg.put("deliveryMode", delivery);
        cfg.put("includeHostAsTile", includeHost);
        cfg.put("audioMode", audioMode);
        cfg.put("audioTileIndex", audioTile);
        cfg.put("assignments", cleanAssigns);

        videoWallState.put("config", cfg);
        videoWallState.put("updatedAtServerMs", System.currentTimeMillis());
        broadcastVideoWallState();
    }

    private synchronized void handleVideoWallVideoSet(WebSocket conn, JSONObject data, String ackId) throws Exception {
        if (!isVerifiedHost(conn)) {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", "Only the active Host can set a Video Wall movie.");
            sendAck(conn, ackId, err);
            return;
        }
        String rawVideoId = cleanStr(data.optString("videoId", ""), 64).replaceAll("[^a-zA-Z0-9_-]", "");
        String videoId = rawVideoId.isEmpty() ? ("vw-" + Long.toHexString(System.currentTimeMillis())) : rawVideoId;
        String title = cleanStr(data.optString("title", "Video Wall"), 160);
        if (title.isEmpty()) title = "Video Wall";
        String mimeType = cleanStr(data.optString("mimeType", "video/mp4"), 80);
        if (mimeType.isEmpty()) mimeType = "video/mp4";
        long sizeBytes = Math.max(0L, data.optLong("sizeBytes", 0L));
        double durationSec = Math.max(0.0, data.optDouble("durationSec", 0.0));
        String streamPath = "/api/videowall/stream/" + videoId;

        JSONObject video = new JSONObject();
        video.put("videoId", videoId);
        video.put("title", title);
        video.put("mimeType", mimeType);
        video.put("sizeBytes", sizeBytes);
        video.put("durationSec", durationSec);
        video.put("streamPath", streamPath);

        String hostId = deviceIdByConn.get(conn);
        videoWallState.put("video", video);
        videoWallState.put("playing", false);
        videoWallState.put("startAtServerMs", 0L);
        videoWallState.put("offsetSec", 0.0);
        videoWallState.put("playbackRate", 1.0);
        videoWallState.put("updatedAtServerMs", System.currentTimeMillis());
        videoWallState.put("hostDeviceId", hostId != null ? hostId : JSONObject.NULL);
        videoWallState.put("readyPeerIds", new JSONArray());

        broadcastVideoWallState();
        JSONObject ok = new JSONObject();
        ok.put("ok", true);
        sendAck(conn, ackId, ok);
    }

    private synchronized void handleVideoWallPlay(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn) || videoWallState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        double rate = data.has("playbackRate")
            ? normalizeWatchRate(data.optDouble("playbackRate", 1.0))
            : videoWallState.optDouble("playbackRate", 1.0);
        long leadMs = Math.max(150L, Math.min(2000L, data.optLong("leadMs", 500L)));

        videoWallState.put("playing", true);
        videoWallState.put("offsetSec", offsetSec);
        videoWallState.put("playbackRate", rate);
        videoWallState.put("startAtServerMs", now + leadMs);
        videoWallState.put("updatedAtServerMs", now);
        broadcastVideoWallState();
    }

    private synchronized void handleVideoWallPause(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn) || videoWallState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        videoWallState.put("playing", false);
        videoWallState.put("offsetSec", offsetSec);
        videoWallState.put("startAtServerMs", 0L);
        videoWallState.put("updatedAtServerMs", now);
        broadcastVideoWallState();
    }

    private synchronized void handleVideoWallSeek(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn) || videoWallState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double offsetSec = Math.max(0.0, data.optDouble("offsetSec", 0.0));
        boolean isPlaying = videoWallState.optBoolean("playing", false);
        videoWallState.put("offsetSec", offsetSec);
        videoWallState.put("startAtServerMs", isPlaying ? (now + 350L) : 0L);
        videoWallState.put("updatedAtServerMs", now);
        broadcastVideoWallState();
    }

    private synchronized void handleVideoWallRate(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn) || videoWallState.isNull("video")) return;
        long now = System.currentTimeMillis();
        double rate = normalizeWatchRate(data.optDouble("playbackRate", 1.0));
        double offsetSec = data.has("offsetSec")
            ? Math.max(0.0, data.optDouble("offsetSec", 0.0))
            : videoWallState.optDouble("offsetSec", 0.0);
        boolean isPlaying = videoWallState.optBoolean("playing", false);
        videoWallState.put("playbackRate", rate);
        videoWallState.put("offsetSec", offsetSec);
        videoWallState.put("startAtServerMs", isPlaying ? (now + 300L) : 0L);
        videoWallState.put("updatedAtServerMs", now);
        broadcastVideoWallState();
    }

    private synchronized void handleVideoWallPeerReady(WebSocket conn, JSONObject data) throws Exception {
        String peerId = deviceIdByConn.get(conn);
        if (peerId == null || videoWallState.isNull("video")) return;
        JSONObject video = videoWallState.optJSONObject("video");
        String activeId = video != null ? video.optString("videoId", "") : "";
        String reqId = data.optString("videoId", "");
        if (!reqId.isEmpty() && !reqId.equals(activeId)) return;

        JSONArray arr = videoWallState.optJSONArray("readyPeerIds");
        if (arr == null) arr = new JSONArray();
        boolean exists = false;
        for (int i = 0; i < arr.length(); i++) {
            if (peerId.equals(arr.optString(i))) {
                exists = true;
                break;
            }
        }
        if (!exists) {
            arr.put(peerId);
            videoWallState.put("readyPeerIds", arr);
            broadcastVideoWallState();
        }
    }

    private void handleVideoWallFlashTile(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String targetPeerId = cleanStr(data.optString("targetPeerId", ""), 64);
        int tileIndex = data.optInt("tileIndex", -1);
        if (targetPeerId.isEmpty()) return;
        WebSocket targetConn = connByDeviceId.get(targetPeerId);
        if (targetConn != null && targetConn.isOpen()) {
            JSONObject payload = new JSONObject();
            payload.put("tileIndex", tileIndex);
            payload.put("targetPeerId", targetPeerId);
            payload.put("flashAtMs", System.currentTimeMillis());
            sendEvent(targetConn, "videowall:flash", payload);
        }
    }

    private void handleVideoWallInvite(WebSocket conn, JSONObject data) throws Exception {
        if (!isVerifiedHost(conn)) return;
        String hostId = deviceIdByConn.get(conn);
        JSONObject hostPeer = hostId != null ? peersByDeviceId.get(hostId) : null;
        String hostName = hostPeer != null
            ? hostPeer.optString("shortName", hostPeer.optString("name", "Host"))
            : "Host";
        JSONObject videoObj = videoWallState.optJSONObject("video");
        String videoTitle = videoObj != null ? videoObj.optString("title", "Video Wall") : "Video Wall";

        Set<String> targetSet = new HashSet<>();
        JSONArray targets = data.optJSONArray("targetPeerIds");
        if (targets != null) {
            for (int i = 0; i < targets.length(); i++) {
                String tid = cleanStr(targets.optString(i, ""), 64);
                if (!tid.isEmpty() && !tid.equals(hostId)) targetSet.add(tid);
            }
        }

        JSONObject invitePayload = new JSONObject();
        invitePayload.put("hostDeviceId", hostId != null ? hostId : JSONObject.NULL);
        invitePayload.put("hostName", hostName);
        invitePayload.put("videoTitle", videoTitle);
        invitePayload.put("invitedAt", System.currentTimeMillis());

        for (WebSocket client : allOpenConnections) {
            if (client == null || !client.isOpen() || client == conn || !isConnAuthorized(client)) continue;
            String peerId = deviceIdByConn.get(client);
            if (peerId == null) continue;
            if (!targetSet.isEmpty() && !targetSet.contains(peerId)) continue;
            sendEvent(client, "videowall:invited", invitePayload);
        }
    }

    private synchronized void handleVideoWallClear(WebSocket conn) {
        if (!isVerifiedHost(conn)) return;
        StaticAssetHttpServer.clearVideoWallVideo();
        JSONObject prevConfig = videoWallState.optJSONObject("config");
        videoWallState = createDefaultVideoWallState();
        try {
            if (prevConfig != null) videoWallState.put("config", prevConfig);
            videoWallState.put("hostDeviceId", hostDeviceId != null ? hostDeviceId : JSONObject.NULL);
            videoWallState.put("updatedAtServerMs", System.currentTimeMillis());
        } catch (Exception ignored) {}
        broadcastVideoWallState();
    }

    // -------------------------------------------------------------------------
    // Multi-User Group Video Call (gcall:*) handlers (parity with groupCallModule.ts)
    // -------------------------------------------------------------------------
    private JSONObject serializeGroupCallRoom(String groupId) throws Exception {
        JSONObject room = groupCallRooms.get(groupId);
        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        if (room == null || parts == null || parts.isEmpty()) return null;

        List<JSONObject> sorted = new ArrayList<>(parts.values());
        Collections.sort(sorted, (a, b) -> Long.compare(a.optLong("joinedAt", 0L), b.optLong("joinedAt", 0L)));
        JSONArray participantsArr = new JSONArray();
        for (JSONObject p : sorted) {
            participantsArr.put(p);
        }

        JSONObject snapshot = new JSONObject();
        snapshot.put("callId", room.optString("callId", ""));
        snapshot.put("groupId", room.optString("groupId", groupId));
        snapshot.put("groupName", room.optString("groupName", "Hangout"));
        snapshot.put("startedBy", room.optString("startedBy", ""));
        snapshot.put("startedByName", room.optString("startedByName", "Member"));
        snapshot.put("startedAt", room.optLong("startedAt", System.currentTimeMillis()));
        snapshot.put("participants", participantsArr);
        return snapshot;
    }

    private void handleGroupCallSyncRequest(WebSocket conn) throws Exception {
        JSONArray roomsArr = new JSONArray();
        for (String gid : new ArrayList<>(groupCallRooms.keySet())) {
            JSONObject snap = serializeGroupCallRoom(gid);
            if (snap != null) roomsArr.put(snap);
        }
        JSONObject payload = new JSONObject();
        payload.put("rooms", roomsArr);
        sendEvent(conn, "gcall:rooms_sync", payload);
    }

    private void removePeerFromGroupCall(String groupId, String peerId) {
        JSONObject room = groupCallRooms.get(groupId);
        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        if (room == null || parts == null || parts.remove(peerId) == null) return;

        String callId = room.optString("callId", "");
        try {
            for (String remainingId : new ArrayList<>(parts.keySet())) {
                WebSocket target = connByDeviceId.get(remainingId);
                if (target != null && target.isOpen()) {
                    JSONObject left = new JSONObject();
                    left.put("groupId", groupId);
                    left.put("callId", callId);
                    left.put("peerId", peerId);
                    sendEvent(target, "gcall:peer_left", left);
                }
            }

            if (parts.isEmpty()) {
                groupCallRooms.remove(groupId);
                groupCallParticipantsByGroup.remove(groupId);
                JSONObject ended = new JSONObject();
                ended.put("groupId", groupId);
                ended.put("callId", callId);
                broadcastEvent("gcall:ended", ended);
            } else {
                JSONObject snap = serializeGroupCallRoom(groupId);
                if (snap != null) {
                    JSONObject updated = new JSONObject();
                    updated.put("room", snap);
                    updated.put("isNew", false);
                    updated.put("leftPeerId", peerId);
                    broadcastEvent("gcall:room_updated", updated);
                }
            }
        } catch (Exception ignored) {}
    }

    private void removePeerFromAllGroupCalls(String peerId) {
        for (String gid : new ArrayList<>(groupCallRooms.keySet())) {
            Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(gid);
            if (parts != null && parts.containsKey(peerId)) {
                removePeerFromGroupCall(gid, peerId);
            }
        }
    }

    private void handleGroupCallJoin(WebSocket conn, JSONObject data, String ackId) throws Exception {
        String peerId = deviceIdByConn.get(conn);
        JSONObject peer = peerId != null ? peersByDeviceId.get(peerId) : null;
        String groupId = cleanStr(data.optString("groupId", ""), 64);
        if (peerId == null || peer == null || groupId.isEmpty()) {
            if (ackId != null && !ackId.isEmpty()) {
                JSONObject err = new JSONObject();
                err.put("ok", false);
                err.put("error", "Invalid group call request");
                sendAck(conn, ackId, err);
            }
            return;
        }

        for (String existingGid : new ArrayList<>(groupCallRooms.keySet())) {
            if (!existingGid.equals(groupId)) {
                Map<String, JSONObject> existingParts = groupCallParticipantsByGroup.get(existingGid);
                if (existingParts != null && existingParts.containsKey(peerId)) {
                    removePeerFromGroupCall(existingGid, peerId);
                }
            }
        }

        boolean isNew = false;
        JSONObject room = groupCallRooms.get(groupId);
        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        if (room == null || parts == null) {
            JSONObject storedGroup = groups.get(groupId);
            String resolvedName = storedGroup != null
                ? storedGroup.optString("name", "Hangout")
                : cleanStr(data.optString("groupName", "Hangout"), 48);
            if (resolvedName.isEmpty()) resolvedName = "Hangout";

            room = new JSONObject();
            room.put("callId", "gcall-" + UUID.randomUUID().toString().substring(0, 10));
            room.put("groupId", groupId);
            room.put("groupName", resolvedName);
            room.put("startedBy", peerId);
            room.put("startedByName", peer.optString("name", "Member"));
            room.put("startedAt", System.currentTimeMillis());
            parts = new ConcurrentHashMap<>();
            groupCallRooms.put(groupId, room);
            groupCallParticipantsByGroup.put(groupId, parts);
            isNew = true;
        }

        if (!parts.containsKey(peerId) && parts.size() >= MAX_GROUP_CALL_PARTICIPANTS) {
            if (ackId != null && !ackId.isEmpty()) {
                JSONObject err = new JSONObject();
                err.put("ok", false);
                err.put("error", "Group call is full (max " + MAX_GROUP_CALL_PARTICIPANTS + " participants).");
                sendAck(conn, ackId, err);
            }
            return;
        }

        JSONObject existingParticipant = parts.get(peerId);
        JSONObject participant = new JSONObject();
        participant.put("peerId", peerId);
        participant.put("name", peer.optString("name", "Member"));
        participant.put("initials", peer.optString("initials", makeInitials(peer.optString("name", "M"))));
        participant.put("accentColor", peer.optString("accentColor", "#0D7A72"));
        if (peer.has("avatarUrl") && !peer.isNull("avatarUrl")) {
            participant.put("avatarUrl", peer.optString("avatarUrl", ""));
        }
        participant.put("muted", data.optBoolean("muted", false));
        participant.put("videoEnabled", data.optBoolean("videoEnabled", true));
        participant.put("screenSharing", existingParticipant != null && existingParticipant.optBoolean("screenSharing", false));
        participant.put("handRaised", data.optBoolean("handRaised", false));
        participant.put("joinedAt", existingParticipant != null ? existingParticipant.optLong("joinedAt", System.currentTimeMillis()) : System.currentTimeMillis());
        parts.put(peerId, participant);

        JSONObject snap = serializeGroupCallRoom(groupId);
        if (snap != null) {
            JSONObject updated = new JSONObject();
            updated.put("room", snap);
            updated.put("isNew", isNew);
            updated.put("joinedPeerId", peerId);
            broadcastEvent("gcall:room_updated", updated);

            if (ackId != null && !ackId.isEmpty()) {
                JSONObject ok = new JSONObject();
                ok.put("ok", true);
                ok.put("room", snap);
                sendAck(conn, ackId, ok);
            }
        }
    }

    private void handleGroupCallLeave(WebSocket conn, JSONObject data) {
        String peerId = deviceIdByConn.get(conn);
        if (peerId == null) return;
        String groupId = cleanStr(data.optString("groupId", ""), 64);
        if (!groupId.isEmpty()) {
            removePeerFromGroupCall(groupId, peerId);
        } else {
            removePeerFromAllGroupCalls(peerId);
        }
    }

    private void handleGroupCallMediaState(WebSocket conn, JSONObject data) throws Exception {
        String peerId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 64);
        if (peerId == null || groupId.isEmpty()) return;
        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        JSONObject participant = parts != null ? parts.get(peerId) : null;
        if (participant == null) return;

        if (data.has("muted")) participant.put("muted", data.optBoolean("muted", false));
        if (data.has("videoEnabled")) participant.put("videoEnabled", data.optBoolean("videoEnabled", true));
        if (data.has("screenSharing")) participant.put("screenSharing", data.optBoolean("screenSharing", false));
        if (data.has("handRaised")) participant.put("handRaised", data.optBoolean("handRaised", false));

        JSONObject snap = serializeGroupCallRoom(groupId);
        if (snap != null) {
            JSONObject updated = new JSONObject();
            updated.put("room", snap);
            updated.put("isNew", false);
            broadcastEvent("gcall:room_updated", updated);
        }
    }

    private void handleGroupCallSignalingRelay(WebSocket conn, String event, JSONObject data) throws Exception {
        String fromId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 64);
        String targetId = cleanStr(data.optString("targetPeerId", ""), 64);
        if (fromId == null || groupId.isEmpty() || targetId.isEmpty()) return;

        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        if (parts == null || !parts.containsKey(fromId) || !parts.containsKey(targetId)) return;

        WebSocket target = connByDeviceId.get(targetId);
        if (target == null || !target.isOpen()) return;

        JSONObject relay = new JSONObject();
        relay.put("groupId", groupId);
        relay.put("fromPeerId", fromId);
        if ("gcall:ice".equals(event)) {
            Object cand = data.opt("candidate");
            if (cand == null) return;
            relay.put("candidate", cand);
        } else {
            Object sdp = data.opt("sdp");
            if (sdp == null) return;
            relay.put("sdp", sdp);
        }
        sendEvent(target, event, relay);
    }

    private void handleGroupCallScreenFrame(WebSocket conn, JSONObject data) throws Exception {
        String fromId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 64);
        String dataUrl = data.optString("dataUrl", "");
        if (fromId == null || groupId.isEmpty()) return;
        if (!dataUrl.startsWith("data:image/jpeg;base64,") || dataUrl.length() > 550 * 1024) return;

        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        if (parts == null || !parts.containsKey(fromId)) return;

        JSONObject frame = new JSONObject();
        frame.put("groupId", groupId);
        frame.put("fromPeerId", fromId);
        frame.put("dataUrl", dataUrl);
        if (data.has("width")) frame.put("width", data.optInt("width", 0));
        if (data.has("height")) frame.put("height", data.optInt("height", 0));

        for (String pid : new ArrayList<>(parts.keySet())) {
            if (pid.equals(fromId)) continue;
            WebSocket target = connByDeviceId.get(pid);
            if (target != null && target.isOpen()) {
                sendEvent(target, "gcall:screen_frame", frame);
            }
        }
    }

    private void handleGroupCallMediaFrame(WebSocket conn, String event, JSONObject data) throws Exception {
        String fromId = deviceIdByConn.get(conn);
        String groupId = cleanStr(data.optString("groupId", ""), 64);
        if (fromId == null || groupId.isEmpty()) return;

        Map<String, JSONObject> parts = groupCallParticipantsByGroup.get(groupId);
        if (parts == null || !parts.containsKey(fromId)) return;

        JSONObject relay = new JSONObject(data.toString());
        relay.put("groupId", groupId);
        relay.put("fromPeerId", fromId);

        for (String pid : new ArrayList<>(parts.keySet())) {
            if (pid.equals(fromId)) continue;
            WebSocket target = connByDeviceId.get(pid);
            if (target != null && target.isOpen()) {
                sendEvent(target, event, relay);
            }
        }
    }

    private static JSONArray listToJsonArray(List<JSONObject> list) {
        JSONArray arr = new JSONArray();
        synchronized (list) {
            for (JSONObject obj : list) arr.put(obj);
        }
        return arr;
    }

    private static String makeThreadId(String a, String b) {
        return a.compareTo(b) < 0 ? "dm:" + a + ":" + b : "dm:" + b + ":" + a;
    }

    private static boolean isParticipantInThread(String tid, String deviceId) {
        String[] parts = extractThreadParticipants(tid);
        for (String p : parts) {
            if (p.equals(deviceId)) return true;
        }
        return false;
    }

    private static String[] extractThreadParticipants(String tid) {
        if (tid == null || !tid.startsWith("dm:")) return new String[0];
        String rest = tid.substring(3);
        int idx = rest.indexOf(':');
        if (idx < 0) return new String[0];
        return new String[]{ rest.substring(0, idx), rest.substring(idx + 1) };
    }

    private static String cleanStr(String value, int maxLen) {
        if (value == null) return "";
        String trimmed = value.trim();
        return trimmed.length() > maxLen ? trimmed.substring(0, maxLen) : trimmed;
    }

    private static String nonEmptyOrUuid(String val, String prefix) {
        String clean = cleanStr(val, 80);
        if (!clean.isEmpty()) return clean;
        return prefix + "-" + UUID.randomUUID().toString().substring(0, 12);
    }

    private static String makeInitials(String name) {
        String[] parts = name.trim().split("\\s+");
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            if (!p.isEmpty() && sb.length() < 2) {
                sb.append(Character.toUpperCase(p.charAt(0)));
            }
        }
        return sb.length() > 0 ? sb.toString() : "P";
    }

    private static String formatClockNow() {
        return new SimpleDateFormat("hh:mm a", Locale.US).format(new Date());
    }
}
