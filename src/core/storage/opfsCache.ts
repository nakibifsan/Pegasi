import type { FrameMetadata, StorageCheckResult } from '../../types/stacking';

const CACHE_DIR = 'skyfov-cache';

let customCacheDir: FileSystemDirectoryHandle | null = null;

export function setCustomCacheDir(dir: FileSystemDirectoryHandle | null): void {
  customCacheDir = dir;
}

export function hasCustomCacheDir(): boolean {
  return customCacheDir !== null;
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (navigator.storage && typeof navigator.storage.persist === 'function') {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}

async function getCacheDir(): Promise<FileSystemDirectoryHandle> {
  if (customCacheDir) {
    return customCacheDir.getDirectoryHandle(CACHE_DIR, { create: true });
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(CACHE_DIR, { create: true });
}

/**
 * Estimates required OPFS space for frames that cannot be streamed directly
 * (compressed/tiled TIFFs, JPG, PNG) plus the stacked output buffer.
 */
export async function checkStorageAndLimits(
  frames: Array<{ metadata?: FrameMetadata; opfsKey?: string }>
): Promise<StorageCheckResult> {
  let requiredBytes = 0;

  for (const f of frames) {
    const m = f.metadata;
    if (!m) continue;
    // Skip frames that are already cached in OPFS (already counted in est.usage)
    if (!m.canStreamRowsDirectly && !f.opfsKey) {
      // Cached in OPFS as Uint16Array (2 bytes per sample)
      requiredBytes += m.width * m.height * m.channels * 2;
    }
  }

  // Reserve space for stacked 16-bit TIFF output in OPFS (2 bytes per sample)
  const refMeta = frames.find((f) => f.metadata)?.metadata;
  if (refMeta) {
    requiredBytes += refMeta.width * refMeta.height * refMeta.channels * 2;
  }

  // Add 10% safety margin
  requiredBytes = Math.ceil(requiredBytes * 1.1);

  const deviceMemoryGB = (navigator as unknown as { deviceMemory?: number }).deviceMemory;

  // When the user granted permission to a custom folder on disk, browser OPFS quota does not apply
  if (customCacheDir) {
    return {
      ok: true,
      availableBytes: Infinity,
      requiredBytes,
      deviceMemoryGB,
    };
  }

  await requestPersistentStorage();

  let availableBytes = Infinity;
  let quotaBytes = Infinity;
  if (navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === 'number' && typeof est.usage === 'number') {
        quotaBytes = est.quota;
        availableBytes = Math.max(0, est.quota - est.usage);
      }
    } catch {
      // Ignore estimate errors in restricted contexts
    }
  }

  if (requiredBytes > availableBytes) {
    const reqGB = (requiredBytes / 1024 ** 3).toFixed(2);
    const availGB = (availableBytes / 1024 ** 3).toFixed(2);
    const hint =
      quotaBytes < 100 * 1024 * 1024
        ? 'Browser storage quota is restricted (e.g. Incognito mode). Click "Grant Folder Access" to use a folder on any drive.'
        : 'Click "Grant Folder Access" to store cache on a drive with free space, or free up space on your OS drive (C:).';
    return {
      ok: false,
      availableBytes,
      requiredBytes,
      deviceMemoryGB,
      message: `Not enough browser storage: need ~${reqGB} GB, only ~${availGB} GB available. ${hint}`,
    };
  }

  return {
    ok: true,
    availableBytes,
    requiredBytes,
    deviceMemoryGB,
  };
}

/**
 * Writes a raw Uint16Array image buffer to OPFS under `key`.
 * Returns the key for subsequent row-range reads.
 */
export async function writeOpfsFrame(key: string, data: Uint16Array): Promise<void> {
  const dir = await getCacheDir();
  const handle = await dir.getFileHandle(key, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as BufferSource);
  } finally {
    await writable.close();
  }
}

/**
 * Writes a chunk/strip of Uint16Array at a specific byte offset or sequentially via writable stream.
 */
export async function openOpfsWriter(key: string): Promise<FileSystemWritableFileStream> {
  const dir = await getCacheDir();
  const handle = await dir.getFileHandle(key, { create: true });
  return handle.createWritable();
}

/**
 * Reads a horizontal row range [startRow, endRow) from an OPFS-cached Uint16Array file,
 * returning normalized [0..1] Float32Array.
 */
async function getExistingFile(key: string): Promise<File> {
  if (customCacheDir) {
    try {
      const customSub = await customCacheDir.getDirectoryHandle(CACHE_DIR);
      const handle = await customSub.getFileHandle(key);
      return await handle.getFile();
    } catch {
      // Fall back to OPFS if this frame was cached before custom folder was granted
    }
  }
  const root = await navigator.storage.getDirectory();
  const opfsSub = await root.getDirectoryHandle(CACHE_DIR);
  const handle = await opfsSub.getFileHandle(key);
  return handle.getFile();
}

export async function readOpfsRowRange(
  key: string,
  width: number,
  channels: number,
  startRow: number,
  endRow: number
): Promise<Float32Array> {
  const file = await getExistingFile(key);

  const bytesPerRow = width * channels * 2;
  const startByte = startRow * bytesPerRow;
  const endByte = endRow * bytesPerRow;
  const buf = await file.slice(startByte, endByte).arrayBuffer();
  const u16 = new Uint16Array(buf);
  const out = new Float32Array(u16.length);
  const inv = 1 / 65535;
  for (let i = 0; i < u16.length; i++) {
    out[i] = u16[i] * inv;
  }
  return out;
}

/**
 * Reads a raw byte range from any OPFS file in the cache directory.
 */
export async function getOpfsFile(key: string): Promise<File> {
  return getExistingFile(key);
}

/**
 * Removes all cached files from the OPFS cache directory.
 */
export async function clearOpfsCache(): Promise<void> {
  try {
    const root = customCacheDir ?? (await navigator.storage.getDirectory());
    await root.removeEntry(CACHE_DIR, { recursive: true });
  } catch {
    // Directory may not exist yet
  }
}
