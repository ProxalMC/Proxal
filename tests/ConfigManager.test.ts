import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ConfigManager } from '../src/config/ConfigManager';
import { DEFAULT_CONFIG } from '../src/types/config';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxal-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('ConfigManager', () => {
  it('1. loading from non-existent path returns DEFAULT_CONFIG', () => {
    const cm = new ConfigManager(tmpDir);
    const config = cm.load();
    expect(config).toEqual(DEFAULT_CONFIG);
  });

  it('2. save then load round-trips the full config correctly', () => {
    const cm = new ConfigManager(tmpDir);
    const modified = { ...DEFAULT_CONFIG, listenPort: 12345, logLevel: 'debug' as const };
    cm.save(modified);
    const loaded = cm.load();
    expect(loaded).toEqual(modified);
  });

  it('3. loading partial JSON merges missing fields from defaults', () => {
    const cm = new ConfigManager(tmpDir);
    const configPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ listenPort: 9999 }));
    const loaded = cm.load();
    expect(loaded.listenPort).toBe(9999);
    expect(loaded.listenHost).toBe(DEFAULT_CONFIG.listenHost);
    expect(loaded.servers).toEqual(DEFAULT_CONFIG.servers);
    expect(loaded.reconnect).toEqual(DEFAULT_CONFIG.reconnect);
  });

  it('4. getPluginConfigPath returns correct path', () => {
    // Beside config.json, wherever Proxal was started from: in a container only that folder survives an update.
    const cm = new ConfigManager(tmpDir);
    const p = cm.getPluginConfigPath('myplugin');
    expect(p).toBe(path.join(tmpDir, 'config', 'myplugin.json'));
  });

  it('5. getPluginDataDir returns correct path', () => {
    const cm = new ConfigManager(tmpDir);
    const p = cm.getPluginDataDir('myplugin');
    expect(p).toBe(path.join(tmpDir, 'data', 'myplugin'));
    expect(fs.existsSync(p)).toBe(true);
  });

  it('6. loadFavicon with valid 64x64 PNG returns base64 data-URI', () => {
    // Minimal valid 64x64 PNG
    const cm = new ConfigManager(tmpDir);
    const pngPath = path.join(tmpDir, 'icon.png');
    // Write a real minimal 64x64 PNG binary
    const png = createMinimal64x64PNG();
    fs.writeFileSync(pngPath, png);
    const result = cm.loadFavicon(pngPath);
    expect(result).not.toBeNull();
    expect(result).toMatch(/^data:image\/png;base64,/);
  });

  it('7. loadFavicon with non-PNG file returns null', () => {
    const cm = new ConfigManager(tmpDir);
    const filePath = path.join(tmpDir, 'notapng.txt');
    fs.writeFileSync(filePath, 'hello world');
    const result = cm.loadFavicon(filePath);
    expect(result).toBeNull();
  });

  it('8. loadFavicon with non-existent path returns null', () => {
    const cm = new ConfigManager(tmpDir);
    const result = cm.loadFavicon(path.join(tmpDir, 'nope.png'));
    expect(result).toBeNull();
  });

  it('9. all new ProxalConfig fields round-trip correctly', () => {
    const cm = new ConfigManager(tmpDir);
    const custom = {
      ...DEFAULT_CONFIG,
      motd: '§cTest Proxy',
      favicon: null,
      maxPlayers: 5,
      onlineCount: 3 as const,
      reconnect: { enabled: false, maxAttempts: 3, initialDelayMs: 1000 },
      chat: { prefix: '[TEST]', color: '§a' },
      unsafeMode: true,
    };
    cm.save(custom);
    const loaded = cm.load();
    expect(loaded.motd).toBe('§cTest Proxy');
    expect(loaded.maxPlayers).toBe(5);
    expect(loaded.onlineCount).toBe(3);
    expect(loaded.reconnect).toEqual({ enabled: false, maxAttempts: 3, initialDelayMs: 1000 });
    expect(loaded.chat).toEqual({ prefix: '[TEST]', color: '§a' });
    expect(loaded.unsafeMode).toBe(true);
  });
});

// Creates a minimal 64x64 PNG buffer (valid signature + IHDR, CRC not validated by our checker)
function createMinimal64x64PNG(): Buffer {
  // PNG signature
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk: width=64, height=64, bitDepth=8, colorType=2 (RGB)
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(64, 0);  // width
  ihdrData.writeUInt32BE(64, 4);  // height
  ihdrData[8] = 8;   // bit depth
  ihdrData[9] = 2;   // color type RGB

  const ihdrChunk = buildChunk('IHDR', ihdrData);

  // IEND chunk
  const iendChunk = buildChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([sig, ihdrChunk, iendChunk]);
}

function crc32(buf: Buffer): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildChunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii');
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(data.length, 0);

  const crcData = Buffer.concat([typeBuffer, data]);
  const crc = crc32(crcData);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc, 0);

  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

describe('config file safety', () => {
  it('replaces the old default MOTD, and no other', () => {
    const cm = new ConfigManager(tmpDir);
    for (const [motd, loaded] of [['§6Proxal §7Proxy', DEFAULT_CONFIG.motd], ['§6Mine', '§6Mine']]) {
      fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify({ motd }));
      expect(cm.load().motd).toBe(loaded);
    }
  });

  it('keeps an unreadable config.json aside instead of losing it on the next save', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cm = new ConfigManager(tmpDir);
    fs.writeFileSync(path.join(tmpDir, 'config.json'), '{"bedwars":{"hypixelApiKey":"KEEPME"},}');
    cm.save(cm.load());
    const backup = fs.readdirSync(tmpDir).find(f => f.startsWith('config.json.broken-'));
    expect(backup).toBeDefined();
    expect(fs.readFileSync(path.join(tmpDir, backup!), 'utf8')).toContain('KEEPME');
    expect(fs.statSync(path.join(tmpDir, backup!)).mode & 0o777).toBe(0o600);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('writes config.json readable only by its owner and leaves no temp file', () => {
    const cm = new ConfigManager(tmpDir);
    cm.save(cm.load());
    expect(fs.statSync(path.join(tmpDir, 'config.json')).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(tmpDir)).toEqual(['config.json']);
  });

  it('never saves command-line overrides', () => {
    const cm = new ConfigManager(tmpDir);
    const config = cm.load();
    cm.applyOverrides(config, { port: 1234, offline: true, unsafeMode: true });
    expect([config.listenPort, config.auth.offline, config.unsafeMode]).toEqual([1234, true, true]);

    config.motd = 'changed in game';
    cm.save(config);
    expect(cm.load()).toEqual({ ...DEFAULT_CONFIG, motd: 'changed in game' });
    // The running proxy keeps the flags.
    expect(config.auth.offline).toBe(true);
  });
});
