package com.offlineconnect.hub.engines

import android.graphics.Matrix
import com.offlineconnect.hub.model.VideoWallConfig
import com.offlineconnect.hub.model.VideoWallPlaybackState
import kotlin.math.abs
import kotlin.math.max

data class VideoWallTileSlice(
    val tileIndex: Int,
    val col: Int,
    val row: Int,
    val cols: Int,
    val rows: Int,
    val normX: Float,
    val normY: Float,
    val normW: Float,
    val normH: Float
)

object VideoWallEngine {
    val GRID_PRESETS: List<Pair<Int, Int>> = listOf(
        2 to 1, // 2 screens horizontal
        1 to 2, // 2 screens stacked
        2 to 2, // 4 screens grid
        3 to 2, // 6 screens grid
        2 to 3, // 6 screens vertical
        4 to 2, // 8 screens grid
        2 to 4  // 8 screens vertical
    )

    fun suggestGridForCount(deviceCount: Int): Pair<Int, Int> = when {
        deviceCount <= 2 -> 2 to 1
        deviceCount <= 4 -> 2 to 2
        deviceCount <= 6 -> 3 to 2
        else -> 4 to 2
    }

    /**
     * Computes the exact normalized [0..1] slice of the composite video assigned to [tileIndex].
     * Bezel gap inserts physical spacing between adjacent screens so motion across bezels feels natural.
     */
    fun computeTileSlice(
        tileIndex: Int,
        cols: Int,
        rows: Int,
        bezelPercent: Double = 2.0
    ): VideoWallTileSlice {
        val safeCols = cols.coerceIn(1, 4)
        val safeRows = rows.coerceIn(1, 4)
        val totalTiles = safeCols * safeRows
        val safeIdx = tileIndex.coerceIn(0, totalTiles - 1)
        val col = safeIdx % safeCols
        val row = safeIdx / safeCols

        val gapFrac = (bezelPercent.coerceIn(0.0, 8.0) / 100.0).toFloat()
        val gapW = if (safeCols > 1) gapFrac / safeCols else 0f
        val gapH = if (safeRows > 1) gapFrac / safeRows else 0f

        val totalGapW = gapW * (safeCols - 1)
        val totalGapH = gapH * (safeRows - 1)

        val tileW = ((1f - totalGapW) / safeCols).coerceAtLeast(0.05f)
        val tileH = ((1f - totalGapH) / safeRows).coerceAtLeast(0.05f)

        val normX = (col * (tileW + gapW)).coerceIn(0f, 1f - tileW)
        val normY = (row * (tileH + gapH)).coerceIn(0f, 1f - tileH)

        return VideoWallTileSlice(
            tileIndex = safeIdx,
            col = col,
            row = row,
            cols = safeCols,
            rows = safeRows,
            normX = normX,
            normY = normY,
            normW = tileW,
            normH = tileH
        )
    }

    /**
     * Computes a TextureView transform Matrix that stretches & crops the full hardware-decoded video
     * so only the normalized [slice] region fills [viewWidth] x [viewHeight] without aspect distortion.
     */
    fun computeMatrixForTextureView(
        viewWidth: Float,
        viewHeight: Float,
        videoWidth: Float,
        videoHeight: Float,
        slice: VideoWallTileSlice
    ): Matrix {
        val matrix = Matrix()
        if (viewWidth <= 1f || viewHeight <= 1f || slice.normW <= 0f || slice.normH <= 0f) {
            return matrix
        }
        val safeVideoW = if (videoWidth > 1f) videoWidth else viewWidth
        val safeVideoH = if (videoHeight > 1f) videoHeight else viewHeight

        // Full virtual wall size relative to this phone's screen
        val wallDisplayW = viewWidth / slice.normW
        val wallDisplayH = viewHeight / slice.normH

        // Scale video uniformly (center-crop / aspect-fill) to cover the whole virtual wall
        val scaleToFillWall = max(wallDisplayW / safeVideoW, wallDisplayH / safeVideoH)
        val scaledVideoW = safeVideoW * scaleToFillWall
        val scaledVideoH = safeVideoH * scaleToFillWall

        // Center the cropped video over the virtual wall canvas
        val cropOffsetX = (wallDisplayW - scaledVideoW) * 0.5f
        val cropOffsetY = (wallDisplayH - scaledVideoH) * 0.5f

        // Translate so this tile's slice origin sits at (0, 0) in TextureView coordinates
        val tileOriginX = slice.normX * wallDisplayW
        val tileOriginY = slice.normY * wallDisplayH

        val sx = scaledVideoW / viewWidth
        val sy = scaledVideoH / viewHeight
        val tx = cropOffsetX - tileOriginX
        val ty = cropOffsetY - tileOriginY

        matrix.setScale(sx, sy)
        matrix.postTranslate(tx, ty)
        return matrix
    }

    /**
     * Tight synchronization thresholds specifically tuned for edge-to-edge multi-screen video walls.
     */
    fun computeTightDriftAction(
        actualSec: Double,
        expectedSec: Double,
        baseRate: Double
    ): Pair<ClockSyncMath.DriftAction, Double> {
        val drift = actualSec - expectedSec
        val absDrift = abs(drift)
        return when {
            absDrift > 0.15 -> ClockSyncMath.DriftAction.HARD_SEEK to expectedSec
            absDrift > 0.025 -> {
                val nudge = if (drift > 0) (baseRate - 0.05).coerceAtLeast(0.90) else (baseRate + 0.05).coerceAtMost(1.10)
                ClockSyncMath.DriftAction.RATE_NUDGE to nudge
            }
            else -> ClockSyncMath.DriftAction.NONE to baseRate
        }
    }

    /**
     * Pre-caching eliminates Wi-Fi hotspot contention across 4-8 concurrent players.
     */
    fun shouldUsePreCache(config: VideoWallConfig, activeTileCount: Int): Boolean = when (config.deliveryMode) {
        "precache" -> true
        "live" -> false
        else -> activeTileCount >= 4
    }

    /**
     * Single-source audio routing prevents multi-device echo across adjacent phones.
     */
    fun shouldTilePlayAudio(
        config: VideoWallConfig,
        myTileIndex: Int?,
        isHost: Boolean
    ): Boolean = when (config.audioMode) {
        "muted" -> false
        "all" -> true
        "tile" -> myTileIndex != null && myTileIndex == config.audioTileIndex
        else -> isHost // "host" default
    }

    fun resolveTileIndexForDevice(config: VideoWallConfig, deviceId: String): Int? {
        val totalSlots = (config.cols.coerceIn(1, 4) * config.rows.coerceIn(1, 4))
        return config.assignments.entries
            .firstOrNull { (idx, devId) -> devId == deviceId && idx in 0 until totalSlots }
            ?.key
    }
}

fun VideoWallPlaybackState.expectedPositionSec(serverNowMs: Long): Double =
    ClockSyncMath.getExpectedPlaybackTimeSec(playing, startAtServerMs, offsetSec, playbackRate, serverNowMs)
