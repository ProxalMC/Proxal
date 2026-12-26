import { beforeEach, describe, expect, it, vi } from 'vitest';
import { iconsCommand, IconsConfig } from '../plugins/icons/Command';
import { commandRig } from './helpers/plugin';

let rig: ReturnType<typeof commandRig<IconsConfig>>;
const icons = { switchOff: vi.fn(), refresh: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  rig = commandRig('icons', (ctx, args) => iconsCommand(ctx, icons, args));
});

describe('/proxal icons', () => {
  it.each(['/proxal icons', '/proxal icons off'])('switches the plugin off with %s', async (line) => {
    await rig.type(line);
    expect(icons.switchOff).toHaveBeenCalledOnce();
    expect(rig.text()).toContain('Icons OFF');
  });

  it('links the zip for installing by hand, and goes back to offering it', async () => {
    await rig.type('/proxal icons manual');
    expect(rig.config.installed).toBe(true);
    expect(rig.text()).toContain('open_url');
    expect(rig.text()).toContain('/proxal-icons.zip');

    await rig.type('/proxal icons on');
    expect(rig.config.installed).toBe(false);
    expect(rig.save).toHaveBeenCalledTimes(2);
    expect(icons.refresh).toHaveBeenCalledTimes(2);
  });

  it('rejects an argument that is neither on nor off', async () => {
    await rig.type('/proxal icons maybe');
    expect(icons.switchOff).not.toHaveBeenCalled();
    expect(rig.text()).toContain('/proxal icons');
  });
});
