package com.offlineconnect.hub

import android.app.Application
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import org.robolectric.Shadows
import com.offlineconnect.hub.data.local.AppDatabase
import com.offlineconnect.hub.data.repository.ChatRepository
import com.offlineconnect.hub.engines.BuiltInBeatGenerator
import com.offlineconnect.hub.engines.ClockSyncMath
import com.offlineconnect.hub.engines.LightShowEngine
import com.offlineconnect.hub.model.DirectMessage
import com.offlineconnect.hub.model.ForwardablePayload
import com.offlineconnect.hub.model.GroupMessage
import com.offlineconnect.hub.model.GroupRoom
import com.offlineconnect.hub.model.LightShowConfig
import com.offlineconnect.hub.model.OutboxRecord
import com.offlineconnect.hub.model.Peer
import com.offlineconnect.hub.viewmodel.MainViewModel
import com.offlineconnect.hub.viewmodel.setPeerNickname
import com.offlineconnect.hub.viewmodel.togglePeerMuted
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ChatBehaviorAndSyncTest {

    private lateinit var app: Application
    private lateinit var vm: MainViewModel
    private lateinit var testDb: AppDatabase
    private lateinit var testRepo: ChatRepository
    private val emitted = mutableListOf<Pair<String, JSONObject>>()

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        emitted.clear()
        testDb = Room.inMemoryDatabaseBuilder(app, AppDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        testRepo = ChatRepository(testDb)
        vm = MainViewModel(app)
        vm.ws.testOutboxListener = { event, data ->
            emitted.add(event to data)
        }
    }

    @After
    fun tearDown() {
        testDb.close()
    }

    @Test
    fun chatRepositoryPersistsMessagesAndPurgesExpiredAfter24HoursTtl() = runBlocking {
        val tid1 = ChatRepository.makeDirectThreadId("dev-a", "dev-b")
        val tid2 = ChatRepository.makeDirectThreadId("dev-b", "dev-a")
        assertEquals(tid1, tid2)

        val now = System.currentTimeMillis()
        val oldTs = now - ChatRepository.MESSAGE_TTL_MS - 10_000L

        testRepo.saveDirectMessage(
            DirectMessage(id = "dm-fresh", threadId = tid1, senderId = "dev-a", senderName = "A", text = "Hi", createdAt = now)
        )
        testRepo.saveDirectMessage(
            DirectMessage(id = "dm-expired", threadId = tid1, senderId = "dev-a", senderName = "A", text = "Old", createdAt = oldTs)
        )
        testRepo.saveGroup(GroupRoom(id = "grp-1", name = "Dev Team", createdAt = now))
        testRepo.saveGroupMessage(
            GroupMessage(id = "gm-fresh", groupId = "grp-1", senderId = "dev-a", senderName = "A", text = "Hello", createdAt = now)
        )
        testRepo.saveGroupMessage(
            GroupMessage(id = "gm-expired", groupId = "grp-1", senderId = "dev-a", senderName = "A", text = "Stale", createdAt = oldTs)
        )
        testRepo.enqueueOutbox(OutboxRecord(id = "ob-old", kind = "dm", targetId = "dev-b", payloadJson = "{}", createdAt = oldTs))

        testRepo.purgeExpired(now)

        val dms = testRepo.loadDirectMessagesMap()
        val gms = testRepo.loadGroupMessagesMap()
        assertEquals(1, dms[tid1]?.size ?: 0)
        assertEquals("dm-fresh", dms[tid1]?.first()?.id)
        assertEquals(1, gms["grp-1"]?.size ?: 0)
        assertEquals("gm-fresh", gms["grp-1"]?.first()?.id)
        assertTrue(testRepo.loadOutbox().isEmpty())
    }

    @Test
    fun offlineOutboxQueuesMessagesAndStateSyncMergesAndFlushes() = runBlocking {
        // Send while disconnected -> queued locally + added to outbox
        vm.sendDirectText("peer-sana", "Offline message to Sana")
        delay(60)
        val tid = ChatRepository.makeDirectThreadId(vm.ui.value.profile.deviceId, "peer-sana")
        val queuedList = vm.ui.value.directMessages[tid].orEmpty()
        assertEquals(1, queuedList.size)
        assertEquals("queued", queuedList.first().status)
        assertEquals("Offline message to Sana", queuedList.first().text)

        // Simulate reconnect state:sync with remote peer & synced group message
        val syncJson = JSONObject()
            .put("isHost", false)
            .put(
                "peers",
                JSONArray().put(
                    JSONObject()
                        .put("id", "peer-sana")
                        .put("name", "Sana Patel")
                        .put("shortName", "Sana")
                        .put("initials", "SP")
                        .put("accentColor", "#0D9488")
                        .put("online", true)
                )
            )
            .put(
                "groups",
                JSONArray().put(
                    JSONObject()
                        .put("id", "group-broadcast")
                        .put("name", "Hangout")
                        .put("pinned", true)
                )
            )
            .put(
                "groupMessages",
                JSONObject().put(
                    "group-broadcast",
                    JSONArray().put(
                        JSONObject()
                            .put("id", "gm-sync-1")
                            .put("groupId", "group-broadcast")
                            .put("senderId", "peer-sana")
                            .put("senderName", "Sana Patel")
                            .put("text", "Synced hello!")
                            .put("createdAt", System.currentTimeMillis())
                    )
                )
            )

        vm.ws.injectTestEvent("state:sync", syncJson)
        repeat(4) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            delay(40)
        }

        assertTrue(vm.ui.value.peers.any { it.id == "peer-sana" && it.online })
        assertTrue(vm.ui.value.groupMessages["group-broadcast"].orEmpty().any { it.id == "gm-sync-1" })
        // Outbox flush emitted the queued chat:send
        assertTrue(emitted.any { it.first == "chat:send" && it.second.optString("text") == "Offline message to Sana" })
    }

    @Test
    fun incomingMessagesUnreadBadgesReadReceiptsReactionsPinAndDeleteBehaveProperly() = runBlocking {
        val myId = vm.ui.value.profile.deviceId
        val peerId = "peer-marcus"
        val tid = ChatRepository.makeDirectThreadId(myId, peerId)

        // Incoming DM while conversation is closed increments unread count
        vm.ws.injectTestEvent(
            "chat:message",
            JSONObject()
                .put("id", "dm-in-1")
                .put("threadId", tid)
                .put("senderId", peerId)
                .put("senderName", "Marcus")
                .put("text", "Ping")
                .put("timestamp", "10:15 AM")
                .put("createdAt", System.currentTimeMillis())
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, vm.ui.value.unreadPeerCounts[peerId])

        // Opening chat clears unread badge and emits mark_read
        vm.openPeerChat(peerId)
        assertNull(vm.ui.value.unreadPeerCounts[peerId])
        assertTrue(emitted.any { it.first == "chat:mark_read" && it.second.optString("threadId") == tid })

        // Read receipt updates message status -> "read"
        vm.ws.injectTestEvent(
            "chat:read_receipt",
            JSONObject().put("threadId", tid).put("messageIds", JSONArray().put("dm-in-1"))
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals("read", vm.ui.value.directMessages[tid]?.first { it.id == "dm-in-1" }?.status)

        // Reaction updates map
        vm.ws.injectTestEvent(
            "chat:reaction_updated",
            JSONObject()
                .put("threadId", tid)
                .put("messageId", "dm-in-1")
                .put("reactions", JSONObject().put(peerId, "🔥"))
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals("🔥", vm.ui.value.directMessages[tid]?.first { it.id == "dm-in-1" }?.reactions?.get(peerId))

        // Pin & Delete message
        vm.ws.injectTestEvent(
            "chat:message_pinned",
            JSONObject().put("threadId", tid).put("messageId", "dm-in-1").put("pinned", true)
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(vm.ui.value.directMessages[tid]!!.first { it.id == "dm-in-1" }.pinned)

        vm.ws.injectTestEvent(
            "chat:message_deleted",
            JSONObject().put("threadId", tid).put("messageId", "dm-in-1")
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(vm.ui.value.directMessages[tid].orEmpty().none { it.id == "dm-in-1" })
    }

    @Test
    fun forwardMessageNicknameMuteAndGroupLifecycle() = runBlocking {
        val peer = Peer(id = "peer-1", name = "Devon Kyle", shortName = "Devon", initials = "DK", accentColor = "#4F46E5")
        vm.setPeerNickname(peer.id, "DJ Devon")
        assertEquals("DJ Devon", vm.resolvePeerDisplayName(peer))
        vm.setPeerNickname(peer.id, "")
        assertEquals("Devon Kyle", vm.resolvePeerDisplayName(peer))

        vm.togglePeerMuted(peer.id)
        assertTrue(peer.id in vm.ui.value.mutedPeerIds)
        vm.togglePeerMuted(peer.id)
        assertFalse(peer.id in vm.ui.value.mutedPeerIds)

        // Group created / left events
        vm.ws.injectTestEvent(
            "group:created",
            JSONObject().put("group", JSONObject().put("id", "grp-party").put("name", "Party Room").put("createdAt", 100L))
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(vm.ui.value.groups.any { it.id == "grp-party" })

        // Forwarding while connected/disconnected routes to both peer and group
        vm.forwardPayloadTo(
            ForwardablePayload(text = "Forwarded note"),
            peerIds = listOf(peer.id),
            groupIds = listOf("grp-party")
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        val dmTid = ChatRepository.makeDirectThreadId(vm.ui.value.profile.deviceId, peer.id)
        assertTrue(vm.ui.value.directMessages[dmTid].orEmpty().any { it.forwarded && it.text == "Forwarded note" })
        assertTrue(vm.ui.value.groupMessages["grp-party"].orEmpty().any { it.forwarded && it.text == "Forwarded note" })

        vm.ws.injectTestEvent("group:left", JSONObject().put("groupId", "grp-party"))
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertFalse(vm.ui.value.groups.any { it.id == "grp-party" })
    }

    @Test
    fun clockSyncMathLightShowAndBuiltInBeatGeneratorProduceValidOutputs() {
        val (noneAction, _) = ClockSyncMath.computeDriftAction(10.02, 10.0, 1.0)
        assertEquals(ClockSyncMath.DriftAction.NONE, noneAction)

        val (nudgeAction, nudgeRate) = ClockSyncMath.computeDriftAction(10.15, 10.0, 1.0)
        assertEquals(ClockSyncMath.DriftAction.RATE_NUDGE, nudgeAction)
        assertTrue(nudgeRate < 1.0)

        val (seekAction, seekSec) = ClockSyncMath.computeDriftAction(11.0, 10.0, 1.0)
        assertEquals(ClockSyncMath.DriftAction.HARD_SEEK, seekAction)
        assertEquals(10.0, seekSec, 0.001)

        val strobeCfg = LightShowConfig(active = true, mode = "strobe", speed = 8, torchEnabled = true)
        val color = LightShowEngine.computeColor(strobeCfg, 10_000L, 0)
        assertNotNull(color)
        assertTrue(LightShowEngine.shouldTorchBeOn(LightShowConfig(active = true, mode = "solid", torchEnabled = true), 1000L))

        val beatFile = BuiltInBeatGenerator.ensureBuiltInBeatWav(app.cacheDir, 124, bars = 2)
        assertTrue(beatFile.exists() && beatFile.length() > 4096L)
        val header = beatFile.inputStream().use { ByteArray(4).also { buf -> it.read(buf) } }
        assertEquals("RIFF", String(header))
        beatFile.delete()
    }
}
