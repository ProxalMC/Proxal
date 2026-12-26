import { describe, expect, it } from 'vitest';
import { matchesServer, matchesVersion, parseManifest } from '../src/plugin/Manifest';
import { checkValue, getSetting, parseSchema, SettingField, withDefaults } from '../src/plugin/Schema';

const GOOD = {
  id: 'demo', name: 'Demo', description: 'Shows it', version: '1.0.0', author: 'Somebody', apiVersion: 1,
  dependencies: [], minecraftVersions: ['1.8'], permissions: ['packets:read'],
};
const problem = (change: object): string => {
  try { parseManifest({ ...GOOD, ...change }, 'demo'); } catch (err) { return (err as Error).message; }
  return '';
};

describe('manifest', () => {
  it('fills in what may be left out', () => {
    expect(parseManifest(GOOD, 'demo')).toMatchObject({ servers: ['*'], commandServers: null, commands: [], optionalDependencies: [], tab: null });
  });

  it.each([
    [{ id: '' }, '"id" is missing'], [{ id: '../x' }, 'may only hold'], [{ id: 'other' }, 'the folder is called demo'],
    [{ version: 'one' }, 'look like 1.0.0'], [{ apiVersion: 2 }, 'made for plugin API 2'], [{ apiVersion: undefined }, '"apiVersion" is missing'],
    [{ dependencies: undefined }, '"dependencies" is missing'], [{ dependencies: 'x' }, 'has to be a list'],
    [{ minecraftVersions: ['new'] }, '"new"'], [{ minecraftVersions: [] }, 'names no version'],
    [{ servers: ['https://a.net/'] }, 'is no host name'], [{ servers: [] }, 'at least one server'], [{ servers: 'a.net' }, 'at least one server'],
    [{ permissions: ['root'] }, 'no permission "root"'], [{ permissions: ['constructor'] }, 'no permission'],
    [{ commands: [{ name: 'a b', description: 'x' }] }, 'not valid'], [{ commands: [{ name: 'a' }] }, 'no description'], [{ commands: [null] }, 'not valid'],
  ])('refuses %j', (change, message) => {
    expect(problem(change)).toContain(message);
  });

  it('names everything that is wrong at once', () => {
    expect(problem({ name: '', version: 'x' }).split(';')).toHaveLength(2);
  });

  it('does not let a plugin that sends commands on its own be global', () => {
    const auto = { permissions: ['server:auto-commands'] };
    expect(problem(auto)).toContain('has to name the servers');
    expect(problem({ ...auto, servers: ['*', '!a.net'] })).toContain('has to name the servers');
    expect(problem({ ...auto, servers: ['a.net'] })).toBe('');
    expect(problem({ ...auto, commandServers: ['a.net'] })).toBe('');
  });
});

describe('matching', () => {
  it.each([
    [['*'], 'anything', true], [['a.net'], 'A.net.', true], [['a.net'], 'mc.a.net', false],
    [['*.a.net'], 'mc.a.net', true], [['*.a.net'], 'a.net', true], [['*.a.net'], 'nota.net', false], [['*.a.net'], 'a.net.evil.com', false],
    [['*', '!*.a.net'], 'mc.a.net', false], [['*', '!*.a.net'], 'b.net', true], [['!a.net'], 'b.net', false], [['127.0.0.1'], '127.0.0.1', true], [['::1'], '::1', true],
  ])('server %j on %s: %s', (patterns, host, expected) => {
    expect(matchesServer(patterns, host)).toBe(expected);
  });

  it('versions', () => {
    expect(matchesVersion(['1.8'], '1.8.9')).toBe(true);
    expect(matchesVersion(['1.8'], '1.80.1')).toBe(false);
    expect(matchesVersion(['1.21.4'], '1.21.11')).toBe(false);
    expect(matchesVersion(['*'], '1.21.11')).toBe(true);
  });
});

describe('settings', () => {
  const schema = parseSchema([
    { key: 'on', label: 'On', type: 'toggle', default: true },
    { key: 'deep.amount', label: 'Amount', type: 'number', default: 5, min: 1, max: 9 },
    { key: 'rows', label: 'Rows', type: 'table', default: [], columns: [{ key: 'name', label: 'Name', required: true }] },
  ]);

  it('fills gaps and keeps the rest', () => {
    const saved = { deep: { other: 1 }, unknown: 'kept', on: false };
    expect(withDefaults(schema, saved)).toEqual({ on: false, deep: { other: 1, amount: 5 }, unknown: 'kept', rows: [] });
    expect(saved.deep).toEqual({ other: 1 });
  });

  it('does not share its defaults', () => {
    (getSetting(withDefaults(schema, {}), 'rows') as unknown[]).push(1);
    expect(getSetting(withDefaults(schema, {}), 'rows')).toEqual([]);
  });

  it.each([[0, 'at least 1'], [10, '9 at most'], ['5', 'a number'], [NaN, 'a number'], [null, 'a number']])('refuses %j as an amount', (value, message) => {
    expect(() => checkValue(schema[1]!, value)).toThrow(message);
  });

  it('cleans a table', () => {
    expect(checkValue(schema[2]!, [{ name: ' a ', extra: 'x' }])).toEqual([{ name: 'a' }]);
    expect(() => checkValue(schema[2]!, [{}])).toThrow('without Name');
  });

  it.each([
    [{}, 'list of settings'], [[{ key: '__proto__.x', label: 'x' }], 'no valid key'], [[{ key: 'a', label: 'x', type: 'magic' }], 'unknown type'],
    [[{ key: 'a', label: 'x', type: 'number', default: 'x' }], 'default of a'], [[{ key: 'a', type: 'toggle', default: true }], 'no label'],
  ])('refuses the schema %j', (raw, message) => {
    expect(() => parseSchema(raw)).toThrow(message);
  });

  it('refuses a key that is there twice', () => {
    const field: SettingField = { key: 'a', label: 'A', type: 'toggle', default: true };
    expect(() => parseSchema([field, field])).toThrow('twice');
  });
});
