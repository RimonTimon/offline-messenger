package com.offlineconnect.hub.network

import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.java_websocket.client.WebSocketClient
import org.java_websocket.handshake.ServerHandshake
import org.json.JSONObject
import java.net.URI
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.ceil
import kotlin.math.roundToLong

data class WsEvent(
    val event: String,
    val data: JSONObject
)

data class ClockSample(
    val rttMs: Long,
    val offsetMs: Long
)

class RealtimeClient {
    companion object {
        private const val TAG = "RealtimeClient"
        private const val MAX_SAMPLES = 10
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _connected = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = _connected.asStateFlow()

    private val _events = MutableSharedFlow<WsEvent>(extraBufferCapacity = 1024)
    val events: SharedFlow<WsEvent> = _events.asSharedFlow()

    private val _clockOffsetMs = MutableStateFlow(0L)
    val clockOffsetMs: StateFlow<Long> = _clockOffsetMs.asStateFlow()

    private val _rttMs = MutableStateFlow<Int?>(null)
    val rttMs: StateFlow<Int?> = _rttMs.asStateFlow()

    private val ackCallbacks = ConcurrentHashMap<String, (JSONObject) -> Unit>()
    private val clockSamples = mutableListOf<ClockSample>()

    @Volatile
    private var targetWsUrl: String? = null

    @Volatile
    private var shouldReconnect = false

    @Volatile
    private var client: WebSocketClient? = null

    private var reconnectJob: Job? = null
    private var heartbeatJob: Job? = null

    fun connect(wsUrl: String) {
        val clean = wsUrl.trim()
        if (clean.isEmpty()) return
        if (targetWsUrl == clean && client?.isOpen == true) return
        disconnect()
        targetWsUrl = clean
        shouldReconnect = true
        openSocket(clean)
    }

    fun disconnect() {
        shouldReconnect = false
        targetWsUrl = null
        reconnectJob?.cancel()
        reconnectJob = null
        heartbeatJob?.cancel()
        heartbeatJob = null
        ackCallbacks.clear()
        runCatching { client?.close() }
        client = null
        if (_connected.value) {
            _connected.value = false
            _events.tryEmit(WsEvent("disconnect", JSONObject()))
        }
    }

    private fun openSocket(url: String) {
        runCatching {
            val uri = URI(url)
            val ws = object : WebSocketClient(uri) {
                override fun onOpen(handshakedata: ServerHandshake?) {
                    Log.i(TAG, "Connected to $url")
                    _connected.value = true
                    synchronized(clockSamples) { clockSamples.clear() }
                    startHeartbeatAndClockSync()
                    triggerClockResync()
                    _events.tryEmit(WsEvent("connect", JSONObject()))
                }

                override fun onMessage(message: String?) {
                    if (message.isNullOrBlank()) return
                    runCatching {
                        val envelope = JSONObject(message)
                        val ackId = envelope.optString("ackId", "")
                        if (ackId.isNotEmpty()) {
                            val cb = ackCallbacks.remove(ackId)
                            if (cb != null) {
                                cb(envelope.optJSONObject("data") ?: JSONObject())
                                return
                            }
                        }
                        val event = envelope.optString("event", "")
                        if (event.isEmpty()) return
                        val data = envelope.optJSONObject("data") ?: JSONObject()

                        when (event) {
                            "heartbeat:pong" -> {
                                val sentAt = data.optLong("sentAt", data.optLong("clientSentAt", 0L))
                                if (sentAt > 0L) {
                                    val rtt = (System.currentTimeMillis() - sentAt).coerceIn(1L, 999L)
                                    _rttMs.value = rtt.toInt()
                                }
                            }
                            "sync:time_pong" -> {
                                val sentAt = data.optLong("clientSentAt", 0L)
                                val serverNow = data.optLong("serverNow", 0L)
                                if (sentAt > 0L && serverNow > 0L) {
                                    recordClockSample(sentAt, serverNow, System.currentTimeMillis())
                                }
                            }
                            else -> {
                                _events.tryEmit(WsEvent(event, data))
                            }
                        }
                    }.onFailure {
                        Log.w(TAG, "WS parse error: ${it.message}")
                    }
                }

                override fun onClose(code: Int, reason: String?, remote: Boolean) {
                    val wasConnected = _connected.value
                    _connected.value = false
                    heartbeatJob?.cancel()
                    if (wasConnected) {
                        _events.tryEmit(WsEvent("disconnect", JSONObject()))
                    }
                    scheduleReconnect()
                }

                override fun onError(ex: Exception?) {
                    Log.w(TAG, "WS error: ${ex?.message}")
                }
            }
            ws.connectionLostTimeout = 15
            client = ws
            ws.connect()
        }.onFailure {
            Log.w(TAG, "WS connect error: ${it.message}")
            scheduleReconnect()
        }
    }

    private fun scheduleReconnect() {
        val url = targetWsUrl ?: return
        if (!shouldReconnect) return
        if (reconnectJob?.isActive == true) return
        reconnectJob = scope.launch {
            delay(1300)
            if (shouldReconnect && targetWsUrl == url && client?.isOpen != true) {
                openSocket(url)
            }
        }
    }

    private fun startHeartbeatAndClockSync() {
        heartbeatJob?.cancel()
        heartbeatJob = scope.launch {
            var tick = 0
            while (isActive && _connected.value) {
                emit(
                    "heartbeat:ping",
                    JSONObject()
                        .put("sentAt", System.currentTimeMillis())
                        .put("lastRttMs", _rttMs.value ?: 5)
                )
                if (tick % 3 == 0) {
                    emit("sync:time_ping", JSONObject().put("clientSentAt", System.currentTimeMillis()))
                }
                tick++
                delay(4000)
            }
        }
    }

    fun triggerClockResync() {
        scope.launch {
            repeat(4) {
                if (!_connected.value) return@launch
                emit("sync:time_ping", JSONObject().put("clientSentAt", System.currentTimeMillis()))
                delay(180)
            }
        }
    }

    private fun recordClockSample(clientSentAt: Long, serverNow: Long, clientReceivedAt: Long) {
        val rtt = (clientReceivedAt - clientSentAt).coerceAtLeast(0L)
        val estimatedServerAtReceive = serverNow + rtt / 2
        val offset = estimatedServerAtReceive - clientReceivedAt
        synchronized(clockSamples) {
            clockSamples.add(ClockSample(rtt, offset))
            if (clockSamples.size > MAX_SAMPLES) {
                clockSamples.removeAt(0)
            }
            val sortedByRtt = clockSamples.sortedBy { it.rttMs }
            val bestCount = ceil(sortedByRtt.size / 2.0).toInt().coerceAtLeast(1)
            val bestOffsets = sortedByRtt.take(bestCount).map { it.offsetMs }.sorted()
            val mid = bestOffsets.size / 2
            val median = if (bestOffsets.size % 2 == 1) {
                bestOffsets[mid]
            } else {
                ((bestOffsets[mid - 1] + bestOffsets[mid]) / 2.0).roundToLong()
            }
            _clockOffsetMs.value = median
            _rttMs.value = rtt.coerceIn(1L, 999L).toInt()
        }
    }

    internal var testOutboxListener: ((String, JSONObject) -> Unit)? = null

    internal fun injectTestEvent(event: String, data: JSONObject = JSONObject()) {
        if (event == "connect") _connected.value = true
        else if (event == "disconnect") _connected.value = false
        _events.tryEmit(WsEvent(event, data))
    }

    fun getEstimatedServerNow(): Long = System.currentTimeMillis() + _clockOffsetMs.value

    fun emit(event: String, data: JSONObject = JSONObject(), ack: ((JSONObject) -> Unit)? = null) {
        testOutboxListener?.invoke(event, data)
        val ws = client ?: return
        if (!ws.isOpen) return
        val envelope = JSONObject()
        envelope.put("event", event)
        envelope.put("data", data)
        if (ack != null) {
            val ackId = UUID.randomUUID().toString().take(12)
            envelope.put("ackId", ackId)
            ackCallbacks[ackId] = ack
            scope.launch {
                delay(15000)
                ackCallbacks.remove(ackId)?.invoke(JSONObject().put("ok", false).put("error", "Ack timeout"))
            }
        }
        runCatching {
            ws.send(envelope.toString())
        }.onFailure {
            Log.w(TAG, "Send failed for $event: ${it.message}")
        }
    }
}
