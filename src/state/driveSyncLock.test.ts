import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { withDriveLease } from './driveSyncLock';

afterEach(() => { vi.restoreAllMocks(); });

it('allows only one simultaneous claim and releases on failure', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const first = withDriveLease(async () => {
    entered();
    await gate;
    throw new Error('offline');
  });
  await started;
  try {
    await expect(withDriveLease(async () => 'overlap')).rejects.toThrow('其他页面正在同步');
  } finally {
    release();
    await expect(first).rejects.toThrow('offline');
  }
  await expect(withDriveLease(async () => 'retry')).resolves.toBe('retry');
});

it('allows takeover after a suspended page expires and protects the new owner', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const oldPage = withDriveLease(async lease => {
    entered();
    await gate;
    expect(lease.check).toThrow('超时');
    expect(lease.signal.aborted).toBe(true);
  });
  await started;
  clock.mockReturnValue(130000);
  await withDriveLease(async current => {
    release();
    await oldPage;
    current.check();
    await expect(withDriveLease(async () => 'overlap')).rejects.toThrow('其他页面正在同步');
  });
});
