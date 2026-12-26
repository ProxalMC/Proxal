import { beforeEach, describe, expect, it } from 'vitest';
import Aliases from '../plugins/aliases';
import type { AliasesConfig } from '../plugins/aliases/Command';
import { hostRig } from './helpers/plugin';

let host: ReturnType<typeof hostRig<AliasesConfig>>;
let config: AliasesConfig;

beforeEach(() => {
  host = hostRig('aliases', new Aliases());
  config = host.config;
  host.start();
});

/** What the player types. Proxal hands `/proxal alias` on, and has a look at everything else first. */
function dispatchChat(message: string) {
  const [first, name, ...args] = message.split(/\s+/);
  if (first === '/proxal') host.run(name!, ...args);
  return { cancelled: host.fire('c2s:chat', { message }) };
}

const serverMessages = (): string[] => host.typed;
const clientText = (): string => JSON.stringify([host.chat, host.menus]);

describe('alias system', () => {
  it('1. bare /pc expands to the channel command', () => {
    const event = dispatchChat('/pc');
    expect(event.cancelled).toBe(true);
    expect(serverMessages()).toEqual(['/chat p']);
  });

  it('2. /pc <text> uses the {args} form', () => {
    dispatchChat('/pc DAS IST EIN TEST');
    expect(serverMessages()).toEqual(['/pc DAS IST EIN TEST']);
  });

  it('3. /ac <text> uses its own {args} form', () => {
    dispatchChat('/ac hello all');
    expect(serverMessages()).toEqual(['/ac hello all']);
  });

  it('4. alias matching is case-insensitive', () => {
    dispatchChat('/PC');
    expect(serverMessages()).toEqual(['/chat p']);
  });

  it('5. an unknown command is left alone', () => {
    const event = dispatchChat('/somethingelse hi');
    expect(event.cancelled).toBe(false);
    expect(serverMessages()).toEqual([]);
  });

  it('6. plain chat is left alone', () => {
    const event = dispatchChat('pc is not a command');
    expect(event.cancelled).toBe(false);
  });

  it('7. /proxal alias add stores and persists a new alias', () => {
    dispatchChat('/proxal alias add gg /achat gg | /msg {args}');
    const stored = config.aliases.find(a => a.name === 'gg');
    expect(stored).toEqual({ name: 'gg', command: '/achat gg', withArgs: '/msg {args}' });
    expect(host.save).toHaveBeenCalled();
  });

  it('8. a newly added alias works immediately', () => {
    dispatchChat('/proxal alias add sh /shout | /shout {args}');
    dispatchChat('/sh hi there');
    expect(serverMessages()).toEqual(['/shout hi there']);
  });

  it('9. adding an existing alias edits it in place', () => {
    dispatchChat('/proxal alias add pc /chat party | /pchat {args}');
    expect(config.aliases.filter(a => a.name === 'pc')).toHaveLength(1);
    dispatchChat('/pc yo');
    expect(serverMessages()).toEqual(['/pchat yo']);
  });

  it('10. /proxal alias args sets only the message form', () => {
    dispatchChat('/proxal alias args pc /party chat {args}');
    dispatchChat('/pc yo');
    dispatchChat('/pc');
    expect(serverMessages()).toEqual(['/party chat yo', '/chat p']);
  });

  it('11. /proxal alias args with no template drops back to appending', () => {
    dispatchChat('/proxal alias args pc');
    expect(config.aliases.find(a => a.name === 'pc')?.withArgs).toBeUndefined();
    dispatchChat('/pc yo');
    expect(serverMessages()).toEqual(['/chat p yo']);
  });

  it('12. /proxal alias remove deletes the alias', () => {
    dispatchChat('/proxal alias remove pc');
    expect(config.aliases.some(a => a.name === 'pc')).toBe(false);
    const event = dispatchChat('/pc');
    expect(event.cancelled).toBe(false);
  });

  it('13. /proxal alias lists every alias', () => {
    dispatchChat('/proxal alias');
    const text = clientText();
    expect(text).toContain('/pc');
    expect(text).toContain('/chat p');
    expect(text).toContain('alias remove pc');
  });

  it('14. an alias may target a /proxal command', () => {
    dispatchChat('/proxal alias add ws /proxal ws on');
    dispatchChat('/ws');
    expect(serverMessages()).toEqual(['/proxal ws on']);
  });

  it('15. an expansion is never re-aliased', () => {
    dispatchChat('/proxal alias add loop /loop');
    dispatchChat('/loop');
    expect(serverMessages()).toEqual(['/loop']);
  });

  it('16. an alias without arguments falls back to appending text', () => {
    dispatchChat('/proxal alias add hub /server hub');
    dispatchChat('/hub 2');
    expect(serverMessages()).toEqual(['/server hub 2']);
  });

  it('17. /stats <player> runs the BedWars lookup inside the proxy', () => {
    expect(dispatchChat('/stats Steve').cancelled).toBe(true);
    expect(serverMessages()).toEqual(['/proxal bw stats Steve']);
  });

  it('18. add without a command reports usage', () => {
    dispatchChat('/proxal alias add oops');
    expect(clientText()).toContain('Usage');
    expect(config.aliases.some(a => a.name === 'oops')).toBe(false);
  });
});

it('sends $ sequences in the typed text unchanged', () => {
  dispatchChat('/pc costs $$5 and $& more');
  expect(serverMessages()).toEqual(['/pc costs $$5 and $& more']);
});
