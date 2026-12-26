import { afterEach, beforeEach } from 'vitest';
import { ProxyRig } from './helpers/proxy';
import { playsOn } from './helpers/versions';

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

// One for every change in a packet Proxal reads or sends itself.
playsOn(['1.8.9', '1.9', '1.9.4', '1.10.2', '1.11.2', '1.12.2'], () => rig);
