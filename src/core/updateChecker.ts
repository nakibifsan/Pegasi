import { Capacitor } from '@capacitor/core';

export const GITHUB_RELEASES_API_URL =
  'https://api.github.com/repos/nakibifsan/Pegasi/releases/latest';

export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const UPDATE_SNOOZE_DURATION_MS = 3 * 24 * 60 * 60 * 1000; // 3 days

const STORAGE_LAST_CHECK_KEY = 'pegasi.update.lastCheckAt';
const STORAGE_SNOOZE_KEY = 'pegasi.update.snoozed';

export interface ReleaseInfo {
  tagName: string;
  version: string;
  htmlUrl: string;
  releaseNotes: string;
  publishedAt?: string;
}

export type UpdateCheckResult =
  | { status: 'update-available'; release: ReleaseInfo }
  | { status: 'up-to-date'; currentVersion: string; latestVersion: string }
  | { status: 'skipped' }
  | { status: 'error' };

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getInstalledVersion(): string {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim()
    : '0.0.0';
}

export function parseSemver(input: string): ParsedSemver | null {
  const cleaned = input.trim().replace(/^[vV]/, '');
  const match = cleaned.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;

  return {
    major: Number(match[1]),
    minor: match[2] !== undefined ? Number(match[2]) : 0,
    patch: match[3] !== undefined ? Number(match[3]) : 0,
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Returns:
 *   1 if a > b
 *   0 if a == b
 *  -1 if a < b
 * Returns null if either version is invalid.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;

    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum) return -1;
    if (bNum) return 1;
    return ai > bi ? 1 : -1;
  }

  return 0;
}

export function isNewerVersion(latestTag: string, installedVersion: string): boolean {
  const cmp = compareSemver(latestTag, installedVersion);
  return cmp === 1;
}

export function formatReleaseNotes(body: string | null | undefined, maxLength = 320): string {
  if (!body) return 'A new version of Pegasi is ready to download.';
  const plain = body
    .replace(/\r\n/g, '\n')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();

  if (!plain) return 'A new version of Pegasi is ready to download.';
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength - 1).trimEnd()}…`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function snoozeUpdateVersion(
  tagName: string,
  now = Date.now(),
  storage: StorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    const payload = JSON.stringify({
      tagName: tagName.trim(),
      until: now + UPDATE_SNOOZE_DURATION_MS,
    });
    storage.setItem(STORAGE_SNOOZE_KEY, payload);
  } catch {
    // Ignore storage quota/access errors
  }
}

function isVersionSnoozed(
  tagName: string,
  now: number,
  storage: StorageLike | null
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(STORAGE_SNOOZE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { tagName?: string; until?: number };
    if (!parsed.tagName || typeof parsed.until !== 'number') return false;
    if (now >= parsed.until) return false;
    return compareSemver(parsed.tagName, tagName) === 0 || parsed.tagName === tagName.trim();
  } catch {
    return false;
  }
}

export interface CheckForUpdateOptions {
  currentVersion?: string;
  force?: boolean;
  now?: number;
  storage?: StorageLike | null;
  fetchImpl?: typeof fetch;
}

export async function checkForAppUpdate(
  options: CheckForUpdateOptions = {}
): Promise<UpdateCheckResult> {
  const {
    currentVersion = getInstalledVersion(),
    force = false,
    now = Date.now(),
    storage = getDefaultStorage(),
    fetchImpl = typeof fetch !== 'undefined' ? fetch : undefined,
  } = options;

  if (!fetchImpl) return { status: 'error' };

  if (!force && storage) {
    try {
      const lastRaw = storage.getItem(STORAGE_LAST_CHECK_KEY);
      const lastCheck = lastRaw ? Number(lastRaw) : 0;
      if (Number.isFinite(lastCheck) && lastCheck > 0 && now - lastCheck < UPDATE_CHECK_INTERVAL_MS) {
        return { status: 'skipped' };
      }
    } catch {
      // Proceed silently if storage read fails
    }
  }

  let res: Response;
  try {
    res = await fetchImpl(GITHUB_RELEASES_API_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
    });
  } catch {
    return { status: 'error' };
  }

  if (storage) {
    try {
      storage.setItem(STORAGE_LAST_CHECK_KEY, String(now));
    } catch {
      // Ignore storage write errors
    }
  }

  if (!res.ok) {
    return { status: 'error' };
  }

  let data: {
    tag_name?: string;
    html_url?: string;
    body?: string;
    published_at?: string;
  };
  try {
    data = await res.json();
  } catch {
    return { status: 'error' };
  }

  const tagName = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
  const htmlUrl = typeof data.html_url === 'string' ? data.html_url.trim() : '';
  if (!tagName || !htmlUrl) {
    return { status: 'error' };
  }

  const cmp = compareSemver(tagName, currentVersion);
  if (cmp === null) {
    return { status: 'error' };
  }

  if (cmp <= 0) {
    return {
      status: 'up-to-date',
      currentVersion,
      latestVersion: tagName.replace(/^[vV]/, ''),
    };
  }

  if (!force && isVersionSnoozed(tagName, now, storage)) {
    return { status: 'skipped' };
  }

  return {
    status: 'update-available',
    release: {
      tagName,
      version: tagName.replace(/^[vV]/, ''),
      htmlUrl,
      releaseNotes: formatReleaseNotes(data.body),
      publishedAt: data.published_at,
    },
  };
}

export function openExternalReleaseUrl(url: string): void {
  if (!url) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}
