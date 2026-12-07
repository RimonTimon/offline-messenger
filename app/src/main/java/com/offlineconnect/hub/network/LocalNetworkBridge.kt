package com.offlineconnect.hub.network

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.offlineconnect.hub.HostForegroundService
import com.offlineconnect.hub.LocalWifiNetworkManager
import com.offlineconnect.hub.StaticAssetHttpServer
import com.offlineconnect.hub.model.NetworkInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.roundToInt

data class HostServerStatus(
    val running: Boolean = false,
    val tlsEnabled: Boolean = false,
    val httpFallbackActive: Boolean = false,
    val ip: String = "192.168.43.1",
    val activePort: Int = 8443,
    val activeWsPort: Int = 8443,
    val localWsUrl: String = "ws://127.0.0.1:8081",
    val localHttpUrl: String = "http://127.0.0.1:8080",
    val shareUrl: String = "https://192.168.43.1:8443",
    val httpUrl: String = "http://192.168.43.1:8080",
    val allIps: List<String> = listOf("192.168.43.1"),
    val error: String? = null
)

data class TunnelSessionInfo(
    val connected: Boolean,
    val localWsUrl: String = "",
    val localHttpUrl: String = "",
    val localMediaHttpUrl: String = "",
    val hostIp: String = "",
    val hostPort: Int = 0,
    val error: String? = null
)

data class PickedFileMeta(
    val uri: Uri,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long
)

class LocalNetworkBridge(private val context: Context) {
    private val appContext = context.applicationContext

    fun detectRoleHint(): LocalWifiNetworkManager.NetworkRoleHint =
        LocalWifiNetworkManager.detectNetworkRoleHint(appContext)

    fun bindToWifi(): LocalWifiNetworkManager.WifiBindResult =
        LocalWifiNetworkManager.bindProcessToWifi(appContext)

    suspend fun startHostServer(): HostServerStatus = withContext(Dispatchers.IO) {
        val result = HostForegroundService.startEmbeddedServersSync(appContext)
        runCatching {
            val intent = Intent(appContext, HostForegroundService::class.java).apply {
                action = HostForegroundService.ACTION_START
            }
            ContextCompat.startForegroundService(appContext, intent)
        }
        val info = HostForegroundService.detectHotspotIp()
        val scheme = if (result.tlsEnabled) "https" else "http"
        val shareUrl = "$scheme://${info.ip}:${result.activePort}"
        val httpUrl = "http://${info.ip}:${HostForegroundService.HTTP_FALLBACK_PORT}"
        val localHttp = if (result.tlsEnabled) {
            "http://127.0.0.1:${HostForegroundService.INTERNAL_HTTP_PORT}"
        } else {
            "http://127.0.0.1:${HostForegroundService.HTTP_FALLBACK_PORT}"
        }
        HostServerStatus(
            running = result.running,
            tlsEnabled = result.tlsEnabled,
            httpFallbackActive = result.httpFallbackActive,
            ip = info.ip,
            activePort = result.activePort,
            activeWsPort = result.activeWsPort,
            localWsUrl = "ws://127.0.0.1:${HostForegroundService.WS_FALLBACK_PORT}",
            localHttpUrl = localHttp,
            shareUrl = shareUrl,
            httpUrl = httpUrl,
            allIps = info.allIps,
            error = result.error
        )
    }

    fun stopHostServer() {
        runCatching {
            val intent = Intent(appContext, HostForegroundService::class.java).apply {
                action = HostForegroundService.ACTION_STOP
            }
            appContext.startService(intent)
        }
        HostForegroundService.stopEmbeddedServersSync()
    }

    fun refreshHostNetworkInfo(): NetworkInfo {
        val info = HostForegroundService.detectHotspotIp()
        if (HostForegroundService.isServerRunning()) {
            HostForegroundService.broadcastHostInfo(info)
        }
        val tls = HostForegroundService.isTlsActive()
        val port = HostForegroundService.getActiveHttpPort()
        val wsPort = HostForegroundService.getActiveWsPort()
        val scheme = if (tls) "https" else "http"
        val wsScheme = if (tls) "wss" else "ws"
        val url = "$scheme://${info.ip}:$port"
        val wsUrl = if (tls) "wss://${info.ip}:$port/ws" else "$wsScheme://${info.ip}:$wsPort"
        return NetworkInfo(
            ip = info.ip,
            hostIp = info.ip,
            port = port,
            wsPort = wsPort,
            url = url,
            httpsUrl = "https://${info.ip}:${HostForegroundService.HTTPS_PORT}",
            httpUrl = "http://${info.ip}:${HostForegroundService.HTTP_FALLBACK_PORT}",
            wsUrl = wsUrl,
            interfaceName = info.interfaceName,
            tlsEnabled = tls,
            certFingerprint = if (tls) "Local TLS (PKCS12)" else "Plain HTTP Fallback",
            allIps = info.allIps
        )
    }

    suspend fun connectUserTunnel(rawUrl: String): TunnelSessionInfo = withContext(Dispatchers.IO) {
        val normalized = normalizeTargetUrl(rawUrl)
        val parsedUri = runCatching { java.net.URI(normalized) }.getOrNull()
        val host = parsedUri?.host ?: normalized.substringAfter("://").substringBefore(":").substringBefore("/")
        val proto = parsedUri?.scheme ?: "http"
        val port = parsedUri?.port?.takeIf { it > 0 } ?: if (proto.equals("https", true)) 8443 else 8080
        val res = LocalWifiNetworkManager.startClientTunnel(appContext, host, port, proto)
        TunnelSessionInfo(
            connected = res.connected,
            localWsUrl = res.localWsUrl ?: "",
            localHttpUrl = res.localHttpUrl ?: "",
            localMediaHttpUrl = res.localMediaHttpUrl ?: res.localHttpUrl ?: "",
            hostIp = res.hostIp ?: "",
            hostPort = res.hostPort,
            error = res.error
        )
    }

    fun stopUserTunnel() {
        LocalWifiNetworkManager.stopClientTunnel()
    }

    fun resetAllNetwork() {
        LocalWifiNetworkManager.stopClientTunnel()
        LocalWifiNetworkManager.clearWifiBinding(appContext)
    }

    fun setWatchPartyVideo(videoId: String, uri: Uri, mimeType: String, sizeBytes: Long) {
        StaticAssetHttpServer.setWatchPartyVideo(videoId, uri, mimeType, sizeBytes)
    }

    fun clearWatchPartyVideo() {
        StaticAssetHttpServer.clearWatchPartyVideo()
    }

    fun setVideoWallVideo(videoId: String, uri: Uri, mimeType: String, sizeBytes: Long) {
        StaticAssetHttpServer.setVideoWallVideo(videoId, uri, mimeType, sizeBytes)
    }

    fun clearVideoWallVideo() {
        StaticAssetHttpServer.clearVideoWallVideo()
    }

    fun registerHostedFile(transferId: String, uri: Uri, name: String, mimeType: String, sizeBytes: Long) {
        StaticAssetHttpServer.registerHostedFile(transferId, uri, null, name, mimeType, sizeBytes)
    }

    fun normalizeTargetUrl(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed
        if (trimmed.contains(":")) return "http://$trimmed"
        return "http://$trimmed:8080"
    }

    fun generateQrBitmap(content: String, sizePx: Int = 512): Bitmap? {
        return runCatching {
            val hints = mapOf(
                EncodeHintType.MARGIN to 1,
                EncodeHintType.CHARACTER_SET to "UTF-8"
            )
            val bitMatrix = QRCodeWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
            val bmp = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.RGB_565)
            for (x in 0 until sizePx) {
                for (y in 0 until sizePx) {
                    bmp.setPixel(x, y, if (bitMatrix.get(x, y)) Color.BLACK else Color.WHITE)
                }
            }
            bmp
        }.getOrNull()
    }

    fun setTorchEnabled(enabled: Boolean): Boolean {
        return runCatching {
            val cm = appContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return false
            for (id in cm.cameraIdList) {
                val chars = cm.getCameraCharacteristics(id)
                val hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
                val facing = chars.get(CameraCharacteristics.LENS_FACING)
                if (hasFlash && facing == CameraCharacteristics.LENS_FACING_BACK) {
                    cm.setTorchMode(id, enabled)
                    return true
                }
            }
            false
        }.getOrDefault(false)
    }

    fun setMediaVolume(normalized: Float): Boolean {
        return runCatching {
            val am = appContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
            val target = (normalized.coerceIn(0f, 1f) * max).roundToInt().coerceIn(0, max)
            am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
            true
        }.getOrDefault(false)
    }

    fun triggerHaptic(heavy: Boolean = false) {
        runCatching {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = appContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                appContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vibrator?.vibrate(
                VibrationEffect.createOneShot(if (heavy) 32L else 14L, VibrationEffect.DEFAULT_AMPLITUDE)
            )
        }
    }

    fun copyToClipboard(label: String, text: String) {
        runCatching {
            val cm = appContext.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText(label, text))
        }
    }

    fun readPickedFileMeta(uri: Uri): PickedFileMeta {
        val resolver = appContext.contentResolver
        var name = "file_${System.currentTimeMillis()}"
        var sizeBytes = 0L
        resolver.query(uri, null, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0) cursor.getString(nameIdx)?.let { if (it.isNotBlank()) name = it }
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) sizeBytes = cursor.getLong(sizeIdx)
            }
        }
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        return PickedFileMeta(uri, name, mime, sizeBytes)
    }

    suspend fun compressImageUriToDataUrl(uri: Uri, maxDim: Int = 1280, quality: Int = 78): String? =
        withContext(Dispatchers.IO) {
            runCatching {
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                appContext.contentResolver.openInputStream(uri)?.use { input ->
                    BitmapFactory.decodeStream(input, null, opts)
                } ?: return@runCatching null
                var sample = 1
                while (opts.outWidth / sample > maxDim * 2 || opts.outHeight / sample > maxDim * 2) {
                    sample *= 2
                }
                val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
                val bmp = appContext.contentResolver.openInputStream(uri)?.use { input ->
                    BitmapFactory.decodeStream(input, null, decodeOpts)
                } ?: return@runCatching null
                val scale = minOf(1f, maxDim.toFloat() / maxOf(bmp.width, bmp.height).toFloat())
                val targetW = (bmp.width * scale).roundToInt().coerceAtLeast(1)
                val targetH = (bmp.height * scale).roundToInt().coerceAtLeast(1)
                val scaled = if (scale < 0.99f) {
                    Bitmap.createScaledBitmap(bmp, targetW, targetH, true).also {
                        if (it !== bmp) bmp.recycle()
                    }
                } else bmp
                val out = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
                if (scaled !== bmp) scaled.recycle()
                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                "data:image/jpeg;base64,$b64"
            }.getOrNull()
        }

    suspend fun saveFileToConfiguredDownloads(
        filename: String,
        mimeType: String,
        sourceBytes: ByteArray? = null,
        sourceFile: File? = null,
        downloadUrl: String? = null,
        treeUriString: String? = null
    ): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            val copyBufferSize = 524288
            val openStream: () -> InputStream? = {
                when {
                    sourceBytes != null -> sourceBytes.inputStream()
                    sourceFile != null && sourceFile.exists() -> sourceFile.inputStream()
                    !downloadUrl.isNullOrBlank() -> {
                        val conn = URL(downloadUrl).openConnection() as HttpURLConnection
                        conn.connectTimeout = 8000
                        conn.readTimeout = 60000
                        conn.inputStream
                    }
                    else -> null
                }
            }

            if (!treeUriString.isNullOrBlank()) {
                val treeUri = Uri.parse(treeUriString)
                val docId = DocumentsContract.getTreeDocumentId(treeUri)
                val parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                val createdUri = DocumentsContract.createDocument(
                    appContext.contentResolver,
                    parentUri,
                    mimeType.ifBlank { "application/octet-stream" },
                    filename
                )
                if (createdUri != null) {
                    appContext.contentResolver.openOutputStream(createdUri)?.use { out ->
                        openStream()?.use { inp -> inp.copyTo(out, copyBufferSize) } ?: return@withContext false
                    }
                    return@withContext true
                }
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, filename)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
                    put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Letter")
                    put(MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = appContext.contentResolver
                val destUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: return@withContext false
                resolver.openOutputStream(destUri)?.use { out ->
                    openStream()?.use { inp -> inp.copyTo(out, copyBufferSize) } ?: return@withContext false
                }
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(destUri, values, null, null)
                true
            } else {
                val dir = File(appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Letter")
                dir.mkdirs()
                val dest = File(dir, filename)
                FileOutputStream(dest).use { out ->
                    openStream()?.use { inp -> inp.copyTo(out, copyBufferSize) } ?: return@withContext false
                }
                true
            }
        }.getOrDefault(false)
    }
}
