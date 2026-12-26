# Writing a plugin

Everything Proxal does besides connecting is a plugin, and the ones that come with it use nothing but what is described here. [examples/hello-plugin](examples/hello-plugin) is a small one to start from.

The exact signatures, with a comment on each, are in [src/plugin/api.ts](src/plugin/api.ts). This page explains how the parts belong together.

## Getting started

Copy `examples/hello-plugin` into `data/plugins/` and restart Proxal, or switch it on right away: Proxal notices new folders by itself. Then turn on **Hello** in the dashboard, or type `/proxal hello on`. Whenever you save a file, the plugin is reloaded.

Once it is done, submit it to [community-plugins](https://github.com/ProxalMC/community-plugins#submitting-yours), and everybody can install it from the store in the dashboard.

```
hello-plugin/
  manifest.json         required
  index.js              required
  config.schema.json    its settings
  dashboard/tab.js      its tab in the dashboard, with tab.css if it needs one
```

- The folder has the name of the plugin's `id`. Folders that start with `_` or `.` are skipped.
- Plugins are CommonJS. TypeScript has to be compiled to `index.js`; only when Proxal runs from source is an `index.ts` loaded as it is.
- A plugin imports nothing from Proxal. Everything comes through `api`, including the helpers in `api.util`. For types, use `import type`, which leaves nothing behind in the JavaScript.
- With two plugins of the same `id`, the bundled one is used. The dashboard shows the other one with the reason.

**A plugin is not locked in.** It runs inside Proxal and can do whatever Proxal can do, on your computer and with your account. The permissions keep honest plugins from doing things by accident and tell you what one is for. They do not stop malicious code, so only install what you trust.

## The manifest

Proxal reads and checks it before any code of the plugin runs. If something is wrong, the plugin is not loaded and the dashboard says why.

| Field | | |
|---|---|---|
| `id` | required | `a-z`, `0-9` and `-`, up to 32 characters |
| `name`, `description`, `author` | required | For the dashboard |
| `version` | required | Like `1.0.0` |
| `apiVersion` | required | `1`. Goes up when a change to the API would break plugins |
| `dependencies` | required | Ids of plugins this one cannot do without. It is only active while they are |
| `optionalDependencies` | | Loaded first where they exist |
| `minecraftVersions` | required | `["*"]`, or for example `["1.8", "1.20.1"]`. `1.8` means every 1.8.x |
| `servers` | `["*"]` | Where the plugin may run |
| `commandServers` | like `servers` | Where it may send commands, if that is not everywhere it runs |
| `permissions` | required | See below |
| `commands` | | See [Commands](#commands) |
| `tab` | | Title of its dashboard tab. Needs `dashboard/tab.js` |

**Servers** are host names. `*.example.com` is `example.com` and everything below it, `*` is every server, and `!` in front leaves a server out: `["*", "!play.example.com"]`. Players see both lists in the dashboard, but cannot change them.

**Permissions.** Using something without its permission throws an error.

| Permission | Allows |
|---|---|
| `packets:read` | `api.packets.on` |
| `packets:modify` | Changing and blocking packets there |
| `packets:raw` | `onRaw` and `sendRaw` |
| `client:send` | Everything that shows up in the game: chat, menus, titles, action bar, packets |
| `server:send` | Sending the server packets other than chat |
| `server:commands` | Sending a command in answer to something the player typed |
| `server:auto-commands` | Sending commands at any time |
| `web` | `api.web`, answering web requests on the Minecraft port |

A plugin with `server:auto-commands` has to name the servers it does that on, in `servers` or `commandServers`. With `*` in both, it is not loaded.

## When its code runs

```js
module.exports.default = class {
  onLoad(base) {}   // switched on
  onEnable(api) {}  // the player is on a server and a version the plugin is for
  onDisable() {}    // not any more
  onUnload() {}     // switched off, or Proxal stops
};
```

All four are optional. `onEnable` and `onDisable` can come any number of times in between, because Proxal checks before every connection whether the plugin may run there. If not, none of its handlers exist while the player is on that server.

- `onLoad` gets the part of the API that works without a player: `manifest`, `config`, `logger`, `db`, `dataDir`, `util`, `dashboard`, `web`, `glyphs` and `switchOff`.
- `onEnable` gets a new `api` each time, with all of it. Register everything before the first `await`. The plugin may be switched on in the middle of a game: `api.server.joined` is true then, and `api.state` knows what happened so far.
- When it ends, Proxal removes everything that was registered through `api`: handlers, commands, timers, tasks, action bar, names in the tab list, commands that were still waiting to be sent. The old `api` does nothing from then on, so an answer from the web that comes too late cannot send anything.
- `onDisable` is for what Proxal cannot know about, such as entities you made the game show. It can still send to the game, but not to the server.
- Fields of the class last from `onLoad` to `onUnload`. State that belongs to one connection goes into `onEnable`, and is reset on `serverChange` if the plugin stays active across servers.

Use `api.timers` and `api.tasks` rather than `setInterval`. Proxal does not stop timers and sockets you open yourself; close those in `onDisable`.

**Errors.** Proxal catches what a plugin throws, also in timers, promises and sockets. It is logged and shown in the dashboard, and the game goes on. After five errors within a minute the plugin is switched off, with the reason next to it. Nothing can interrupt an endless loop, though: it freezes Proxal.

## Packets

```js
api.packets.on('s2c', 'chat', (event) => {
  if (event.data.message.includes('spam')) event.cancel();
}, 90);
```

The direction is `'s2c'` from the server or `'c2s'` from the game, and `'*'` as the name stands for every packet. Names and fields are those of [minecraft-protocol](https://github.com/PrismarineJS/minecraft-data) for the player's version. Chat is the exception: it is `chat` with `message` and `position` on every version.

- **Order.** The lowest priority goes first, and 0 is the default. At the same priority it is the smaller plugin id, no matter in which order they were switched on.
- **Blocking.** After `event.cancel()` nobody further back sees the packet: no other plugin, not the `chat` event, not the dashboard.
- **Changing.** Assign to `event.data`, and everybody behind gets the changed version. A packet nobody touched is passed on byte for byte.
- **Waiting.** If the handler returns a promise, the packet and all behind it wait, for one second at most. More than that counts as an error.
- **`event.canModify`** is false for movement, block and keep-alive packets, because changing those gets players kicked, and for chat that another player signed (1.19 and newer). `"unsafeMode": true` in `config.json` lifts the first kind.

`api.client.send(name, data)` and `api.server.send(name, data)` send packets of your own. They go past the handlers of all plugins. One that does not fit the protocol throws instead of disconnecting the player. `onRaw` and `sendRaw` work with the bytes, packet id first.

**Commands to the server** go through `api.server.command('/hub')`. Proxal spaces them out for all plugins together, since a burst gets players kicked, and drops repeats. It returns `false`, and sends nothing, on servers the plugin may not send commands to.

## Events

`api.events.on(name, handler)`:

| Event | |
|---|---|
| `join` | The server let the player in. `{ server, host }` |
| `serverChange` | The next connection is about to open, to another server or the same one again. `{ from, to, host }` |
| `disconnect` | The player left Proxal. `{ reason }` |
| `chat` | A chat line as `§`-coded text, in both directions. `{ direction, message, position }` |
| `configChange` | The settings were changed in the dashboard |
| `blockUpdate` | A block changed. Only on 1.8 |

`api.events.emit(name, data)` raises one of your own, for other plugins, the event stream and the Events tab.

## Commands

```json
"commands": [
  { "name": "hello", "aliases": ["hi"], "description": "Greet somebody", "help": [["hello <name>", "Greet that one"]] },
  { "name": "/wave", "description": "Wave" }
]
```

`hello` is typed as `/proxal hello`, `/wave` as just that. `api.commands.on('hello', args => …)` answers it. If the handler of `/wave` returns `false` right away, the server gets the command instead. Nothing that starts with `/proxal` ever reaches the server.

- `/proxal hello on` and `off` switch the plugin. With `"ownSwitch": true` your handler gets them as long as the plugin is on, and with `"toggle": true` a bare `/proxal hello` switches it.
- Proxal's own commands cannot be replaced. If two plugins have the same name, the one that is switched on answers, and with both on it is the smaller id. The other one is reached with `/proxal <id>:<name>`, and the dashboard points out the conflict.
- Where the plugin is not active, `/proxal hello` says why, and `/wave` goes to the server.

## Settings

`config.schema.json` is a list of fields. Proxal fills in the defaults, checks what is entered, draws the form in the dashboard and keeps the values in `config/<id>.json`.

```json
[
  { "key": "greeting", "type": "text", "default": "Hello", "label": "Greeting" },
  { "key": "alerts.volume", "type": "number", "default": 1, "min": 0, "max": 2, "label": "Volume", "section": "Alerts", "help": "…" }
]
```

| `type` | Value | Also takes |
|---|---|---|
| `toggle` | `true` or `false` | |
| `number` | a number | `min`, `max` |
| `text` | text | `maxLength` |
| `secret` | text that is never sent to the browser. The default is `""` | |
| `choice` | one of `options` | `options` |
| `list` | a list of texts | |
| `table` | a list of objects | `columns`: `[{ "key", "label", "required" }]` |

Any field can have `section`, `help`, and `env`, the name of an environment variable that wins over the saved value. `alerts.volume` is `api.config.values.alerts.volume` in the code. The object always holds the current values. To change them from code, assign and call `api.config.save()`.

## Dashboard tab

```js
// dashboard/tab.js, runs in the browser
export default ({ root, element, line, gameText, send }) => {
  const text = element('p');
  root.append(text);
  return (data) => { text.textContent = `Hellos: ${data?.heard ?? 0}`; };
};
```

The function returned is called with what the plugin last passed to `api.dashboard.show(data)`, which can be any JSON, and with `null` as long as there was nothing. `send(value)` goes the other way, to `api.dashboard.onAction(handler)`.

- `element(tag, className, text)` makes an element. `gameText(text)` draws `§` colours. Text from the game is written by strangers, so do not use `innerHTML`.
- For lines like those under Logs, call `root.classList.add('feed')` and fill it with `line(time, ...elements)`. The filter and scrolling along come with it.
- `tab.css` applies to the whole page, so begin its rules with `#plugin-<id>`. Classes and colours are in the [design system](dashboard/design/README.md).

## The rest

| | |
|---|---|
| `api.state` | What the server told the game so far: players, entities, teams, inventory. Only on 1.8, see `state.available`. The tab list is there on every version |
| `api.getBlock`, `api.sidebar` | A block, and the lines of the sidebar. Only on 1.8 |
| `api.players` | `uuid(name)`, from the tab list or Mojang, and `inTab(name)` |
| `api.timers`, `api.tasks` | `every`, `after`, and background work with an `AbortSignal` |
| `api.ui` | `chat`, `components`, `title`, `sound`, `actionbar`, `tabNames`, `menu`, `menuEntry` for a row in `/proxal`, `glyph` for icons. Action bar and tab list are shared: Proxal puts the parts of all plugins together. `sound` and `tabNames` only do something on 1.8 |
| `api.services` | `provide(object)` offers something to other plugins, `get(id)` returns what a dependency offers, or `null` while it is not active. Ask each time instead of keeping it |
| `api.db`, `api.dataDir` | An SQLite database ([better-sqlite3](https://github.com/WiseLibs/better-sqlite3)) and a folder, both only for this plugin |
| `api.logger` | `debug`, `info`, `warn`, `error` |
| `api.web.on(path, handler)` | Answers `http://<address of Proxal><path>`. Anybody who can reach Proxal can call it |
| `api.util` | Helpers for menus, chat text, HTTP with a time limit, caches. See [src/sdk/index.ts](src/sdk/index.ts) |

## Plugins that come with Proxal

They live in `plugins/` and follow the same rules, except that they may import values from `src/sdk` and `plugins/_lib`. A test checks that nothing else sneaks in. `migrate.ts` takes over settings from the time before plugins, and only exists for these.
