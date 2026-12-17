import {createApp} from '../factory/controller.js';
import {Settings} from '../factory/settings.js';
import {checkDemoReadiness} from '../cli/readiness.js';
import type {Services} from '../cli/ui/app.js';
import {openChat} from '../factory/chat.js';
import {demoAgent, demoChatAgent, demoChat, demoImprovement, demoRequest} from './agent.js';

// The runtime value only satisfies the settings shape: scripted agents replace it.
const settings = Settings.parse({runtime: 'claude', limits: {
  cycles: 3, questions: 2, agent_seconds: 60, run_seconds: 600, check_seconds: 300, allowance_usd: 5, minimum_call_usd: 0.25,
}});

/** Everything the terminal needs to run the demo, without a login, Python or model calls. */
export const demoServices: Services = {
  demo: {name: 'Habit tracker', request: demoRequest, improvement: demoImprovement, chat: demoChat},
  readiness: async (signal, onCheck) => ({...await checkDemoReadiness(signal, onCheck), settings}),
  create: (request, limits, signal, onEvent, deps) => createApp(request, limits, signal, onEvent, {...deps, agent: demoAgent(deps?.baseApp ? 'improvement' : deps?.previousContract ? 'changed contract' : deps?.chat ? 'after chat' : 'new app'), demo: true}),
  chat: options => openChat({...options, agent: demoChatAgent()}),
  estimate: async request => ({...request === demoImprovement ? {low: 3, typical: 5, high: 30, cost_usd: 0.43} : {low: 5, typical: 10, high: 60, cost_usd: 0.86}, samples: 0, basis: 'scripted demo'}),
};
