import { describe, it, expect, vi } from 'vitest';
import open from 'open';

// The real one opens a Microsoft login tab on whoever runs the tests.
vi.mock('open', () => ({ default: vi.fn(() => Promise.resolve()) }));

// Minimal fake downstream client
function makeDownstream() {
  const written: Array<{ name: string; data: Record<string, unknown> }> = [];
  return {
    write: vi.fn((name: string, data: Record<string, unknown>) => {
      written.push({ name, data });
    }),
    written,
    on: vi.fn(),
    end: vi.fn(),
    socket: { remoteAddress: '127.0.0.1' },
    username: 'TestUser',
  };
}

// We test spawnAuthWorld by extracting the logic into a helper we can call directly.
// Since it's private, we cast to any.
describe('ProxyCore.spawnAuthWorld', () => {
  it('writes login and position packets, then chat messages', async () => {
    const { ProxyCore } = await import('../src/core/ProxyCore');
    const { PacketBus } = await import('../src/core/PacketBus');
    const { GameStateTracker } = await import('../src/core/GameStateTracker');
    const { AuthManager } = await import('../src/auth/AuthManager');
    const { DEFAULT_CONFIG } = await import('../src/types/config');
    const os = await import('os');
    const path = await import('path');
    const fs = await import('fs');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-authtest-'));
    try {
      const config = { ...DEFAULT_CONFIG, auth: { username: 'TestUser', offline: false } };
      const bus = new PacketBus(false);
      const tracker = new GameStateTracker();
      const auth = new AuthManager(config, tmpDir);
      const { Logger } = await import('../src/utils/Logger');
      const logger = new Logger(tmpDir);
      const proxy = new ProxyCore(config, bus, tracker, auth, tmpDir, logger, { admit: () => true });

      const client = makeDownstream();
      // Inject downstream
      (proxy as unknown as Record<string, unknown>)['downstream'] = client;

      // Call private method
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (proxy as any).spawnAuthWorld({
        verification_uri: 'https://microsoft.com/devicelogin',
        user_code: 'ABC-1234',
      });

      // Should have set inAuthWorld = true
      expect((proxy as unknown as Record<string, unknown>)['inAuthWorld']).toBe(true);

      await vi.waitFor(() => expect(open).toHaveBeenCalledWith('https://microsoft.com/devicelogin'));

      // login packet
      const loginPkt = client.written.find(p => p.name === 'login');
      expect(loginPkt).toBeDefined();
      expect(loginPkt!.data['gameMode']).toBe(1);

      // position packet
      const posPkt = client.written.find(p => p.name === 'position');
      expect(posPkt).toBeDefined();

      // at least 3 chat packets (explanation, uri, code)
      const chatPkts = client.written.filter(p => p.name === 'chat');
      expect(chatPkts.length).toBeGreaterThanOrEqual(3);

      // uri and code appear somewhere in chat messages
      const chatTexts = chatPkts.map(p => JSON.stringify(p.data));
      expect(chatTexts.some(t => t.includes('microsoft.com/devicelogin'))).toBe(true);
      expect(chatTexts.some(t => t.includes('ABC-1234'))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('ProxyCore.triggerReauth', () => {
  it('deletes auth cache dir, sets forceReauth, and kicks the client', async () => {
    const { ProxyCore } = await import('../src/core/ProxyCore');
    const { PacketBus } = await import('../src/core/PacketBus');
    const { GameStateTracker } = await import('../src/core/GameStateTracker');
    const { AuthManager } = await import('../src/auth/AuthManager');
    const { DEFAULT_CONFIG } = await import('../src/types/config');
    const os = await import('os');
    const path = await import('path');
    const fs = await import('fs');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-reauth-'));
    try {
      const config = { ...DEFAULT_CONFIG, auth: { username: 'TestUser', offline: false } };
      const bus = new PacketBus(false);
      const tracker = new GameStateTracker();
      const auth = new AuthManager(config, tmpDir);
      const { Logger } = await import('../src/utils/Logger');
      const logger = new Logger(tmpDir);
      const proxy = new ProxyCore(config, bus, tracker, auth, tmpDir, logger, { admit: () => true });

      const client = makeDownstream();
      (proxy as unknown as Record<string, unknown>)['downstream'] = client;
      (proxy as unknown as Record<string, unknown>)['currentUsername'] = 'TestUser';

      // Create a fake cache dir to be deleted
      const cacheDir = path.join(tmpDir, 'auth_cache', 'TestUser');
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, 'token.json'), '{}');
      expect(fs.existsSync(cacheDir)).toBe(true);

      proxy.triggerReauth();

      // Cache deleted
      expect(fs.existsSync(cacheDir)).toBe(false);
      // forceReauth set
      expect((proxy as unknown as Record<string, unknown>)['forceReauth']).toBe(true);
      // Client kicked
      expect(client.end).toHaveBeenCalledOnce();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not throw if cache dir does not exist', async () => {
    const { ProxyCore } = await import('../src/core/ProxyCore');
    const { PacketBus } = await import('../src/core/PacketBus');
    const { GameStateTracker } = await import('../src/core/GameStateTracker');
    const { AuthManager } = await import('../src/auth/AuthManager');
    const { DEFAULT_CONFIG } = await import('../src/types/config');
    const os = await import('os');
    const path = await import('path');
    const fs = await import('fs');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-reauth2-'));
    try {
      const config = { ...DEFAULT_CONFIG, auth: { username: 'Ghost', offline: false } };
      const bus = new PacketBus(false);
      const tracker = new GameStateTracker();
      const auth = new AuthManager(config, tmpDir);
      const { Logger } = await import('../src/utils/Logger');
      const logger = new Logger(tmpDir);
      const proxy = new ProxyCore(config, bus, tracker, auth, tmpDir, logger, { admit: () => true });

      (proxy as unknown as Record<string, unknown>)['currentUsername'] = 'Ghost';

      expect(() => proxy.triggerReauth()).not.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
