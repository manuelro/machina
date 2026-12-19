"""Local child-process checks copied/adapted from resume-tool."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from machina_runtime.process import ProcessControl, ExecutionStopped, OutputLimit, run_process

class OwnedProcesses(unittest.TestCase):
    def test_output_limit_caps_both_streams_and_reaps_owned_process(self):
        pids=[]
        control=ProcessControl(on_spawn=lambda proc:pids.append(proc.pid))
        with self.assertRaises(OutputLimit):
            self.run_fixture("import os,time; os.write(2,b'e'*1000); os.write(1,b'x'*100000); time.sleep(30)", output_limit=2048, control=control)
        self.assertEqual(sum((self.directory/name).stat().st_size for name in ['stdout.jsonl','stderr.txt']),2048)
        with self.assertRaises(ProcessLookupError):os.kill(pids[0],0)
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup);self.directory=Path(self.tmp.name)
    def run_fixture(self,script,**kw):
        args=dict(work=self.directory,directory=self.directory,stdin_text='fixture input',timeout=3)
        args.update(kw)
        return run_process([sys.executable,'-c',script],**args)
    def test_large_stdin_and_stream_capture_do_not_deadlock(self):
        payload='x'*300000
        code=self.run_fixture("import sys; data=sys.stdin.read(); print(len(data),flush=True); print('stderr',file=sys.stderr,flush=True)",stdin_text=payload)
        self.assertEqual(code,0);self.assertEqual((self.directory/'stdout.jsonl').read_text().strip(),str(len(payload)))
        self.assertEqual((self.directory/'stderr.txt').read_text().strip(),'stderr')
    def test_cancel_reaps_process_and_calls_coordinator_ownership_callbacks(self):
        seen=[];control=ProcessControl(on_spawn=lambda p:seen.append(('spawn',p.pid)),on_exit=lambda p:seen.append(('exit',p.returncode)))
        timer=threading.Timer(.15,control.cancel);timer.start();self.addCleanup(timer.cancel)
        with self.assertRaises(ExecutionStopped):self.run_fixture("import time; print('partial',flush=True); time.sleep(30)",control=control)
        self.assertEqual([s[0] for s in seen],['spawn','exit']);self.assertIsNone(control.pid)
        self.assertIn('partial',(self.directory/'stdout.jsonl').read_text())
        with self.assertRaises(ProcessLookupError):os.kill(seen[0][1],0)
    def test_timeout_and_idle_watchdog_capture_partial_bytes(self):
        for key in ['timeout','idle_timeout']:
            with self.subTest(key=key):
                with self.assertRaises(subprocess.TimeoutExpired):self.run_fixture("import time; print('partial',flush=True); time.sleep(30)",**{key:.15})
                self.assertIn('partial',(self.directory/'stdout.jsonl').read_text())
    def test_spawn_callback_exception_still_reaps_owned_process(self):
        pids=[]
        def fail(proc):pids.append(proc.pid);raise RuntimeError('ownership failure')
        with self.assertRaises(RuntimeError):self.run_fixture('import time; time.sleep(30)',control=ProcessControl(on_spawn=fail))
        with self.assertRaises(ProcessLookupError):os.kill(pids[0],0)
    def test_stop_before_spawn_creates_no_process(self):
        control=ProcessControl();control.cancel()
        with patch('subprocess.Popen',side_effect=AssertionError('spawned')):
            with self.assertRaises(ExecutionStopped):self.run_fixture('',control=control)
    def test_descendant_holding_pipe_is_stopped_by_group_watchdog(self):
        script="import subprocess,sys; subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)']); print('child started',flush=True)"
        start=time.monotonic()
        with self.assertRaises(subprocess.TimeoutExpired):self.run_fixture(script,timeout=.3)
        self.assertLess(time.monotonic()-start,2)

