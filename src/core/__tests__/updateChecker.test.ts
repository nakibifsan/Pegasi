import { describe, expect, it, vi } from 'vitest';
import {
  checkForAppUpdate,
  compareSemver,
  snoozeUpdateVersion,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_SNOOZE_DURATION_MS,
} from '../updateChecker';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function makeMockFetch(status: number, body: unknown) {
  return vi.fn(async () => {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const LATEST_RELEASE = {
  tag_name: 'v1.2.0',
  html_url: 'https://github.com/nakibifsan/Pegasi/releases/tag/v1.2.0',
  body: '## Highlights\n- Faster **MAD** sigma clipping\n- Bug fixes',
  published_at: '2026-12-20T12:00:00Z',
};

describe('compareSemver', () => {
  it('handles v-prefix, 2-part versions, and prereleases', () => {
    expect(compareSemver('v1.2.0', '1.0')).toBe(1);
    expect(compareSemver('v1.2.0', '1.2.0')).toBe(0);
    expect(compareSemver('1.2', 'v1.2.0')).toBe(0);
    expect(compareSemver('v1.1.9', '1.2.0')).toBe(-1);
    expect(compareSemver('v1.2.0', '1.2.0-beta.1')).toBe(1);
    expect(compareSemver('v1.2.0-beta.2', '1.2.0-beta.1')).toBe(1);
  });
});

describe('checkForAppUpdate', () => {
  it('reports update-available when installed version is older than latest release', async () => {
    const storage = makeMemoryStorage();
    const fetchImpl = makeMockFetch(200, LATEST_RELEASE);

    const res = await checkForAppUpdate({
      currentVersion: '1.0',
      now: 1_000_000,
      storage,
      fetchImpl,
    });

    expect(res.status).toBe('update-available');
    if (res.status === 'update-available') {
      expect(res.release.tagName).toBe('v1.2.0');
      expect(res.release.htmlUrl).toBe(LATEST_RELEASE.html_url);
      expect(res.release.releaseNotes).toContain('Faster MAD sigma clipping');
    }
  });

  it('reports up-to-date when installed version equals latest release', async () => {
    const storage = makeMemoryStorage();
    const fetchImpl = makeMockFetch(200, LATEST_RELEASE);

    const res = await checkForAppUpdate({
      currentVersion: '1.2.0',
      now: 1_000_000,
      storage,
      fetchImpl,
    });

    expect(res.status).toBe('up-to-date');
  });

  it('reports up-to-date when installed version is newer than latest release', async () => {
    const storage = makeMemoryStorage();
    const fetchImpl = makeMockFetch(200, LATEST_RELEASE);

    const res = await checkForAppUpdate({
      currentVersion: '2.0.1',
      now: 1_000_000,
      storage,
      fetchImpl,
    });

    expect(res.status).toBe('up-to-date');
  });

  it('enforces the 6-hour check cooldown unless force=true', async () => {
    const storage = makeMemoryStorage();
    const fetchImpl = makeMockFetch(200, LATEST_RELEASE);
    const t0 = 10_000_000;

    const first = await checkForAppUpdate({
      currentVersion: '1.0',
      now: t0,
      storage,
      fetchImpl,
    });
    expect(first.status).toBe('update-available');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Within 6 hours -> skipped without calling fetch
    const second = await checkForAppUpdate({
      currentVersion: '1.0',
      now: t0 + UPDATE_CHECK_INTERVAL_MS - 1000,
      storage,
      fetchImpl,
    });
    expect(second.status).toBe('skipped');
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Force check ignores cooldown
    const forced = await checkForAppUpdate({
      currentVersion: '1.0',
      now: t0 + 1000,
      force: true,
      storage,
      fetchImpl,
    });
    expect(forced.status).toBe('update-available');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('snoozes a dismissed version for 3 days unless force=true', async () => {
    const storage = makeMemoryStorage();
    const fetchImpl = makeMockFetch(200, LATEST_RELEASE);
    const t0 = 10_000_000;

    snoozeUpdateVersion('v1.2.0', t0, storage);

    // After 6h cooldown, still within 3-day snooze -> skipped
    const duringSnooze = await checkForAppUpdate({
      currentVersion: '1.0',
      now: t0 + UPDATE_CHECK_INTERVAL_MS + 1000,
      storage,
      fetchImpl,
    });
    expect(duringSnooze.status).toBe('skipped');

    // Manual force check ignores snooze
    const forced = await checkForAppUpdate({
      currentVersion: '1.0',
      now: t0 + UPDATE_CHECK_INTERVAL_MS + 2000,
      force: true,
      storage,
      fetchImpl,
    });
    expect(forced.status).toBe('update-available');

    // After 3 days -> shown again automatically
    const afterSnooze = await checkForAppUpdate({
      currentVersion: '1.0',
      now: t0 + UPDATE_SNOOZE_DURATION_MS + UPDATE_CHECK_INTERVAL_MS + 1000,
      storage,
      fetchImpl,
    });
    expect(afterSnooze.status).toBe('update-available');
  });

  it('fails silently on offline, 404, or rate limit errors', async () => {
    const storage = makeMemoryStorage();

    const offlineFetch = vi.fn(async () => {
      throw new Error('Network error');
    }) as unknown as typeof fetch;
    expect(
      await checkForAppUpdate({ currentVersion: '1.0', force: true, storage, fetchImpl: offlineFetch })
    ).toEqual({ status: 'error' });

    const notFoundFetch = makeMockFetch(404, { message: 'Not Found' });
    expect(
      await checkForAppUpdate({ currentVersion: '1.0', force: true, storage, fetchImpl: notFoundFetch })
    ).toEqual({ status: 'error' });

    const rateLimitFetch = makeMockFetch(403, { message: 'API rate limit exceeded' });
    expect(
      await checkForAppUpdate({ currentVersion: '1.0', force: true, storage, fetchImpl: rateLimitFetch })
    ).toEqual({ status: 'error' });
  });
});
