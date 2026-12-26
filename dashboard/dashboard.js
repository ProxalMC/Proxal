'use strict';

/* Chat and names are typed by strangers, so every string becomes a text node
   and never markup. */

const MAX_ROWS = 1000;
const NOT_SIGNED_IN = 4401;
const KEY = 'proxal.key';
const FEEDS = ['chat', 'log', 'other'];

const $ = (id) => document.getElementById(id);

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/* ---------- text from the game ---------- */

/** Icon names by the character that Proxal's resource pack draws them on. */
let icons = {};

/** Turns a §-coded string into spans, one per run of the same codes. */
function gameText(text) {
  const out = element('span', 'text mc-text');
  let color = 'mc-f';
  let styles = [];
  let run = null;

  for (let i = 0; i < text.length; i++) {
    const code = text[i] === '§' ? (text[i + 1] || '').toLowerCase() : '';
    if (code && /[0-9a-fk-or]/.test(code)) {
      i++;
      run = null;
      // A colour also ends every style before it, as it does in the game.
      if (/[k-o]/.test(code)) styles.push('mc-' + code);
      else { color = 'mc-' + (code === 'r' ? 'f' : code); styles = []; }
      continue;
    }
    if (Object.hasOwn(icons, text[i])) {
      const icon = element('span', `icon icon-${icons[text[i]] === '?' ? 'unknown' : icons[text[i]]} ${color}`);
      icon.title = icons[text[i]];
      out.append(icon);
      run = null;
      continue;
    }
    if (!run) out.append(run = element('span', [color, ...styles].join(' '), ''));
    run.textContent += text[i];
  }
  return out;
}

/* ---------- feeds ---------- */

const filter = $('filter');
const matches = (row) => row.textContent.toLowerCase().includes(filter.value.trim().toLowerCase());
const applyFilter = () => { for (const row of document.querySelectorAll('.line')) row.hidden = !matches(row); };

/** Feeds the reader has not scrolled up in. They stay at the newest line. */
const following = new Set();

function line(time, ...content) {
  const row = element('div', 'line');
  const date = new Date(time);
  const clock = element('time', '', date.toLocaleTimeString([], { hour12: false }));
  clock.dateTime = date.toISOString();
  row.append(clock, ...content);
  return row;
}

function add(tab, time, ...content) {
  const feed = $(tab);
  const row = line(time, ...content);
  row.hidden = !matches(row);
  feed.append(row);
  if (feed.childElementCount > MAX_ROWS) feed.firstElementChild.remove();
  if (!loading) toNewest(tab);
}

function toNewest(tab) {
  if (following.has(tab)) $(tab).scrollTop = $(tab).scrollHeight;
}

function follow(tab) {
  const feed = $(tab);
  following.add(tab);
  feed.addEventListener('scroll', () => {
    // A hidden one says so too, and is not to forget where the reader was.
    if (feed.hidden) return;
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40) following.add(tab);
    else following.delete(tab);
  });
}
FEEDS.forEach(follow);

filter.addEventListener('input', () => {
  applyFilter();
  following.forEach(toNewest);
});

/* ---------- tabs ---------- */

/** The tab somebody chose. Until then the page shows what there is to see. */
let chosen = null;

const tabButtons = () => [...$('tabs').children];

function show(tab) {
  for (const button of tabButtons()) {
    const selected = button.id === 'tab-' + tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(button.getAttribute('aria-controls')).hidden = !selected;
  }
  $('filter-field').hidden = !$(tab).classList.contains('feed');
  toNewest(tab);
}

function choose(button) {
  chosen = button.getAttribute('aria-controls');
  show(chosen);
  if (chosen === 'store') openStore();
}

$('tabs').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button) choose(button);
});
$('tabs').addEventListener('keydown', (e) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  const buttons = tabButtons();
  const next = buttons[(buttons.indexOf(e.target) + step + buttons.length) % buttons.length];
  choose(next);
  next.focus();
});

/* ---------- tabs of plugins ---------- */

/** By plugin id: the panel, its button, and what draws into it. */
const pluginTabs = new Map();
/** What each of them was last told to show. */
let tabData = {};

function updatePluginTabs(plugins) {
  const wanted = new Map(plugins.filter((plugin) => plugin.tab).map((plugin) => [plugin.id, plugin.tab]));
  for (const [id, tab] of pluginTabs) {
    if (wanted.get(id)?.stamp === tab.stamp) continue;
    tab.button.remove();
    tab.panel.remove();
    following.delete(tab.panel.id);
    pluginTabs.delete(id);
  }
  for (const [id, { title, stamp }] of wanted) if (!pluginTabs.has(id)) addPluginTab(id, title, stamp);

  if (!chosen || !$(chosen)) chosen = null;
  show(chosen ?? firstTab());
}

/** Lines are for looking things up. What a plugin draws itself is worth more at first sight. */
const firstTab = () => [...pluginTabs.values()].find(({ panel }) => !panel.classList.contains('feed'))?.panel.id ?? 'plugins';

function addPluginTab(id, title, stamp) {
  const button = element('button', 'button', title);
  const panel = element('div', 'plugin-tab');
  button.type = 'button';
  button.id = 'tab-plugin-' + id;
  panel.id = 'plugin-' + id;
  panel.tabIndex = 0;
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-controls', panel.id);
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', button.id);
  $('tab-plugins').before(button);
  $('main').append(panel);
  const tab = { stamp, button, panel, draw: null };
  pluginTabs.set(id, tab);

  import(`./plugins/${id}/tab.js?${stamp}`).then((module) => {
    // Switched off again before it was here.
    if (pluginTabs.get(id) !== tab) return;
    tab.draw = module.default({ root: panel, element, line, gameText, send: (values) => ask({ do: 'tab', id, values }) });
    // Only now is it known whether it is a tab of lines, which goes with the others of that kind.
    if (panel.classList.contains('feed')) {
      $('tab-other').before(button);
      follow(panel.id);
    }
    drawTab(id);
    if (!chosen || !panel.hidden) show(chosen ?? firstTab());
  }).catch((err) => panel.replaceChildren(element('p', 'wrong', `This tab could not be drawn: ${err.message}`)));
}

function drawTab(id) {
  const tab = pluginTabs.get(id);
  if (!tab?.draw) return;
  try {
    tab.draw(tabData[id] ?? null);
  } catch (err) {
    tab.panel.replaceChildren(element('p', 'wrong', `This tab could not be drawn: ${err.message}`));
  }
  applyFilter();
  toNewest(tab.panel.id);
}

/* ---------- plugins ---------- */

const STATUS = {
  active: ['Active', ''], waiting: ['Waiting', 'pending'], off: ['Off', 'off'], broken: ['Problem', 'off'],
};
/** By plugin id: its elements, and whether there is something in them nobody saved yet. */
const cards = new Map();
/** The plugin whose card is shown beside the list. */
let selected = null;

function showPlugins(plugins) {
  for (const [id, card] of cards) {
    if (plugins.some((plugin) => plugin.id === id)) continue;
    card.item.remove();
    card.root.remove();
    cards.delete(id);
  }
  const list = $('plugins-list');
  plugins.forEach((plugin, i) => {
    let card = cards.get(plugin.id);
    if (!card) cards.set(plugin.id, card = newCard(plugin.id));
    // Moving one that is in its place already would take the focus from it.
    if (list.children[i] !== card.item) list.insertBefore(card.item, list.children[i] ?? null);
    drawCard(card, plugin);
  });
  select(cards.has(selected) ? selected : plugins[0]?.id ?? null);
  installed = plugins;
  drawStore();
  updatePluginTabs(plugins);
}

function select(id) {
  selected = id;
  for (const [other, card] of cards) {
    card.root.hidden = other !== id;
    card.item.setAttribute('aria-current', String(other === id));
  }
}

function newCard(id) {
  const root = element('section', 'plugin');
  const head = element('div', 'plugin-head');
  const alerts = element('div', 'plugin-alerts');
  const body = element('div', 'plugin-body');
  const item = button('', () => {
    select(id);
    $('plugins-detail').scrollTop = 0;
    // On a phone it is below the list.
    root.scrollIntoView({ block: 'nearest' });
  }, 'button plugin-item');
  root.append(head, alerts, body);
  $('plugins-detail').append(root);
  return { item, root, head, alerts, body, dirty: false, drawn: '' };
}

function button(text, onClick, className = 'button') {
  const el = element('button', className, text);
  el.type = 'button';
  el.addEventListener('click', () => onClick(el));
  return el;
}

function drawCard(card, plugin) {
  const focused = card.head.contains(document.activeElement);
  const [word, className] = STATUS[plugin.status];
  const toggle = button(plugin.enabled ? 'On' : 'Off', async (el) => {
    el.disabled = true;
    problem.textContent = await ask({ do: 'switch', id: plugin.id, on: !plugin.enabled }) ?? '';
    el.disabled = false;
  }, 'button switch');
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(plugin.enabled));
  toggle.setAttribute('aria-label', plugin.name);
  // A broken one can only be switched off.
  toggle.disabled = plugin.status === 'broken' && !plugin.enabled;

  const about = element('div', 'plugin-about');
  about.append(element('h3', '', plugin.name));
  if (plugin.description) about.append(element('p', 'soft', plugin.description));
  if (plugin.reason) about.append(element('p', plugin.status === 'waiting' ? 'soft' : 'WARN', sentence(plugin.reason)));
  const problem = element('p', 'wrong');
  problem.setAttribute('role', 'alert');
  about.append(problem);

  card.item.replaceChildren(element('span', 'plugin-name', plugin.name), element('span', 'status ' + className, word));
  card.head.replaceChildren(about, element('span', 'status ' + className, word), toggle);
  if (focused) toggle.focus();
  card.alerts.replaceChildren(...alerts(plugin));

  // What somebody is typing stays until they save it.
  const drawn = JSON.stringify({ ...plugin, status: 0, reason: 0, errors: 0, conflicts: 0 });
  if (card.dirty || card.drawn === drawn) return;
  card.drawn = drawn;
  const saved = card.body.contains(document.activeElement) ? document.activeElement.closest('form')?.dataset.part : null;
  const open = card.body.querySelector('details')?.open;
  card.body.replaceChildren(...plugin.settings ? cardBody(card, plugin) : [], ...plugin.fromStore ? [removal(plugin)] : []);
  if (open) card.body.querySelector('details').open = true;
  if (saved) card.body.querySelector(`form[data-part="${saved}"] [type="submit"]`)?.focus();
}

const sentence = (text) => text[0].toUpperCase() + text.slice(1) + '.';

function cardBody(card, plugin) {
  return [...plugin.settings.length ? [settingsForm(card, plugin)] : [], facts(plugin)];
}

/** Drawn anew each time, also while somebody is typing in the form below. */
function alerts(plugin) {
  const parts = (plugin.conflicts ?? []).map((text) => element('p', 'WARN', text));
  if (plugin.errors.length) {
    const list = element('ul', 'plugin-errors');
    for (const { time, where, message } of plugin.errors) {
      list.append(element('li', '', `${new Date(time).toLocaleTimeString([], { hour12: false })} ${where}: ${message}`));
    }
    parts.push(element('h4', '', 'Errors'), list);
  }
  return parts;
}

/** A form that sends what `read` finds in it. */
function form(card, plugin, part, content, read) {
  const el = element('form', 'plugin-form');
  const problem = element('p', 'wrong');
  problem.setAttribute('role', 'alert');
  const save = element('button', 'button', 'Save');
  save.type = 'submit';
  const end = element('div', 'plugin-end');
  end.append(save, problem);
  el.dataset.part = part;
  el.append(...content, end);
  el.addEventListener('input', () => { card.dirty = true; });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true;
    const error = await ask({ do: part, id: plugin.id, values: read() });
    save.disabled = false;
    problem.textContent = error ?? '';
    if (error) return;
    card.dirty = false;
    for (const secret of el.querySelectorAll('[type="password"]')) secret.value = '';
    save.textContent = 'Saved';
    setTimeout(() => { save.textContent = 'Save'; }, 1500);
  });
  return el;
}

function settingsForm(card, plugin) {
  const sections = new Map();
  const readers = [];
  for (const setting of plugin.settings) {
    const section = setting.section ?? 'Settings';
    if (!sections.has(section)) {
      const box = element('fieldset', 'plugin-section');
      box.append(element('legend', '', section));
      sections.set(section, box);
    }
    const { el, read } = settingField(setting);
    sections.get(section).append(el);
    if (read && !setting.fromEnv) readers.push([setting, read]);
  }
  return form(card, plugin, 'settings', [...sections.values()], () => Object.fromEntries(readers
    .map(([setting, read]) => [setting.key, read()])
    .filter(([, value]) => value !== undefined)));
}

/** An input with its label, and how to read it. Undefined leaves a setting as it is. */
function settingField(setting) {
  const { type, label, value } = setting;
  const field = element('label', type === 'toggle' ? 'check' : 'field');
  const note = [setting.fromEnv ? `Set by ${setting.fromEnv}` : '', setting.help ?? ''].filter(Boolean).join('. ');
  let input;
  let read;
  if (type === 'table') return tableField(setting, note);
  if (type === 'toggle') {
    input = element('input');
    input.type = 'checkbox';
    input.checked = value;
    read = () => input.checked;
    field.append(input, label);
  } else {
    if (type === 'choice') {
      input = element('select');
      for (const option of setting.options) input.append(new Option(option, option, false, option === value));
      read = () => input.value;
    } else if (type === 'list') {
      input = element('textarea');
      input.rows = Math.min(Math.max(value.length + 1, 2), 8);
      input.value = value.join('\n');
      read = () => input.value.split('\n').filter((line) => line.trim());
    } else {
      input = element('input');
      input.type = { number: 'number', secret: 'password' }[type] ?? 'text';
      input.autocomplete = type === 'secret' ? 'new-password' : 'off';
      if (type === 'number') {
        input.step = 'any';
        if (setting.min !== undefined) input.min = setting.min;
        if (setting.max !== undefined) input.max = setting.max;
        input.required = true;
        read = () => Number(input.value);
      } else {
        read = () => (type === 'secret' && !input.value ? undefined : input.value);
      }
      if (type === 'secret') input.placeholder = value ? 'Set. Type to replace it' : 'Not set';
      else input.value = value;
    }
    field.append(type === 'list' ? `${label}, one in each line` : label, input);
  }
  input.disabled = Boolean(setting.fromEnv);
  if (note) field.append(element('small', 'soft', note));
  if (type !== 'secret' || !value || setting.fromEnv) return { el: field, read };

  // An empty field means "leave it", so taking a key out needs a way of its own.
  const box = element('div', 'secret');
  let remove = false;
  const clear = button('Remove', () => {
    remove = true;
    input.value = '';
    input.placeholder = 'Is removed when you save';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  clear.setAttribute('aria-label', `Remove ${label}`);
  // The note goes below both, or the button would line up with it instead of the input.
  box.append(field, clear, ...field.querySelectorAll('small'));
  return { el: box, read: () => (remove && !input.value ? '' : read()) };
}

function tableField({ label, value, columns }, note) {
  const box = element('div', 'plugin-table');
  const body = element('div');
  const addRow = (row = {}) => {
    const line = element('div', 'plugin-row');
    for (const column of columns) {
      const field = element('label', 'field', column.label);
      const input = element('input');
      input.type = 'text';
      input.value = row[column.key] ?? '';
      input.dataset.key = column.key;
      input.required = Boolean(column.required);
      field.append(input);
      line.append(field);
    }
    line.append(button('Remove', () => {
      line.remove();
      box.dispatchEvent(new Event('input', { bubbles: true }));
    }));
    body.append(line);
  };
  value.forEach(addRow);
  box.append(element('p', '', label), body, button('Add', () => {
    addRow();
    body.lastElementChild.querySelector('input').focus();
  }));
  if (note) box.append(element('small', 'soft', note));
  return {
    el: box,
    read: () => [...body.children].map((line) => Object.fromEntries([...line.querySelectorAll('input')].map((input) => [input.dataset.key, input.value]))),
  };
}

function factList(plugin) {
  const list = element('dl', 'plugin-facts');
  const add = (name, ...values) => {
    if (!values.length) return;
    list.append(element('dt', '', name));
    for (const value of values) list.append(element('dd', '', value));
  };
  const versions = plugin.minecraftVersions.join(', ');
  add('Version', `${plugin.version} by ${plugin.author}`);
  add('Minecraft', versions === '*' ? 'every version' : versions);
  const where = (servers) => (servers.join() === '*' ? 'every server' : servers.join(', '));
  add('Runs on', where(plugin.servers));
  if (plugin.sendsCommands && plugin.commandServers.join() !== plugin.servers.join()) add('Sends commands to', where(plugin.commandServers));
  add('Needs', ...plugin.dependencies);
  add('May', ...plugin.permissions);
  add('Commands', ...plugin.commands.map(({ name, aliases, description }) =>
    `${[name, ...aliases].map((n) => (n.startsWith('/') ? n : '/proxal ' + n)).join(', ')} — ${description}`));
  return list;
}

function facts(plugin) {
  const box = element('details');
  const problem = element('p', 'wrong');
  box.append(element('summary', '', 'Details'), factList(plugin), button('Reload plugin', async (el) => {
    el.disabled = true;
    problem.textContent = await ask({ do: 'reload', id: plugin.id }) ?? '';
    el.disabled = false;
  }), problem);
  return box;
}

/** Takes a plugin from the store away again. */
function removal(plugin) {
  const box = element('div', 'plugin-end');
  const problem = element('p', 'wrong');
  problem.setAttribute('role', 'alert');
  box.append(button('Remove plugin', async (el) => {
    el.disabled = true;
    problem.textContent = await ask({ do: 'remove', id: plugin.id }) ?? '';
    el.disabled = false;
  }), element('small', 'soft', 'Its settings stay, in case you install it again.'), problem);
  return box;
}

/* ---------- store ---------- */

const SUBMIT = 'https://github.com/ProxalMC/community-plugins#submitting-yours';
/** The plugins in the store, or null before it was opened. */
let store = null;
let storeProblem = '';
/** The plugins that are here, as they were last told. */
let installed = [];
/** The ones being installed, and what went wrong with others, both by id. */
const installing = new Set();
const storeErrors = new Map();

async function openStore() {
  storeProblem = '';
  storeErrors.clear();
  drawStore();
  storeProblem = await ask({ do: 'store', id: '' }) ?? '';
  drawStore();
}

function link(text, href) {
  const el = element('a', '', text);
  el.href = href;
  el.target = '_blank';
  el.rel = 'noreferrer';
  return el;
}

function drawStore() {
  const root = $('store');
  const focused = root.contains(document.activeElement) ? document.activeElement.closest('section')?.dataset.id : null;
  const open = new Set([...root.querySelectorAll('details[open]')].map((el) => el.closest('section').dataset.id));
  const parts = [element('p', 'soft', 'Plugins run inside Proxal and can do whatever it can, also with your account. Everything here was checked and read by a person before it got in. That is no guarantee.')];
  if (storeProblem) {
    const problem = element('p', 'wrong', sentence(storeProblem));
    problem.setAttribute('role', 'alert');
    parts.push(problem, button('Try again', openStore));
  } else if (!store) parts.push(element('p', '', 'Loading the store.'));
  if (store) {
    const gone = installed.filter((mine) => mine.fromStore && !store.some(({ id }) => id === mine.id));
    parts.push(...gone.map(({ name }) => element('p', 'WARN', `${name} is no longer in the store. Something may be wrong with it.`)));
    if (!store.length) {
      const empty = element('p', '', 'No plugins yet. ');
      empty.append(link('Submit the first one', SUBMIT));
      parts.push(empty);
    }
    parts.push(...store.map(storeItem));
  }
  root.replaceChildren(...parts);
  for (const section of root.querySelectorAll('section')) {
    section.querySelector('details')?.toggleAttribute('open', open.has(section.dataset.id));
    if (focused === section.dataset.id) (section.querySelector('button:enabled') ?? section).focus();
  }
}

function storeItem(plugin) {
  const { id, name, version, problem } = plugin;
  const mine = installed.find((other) => other.id === id);
  const root = element('section', 'plugin');
  const head = element('div', 'plugin-head');
  const about = element('div', 'plugin-about');
  const author = element('p', 'soft', plugin.author ? `${version} by ${plugin.author}. ` : '');
  root.dataset.id = id;
  root.tabIndex = -1;
  author.append(link('Read the code', plugin.code));
  about.append(element('h3', '', name), author);
  head.append(about);
  root.append(head);
  if (problem) {
    about.append(element('p', 'WARN', sentence(problem)));
    return root;
  }

  about.append(element('p', '', plugin.description), element('p', 'soft', `May: ${plugin.permissions.join(', ') || 'nothing special'}`));
  const isNew = mine && mine.version !== version;
  const added = isNew ? plugin.permissions.filter((permission) => !mine.permissions?.includes(permission)) : [];
  if (mine?.fromStore && added.length) about.append(element('p', 'WARN', `New in this version: ${added.join(', ')}`));
  if (mine?.fromStore && mine.status === 'broken' && mine.reason) about.append(element('p', 'WARN', sentence(mine.reason)));
  else if (mine?.fromStore && !mine.enabled) about.append(element('p', 'soft', 'Switch it on under Plugins.'));
  if (storeErrors.has(id)) {
    const error = element('p', 'wrong', sentence(storeErrors.get(id)));
    error.setAttribute('role', 'alert');
    about.append(error);
  }

  if (mine && !mine.fromStore) head.append(element('span', 'soft', mine.bundled ? 'Comes with Proxal' : 'You have your own'));
  else if (mine && !isNew) head.append(element('span', 'status', 'Installed'));
  else {
    const install = button(installing.has(id) ? 'Installing' : mine ? `Update to ${version}` : 'Install', async () => {
      installing.add(id);
      storeErrors.delete(id);
      drawStore();
      const error = await ask({ do: 'install', id, values: version });
      installing.delete(id);
      if (error) storeErrors.set(id, error);
      drawStore();
    });
    install.setAttribute('aria-label', `${install.textContent}: ${name}`);
    install.disabled = installing.has(id);
    head.append(install);
  }
  const details = element('details');
  details.append(element('summary', '', 'Details'), factList({ ...plugin, permissions: [] }));
  root.append(details);
  return root;
}

/* ---------- events ---------- */

/** While the history is put in, only the end of it scrolls. */
let loading = false;

function handle(event) {
  switch (event.type) {
    case 'hello':
      signedIn(event);
      break;
    case 'state':
      showState(event);
      break;
    case 'chat':
      add('chat', event.time, gameText(event.message));
      break;
    case 'log':
      add('log', event.time, element('span', 'kind ' + event.level, event.level), gameText(event.message));
      break;
    case 'plugins':
      icons = event.icons;
      showPlugins(event.plugins);
      break;
    case 'store':
      store = event.plugins;
      break;
    case 'tab':
      tabData[event.id] = event.data;
      drawTab(event.id);
      break;
    case 'done':
      waiting.get(event.n)?.(event.error);
      waiting.delete(event.n);
      break;
    default: {
      const { type, time, ...rest } = event;
      const details = Object.entries(rest).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
      add('other', time, element('span', 'kind INFO', type), element('span', 'text', details.join(', ')));
    }
  }
}

function signedIn(hello) {
  localStorage.setItem(KEY, hello.key);
  icons = hello.icons;
  $('version').textContent = 'Version ' + hello.version;
  setStatus('Connected', '');
  $('login').hidden = true;
  $('main').hidden = false;
  showState(hello);

  loading = true;
  for (const tab of FEEDS) $(tab).replaceChildren();
  hello.history.forEach(handle);
  loading = false;
  FEEDS.forEach(toNewest);

  tabData = hello.tabs;
  showPlugins(hello.plugins);
  pluginTabs.forEach((_tab, id) => drawTab(id));
}

function showState({ server, signIn }) {
  $('server').textContent = server ? 'Playing on ' + server : 'Nobody is playing';
  $('signin').hidden = !signIn;
  if (!signIn) return;
  $('signin-code').textContent = signIn.code;
  $('signin-link').textContent = signIn.uri;
  if (/^https:\/\//.test(signIn.uri)) $('signin-link').href = signIn.uri;
}

/* ---------- connection ---------- */

let retryMs = 1000;
let socket = null;

/** What waits to hear how a request went, by its number. */
const waiting = new Map();
let requests = 0;

/** Asks Proxal to do something. Resolves with what went wrong, or null. */
function ask(request) {
  if (socket?.readyState !== WebSocket.OPEN) return Promise.resolve('Not connected to Proxal.');
  return new Promise((resolve) => {
    waiting.set(++requests, resolve);
    socket.send(JSON.stringify({ ...request, n: requests }));
  });
}

function setStatus(text, className) {
  $('status').textContent = text;
  $('status').className = 'status ' + className;
}

/** `by` is the lasting key of this browser, or a code from the game. */
function connect(by) {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = socket = new WebSocket(`${scheme}//${location.host}/stream`);
  // Not in the address, which would show up in logs on the way.
  ws.addEventListener('open', () => { retryMs = 1000; ws.send(JSON.stringify(by)); });
  ws.addEventListener('message', (e) => handle(JSON.parse(e.data)));
  ws.addEventListener('close', (e) => {
    for (const resolve of waiting.values()) resolve('The connection to Proxal was lost.');
    waiting.clear();
    const key = localStorage.getItem(KEY);
    if (e.code === NOT_SIGNED_IN) {
      // A used link that was opened again, in a browser that is signed in already.
      if (by.code && key) connect({ key });
      else askForCode(by.code ? 'That code is wrong or no longer valid.' : '');
      return;
    }
    if (!key) {
      askForCode('Proxal could not be reached.');
      return;
    }
    setStatus('Reconnecting', 'pending');
    $('server').textContent = '';
    setTimeout(connect, retryMs, { key });
    retryMs = Math.min(retryMs * 2, 15000);
  });
}

function askForCode(problem) {
  localStorage.removeItem(KEY);
  setStatus('Not signed in', 'off');
  $('server').textContent = '';
  $('main').hidden = true;
  $('login').hidden = false;
  $('wrong').textContent = problem;
  $('code').value = '';
  $('code').focus();
}

$('login').addEventListener('submit', (e) => {
  e.preventDefault();
  $('wrong').textContent = '';
  setStatus('Connecting', 'pending');
  connect({ code: $('code').value });
});

/* ---------- background ---------- */

const pausePortal = startPortal($('portal'));
$('motion').addEventListener('click', (e) => {
  const paused = e.target.getAttribute('aria-pressed') !== 'true';
  e.target.setAttribute('aria-pressed', String(paused));
  pausePortal(paused);
});

/* ---------- start ---------- */

const code = location.hash.slice(1);
const key = localStorage.getItem(KEY);
// Out of the address bar and the history: it is of no use a second time.
if (code) history.replaceState(null, '', location.pathname);
if (code) connect({ code });
else if (key) connect({ key });
else askForCode('');
