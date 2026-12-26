import { afterEach, beforeEach } from 'vitest';
import { ProxyRig } from './helpers/proxy';
import { playsOn } from './helpers/versions';

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

// One for every change in a packet Proxal reads or sends itself.
playsOn(['1.13.2', '1.14.4', '1.15.2', '1.16.1', '1.16.5', '1.17.1', '1.18.2'], () => rig);
