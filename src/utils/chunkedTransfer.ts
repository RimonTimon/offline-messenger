import type { RealtimeClient, RealtimeTransportMode } from '../services/realtimeClient';
import { FileCategory } from '../types';

export const CHUNK_SIZE_BYTES = 1024 * 1024; // Default 1 MB chunk size
export const SOCKETIO_LARGE_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB chunks for Socket.io binary streams
export const NATIVE_WS_CHUNK_BYTES = 512 * 1024; // 512 KB chunks for Base64 native-ws JSON frames
export const MAX_RELAY_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB HTTP relay cap

const PROGRESS_THROTTLE_MS = 90;
const RECEIVER_COMPACT_BATCH = 32; // Compact every 32 received chunks into an intermediate Blob

export function getOptimalChunkSize(
  transport: RealtimeTransportMode | undefined,
  fileSizeBytes: number
): number {
  if (transport === 'native-ws') {
    return NATIVE_WS_CHUNK_BYTES;
  }
  if (fileSizeBytes >= 32 * 1024 * 1024) {
    return SOCKETIO_LARGE_CHUNK_BYTES;
  }
  return CHUNK_SIZE_BYTES;
}

export interface OutgoingTransferTask {
  transferId: string;
  file: File;
  chunkSize: number;
  totalChunks: number;
  nextChunkIndex: number;
  paused: boolean;
  running: boolean;
  completed: boolean;
  downloadUrl?: string;
}

export interface OutgoingHttpTask {
  transferId: string;
  file: File;
  deviceId: string;
  baseUrl: string;
  uploadedBytes: number;
  paused: boolean;
  running: boolean;
  completed: boolean;
  xhr: XMLHttpRequest | null;
  downloadUrl?: string;
}

export interface IncomingTransferBuffer {
  transferId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  totalChunks: number;
  chunks: Array<Uint8Array | null>;
  compactedParts: BlobPart[];
  compactedUpTo: number;
  receivedCount: number;
  downloadUrl?: string;
  blob?: Blob;
}

export interface TransferProgressCallback {
  (update: {
    transferId: string;
    receivedChunks: number;
    transferredMB: number;
    speedMBps: number;
    status: 'transferring' | 'paused' | 'completed';
    downloadUrl?: string;
  }): void;
}

export function inferFileCategory(filename: string): FileCategory {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'].includes(ext)) return 'video';
  if (['zip', 'tar', 'gz', '7z', 'rar', 'iso', 'apk', 'dmg'].includes(ext)) return 'archive';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'raw', 'dng'].includes(ext)) return 'image';
  if (['mbtiles', 'geojson', 'gpx', 'kml'].includes(ext)) return 'map';
  if (['bin', 'hex', 'elf', 'uf2', 'img'].includes(ext)) return 'firmware';
  return 'document';
}

/**
 * Manages high-speed LAN file transfers via:
 * 1) Zero-RAM disk-backed HTTP streaming relay (up to 10 GB, resumable byte offset)
 * 2) Pipelined sliding-window binary chunked streaming over Socket.io / Native WS
 *    with periodic receiver Blob compaction so RAM stays low and UI stays smooth.
 */
export class ChunkedTransferManager {
  private outgoing = new Map<string, OutgoingTransferTask>();
  private outgoingHttp = new Map<string, OutgoingHttpTask>();
  private incoming = new Map<string, IncomingTransferBuffer>();

  public registerOutgoing(
    transferId: string,
    file: File,
    chunkSize = CHUNK_SIZE_BYTES
  ): OutgoingTransferTask {
    const safeChunkSize = Math.max(64 * 1024, chunkSize);
    const totalChunks = Math.max(1, Math.ceil(file.size / safeChunkSize));
    const localUrl = URL.createObjectURL(file);
    const task: OutgoingTransferTask = {
      transferId,
      file,
      chunkSize: safeChunkSize,
      totalChunks,
      nextChunkIndex: 0,
      paused: false,
      running: false,
      completed: false,
      downloadUrl: localUrl,
    };
    this.outgoing.set(transferId, task);
    return task;
  }

  public registerOutgoingHttp(
    transferId: string,
    file: File,
    deviceId: string,
    baseUrl = ''
  ): OutgoingHttpTask {
    const localUrl = URL.createObjectURL(file);
    const task: OutgoingHttpTask = {
      transferId,
      file,
      deviceId,
      baseUrl: baseUrl.replace(/\/+$/, ''),
      uploadedBytes: 0,
      paused: false,
      running: false,
      completed: false,
      xhr: null,
      downloadUrl: localUrl,
    };
    this.outgoingHttp.set(transferId, task);
    return task;
  }

  public hasOutgoing(transferId: string): boolean {
    return this.outgoing.has(transferId) || this.outgoingHttp.has(transferId);
  }

  public hasOutgoingHttp(transferId: string): boolean {
    return this.outgoingHttp.has(transferId);
  }

  public getTransferSnapshot(transferId: string): {
    downloadUrl?: string;
    completed: boolean;
    receivedChunks?: number;
    transferredMB?: number;
    status?: 'transferring' | 'paused' | 'completed';
  } | null {
    const httpTask = this.outgoingHttp.get(transferId);
    if (httpTask) {
      const pct = httpTask.completed
        ? 100
        : Math.min(99, Math.floor((httpTask.uploadedBytes / Math.max(1, httpTask.file.size)) * 100));
      return {
        downloadUrl: httpTask.downloadUrl,
        completed: httpTask.completed,
        receivedChunks: pct,
        transferredMB: Number(
          ((httpTask.completed ? httpTask.file.size : httpTask.uploadedBytes) / (1024 * 1024)).toFixed(2)
        ),
        status: httpTask.completed ? 'completed' : httpTask.paused ? 'paused' : 'transferring',
      };
    }

    const out = this.outgoing.get(transferId);
    if (out) {
      return {
        downloadUrl: out.downloadUrl,
        completed: out.completed,
        receivedChunks: out.completed ? out.totalChunks : out.nextChunkIndex,
        transferredMB: out.completed
          ? Number((out.file.size / (1024 * 1024)).toFixed(2))
          : Number(
              (Math.min(out.file.size, out.nextChunkIndex * out.chunkSize) / (1024 * 1024)).toFixed(2)
            ),
        status: out.completed ? 'completed' : out.paused ? 'paused' : 'transferring',
      };
    }

    const inc = this.incoming.get(transferId);
    if (inc) {
      const done = inc.receivedCount >= inc.totalChunks && Boolean(inc.downloadUrl);
      return {
        downloadUrl: inc.downloadUrl,
        completed: done,
        receivedChunks: inc.receivedCount,
        status: done ? 'completed' : 'transferring',
      };
    }
    return null;
  }

  public registerIncoming(meta: {
    transferId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    totalChunks: number;
  }): IncomingTransferBuffer {
    const existing = this.incoming.get(meta.transferId);
    if (existing) return existing;

    const total = Math.max(1, meta.totalChunks);
    const buf: IncomingTransferBuffer = {
      transferId: meta.transferId,
      name: meta.name,
      mimeType: meta.mimeType || 'application/octet-stream',
      sizeBytes: meta.sizeBytes,
      totalChunks: total,
      chunks: new Array<Uint8Array | null>(total).fill(null),
      compactedParts: [],
      compactedUpTo: 0,
      receivedCount: 0,
    };
    this.incoming.set(meta.transferId, buf);
    return buf;
  }

  public getFirstMissingChunkIndex(transferId: string): number {
    const buf = this.incoming.get(transferId);
    if (!buf) return 0;
    for (let i = buf.compactedUpTo; i < buf.totalChunks; i++) {
      if (buf.chunks[i] === null) return i;
    }
    return buf.totalChunks;
  }

  public getIncompleteIncomingTransfers(): Array<{ transferId: string; fromChunkIndex: number }> {
    const result: Array<{ transferId: string; fromChunkIndex: number }> = [];
    for (const [transferId, buf] of this.incoming.entries()) {
      if (!buf.downloadUrl && buf.receivedCount < buf.totalChunks) {
        result.push({
          transferId,
          fromChunkIndex: this.getFirstMissingChunkIndex(transferId),
        });
      }
    }
    return result;
  }

  private compactContiguousPrefix(buf: IncomingTransferBuffer, forceAll = false): void {
    let contiguousEnd = buf.compactedUpTo;
    while (contiguousEnd < buf.totalChunks && buf.chunks[contiguousEnd] !== null) {
      contiguousEnd += 1;
    }
    const pendingCount = contiguousEnd - buf.compactedUpTo;
    if (pendingCount <= 0) return;
    if (!forceAll && pendingCount < RECEIVER_COMPACT_BATCH) return;

    const sliceParts: BlobPart[] = [];
    for (let i = buf.compactedUpTo; i < contiguousEnd; i++) {
      const chunk = buf.chunks[i];
      if (chunk) {
        sliceParts.push(chunk as BlobPart);
        buf.chunks[i] = null; // Free Uint8Array immediately after folding into Blob
      }
    }
    if (sliceParts.length > 0) {
      buf.compactedParts.push(new Blob(sliceParts, { type: buf.mimeType }));
    }
    buf.compactedUpTo = contiguousEnd;
  }

  public receiveChunk(payload: {
    transferId: string;
    chunkIndex: number;
    totalChunks: number;
    data: ArrayBuffer | Uint8Array;
  }): { completed: boolean; receivedChunks: number; downloadUrl?: string; blob?: Blob } | null {
    const buf = this.incoming.get(payload.transferId);
    if (!buf) return null;

    const idx = payload.chunkIndex;
    if (idx < 0 || idx >= buf.totalChunks) return null;

    if (idx >= buf.compactedUpTo && buf.chunks[idx] === null) {
      buf.chunks[idx] =
        payload.data instanceof Uint8Array ? payload.data : new Uint8Array(payload.data);
      buf.receivedCount += 1;
      this.compactContiguousPrefix(buf, false);
    }

    if (buf.receivedCount >= buf.totalChunks) {
      let assembledBlob: Blob | undefined;
      if (!buf.downloadUrl) {
        this.compactContiguousPrefix(buf, true);
        const remainingParts: BlobPart[] = [...buf.compactedParts];
        for (let i = buf.compactedUpTo; i < buf.totalChunks; i++) {
          const c = buf.chunks[i];
          if (c) remainingParts.push(c as BlobPart);
        }
        assembledBlob = new Blob(remainingParts, { type: buf.mimeType });
        buf.downloadUrl = URL.createObjectURL(assembledBlob);
        buf.chunks = [];
        buf.compactedParts = [];
      }
      return {
        completed: true,
        receivedChunks: buf.totalChunks,
        downloadUrl: buf.downloadUrl,
        blob: assembledBlob,
      };
    }

    return {
      completed: false,
      receivedChunks: buf.receivedCount,
    };
  }

  public pauseOutgoing(transferId: string): void {
    const task = this.outgoing.get(transferId);
    if (task) {
      task.paused = true;
    }
    const httpTask = this.outgoingHttp.get(transferId);
    if (httpTask) {
      httpTask.paused = true;
      if (httpTask.xhr) {
        try {
          httpTask.xhr.abort();
        } catch {
          // Ignore abort errors
        }
        httpTask.xhr = null;
      }
    }
  }

  public async pumpOutgoingHttp(
    transferId: string,
    socket: RealtimeClient,
    onProgress: TransferProgressCallback
  ): Promise<void> {
    const task = this.outgoingHttp.get(transferId);
    if (!task || task.completed || task.running) return;

    task.paused = false;
    task.running = true;

    const startOffset = Math.max(0, Math.min(task.file.size, task.uploadedBytes));
    const slice = startOffset > 0 ? task.file.slice(startOffset) : task.file;
    const uploadUrl = `${task.baseUrl}/api/files/upload?transferId=${encodeURIComponent(
      task.transferId
    )}&deviceId=${encodeURIComponent(task.deviceId)}&offset=${startOffset}`;

    let lastUiEmitAt = 0;
    let lastSocketEmitAt = 0;
    let lastLoaded = 0;
    let lastSampleAt = performance.now();
    let smoothedSpeed = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        task.xhr = xhr;
        xhr.open('POST', uploadUrl, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (evt) => {
          if (task.paused) return;
          const now = performance.now();
          const loadedInReq = evt.loaded;
          const totalLoaded = Math.min(task.file.size, startOffset + loadedInReq);
          task.uploadedBytes = totalLoaded;

          const dtSec = Math.max(0.05, (now - lastSampleAt) / 1000);
          const deltaBytes = Math.max(0, loadedInReq - lastLoaded);
          if (now - lastSampleAt >= 120 && deltaBytes > 0) {
            const instMBps = deltaBytes / (1024 * 1024) / dtSec;
            smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.55 + instMBps * 0.45 : instMBps;
            lastLoaded = loadedInReq;
            lastSampleAt = now;
          }

          const speedMBps = Number(Math.min(500, Math.max(0.5, smoothedSpeed)).toFixed(1));
          const pct = Math.min(99, Math.floor((totalLoaded / Math.max(1, task.file.size)) * 100));
          const transferredMB = Number((totalLoaded / (1024 * 1024)).toFixed(2));

          if (now - lastUiEmitAt >= PROGRESS_THROTTLE_MS) {
            lastUiEmitAt = now;
            onProgress({
              transferId: task.transferId,
              receivedChunks: pct,
              transferredMB,
              speedMBps,
              status: 'transferring',
            });
          }

          if (socket.connected && now - lastSocketEmitAt >= 200) {
            lastSocketEmitAt = now;
            socket.emit('file:http_progress', {
              transferId: task.transferId,
              uploadedBytes: totalLoaded,
              speedMBps,
              status: 'transferring',
            });
          }
        };

        xhr.onload = () => {
          task.xhr = null;
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const json = JSON.parse(xhr.responseText || '{}') as {
                ok?: boolean;
                completed?: boolean;
                uploadedBytes?: number;
                downloadUrl?: string;
              };
              if (typeof json.uploadedBytes === 'number') {
                task.uploadedBytes = json.uploadedBytes;
              } else {
                task.uploadedBytes = task.file.size;
              }
              if (json.completed !== false) {
                task.completed = true;
                const finalUrl = task.downloadUrl || json.downloadUrl;
                task.downloadUrl = finalUrl;
                onProgress({
                  transferId: task.transferId,
                  receivedChunks: 100,
                  transferredMB: Number((task.file.size / (1024 * 1024)).toFixed(2)),
                  speedMBps: Number(Math.max(1, smoothedSpeed).toFixed(1)),
                  status: 'completed',
                  downloadUrl: finalUrl,
                });
              }
              resolve();
              return;
            } catch {
              resolve();
              return;
            }
          }
          reject(new Error(`HTTP ${xhr.status}`));
        };

        xhr.onabort = () => {
          task.xhr = null;
          onProgress({
            transferId: task.transferId,
            receivedChunks: Math.min(
              99,
              Math.floor((task.uploadedBytes / Math.max(1, task.file.size)) * 100)
            ),
            transferredMB: Number((task.uploadedBytes / (1024 * 1024)).toFixed(2)),
            speedMBps: 0,
            status: 'paused',
          });
          resolve();
        };

        xhr.onerror = () => {
          task.xhr = null;
          reject(new Error('Network error during file stream'));
        };

        xhr.send(slice);
      });
    } catch {
      if (!task.paused) {
        task.paused = true;
        onProgress({
          transferId: task.transferId,
          receivedChunks: Math.min(
            99,
            Math.floor((task.uploadedBytes / Math.max(1, task.file.size)) * 100)
          ),
          transferredMB: Number((task.uploadedBytes / (1024 * 1024)).toFixed(2)),
          speedMBps: 0,
          status: 'paused',
        });
      }
    } finally {
      task.running = false;
    }
  }

  public async pumpOutgoing(
    transferId: string,
    socket: RealtimeClient,
    onProgress: TransferProgressCallback,
    fromChunkIndex?: number
  ): Promise<void> {
    if (this.outgoingHttp.has(transferId)) {
      await this.pumpOutgoingHttp(transferId, socket, onProgress);
      return;
    }

    const task = this.outgoing.get(transferId);
    if (!task || task.completed) return;

    if (typeof fromChunkIndex === 'number' && fromChunkIndex >= 0 && fromChunkIndex < task.totalChunks) {
      task.nextChunkIndex = fromChunkIndex;
    }
    task.paused = false;

    if (task.running) return;
    task.running = true;

    const windowSize = socket.transport === 'native-ws' ? 2 : 4;
    let nextToDispatch = task.nextChunkIndex;
    let contiguousAcked = task.nextChunkIndex;
    const ackedSet = new Set<number>();
    let inFlight = 0;
    let failed = false;
    let lastProgressAt = 0;
    let smoothedSpeed = 0;
    let wakeWaiter: (() => void) | null = null;

    const wake = () => {
      if (wakeWaiter) {
        const fn = wakeWaiter;
        wakeWaiter = null;
        fn();
      }
    };

    const waitForSlotOrFinish = () =>
      new Promise<void>((resolve) => {
        wakeWaiter = resolve;
      });

    try {
      while (!task.paused && socket.connected && !failed && nextToDispatch < task.totalChunks) {
        if (inFlight >= windowSize) {
          await waitForSlotOrFinish();
          continue;
        }

        const idx = nextToDispatch;
        nextToDispatch += 1;

        const start = idx * task.chunkSize;
        const end = Math.min(task.file.size, start + task.chunkSize);
        const slice = task.file.slice(start, end);
        const chunkStartedAt = performance.now();

        let arrayBuffer: ArrayBuffer;
        try {
          arrayBuffer = await slice.arrayBuffer();
        } catch {
          failed = true;
          break;
        }

        if (task.paused || !socket.connected || failed) {
          break;
        }

        inFlight += 1;
        const timeoutId = window.setTimeout(() => {
          inFlight -= 1;
          failed = true;
          wake();
        }, 15000);

        socket.emit(
          'file:chunk',
          {
            transferId: task.transferId,
            chunkIndex: idx,
            totalChunks: task.totalChunks,
            speedMBps: Number(Math.max(1.2, smoothedSpeed || 12).toFixed(1)),
            data: arrayBuffer,
          },
          (res?: { ok?: boolean }) => {
            window.clearTimeout(timeoutId);
            inFlight -= 1;
            if (!res?.ok) {
              failed = true;
              wake();
              return;
            }

            const elapsedSec = Math.max(0.004, (performance.now() - chunkStartedAt) / 1000);
            const chunkMB = arrayBuffer.byteLength / (1024 * 1024);
            const instSpeed = Math.min(
              350,
              Math.max(1.2, (chunkMB / elapsedSec) * Math.max(1, inFlight + 1) * 0.65)
            );
            smoothedSpeed =
              smoothedSpeed > 0 ? smoothedSpeed * 0.6 + instSpeed * 0.4 : instSpeed;
            const speedMBps = Number(smoothedSpeed.toFixed(1));

            ackedSet.add(idx);
            while (ackedSet.has(contiguousAcked)) {
              ackedSet.delete(contiguousAcked);
              contiguousAcked += 1;
            }
            task.nextChunkIndex = contiguousAcked;

            const isDone = contiguousAcked >= task.totalChunks;
            const transferredBytes = Math.min(task.file.size, contiguousAcked * task.chunkSize);
            const transferredMB = Number((transferredBytes / (1024 * 1024)).toFixed(2));
            const now = performance.now();

            if (isDone) {
              task.completed = true;
              const localUrl = task.downloadUrl || URL.createObjectURL(task.file);
              task.downloadUrl = localUrl;
              onProgress({
                transferId: task.transferId,
                receivedChunks: task.totalChunks,
                transferredMB: Number((task.file.size / (1024 * 1024)).toFixed(2)),
                speedMBps,
                status: 'completed',
                downloadUrl: localUrl,
              });
            } else if (now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
              lastProgressAt = now;
              onProgress({
                transferId: task.transferId,
                receivedChunks: contiguousAcked,
                transferredMB,
                speedMBps,
                status: task.paused ? 'paused' : 'transferring',
              });
            }

            wake();
          }
        );

        // Yield briefly every 8 chunks to keep main thread & animations silky smooth
        if (idx % 8 === 0) {
          await new Promise((r) => window.setTimeout(r, 0));
        }
      }

      while (inFlight > 0) {
        await waitForSlotOrFinish();
      }
    } finally {
      task.running = false;
    }
  }

  public getAllActiveOutgoingIds(): string[] {
    const ids: string[] = [];
    for (const [id, task] of this.outgoing.entries()) {
      if (!task.completed && !task.paused) {
        ids.push(id);
      }
    }
    for (const [id, task] of this.outgoingHttp.entries()) {
      if (!task.completed && !task.paused) {
        ids.push(id);
      }
    }
    return ids;
  }

  public dispose(): void {
    for (const task of this.outgoing.values()) {
      if (task.downloadUrl) {
        URL.revokeObjectURL(task.downloadUrl);
      }
    }
    for (const task of this.outgoingHttp.values()) {
      if (task.xhr) {
        try {
          task.xhr.abort();
        } catch {
          // Ignore abort errors
        }
      }
      if (task.downloadUrl) {
        URL.revokeObjectURL(task.downloadUrl);
      }
    }
    for (const buf of this.incoming.values()) {
      if (buf.downloadUrl) {
        URL.revokeObjectURL(buf.downloadUrl);
      }
    }
    this.incoming.clear();
    this.outgoing.clear();
    this.outgoingHttp.clear();
  }
}
