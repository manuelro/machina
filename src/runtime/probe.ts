import {probeRuntime} from './bridge.js';
for (const runtime of ['claude', 'codex'] as const) {
  console.log(JSON.stringify(await probeRuntime(runtime), null, 2));
}
