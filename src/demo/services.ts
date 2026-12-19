import {createApp} from '../factory/controller.js';
import {Settings} from '../factory/settings.js';
import {checkDemoReadiness} from '../cli/readiness.js';
import type {Services} from '../cli/ui/app.js';
import {openChat} from '../factory/chat.js';
import {maintainStorage} from '../factory/storage.js';
import {createPostmortem} from '../factory/postmortem.js';
import {createSelfHeal} from '../factory/self-heal.js';
import {listPastRuns} from '../factory/past-runs.js';
import {applyRepair, discardRepair, proveRepair, startRepair, undoRepair} from '../factory/repair.js';
import {demoAgent, demoChatAgent, demoChat, demoFailing, demoImprovement, demoMachinaFault, demoPostmortemAgent, demoRepairAgent, demoRepairOption, demoRequest, demoSelfHealAgent} from './agent.js';
import {demoIntrospection} from './introspection.js';
import {demoBench} from './repair.js';

// The runtime value only satisfies the settings shape: scripted agents replace it.
const settings = Settings.parse({runtime: 'claude', limits: {
  cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: 0.25,
}});

/** Everything the terminal needs to run the demo, without a login, Python or model calls. */
export const demoServices: Services = {
  demo: {name: 'Habit tracker', request: demoRequest, failing: demoFailing, machinaFault: demoMachinaFault, repairOption: demoRepairOption, improvement: demoImprovement, chat: demoChat},
  readiness: async (signal, onCheck) => ({...await checkDemoReadiness(signal, onCheck), settings}),
  create: (request, limits, signal, onEvent, deps) => createApp(request, limits, signal, onEvent, {...deps, agent: demoAgent(request === demoFailing ? 'failing' : request === demoMachinaFault ? 'machina fault' : deps?.baseApp ? 'improvement' : deps?.previousContract ? 'changed contract' : deps?.chat ? 'after chat' : 'new app'), demo: true}),
  introspection: demoIntrospection(settings),
  past: () => listPastRuns(true),
  records: {postmortem: (directory, limits, signal) => createPostmortem(directory, limits, signal, demoPostmortemAgent()),
    selfHeal: (directory, limits, signal) => createSelfHeal(directory, limits, signal, demoSelfHealAgent()),
    startRepair: async (directory, limits, signal, emit, deps) => startRepair(directory, limits, signal, emit, {...deps, agent: demoRepairAgent()}, await demoBench(directory)),
    proveRepair: async (directory, signal, progress) => proveRepair(directory, signal, progress, await demoBench(directory)),
    applyRepair: async (directory, accepted, signal, progress) => applyRepair(directory, accepted, signal, progress, await demoBench(directory)),
    undoRepair: async directory => undoRepair(directory, await demoBench(directory)), discardRepair: async directory => discardRepair(directory, await demoBench(directory))},
  maintain: keep => maintainStorage({keep}),
  chat: options => openChat({...options, agent: demoChatAgent()}),
  estimate: async request => ({...request === demoImprovement ? {low: 3, typical: 5, high: 30, cost_usd: 0.43} : {low: 5, typical: 10, high: 60, cost_usd: 0.86}, samples: 0, basis: 'scripted demo'}),
};
