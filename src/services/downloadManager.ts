import {
  getNativeDownloadDirectory,
  isNativeAndroidApp,
  pickNativeDownloadDirectory,
  resetNativeDownloadDirectory,
  saveUrlToDeviceDetailed,
} from './localServerBridge';

export interface DownloadDirectoryInfo {
  label: string;
  isCustom: boolean;
  canChooseDirectory: boolean;
}

export interface DownloadFileResult {
  ok: boolean;
  directoryLabel: string;
  savedPath?: string;
  error?: string;
}

type DirectoryPermissionState = 'granted' | 'denied' | 'prompt';

interface WritableFileStreamLike {
  write: (data: Blob | ArrayBuffer | Uint8Array) => Promise<void>;
  close: () => Promise<void>;
}

interface FileHandleLike {
  createWritable: () => Promise<WritableFileStreamLike>;
}

interface DirectoryHandleLike {
  name: string;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>;
  queryPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryPermissionState>;
  requestPermission?: (descriptor?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryPermissionState>;
}

type WindowWithDirectoryPicker = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'downloads' | 'documents' | 'pictures' | 'desktop';
  }) => Promise<DirectoryHandleLike>;
};

const HANDLE_DB_NAME = 'OfflineConnectDownloadDirDB';
const HANDLE_STORE_NAME = 'handles';
const HANDLE_KEY = 'default_download_dir';

const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeDownloadDirectoryChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function supportsWebDirectoryPicker(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof (window as WindowWithDirectoryPicker).showDirectoryPicker === 'function';
}

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(HANDLE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HANDLE_STORE_NAME)) {
          db.createObjectStore(HANDLE_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadSavedWebDirectoryHandle(): Promise<DirectoryHandleLike | null> {
  const db = await openHandleDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE_NAME, 'readonly');
      const store = tx.objectStore(HANDLE_STORE_NAME);
      const req = store.get(HANDLE_KEY);
      req.onsuccess = () => {
        const val = req.result as DirectoryHandleLike | undefined;
        resolve(val && typeof val.getFileHandle === 'function' ? val : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveWebDirectoryHandle(handle: DirectoryHandleLike | null): Promise<void> {
  const db = await openHandleDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(HANDLE_STORE_NAME);
      if (handle) {
        store.put(handle, HANDLE_KEY);
      } else {
        store.delete(HANDLE_KEY);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function sanitizeFilename(raw: string): string {
  const cleaned = (raw || 'letter_file')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .trim();
  return cleaned || 'letter_file';
}

function splitNameAndExt(filename: string): { stem: string; ext: string } {
  const dot = filename.lastIndexOf('.');
  if (dot > 0 && dot < filename.length - 1) {
    return { stem: filename.slice(0, dot), ext: filename.slice(dot) };
  }
  return { stem: filename, ext: '' };
}

async function resolveUniqueWebFilename(
  dirHandle: DirectoryHandleLike,
  rawName: string
): Promise<string> {
  const safe = sanitizeFilename(rawName);
  try {
    await dirHandle.getFileHandle(safe, { create: false });
  } catch {
    return safe;
  }
  const { stem, ext } = splitNameAndExt(safe);
  for (let i = 1; i <= 99; i++) {
    const candidate = `${stem} (${i})${ext}`;
    try {
      await dirHandle.getFileHandle(candidate, { create: false });
    } catch {
      return candidate;
    }
  }
  return `${stem}_${Date.now()}${ext}`;
}

async function urlToBlob(url: string, fallbackMime: string): Promise<Blob | null> {
  try {
    if (url.startsWith('data:')) {
      const commaIdx = url.indexOf(',');
      if (commaIdx < 0) return null;
      const header = url.slice(5, commaIdx);
      const mime = header.split(';')[0] || fallbackMime;
      const base64 = url.slice(commaIdx + 1);
      const bin = atob(base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    }
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

export async function getDownloadDirectoryInfo(): Promise<DownloadDirectoryInfo> {
  if (isNativeAndroidApp()) {
    const native = await getNativeDownloadDirectory();
    return {
      label: native?.label || 'Downloads/Letter',
      isCustom: Boolean(native?.isCustom),
      canChooseDirectory: true,
    };
  }

  const canPick = supportsWebDirectoryPicker();
  if (canPick) {
    const handle = await loadSavedWebDirectoryHandle();
    if (handle?.name) {
      return {
        label: handle.name,
        isCustom: true,
        canChooseDirectory: true,
      };
    }
  }

  return {
    label: 'Downloads',
    isCustom: false,
    canChooseDirectory: canPick,
  };
}

export async function pickDownloadDirectory(): Promise<DownloadDirectoryInfo | null> {
  if (isNativeAndroidApp()) {
    const picked = await pickNativeDownloadDirectory();
    if (!picked || picked.cancelled) return null;
    notifyListeners();
    return {
      label: picked.label || 'Downloads/Letter',
      isCustom: Boolean(picked.isCustom),
      canChooseDirectory: true,
    };
  }

  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker;
  if (typeof picker !== 'function') {
    return null;
  }

  try {
    const handle = await picker({
      id: 'letter-downloads',
      mode: 'readwrite',
      startIn: 'downloads',
    });
    if (!handle) return null;
    await saveWebDirectoryHandle(handle);
    notifyListeners();
    return {
      label: handle.name || 'Selected Folder',
      isCustom: true,
      canChooseDirectory: true,
    };
  } catch {
    return null;
  }
}

export async function resetDownloadDirectory(): Promise<DownloadDirectoryInfo> {
  if (isNativeAndroidApp()) {
    const res = await resetNativeDownloadDirectory();
    notifyListeners();
    return {
      label: res?.label || 'Downloads/Letter',
      isCustom: false,
      canChooseDirectory: true,
    };
  }

  await saveWebDirectoryHandle(null);
  notifyListeners();
  return {
    label: 'Downloads',
    isCustom: false,
    canChooseDirectory: supportsWebDirectoryPicker(),
  };
}

const WEB_STREAM_SLICE_BYTES = 2 * 1024 * 1024; // 2 MB slices keep RAM tiny on 100MB-500MB Web saves

/**
 * One-click download for any file or image directly into the user's configured
 * download directory (Android Downloads/Letter or custom SAF folder; Web saved
 * FileSystemDirectoryHandle folder or browser Downloads fallback).
 * Streams large files (100 MB+) in small chunks so memory stays low and never crashes.
 */
export async function downloadFileToConfiguredDirectory(
  url: string,
  filename: string,
  mimeType = 'application/octet-stream',
  options?: {
    blob?: Blob;
    expectedSizeBytes?: number;
    onProgress?: (pct: number) => void;
  }
): Promise<DownloadFileResult> {
  const safeName = sanitizeFilename(filename);

  if (isNativeAndroidApp()) {
    const res = await saveUrlToDeviceDetailed(url, safeName, mimeType, {
      blob: options?.blob,
      expectedSizeBytes: options?.expectedSizeBytes,
      onProgress: options?.onProgress,
    });
    return {
      ok: res.ok,
      directoryLabel: res.directoryLabel || 'Downloads/Letter',
      savedPath: res.savedPath,
      error: res.ok ? undefined : 'Could not save file to device.',
    };
  }

  if (supportsWebDirectoryPicker()) {
    const dirHandle = await loadSavedWebDirectoryHandle();
    if (dirHandle) {
      try {
        let perm: DirectoryPermissionState = 'granted';
        if (typeof dirHandle.queryPermission === 'function') {
          perm = await dirHandle.queryPermission({ mode: 'readwrite' });
        }
        if (perm !== 'granted' && typeof dirHandle.requestPermission === 'function') {
          perm = await dirHandle.requestPermission({ mode: 'readwrite' });
        }
        if (perm === 'granted') {
          // Zero-RAM streaming path for HTTP relay downloads
          if (!options?.blob && url && !url.startsWith('data:') && !url.startsWith('blob:')) {
            const res = await fetch(url, { cache: 'no-store' });
            if (res.ok && res.body && typeof res.body.getReader === 'function') {
              const headerLen = Number(res.headers.get('content-length') || 0);
              const total =
                Number.isFinite(headerLen) && headerLen > 0
                  ? headerLen
                  : options?.expectedSizeBytes && options.expectedSizeBytes > 0
                    ? options.expectedSizeBytes
                    : 0;
              const finalName = await resolveUniqueWebFilename(dirHandle, safeName);
              const fileHandle = await dirHandle.getFileHandle(finalName, { create: true });
              const writable = await fileHandle.createWritable();
              const reader = res.body.getReader();
              let offset = 0;
              let readCount = 0;
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  if (value && value.byteLength > 0) {
                    await writable.write(value);
                    offset += value.byteLength;
                    readCount += 1;
                    if (total > 0) {
                      options?.onProgress?.(
                        Math.min(99, Math.max(1, Math.round((offset / total) * 100)))
                      );
                    }
                    if (readCount % 8 === 0) {
                      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
                    }
                  }
                }
                await writable.close();
                options?.onProgress?.(100);
                return {
                  ok: true,
                  directoryLabel: dirHandle.name,
                  savedPath: `${dirHandle.name}/${finalName}`,
                };
              } catch (writeErr) {
                try {
                  await writable.close();
                } catch {
                  // Ignore close error on aborted stream
                }
                throw writeErr;
              }
            }
          }

          const blob =
            options?.blob && options.blob.size > 0
              ? options.blob
              : url
                ? await urlToBlob(url, mimeType)
                : null;
          if (blob) {
            const finalName = await resolveUniqueWebFilename(dirHandle, safeName);
            const fileHandle = await dirHandle.getFileHandle(finalName, { create: true });
            const writable = await fileHandle.createWritable();
            try {
              const total = blob.size;
              let offset = 0;
              let chunkIndex = 0;
              while (offset < total) {
                const end = Math.min(total, offset + WEB_STREAM_SLICE_BYTES);
                await writable.write(blob.slice(offset, end));
                offset = end;
                chunkIndex += 1;
                options?.onProgress?.(
                  Math.min(99, Math.max(1, Math.round((offset / total) * 100)))
                );
                if (chunkIndex % 4 === 0 && offset < total) {
                  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
                }
              }
              await writable.close();
              options?.onProgress?.(100);
              return {
                ok: true,
                directoryLabel: dirHandle.name,
                savedPath: `${dirHandle.name}/${finalName}`,
              };
            } catch (writeErr) {
              try {
                await writable.close();
              } catch {
                // Ignore close error on aborted write
              }
              throw writeErr;
            }
          }
        }
      } catch {
        // Fall through cleanly to standard browser download
      }
    }
  }

  // Standard 1-click browser download into Browser Downloads folder
  try {
    let href = url;
    let tempUrl: string | null = null;
    if (!href && options?.blob) {
      tempUrl = URL.createObjectURL(options.blob);
      href = tempUrl;
    }
    if (!href) {
      return {
        ok: false,
        directoryLabel: 'Downloads',
        error: 'File data unavailable.',
      };
    }
    const a = document.createElement('a');
    a.href = href;
    a.download = safeName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (tempUrl) {
      window.setTimeout(() => URL.revokeObjectURL(tempUrl!), 60_000);
    }
    options?.onProgress?.(100);
    return {
      ok: true,
      directoryLabel: 'Downloads',
      savedPath: `Downloads/${safeName}`,
    };
  } catch {
    return {
      ok: false,
      directoryLabel: 'Downloads',
      error: 'Download failed.',
    };
  }
}
