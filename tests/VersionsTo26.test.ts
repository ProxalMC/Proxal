import { afterEach, beforeEach } from 'vitest';
import { ProxyRig } from './helpers/proxy';
import { playsOn } from './helpers/versions';

let rig: ProxyRig;
beforeEach(() => { rig = new ProxyRig(); });
afterEach(() => rig.stop());

// One for every change in a packet Proxal reads or sends itself.
playsOn(['26.1', '26.2', '26.3', '26.4', '26.4.1'], () => rig);
