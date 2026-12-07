package com.offlineconnect.hub.engines

import androidx.compose.ui.graphics.Color
import com.offlineconnect.hub.model.LightShowConfig
import com.offlineconnect.hub.model.SyncMusicPlaybackState
import com.offlineconnect.hub.model.WatchPartyPlaybackState
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.roundToInt
import kotlin.math.sin

object ClockSyncMath {
    fun getExpectedPlaybackTimeSec(
        playing: Boolean,
        startAtServerMs: Long,
        offsetSec: Double,
        playbackRate: Double,
        estimatedServerNowMs: Long
    ): Double {
        if (!playing) return offsetSec.coerceAtLeast(0.0)
        val elapsedSec = ((estimatedServerNowMs - startAtServerMs) / 1000.0).coerceAtLeast(0.0)
        return (offsetSec + elapsedSec * playbackRate).coerceAtLeast(0.0)
    }

    enum class DriftAction { NONE, RATE_NUDGE, HARD_SEEK }

    fun computeDriftAction(actualSec: Double, expectedSec: Double, rate: Double): Pair<DriftAction, Double> {
        val drift = actualSec - expectedSec
        val absDrift = abs(drift)
        return when {
            absDrift > 0.35 -> DriftAction.HARD_SEEK to expectedSec
            absDrift > 0.06 -> {
                val nudge = if (drift > 0) (rate - 0.06).coerceAtLeast(0.9) else (rate + 0.06).coerceAtMost(1.1)
                DriftAction.RATE_NUDGE to nudge
            }
            else -> DriftAction.NONE to rate
        }
    }
}

object LightShowEngine {
    fun computeColor(config: LightShowConfig, serverNowMs: Long, waveIndex: Int = 0): Color {
        if (!config.active) return Color.Black
        val speedFactor = config.speed.coerceIn(1, 10) / 5.0
        val elapsedSec = ((serverNowMs - config.startedAtServerMs).coerceAtLeast(0L) / 1000.0) * speedFactor
        val wavePhase = if (config.waveSync) waveIndex * 0.45 else 0.0
        val t = (elapsedSec + wavePhase).coerceAtLeast(0.0)

        return when (config.mode) {
            "solid" -> parseHexColor(config.solidColor)
            "strobe" -> {
                val periodMs = (360.0 / speedFactor).coerceIn(70.0, 500.0)
                val phase = ((serverNowMs + (wavePhase * 120).toLong()) % periodMs.toLong()) / periodMs
                if (phase < 0.48) Color.White else Color.Black
            }
            "music" -> {
                val bpm = 124.0
                val beatPhase = ((serverNowMs / 1000.0) * (bpm / 60.0) + wavePhase) % 1.0
                val brightness = (1.0 - beatPhase * 0.72).toFloat().coerceIn(0.25f, 1f)
                val idx = ((serverNowMs / 480L).toInt() + waveIndex) % config.customColors.size.coerceAtLeast(1)
                val base = parseHexColor(config.customColors.getOrElse(idx) { "#00E5FF" })
                base.copy(
                    red = (base.red * brightness).coerceIn(0f, 1f),
                    green = (base.green * brightness).coerceIn(0f, 1f),
                    blue = (base.blue * brightness).coerceIn(0f, 1f)
                )
            }
            "custom" -> {
                val colors = config.customColors.ifEmpty { listOf("#FF1744", "#00E5FF") }
                when (config.customPattern) {
                    "alternate" -> {
                        val idx = ((t * 1.8).toInt() + waveIndex) % colors.size
                        parseHexColor(colors[idx])
                    }
                    "pulse" -> {
                        val idx = (t * 0.9).toInt() % colors.size
                        val pulse = (0.35f + 0.65f * ((sin(t * 5.0) + 1.0) / 2.0).toFloat()).coerceIn(0.2f, 1f)
                        val c = parseHexColor(colors[idx])
                        c.copy(red = c.red * pulse, green = c.green * pulse, blue = c.blue * pulse)
                    }
                    else -> {
                        val scaled = (t * 0.9) % colors.size
                        val i0 = scaled.toInt() % colors.size
                        val i1 = (i0 + 1) % colors.size
                        val frac = (scaled - scaled.toInt()).toFloat()
                        lerpColor(parseHexColor(colors[i0]), parseHexColor(colors[i1]), frac)
                    }
                }
            }
            else -> {
                // rainbow
                val hue = ((t * 95.0) % 360.0).toFloat()
                Color.hsv(hue, 0.92f, 1f)
            }
        }
    }

    fun shouldTorchBeOn(config: LightShowConfig, serverNowMs: Long, waveIndex: Int = 0): Boolean {
        if (!config.active || !config.torchEnabled) return false
        val speedFactor = config.speed.coerceIn(1, 10) / 5.0
        val wavePhase = if (config.waveSync) waveIndex * 110L else 0L
        return when (config.mode) {
            "strobe" -> {
                val periodMs = (360.0 / speedFactor).toLong().coerceIn(80L, 500L)
                ((serverNowMs + wavePhase) % periodMs) < (periodMs / 2)
            }
            "music" -> {
                val beatMs = 484L
                ((serverNowMs + wavePhase) % beatMs) < 150L
            }
            "solid" -> true
            else -> {
                val periodMs = (900.0 / speedFactor).toLong().coerceIn(220L, 1200L)
                ((serverNowMs + wavePhase) % periodMs) < (periodMs / 2)
            }
        }
    }

    fun parseHexColor(hex: String, fallback: Color = Color(0xFF007AFF)): Color {
        val clean = hex.trim().removePrefix("#")
        return runCatching {
            when (clean.length) {
                6 -> Color(("FF$clean").toLong(16))
                8 -> Color(clean.toLong(16))
                else -> fallback
            }
        }.getOrDefault(fallback)
    }

    private fun lerpColor(a: Color, b: Color, t: Float): Color = Color(
        red = a.red + (b.red - a.red) * t,
        green = a.green + (b.green - a.green) * t,
        blue = a.blue + (b.blue - a.blue) * t,
        alpha = 1f
    )
}

object BuiltInBeatGenerator {
    fun ensureBuiltInBeatWav(cacheDir: File, bpm: Int = 124, bars: Int = 16): File {
        val outFile = File(cacheDir, "builtin_sync_beat_${bpm}.wav")
        if (outFile.exists() && outFile.length() > 4096) return outFile

        val sampleRate = 22050
        val beatsPerSec = bpm / 60.0
        val totalBeats = bars * 4
        val durationSec = totalBeats / beatsPerSec
        val totalSamples = (durationSec * sampleRate).roundToInt()
        val pcm = ShortArray(totalSamples)
        val beatSamples = (sampleRate / beatsPerSec).roundToInt().coerceAtLeast(1)

        for (i in 0 until totalSamples) {
            val beatIdx = i / beatSamples
            val sampleInBeat = i % beatSamples
            val tBeat = sampleInBeat.toDouble() / sampleRate
            var sample = 0.0

            // Kick on every beat
            val kickFreq = 52.0 + 95.0 * exp(-tBeat * 34.0)
            val kickEnv = exp(-tBeat * 14.0)
            sample += sin(2.0 * PI * kickFreq * tBeat) * kickEnv * 0.58

            // Crisp clap/snare on beats 2 & 4
            if (beatIdx % 2 == 1 && tBeat < 0.14) {
                val noise = (((i * 1103515245 + 12345) ushr 16) and 0x7FFF) / 16384.0 - 1.0
                sample += noise * exp(-tBeat * 24.0) * 0.25
            }

            // Off-beat hi-hat
            val halfBeat = beatSamples / 2
            if (sampleInBeat >= halfBeat) {
                val tHat = (sampleInBeat - halfBeat).toDouble() / sampleRate
                val noise = (((i * 214013 + 2531011) ushr 16) and 0x7FFF) / 16384.0 - 1.0
                sample += noise * exp(-tHat * 52.0) * 0.14
            }

            // Warm bass synth groove
            val bassNotes = doubleArrayOf(55.0, 55.0, 65.41, 73.42, 55.0, 61.74, 73.42, 82.41)
            val freq = bassNotes[(beatIdx / 2) % bassNotes.size]
            val subEnv = exp(-tBeat * 4.2)
            sample += sin(2.0 * PI * freq * (i.toDouble() / sampleRate)) * subEnv * 0.22

            pcm[i] = (sample.coerceIn(-0.96, 0.96) * Short.MAX_VALUE).roundToInt().toShort()
        }

        writeWav(outFile, pcm, sampleRate)
        return outFile
    }

    private fun writeWav(file: File, pcm: ShortArray, sampleRate: Int) {
        val dataSize = pcm.size * 2
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        header.put("RIFF".toByteArray())
        header.putInt(36 + dataSize)
        header.put("WAVE".toByteArray())
        header.put("fmt ".toByteArray())
        header.putInt(16)
        header.putShort(1) // PCM
        header.putShort(1) // Mono
        header.putInt(sampleRate)
        header.putInt(sampleRate * 2)
        header.putShort(2)
        header.putShort(16)
        header.put("data".toByteArray())
        header.putInt(dataSize)

        val body = ByteBuffer.allocate(dataSize).order(ByteOrder.LITTLE_ENDIAN)
        for (s in pcm) body.putShort(s)

        FileOutputStream(file).use { out ->
            out.write(header.array())
            out.write(body.array())
        }
    }
}

fun SyncMusicPlaybackState.expectedPositionSec(serverNowMs: Long): Double =
    ClockSyncMath.getExpectedPlaybackTimeSec(playing, startAtServerMs, offsetSec, 1.0, serverNowMs)

fun WatchPartyPlaybackState.expectedPositionSec(serverNowMs: Long): Double =
    ClockSyncMath.getExpectedPlaybackTimeSec(playing, startAtServerMs, offsetSec, playbackRate, serverNowMs)
