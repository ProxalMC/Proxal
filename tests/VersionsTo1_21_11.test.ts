import { afterEach, beforeEach } from 'vitest';
import { ProxyRig } from './helpers/proxy';
import { playsOn } from './helpers/versions';

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

// One for every change in a packet Proxal reads or sends itself.
playsOn(['1.21.5', '1.21.6', '1.21.8', '1.21.9', '1.21.11'], () => rig);
