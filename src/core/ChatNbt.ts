/** From 1.20.3 on chat components travel as NBT. Here and in Proxal they are JSON. */
const nbt = require('prismarine-nbt') as { simplify(tag: Tag): unknown };

interface Tag { type: string; value: unknown }
type Fields = Record<string, unknown>;

export function toJson(tag: unknown): string {
  // Nothing at all arrives as an end tag.
  const node = (tag as Tag | undefined)?.type === 'end' || !tag ? '' : nbt.simplify(tag as Tag);
  // A list holds one type only, so a text among components is packed under an empty name.
  return JSON.stringify(node, (_key, value: unknown) => (value && typeof value === 'object' && '' in value ? value[''] : value));
}

/** `newEvents` is for 1.21.5 and later, which know what happens on a click or hover under other names. */
export function toNbt(json: string, newEvents = false): Tag {
  let node: unknown;
  try {
    node = JSON.parse(json);
  } catch {
    node = json;
  }
  return tagOf(component(node), newEvents);
}

/** What the value of a click is called there. Under its old name the client refuses the whole component. */
const CLICK_VALUES: Record<string, string> = { run_command: 'command', suggest_command: 'command', open_url: 'url', change_page: 'page' };

/** A text, or a list of which the first one is the parent of the others, as an object. */
function component(node: unknown): Fields {
  if (Array.isArray(node)) {
    const [first, ...rest] = node as unknown[];
    const parent = component(first ?? '');
    return { ...parent, extra: [...(parent['extra'] as unknown[] | undefined ?? []), ...rest] };
  }
  return node !== null && typeof node === 'object' ? node as Fields : { text: String(node) };
}

function tagOf(node: unknown, newEvents: boolean): Tag {
  if (typeof node === 'string') return { type: 'string', value: node };
  if (typeof node === 'boolean') return { type: 'byte', value: node ? 1 : 0 };
  if (typeof node === 'number') return { type: Number.isInteger(node) ? 'int' : 'double', value: node };
  if (Array.isArray(node)) return { type: 'list', value: { type: 'compound', value: node.map(child => tagOf(component(child), newEvents).value) } };
  const tags: Record<string, Tag> = {};
  for (const [name, value] of Object.entries(node as Fields)) {
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) continue;
    // Before 1.16 a tooltip was called so, and this is the one place that insists on the new name.
    if (name === 'hoverEvent') {
      const { action, contents, value: old } = value as Fields;
      tags[newEvents ? 'hover_event' : name] = tagOf({ action, [newEvents ? 'value' : 'contents']: contents ?? old }, newEvents);
    } else if (newEvents && name === 'clickEvent') {
      const { action, value: old } = value as Fields;
      tags['click_event'] = tagOf({ action, [CLICK_VALUES[String(action)] ?? 'value']: action === 'change_page' ? Number(old) : old }, newEvents);
    } else tags[name] = tagOf(value, newEvents);
  }
  return { type: 'compound', value: tags };
}
