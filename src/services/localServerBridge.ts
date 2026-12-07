import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { NetworkInfo, NetworkRoleHint } from '../types';

export interface NativeServerStatus extends NetworkInfo {
  running: boolean;
  protocol?: 'https' | 'http';
  httpPort: number;
  wsPort: number;
  wsUrl: string;
  localWsUrl?: string;
  transport: 'native-ws';
  httpFallbackActive?: boolean;
  sslError?: string;
  warning?: string;
  error?: string;
}

export interface NativeWifiBindResult {
  bound: boolean;
  wifiConnected: boolean;
  mobileDataActive: boolean;
  message?: string;
}

export interface NativeHostConnectResult {
  connected: boolean;
  wifiBound: boolean;
  transport?: 'native-ws' | 'socketio';
  hostIp?: string;
  hostPort?: number;
  localWsUrl?: string;
  localHttpUrl?: string;
  localMediaHttpUrl?: string;
  error?: string;
}

export interface NativePickedAudioResult {
  cancelled: boolean;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  filePath?: string;
}

export interface NativePickedVideoResult {
  cancelled: boolean;
  videoId?: string;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  streamPath?: string;
  localStreamUrl?: string;
}

export type PickedNativeAudioPayload =
  | { cancelled: true }
  | {
      cancelled: false;
      name: string;
      mimeType: string;
      arrayBuffer: ArrayBuffer;
    };

interface LocalServerPluginContract {
  startServer(): Promise<NativeServerStatus>;
  stopServer(): Promise<NativeServerStatus>;
  getStatus(): Promise<NativeServerStatus>;
  refreshIp(): Promise<NativeServerStatus>;
  getNetworkRoleHint(): Promise<NetworkRoleHint>;
  bindToLocalWifi(): Promise<NativeWifiBindResult>;
  clearLocalWifiBinding(): Promise<{ cleared: boolean }>;
  connectToHost(options: {
    hostIp: string;
    port: number;
    protocol: 'https' | 'http';
  }): Promise<NativeHostConnectResult>;
  disconnectFromHost(): Promise<{ disconnected: boolean }>;
  pickAudioFile(): Promise<NativePickedAudioResult>;
  pickVideoFile(): Promise<NativePickedVideoResult>;
  clearWatchPartyVideo(): Promise<{ ok: boolean }>;
  setSystemBarStyle(options: { isDark: boolean }): Promise<{ ok: boolean }>;
  setKeepScreenOn(options: { enabled: boolean }): Promise<{ ok: boolean }>;
  triggerHaptic(options: { style: 'light' | 'medium' | 'heavy' }): Promise<{ ok: boolean }>;
  setSystemMediaVolume(options: {
    volume: number;
  }): Promise<{ ok: boolean; supported: boolean; appliedVolume?: number }>;
  getSystemMediaVolume(): Promise<{ supported: boolean; volume: number }>;
  readClipboard(): Promise<{ text: string }>;
  writeClipboard(options: { text: string }): Promise<{ ok: boolean }>;
  saveBase64File(options: {
    filename: string;
    mimeType: string;
    base64: string;
  }): Promise<{ ok: boolean; savedPath?: string; directoryLabel?: string }>;
  beginFileSave(options: {
    filename: string;
    mimeType: string;
  }): Promise<{ ok: boolean; sessionId: string; savedPath?: string; directoryLabel?: string }>;
  writeFileSaveChunk(options: {
    sessionId: string;
    base64: string;
  }): Promise<{ ok: boolean; bytesWritten?: number }>;
  finishFileSave(options: {
    sessionId: string;
  }): Promise<{ ok: boolean; savedPath?: string; directoryLabel?: string; bytesWritten?: number }>;
  abortFileSave(options: { sessionId: string }): Promise<{ ok: boolean }>;
  getDownloadDirectory(): Promise<{ label: string; isCustom: boolean; supported: boolean }>;
  pickDownloadDirectory(): Promise<{ cancelled: boolean; label?: string; isCustom?: boolean }>;
  resetDownloadDirectory(): Promise<{ ok: boolean; label: string; isCustom: boolean }>;
  savePersistentProfile(options: {
    deviceId: string;
    nickname: string;
    avatarColor: string;
    avatarUrl?: string | null;
    readReceiptsEnabled: boolean;
    hasCustomProfile?: boolean;
    updatedAt: number;
  }): Promise<{ ok: boolean }>;
  loadPersistentProfile(): Promise<NativePersistentProfileResult>;
  startScreenShare(options?: { highSpeed?: boolean }): Promise<{
    started: boolean;
    cancelled?: boolean;
    width?: number;
    height?: number;
    error?: string;
  }>;
  stopScreenShare(): Promise<{ stopped: boolean }>;
  addListener(
    eventName: 'screenShareFrame',
    listenerFunc: (frame: { base64: string; width: number; height: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'screenShareStopped',
    listenerFunc: () => void
  ): Promise<PluginListenerHandle>;
}

export interface NativePersistentProfileResult {
  exists: boolean;
  deviceId?: string;
  nickname?: string;
  avatarColor?: string;
  avatarUrl?: string;
  readReceiptsEnabled?: boolean;
  hasCustomProfile?: boolean;
  updatedAt?: number;
}

const LocalServer = registerPlugin<LocalServerPluginContract>('LocalServer');

export function isNativeAndroidApp(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function isServedFromAndroidHost(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.port === '8443' || window.location.port === '8080';
}

export async function startNativeLocalServer(): Promise<NativeServerStatus | null> {
  if (!isNativeAndroidApp()) return null;
  return await LocalServer.startServer();
}

export async function stopNativeLocalServer(): Promise<NativeServerStatus | null> {
  if (!isNativeAndroidApp()) return null;
  return await LocalServer.stopServer();
}

export async function getNativeServerStatus(): Promise<NativeServerStatus | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.getStatus();
  } catch {
    return null;
  }
}

export async function refreshNativeServerIp(): Promise<NativeServerStatus | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.refreshIp();
  } catch {
    return null;
  }
}

export async function getNativeNetworkRoleHint(): Promise<NetworkRoleHint | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.getNetworkRoleHint();
  } catch {
    return null;
  }
}

export async function bindNativeToLocalWifi(): Promise<NativeWifiBindResult | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.bindToLocalWifi();
  } catch {
    return null;
  }
}

export async function clearNativeLocalWifiBinding(): Promise<void> {
  if (!isNativeAndroidApp()) return;
  try {
    await LocalServer.clearLocalWifiBinding();
  } catch {
    // Ignore cleanup errors
  }
}

export async function connectNativeToHost(options: {
  hostIp: string;
  port: number;
  protocol: 'https' | 'http';
}): Promise<NativeHostConnectResult | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.connectToHost(options);
  } catch (err) {
    return {
      connected: false,
      wifiBound: false,
      error: err instanceof Error ? err.message : 'Failed to connect to Host.',
    };
  }
}

export async function disconnectNativeFromHost(): Promise<void> {
  if (!isNativeAndroidApp()) return;
  try {
    await LocalServer.disconnectFromHost();
  } catch {
    // Ignore cleanup errors
  }
}

export async function pickNativeAudioFile(): Promise<PickedNativeAudioPayload | null> {
  if (!isNativeAndroidApp()) return null;
  const picked = await LocalServer.pickAudioFile();
  if (!picked || picked.cancelled || !picked.filePath) {
    return { cancelled: true };
  }

  const webUrl = Capacitor.convertFileSrc(picked.filePath);
  const response = await fetch(webUrl, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Could not load selected audio file (HTTP ${response.status}).`);
  }
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength === 0) {
    throw new Error('Selected audio file could not be read (0 bytes). Try picking from Downloads or Music folder.');
  }

  return {
    cancelled: false,
    name: picked.name || 'Audio Track.mp3',
    mimeType: picked.mimeType || 'audio/mpeg',
    arrayBuffer,
  };
}

export async function pickNativeVideoFile(): Promise<NativePickedVideoResult | null> {
  if (!isNativeAndroidApp()) return null;
  return await LocalServer.pickVideoFile();
}

export async function clearNativeWatchPartyVideo(): Promise<void> {
  if (!isNativeAndroidApp()) return;
  try {
    await LocalServer.clearWatchPartyVideo();
  } catch {
    // Ignore cleanup errors
  }
}

export function setNativeSystemBarStyle(isDark: boolean): void {
  if (!isNativeAndroidApp()) return;
  void LocalServer.setSystemBarStyle({ isDark }).catch(() => {});
}

export function setNativeKeepScreenOn(enabled: boolean): void {
  if (!isNativeAndroidApp()) return;
  void LocalServer.setKeepScreenOn({ enabled }).catch(() => {});
}

export function triggerNativeHaptic(style: 'light' | 'medium' | 'heavy' = 'light'): void {
  if (isNativeAndroidApp()) {
    void LocalServer.triggerHaptic({ style }).catch(() => {});
    return;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(style === 'heavy' ? 24 : style === 'medium' ? 14 : 8);
  }
}

export async function setNativeMediaVolume(volume: number): Promise<boolean> {
  if (!isNativeAndroidApp()) return false;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.9));
  try {
    const res = await LocalServer.setSystemMediaVolume({ volume: clamped });
    return Boolean(res?.ok && res?.supported);
  } catch {
    return false;
  }
}

export async function readNativeClipboard(): Promise<string | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    const res = await LocalServer.readClipboard();
    return typeof res?.text === 'string' ? res.text : '';
  } catch {
    return null;
  }
}

export async function writeNativeClipboard(text: string): Promise<boolean> {
  if (!isNativeAndroidApp()) return false;
  try {
    await LocalServer.writeClipboard({ text });
    return true;
  } catch {
    return false;
  }
}

export async function saveNativePersistentProfile(options: {
  deviceId: string;
  nickname: string;
  avatarColor: string;
  avatarUrl?: string | null;
  readReceiptsEnabled: boolean;
  hasCustomProfile?: boolean;
  updatedAt: number;
}): Promise<boolean> {
  if (!isNativeAndroidApp()) return false;
  try {
    const res = await LocalServer.savePersistentProfile(options);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function loadNativePersistentProfile(): Promise<NativePersistentProfileResult | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    const res = await LocalServer.loadPersistentProfile();
    return res && res.exists ? res : null;
  } catch {
    return null;
  }
}

export async function startNativeScreenShare(options?: { highSpeed?: boolean }): Promise<{
  started: boolean;
  cancelled?: boolean;
  width?: number;
  height?: number;
  error?: string;
}> {
  if (!isNativeAndroidApp()) {
    return { started: false, error: 'Not running in native Android app.' };
  }
  try {
    return await LocalServer.startScreenShare(options);
  } catch (err) {
    return {
      started: false,
      error: err instanceof Error ? err.message : 'Unable to start screen sharing.',
    };
  }
}

export async function stopNativeScreenShare(): Promise<void> {
  if (!isNativeAndroidApp()) return;
  try {
    await LocalServer.stopScreenShare();
  } catch {
    // Ignore stop errors
  }
}

export async function subscribeNativeScreenShare(handlers: {
  onFrame: (frame: { base64: string; width: number; height: number }) => void;
  onStopped: () => void;
}): Promise<() => void> {
  if (!isNativeAndroidApp()) return () => {};
  const handles: PluginListenerHandle[] = [];
  try {
    handles.push(await LocalServer.addListener('screenShareFrame', handlers.onFrame));
    handles.push(await LocalServer.addListener('screenShareStopped', handlers.onStopped));
  } catch {
    // Ignore listener registration errors
  }
  return () => {
    for (const h of handles) {
      void h.remove().catch(() => {});
    }
  };
}

function arrayBufferToBase64Chunks(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

/**
 * Copies plain text to the system clipboard reliably on both Native Android APK
 * and Web browsers (including non-HTTPS local LAN fallback via execCommand).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (isNativeAndroidApp()) {
    const ok = await writeNativeClipboard(text);
    if (ok) return true;
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to textarea copy fallback
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function getNativeDownloadDirectory(): Promise<{
  label: string;
  isCustom: boolean;
  supported: boolean;
} | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.getDownloadDirectory();
  } catch {
    return { label: 'Downloads/Letter', isCustom: false, supported: true };
  }
}

export async function pickNativeDownloadDirectory(): Promise<{
  cancelled: boolean;
  label?: string;
  isCustom?: boolean;
} | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.pickDownloadDirectory();
  } catch {
    return { cancelled: true };
  }
}

export async function resetNativeDownloadDirectory(): Promise<{
  ok: boolean;
  label: string;
  isCustom: boolean;
} | null> {
  if (!isNativeAndroidApp()) return null;
  try {
    return await LocalServer.resetDownloadDirectory();
  } catch {
    return { ok: false, label: 'Downloads/Letter', isCustom: false };
  }
}

// 768 KB raw bytes -> exactly 1.00 MB base64 per IPC write (keeps peak mobile RAM < 4 MB even on 250 MB+ files)
const NATIVE_STREAM_CHUNK_BYTES = 768 * 1024;
const SMALL_DATA_URL_FAST_PATH_CHARS = 3 * 1024 * 1024;

async function streamBlobToNativeDevice(
  blob: Blob,
  filename: string,
  mimeType: string,
  onProgress?: (pct: number) => void
): Promise<{ ok: boolean; savedPath?: string; directoryLabel?: string }> {
  if (!blob || blob.size <= 0) return { ok: false };
  const resolvedMime = blob.type || mimeType || 'application/octet-stream';

  let sessionId = '';
  try {
    const started = await LocalServer.beginFileSave({
      filename,
      mimeType: resolvedMime,
    });
    if (!started?.ok || !started.sessionId) {
      return { ok: false };
    }
    sessionId = started.sessionId;
    onProgress?.(1);

    const total = blob.size;
    let offset = 0;
    let chunkCount = 0;

    while (offset < total) {
      const end = Math.min(total, offset + NATIVE_STREAM_CHUNK_BYTES);
      const sliceBuffer = await blob.slice(offset, end).arrayBuffer();
      const chunkBase64 = arrayBufferToBase64Chunks(sliceBuffer);
      const written = await LocalServer.writeFileSaveChunk({
        sessionId,
        base64: chunkBase64,
      });
      if (!written?.ok) {
        throw new Error('Chunk write failed');
      }
      offset = end;
      chunkCount += 1;
      onProgress?.(Math.min(99, Math.max(1, Math.round((offset / total) * 100))));

      // Yield briefly every 4 chunks (~3 MB) so Android WebView stays smooth & responsive
      if (chunkCount % 4 === 0 && offset < total) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    }

    const finished = await LocalServer.finishFileSave({ sessionId });
    sessionId = '';
    onProgress?.(100);
    return {
      ok: Boolean(finished?.ok),
      savedPath: finished?.savedPath || started.savedPath,
      directoryLabel: finished?.directoryLabel || started.directoryLabel || 'Downloads/Letter',
    };
  } catch {
    if (sessionId) {
      await LocalServer.abortFileSave({ sessionId }).catch(() => {});
    }
    // Backwards-compatible fallback for small files if running against an older native binary
    if (blob.size <= 12 * 1024 * 1024) {
      try {
        const base64 = arrayBufferToBase64Chunks(await blob.arrayBuffer());
        const res = await LocalServer.saveBase64File({
          filename,
          mimeType: resolvedMime,
          base64,
        });
        onProgress?.(100);
        return {
          ok: Boolean(res?.ok),
          savedPath: res?.savedPath,
          directoryLabel: res?.directoryLabel || 'Downloads/Letter',
        };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }
}

async function streamHttpUrlToNativeDevice(
  url: string,
  filename: string,
  mimeType: string,
  onProgress?: (pct: number) => void,
  expectedSizeBytes?: number
): Promise<{ ok: boolean; savedPath?: string; directoryLabel?: string }> {
  let sessionId = '';
  try {
    const resp = await fetch(url, { cache: 'no-store' });
    if (!resp.ok) return { ok: false };

    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const fallbackBlob = await resp.blob();
      if (fallbackBlob.size <= 0) return { ok: false };
      return await streamBlobToNativeDevice(
        fallbackBlob,
        filename,
        fallbackBlob.type || mimeType,
        onProgress
      );
    }

    const headerLen = Number(resp.headers.get('content-length') || 0);
    const totalBytes =
      Number.isFinite(headerLen) && headerLen > 0
        ? headerLen
        : expectedSizeBytes && expectedSizeBytes > 0
          ? expectedSizeBytes
          : 0;
    const resolvedMime = resp.headers.get('content-type') || mimeType || 'application/octet-stream';

    const started = await LocalServer.beginFileSave({
      filename,
      mimeType: resolvedMime,
    });
    if (!started?.ok || !started.sessionId) {
      return { ok: false };
    }
    sessionId = started.sessionId;
    onProgress?.(1);

    const reader = resp.body.getReader();
    let pendingChunks: Uint8Array[] = [];
    let pendingBytes = 0;
    let totalWritten = 0;
    let flushCount = 0;

    const flushPending = async () => {
      if (pendingBytes <= 0) return;
      const merged = new Uint8Array(pendingBytes);
      let cursor = 0;
      for (const part of pendingChunks) {
        merged.set(part, cursor);
        cursor += part.byteLength;
      }
      pendingChunks = [];
      pendingBytes = 0;

      const chunkBase64 = arrayBufferToBase64Chunks(merged.buffer);
      const written = await LocalServer.writeFileSaveChunk({
        sessionId,
        base64: chunkBase64,
      });
      if (!written?.ok) {
        throw new Error('Chunk write failed');
      }
      totalWritten += merged.byteLength;
      flushCount += 1;
      if (totalBytes > 0) {
        onProgress?.(Math.min(99, Math.max(1, Math.round((totalWritten / totalBytes) * 100))));
      }
      if (flushCount % 4 === 0) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        pendingChunks.push(value);
        pendingBytes += value.byteLength;
        if (pendingBytes >= NATIVE_STREAM_CHUNK_BYTES) {
          await flushPending();
        }
      }
    }

    await flushPending();
    if (totalWritten <= 0) {
      await LocalServer.abortFileSave({ sessionId }).catch(() => {});
      return { ok: false };
    }

    const finished = await LocalServer.finishFileSave({ sessionId });
    sessionId = '';
    onProgress?.(100);
    return {
      ok: Boolean(finished?.ok),
      savedPath: finished?.savedPath || started.savedPath,
      directoryLabel: finished?.directoryLabel || started.directoryLabel || 'Downloads/Letter',
    };
  } catch {
    if (sessionId) {
      await LocalServer.abortFileSave({ sessionId }).catch(() => {});
    }
    return { ok: false };
  }
}

/**
 * Saves a data:, blob:, http:, or Blob payload natively into the configured Android folder
 * (Downloads/Letter or user's chosen SAF directory) using memory-safe chunked streaming
 * for large files (up to multi-GB), or triggers a standard browser download on Web.
 */
export async function saveUrlToDeviceDetailed(
  url: string,
  filename: string,
  mimeType = 'application/octet-stream',
  options?: {
    blob?: Blob;
    expectedSizeBytes?: number;
    onProgress?: (pct: number) => void;
  }
): Promise<{ ok: boolean; savedPath?: string; directoryLabel?: string }> {
  if (isNativeAndroidApp()) {
    try {
      if (options?.blob && options.blob.size > 0) {
        return await streamBlobToNativeDevice(
          options.blob,
          filename,
          mimeType,
          options.onProgress
        );
      }

      if (url.startsWith('data:')) {
        const commaIdx = url.indexOf(',');
        const header = commaIdx > 0 ? url.slice(5, commaIdx) : '';
        const mimePart = header.split(';')[0];
        const resolvedMime = mimePart || mimeType;
        const base64 = commaIdx > 0 ? url.slice(commaIdx + 1) : '';
        if (!base64) return { ok: false };

        if (base64.length <= SMALL_DATA_URL_FAST_PATH_CHARS) {
          const res = await LocalServer.saveBase64File({
            filename,
            mimeType: resolvedMime,
            base64,
          });
          options?.onProgress?.(100);
          return {
            ok: Boolean(res?.ok),
            savedPath: res?.savedPath,
            directoryLabel: res?.directoryLabel || 'Downloads/Letter',
          };
        }

        // Large data: URL -> convert via fetch into a Blob and stream in 768 KB chunks
        const dataResp = await fetch(url);
        if (!dataResp.ok) return { ok: false };
        const dataBlob = await dataResp.blob();
        return await streamBlobToNativeDevice(
          dataBlob,
          filename,
          resolvedMime,
          options?.onProgress
        );
      }

      if (!url.startsWith('blob:')) {
        return await streamHttpUrlToNativeDevice(
          url,
          filename,
          mimeType,
          options?.onProgress,
          options?.expectedSizeBytes
        );
      }

      const resp = await fetch(url);
      if (!resp.ok) return { ok: false };
      const blob = await resp.blob();
      if (blob.size <= 0) return { ok: false };
      return await streamBlobToNativeDevice(
        blob,
        filename,
        blob.type || mimeType,
        options?.onProgress
      );
    } catch {
      return { ok: false };
    }
  }

  let href = url;
  let tempUrl: string | null = null;
  if (!href && options?.blob) {
    tempUrl = URL.createObjectURL(options.blob);
    href = tempUrl;
  }
  if (!href) return { ok: false };

  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (tempUrl) {
    window.setTimeout(() => URL.revokeObjectURL(tempUrl!), 60_000);
  }
  options?.onProgress?.(100);
  return { ok: true, directoryLabel: 'Downloads', savedPath: `Downloads/${filename}` };
}

export async function saveUrlToDevice(
  url: string,
  filename: string,
  mimeType = 'application/octet-stream'
): Promise<boolean> {
  const res = await saveUrlToDeviceDetailed(url, filename, mimeType);
  return res.ok;
}



