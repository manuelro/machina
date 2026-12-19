"""Actual Machina entry in a POSIX PTY; only controlled CLI processes, no models.

The fixture is a narrow CLI boundary, not an agent simulation framework.
It implements local help/auth and fixed protocol outcomes for transport checks.
"""
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time
import unittest

ROOT = Path(__file__).resolve().parents[2]
NODE = shutil.which('node')
TSX = ROOT/'node_modules/tsx/dist/cli.mjs'
SETTINGS = '''runtime: claude
limits:
  cycles: 3
  questions: 2
  agent_seconds: 600
  run_seconds: 2700
  check_seconds: 300
  allowance_usd: 5
  minimum_call_usd: 0.25
'''
CLI = r'''#!/usr/bin/env python3
import json,os,signal,subprocess,sys,time
from pathlib import Path
root=Path(os.environ['FIXTURE_ROOT'])
args=sys.argv[1:]
with (root/'invocations.jsonl').open('a') as f:f.write(json.dumps(args)+'\n')
if '--version' in args:
 print('fixture-claude-1');sys.exit(0)
if '--help' in args:
 print('--safe-mode --strict-mcp-config --tools --json-schema --no-session-persistence --permission-mode dontAsk --allowedTools --max-budget-usd');sys.exit(0)
if args==['auth','status']:
 print(json.dumps({'loggedIn':not (root/'logged-out').exists(),'authMethod':'claude.ai'}));sys.exit(0)
if '-p' not in args:sys.exit(9)
prompt=sys.stdin.read()
if 'usage limit app' in prompt:
 print(json.dumps({'type':'result','subtype':'success','is_error':True,'num_turns':1,'total_cost_usd':0,'result':"You've hit your session limit"}),flush=True);sys.exit(1)
if 'bad json app' in prompt:
 print('not-json',flush=True);sys.exit(0)
if 'runtime fail app' in prompt:
 print(json.dumps({'type':'error','message':'controlled runtime failure'}),flush=True);sys.exit(7)
if 'missing terminator app' in prompt:
 print(json.dumps({'type':'assistant','message':{'content':[]}}),flush=True);sys.exit(0)
if 'cancel app' in prompt:
 child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(120)'])
 bridge=os.getppid()
 app=int(subprocess.check_output(['/bin/ps','-p',str(bridge),'-o','ppid='],text=True).strip())
 (root/'active.json').write_text(json.dumps({'runtime':os.getpid(),'child':child.pid,'bridge':bridge,'app':app}))
 def stop(*args):
  child.terminate();child.wait();sys.exit(0)
 signal.signal(signal.SIGTERM,stop)
 print(json.dumps({'type':'system','subtype':'fixture_waiting'}),flush=True)
 while True:time.sleep(.1)
schema=json.loads(args[args.index('--json-schema')+1])
props=schema['properties']
if 'assumptions' in props: # specifier contract
 payload={'overview':{'title':'Fixture app','summary':'A controlled static app for the CLI boundary check.','stack':['HTML','CSS','JavaScript'],'reuses_existing_assets':False,'assets_note':'greenfield build'},'criteria':[{'id':'AC-01','title':'Fixture AC-01','description':'A local static app','scope':'change','verification':'browser' if 'verification-only app' in prompt else 'test' if ('focused validator app' in prompt or 'failed focused app' in prompt) else 'source'}],'assumptions':['Controlled boundary check, not a real agent run']}
 if 'change_plan' in props:
  payload['change_plan']={'summary':'Improve the existing page title.','steps':['Update the existing page','Build and check the result'],
   'changes':[{'title':'Updates the page title','module':'Page','paths':['index.html'],'action':'modify','description':'Update the title in the current page'}],
   'preserved':['Retain existing assets and page behavior'],'validation':['Run npm run build'],'risks':[]}
elif 'outcome' in props and 'findings' in props: # bounded Machina introspection
 payload={'outcome':'no_change','message':'No change justified by the controlled fixture.','points':[{'about':'next','text':'Look again later.'}],'findings':[],'open_questions':[]}
elif 'issues' in props: # specifier review
 payload={'status':'accepted','criteria':[{'id':'AC-01','verdict':'met','gap':'none','evidence':'index.html present in delivered bundle'}],'issues':[],'needs':[]}
 if 'Verification-only fixture' in prompt:
  payload={'status':'revise','criteria':[{'id':'AC-01','verdict':'uncertain','gap':'browser','evidence':'Actual browser checks were unavailable'}],'issues':['Verify the static app in a browser'],'needs':[]}
elif 'answer' in props: # specifier clarification
 payload={'status':'answered','answer':'Controlled clarification within scope','criteria':['AC-01'],'reason':''}
else: # builder submission: write a minimal buildable static app into the workspace
 Path('package.json').write_text(json.dumps({'name':'fixture-app','version':'1.0.0','scripts':{'build':'node build.js'}}))
 Path('package-lock.json').write_text(json.dumps({'name':'fixture-app','version':'1.0.0','lockfileVersion':3,'requires':True,'packages':{'':{'name':'fixture-app','version':'1.0.0'}}}))
 Path('build.js').write_text("const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});fs.copyFileSync('index.html','dist/index.html')")
 if 'focused validator app' in prompt or 'failed focused app' in prompt:
  first=not (root/'focused-built').exists();(root/'focused-built').touch()
  Path('validator.cjs').write_text('module.exports=value=>value.trim().length'+('>=0' if first and 'failed focused app' in prompt else '>0'))
  Path('factory.test.cjs').write_text("const assert=require('node:assert/strict');const validate=require('./validator.cjs');assert.equal(validate(''),false,'AC-01 empty input');assert.equal(validate('  '),false,'AC-01 whitespace');assert.equal(validate('valid'),true,'AC-01 valid input');console.log('AC-01 focused assertions passed')")
  manifest=json.loads(Path('package.json').read_text());manifest['scripts']['test:factory']='node factory.test.cjs';Path('package.json').write_text(json.dumps(manifest))
 Path('index.html').write_text('<!doctype html><title>improved fixture</title>' if 'This is an improvement to an existing app.' in prompt else '<!doctype html><title>fixture</title>')
 payload={'status':'ready_for_review','summary':'Controlled fixture static app','changed_files':['package.json','build.js','index.html'],'commands':['npm run build'],'outcomes':['emitted dist/'],'gaps':[],'question':'','reason':''}
if 'changed_files' in props and 'verification-only app' in prompt:payload['summary']='Verification-only fixture: browser checks unavailable'
cost=5 if 'known allowance app' in prompt else None if 'unknown cost app' in prompt else None if ('partial cost app' in prompt and 'assumptions' in props) else 0.01
print(json.dumps({'type':'result','subtype':'success','is_error':False,'num_turns':1,'structured_output':payload,'total_cost_usd':cost,'usage':{'input_tokens':1,'output_tokens':1}}),flush=True)
'''
ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')


class Terminal:
    def __init__(self, root, env, command=None):
        self.root=root
        self.master,self.slave=pty.openpty()
        self.before=termios.tcgetattr(self.slave)
        fcntl.ioctl(self.slave,termios.TIOCSWINSZ,struct.pack('HHHH',40,100,0,0))
        self.output=b''
        self.cursor=0
        self.closed=False
        self.proc=subprocess.Popen(command or [NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts')],cwd=root,env=env,
            stdin=self.slave,stdout=self.slave,stderr=self.slave,start_new_session=True)
    def read(self, seconds=.1):
        deadline=time.monotonic()+seconds
        while time.monotonic()<deadline:
            ready,_,_=select.select([self.master],[],[],min(.05,max(0,deadline-time.monotonic())))
            if ready:
                try:data=os.read(self.master,65536)
                except OSError as e:
                    if e.errno==errno.EIO:break
                    raise
                if not data:break
                self.output+=data
        return ANSI.sub('',self.output.decode(errors='replace'))
    def expect(self, text, timeout=12):
        deadline=time.monotonic()+timeout
        while time.monotonic()<deadline:
            output=self.read()
            found=output.find(text,self.cursor)
            if found>=0:
                self.cursor=found+len(text)
                return output
            if self.proc.poll() is not None:break
        raise AssertionError(f'Expected {text!r}; exit={self.proc.poll()}; last output:\n{self.read()[-3000:]}')
    def write(self,text):
        os.write(self.master,text.encode());self.read(.12)
    def choose(self,label):
        for _ in range(20):
            frame=self.read(.03).rsplit('Software Factory · Machina',1)[-1]
            selected=re.findall(r'^\s*❯ ([^\r\n]+)',frame,re.MULTILINE)
            if selected and re.split(r'\s{2,}',re.sub(r'^[?✖✔■·] ','',selected[-1].strip()))[0]==label:
                self.write('\r');return
            self.write('\x1b[B')
        raise AssertionError(f'Choice not found: {label}; last frame: {self.read()[-2000:]}')
    def finish(self,expected):
        deadline=time.monotonic()+12
        while self.proc.poll() is None and time.monotonic()<deadline:self.read(.1)
        if self.proc.poll() is None:raise AssertionError('CLI failed to exit within cleanup deadline')
        self.read(.2)
        if self.proc.returncode!=expected:raise AssertionError(f'Expected exit {expected}, got {self.proc.returncode}: {self.read()[-2000:]}')
        if termios.tcgetattr(self.slave)!=self.before:raise AssertionError('TTY attributes were not restored')
        if b'\x1b[?25h' not in self.output:raise AssertionError('Cursor was not restored')
        if re.search(rb'\x1b\[[0-9;]*m',self.output):raise AssertionError('NO_COLOR did not override FORCE_COLOR')
    def close(self):
        if self.closed:return
        self.closed=True
        if self.proc.poll() is None:
            os.killpg(self.proc.pid,signal.SIGKILL);self.proc.wait()
        for fd in (self.master,self.slave):os.close(fd)


@unittest.skipUnless(NODE and TSX.exists() and os.name=='posix','Requires installed Node/tsx and POSIX TTY')
class TerminalChecks(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='machina-terminal-');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);(self.root/'settings.yml').write_text(SETTINGS)
        cli=self.root/'bin';cli.mkdir();(cli/'claude').write_text(CLI);(cli/'claude').chmod(0o755)
        self.env={**os.environ,'PATH':str(cli)+os.pathsep+os.environ['PATH'],'FIXTURE_ROOT':str(self.root),
                  'FACTORY_RUNS_DIR':str(self.root/'runs'),'MACHINA_SELF_DIR':str((self.root/'self').resolve()),'MACHINA_PREVIEWS_DIR':str(self.root/'previews'),'TERM':'xterm-256color','NO_COLOR':'1','FORCE_COLOR':'3'}
        self.env.pop('CI',None);self.env.pop('CONTINUOUS_INTEGRATION',None)
    def start(self):
        term=Terminal(self.root,self.env);self.addCleanup(term.close);return term
    def paid_invocations(self):
        path=self.root/'invocations.jsonl'
        return [row for line in path.read_text().splitlines() if '-p' in (row:=json.loads(line))] if path.exists() else []
    def submit(self,term,request):
        term.expect('❯ New app');term.write('\r');term.expect('Describe the app');term.write(request);term.write('\r')
    def proceed(self,term,existing=False):
        # After the contract call, review the overview + pre-flight estimate and Proceed to build.
        term.expect('Ready to change' if existing else 'Ready to build: is this what you meant?');term.expect('It must')
        if existing:
            term.write('\x1b[C');term.expect('0 new · 1 changed · 0 removed');term.expect('Updates the page title');term.expect('Full plan: ')
        term.expect('❯ Build it');term.write('\r')
    def run_information(self,term,cost):
        # The headline, above the page tabs, carries the outcome, time and cost.
        term.choose('View details');term.expect(cost);term.expect('[ What happened ]')
    def run_folders(self):
        return [path for path in (self.root/'runs').iterdir() if path.is_dir()]
    def assert_dead(self,pid):
        with self.assertRaises(ProcessLookupError):os.kill(pid,0)

    def test_menu_empty_escape_recheck_and_exit_make_no_model_calls(self):
        term=self.start();term.expect('❯ New app');term.write('\r');term.expect('Describe the app');term.write('\r')
        term.expect('Describe an app before submitting');term.write('\x1b');term.expect('❯ New app')
        term.choose('Setup and tools');term.expect('❯ Recheck readiness');term.write('\r');term.expect('Checking setup');term.expect('❯ Recheck readiness')
        # The runtime selector is offered in the menu without making any model call.
        term.write('\x1b[B');term.expect('❯ Switch to Codex');term.write('\x1b');term.expect('❯ Setup and tools')
        # Batched keys must retain selection even before React's next render.
        term.write('\x1b[B\r');term.finish(0)
        self.assertEqual(self.paid_invocations(),[])
        self.assertEqual(list((self.root/'runs').iterdir()),[])

    def test_introspection_through_actual_bridge_is_explicit_bounded_and_reopens_free(self):
        term=self.start();term.expect('❯ New app');term.choose('Machina');term.expect('How Machina itself is doing')
        term.choose('New introspection');term.expect('up to $0.50, apart from your runs')
        self.assertEqual(self.paid_invocations(),[])
        term.choose('Start introspection (paid)');term.expect('No change recommended',25)
        sessions=list((self.root/'self'/'sessions').iterdir())
        self.assertEqual(len(sessions),1)
        saved=json.loads((sessions[0]/'manifest.json').read_text())
        self.assertIn(saved['status'],['completed','partial'])
        self.assertEqual(saved['budgets']['calls'],1)
        self.assertEqual(saved['knownCostUsd'],.01)
        self.assertEqual(saved['unknownCostCalls'],0)
        request=json.loads((sessions[0]/'call-1'/'request.json').read_text())
        self.assertEqual(request['role'],'specifier')
        self.assertEqual(request['artifact_limit_bytes'],524288)
        term.choose('Back');term.choose('Past introspections');term.write('\r');term.expect('No change recommended')
        self.assertEqual(len(self.paid_invocations()),1)
        term.choose('Back');term.choose('Back');term.choose('Exit');term.finish(0)

    def test_demo_runs_without_settings_python_or_an_agent_cli(self):
        (self.root/'settings.yml').unlink();self.env['MACHINA_PYTHON']='/nonexistent-python'
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('Demo · scripted agents');term.expect('❯ Run the demo');term.write('\r')
        term.expect('Ready to build: is this what you meant?');term.expect('Reject blank names with a message')
        term.expect('Not included: editing, deleting, reminders');term.expect('$0.06 (sample) to write this contract');term.expect('scripted agents');term.write('\r')
        term.expect('Round 1 of up to 3');term.expect('● Check it',30);term.expect('✖ Check it',30)
        term.expect('Tests failed → sent back to the Builder',30);term.expect('Round 2 of up to 3   fixing what failed')
        term.expect('Build and tests passed → accepted',30);term.expect('of work · $0.92 (sample) · 2 rounds')
        term.choose('View details');term.expect('Accepted after 2 rounds');term.expect('✖ AC-03 rejects empty and blank names')
        # The scripted improvement shows the change plan, then builds on the same app.
        term.choose('Back to result');term.choose('Improve this app: add deleting')
        term.expect('Ready to change Habit tracker: is this what you meant?');term.expect('It must keep')
        term.write('\x1b[C');term.expect('[ Change plan ]');term.expect("Won't change");term.write('\r')
        term.expect('Update complete',30);self.assertNotIn('Improve this app',term.read().split('Update complete')[-1])
        term.choose('Exit');term.finish(0)
        self.assertFalse((self.root/'invocations.jsonl').exists()) # no agent CLI was started

    def test_demo_previews_introspection_on_sample_runs(self):
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('❯ Run the demo');term.choose('Machina introspection');term.expect('Suggestions · 1 waiting',15)
        term.choose('Past introspections');term.expect('✖ Stopped by an error');term.choose('More evidence needed');term.expect('Do next')
        term.choose('Back');term.choose('New introspection');term.expect('scripted replies');term.choose('Start introspection (scripted, no cost)')
        term.expect('The scripted agent is working');term.expect('has not been tested by a real run yet',20);term.expect('Not known')
        term.choose('Back');term.choose('Back');term.choose('Exit');term.finish(0)
        self.assertEqual(self.paid_invocations(),[])

    def test_failing_demo_shows_the_diagnosis_log_and_postmortem(self):
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('❯ Run the demo');term.choose('Run the demo, ending in a failure');term.expect('❯ Build it',15);term.write('\r')
        term.expect('App creation failed',60);term.expect('The app failed a factory check')
        term.choose('View diagnosis and log');term.expect('AC-03 not met');term.expect('Available. Choose Create postmortem')
        term.write('\x1b[C');term.expect('Run log 1/');term.expect('Started with scripted demo agents')
        term.choose('Back');term.choose('Create postmortem');term.expect('scripted and costs nothing');term.choose('Create it (scripted, no cost)')
        term.expect('The same test failed after both repairs',15);term.expect('(sample)')
        term.choose('Back');term.choose('Back to menu');term.expect('❯ Run the demo');term.choose('Past runs');term.expect('[ All 1 ]');term.expect('The app failed a factory check')
        term.choose('Back to menu');term.choose('Exit');term.finish(0)
        self.assertFalse((self.root/'invocations.jsonl').exists()) # no agent CLI was started

    def test_machina_problem_demo_shows_self_heal_options(self):
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('❯ Run the demo');term.choose('Run the demo, ending in a Machina problem');term.expect('❯ Build it',15);term.write('\r')
        term.expect('The reviewer was not given source it needed',60);term.choose('Machina repair options');term.expect('Find out why Machina stopped short?');term.expect('scripted, no cost')
        term.choose('Diagnose the problem');term.expect('Machina repair options 1/2',20);term.expect('Observed in src/factory/bundle.ts')
        term.choose('Choose option 1');term.expect('Repair in Mirror (next)');term.expect('You chose option 1')
        # The question about Mirror is its own screen, so the choice never looks ignored.
        term.choose('Repair Mirror with this change (scripted, no cost)');term.expect('small stand-in project',20);term.expect('Replace what is in Mirror?',20)
        term.choose('Replace it and start the repair (scripted, no cost)');term.expect('Repair in Mirror (working)');term.expect('❯ Build it',20);term.write('\r');term.expect('Machina is repairing itself');term.expect('Fix: ');term.expect('Repair Machina')
        term.expect('Repair built in Mirror',30);term.choose('Check this repair');term.expect('Not proven yet')
        self.assertNotIn('Improve this app',term.read().split('Repair built in Mirror')[-1])
        term.choose('Prove the repair');term.expect('Prove (working)');term.expect('Proven: the original failure no longer happens',60);term.expect('about saving habits missing before')
        term.choose('Apply to Machina');term.expect('Applied to the stand-in',60);term.choose('Undo the repair');term.expect('The previous files are back',30)
        term.choose('Back');term.choose('Back to menu');term.expect('❯ Run the demo');term.choose('Exit');term.finish(0)
        self.assertFalse((self.root/'invocations.jsonl').exists()) # no agent CLI was started

    def test_machina_problem_demo_lets_the_operator_confirm_a_check(self):
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('❯ Run the demo');term.choose('Run the demo, ending in a Machina problem');term.expect('❯ Build it',15);term.write('\r')
        term.expect('The reviewer was not given source it needed',60);term.choose('View pending checks');term.expect('1 check needs you')
        term.write('\r');term.expect('[ Requirement ]');term.expect('instead of failing.');term.write('\x1b[C');term.expect("Reviewer's evidence")
        term.choose('I checked this: it works');term.expect('How did you check it?');term.write('Reloaded the page');term.write('\r')
        term.expect('App creation complete · 1 check confirmed by you');term.expect('4/5 met by the reviewer');term.expect('Reloaded the page')
        self.assertTrue(next((self.root/'runs').glob('*/confirmed.yml')).exists())
        term.choose('Back to menu');term.expect('❯ Run the demo');term.choose('Past runs');term.expect('Confirmed by you')
        term.choose('Back to menu');term.choose('Exit');term.finish(0)
        self.assertFalse((self.root/'invocations.jsonl').exists()) # no agent CLI was started

    def test_demo_chat_shapes_the_contract(self):
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('❯ Run the demo');term.choose('Run the demo, starting with a chat')
        term.expect('Shape the idea');term.expect('A habit tracker where I can see my streaks');term.write('\r')
        term.expect('Still open');term.expect('When a streak breaks');term.expect('Only after a missed day');term.write('\r')
        term.expect('Accounts');term.expect('That is the whole demo chat');term.expect('❯ Write the contract');term.write('\r')
        term.expect('Leave out accounts, editing and deleting');term.expect('$0.10 (sample) to talk and write this contract');term.write('\r')
        term.expect('App creation complete',30);term.choose('Exit');term.finish(0)

    def test_demo_chat_keeps_an_unchanged_contract(self):
        term=Terminal(self.root,self.env,[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--demo']);self.addCleanup(term.close)
        term.expect('❯ Run the demo');term.write('\r');term.expect('❯ Build it',15);term.choose('Talk it through')
        term.expect('same as the contract');term.write('\r');term.expect('starts again from zero');term.expect('nothing changed, no cost')
        term.write('\x1b[B');term.expect('❯ Back to the contract');term.write('\r')
        term.expect('$0.08 (sample) to talk and write this contract');self.assertEqual(len(list(self.root.glob('**/request.yml'))),1)
        term.choose('Talk it through');term.write('\r');term.expect('2 changes since the contract');term.expect('❯ Update the contract');term.write('\r')
        term.expect('Leave out accounts and syncing',15);term.write('\r');term.expect('App creation complete',30);term.choose('Exit');term.finish(0)

    def test_blocked_readiness_rechecks_without_relaunch(self):
        blocked=self.root/'logged-out';blocked.touch();term=self.start();term.expect('Setup needs attention');term.expect('❯ New app')
        term.write('\r');term.expect('New app needs this fixed first');term.expect('❯ Recheck readiness')
        blocked.unlink();term.write('\r');term.expect('Describe the app') # it continues with what was chosen
        term.write('\x1b');term.expect('❯ New app');term.choose('Exit');term.finish(0);self.assertEqual(self.paid_invocations(),[])

    def test_changed_prerequisite_preserves_draft(self):
        term=self.start();term.expect('❯ New app');term.write('\r');term.expect('Describe the app');term.write('preserved request')
        (self.root/'logged-out').touch();term.write('\r');term.expect('draft is preserved')
        # Look at the newly rendered frame rather than the earlier typing output.
        frame=term.read().split('Describe the app you want to build:')[-1]
        self.assertIn('preserved request',frame);self.assertEqual(self.paid_invocations(),[])
        term.write('\x03');term.expect('❯ New app') # Ctrl-C from the request backs out to the menu
        term.write('\x03');term.finish(130) # Ctrl-C at the top menu exits

    def test_result_and_second_app_through_actual_bridge(self):
        term=self.start();self.submit(term,'first fixture app');self.proceed(term);term.expect('App creation complete')
        term.expect('Passed for current source')
        # One full conversation = contract + builder + review.
        self.assertEqual(len(self.paid_invocations()),3)
        term.choose('New app');term.expect('Describe the app');term.write('second fixture app');term.write('\r')
        self.proceed(term) # review the estimate and Proceed the second app
        deadline=time.monotonic()+20
        while len(self.paid_invocations())<6 and time.monotonic()<deadline:term.read(.1)
        # Wait for the second report, not the first result retained in scrollback.
        while len(list((self.root/'runs').glob('*/report.yml')))<2 and time.monotonic()<deadline:term.read(.1)
        self.assertEqual(len(self.paid_invocations()),6)
        runs=self.run_folders();self.assertEqual(len(runs),2)
        for run in runs:
            self.assertTrue((run/'report.yml').is_file());self.assertTrue((run/'transcript.md').is_file())
            for i in [1,2,3]:
                # The controller deletes the transport's copy only when it is byte-identical, so its absence proves
                # that the CLI received exactly the saved prompt.
                self.assertTrue((run/f'message-{i}-prompt.txt').is_file());self.assertTrue((run/f'call-{i}/stdout.jsonl').is_file())
                self.assertFalse((run/f'call-{i}/prompt.txt').exists())
            messages=[json.loads(line) for line in (run/'messages.jsonl').read_text().splitlines()]
            outgoing=[m for m in messages if m.get('sender')=='controller']
            self.assertEqual([m['purpose'] for m in outgoing],['contract','implementation','review'])
            builder=next(message for message in messages if message.get('recipient')=='builder')
            self.assertEqual(builder['parents'],['message-1-reply'])
            self.assertEqual([Path(item['artifact']).name for item in builder['context']],['request.yml','execution-contract.txt','spec.yml'])
        # Browse these saved apps from npm start's main menu, without inspect arguments.
        term.read(.3);term.cursor=len(term.read());term.write('\x03');term.expect('❯ New app')
        term.choose('Saved apps');term.expect('❯ Second Fixture App')
        term.write('\r');term.expect('Complete · 1 of 1 checks met')
        self.assertEqual(len(self.paid_invocations()),6)
        term.choose('Back to menu');term.expect('❯ New app');term.choose('Exit');term.finish(0)

    def test_improve_existing_app_through_actual_bridge_preserves_assets_and_parent(self):
        term=self.start();self.submit(term,'base fixture app');self.proceed(term);term.expect('App creation complete')
        parent=self.run_folders()[0]
        assets=parent/'source-1'/'public';assets.mkdir();(assets/'brand.svg').write_text('<svg>retained branding</svg>')
        term.choose('Improve this app');term.expect('Describe the improvements')
        term.write('Improve the existing page');term.write('\r');self.proceed(term,existing=True)
        term.expect('Update complete');term.choose('View details');term.expect('[ What happened ]');term.write('\x1b[D');term.expect('Improves')
        runs=self.run_folders();self.assertEqual(len(runs),2)
        improved=next(run for run in runs if run!=parent)
        self.assertEqual((improved/'workspace'/'public'/'brand.svg').read_text(),'<svg>retained branding</svg>')
        self.assertIn('improved fixture',(improved/'check-1'/'dist'/'index.html').read_text())
        self.assertNotIn('improved fixture',(parent/'source-1'/'index.html').read_text())
        self.assertTrue((improved/'base-app.yml').exists());self.assertTrue((improved/'base-context.txt').exists())
        self.assertEqual(len(self.paid_invocations()),6)
        term.choose('Exit');term.finish(0)

    def test_focused_validator_checks_are_factory_observed_and_complete_in_one_cycle(self):
        term=self.start();self.submit(term,'focused validator app');self.proceed(term)
        term.expect('App creation complete');term.expect('Focused tests')
        self.assertEqual(len(self.paid_invocations()),3)
        report=next((self.root/'runs').glob('*/report.yml')).read_text()
        self.assertIn('status: agent_reviewed',report);self.assertIn('kind: test',report)
        log=next((self.root/'runs').glob('*/check-1-test-factory.log')).read_text()
        self.assertIn('AC-01 focused assertions passed',log)
        term.choose('Exit');term.finish(0)

    def test_failing_focused_test_drives_a_revision_despite_a_positive_agent_claim(self):
        term=self.start();self.submit(term,'failed focused app');self.proceed(term)
        term.expect('App creation complete')
        self.assertEqual(len(self.paid_invocations()),5)
        run=self.run_folders()[0]
        self.assertIn('unmet',(run/'review-1.yml').read_text())
        self.assertIn('AC-01',(run/'check-1-test-factory.log').read_text())
        self.assertIn('AC-01 focused assertions passed',(run/'check-2-test-factory.log').read_text())
        term.choose('Exit');term.finish(0)

    def test_verification_only_handoff_stops_after_one_cycle_and_remains_the_current_saved_app(self):
        term=self.start();self.submit(term,'verification-only app');self.proceed(term)
        term.expect('Build ready · verification pending')
        self.assertEqual(len(self.paid_invocations()),3)
        report=next((self.root/'runs').glob('*/report.yml')).read_text()
        self.assertIn('status: verification_needed',report);self.assertIn('cycles_used: 1',report)
        term.choose('View pending checks');term.expect('1 check needs you');term.expect('Fixture AC-01')
        term.write('\r');term.expect('[ Requirement ]');term.expect('A local static app');term.choose('Back to checks')
        term.expect('1 check needs you');term.choose('Back to result');term.choose('Back to menu');term.expect('❯ New app')
        term.choose('Saved apps');term.expect('❯ Verification Only App');term.expect('Verification pending')
        term.write('\r');term.expect('Review the open check')
        self.assertEqual(len(self.paid_invocations()),3)
        term.choose('Back to menu');term.expect('❯ New app');term.choose('Exit');term.finish(0)

    def test_unknown_cost_is_preserved_and_allows_bounded_builder(self):
        term=self.start();self.submit(term,'unknown cost app');self.proceed(term);term.expect('App creation complete');self.run_information(term,'rest not reported')
        self.assertEqual(len(self.paid_invocations()),3)
        report=next((self.root/'runs').glob('*/report.yml')).read_text()
        self.assertIn('agent_calls: 3',report);self.assertIn('agent_call_limit: 20',report)
        # Any unknown-cost call keeps the dollar aggregate unknown; the bounded run still completes.
        self.assertIn('cost_usd: null',report);self.assertIn('unknown_cost_calls: 2',report)
        term.choose('Exit');term.finish(0)

    def test_partial_known_cost_does_not_turn_unknown_aggregate_into_a_number(self):
        term=self.start();self.submit(term,'partial cost app');self.proceed(term);term.expect('App creation complete');self.run_information(term,'rest not reported')
        report=next((self.root/'runs').glob('*/report.yml')).read_text()
        self.assertIn('cost_usd: null',report);self.assertIn('known_cost_usd: 0.02',report)
        self.assertIn('unknown_cost_calls: 1',report);self.assertIn('agent_calls: 3',report)
        term.choose('Exit');term.finish(0)

    def test_known_reported_cost_threshold_stops_before_another_call(self):
        term=self.start();self.submit(term,'known allowance app');self.proceed(term);term.expect('App creation incomplete')
        self.assertEqual(len(self.paid_invocations()),1)
        self.run_information(term,'$5.00');term.choose('Exit');term.finish(0)

    def test_observed_account_usage_failure_is_actionable_and_does_not_call_builder(self):
        term=self.start();self.submit(term,'usage limit app');term.expect('App creation failed')
        term.expect('account session limit reached');self.run_information(term,'$0.00')
        self.assertEqual(len(self.paid_invocations()),1)
        term.choose('Exit');term.finish(0)

    def test_invalid_output_nonzero_exit_and_missing_terminator_remain_in_session(self):
        for request in ['bad json app','runtime fail app','missing terminator app']:
            with self.subTest(request=request):
                term=self.start();self.submit(term,request);term.expect('App creation failed')
                self.run_information(term,'cost not reported')
                term.choose('Exit');term.finish(0);term.close()

    def assert_interrupted_partials(self,pids):
        for key in ['runtime','child','bridge']:self.assert_dead(pids[key])
        reports=list((self.root/'runs').glob('*/report.yml'));self.assertTrue(reports)
        latest=max(reports,key=lambda path:path.stat().st_mtime_ns)
        self.assertIn('status: interrupted',latest.read_text());self.assertIn('cost_usd: null',latest.read_text())
        self.assertTrue((latest.parent/'call-1/stdout.jsonl').exists())

    def test_raw_ctrl_c_cancels_the_run_to_the_result_without_exiting(self):
        marker=self.root/'active.json';marker.unlink(missing_ok=True)
        term=self.start();self.submit(term,'cancel app')
        deadline=time.monotonic()+12
        while not marker.exists() and time.monotonic()<deadline:term.read(.1)
        self.assertTrue(marker.exists());pids=json.loads(marker.read_text())
        term.write('\x03') # raw Ctrl-C cancels the active run but stays in the session
        term.expect('App creation cancelled')
        term.expect('Press Enter to skip');term.write('\r');term.expect('❯ ')
        self.assert_interrupted_partials(pids)
        term.choose('Exit');term.finish(0) # still usable: exit from the result menu

    def test_os_sigint_and_sigterm_terminate_with_cleanup_and_partials(self):
        for action,code in [('sigint',130),('sigterm',143)]:
            with self.subTest(action=action):
                marker=self.root/'active.json';marker.unlink(missing_ok=True)
                term=self.start();self.submit(term,'cancel app')
                deadline=time.monotonic()+12
                while not marker.exists() and time.monotonic()<deadline:term.read(.1)
                self.assertTrue(marker.exists());pids=json.loads(marker.read_text())
                os.kill(pids['app'],signal.SIGINT if action=='sigint' else signal.SIGTERM)
                term.finish(code)
                self.assert_interrupted_partials(pids)
                term.close()

    def test_inspect_saved_result_previews_without_auth_and_closes_server_on_exit(self):
        import urllib.request
        report_dir=self.root/'saved';dist=report_dir/'check-1'/'dist';dist.mkdir(parents=True)
        (dist/'index.html').write_text('<title>saved preview fixture</title>')
        report={'status':'agent_reviewed','reason':'Accepted saved fixture','runDirectory':str(report_dir),
                'transcript':str(report_dir/'transcript.md'),'report':str(report_dir/'report.yml'),
                'build':str(dist),'reviewedSource':None,'latestWorkspace':str(report_dir/'workspace'),
                'review':{'status':'accepted','criteria':[{'id':'AC-01','verdict':'met','gap':'none','evidence':'fixture'}],'issues':[]},'selfReported':None,'buildPassed':True,'cost_usd':None,'elapsed_seconds':1,
                'gaps':['Behavior unverified'],'known_cost_usd':0,'unknown_cost_calls':3,'agent_calls':3,
                'agent_call_limit':20,'cycles_used':1,'cycles_limit':3,'questions_used':0,'questions_limit':2}
        (report_dir/'report.yml').write_text(json.dumps(report))
        # Prevent opening a real browser during automated checks.
        opener=self.root/'bin'/'open';opener.write_text('#!/bin/sh\nexit 0\n');opener.chmod(0o755)
        command=[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts'),'--inspect',str(report_dir)]
        term=Terminal(self.root,self.env,command);self.addCleanup(term.close)
        term.expect('App creation complete');term.expect('❯ Preview app in browser');term.write('\r')
        output=term.expect('Local app: http://127.0.0.1:')
        output=term.read(.2)
        url=re.findall(r'Local app: (http://127\.0\.0\.1:\d+)',output)[-1]
        with urllib.request.urlopen(url,timeout=3) as response:self.assertIn(b'saved preview fixture',response.read())
        self.assertFalse((self.root/'invocations.jsonl').exists())
        self.assertFalse((self.root/'runs').exists())
        # Another normal npm start session can stop this demo through its menu.
        manager=self.start();manager.expect('❯ New app');manager.choose('Setup and tools');manager.choose('Preview servers')
        manager.expect('Stop preview at port '+url.rsplit(':',1)[-1]);manager.write('\r')
        manager.expect('No running preview servers');manager.expect('Stopped 1 preview server')
        with self.assertRaises(OSError):urllib.request.urlopen(url,timeout=2)
        self.assertIsNone(term.proc.poll()) # only the demo was stopped
        term.expect('❯ Preview app in browser')
        manager.write('\x03');manager.write('\x03');manager.write('\x03');manager.finish(130) # servers, setup, menu
        term.choose('Exit');term.finish(0)
        self.assertEqual(self.paid_invocations(),[])

    def test_help_and_non_tty_do_not_check_auth(self):
        command=[NODE,str(TSX),'--tsconfig',str(ROOT/'tsconfig.json'),str(ROOT/'src/cli/index.ts')]
        for args,code,expected in [(['--help'],0,'Usage: npm start'),([],2,'interactive terminal')]:
            completed=subprocess.run(command+args,cwd=self.root,env=self.env,capture_output=True,text=True,timeout=8)
            self.assertEqual(completed.returncode,code);self.assertIn(expected,completed.stdout+completed.stderr)
        self.assertFalse((self.root/'invocations.jsonl').exists());self.assertFalse((self.root/'runs').exists())
