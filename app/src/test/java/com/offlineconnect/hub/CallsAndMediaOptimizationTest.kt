package com.offlineconnect.hub

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import org.robolectric.Shadows
import com.offlineconnect.hub.engines.CameraFrameEncoder
import com.offlineconnect.hub.engines.DuplexPcmAudioEngine
import com.offlineconnect.hub.model.Peer
import com.offlineconnect.hub.viewmodel.MainViewModel
import com.offlineconnect.hub.viewmodel.acceptIncomingCall
import com.offlineconnect.hub.viewmodel.endActiveCall
import com.offlineconnect.hub.viewmodel.flipCallCamera
import com.offlineconnect.hub.viewmodel.flipGroupCallCamera
import com.offlineconnect.hub.viewmodel.joinGroupCall
import com.offlineconnect.hub.viewmodel.leaveGroupCall
import com.offlineconnect.hub.viewmodel.sendLocalCallVideoFrame
import com.offlineconnect.hub.viewmodel.setGroupCallMinimized
import com.offlineconnect.hub.viewmodel.startDirectCall
import com.offlineconnect.hub.viewmodel.toggleCallCamera
import com.offlineconnect.hub.viewmodel.toggleCallMute
import com.offlineconnect.hub.viewmodel.toggleCallSpeaker
import com.offlineconnect.hub.viewmodel.toggleGroupCallMute
import com.offlineconnect.hub.viewmodel.toggleGroupCallVideo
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
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CallsAndMediaOptimizationTest {

    private lateinit var app: Application
    private lateinit var vm: MainViewModel
    private val emitted = mutableListOf<Pair<String, JSONObject>>()

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        emitted.clear()
        vm = MainViewModel(app)
        vm.ws.testOutboxListener = { event, data ->
            emitted.add(event to data)
        }
    }

    @After
    fun tearDown() {
        vm.callAudioEngine.stopAll(app)
        vm.walkieAudioEngine.stopAll(app)
        vm.cctvAudioEngine.stopAll(app)
    }

    @Test
    fun yuv420ToNv21HandlesPaddedStridesAndSemiPlanarChromaWithoutOverflow() {
        val width = 160
        val height = 120
        val yRowStride = 192 // Padded > width
        val uvRowStride = 192
        val uvPixelStride = 2 // Semi-planar NV12/NV21 stride

        val yBytes = ByteArray(yRowStride * height) { i -> (i % 251).toByte() }
        val uBytes = ByteArray(uvRowStride * (height / 2)) { 0x33.toByte() }
        val vBytes = ByteArray(uvRowStride * (height / 2)) { 0x77.toByte() }

        val nv21 = CameraFrameEncoder.yuv420ToNv21(
            width = width,
            height = height,
            yPlane = ByteBuffer.wrap(yBytes),
            uPlane = ByteBuffer.wrap(uBytes),
            vPlane = ByteBuffer.wrap(vBytes),
            yRowStride = yRowStride,
            uvRowStride = uvRowStride,
            uvPixelStride = uvPixelStride
        )

        assertEquals(width * height * 3 / 2, nv21.size)
        // Row 1 of Y must start at index width and match yBytes[yRowStride]
        assertEquals(yBytes[yRowStride], nv21[width])
        // Chroma starts at width * height in V-U order
        val chromaStart = width * height
        assertEquals(0x77.toByte(), nv21[chromaStart])
        assertEquals(0x33.toByte(), nv21[chromaStart + 1])
    }

    @Test
    fun duplexPcmAudioEngineHandlesQueueingMuteAndStopWithoutBlocking() {
        val engine = DuplexPcmAudioEngine()
        assertFalse(engine.muted)
        engine.muted = true
        assertTrue(engine.muted)

        val pcmSample = ByteArray(1280) { 0x11 }
        val b64 = Base64.encodeToString(pcmSample, Base64.NO_WRAP)
        repeat(30) {
            engine.playPcmBase64(b64, speakerOn = true, context = app)
        }
        engine.playPcmBase64("!!!invalid_base64!!!", speakerOn = false, context = app)
        engine.updateSpeakerphone(app, false)
        engine.stopAll(app)
        assertTrue(true)
    }

    @Test
    fun oneToOneCallInviteBusyRejectAcceptMediaControlsAndFrameThrottling() = runBlocking {
        val peer = Peer(
            id = "peer-aria",
            name = "Aria Chen",
            shortName = "Aria",
            initials = "AC",
            accentColor = "#2481CC",
            online = true
        )

        vm.startDirectCall(peer, "video")
        assertNotNull(vm.ui.value.activeCall)
        assertEquals("ringing-out", vm.ui.value.activeCall?.status)
        assertEquals("video", vm.ui.value.activeCall?.mode)
        assertFalse(vm.ui.value.activeCall!!.isCameraOff)
        assertTrue(emitted.any { it.first == "webrtc:call_invite" && it.second.optString("targetPeerId") == "peer-aria" })

        // Incoming invite while already on a call must auto-reject as "busy"
        vm.ws.injectTestEvent(
            "webrtc:call_invite",
            JSONObject()
                .put("fromPeerId", "peer-other")
                .put("fromPeerName", "Marcus")
                .put("mode", "audio")
        )
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertNull(vm.ui.value.incomingCall)
        assertTrue(emitted.any {
            it.first == "webrtc:call_reject" &&
                it.second.optString("targetPeerId") == "peer-other" &&
                it.second.optString("reason") == "busy"
        })

        // Accept from remote peer transitions status -> connected
        vm.ws.injectTestEvent("webrtc:call_accept", JSONObject().put("fromPeerId", "peer-aria"))
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertEquals("connected", vm.ui.value.activeCall?.status)
        assertNotNull(vm.ui.value.activeCall?.startedAtMs)

        // Mute / Camera / Flip / Speaker toggles
        vm.toggleCallMute()
        assertTrue(vm.ui.value.activeCall!!.isMuted)
        vm.toggleCallCamera()
        assertTrue(vm.ui.value.activeCall!!.isCameraOff)
        vm.toggleCallCamera()
        assertFalse(vm.ui.value.activeCall!!.isCameraOff)
        vm.flipCallCamera()
        assertEquals("back", vm.ui.value.activeCall!!.cameraFacing)
        vm.toggleCallSpeaker()
        assertFalse(vm.ui.value.activeCall!!.isSpeakerOn)

        // Local video frame throttling (110ms window prevents WebSocket flooding)
        val beforeFrames = emitted.count { it.first == "webrtc:video_frame" }
        vm.sendLocalCallVideoFrame("FRAME_1")
        vm.sendLocalCallVideoFrame("FRAME_2_DROPPED_BY_THROTTLE")
        val afterFrames = emitted.count { it.first == "webrtc:video_frame" }
        assertEquals(beforeFrames + 1, afterFrames)

        // Remote video frame decoding offloaded to background dispatcher updates remoteCallBitmap
        val tinyBmp = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888)
        val jpegOut = ByteArrayOutputStream()
        tinyBmp.compress(Bitmap.CompressFormat.JPEG, 80, jpegOut)
        val jpegB64 = Base64.encodeToString(jpegOut.toByteArray(), Base64.NO_WRAP)

        vm.ws.injectTestEvent(
            "webrtc:video_frame",
            JSONObject().put("fromPeerId", "peer-aria").put("frameBase64", jpegB64)
        )
        repeat(4) {
            Shadows.shadowOf(Looper.getMainLooper()).idle()
            delay(40)
        }
        assertNotNull(vm.ui.value.remoteCallBitmap)

        // End call cleans state & emits webrtc:call_end
        vm.endActiveCall()
        assertNull(vm.ui.value.activeCall)
        assertNull(vm.ui.value.remoteCallBitmap)
        assertTrue(emitted.any { it.first == "webrtc:call_end" && it.second.optString("targetPeerId") == "peer-aria" })
    }

    @Test
    fun groupCallJoinMinimizeMediaToggleAndLeave() = runBlocking {
        val roomsPayload = JSONObject().put(
            "rooms",
            JSONArray().put(
                JSONObject()
                    .put("groupId", "group-broadcast")
                    .put("groupName", "Hangout")
                    .put("startedByPeerId", "peer-1")
                    .put("startedByName", "Aria")
                    .put("participants", JSONArray())
            )
        )
        vm.ws.injectTestEvent("gcall:rooms_sync", roomsPayload)
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        assertTrue(vm.ui.value.groupCallRooms.containsKey("group-broadcast"))

        vm.joinGroupCall("group-broadcast", "Hangout")
        assertEquals("group-broadcast", vm.ui.value.activeGroupCallId)
        assertTrue(emitted.any { it.first == "gcall:join" && it.second.optString("groupId") == "group-broadcast" })

        vm.toggleGroupCallMute()
        assertTrue(vm.ui.value.groupCallMuted)
        vm.toggleGroupCallVideo()
        assertFalse(vm.ui.value.groupCallVideoEnabled)
        vm.flipGroupCallCamera()
        assertEquals("back", vm.ui.value.groupCallCameraFacing)
        vm.setGroupCallMinimized(true)
        assertTrue(vm.ui.value.groupCallMinimized)

        vm.leaveGroupCall()
        assertNull(vm.ui.value.activeGroupCallId)
        assertFalse(vm.ui.value.groupCallMinimized)
        assertTrue(emitted.any { it.first == "gcall:leave" && it.second.optString("groupId") == "group-broadcast" })
    }
}
