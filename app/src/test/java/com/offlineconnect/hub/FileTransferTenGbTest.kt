package com.offlineconnect.hub

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import com.offlineconnect.hub.engines.ChunkedFileTransferEngine
import com.offlineconnect.hub.model.FileTransfer
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.util.Base64
import java.util.zip.CRC32

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class FileTransferTenGbTest {

    private lateinit var context: Context
    private lateinit var engine: ChunkedFileTransferEngine
    private val tempFiles = mutableListOf<File>()
    private var server: StaticAssetHttpServer? = null

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        engine = ChunkedFileTransferEngine(context)
    }

    @After
    fun tearDown() {
        runCatching { server?.stop() }
        tempFiles.forEach { runCatching { it.delete() } }
        File(context.cacheDir, "received_files").deleteRecursively()
        File(context.cacheDir, "uploads").deleteRecursively()
    }

    @Test
    fun tenGigabyteOffsetAndChunkMathDoesNotOverflowInt() {
        val tenGiB = 10L * 1024L * 1024L * 1024L // 10,737,418,240 bytes
        val totalChunks = ChunkedFileTransferEngine.computeTotalChunks(tenGiB)
        assertEquals(40_960, totalChunks)

        // Chunk 8192 is 2 GiB (exactly Int.MAX_VALUE + 1)
        val offsetAt2GiB = ChunkedFileTransferEngine.computeChunkOffsetBytes(8_192)
        assertEquals(2_147_483_648L, offsetAt2GiB)
        assertTrue(offsetAt2GiB > Int.MAX_VALUE.toLong())

        // Final chunk of a 10 GiB transfer lands at 10 GiB - 256 KB
        val finalOffset = ChunkedFileTransferEngine.computeChunkOffsetBytes(totalChunks - 1)
        assertEquals(10_737_156_096L, finalOffset)
        assertEquals(tenGiB, finalOffset + ChunkedFileTransferEngine.CHUNK_SIZE)
    }

    @Test
    fun sparseTenGigabyteChunkAssemblyAndBitSetVerification() {
        val tenGiB = 10L * 1024L * 1024L * 1024L
        val totalChunks = ChunkedFileTransferEngine.computeTotalChunks(tenGiB)
        val transferId = "ft-10gb-sparse"

        val meta = FileTransfer(
            id = transferId,
            name = "backup_10gb.tar",
            mimeType = "application/x-tar",
            sizeBytes = tenGiB,
            sizeMB = tenGiB / (1024.0 * 1024.0),
            totalChunks = totalChunks,
            category = "archive",
            relayMode = "chunked"
        )
        engine.prepareIncoming(meta)

        val expectedDest = File(File(context.cacheDir, "received_files"), "${transferId}_backup_10gb.tar")
        tempFiles.add(expectedDest)

        // Write a chunk at 9.5 GiB (beyond 32-bit Int range) + last chunk at 10 GiB - 256 KB
        val samplePayload = ByteArray(1024) { idx -> ((idx * 31) and 0xFF).toByte() }
        val tailPayload = ByteArray(ChunkedFileTransferEngine.CHUNK_SIZE) { idx -> ((idx xor 0x5A) and 0xFF).toByte() }
        val b64Sample = Base64.getEncoder().encodeToString(samplePayload)
        val b64Tail = Base64.getEncoder().encodeToString(tailPayload)

        val nineAndHalfGbIdx = 38_912 // 38912 * 262144 = 10,200,547,328 bytes (9.5 GiB)
        val res1 = engine.writeIncomingChunk(transferId, nineAndHalfGbIdx, b64Sample, tenGiB)
        assertNotNull(res1)
        assertEquals(1, res1!!.receivedChunks)
        assertNull(res1.completedFile)

        // Duplicate chunk index should not increment receivedChunks twice (BitSet idempotency)
        val resDup = engine.writeIncomingChunk(transferId, nineAndHalfGbIdx, b64Sample, tenGiB)
        assertNotNull(resDup)
        assertEquals(1, resDup!!.receivedChunks)

        // Write final chunk reaching exact 10 GiB boundary
        val resFinal = engine.writeIncomingChunk(transferId, totalChunks - 1, b64Tail, tenGiB)
        assertNotNull(resFinal)
        assertEquals(2, resFinal!!.receivedChunks)

        // Verify sparse file length is literally 10 GiB and bytes at 9.5 GiB & 10 GiB-256KB match bit-for-bit
        assertTrue(expectedDest.exists())
        assertEquals(tenGiB, expectedDest.length())
        RandomAccessFile(expectedDest, "r").use { raf ->
            val readSample = ByteArray(samplePayload.size)
            raf.seek(ChunkedFileTransferEngine.computeChunkOffsetBytes(nineAndHalfGbIdx))
            raf.readFully(readSample)
            assertArrayEquals(samplePayload, readSample)

            val readTail = ByteArray(tailPayload.size)
            raf.seek(tenGiB - ChunkedFileTransferEngine.CHUNK_SIZE)
            raf.readFully(readTail)
            assertArrayEquals(tailPayload, readTail)
        }
    }

    @Test
    fun loopbackHttpUploadDownloadAndRangeResumeHighThroughput() = runBlocking {
        val port = ServerSocket(0).use { it.localPort }
        val srv = StaticAssetHttpServer(context, "127.0.0.1", port, false)
        srv.start()
        server = srv
        val baseUrl = "http://127.0.0.1:$port"

        // Generate 24 MB source binary with deterministic pattern and compute CRC32
        val totalBytes = 24L * 1024L * 1024L
        val srcFile = File(context.cacheDir, "source_24mb.bin").also { tempFiles.add(it) }
        val srcCrc = CRC32()
        val pattern = ByteArray(262_144) { i -> ((i * 17 + 5) and 0xFF).toByte() }
        FileOutputStream(srcFile).use { fos ->
            var written = 0L
            while (written < totalBytes) {
                val n = minOf(pattern.size.toLong(), totalBytes - written).toInt()
                fos.write(pattern, 0, n)
                srcCrc.update(pattern, 0, n)
                written += n
            }
        }

        val transferId = "ft-http-24mb"
        var lastUploadedBytes = 0L
        var peakSpeedMBps = 0.0
        val downloadPath = engine.uploadToHostedHttp(
            localHttpBaseUrl = baseUrl,
            uri = Uri.fromFile(srcFile),
            fileName = "dataset_24mb.bin",
            mimeType = "application/octet-stream",
            transferId = transferId,
            sizeBytes = totalBytes,
            onProgress = { sent, speed ->
                lastUploadedBytes = sent
                if (speed > peakSpeedMBps) peakSpeedMBps = speed
            }
        )

        assertEquals("/api/files/download/$transferId", downloadPath)
        assertEquals(totalBytes, lastUploadedBytes)
        assertTrue("Expected fast loopback upload speed, got $peakSpeedMBps MB/s", peakSpeedMBps > 1.0)

        // Probe HEAD for Accept-Ranges support
        val headConn = (URL("$baseUrl$downloadPath").openConnection() as HttpURLConnection).apply {
            requestMethod = "HEAD"
        }
        assertEquals(200, headConn.responseCode)
        assertEquals("bytes", headConn.getHeaderField("Accept-Ranges"))
        assertEquals(totalBytes.toString(), headConn.getHeaderField("Content-Length"))
        headConn.disconnect()

        // Pre-populate first 8 MB locally to verify HTTP 206 Range Resume in downloadFromHostedHttp
        val recvDir = File(context.cacheDir, "received_files").apply { mkdirs() }
        val partialDest = File(recvDir, "${transferId}_dataset_24mb.bin").also { tempFiles.add(it) }
        val partialPrefixBytes = 8L * 1024L * 1024L
        srcFile.inputStream().use { inp ->
            FileOutputStream(partialDest).use { fos ->
                val buf = ByteArray(262_144)
                var left = partialPrefixBytes
                while (left > 0L) {
                    val r = inp.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                    if (r <= 0) break
                    fos.write(buf, 0, r)
                    left -= r
                }
            }
        }
        assertEquals(partialPrefixBytes, partialDest.length())

        var finalDownloaded = 0L
        val completedFile = engine.downloadFromHostedHttp(
            transferId = transferId,
            downloadUrl = "$baseUrl$downloadPath",
            filename = "dataset_24mb.bin",
            totalSizeBytes = totalBytes,
            onProgress = { bytesReceived, _ -> finalDownloaded = bytesReceived }
        )

        assertNotNull(completedFile)
        assertEquals(totalBytes, completedFile!!.length())
        assertEquals(totalBytes, finalDownloaded)

        // Verify bit-for-bit integrity after Range resume
        val dstCrc = CRC32()
        completedFile.inputStream().use { inp ->
            val buf = ByteArray(262_144)
            while (true) {
                val n = inp.read(buf)
                if (n <= 0) break
                dstCrc.update(buf, 0, n)
            }
        }
        assertEquals(srcCrc.value, dstCrc.value)
    }

    @Test
    fun pauseResumeAndCancelTransferControlsWorkCleanly() = runBlocking {
        val srcFile = File(context.cacheDir, "chunk_ctrl_2mb.bin").also { tempFiles.add(it) }
        val totalBytes = 2L * 1024L * 1024L // 8 chunks of 256 KB
        FileOutputStream(srcFile).use { fos ->
            val block = ByteArray(262_144) { 0x42 }
            repeat(8) { fos.write(block) }
        }

        val tid = "ft-ctrl-test"
        var chunksSent = 0
        var completed = false

        val job = launch {
            engine.streamOutgoingChunks(
                transferId = tid,
                uri = Uri.fromFile(srcFile),
                sizeBytes = totalBytes,
                onChunk = { _, _, _, _, _ ->
                    chunksSent++
                    if (chunksSent == 2) engine.pauseOutgoing(tid)
                },
                onCompleted = { completed = true },
                onError = {}
            )
        }

        // Wait briefly while paused after chunk 2
        delay(220)
        assertEquals(2, chunksSent)
        assertTrue(!completed)

        // Resume and wait for completion
        engine.resumeOutgoing(tid)
        job.join()
        assertEquals(8, chunksSent)
        assertTrue(completed)
    }

    @Test
    fun classifyCategoryDetectsAllSupportedFileTypes() {
        assertEquals("archive", ChunkedFileTransferEngine.classifyCategory("backup.zip", "application/zip"))
        assertEquals("video", ChunkedFileTransferEngine.classifyCategory("movie.mp4", "video/mp4"))
        assertEquals("image", ChunkedFileTransferEngine.classifyCategory("photo.jpg", "image/jpeg"))
        assertEquals("map", ChunkedFileTransferEngine.classifyCategory("trail.gpx", "application/xml"))
        assertEquals("firmware", ChunkedFileTransferEngine.classifyCategory("build.apk", "application/vnd.android.package-archive"))
        assertEquals("document", ChunkedFileTransferEngine.classifyCategory("notes.pdf", "application/pdf"))
    }
}
