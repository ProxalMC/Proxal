import { describe, it, expect, beforeEach } from 'vitest';
import { anticheatCommand, IAnticheatForCmd } from '../plugins/anticheat/Command';
import type { AnticheatConfig } from '../plugins/anticheat/types';
import { commandRig } from './helpers/plugin';

let config: AnticheatConfig;
let rig: ReturnType<typeof commandRig<AnticheatConfig>>;
let messages: string[];
/** Raw JSON of component-array messages (the clickable menus). */
let rich: string[];
let saved: number;
let flushed: number;

const anticheat: IAnticheatForCmd = {
  flushViolations: () => { flushed++; },
  lookup: (name: string) =>
    (name.toLowerCase() === 'alice'
      ? { username: 'Alice', violations: { ScaffoldA: 4, FastPlaceA: 0 } }
      : undefined),
};

async function send(message: string): Promise<void> {
  rig.clear();
  await rig.type(message);
  for (const line of rig.text().split('\n').filter(Boolean)) (line.startsWith('[{') ? rich : messages).push(line);
  saved = rig.save.mock.calls.length;
}

beforeEach(() => {
  rig = commandRig('anticheat', (ctx, args) => anticheatCommand(ctx, anticheat, args));
  config = rig.config;
  messages = [];
  rich = [];
  saved = 0;
  flushed = 0;
});

describe('/proxal ac', () => {
  it('opens the check overview', async () => {
    await send('/proxal ac');
    expect(rich).toHaveLength(1);
    expect(rich[0]).toContain('Anticheat');
    expect(rich[0]).toContain('/proxal ac config global');
  });

  it('toggles a single check case-insensitively and persists it', async () => {
    await send('/proxal ac scaffolda off');
    expect(config.checks.ScaffoldA.enabled).toBe(false);
    expect(saved).toBe(1);
  });

  it('rejects an unknown check name without saving', async () => {
    await send('/proxal ac nonsense off');
    expect(messages.join('\n')).toContain('Unknown check');
    expect(saved).toBe(0);
  });

  it('lists every check with its state and VL threshold', async () => {
    await send('/proxal ac list');
    const out = messages.join('\n');
    expect(out).toContain('ScaffoldA');
    expect(out).toContain('FastPlaceA');
    expect(out).toContain('10');
  });

  it('looks a player up and prints only non-zero violations', async () => {
    await send('/proxal ac lookup Alice');
    const out = messages.join('\n');
    expect(out).toContain('Alice');
    expect(out).toContain('ScaffoldA');
    expect(out).toContain('4');
    expect(out).not.toContain('FastPlaceA');
  });

  it('reports an unknown player', async () => {
    await send('/proxal ac lookup Nobody');
    expect(messages.join('\n')).toContain('No data');
  });

  it('flushes violations', async () => {
    await send('/proxal ac flush');
    expect(flushed).toBe(1);
  });

  it('never changes thresholds', async () => {
    await send('/proxal ac ScaffoldA vl 99');
    expect(config.checks.ScaffoldA.vl).toBe(10);
  });
});

describe('/proxal ac config GUI', () => {
  function componentsOf(raw: string): Array<Record<string, unknown>> {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  it('renders the overview as a clickable component array', async () => {
    await send('/proxal ac config');
    expect(rich).toHaveLength(1);
    const parts = componentsOf(rich[0]);
    expect(parts.some(p => p.clickEvent)).toBe(true);
    expect(parts.map(p => p.text).join('')).toContain('ScaffoldA');
  });

  it('opens a check detail page', async () => {
    await send('/proxal ac config ScaffoldA');
    expect(componentsOf(rich[0]).map(p => p.text).join('')).toContain('ScaffoldA');
  });

  it('matches check names case-insensitively', async () => {
    await send('/proxal ac config scaffolda');
    expect(componentsOf(rich[0]).map(p => p.text).join('')).toContain('ScaffoldA');
  });

  it('opens the global page', async () => {
    await send('/proxal ac config global');
    expect(componentsOf(rich[0]).map(p => p.text).join('')).toContain('Grace');
  });

  it('a stepper click changes the value, persists it and re-renders', async () => {
    await send('/proxal ac set ScaffoldA vl up');
    expect(config.checks.ScaffoldA.vl).toBe(15);
    expect(saved).toBe(1);
    expect(componentsOf(rich[0]).map(p => p.text).join('')).toContain('15');
  });

  it('an overview toggle re-renders the overview page it came from', async () => {
    await send('/proxal ac set FastPlaceA enabled toggle 1');
    expect(config.checks.FastPlaceA.enabled).toBe(false);
    // The overview footer shows which page of how many was re-rendered.
    const text = componentsOf(rich[0]).map(p => p.text).join('');
    expect(text).toContain('1/1');
  });

  it('rejects an unknown field without saving', async () => {
    await send('/proxal ac set ScaffoldA nonsense up');
    expect(saved).toBe(0);
    expect(messages.join('\n')).toContain('Cannot change');
  });

  it('every button in every page is a command the handler accepts', async () => {
    const pages = ['/proxal ac config 1', '/proxal ac config global',
      ...Object.keys(config.checks).map(n => `/proxal ac config ${n}`)];

    const buttons = new Set<string>();
    for (const page of pages) {
      rich = [];
      await send(page);
      expect(rich, `page ${page} rendered nothing`).toHaveLength(1);
      for (const part of componentsOf(rich[0])) {
        const click = part.clickEvent as { value?: string } | undefined;
        if (click?.value?.startsWith('/proxal ac') && click.value !== '/proxal ac off') buttons.add(click.value);
      }
    }
    expect(buttons.size).toBeGreaterThan(20);

    for (const button of buttons) {
      rich = [];
      messages = [];
      await send(button);
      expect(rich, `button "${button}" rendered no menu`).toHaveLength(1);
      expect(messages.join('\n'), `button "${button}" errored`).not.toContain('Cannot change');
      expect(messages.join('\n'), `button "${button}" errored`).not.toContain('Unknown');
    }
  });
});
