/**
 * The settings of a plugin, as `config.schema.json` describes them. The defaults,
 * the checks and the dashboard's form all come from here.
 */
interface FieldBase {
  /** Where the value is kept. `a.b` is `b` inside `a`. */
  key: string;
  label: string;
  /** Fields of one section are shown together. */
  section?: string;
  help?: string;
  /** Goes over the saved value when set, so that a key never has to be in a file. */
  env?: string;
}
export type SettingField = FieldBase & (
  | { type: 'toggle'; default: boolean }
  | { type: 'number'; default: number; min?: number; max?: number }
  | { type: 'text'; default: string; maxLength?: number }
  | { type: 'secret'; default: '' }
  | { type: 'choice'; default: string; options: string[] }
  | { type: 'list'; default: string[] }
  | { type: 'table'; default: Array<Record<string, string>>; columns: Array<{ key: string; label: string; required?: boolean }> }
);
export type Settings = Record<string, unknown>;

const KEY = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/;
const UNSAFE = ['__proto__', 'constructor', 'prototype'];
const MAX_TEXT = 500;
const MAX_ROWS = 200;

/** Reads a schema. Throws with what is wrong with it. */
export function parseSchema(raw: unknown): SettingField[] {
  if (!Array.isArray(raw)) throw new Error('config.schema.json has to hold a list of settings');
  const seen = new Set<string>();
  for (const field of raw as SettingField[]) {
    const { key, label } = Object(field) as Partial<SettingField>;
    if (typeof key !== 'string' || !KEY.test(key) || key.split('.').some(part => UNSAFE.includes(part))) {
      throw new Error(`config.schema.json: ${JSON.stringify(key)} is no valid key`);
    }
    if (seen.has(key)) throw new Error(`config.schema.json: ${key} is there twice`);
    seen.add(key);
    if (typeof label !== 'string' || !label) throw new Error(`config.schema.json: ${key} has no label`);
    try {
      checkValue(field, field.default);
    } catch (err) {
      throw new Error(`config.schema.json: the default of ${key} ${(err as Error).message}`, { cause: err });
    }
  }
  return raw as SettingField[];
}

/** Checks a value for a field. Throws with a reason that reads on from the field's name. */
export function checkValue(field: SettingField, value: unknown): unknown {
  const text = (given: unknown, max = MAX_TEXT): string => {
    if (typeof given !== 'string') throw new Error('has to be text');
    if (given.length > max) throw new Error(`may have ${max} characters`);
    return given;
  };
  switch (field.type) {
    case 'toggle':
      if (typeof value !== 'boolean') throw new Error('has to be on or off');
      return value;
    case 'number': {
      const { min = -Infinity, max = Infinity } = field;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('has to be a number');
      if (value < min) throw new Error(`has to be at least ${min}`);
      if (value > max) throw new Error(`may be ${max} at most`);
      return value;
    }
    case 'text':
      return text(value, field.maxLength);
    case 'secret':
      return text(value).trim();
    case 'choice':
      if (!field.options?.includes(value as string)) throw new Error(`has to be one of ${field.options?.join(', ')}`);
      return value;
    case 'list':
      if (!Array.isArray(value) || value.length > MAX_ROWS) throw new Error(`has to be a list of up to ${MAX_ROWS}`);
      return value.map(entry => text(entry)).filter(entry => entry.trim() !== '');
    case 'table':
      if (!Array.isArray(value) || value.length > MAX_ROWS) throw new Error(`has to be a list of up to ${MAX_ROWS}`);
      return value.map((row) => {
        const out: Record<string, string> = {};
        for (const { key, label, required } of field.columns) {
          const cell = text((Object(row) as Record<string, unknown>)[key] ?? '').trim();
          if (required && !cell) throw new Error(`has a row without ${label}`);
          if (cell) out[key] = cell;
        }
        return out;
      });
    default:
      throw new Error(`has the unknown type ${JSON.stringify((field as { type: unknown }).type)}`);
  }
}

export function getSetting(settings: Settings, key: string): unknown {
  return key.split('.').reduce<unknown>((at, part) => (Object(at) as Settings)[part], settings);
}

export function setSetting(settings: Settings, key: string, value: unknown): void {
  const parts = key.split('.');
  const last = parts.pop()!;
  let at = settings;
  for (const part of parts) {
    if (typeof at[part] !== 'object' || at[part] === null) at[part] = {};
    at = at[part] as Settings;
  }
  at[last] = value;
}

/** The saved settings with every gap filled. What no field describes is kept as it is. */
export function withDefaults(schema: SettingField[], saved: Settings): Settings {
  const out = structuredClone(saved);
  for (const field of schema) {
    const value = getSetting(out, field.key);
    if (value === undefined || value === null) setSetting(out, field.key, structuredClone(field.default));
  }
  return out;
}
