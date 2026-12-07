package com.offlineconnect.hub

import android.app.Application
import android.net.Uri
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.offlineconnect.hub.engines.ClockSyncMath
import com.offlineconnect.hub.engines.VideoWallEngine
import com.offlineconnect.hub.engines.expectedPositionSec
import com.offlineconnect.hub.model.DeviceRole
import com.offlineconnect.hub.model.GroupActivityKey
import com.offlineconnect.hub.model.VideoWallConfig
import com.offlineconnect.hub.model.VideoWallPlaybackState
import com.offlineconnect.hub.viewmodel.FeatureDestination
import com.offlineconnect.hub.viewmodel.MainViewModel
import com.offlineconnect.hub.viewmodel.JsonParsers
import com.offlineconnect.hub.viewmodel.acceptPendingActivity
import com.offlineconnect.hub.viewmodel.assignDeviceToVideoWallTile
import com.offlineconnect.hub.viewmodel.autoArrangeVideoWallGrid
import com.offlineconnect.hub.viewmodel.videoWallClear
import com.offlineconnect.hub.viewmodel.videoWallFlashTile
import com.offlineconnect.hub.viewmodel.videoWallInviteAllPeers
import com.offlineconnect.hub.viewmodel.videoWallPause
import com.offlineconnect.hub.viewmodel.videoWallPlay
import com.offlineconnect.hub.viewmodel.videoWallRate
import com.offlineconnect.hub.viewmodel.videoWallResync
import com.offlineconnect.hub.viewmodel.videoWallSeek
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class VideoWallEngineAndSyncTest {

    private lateinit var app: Application
    private lateinit var vm: MainViewModel
    private val emitted = mutableListOf<Pair<String, JSONObject>>()
    private val tempFiles = mutableListOf<File>()
    private var server: StaticAssetHttpServer? = null

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        emitted.clear()
        StaticAssetHttpServer.clearVideoWallVideo()
        vm = MainViewModel(app)
        vm.ws.testOutboxListener = { event, data ->
            emitted.add(event to data)
        }
    }

    @After
    fun tearDown() {
        StaticAssetHttpServer.clearVideoWallVideo()
        runCatching { server?.stop() }
        tempFiles.forEach { runCatching { it.delete() } }
    }

    @Test
    fun tileSliceAndTextureMatrixCoverAllSupportedGridLayoutsWithoutOverlap() {
        val layouts = listOf(2 to 1, 2 to 2, 3 to 2, 4 to 2)
        for ((cols, rows) in layouts) {
            val slicesZeroBezel = (0 until cols * rows).map { idx ->
                VideoWallEngine.computeTileSlice(idx, cols, rows, bezelPercent = 0.0)
            }
            // Verify full [0..1] coverage and zero overlap when bezel = 0%
            val totalArea = slicesZeroBezel.sumOf { (it.normW * it.normH).toDouble() }
            assertEquals(1.0, totalArea, 0.001)

            // Verify bezel gap stays strictly within [0..1] bounds and increases column/row origins monotonically
            val slicesWithBezel = (0 until cols * rows).map { idx ->
                VideoWallEngine.computeTileSlice(idx, cols, rows, bezelPercent = 4.0)
            }
            for (s in slicesWithBezel) {
                assertTrue(s.normX >= 0f && s.normX + s.normW <= 1.0001f)
                assertTrue(s.normY >= 0f && s.normY + s.normH <= 1.0001f)
                assertTrue(s.normW > 0f && s.normH > 0f)
            }

            // Matrix transforms for adjacent tiles shift X translation negatively across columns
            val txByCol = (0 until cols).map { col ->
                val m = VideoWallEngine.computeMatrixForTextureView(
                    viewWidth = 1920f,
                    viewHeight = 1080f,
                    videoWidth = 3840f,
                    videoHeight = 2160f,
                    slice = slicesWithBezel[col]
                )
                val vals = FloatArray(9).also { m.getValues(it) }
                assertTrue(vals[0].isFinite() && vals[0] > 0f)
                assertTrue(vals[4].isFinite() && vals[4] > 0f)
                vals[2] // MTRANS_X
            }
            for (c in 1 until cols) {
                assertTrue(
                    "Tile col $c should shift left relative to col ${c - 1}",
                    txByCol[c] < txByCol[c - 1]
                )
            }
        }
    }

    @Test
    fun gridSuggestionPreCacheAudioRoutingAndTightDriftThresholdsWorkAccurately() {
        // 2, 4, 6, 8 device presets
        assertEquals(2 to 1, VideoWallEngine.suggestGridForCount(2))
        assertEquals(2 to 2, VideoWallEngine.suggestGridForCount(4))
        assertEquals(3 to 2, VideoWallEngine.suggestGridForCount(6))
        assertEquals(4 to 2, VideoWallEngine.suggestGridForCount(8))

        // Auto pre-cache switches on at 4+ tiles
        assertFalse(VideoWallEngine.shouldUsePreCache(VideoWallConfig(deliveryMode = "auto"), 2))
        assertTrue(VideoWallEngine.shouldUsePreCache(VideoWallConfig(deliveryMode = "auto"), 4))
        assertTrue(VideoWallEngine.shouldUsePreCache(VideoWallConfig(deliveryMode = "auto"), 8))
        assertTrue(VideoWallEngine.shouldUsePreCache(VideoWallConfig(deliveryMode = "precache"), 2))
        assertFalse(VideoWallEngine.shouldUsePreCache(VideoWallConfig(deliveryMode = "live"), 8))

        // Echo-free audio routing policies
        val hostCfg = VideoWallConfig(audioMode = "host")
        assertTrue(VideoWallEngine.shouldTilePlayAudio(hostCfg, myTileIndex = null, isHost = true))
        assertFalse(VideoWallEngine.shouldTilePlayAudio(hostCfg, myTileIndex = 0, isHost = false))

        val tileCfg = VideoWallConfig(audioMode = "tile", audioTileIndex = 2)
        assertFalse(VideoWallEngine.shouldTilePlayAudio(tileCfg, myTileIndex = 0, isHost = true))
        assertTrue(VideoWallEngine.shouldTilePlayAudio(tileCfg, myTileIndex = 2, isHost = false))

        val mutedCfg = VideoWallConfig(audioMode = "muted")
        assertFalse(VideoWallEngine.shouldTilePlayAudio(mutedCfg, myTileIndex = 0, isHost = true))

        val allCfg = VideoWallConfig(audioMode = "all")
        assertTrue(VideoWallEngine.shouldTilePlayAudio(allCfg, myTileIndex = 3, isHost = false))

        // Tight <25ms wall drift thresholds
        val (noneAction, _) = VideoWallEngine.computeTightDriftAction(10.015, 10.000, 1.0)
        assertEquals(ClockSyncMath.DriftAction.NONE, noneAction)

        val (nudgeAction, nudgeRate) = VideoWallEngine.computeTightDriftAction(10.080, 10.000, 1.0)
        assertEquals(ClockSyncMath.DriftAction.RATE_NUDGE, nudgeAction)
        assertTrue(nudgeRate < 1.0)

        val (seekAction, seekTarget) = VideoWallEngine.computeTightDriftAction(10.300, 10.000, 1.0)
        assertEquals(ClockSyncMath.DriftAction.HARD_SEEK, seekAction)
        assertEquals(10.000, seekTarget, 0.001)

        // Scheduled expected position helper
        val playingState = VideoWallPlaybackState(playing = true, startAtServerMs = 1000L, offsetSec = 5.0, playbackRate = 1.0)
        assertEquals(8.0, playingState.expectedPositionSec(4000L), 0.001)
    }

    @Test
    fun jsonParsersRoundTripVideoWallConfigAndState() {
        val originalCfg = VideoWallConfig(
            cols = 4,
            rows = 2,
            orientation = "portrait",
            bezelPercent = 3.5,
            deliveryMode = "precache",
            includeHostAsTile = true,
            audioMode = "tile",
            audioTileIndex = 5,
            assignments = mapOf(0 to "host-1", 1 to "peer-a", 7 to "peer-g")
        )
        val cfgJson = JsonParsers.videoWallConfigToJson(originalCfg)
        val parsedCfg = JsonParsers.parseVideoWallConfig(cfgJson)
        assertEquals(originalCfg, parsedCfg)

        val stateJson = JSONObject()
            .put("playing", true)
            .put("startAtServerMs", 55_000L)
            .put("offsetSec", 12.5)
            .put("playbackRate", 1.25)
            .put("hostDeviceId", "host-1")
            .put("config", cfgJson)
            .put(
                "video",
                JSONObject()
                    .put("videoId", "vw-1234")
                    .put("title", "Cinema Demo")
                    .put("mimeType", "video/mp4")
                    .put("sizeBytes", 1048576L)
                    .put("durationSec", 120.0)
                    .put("streamPath", "/api/videowall/stream/vw-1234")
            )
            .put("joinedPeerIds", JSONArray(listOf("host-1", "peer-a")))
            .put("readyPeerIds", JSONArray(listOf("host-1", "peer-a")))

        val parsedState = JsonParsers.parseVideoWallState(stateJson)
        assertEquals("vw-1234", parsedState.video?.videoId)
        assertEquals("/api/videowall/stream/vw-1234", parsedState.video?.streamPath)
        assertEquals(true, parsedState.playing)
        assertEquals(12.5, parsedState.offsetSec, 0.001)
        assertEquals(listOf("host-1", "peer-a"), parsedState.readyPeerIds)
        assertEquals(7, VideoWallEngine.resolveTileIndexForDevice(parsedState.config, "peer-g"))
    }

    @Test
    fun hostRemoteControllerAutoArrangeEightDevicesAndTransportControlsWork() = runBlocking {
        // Put ViewModel in HOST role with 7 online peers (= 8 screens total with host)
        val peersArr = JSONArray().apply {
            for (i in 1..7) {
                put(
                    JSONObject()
                        .put("id", "peer-$i")
                        .put("name", "Phone $i")
                        .put("online", true)
                )
            }
        }
        vm.ws.injectTestEvent(
            "state:sync",
            JSONObject()
                .put("isHost", true)
                .put("peers", peersArr)
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(vm.ui.value.isHostVerified)
        assertEquals(7, vm.ui.value.peers.size)

        // Open Video Wall via openFeature -> emits join & sync_request
        vm.openFeature(FeatureDestination.VIDEO_WALL)
        assertEquals(FeatureDestination.VIDEO_WALL, vm.ui.value.activeFeature)
        assertTrue(emitted.any { it.first == "videowall:join" })
        assertTrue(emitted.any { it.first == "videowall:sync_request" })

        // Enable Host-as-Tile then Auto-Arrange all 8 screens -> chooses 4x2 grid
        val currentCfg = vm.ui.value.videoWallState.config.copy(includeHostAsTile = true)
        vm.ws.injectTestEvent(
            "videowall:state",
            JSONObject().put("state", JSONObject().put("config", JsonParsers.videoWallConfigToJson(currentCfg)))
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        emitted.clear()
        vm.autoArrangeVideoWallGrid()
        val updated = vm.ui.value.videoWallState.config
        assertEquals(4, updated.cols)
        assertEquals(2, updated.rows)
        assertEquals(8, updated.assignments.size)
        assertEquals(vm.ui.value.profile.deviceId, updated.assignments[0])
        assertTrue(emitted.any { it.first == "videowall:config_update" })

        // Reassigning peer-1 to tile 6 moves peer-1 without duplicating slots
        vm.assignDeviceToVideoWallTile(6, "peer-1")
        val afterMove = vm.ui.value.videoWallState.config.assignments
        assertEquals("peer-1", afterMove[6])
        assertEquals(1, afterMove.values.count { it == "peer-1" })

        // Remote transport commands & flash & invite & clear
        emitted.clear()
        vm.videoWallInviteAllPeers()
        vm.videoWallFlashTile(6, "peer-1")
        vm.videoWallPlay(offsetSec = 24.5, rate = 1.0)
        vm.videoWallPause(offsetSec = 30.0)
        vm.videoWallSeek(offsetSec = 45.0)
        vm.videoWallRate(rate = 1.5, offsetSec = 45.0)
        vm.videoWallResync(offsetSec = 45.0)
        delay(20)
        vm.videoWallClear()

        assertTrue(emitted.any { it.first == "videowall:invite" })
        assertTrue(emitted.any { it.first == "videowall:flash_tile" && it.second.optInt("tileIndex") == 6 })
        assertTrue(emitted.any { it.first == "videowall:play" && it.second.optDouble("offsetSec") == 24.5 })
        assertTrue(emitted.any { it.first == "videowall:pause" && it.second.optDouble("offsetSec") == 30.0 })
        assertTrue(emitted.any { it.first == "videowall:seek" && it.second.optDouble("offsetSec") == 45.0 })
        assertTrue(emitted.any { it.first == "videowall:rate" && it.second.optDouble("playbackRate") == 1.5 })
        assertTrue(emitted.any { it.first == "videowall:clear" })

        vm.closeFeature()
        assertEquals(FeatureDestination.NONE, vm.ui.value.activeFeature)
        assertTrue(emitted.any { it.first == "videowall:leave" })
    }

    @Test
    fun clientInviteAndFlashEventsTriggerPendingActivityAndFlashHighlight() {
        vm.ws.injectTestEvent("state:sync", JSONObject().put("isHost", false))
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        // Host invites client to Video Wall
        vm.ws.injectTestEvent(
            "videowall:invited",
            JSONObject().put("hostName", "HostPhone").put("videoTitle", "4K Demo")
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()

        val pending = vm.ui.value.modals.pendingActivityRequest
        assertNotNull(pending)
        assertEquals(GroupActivityKey.VIDEOWALL, pending?.activity)
        assertEquals("4K Demo", pending?.title)

        // Accepting invite routes straight into VIDEO_WALL screen and emits join
        vm.acceptPendingActivity()
        assertNull(vm.ui.value.modals.pendingActivityRequest)
        assertEquals(FeatureDestination.VIDEO_WALL, vm.ui.value.activeFeature)
        assertTrue(emitted.any { it.first == "videowall:join" })

        // Host flashes client's tile
        vm.ws.injectTestEvent("videowall:flash", JSONObject().put("tileIndex", 2))
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(vm.ui.value.videoWallFlashUntilMs > System.currentTimeMillis() - 50L)
    }

    @Test
    fun httpVideoWallStreamEndpointSupportsHeadAndByteRange206Streaming() {
        val port = ServerSocket(0).use { it.localPort }
        val srv = StaticAssetHttpServer(app, "127.0.0.1", port, false)
        srv.start()
        server = srv

        val sampleFile = File(app.cacheDir, "vw_sample_test.mp4").also { tempFiles.add(it) }
        val totalLen = 64 * 1024 // 64 KB deterministic bytes
        val payload = ByteArray(totalLen) { idx -> ((idx * 13 + 7) and 0xFF).toByte() }
        FileOutputStream(sampleFile).use { it.write(payload) }

        val videoId = "vw-test-clip"
        StaticAssetHttpServer.setVideoWallVideo(videoId, Uri.fromFile(sampleFile), "video/mp4", totalLen.toLong())

        val streamUrl = URL("http://127.0.0.1:$port/api/videowall/stream/$videoId")

        // Verify HEAD advertises byte ranges & full size
        val headConn = (streamUrl.openConnection() as HttpURLConnection).apply {
            requestMethod = "HEAD"
        }
        assertEquals(200, headConn.responseCode)
        assertEquals("bytes", headConn.getHeaderField("Accept-Ranges"))
        assertEquals(totalLen.toString(), headConn.getHeaderField("Content-Length"))
        headConn.disconnect()

        // Verify HTTP 206 Partial Content byte-range fetch matches exact payload slice
        val start = 1024
        val end = 4095
        val rangeConn = (streamUrl.openConnection() as HttpURLConnection).apply {
            setRequestProperty("Range", "bytes=$start-$end")
        }
        assertEquals(206, rangeConn.responseCode)
        val received = rangeConn.inputStream.use { it.readBytes() }
        rangeConn.disconnect()

        assertArrayEquals(payload.copyOfRange(start, end + 1), received)
    }
}
