<img src="logo/proxal-logo.png" alt="Proxal" width="420">

Proxal is a Minecraft proxy written in TypeScript, for 1.8 to 26.4.1. It sits between your Minecraft client and any server. On its own it only connects you, passes everything on, and lets you switch servers without relaunching. Everything else is a [plugin](#plugins) that you turn on and off in the [dashboard](#dashboard) while you play.

> **Proxal is in alpha.** There can be bugs, and things may still change between versions. If you find a bug, please [report it](https://github.com/ProxalMC/Proxal/issues).

---

## Requirements

- **Docker** with Compose v2.24 or newer, on a 64-bit computer (`x86_64` or `aarch64`, so a Raspberry Pi needs a 64-bit system)
- A **Minecraft client from 1.8 to 26.4.1** (vanilla or any mod loader). Proxal does not translate between versions, so the server has to accept yours
- A **Microsoft account** for online mode (or [offline mode](#authentication) for offline-mode servers)

---

## Installation

Make a folder for Proxal, put [compose.yaml](compose.yaml) into it, and start it:

```bash
mkdir -p proxal/data
cd proxal
curl -O https://raw.githubusercontent.com/ProxalMC/Proxal/main/compose.yaml
docker compose up -d
```

Proxal listens on port `25565` and connects to Hypixel. Point your Minecraft client at the address of the computer it runs on, or at `localhost`.

A new installation has all plugins off. Type `/proxal dashboard` in the game to pick the ones you want.

Settings, login, plugin data and logs live in `data/`. That folder is all there is to back up. Create it yourself as above: if Docker has to, it belongs to root and Proxal stops with `EACCES: permission denied`. The same happens if your user id is not 1000 (`id -u`). Either way, `sudo chown -R 1000:1000 data` fixes it.

Optional settings go into a file called `.env` beside `compose.yaml`. Leave out what you do not use, since an empty key would replace the one you saved in Proxal:

```bash
# Stay on a fixed version. Default: latest, the newest state
#PROXAL_TAG=0.2.0
#HYPIXEL_API_KEY=
#URCHIN_API_KEY=
#SERAPH_API_KEY=
```

`docker compose logs -f` shows what Proxal is doing, `docker compose stop` stops it.

### Updating

Proxal looks for new versions when it starts and every 12 hours. If there is one, it says so in chat when you join. Smaller changes come out in between without a message. To get the newest state, run this in the folder with `compose.yaml`:

```bash
docker compose pull && docker compose up -d
```

This restarts Proxal, so do it between games. `data/` stays as it is. `docker image prune` removes the old versions afterwards.

To go back to an older version, set `PROXAL_TAG` in `.env` and run `docker compose up -d`. As long as it is set, the update command stays on that version.

To pass arguments such as `--offline`, add them to `compose.yaml` under `proxal:`:

```yaml
command: ["node", "dist/src/index.js", "--port", "25565", "--offline"]
```

---

## Configuration

Proxal reads `data/config.json`, and creates it the first time you change a setting in-game. To edit it by hand, stop Proxal first (`docker compose stop`) and start it again afterwards. A file with only the fields you want to change is enough:

| Field | Type | Default | Description |
|---|---|---|---|
| `listenPort` | `number` | `25565` | Port the proxy listens on. In Docker it is always `25565`; change the left number under `ports` in `compose.yaml` instead |
| `listenHost` | `string` | `"0.0.0.0"` | Bind address |
| `defaultServer` | `string` | `"hypixel"` | Server name to connect to on startup |
| `servers` | `ServerEntry[]` | `[{name:"hypixel",...}]` | Known servers list |
| `motd` | `string` | `"§f§lProxal\n§b→ §7{server}"` | What the server list shows. Takes `§` color codes, `\n` for the second line, and `{server}` for the name of the default server |
| `maxPlayers` | `number` | `1` | Max players shown in server list |
| `favicon` | `string\|null` | `null` | Path to a 64×64 PNG to show in the server list instead of Proxal's icon |
| `onlineCount` | `"real"\|"zero"\|number` | `"real"` | Online count in server list ping |
| `webSocket.enabled` | `boolean` | `false` | Enable WebSocket event stream on startup |
| `webSocket.port` | `number` | `8080` | WebSocket server port |
| `auth.username` | `string` | `"Player"` | Username for offline mode |
| `auth.offline` | `boolean` | `false` | Use offline (cracked) auth |
| `pluginDir` | `string` | `"plugins"` | Folder for [plugins of your own](#plugins-of-your-own), inside `data/` |
| `plugins` | `object` | `{}` | Which plugins are on. The dashboard writes this |
| `logLevel` | `"debug"\|"info"\|"warn"\|"error"` | `"info"` | Log verbosity |
| `unsafeMode` | `boolean` | `false` | Let plugins change movement, block and keep-alive packets too |
| `reconnect.enabled` | `boolean` | `true` | Auto-reconnect on upstream disconnect |
| `reconnect.maxAttempts` | `number` | `5` | Maximum reconnect attempts |
| `reconnect.initialDelayMs` | `number` | `2000` | Initial reconnect delay (doubles each retry) |
| `outgoing.enabled` | `boolean` | `true` | Pace the commands Proxal sends upstream itself |
| `outgoing.minGapMs` | `number` | `900` | Minimum spacing between two queued commands |
| `outgoing.jitterMs` | `number` | `250` | Extra random delay per drained command |
| `outgoing.burst` | `number` | `2` | Commands allowed back to back before pacing starts |
| `outgoing.dedupeWindowMs` | `number` | `2500` | An automatic command repeated inside this window is dropped |
| `outgoing.maxQueue` | `number` | `12` | Queue cap; past it automatic commands are dropped |
| `chat.prefix` | `string` | `"[Proxal]"` | Prefix for proxy-injected chat messages |
| `chat.color` | `string` | `"§7"` | Color code for prefix |

**Plugins** keep their settings in `data/config/<plugin>.json`. All of them are in the dashboard, with a short explanation each, so there is no need to edit these files.

---

## Whitelist

Only players on the whitelist can join. It cannot be switched off, but there is nothing to set up: **whoever joins first is put on it**, and everybody else is turned away until you let them in with `/proxal whitelist add <name>`. Everybody on it can change it too, so only add people you trust. This also goes for an installation from before there was a whitelist. If others can reach your Proxal, join right after you start or update it.

Proxal remembers the account and not just the name, so a new name changes nothing. In [offline mode](#authentication) nobody proves who they are, and the whitelist only compares names: anyone who knows yours gets in.

Taking somebody off the list does not sign their browser out of the dashboard. `/proxal dashboard logout` does that, for all browsers.

The list is in `data/whitelist.json`. If somebody else was faster, stop Proxal, delete that file, and start it again. If Proxal cannot read the file, it does not start.

---

## Switching Servers

Use in-game chat commands (type them in Minecraft chat):

```
/proxal server                    — list available servers
/proxal server hypixel            — switch to a server by name
/proxal addserver test mc.test.net:25565  — add a new server
/proxal removeserver test         — remove a server
```

---

## Plugins

`/proxal dashboard` opens the list. For each plugin it shows whether it is on, why it may not be running right now, what it is allowed to do, its settings and its latest errors. Switching takes effect at once, without a restart and without leaving the game. In the game, `/proxal plugins` lists them with switches as well, and `/proxal bw on` or `off` works with the command of any plugin.

| Plugin | Does | Minecraft | Runs on | Sends commands on its own |
|---|---|---|---|---|
| [BedWars](#bedwars-utilities) | Stats of the players in your game, ranks the enemy teams | 1.8 | Hypixel | `/who`, `/locraw` |
| [Blacklist](#blacklist) | Warns about players on Urchin's and Seraph's lists | 1.8 | Hypixel | `/pc` |
| [Anticheat](#anticheat) | Tells you who builds like a cheat | 1.8 | everywhere | `/wdr`, on Hypixel |
| Party | Switches your chat with your party, `/accept`, announces parties in the lobby | 1.8 | Hypixel | `/chat` |
| [Spotify](#spotify) | Shows what you listen to on the action bar | all | everywhere | `/pc`, on Hypixel |
| [Icons](#icon-pack) | Draws icons in chat, menus and the tab list | all | everywhere | |
| Name history | `/proxal nh <player>` shows past names | all | everywhere | |
| Aliases | Short commands of your own | all | everywhere | |
| Chat filter | Hides lines with a text you choose | all | everywhere | |
| BedWars queues | `/solos`, `/2s` and the like | 1.8 | Hypixel | |
| [Quick Buy](#quick-buy) | Copies the shop layout of any player, with your clicks | 1.8 | Hypixel | |
| TNT Tag | Fuse timer while you are it | 1.8 | Hypixel | |

Some servers do not allow every one of these. What you switch on is up to you.

### Which servers

Most of Proxal was written for Hypixel. On a server that does not know `/who` or `/wdr`, sending them is useless, and a stream of unknown commands gets accounts flagged for spam. So Proxal checks before every connection which plugins may run there, and separately which may send commands. The rest get to see nothing of that server and cannot send it anything.

Where a plugin runs is part of the plugin, set by whoever wrote it. The dashboard shows it, but it cannot be changed there. Hypixel means `hypixel.net` and everything below it.

A `/proxal` command of a plugin that is not active answers with the reason.

### Plugin store

The **Store** tab of the dashboard has the plugins of other players. It shows what each one may do before you install it. After that it is under **Plugins**, switched off, and can be removed there as well. Updates only come when you click on them, and the store says if a new version wants to do more than the one before.

They come from [community-plugins](https://github.com/ProxalMC/community-plugins), where you can submit yours. Every plugin there was checked and read by a person first. That is no guarantee, so look at what it may do.

A plugin you put into `data/plugins/` yourself is never replaced or removed by the store.

### Plugins of your own

Put the plugin's folder into `data/plugins/`. It shows up in the dashboard, switched off. [API.md](API.md) explains how to write one, and [examples/hello-plugin](examples/hello-plugin) is a small one that works.

Plugins run inside Proxal and are not locked in. Only install what you trust.

---

## Commands Reference

### The `/proxal` menu

`/proxal` opens a clickable menu laid out as a tree: the root lists every active plugin
with its state, a plugin lists its sections, and a section holds the actual
toggles and `[-]`/`[+]` steppers. Every screen has a breadcrumb (`Proxal › BedWars
› Team ranking`, each part clickable), `[« Back]` and `[✕ Close]`, and pushes
the previous chat up so only the current screen is in view.

While the menu is open, **server chat is held back** so it cannot scroll the menu
away. The action bar is left alone, and Proxal's own lines (alerts, stats) still
show. Parsers still see every line, so game detection, party invites and `/who`
keep working. The menu closes on `[✕ Close]`, after 30 seconds without a click,
or as soon as you type anything that isn't a `/proxal` command. The closing line
then offers `[Show N hidden messages]` to replay what was held (up to 200 lines).

| Command | Description |
|---|---|
| `/proxal` | Open the settings menu |
| `/proxal help` | Print every command as text |
| `/proxal menu close` | Close the menu and let server chat through again |
| `/proxal menu replay` | Show the server chat held back while the menu was open |
| `/proxal icons [on\|off]` | Icons from the Proxal pack or plain text; `on` offers the pack again |
| `/proxal icons manual` | Install the pack by hand: links the zip and draws the icons without asking the game |
| `/proxal system` | Servers, plugins, dashboard and re-auth as a menu screen |
| `/proxal server` | List all configured servers |
| `/proxal server <name>` | Switch to the named server (live, no relog) |
| `/proxal addserver <name> <host:port>` | Add a server to the list |
| `/proxal removeserver <name>` | Remove a server from the list |
| `/proxal plugins` | List the plugins, with switches |
| `/proxal plugins <id> on\|off` | Switch one of them |
| `/proxal reload <name>` | Hot-reload a specific plugin |
| `/proxal reload all` | Hot-reload all plugins |
| `/proxal dashboard` | Link and code for the [dashboard](#dashboard) |
| `/proxal dashboard logout` | Sign all your browsers out of the dashboard |
| `/proxal ws on` | Start the WebSocket event stream |
| `/proxal ws off` | Stop the WebSocket event stream |
| `/proxal reauth` | Force re-authentication with Microsoft |
| `/proxal whitelist` | List who may join |
| `/proxal whitelist add <name>` | Let a player join |
| `/proxal whitelist remove <name>` | No longer let them join. You cannot remove yourself |
| `/proxal party [config general\|counter]` | Open the party menu, or one section of it |
| `/proxal party on\|off` | Toggle chat-channel syncing with your party |
| `/proxal party counter on\|off` | Toggle party join/leave announcements |
| `/proxal party stats on\|off` | Toggle the stats lookup on an incoming party invite |
| `/proxal party accept [player]` | Accept a party invite (same as `/accept`) |
| `/accept [player]` | Accept the last party invite, or one from a named player |
| `/proxal alias` | List your aliases, with edit and delete buttons |
| `/proxal alias add <name> <command> [\| <command with {args}>]` | Create or overwrite an alias |
| `/proxal alias args <name> [command with {args}]` | Change only what `/name <text>` sends |
| `/proxal alias remove <name>` | Delete an alias |
| `/proxal ac` | Open the check overview (same as `/proxal ac config`) |
| `/proxal ac config` | Open the clickable settings menu |
| `/proxal ac on\|off` | Toggle the anticheat globally |
| `/proxal ac list` | List all checks with state and VL threshold |
| `/proxal ac <check> on\|off` | Toggle a single check |
| `/proxal ac lookup <player>` | Show a player's violations this session |
| `/proxal ac flush` | Clear all violations |
| `/proxal bw` | Open the BedWars menu |
| `/proxal bw config [general\|game\|stats\|ranking]` | Open the BedWars menu, or one section of it |
| `/proxal bw on\|off` | Toggle BedWars utilities |
| `/proxal bw setkey <key>` | Save your Hypixel API key |
| `/proxal bw stats <player>` | Full stat breakdown for one player |
| `/proxal bw who` | Run `/who` and rank the teams |
| `/proxal bw clearcache` | Drop every cached stat lookup |
| `/proxal bw private [on\|off\|auto]` | Show or pin whether this counts as a private game |
| `/proxal bw debug on\|off` | Log every chat line BedWars sees, for troubleshooting |
| `/proxal shop <player>` | Show a player's Quick Buy and hotbar, with a button to copy them |
| `/proxal shop` | Stop copying |
| `/proxal bl` | Open the blacklist menu |
| `/proxal bl config [general\|alerts\|badges\|party]` | Open the blacklist menu, or one section of it |
| `/proxal bl on\|off` | Toggle blacklist checks |
| `/proxal bl urchinkey <key>` | Save your Urchin API key |
| `/proxal bl seraphkey <key>` | Save your Seraph API key |
| `/proxal bl test` | Test both blacklist API keys |
| `/proxal bl check <player>` | Look one player up on both services |
| `/proxal bl clearcache` | Drop every cached blacklist lookup |
| `/proxal nh` | Open the name history menu |
| `/proxal nh <player>` | Show a player's name history |
| `/proxal nh amount <n>` | How many names one lookup prints |
| `/proxal nh on\|off` | Toggle name history lookups |
| `/proxal nh clearcache` | Drop every cached name history lookup |
| `/proxal sp` | What Spotify is showing right now |
| `/proxal sp config [general\|actionbar\|announce\|colors]` | Open the Spotify menu, or one section of it |
| `/proxal sp user <id>` | Read a Discord account's Spotify activity |
| `/proxal sp on\|off` | Toggle the Spotify line |
| `/proxal sp refresh` | Fetch the current track now |
| `/proxal <id>:<command>` | The command of one plugin, when two have the same |

---

## Anticheat

The anticheat plugin watches
every tracked player, accumulates violation levels per check, and sends a clickable chat
alert (click = `/wdr <player>`) once a check crosses its threshold. It never cancels or
modifies packets.

Two checks, both on block placement:

**ScaffoldA** validates placements geometrically rather than guessing from movement. A
vanilla client can only place a block by right-clicking a face of a block that already
exists, with the crosshair on that face, so the check reconstructs the face the placement
must have come from and measures whether the player was looking at it. Placements by the
proxy user are checked against the exact cursor position their own packet carries;
placements by observed players are recovered from world updates and attributed only when
exactly one player was close enough to have made them. Normal bridging — sprint and eagle
bridging included, which are indistinguishable from a cheat in movement data alone — is
left alone, because a legitimate client's crosshair really is on the block it clicks.

**FastPlaceA** flags a sustained placement rate no hand reaches. It is measured as a rate
over a one-second window rather than as the gap between two placements: a single short gap
proves nothing, since burst-clicking reaches 100 ms gaps and, for observed players, the
timestamps are packet arrivals that network jitter alone can bunch together. The default
ceiling of 12 per second sits well above real play — bridging is bounded by movement speed
at around five per second — and well below a scaffold mod placing every tick, which is 20.

`/proxal ac config` opens a clickable in-game menu: an overview page listing every check
with a toggle, and a detail page per check with `[-] value [+]` steppers for VL, cooldown,
alert buffer and auto-report. A `[Global settings]` page covers the grace period, rate
limit and auto-report caps. Every click is saved immediately and takes effect
on the next packet — no restart needed.

Numeric fields step through preset rungs so one click always lands on a sane value. Any
value is still valid in the file; a hand-edited off-ladder number snaps to the nearest
rung on the next click.

`autoWdr` is off by default and, when enabled, sends at most one report per player per
session.

---

## BedWars Utilities

`/proxal bw` adds Hypixel BedWars stat tooling, modelled on
[BedWars Utilities for Starfish Proxy](https://github.com/3xyy/BedWars-Utilities-a-Plugin-For-StafishProxy).
It reads chat and calls the Hypixel API; it never modifies gameplay packets.

Set a key first — `/proxal bw setkey <key>` (get one at https://developer.hypixel.net/), or
export `HYPIXEL_API_KEY`, which wins over the saved one so the key need never be written to
disk.

What it does:

- **Auto `/who`** — when a game starts it runs `/who` for you and swallows the reply,
  printing a **team threat ranking** instead: teams sorted by the mean of their players'
  normalised FKDR, stars and win/loss ratio. Before the scoreboard teams exist it falls
  back to a flat, threat-sorted roster. Game start is detected two ways, because neither
  covers everything: the classic *"Protect your bed…"* sentence, which the dream modes
  never print, and the divider-plus-mode-title banner (`Bed Wars`, `Bed Wars Rush`,
  `Bed Wars Lucky Blocks`, …). The request waits `autoWhoDelayMs` so Hypixel has answered
  and the scoreboard teams exist; raise it if a ranking ever comes back ungrouped.
- **Lobby stats** — off by default, to save requests: the first time anyone speaks in a pre-game lobby, their stat line
  appears. Repeat chatter is ignored.
- **Mention stats** — anyone who says your name gets a stat line, in any phase.
- **Tab list stats** — while a game runs, the same line is written onto tab list entries,
  each player as soon as their own lookup is in, and it stays until the game is over. In
  lobbies and queues the tab list is left alone. Switching it off puts the server's own names
  back rather than leaving the overrides until relog.
- **Best team on the action bar** — while a game runs, the strongest enemy team that is
  still in it is repainted once a second. Aliveness comes from the BedWars sidebar, so a
  team drops off the moment it is eliminated and the next-strongest one takes its place.
  A team behind its bed shows as its team name; once the bed is gone — and always in solo
  modes — the players still standing are named instead, in their team colour, with their
  stats and blacklist tags: a lone survivor gets the full stat line, several of them get a
  star badge and FKDR each. The kill feed decides who is left, capped by the survivor count
  the sidebar reports, and an elimination banner drops a team even if its row lingers.
  The bar itself belongs to [Actionbar.ts](src/core/Actionbar.ts), which is its only
  writer: modules hand it a segment and it joins them in priority order, so the best-team
  line stays in front and anything else — the Spotify track, say — queues up behind it.
  The server counts as one of those writers. Most modes outside BedWars keep their own
  text on the bar, and two repaints on one line only overwrite each other, so that line
  is swallowed and painted back in front of our segments instead — which is what makes
  the Spotify track (and anything else on the bar) readable in every Hypixel mode rather
  than only in BedWars. With nothing of our own to add, the mode's bar is left untouched.
- **Nothing in private games** — a private game is somebody's own lobby: the roster is a
  party, the stats behind it are beside the point, and a `/who` plus a full round of API
  lookups per game is spent on names you already know. Hypixel sends no flag for it, so
  it is worked out ([PrivateGame.ts](plugins/bedwars/PrivateGame.ts)) from the party's
  *"enabled Private Game"* message and from the size of the queue: a private one only has
  room for the party, so `(1/4)` in Doubles gives it away even if you joined the party
  after that message. Where 2, 8 or 12 seats could be either, Proxal asks `/locraw` once for
  the mode and hides the reply. The scoreboard also
  marks it with a `[P]` behind the server name, which covers a party that fills every seat and a reconnect. A player typing "private game" cannot switch the
  module off. Once recognised,
  everything passive stops: auto-`/who`, lobby and mention stats, the team ranking, the
  tab overrides (taken back down rather than left behind), the action bar and the
  blacklist badges that ride on them. Typed commands still work — `/proxal bw stats` and
  `/proxal bw who` were asked for. A
  private party stays private until it is switched back, left, disbanded or handed over;
  a single private game is forgotten when you leave its server. If your private games are worded
  differently, add the wording to *Marks of a private game* in the dashboard or pin the state by hand
  with `/proxal bw private on`; `/proxal bw private` alone reports what it currently thinks.
- **Game history** — every game you finish or leave is written down with its result, mode, map,
  time, kills, final kills, beds and deaths, who final killed you and which team won. The
  dashboard shows the last 50, and all of them stay on your computer, in
  `data/data/bedwars/data.db`. Going back with `/rejoin` continues the same entry. Private
  games are left out. While you are nicked, chat only has your nick, so those numbers show as `—`.
- **Nick handling** — a name with no Mojang profile or no Hypixel record shows as
  `[NICK]` and counts as mid-threat (50) in rankings, since unknown is not harmless.

When an API reports that no requests are left, Proxal waits for its next window instead of
running into the limit. Lookups are cached (30 minutes by default), so players you meet again are not looked up
every game, and concurrent lookups of the same name collapse into one request. After that
the stats are fetched again; if that fails, the old ones stand in for up to six hours. A
player whose lookup failed with nothing to fall back on is tried once more after a minute.
API problems produce a
single short warning per minute rather than a wall of errors.

**Troubleshooting:** if auto-`/who` or auto-stats stay silent, run `/proxal bw debug on`
and reproduce, then check `logs/proxal.log` for `[bedwars]` lines — one per incoming chat
message, plus the phase and whether it was swallowed. That shows exactly which line
Hypixel sent and why it did or didn't match, which is normally the fastest way to spot a
banner Hypixel has reworded. The setting is saved like any other, so remember to
`/proxal bw debug off` afterwards — left on, it logs every chat line indefinitely.

`/proxal bw config` opens a clickable menu covering every switch, the cache TTL, the team
cap and the three threat weights. The API key row uses `suggest_command`, so your key is
never echoed into chat. Weights are relative — they need not add up to 1.

**Which stats appear** is up to you: the menu's *Shown stats* row has a chip per field —
Stars, FKDR, Finals, WLR, Wins, BBLR, Beds, KDR, Streak — green when shown, grey when
hidden, one click to flip. Stars, FKDR, WLR, Beds and Streak are on by default. The
username is always shown, the on-screen order is fixed, and `/proxal bw stats <player>`
always prints the full breakdown regardless of these switches. Chat lines and tab list
entries both follow this one setting.

Turning *Own team* off hides your team from the ranking **and** you personally, including
from the flat roster shown before the scoreboard teams exist.

**Player names carry their scoreboard team colour** — the same red/blue/green/etc. Hypixel
already colours them with — in both the tab list and the team ranking's member lines
and team headers. A team with no colour set falls back to white. The flat roster (used
before scoreboard teams exist) has no team to colour by, so it stays uncoloured.

Chat parsing is pinned to Hypixel's current message formats; if Hypixel rewords the game
start banner or `/who` reply, [ChatParser.ts](plugins/_lib/ChatParser.ts) is the one file
to update.

---

## Blacklist

`/proxal bl` checks the names BedWars Utilities already sees against two community
blacklists — [Urchin](https://urchin.gg) (v3 API) and [Seraph](https://seraph.si) — and
emits **one merged alert per player**, however many services tagged them.

Set at least one key: `/proxal bl urchinkey <key>` or `/proxal bl seraphkey <key>`, or export
`URCHIN_API_KEY` / `SERAPH_API_KEY`, which win over the saved ones. Either key alone works;
`/proxal bl test` reports on each one in turn.

What it does:

- **Alerts on `/who`** — every name from the `ONLINE:` line is looked up and each tagged
  player gets one clickable line: `BL Cheater [S][BC]`. Hovering lists every tag with its
  source, reason, tagger and age; clicking pastes a summary into the chat box. Alerts are
  held back `alerts.delayMs` (500ms by default) so the BedWars stat lines land first.
- **Lobby chat checks** — off by default, to save requests: anyone who talks in a pre-game
  lobby is checked too. Whoever says your name is always checked.
- **Tab badges** — tagged players carry their badge run on their tab entry, appended to
  the BedWars stat line when *Stats in the tab list* is on, and drawn on their own when it is
  off. Untagged players are never touched in that second mode. Only shown while a BedWars game is
  actually running (see below).
- **Chat badges** (`chatTags`) — a tagged name gets its badge run appended on the lines
  the proxy prints itself: BedWars stat lines and the `/who` ranking. Hypixel's own
  messages are left untouched. Badging those as well (kill feed, bed breaks, their own
  chat) meant replacing the packet with a plain-text reconstruction of the line, which
  dropped every click and hover event the original carried — "Click to view X's
  Inventory" and the like — so it is gone.

  **Tab badges and the `/who` ranking only apply while a BedWars game
  is actually in progress** — not in a lobby or queue, where every name would otherwise
  carry a badge. Two things bypass this and always show a tag: `/proxal bw stats <player>`,
  and a tagged player's stat line from talking in a pre-game lobby or mentioning your
  name — both are either an explicit ask or already tied to one specific player, so
  there is no clutter risk either way.
- **Party chat forwarding** — off by default. When on, serious tags (not cautions or
  annoylist entries) are forwarded to `/pc`, one message at a time on a timer, since
  Hypixel drops messages sent back to back.

One `/who` costs a single batched Urchin request plus one Seraph request per player;
results are cached for 30 minutes and each player is only alerted about once per 10
minutes. If one service fails the other's tags are still shown, and API problems produce
one short warning per minute.

Alerts, `/proxal bl check` and party forwarding work without the BedWars plugin. Tab badges and
lobby chat checks need it switched on, because it is what knows whether a game is running. If
you only want the badges, keep it on and turn its own settings off. Tag writes are deliberately not implemented — use the Urchin bot or
Seraph's Discord for that; the proxy only ever reads.

---

## Quick Buy

`/proxal shop <player>` shows how somebody has set up their BedWars shop: the 21 slots of Quick Buy
and the hotbar. It uses the Hypixel API key of the BedWars plugin, which has to be on.

`[Copy]` then leads you through the menus in the BedWars lobby (Game Settings, then Edit Quick Buy
and Hotbar Manager). An emerald block marks what to click on next, and what is already right is
left out. Slots that the other player leaves empty in Quick Buy stay the way you have them.

Proxal never clicks for you, since Hypixel does not want macros. The marks are only on your screen:
your clicks reach the server as if they were not there.

---

## Icon pack

Proxal draws its badges, stat labels, menu entries and the Spotify line with icons of its
own. Nothing has to be installed: with the Icons plugin on, once you are in the world the proxy offers the game a
small resource pack, the way a server would. Accept it once and the game remembers.

Icons only show after the game has reported the pack as loaded. Until then, and if you
decline it, everything stays text such as `[CC]`. If you declined by accident, edit the
server in your server list and set *Server Resource Packs* to *Enabled*. `/proxal icons off`
goes back to text and stops the offer.

If the game never asks, `/proxal icons manual` links the zip on Proxal's own port
(`http://<address>:25565/proxal-icons.zip`). Put it into `.minecraft/resourcepacks` and switch
it on under *Options > Resource Packs*. Proxal then draws the icons without waiting for an
answer, so without the pack you would see wrong characters. `/proxal icons on` goes back to
the automatic offer. The log says when the pack was offered and what the game answered.

How to read them:

- **The shape says what it is** — a skull is a cheater, a crosshair a sniper, the mask a
  nicked player.
- **A dimmed right half means suspected** (closet cheater, possible sniper), a line
  underneath means confirmed.
- **The colour says how bad it is**, as it did for the text badges.
- On stat lines the sword stands for final kills, the trophy for wins, the bed for beds
  broken and the flame for the winstreak.

Good to know: the game reloads its textures when it gets the pack, so it freezes briefly
after joining. Before 1.20.3 it holds one server pack at a time, so a server that sends its own replaces
Proxal's; `/proxal icons on` offers ours again. The game downloads the
pack from Proxal over the port it is already connected to, so it works across your network
as well. Icons are never sent to the server.

To change an icon, edit its pixels in [icons/icons.txt](icons/icons.txt) and run
`python3 tools/build-font-page.py` (needs Pillow), which updates the pack and the
[design system](dashboard/design/README.md). For a pack of your own, the
plugin's settings map each name to its character; without a character that icon stays text.

---

## Spotify

`/proxal sp` keeps whatever your Discord account is listening to **on the action bar,
behind the BedWars best-team line** — the bar is a single line, so "under" means the
segment after it. With no game running the track has the bar to itself. It shows in every
Hypixel mode: where the mode writes its own action bar, that line is kept and the track
follows it.

The data comes from [Lanyard](https://github.com/Phineas/lanyard), which mirrors Discord
presence over plain HTTP — no Spotify login, no OAuth, nothing to authorise. Two things
are needed for it to see you: your Discord account has to be in
[discord.gg/lanyard](https://discord.gg/lanyard), and Discord itself has to be showing
the Spotify activity (Settings → Connections → Spotify, *Display current activity*).

```
/proxal sp on                        — switch the plugin on
/proxal sp user 123456789012345678   — your Discord user ID
/proxal sp                           — status: user, poll interval, current track, bar line
/proxal sp refresh                   — fetch now instead of waiting for the next poll
/proxal sp config                    — the clickable settings menu
```

Copy the ID out of Discord with *Developer Mode* on (Settings → Advanced), then right-click
your name → *Copy User ID*. It is the long number, not your handle.

What it can do, all off unless you turn it on:

- **Action bar** — layout (song/artist and their order), separator glyph, an optional
  prefix, the album name, a colour per field, and an idle line for when nothing plays.
- **Chat announcements** — the new track printed in your own chat, once per track;
  optionally a line when playback stops. Nobody else sees these.
- **`!song` in party chat** — anyone in your party who writes `!song` gets an answer sent
  to `/pc`, fetched fresh so it names the track actually playing rather than the last
  poll's. Rate-limited to one answer every 2.5 seconds.

Lanyard is polled every 15 seconds by default (5 is the floor). A failed poll keeps the
last track on the bar rather than blanking it, and problems produce one short warning per
minute — a 404 says the account is not in Lanyard's Discord, which is the usual cause.

---

## WebSocket Event Stream

Enable via `/proxal ws on` in-game or set `webSocket.enabled: true` in config.

Connect with any WebSocket client:

```bash
wscat -c "ws://127.0.0.1:8080/?token=<token>"
```

The stream is for other programs on the same machine: it only accepts connections from there
that carry the token. Proxal writes a new one to `dashboard/token.js` every time the stream
starts. Inside the Docker container it cannot be reached. To look at chat and logs yourself, use
the [dashboard](#dashboard).

Events are JSON objects with a `type` field:

| type | Fields | Description |
|---|---|---|
| `connected` | `version` | Sent on connection |
| `connect` | `clientAddress` | Minecraft client connected to proxy |
| `disconnect` | `reason` | Client or upstream disconnected |
| `serverSwitch` | `from`, `to` | Live server switch completed |
| `chat` | `direction`, `message`, `position` | Chat in either direction, flattened to §-codes |
| `connecting` | `server`, `host` | A connection to a server is about to open |
| `pluginReload` | `pluginName` | Plugin was hot-reloaded, by command or by the file watcher |
| `authRequired` | `userCode`, `verificationUri` | MSA device code flow started |
| `authComplete` | `username` | Authentication succeeded |
| `violation` | `player`, `check`, `vl` | From the anticheat plugin: an alert went out (rate-limited ones are not reported) |

Other plugins can add events of their own.

A chat line that a plugin cancelled — a chat filter, say — never reaches the stream:
the handler that feeds it is registered behind every other chat handler on purpose.

---

## Dashboard

Type `/proxal dashboard` in-game and click the link. The page shows

- **Plugins**: everything about your [plugins](#plugins), with switches and settings. Saved
  API keys are never sent to the page, it only shows that there is one.
- **Chat** as the game shows it, in the game's own colours, with the lines Proxal adds. Action
  bar and `/proxal` menus are left out.
- **Logs**: what Proxal and its plugins write to the log.
- **Events**: connects, server switches, plugin reloads and the like.

Plugins can bring a tab along, which is there while they are switched on:

- **BedWars Game** (BedWars): the enemy teams still in your game, strongest first, with stars, FKDR, WLR,
  threat and blacklist tags of the players they have left. It is ranked like the action bar, and
  stays empty in a private game while Proxal is quiet there. With team ranking and the action bar
  both switched off, Proxal looks nobody up and only the team names are left. Phones leave out WLR.
  Below are your last 50 games, see [Game history](#bedwars-utilities).
- **Anticheat**: every alert that went out.

It also shows the Microsoft code while a sign-in is waiting. A page that was just opened gets the
last 500 chat and log lines since Proxal started. The tabs with lines share one filter.

There is no port to open: Proxal answers on its Minecraft port, so the dashboard is at the address
you enter in Minecraft, with `http://` in front.

**Signing in.** The link holds a code that works once, within five minutes. On a phone or another
computer, open the address and type the code. The browser then stays signed in, also after a
restart or an update. `/proxal dashboard logout` signs all browsers out.

**Who sees what.** The dashboard belongs to your Proxal, not to one Minecraft account. A browser that is
signed in stays so whichever account you play with, sees everything, and can change everything. Anyone
who can join your Proxal can also get a code with `/proxal dashboard`, so only let people in you would trust
with that. In [offline mode](#authentication) names are not even checked.

The connection is not encrypted. That is fine at home. If your Proxal can be reached from the
internet, so can the sign-in page, and whoever sits on the way could read along.

The look is described in the [design system](dashboard/design/README.md).

---

## Authentication

Proxal uses Microsoft device-code flow (MSA) for online mode:

1. On first connection, the game chat shows a link and a code. On versions newer than 1.8 they are on the screen that ends the connection, so join again once you are done. Run from source, Proxal also opens the link in your browser.
2. Open the link and enter the code.
3. Proxal caches the token in `data/auth_cache/<name>/` and auto-refreshes it after ~89 minutes.
4. To force re-authentication: `/proxal reauth` in chat.

Rate limiting: at most 2 auth calls per 20-second window.

Use `--offline` or set `"auth.offline": true` for cracked/offline servers.

---

## Development

Needs Node.js 22 or newer.

```bash
npm ci
npm run dev
```

Run this way, Proxal keeps its files in the repo folder instead of `data/`, and does not look for updates.

| Script | What it does |
|---|---|
| `npm run dev` | Run from source with tsx |
| `npm run build` | Compile TypeScript to `dist/`, started with `node dist/src/index.js` |
| `npm test` | Vitest, once |
| `npm run lint` | ESLint (flat config in `eslint.config.mjs`) |

### Releasing

GitHub Actions tests every pull request and builds the image for both platforms. Every push to `main` becomes `:latest`, which is what everybody gets. The title of the merged pull request decides whether it is a release too:

| Title starts with | Example |
|---|---|
| `feat:` | 0.2.1 becomes 0.3.0 |
| `fix:` | 0.2.1 becomes 0.2.2 |
| anything else | No release |

A release stays available under its number, is listed under [Releases](https://github.com/ProxalMC/Proxal/releases), and is what Proxal tells its players about. The number comes from the last tag. The one in `package.json` is only filled in for the image, so run from source Proxal shows an old one.

## License

[GPL-3.0](LICENSE). The font Monocraft in `dashboard/design/fonts` is under the [SIL Open Font License](dashboard/design/fonts/OFL.txt).

Proxal is not affiliated with Mojang, Microsoft or Hypixel.
