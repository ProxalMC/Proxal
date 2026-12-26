// Loaded with --require into a real Proxal process: answers for every web service it asks, and nothing leaves the machine.
const fs = require('fs');

const uuidOf = name => Buffer.from(name.toLowerCase().padEnd(16, '_')).toString('hex').replace(/^(.{12})./, '$14');
const nameOf = uuid => Buffer.from(uuid.replace(/-/g, '').replace(/^(.{12})./, '$16'), 'hex').toString().replace(/_+$/, '');

const ANSWERS = [
  [/api\.mojang\.com\/users\/profiles\/minecraft\/(\w+)/, m => ({ id: uuidOf(m[1]), name: m[1] })],
  [/api\.hypixel\.net\/v2\/player\?uuid=(\w+)/, () => ({
    success: true,
    player: { achievements: { bedwars_level: 100 }, stats: { Bedwars: { final_kills_bedwars: 500, final_deaths_bedwars: 100, wins_bedwars: 60, losses_bedwars: 40 } } },
  })],
  [/api\.urchin\.gg\/v3\/players/, (_m, init) => ({
    players: Object.fromEntries(JSON.parse(init.body).uuids.map(uuid => [uuid, nameOf(uuid).startsWith('cheat') ? [{ tag_type: 'confirmed_cheater', reason: 'caught' }] : []])),
  })],
  [/api\.lanyard\.rest/, () => ({
    success: true, data: { listening_to_spotify: true, spotify: { track_id: 't', song: 'Song', artist: 'Artist', album: 'Album' } },
  })],
];

globalThis.fetch = async (url, init = {}) => {
  fs.appendFileSync(process.env.FAKE_WEB_LOG, `${url}\n`);
  for (const [pattern, answer] of ANSWERS) {
    const match = pattern.exec(String(url));
    if (match) return new Response(JSON.stringify(answer(match, init)), { status: 200 });
  }
  return new Response(JSON.stringify({ code: 200, history: [{ name: 'First' }, { name: 'Second', changedToAt: '2021-04-01' }] }), { status: 200 });
};

// Hypixel is on this machine.
const dns = require('dns');
const { lookup } = dns;
dns.lookup = (host, options, callback) => lookup(host === 'mc.hypixel.net' ? '127.0.0.1' : host, options, callback);
