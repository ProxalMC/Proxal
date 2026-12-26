import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AuthManager } from '../src/auth/AuthManager';
import { DEFAULT_CONFIG } from '../src/types/config';

function makeConfig(offline: boolean, username = 'TestUser') {
  return { ...DEFAULT_CONFIG, auth: { username, offline } };
}

describe('AuthManager', () => {
  it('offline mode returns mock session with correct username', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-auth-test-'));
    try {
      const am = new AuthManager(makeConfig(true, 'OfflinePlayer'), tmpDir);
      const session = await am.getSession();
      expect(session.accessToken).toBe('proxal-offline');
      expect(session.selectedProfile.name).toBe('OfflinePlayer');
      expect(session.selectedProfile.id).toBeTruthy();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('offline mode returns different UUIDs each call', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-auth-test2-'));
    try {
      const am = new AuthManager(makeConfig(true), tmpDir);
      const s1 = await am.getSession();
      const s2 = await am.getSession();
      expect(s1.selectedProfile.id).not.toBe(s2.selectedProfile.id);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('online mode throws indicating to use mc.createClient directly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-auth-test3-'));
    try {
      const am = new AuthManager(makeConfig(false), tmpDir);
      await expect(am.getSession()).rejects.toThrow(/use mc\.createClient directly/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
