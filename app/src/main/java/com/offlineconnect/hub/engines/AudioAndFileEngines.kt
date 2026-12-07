package com.offlineconnect.hub.engines

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.annotation.OptIn
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import com.offlineconnect.hub.model.FileTransfer
import com.offlineconnect.hub.model.VoiceNote
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.yield
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.BitSet
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.ceil

class VoiceNoteRecorder(private val context: Context) {
    private var recorder: MediaRecorder? = null
    private var outputFile: File? = null
    private var startedAtMs: Long = 0L
    private val waveformSamples = mutableListOf<Float>()
    private var sampleJob: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    fun startRecording(): Boolean {
        stopSilently()
        val file = File(context.cacheDir, "ptt_${UUID.randomUUID().toString().take(8)}.m4a")
        outputFile = file
        waveformSamples.clear()
        return runCatching {
            val mr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(context)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            mr.setAudioSource(MediaRecorder.AudioSource.MIC)
            mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            mr.setAudioEncodingBitRate(64000)
            mr.setAudioSamplingRate(24000)
            mr.setOutputFile(file.absolutePath)
            mr.prepare()
            mr.start()
            recorder = mr
            startedAtMs = System.currentTimeMillis()
            sampleJob = scope.launch {
                while (isActive) {
                    val amp = runCatching { recorder?.maxAmplitude ?: 0 }.getOrDefault(0)
                    val norm = (amp / 18000f).coerceIn(0.12f, 1f)
                    synchronized(waveformSamples) {
                        if (waveformSamples.size < 48) {
                            waveformSamples.add(norm)
                        } else {
                            waveformSamples.removeAt(0)
                            waveformSamples.add(norm)
                        }
                    }
                    delay(85)
                }
            }
            true
        }.getOrElse {
            Log.w("VoiceRecorder", "Start failed: ${it.message}")
            stopSilently()
            false
        }
    }

    suspend fun stopAndBuildVoiceNote(): VoiceNote? = withContext(Dispatchers.IO) {
        sampleJob?.cancel()
        sampleJob = null
        val file = outputFile ?: return@withContext null
        val elapsedSec = ((System.currentTimeMillis() - startedAtMs) / 1000f).coerceAtLeast(0.6f)
        runCatching {
            recorder?.stop()
        }
        runCatching {
            recorder?.release()
        }
        recorder = null
        if (!file.exists() || file.length() < 256) return@withContext null
        val bytes = file.readBytes()
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        val wave = synchronized(waveformSamples) {
            if (waveformSamples.isEmpty()) List(20) { 0.35f } else waveformSamples.toList()
        }
        VoiceNote(
            id = "vn-${UUID.randomUUID().toString().take(10)}",
            audioBase64 = b64,
            mimeType = "audio/mp4",
            durationSec = elapsedSec,
            waveform = wave,
            localFilePath = file.absolutePath
        )
    }

    fun cancelRecording() {
        stopSilently()
        outputFile?.delete()
        outputFile = null
    }

    private fun stopSilently() {
        sampleJob?.cancel()
        sampleJob = null
        runCatching { recorder?.stop() }
        runCatching { recorder?.release() }
        recorder = null
    }
}

class VoiceNoteAudioPlayer(private val context: Context) {
    private var player: MediaPlayer? = null
    private var playingId: String? = null
    private var progressJob: Job? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    fun toggle(
        voiceNote: VoiceNote,
        onStateChanged: (playingId: String?, progress: Float) -> Unit
    ) {
        if (playingId == voiceNote.id) {
            stop(onStateChanged)
            return
        }
        stop(onStateChanged)
        val file = resolvePlayableFile(voiceNote) ?: return
        runCatching {
            val mp = MediaPlayer().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                setDataSource(file.absolutePath)
                prepare()
                setOnCompletionListener {
                    stop(onStateChanged)
                }
                start()
            }
            player = mp
            playingId = voiceNote.id
            onStateChanged(voiceNote.id, 0f)
            progressJob = scope.launch {
                while (isActive && playingId == voiceNote.id) {
                    val dur = mp.duration.coerceAtLeast(1)
                    val pos = mp.currentPosition.coerceIn(0, dur)
                    onStateChanged(voiceNote.id, pos.toFloat() / dur.toFloat())
                    delay(80)
                }
            }
        }.onFailure {
            Log.w("VoicePlayer", "Playback failed: ${it.message}")
            stop(onStateChanged)
        }
    }

    fun stop(onStateChanged: ((String?, Float) -> Unit)? = null) {
        progressJob?.cancel()
        progressJob = null
        playingId = null
        runCatching { player?.stop() }
        runCatching { player?.release() }
        player = null
        onStateChanged?.invoke(null, 0f)
    }

    private fun resolvePlayableFile(vn: VoiceNote): File? {
        vn.localFilePath?.let { path ->
            val f = File(path)
            if (f.exists() && f.length() > 0) return f
        }
        val b64 = vn.audioBase64?.substringAfter("base64,") ?: return null
        val bytes = runCatching { Base64.decode(b64, Base64.DEFAULT) }.getOrNull() ?: return null
        val ext = if (vn.mimeType.contains("webm")) "webm" else if (vn.mimeType.contains("ogg")) "ogg" else "m4a"
        val out = File(context.cacheDir, "vn_play_${vn.id}.$ext")
        if (!out.exists() || out.length() == 0L) {
            FileOutputStream(out).use { it.write(bytes) }
        }
        return out
    }
}

class DuplexPcmAudioEngine {
    companion object {
        const val SAMPLE_RATE = 16000
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var recordJob: Job? = null
    private var playbackJob: Job? = null
    private var audioRecord: AudioRecord? = null
    private var audioTrack: AudioTrack? = null
    private val playbackQueue = Channel<ByteArray>(capacity = 24, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    @Volatile
    var muted: Boolean = false

    @SuppressLint("MissingPermission")
    fun startCapture(onChunkBase64: (String) -> Unit) {
        stopCapture()
        val minBuf = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(2048)

        val rec = runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                minBuf * 2
            )
        }.getOrNull() ?: return
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            runCatching { rec.release() }
            return
        }
        audioRecord = rec
        rec.startRecording()

        recordJob = scope.launch {
            val buf = ByteArray(1280) // 40ms @ 16kHz 16-bit mono
            while (isActive) {
                val read = rec.read(buf, 0, buf.size)
                if (read > 0 && !muted) {
                    val slice = if (read == buf.size) buf else buf.copyOf(read)
                    onChunkBase64(Base64.encodeToString(slice, Base64.NO_WRAP))
                }
            }
        }
    }

    fun stopCapture() {
        recordJob?.cancel()
        recordJob = null
        runCatching { audioRecord?.stop() }
        runCatching { audioRecord?.release() }
        audioRecord = null
    }

    fun playPcmBase64(base64Chunk: String, speakerOn: Boolean = true, context: Context? = null) {
        val bytes = runCatching { Base64.decode(base64Chunk, Base64.DEFAULT) }.getOrNull() ?: return
        if (bytes.isEmpty()) return
        ensureAudioTrack(speakerOn, context)
        playbackQueue.trySend(bytes)
    }

    private fun ensureAudioTrack(speakerOn: Boolean, context: Context?) {
        if (audioTrack != null) return
        val minBuf = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(2048)

        runCatching {
            context?.let { ctx ->
                val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                am?.mode = AudioManager.MODE_IN_COMMUNICATION
                @Suppress("DEPRECATION")
                am?.isSpeakerphoneOn = speakerOn
            }
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(minBuf * 2)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
            track.play()
            audioTrack = track
            playbackJob?.cancel()
            playbackJob = scope.launch {
                for (pcm in playbackQueue) {
                    if (!isActive) break
                    runCatching { audioTrack?.write(pcm, 0, pcm.size) }
                }
            }
        }
    }

    fun updateSpeakerphone(context: Context, speakerOn: Boolean) {
        runCatching {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            @Suppress("DEPRECATION")
            am?.isSpeakerphoneOn = speakerOn
        }
    }

    fun stopAll(context: Context? = null) {
        stopCapture()
        playbackJob?.cancel()
        playbackJob = null
        while (playbackQueue.tryReceive().isSuccess) { /* drain queued frames */ }
        runCatching { audioTrack?.stop() }
        runCatching { audioTrack?.release() }
        audioTrack = null
        runCatching {
            context?.let {
                val am = it.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                am?.mode = AudioManager.MODE_NORMAL
            }
        }
    }
}

object CameraFrameEncoder {
    fun yuv420ToNv21(
        width: Int,
        height: Int,
        yPlane: java.nio.ByteBuffer,
        uPlane: java.nio.ByteBuffer,
        vPlane: java.nio.ByteBuffer,
        yRowStride: Int,
        uvRowStride: Int,
        uvPixelStride: Int
    ): ByteArray {
        val nv21 = ByteArray(width * height * 3 / 2)
        val yBuf = yPlane.duplicate()
        val uBuf = uPlane.duplicate()
        val vBuf = vPlane.duplicate()

        var pos = 0
        if (yRowStride == width) {
            yBuf.position(0)
            yBuf.get(nv21, 0, width * height)
            pos = width * height
        } else {
            for (row in 0 until height) {
                yBuf.position(row * yRowStride)
                yBuf.get(nv21, pos, width)
                pos += width
            }
        }

        val chromaH = height / 2
        val chromaW = width / 2
        for (row in 0 until chromaH) {
            val rowOffset = row * uvRowStride
            for (col in 0 until chromaW) {
                val idx = rowOffset + col * uvPixelStride
                nv21[pos++] = vBuf.get(idx)
                nv21[pos++] = uBuf.get(idx)
            }
        }
        return nv21
    }

    @OptIn(ExperimentalGetImage::class)
    fun imageProxyToJpegBase64(
        image: ImageProxy,
        maxWidth: Int = 360,
        quality: Int = 55,
        mirrorHorizontal: Boolean = false
    ): String? {
        return runCatching {
            val planes = image.planes
            if (planes.size < 3) return null
            val nv21 = yuv420ToNv21(
                width = image.width,
                height = image.height,
                yPlane = planes[0].buffer,
                uPlane = planes[1].buffer,
                vPlane = planes[2].buffer,
                yRowStride = planes[0].rowStride,
                uvRowStride = planes[1].rowStride,
                uvPixelStride = planes[1].pixelStride
            )

            val yuvImage = YuvImage(nv21, ImageFormat.NV21, image.width, image.height, null)
            val yuvOut = ByteArrayOutputStream()
            yuvImage.compressToJpeg(Rect(0, 0, image.width, image.height), 74, yuvOut)
            val jpegBytes = yuvOut.toByteArray()

            val bmp = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.size) ?: return null
            val matrix = Matrix().apply {
                postRotate(image.imageInfo.rotationDegrees.toFloat())
                if (mirrorHorizontal) postScale(-1f, 1f)
            }
            val rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, matrix, true)
            if (rotated !== bmp) bmp.recycle()

            val scale = minOf(1f, maxWidth.toFloat() / maxOf(rotated.width, rotated.height).toFloat())
            val finalBmp = if (scale < 0.99f) {
                Bitmap.createScaledBitmap(
                    rotated,
                    (rotated.width * scale).toInt().coerceAtLeast(1),
                    (rotated.height * scale).toInt().coerceAtLeast(1),
                    true
                ).also { if (it !== rotated) rotated.recycle() }
            } else rotated

            val out = ByteArrayOutputStream()
            finalBmp.compress(Bitmap.CompressFormat.JPEG, quality, out)
            finalBmp.recycle()
            Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        }.getOrNull()
    }

    fun decodeBase64ToBitmap(base64OrDataUrl: String?): Bitmap? {
        if (base64OrDataUrl.isNullOrBlank()) return null
        val clean = base64OrDataUrl.substringAfter("base64,", base64OrDataUrl)
        val bytes = runCatching { Base64.decode(clean, Base64.DEFAULT) }.getOrNull() ?: return null
        return runCatching { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }.getOrNull()
    }
}

class QrBarcodeAnalyzer(
    private val onQrDetected: (String) -> Unit
) : ImageAnalysis.Analyzer {
    private val scanner = BarcodeScanning.getClient()
    @Volatile
    private var lastHitMs = 0L

    @OptIn(ExperimentalGetImage::class)
    override fun analyze(imageProxy: ImageProxy) {
        val mediaImage = imageProxy.image
        if (mediaImage == null) {
            imageProxy.close()
            return
        }
        val image = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
        scanner.process(image)
            .addOnSuccessListener { barcodes ->
                val raw = barcodes.firstNotNullOfOrNull { it.rawValue }
                if (!raw.isNullOrBlank()) {
                    val now = System.currentTimeMillis()
                    if (now - lastHitMs > 1200) {
                        lastHitMs = now
                        onQrDetected(raw)
                    }
                }
            }
            .addOnCompleteListener {
                imageProxy.close()
            }
    }
}

class ChunkedFileTransferEngine(private val context: Context) {
    companion object {
        const val CHUNK_SIZE = 262144 // 256 KB per chunk (supports 10+ GB cleanly in ~40k chunks)
        const val HTTP_IO_BUFFER_BYTES = 524288 // 512 KB zero-copy-friendly LAN HTTP stream buffer
        const val HTTP_FAST_THRESHOLD_BYTES = 512L * 1024L // >= 512 KB uses raw binary LAN HTTP streaming
        private const val PROGRESS_EMIT_INTERVAL_MS = 100L

        fun classifyCategory(name: String, mimeType: String): String {
            val lower = name.lowercase()
            return when {
                mimeType.startsWith("image/") -> "image"
                mimeType.startsWith("video/") -> "video"
                lower.endsWith(".zip") || lower.endsWith(".rar") || lower.endsWith(".7z") || lower.endsWith(".tar") -> "archive"
                lower.endsWith(".apk") || lower.endsWith(".bin") || lower.endsWith(".img") || lower.endsWith(".hex") -> "firmware"
                lower.endsWith(".gpx") || lower.endsWith(".kml") || lower.endsWith(".mbtiles") -> "map"
                else -> "document"
            }
        }

        fun computeChunkOffsetBytes(chunkIndex: Int, chunkSize: Int = CHUNK_SIZE): Long =
            chunkIndex.toLong() * chunkSize.toLong()

        fun computeTotalChunks(sizeBytes: Long, chunkSize: Int = CHUNK_SIZE): Int =
            ceil(sizeBytes.coerceAtLeast(1L).toDouble() / chunkSize.toDouble()).toInt().coerceAtLeast(1)
    }

    private data class IncomingAssembly(
        val file: File,
        val raf: RandomAccessFile,
        val totalChunks: Int,
        val receivedBits: BitSet = BitSet(totalChunks.coerceAtLeast(1)),
        val receivedCount: AtomicInteger = AtomicInteger(0),
        val startedAtMs: Long = System.currentTimeMillis(),
        @Volatile var lastUiEmitMs: Long = 0L
    )

    private data class OutgoingControl(
        @Volatile var paused: Boolean = false,
        @Volatile var cancelled: Boolean = false
    )

    private val incomingAssemblies = ConcurrentHashMap<String, IncomingAssembly>()
    private val outgoingControls = ConcurrentHashMap<String, OutgoingControl>()

    fun pauseOutgoing(transferId: String) {
        outgoingControls[transferId]?.paused = true
    }

    fun resumeOutgoing(transferId: String) {
        outgoingControls[transferId]?.paused = false
    }

    fun cancelOutgoing(transferId: String) {
        outgoingControls[transferId]?.cancelled = true
    }

    suspend fun uploadToHostedHttp(
        localHttpBaseUrl: String,
        uri: Uri,
        fileName: String,
        mimeType: String,
        transferId: String,
        sizeBytes: Long = 0L,
        onProgress: (suspend (bytesSent: Long, speedMBps: Double) -> Unit)? = null
    ): String? = withContext(Dispatchers.IO) {
        val ctrl = OutgoingControl()
        outgoingControls[transferId] = ctrl
        try {
            val encId = URLEncoder.encode(transferId, "UTF-8")
            val encName = URLEncoder.encode(fileName, "UTF-8")
            val encMime = URLEncoder.encode(mimeType, "UTF-8")
            val url = URL("$localHttpBaseUrl/api/files/upload?transferId=$encId&name=$encName&mime=$encMime&offset=0")
            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 10000
                readTimeout = 120000
                if (sizeBytes > 0L) {
                    setFixedLengthStreamingMode(sizeBytes)
                } else {
                    setChunkedStreamingMode(HTTP_IO_BUFFER_BYTES)
                }
                setRequestProperty("Content-Type", mimeType)
            }
            val startedAt = System.currentTimeMillis()
            var lastEmit = 0L
            var totalSent = 0L
            context.contentResolver.openInputStream(uri)?.use { inp ->
                conn.outputStream.use { out ->
                    val buf = ByteArray(HTTP_IO_BUFFER_BYTES)
                    while (true) {
                        if (ctrl.cancelled) return@withContext null
                        while (ctrl.paused && !ctrl.cancelled) delay(120)
                        if (ctrl.cancelled) return@withContext null
                        val n = inp.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                        totalSent += n
                        val now = System.currentTimeMillis()
                        if (now - lastEmit >= PROGRESS_EMIT_INTERVAL_MS || (sizeBytes > 0L && totalSent >= sizeBytes)) {
                            lastEmit = now
                            val elapsedSec = ((now - startedAt) / 1000.0).coerceAtLeast(0.05)
                            val speed = (totalSent / (1024.0 * 1024.0)) / elapsedSec
                            onProgress?.invoke(totalSent, speed)
                        }
                    }
                    out.flush()
                }
            } ?: return@withContext null

            if (conn.responseCode in 200..299) {
                "/api/files/download/$transferId"
            } else null
        } catch (_: Exception) {
            null
        } finally {
            outgoingControls.remove(transferId)
        }
    }

    suspend fun downloadFromHostedHttp(
        transferId: String,
        downloadUrl: String,
        filename: String,
        totalSizeBytes: Long,
        onProgress: suspend (bytesReceived: Long, speedMBps: Double) -> Unit
    ): File? = withContext(Dispatchers.IO) {
        val ctrl = OutgoingControl()
        outgoingControls[transferId] = ctrl
        val dir = File(context.cacheDir, "received_files").apply { mkdirs() }
        val safeName = filename.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val dest = File(dir, "${transferId}_$safeName")
        val startedAt = System.currentTimeMillis()
        var existingBytes = if (dest.exists()) dest.length() else 0L
        if (totalSizeBytes > 0L && existingBytes >= totalSizeBytes) {
            onProgress(totalSizeBytes, 0.0)
            outgoingControls.remove(transferId)
            return@withContext dest
        }
        try {
            val conn = (URL(downloadUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10000
                readTimeout = 120000
                if (existingBytes > 0L) {
                    setRequestProperty("Range", "bytes=$existingBytes-")
                }
            }
            val code = conn.responseCode
            if (code !in 200..299) return@withContext null
            val append = code == HttpURLConnection.HTTP_PARTIAL && existingBytes > 0L
            if (!append) existingBytes = 0L

            var received = existingBytes
            var lastEmit = 0L
            conn.inputStream.use { inp ->
                FileOutputStream(dest, append).use { fos ->
                    val buf = ByteArray(HTTP_IO_BUFFER_BYTES)
                    while (true) {
                        if (ctrl.cancelled) return@withContext null
                        while (ctrl.paused && !ctrl.cancelled) delay(120)
                        if (ctrl.cancelled) return@withContext null
                        val n = inp.read(buf)
                        if (n <= 0) break
                        fos.write(buf, 0, n)
                        received += n
                        val now = System.currentTimeMillis()
                        if (now - lastEmit >= PROGRESS_EMIT_INTERVAL_MS || (totalSizeBytes > 0L && received >= totalSizeBytes)) {
                            lastEmit = now
                            val elapsedSec = ((now - startedAt) / 1000.0).coerceAtLeast(0.05)
                            val speed = ((received - existingBytes).coerceAtLeast(0L) / (1024.0 * 1024.0)) / elapsedSec
                            onProgress(received, speed)
                        }
                    }
                    fos.flush()
                }
            }
            val finalElapsed = ((System.currentTimeMillis() - startedAt) / 1000.0).coerceAtLeast(0.05)
            val finalSpeed = ((received - existingBytes).coerceAtLeast(0L) / (1024.0 * 1024.0)) / finalElapsed
            onProgress(received, finalSpeed)
            dest
        } catch (_: Exception) {
            null
        } finally {
            outgoingControls.remove(transferId)
        }
    }

    suspend fun streamOutgoingChunks(
        transferId: String,
        uri: Uri,
        sizeBytes: Long,
        onChunk: suspend (chunkIndex: Int, dataBase64: String, transferredMB: Double, speedMBps: Double, emitUi: Boolean) -> Unit,
        onCompleted: suspend () -> Unit,
        onError: suspend (String) -> Unit
    ) = withContext(Dispatchers.IO) {
        val ctrl = OutgoingControl()
        outgoingControls[transferId] = ctrl
        val startedAt = System.currentTimeMillis()
        var lastUiEmitMs = 0L
        var bytesSent = 0L
        var index = 0
        try {
            context.contentResolver.openInputStream(uri)?.use { inp ->
                val buf = ByteArray(CHUNK_SIZE)
                while (true) {
                    if (ctrl.cancelled) return@withContext
                    while (ctrl.paused && !ctrl.cancelled) {
                        delay(120)
                    }
                    if (ctrl.cancelled) return@withContext

                    val read = inp.read(buf)
                    if (read <= 0) break
                    val slice = if (read == buf.size) buf else buf.copyOf(read)
                    val b64 = Base64.encodeToString(slice, Base64.NO_WRAP)
                    bytesSent += read
                    val now = System.currentTimeMillis()
                    val elapsedSec = ((now - startedAt) / 1000.0).coerceAtLeast(0.05)
                    val mbSent = bytesSent / (1024.0 * 1024.0)
                    val speed = mbSent / elapsedSec
                    val isLast = sizeBytes > 0L && bytesSent >= sizeBytes
                    val emitUi = isLast || (now - lastUiEmitMs >= PROGRESS_EMIT_INTERVAL_MS)
                    if (emitUi) lastUiEmitMs = now
                    onChunk(index, b64, mbSent, speed, emitUi)
                    index++
                    if (index % 8 == 0) yield()
                }
            } ?: run {
                onError("Unable to open file")
                return@withContext
            }
            onCompleted()
        } catch (e: Exception) {
            onError(e.message ?: "Transfer failed")
        } finally {
            outgoingControls.remove(transferId)
        }
    }

    fun prepareIncoming(transfer: FileTransfer) {
        if (incomingAssemblies.containsKey(transfer.id)) return
        val dir = File(context.cacheDir, "received_files").apply { mkdirs() }
        val safeName = transfer.name.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val dest = File(dir, "${transfer.id}_$safeName")
        val raf = RandomAccessFile(dest, "rw")
        incomingAssemblies[transfer.id] = IncomingAssembly(
            file = dest,
            raf = raf,
            totalChunks = transfer.totalChunks.coerceAtLeast(1)
        )
    }

    fun writeIncomingChunk(
        transferId: String,
        chunkIndex: Int,
        dataBase64: String,
        totalSizeBytes: Long,
        chunkSize: Int = CHUNK_SIZE
    ): ChunkWriteResult? {
        val assembly = incomingAssemblies[transferId] ?: return null
        val bytes = runCatching { Base64.decode(dataBase64, Base64.DEFAULT) }.getOrNull() ?: return null
        synchronized(assembly) {
            val offset = computeChunkOffsetBytes(chunkIndex, chunkSize)
            assembly.raf.seek(offset)
            assembly.raf.write(bytes)
            val count = if (!assembly.receivedBits.get(chunkIndex)) {
                assembly.receivedBits.set(chunkIndex)
                assembly.receivedCount.incrementAndGet()
            } else {
                assembly.receivedCount.get()
            }
            val done = count >= assembly.totalChunks
            val now = System.currentTimeMillis()
            val shouldEmitUi = done || (now - assembly.lastUiEmitMs >= PROGRESS_EMIT_INTERVAL_MS)
            if (shouldEmitUi) assembly.lastUiEmitMs = now
            val elapsed = ((now - assembly.startedAtMs) / 1000.0).coerceAtLeast(0.05)
            val approxBytes = if (done && totalSizeBytes > 0L) totalSizeBytes else count.toLong() * chunkSize.toLong()
            val speed = (approxBytes / (1024.0 * 1024.0)) / elapsed
            if (done) {
                runCatching { assembly.raf.close() }
                incomingAssemblies.remove(transferId)
                return ChunkWriteResult(count, speed, assembly.file, emitUi = true)
            }
            return ChunkWriteResult(count, speed, null, emitUi = shouldEmitUi)
        }
    }

    fun computeTotalChunks(sizeBytes: Long): Int =
        Companion.computeTotalChunks(sizeBytes, CHUNK_SIZE)
}

data class ChunkWriteResult(
    val receivedChunks: Int,
    val speedMBps: Double,
    val completedFile: File?,
    val emitUi: Boolean
)
