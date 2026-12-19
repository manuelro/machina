import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, chmod, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runAgent, probeRuntime, accountingNotice, type AgentRequest} from '../src/runtime/bridge.js';

async function fixture(code: string, run: (python: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'machina-bridge-'));
  const python = join(dir, 'fixture-python');
  await writeFile(python, `#!/usr/bin/env python3\n${code}\n`); await chmod(python, 0o755);
  try {await run(python, dir);} finally {await rm(dir, {recursive: true, force: true});}
}
const request: AgentRequest = {version: 1, runtime: 'codex', role: 'specifier', prompt: 'fixture',
  schema: {type: 'object'}, workspace: '/tmp/work', artifacts: '/tmp/artifacts', timeout_seconds: 1};
const result = {version: 1, type: 'result', status: 'ok', exit_code: 0, reply: {ok: 'yes'},
  success_terminator: 'turn.completed', reported_cost_usd: null, usage: {}, reason: null,
  artifacts: '/tmp/artifacts', elapsed_seconds: .01};

test('JSON stdin request, validated result and unknown accounting', async () => {
  await fixture(`import json,sys\nr=json.load(sys.stdin)\nassert r['prompt']=='fixture'\nprint(${JSON.stringify(JSON.stringify(result))},flush=True)`, async python => {
    const reply = await runAgent(request, {python});
    assert.equal(reply.status, 'ok'); assert.match(accountingNotice(reply)!, /unknown/);
  });
});

test('reject malformed, missing, duplicate, nonzero and false-success replies', async () => {
  for (const code of [
    "import sys; sys.stdin.read(); print('not JSON',flush=True)",
    'import sys; sys.stdin.read()',
    `import sys;sys.stdin.read();print(${JSON.stringify(JSON.stringify(result))});print(${JSON.stringify(JSON.stringify(result))})`,
    `import sys;sys.stdin.read();print(${JSON.stringify(JSON.stringify(result))});sys.exit(1)`,
    `import sys;sys.stdin.read();print(${JSON.stringify(JSON.stringify({...result, success_terminator: null}))})`,
  ]) await fixture(code, async python => {await assert.rejects(runAgent(request, {python}));});
});

test('probe result crosses the real Python bridge without model calls', async () => {
  // Empty PATH makes this a deterministic missing-executable readiness check.
  const saved = process.env.PATH;
  process.env.PATH = '/nonexistent';
  try {
    const probe = await probeRuntime('codex');
    assert.equal(probe.executable, null); assert.equal(probe.authenticated, false);
    assert.match(probe.blockers.join(' '), /not on PATH/);
  } finally {process.env.PATH = saved;}
});

test('real bridge rejects an invalid request before any runtime call', async () => {
  await assert.rejects(runAgent(request), /bridge failed/i);
});

test('abort cancels bridge and its tracked descendant group', async () => {
  await fixture(`import json,sys,subprocess,signal,time\nfrom pathlib import Path\nsys.stdin.read()\np=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)'],start_new_session=True)\nPath(__file__).with_suffix('.pid').write_text(str(p.pid))\nprint(json.dumps({'version':1,'type':'process','state':'started','pid':p.pid}),flush=True)\ndef stop(*args):\n import os\n os.killpg(p.pid,signal.SIGTERM);p.wait()\n print(json.dumps({'version':1,'type':'process','state':'exited','pid':p.pid}),flush=True)\n sys.exit(0)\nsignal.signal(signal.SIGTERM,stop)\ntime.sleep(60)`, async (python, dir) => {
    const controller = new AbortController();
    await assert.rejects(runAgent(request, {python, signal: controller.signal, onEvent(event) {
      if (event.type === 'process' && event.state === 'started') controller.abort();
    }}), /cancelled/);
    const pid = Number(await readFile(join(dir, 'fixture-python.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
  });
});

test('bridge crash triggers cleanup of independently owned runtime group', async () => {
  await fixture(`import json,sys,subprocess,os,time\nfrom pathlib import Path\nsys.stdin.read()\np=subprocess.Popen([sys.executable,'-c','import time; time.sleep(60)'],start_new_session=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)\nPath(__file__).with_suffix('.pid').write_text(str(p.pid))\nprint(json.dumps({'version':1,'type':'process','state':'started','pid':p.pid}),flush=True)\nos._exit(1)`, async (python, dir) => {
    await assert.rejects(runAgent(request, {python}), /bridge|process group/i);
    const pid = Number(await readFile(join(dir, 'fixture-python.pid'), 'utf8'));
    assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
  });
});

test('stored-account bridge does not inherit API-key overrides', async () => {
  const saved=process.env.CODEX_API_KEY;process.env.CODEX_API_KEY='controlled-test-value';
  try {
    await fixture(`import os,json,sys\njson.load(sys.stdin)\nassert 'CODEX_API_KEY' not in os.environ\nprint(${JSON.stringify(JSON.stringify(result))},flush=True)`, async python => {
      assert.equal((await runAgent(request,{python})).status,'ok');
    });
  } finally {if(saved===undefined)delete process.env.CODEX_API_KEY;else process.env.CODEX_API_KEY=saved;}
});

test('activity and account events cross the bridge, and malformed ones are rejected', async () => {
  const account = {version: 1, type: 'account', windows: [{name: 'session', used: .56, resets_at: 1797655800}]}; const busy = {version: 1, type: 'activity', busy: true};
  const send = (...events: object[]) => `import sys\nsys.stdin.read()\n${[...events, {...result, command_seconds: 2.5}].map(event => `print(${JSON.stringify(JSON.stringify(event))},flush=True)`).join('\n')}`;
  await fixture(send(busy, account), async python => {
    const seen: unknown[] = []; const reply = await runAgent({...request, timeout_seconds: 2700, model_seconds: 600, command_seconds: 300}, {python, onEvent: event => {if (event.type !== 'result') seen.push(event);}});
    assert.deepEqual(seen, [busy, account]); assert.equal(reply.command_seconds, 2.5);
  });
  await fixture(send({...busy, busy: 'yes'}), async python => {await assert.rejects(runAgent(request, {python}));});
});
