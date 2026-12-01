#!/usr/bin/env python3
"""Offline coordinator fault tests. No real accounts or processes are touched."""
import base64
import builtins
import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch, MagicMock
from script_loader import load_script

a = load_script('auth_helper', 'remote_codex_auth.py')
scan_switch_processes = a.switch_running


def credential(user, refresh='initial'):
    claims = {'https://api.openai.com/auth': {'chatgpt_user_id': user, 'chatgpt_account_id': 'team', 'chatgpt_plan_type': 'plus'}}
    token = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
    return {'auth_mode': 'chatgpt', 'tokens': {'access_token': 'h.'+token+'.s', 'refresh_token':refresh, 'account_id':'team'}}


class CoordinatorTests(unittest.TestCase):
    def test_read_queries_release_home_lock_and_reject_round_trip_switch_results(self):
        for method in ('quota', 'model.list'):
            rpc = MagicMock();rpc.__enter__.return_value = rpc;rpc.login.return_value = {}
            def read(*args, **kwargs):
                with a.Lock(self.root): pass
                return {'primary': {'usedPercent': 1}}
            rpc.call.side_effect = read
            with patch.object(a, 'Rpc', return_value=rpc): self.call(method, profileId='one')
        rpc = MagicMock();rpc.__enter__.return_value = rpc
        def switched(*args, **kwargs):
            with a.Lock(self.root):
                a.atomic(self.root / '.aieyes/state/query-epoch.json', 'switch-one')
                a.atomic(self.root / 'auth.json', self.two)
                a.atomic(self.root / '.aieyes/state/query-epoch.json', 'switch-two')
                a.atomic(self.root / 'auth.json', self.one)
            return {'primary': {'usedPercent': 1}}
        rpc.call.side_effect = switched
        with patch.object(a, 'Rpc', return_value=rpc):
            with self.assertRaisesRegex(ValueError, '已取消旧查询'): self.call('quota', profileId='one')
        with a.Lock(self.root, name='账户登录'):
            with patch.object(a.time, 'monotonic', side_effect=[0, 31]):
                with self.assertRaisesRegex(ValueError, '等待账户登录完成超时'): a.Lock(self.root, wait=True)

    def test_inactive_profile_query_reports_daily_identity_not_query_identity(self):
        rpc = MagicMock();rpc.__enter__.return_value = rpc;rpc.call.return_value = {'primary': {'usedPercent': 1}}
        with patch.object(a, 'Rpc', return_value=rpc): result = self.call('quota', profileId='two')
        observations = result['_aieyesIdentityObservations']
        self.assertEqual([v['identityKey'] for v in observations], [a.identity(self.one)['key']]*2)
        self.assertNotEqual(observations[0]['identityKey'], a.identity(self.two)['key'])

    def test_inspection_and_rpc_use_the_same_initialized_command_and_safe_errors(self):
        self.loc['preCommand'] = 'export PATH=/fixture/bin:$PATH'
        with patch.object(a.subprocess, 'check_output', return_value=b'codex-cli 0.160.0 PRIVATE') as probe:
            result = self.call('inspect')
        self.assertTrue(result['cliAvailable'])
        self.assertEqual(result['version'], 'codex-cli 0.160.0')
        self.assertEqual(probe.call_args.args[0], a.cli_argv(self.loc, ['--version']))
        self.assertEqual(probe.call_args.kwargs['cwd'], self.root)
        self.assertNotIn('PRIVATE', json.dumps(result))
        with patch.object(a.subprocess, 'check_output', side_effect=FileNotFoundError('PRIVATE')):
            result = self.call('inspect')
            self.assertFalse(result['cliAvailable'])
            self.assertEqual(result['cliErrorCode'], 'notFound')
            with self.assertRaisesRegex(ValueError, '未找到 Codex CLI'):
                a.Rpc(self.loc, self.root)

    def test_version_probe_distinguishes_failures_without_exposing_output(self):
        for failure, message in [
            (FileNotFoundError('PRIVATE'), '未找到 Codex CLI'),
            (PermissionError('PRIVATE'), '执行权限'),
            (subprocess.TimeoutExpired(['PRIVATE'], 5), '超时（5 秒）'),
            (subprocess.CalledProcessError(7, ['PRIVATE'], output=b'PRIVATE'), '版本检查失败'),
        ]:
            with self.subTest(message=message), patch.object(a.subprocess, 'check_output', side_effect=failure):
                with self.assertRaises(ValueError) as result:
                    a.Rpc(self.loc, self.root)
                self.assertIn(message, str(result.exception))
                self.assertNotIn('PRIVATE', str(result.exception))
                self.assertNotIn('接口不兼容', str(result.exception))
        for output, expected in [(b'wrong launcher', '无法识别'), (b'codex-cli 0.98.0', '接口不兼容')]:
            with patch.object(a.subprocess, 'check_output', return_value=output):
                with self.assertRaisesRegex(ValueError, expected):
                    a.Rpc(self.loc, self.root)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name).resolve()
        self.loc = dict(path=str(self.root), binary='fixture-codex', proxy=dict(mode='direct'))
        self.processes = patch.object(a, 'running', return_value=[])
        self.processes.start(); self.addCleanup(self.processes.stop)
        self.switch_processes = patch.object(a, 'switch_running', return_value=[])
        self.switch_processes.start(); self.addCleanup(self.switch_processes.stop)
        self.one, self.two = credential('one'), credential('two')
        a.atomic(self.root/'auth.json', self.one)
        a.save_profile(self.root, 'one', 'One', self.one)
        a.save_profile(self.root, 'two', 'Two', self.two)
        with a.Lock(self.root): pass

    def call(self, method, **params):
        return a.call(dict(version=1, location=self.loc, method=method, params=params))

    def test_toml_fallback_without_python_311_or_site_packages(self):
        original = builtins.__import__
        def restricted(name, *args, **kwargs):
            if name in ('tomllib', 'tomli', 'vendor'):
                raise ImportError(name)
            return original(name, *args, **kwargs)
        sources = {name: pathlib.Path(__file__).with_name('vendor').joinpath('tomli', name+'.py').read_text() for name in ('__init__','_types','_re','_parser')}
        config = self.root/'config.toml'
        config.write_text('cli_auth_credentials_store = "keyring"\n[profiles.test]\nmodel = "test"\n')
        with patch.object(a, '_aieyes_tomli_sources', sources, create=True), patch('builtins.__import__', side_effect=restricted):
            self.assertEqual(a.config(self.root)['profiles']['test']['model'], 'test')
            with self.assertRaises(ValueError): a.require_file(self.root)
            config.write_text('cli_auth_credentials_store = "file"\n')
            a.require_file(self.root)
            config.write_text('invalid = [')
            with self.assertRaises(ValueError): a.config(self.root)

    def test_lightweight_status_does_not_launch_cli_or_expose_credentials(self):
        with patch.object(a.subprocess, 'check_output', side_effect=AssertionError('status must not launch CLI')):
            result = self.call('status')
        self.assertEqual(result['currentIdentity'], a.identity(self.one)['key'])
        self.assertTrue(all(p['credential'] for p in result['profiles']))
        self.assertNotIn('refresh_token', json.dumps(result))
        self.assertNotIn('access_token', json.dumps(result))

    def test_profile_binding_list_does_not_launch_cli_or_query_processes(self):
        with patch.object(a.subprocess, 'check_output', side_effect=AssertionError('profiles must not launch CLI')), patch.object(a, 'running', side_effect=AssertionError('profiles must not query processes')):
            result = self.call('profiles.list')
        self.assertEqual({p['id'] for p in result['profiles']}, {'one', 'two'})
        self.assertEqual(result['profiles'][0]['identity']['key'], a.identity(self.one)['key'])
        self.assertNotIn('processes', result)
        self.assertNotIn('access_token', json.dumps(result))

    def test_lock_permissions_and_identity(self):
        with a.Lock(self.root):
            with self.assertRaises(ValueError):
                with a.Lock(self.root): pass
        for path in ('.aieyes', '.aieyes/accounts', '.aieyes/accounts/one'):
            self.assertEqual((self.root/path).stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.root/'.aieyes/accounts/one/auth.json').stat().st_mode & 0o777, 0o600)
        self.assertNotEqual(a.identity(self.one)['key'], a.identity(self.two)['key'])
        self.assertNotIn('refresh', json.dumps(a.external(self.one)))
        with self.assertRaises(ValueError): a.save_profile(self.root,'one','Wrong',self.two)
        (self.root/'alias').symlink_to(self.root/'.aieyes/accounts/one', target_is_directory=True)
        with self.assertRaises(ValueError): a.read(self.root/'alias/auth.json')

    def test_active_authority_and_inactive_isolation(self):
        changed = credential('one','rotated')
        a.atomic(self.root/'auth.json',changed)
        self.assertEqual(a.current_auth(self.root,a.profile(self.root,'one')),changed)
        self.assertEqual(a.current_auth(self.root,a.profile(self.root,'two')),self.two)

    def test_recover_refresh_after_lost_response_and_detect_conflict(self):
        changed = credential('two','rotated')
        a.atomic(a.layout(self.root,'two','managed')/'auth.json',changed)
        journal=self.root/'.aieyes/state/refresh.json'
        a.atomic(journal,dict(profileId='two',current=False,revision=a.revision(self.two)))
        a.recover(self.root)
        self.assertFalse(journal.exists())
        self.assertEqual(a.current_auth(self.root,a.profile(self.root,'two')),changed)
        self.assertEqual(a.read(self.root/'auth.json'),self.one)
        a.atomic(a.profile_path(self.root,'two')/'auth.json',credential('two','external'))
        a.atomic(journal,dict(profileId='two',current=False,revision='external-change'))
        with self.assertRaisesRegex(ValueError,'外部修改'): a.recover(self.root)
        self.assertTrue(journal.exists())

    def test_wakeup_persists_rotation_on_inference_error(self):
        changed=credential('two','wakeup-rotation')
        with self.assertRaisesRegex(RuntimeError,'inference failed'):
            with a.with_credentials(self.loc,'two') as stage:
                a.atomic(stage/'auth.json',changed)
                raise RuntimeError('inference failed')
        self.assertEqual(a.current_auth(self.root,a.profile(self.root,'two')),changed)
        self.assertEqual(a.read(self.root/'auth.json'),self.one)
        with patch.object(a,'running',return_value=[dict(pid=123)]):
            with self.assertRaisesRegex(ValueError,'跳过唤醒'):
                with a.with_credentials(self.loc,'one'): self.fail('must not run')

    def test_lightweight_wakeup_runs_beside_daily_cli_and_checks_completion(self):
        testcase=self
        for result_status in ('completed','failed'):
            class Rpc:
                def __init__(self,loc,stage):
                    self.events=[dict(method='turn/completed',params=dict(threadId='other',turn=dict(id='turn',status='completed'))),dict(method='turn/completed',params=dict(threadId='thread',turn=dict(id='old',status='completed'))),dict(method='turn/completed',params=dict(threadId='thread',turn=dict(id='turn',status=result_status)))]
                    testcase.assertEqual(stage.name,'wake')
                def __enter__(self): return self
                def __exit__(self,*_): pass
                def login(self,auth): testcase.assertNotIn('refresh_token',json.dumps(a.external(auth)))
                def call(self,method,params,refresh):
                    if method=='thread/start':
                        testcase.assertTrue(params['ephemeral']);testcase.assertEqual(params['modelProvider'],'openai')
                        testcase.assertEqual(params['sandbox'],'read-only')
                        return {'thread':{'id':'thread'}}
                    return {'turn':{'id':'turn'}}
                def receive(self,*_): return self.events.pop(0)
            with patch.object(a,'Rpc',Rpc),patch.object(a,'running',return_value=[dict(pid=123)]),patch.object(a,'renew') as renew:
                if result_status=='completed': a.wakeup(self.loc,'one',dict(model='fixture',effort='low',args=['OK']),self.root)
                else:
                    with self.assertRaisesRegex(ValueError,'未完成'): a.wakeup(self.loc,'one',dict(model='fixture',args=['OK']),self.root)
                renew.assert_not_called()
            self.assertEqual(a.read(self.root/'auth.json'),self.one)
            self.assertFalse((self.root/'.aieyes/codex/one/wake/auth.json').exists())

    def test_lightweight_wakeup_rejects_refresh_identity_change_without_retry(self):
        class Rpc:
            def __init__(self,*_): pass
            def __enter__(self): return self
            def __exit__(self,*_): pass
            def login(self,*_): pass
            def call(self,method,params,refresh): return refresh({'previousAccountId':'team'})
        with patch.object(a,'Rpc',Rpc),patch.object(a,'current_auth',side_effect=[self.one,self.two]),patch.object(a,'renew') as renew:
            with self.assertRaisesRegex(ValueError,'账户已改变'): a.wakeup(self.loc,'one',dict(model='fixture',args=['OK']),self.root)
            renew.assert_not_called()

    def test_expired_active_wakeup_does_not_rotate_daily_cli_credentials(self):
        value=credential('one')
        claims=json.loads(base64.urlsafe_b64decode(value['tokens']['access_token'].split('.')[1]+'==='));claims['exp']=0
        value['tokens']['access_token']='h.'+base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')+'.s'
        a.atomic(self.root/'auth.json',value)
        class Rpc:
            def __init__(self,*_): pass
            def __enter__(self): return self
            def __exit__(self,*_): pass
            def login(self,*_): raise ValueError('认证已失效')
        with patch.object(a,'Rpc',Rpc),patch.object(a,'running',return_value=[dict(pid=123)]),patch.object(a,'renew') as renew:
            with self.assertRaisesRegex(ValueError,'认证已失效'): a.wakeup(self.loc,'one',dict(model='fixture',args=['OK']),self.root)
            renew.assert_not_called()
        self.assertEqual(a.read(self.root/'auth.json'),value)

    def test_switch_is_atomic_idempotent_preserves_history_and_rejects_stale(self):
        helper = self
        class Rpc:
            def __init__(self,*args): pass
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def login(self,auth): self.identity = a.identity(auth)['key']; return {}
            def call(self,*args):
                helper.assertEqual(a.active(helper.root), a.identity(helper.one)['key'], 'the final observation is captured before replacing daily credentials')
                return dict(fixtureIdentity=self.identity)
        history=self.root/'sessions';history.mkdir();(history/'session.jsonl').write_text('unchanged')
        op=self.call('switch.prepare',profileId='two')['operationId']
        with patch.object(a,'Rpc',Rpc):
            result=self.call('switch.commit',operationId=op,captureQuotaBoundary=True)
            self.assertEqual(result['status'],'succeeded')
            self.assertEqual(result['previousQuota']['fixtureIdentity'],a.identity(self.one)['key'])
            self.assertEqual(result['previousIdentity'],a.identity(self.one)['key'])
            self.assertEqual(result['currentIdentity'],a.identity(self.two)['key'])
            self.assertLessEqual(result['previousQuotaAt'],result['switchStartedAt'])
            self.assertLessEqual(result['switchStartedAt'],result['switchedAt'])
            self.assertEqual(self.call('switch.commit',operationId=op),result)
        self.assertEqual(a.read(self.root/'auth.json'),self.two)
        self.assertEqual((history/'session.jsonl').read_text(),'unchanged')
        op=self.call('switch.prepare',profileId='one')['operationId']
        a.atomic(self.root/'auth.json',credential('two','rotated'))
        with self.assertRaisesRegex(ValueError,'凭据'): self.call('switch.commit',operationId=op,closeProcesses=True)

    def test_missing_final_quota_observation_does_not_prevent_switching(self):
        old_identity=a.identity(self.one)['key']
        class Rpc:
            def __init__(self,*args): pass
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def login(self,auth): self.identity=a.identity(auth)['key']; return {}
            def call(self,*args):
                if self.identity==old_identity: raise ValueError('PRIVATE boundary failure')
                return {}
        op=self.call('switch.prepare',profileId='two')['operationId']
        with patch.object(a,'Rpc',Rpc):
            result=self.call('switch.commit',operationId=op,captureQuotaBoundary=True)
        self.assertEqual(result['status'],'succeeded')
        self.assertNotIn('previousQuota',result)
        self.assertNotIn('PRIVATE',json.dumps(result))
        self.assertEqual(a.read(self.root/'auth.json'),self.two)

    def test_api_account_switch_and_failed_credential_write_restore_native_selection(self):
        class Rpc:
            def __init__(self,*args): pass
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def login(self,auth): return {}
            def call(self,*args): return {}
        api=a.api_helpers()
        c=dict(id='fixture',revision='one',sourceId='source',name='Fixture',baseUrl='https://fixture.invalid/v1')
        api['direct_store'](self.root/'.aieyes/api',c,'PRIVATE_FIXTURE_KEY')
        (self.root/'config.toml').write_text('model="kept"\nmodel_reasoning_effort="high"\n')
        auth_bytes=(self.root/'auth.json').read_bytes()
        prepared=self.call('switch.prepare',target=dict(kind='api',connectionId='fixture',revision='one'))
        with patch.object(a,'Rpc',side_effect=AssertionError('API selection does not query an account')):
            result=self.call('switch.commit',operationId=prepared['operationId'])
        self.assertEqual(result['status'],'succeeded')
        self.assertEqual((self.root/'auth.json').read_bytes(),auth_bytes)
        status=self.call('status')
        self.assertIsNone(status['currentIdentity'])
        self.assertEqual(status['storedIdentity'],a.identity(self.one)['key'])
        config=a.config(self.root)
        self.assertEqual(config['model'],'kept');self.assertEqual(config['model_reasoning_effort'],'high')
        op=self.call('switch.prepare',target=dict(kind='account',profileId='two'))['operationId']
        original=a.atomic
        def fail_auth(path,value):
            if path==self.root/'auth.json': raise PermissionError('fixture write denied')
            return original(path,value)
        with patch.object(a,'Rpc',Rpc),patch.object(a,'atomic',side_effect=fail_auth):
            with self.assertRaises(PermissionError): self.call('switch.commit',operationId=op)
        self.assertEqual((self.root/'auth.json').read_bytes(),auth_bytes)
        self.assertEqual(a.config(self.root),config)
        op=self.call('switch.prepare',profileId='one')['operationId']
        with patch.object(a,'Rpc',Rpc):
            self.assertEqual(self.call('switch.commit',operationId=op)['status'],'succeeded')
        self.assertEqual(api['direct_selected'](self.root)['kind'],'account')
        self.assertEqual((self.root/'auth.json').read_bytes(),auth_bytes)

    def test_external_change_during_switch_validation_aborts(self):
        root=self.root
        changed=credential('one','external-change')
        class Rpc:
            def __init__(self,*args): pass
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def login(self,*args): return {}
            def call(self,*args): a.atomic(root/'auth.json',changed);return {}
        op=self.call('switch.prepare',profileId='two')['operationId']
        with patch.object(a,'Rpc',Rpc), self.assertRaisesRegex(ValueError,'验证期间'):
            self.call('switch.commit',operationId=op)
        self.assertEqual(a.read(root/'auth.json'),changed)

    def test_unknown_process_never_signalled_and_no_refresh_while_active(self):
        unknown=dict(pid=123,canClose=False,fingerprint='unknown')
        with patch.object(a,'running',return_value=[unknown]), patch.object(a.os,'kill') as kill:
            with self.assertRaises(ValueError): a.close_processes(self.root,[unknown])
            with self.assertRaisesRegex(ValueError,'运行中的 Codex'): a.renew(self.loc,self.root,a.profile(self.root,'one'))
            kill.assert_not_called()

    def test_switch_scans_chatgpt_and_other_homes_and_retains_orphans(self):
        proc = self.root / 'proc'; proc.mkdir()
        def process(pid, parent, name, start=500):
            entry = proc / str(pid); entry.mkdir(exist_ok=True)
            (entry / 'comm').write_text(name[:15])
            if not (entry / 'exe').is_symlink(): (entry / 'exe').symlink_to('/fixture/bin/' + name)
            fields = ['S', str(parent)] + ['0'] * 17 + [str(start)]
            (entry / 'stat').write_text(str(pid) + ' (' + name + ') ' + ' '.join(fields))
            (entry / 'environ').write_bytes(b'CODEX_HOME=/other-home\0')
        process(90, 1, 'ChatGPT'); process(50, 90, 'codex')
        process(20, 50, 'node'); process(10, 20, 'helper')
        process(100, 1, 'codex-code-mode-host'); process(110, 1, 'codex-unknown')
        process(120, 1, 'unrelated')
        rows = scan_switch_processes(proc_root=proc)
        self.assertEqual([(p['pid'], p['canClose']) for p in rows], [(10,True),(20,True),(50,True),(90,True),(100,True),(110,False)])
        self.assertEqual(next(p['name'] for p in rows if p['pid'] == 90), 'ChatGPT 应用')
        process(20, 1, 'node')
        self.assertNotIn(20, [p['pid'] for p in scan_switch_processes(proc_root=proc)])
        self.assertIn(20, [p['pid'] for p in scan_switch_processes(rows, proc_root=proc)])
        process(20, 1, 'node', start=600)
        self.assertNotIn(20, [p['pid'] for p in scan_switch_processes(rows, proc_root=proc)])

    def test_shared_process_profile_and_override_cases(self):
        import time
        cases = json.loads(pathlib.Path(__file__).with_name('fixtures').joinpath('codex-process-auth.json').read_text())
        for case in cases:
            with self.subTest(case=case['name']), tempfile.TemporaryDirectory() as directory:
                home = pathlib.Path(directory).resolve()
                (home / 'config.toml').write_text(case['config'])
                if case.get('changedBase'):
                    import os
                    os.utime(home / 'config.toml', (time.time()+5, time.time()+5))
                for name, text in case['profiles'].items(): (home / (name + '.config.toml')).write_text(text)
                env = dict(case['env'], CODEX_HOME=str(home))
                actual = a.process_auth_usage(case['args'], env, time.time(), system=home / 'system.toml')
                self.assertEqual(actual, case['expected'])
                if case['name'] == 'explicit_profile_inline_token':
                    self.assertEqual(a.process_auth_usage(case['args'], env, 0, system=home / 'system.toml'), 'unknownProfile')

    def test_api_profile_process_tree_is_preserved_without_secret_disclosure(self):
        import os, time
        proc = self.root / 'proc'; proc.mkdir(); (proc / 'stat').write_text('btime 0\n')
        api = json.loads(pathlib.Path(__file__).with_name('fixtures').joinpath('codex-process-auth.json').read_text())[0]['profiles']['api']
        (self.root / 'api.config.toml').write_text(api)
        ticks = int((time.time()+1) * os.sysconf('SC_CLK_TCK'))
        def process(pid, parent, name, args):
            entry = proc / str(pid); entry.mkdir()
            (entry / 'comm').write_text(name[:15]); (entry / 'exe').symlink_to('/fixture/bin/'+name)
            (entry / 'stat').write_text(str(pid)+' ('+name+') '+' '.join(['S',str(parent)]+['0']*17+[str(ticks)]))
            (entry / 'cmdline').write_bytes(('\0'.join([name]+args)+'\0').encode())
            (entry / 'environ').write_bytes(('CODEX_HOME='+str(self.root)+'\0').encode())
        process(10, 1, 'codex', ['--profile','api'])
        process(11, 10, 'codex-code-mode-host', [])
        process(12, 11, 'node', [])
        process(20, 1, 'codex', [])
        preserved = []
        rows = scan_switch_processes(proc_root=proc, preserved=preserved)
        self.assertEqual([p['pid'] for p in rows], [20])
        self.assertEqual(sorted(p['pid'] for p in preserved), [10,11,12])
        public = json.dumps(dict(processes=rows, preservedProcesses=preserved))
        self.assertNotIn('FIXTURE_SECRET', public); self.assertNotIn('fixture.invalid', public)

    def test_switch_closes_application_first_and_handles_new_processes(self):
        rows = [dict(pid=pid, parentPid=parent, fingerprint=str(pid), canClose=True) for pid,parent in [(10,20),(20,50),(50,90),(90,1)]]
        current = list(rows)
        order = []
        def terminate(pid, sig):
            order.append(pid)
            current[:] = [p for p in current if p['pid'] != pid]
        with patch.object(a, 'switch_running', side_effect=lambda *args, **kwargs: list(current)), patch.object(a.os, 'kill', side_effect=terminate):
            a.close_processes(self.root, rows)
        self.assertEqual(order, [90,50,20,10])
        current[:] = [dict(rows[0], fingerprint='reused')]
        with patch.object(a, 'switch_running', side_effect=lambda *args, **kwargs: list(current)), patch.object(a.os, 'kill', side_effect=terminate):
            a.close_processes(self.root, rows)
        self.assertFalse(current)
        self.assertEqual(order[-1], 10)
        with patch.object(a, 'switch_running', return_value=[]), patch.object(a.os, 'kill') as kill:
            a.close_processes(self.root, rows)
            kill.assert_not_called()

    def test_reauthorization_resolves_conflict_but_rejects_other_user(self):
        changed=credential('two','reauthorized')
        class Rpc:
            def __init__(self,loc,root,managed=False): self.root=root; self.managed=managed
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def login(self,auth): return {}
            def receive(self,*args): return dict(method='account/login/completed',params=dict(loginId='login',success=True))
            def call(self,method,params):
                if method=='account/login/start':
                    a.atomic(self.root/'auth.json',changed)
                    return dict(loginId='login',verificationUrl='https://auth.openai.com/device',userCode='EXAMPLE')
                if method=='account/read': return dict(account=dict(type='chatgpt'))
                return {}
        journal=self.root/'.aieyes/state/refresh.json'
        a.atomic(journal,dict(profileId='two',current=False,revision='conflict'))
        with a.Lock(self.root), patch.object(a,'Rpc',Rpc):
            a.login_worker(self.loc,self.root,'reauth','Two',a.profile(self.root,'two'),a.snapshot(self.root))
        self.assertEqual(a.read(a.operation(self.root,'reauth'))['status'],'succeeded')
        self.assertFalse(journal.exists())
        self.assertEqual(a.current_auth(self.root,a.profile(self.root,'two')),changed)
        with a.Lock(self.root), patch.object(a,'Rpc',Rpc):
            a.login_worker(self.loc,self.root,'wrong','One',a.profile(self.root,'one'),a.snapshot(self.root))
        self.assertEqual(a.read(a.operation(self.root,'wrong'))['status'],'failed')
        self.assertEqual(a.read(self.root/'auth.json'),self.one)

    def test_unnamed_login_uses_email_and_accepts_omitted_name(self):
        changed = credential('new')
        token = base64.urlsafe_b64encode(json.dumps({'email':'new@example.test'}).encode()).decode().rstrip('=')
        changed['tokens']['id_token'] = 'h.' + token + '.s'
        class Rpc:
            def __init__(self,loc,root,managed=False): self.root=root
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def login(self,auth): return {}
            def receive(self,*args): return dict(method='account/login/completed',params=dict(loginId='login',success=True))
            def call(self,method,params):
                if method=='account/login/start':
                    a.atomic(self.root/'auth.json',changed)
                    return dict(loginId='login',verificationUrl='https://auth.openai.com/device')
                if method=='account/read': return dict(account=dict(type='chatgpt'))
                return {}
        with patch.object(a.os, 'fork', return_value=123):
            started = self.call('login.start')
        self.assertEqual(started['status'], 'running')
        with a.Lock(self.root), patch.object(a, 'Rpc', Rpc):
            a.login_worker(self.loc,self.root,started['operationId'],'')
        result = a.read(a.operation(self.root,started['operationId']))
        self.assertEqual(result['status'], 'succeeded')
        self.assertEqual(result['result']['profile']['name'], 'new@example.test')
        self.assertEqual(a.save_profile(self.root, 'no-email', '', credential('no-email'))['name'], 'Codex 账户')

    def test_old_worker_failure_and_cancellation_are_readable(self):
        op='abandoned'
        a.atomic(a.operation(self.root,op),dict(operationId=op,status='running'))
        self.assertEqual(self.call('login.status',operationId=op)['status'],'failed')
        self.call('login.cancel',operationId=op)
        self.assertTrue((self.root/'.aieyes/state/abandoned.cancel').exists())
        with self.assertRaises(ValueError): self.call('login.cancel',operationId='../outside')

    def test_default_history_overlap_allows_consistent_states_and_cli_overrides(self):
        with tempfile.TemporaryDirectory() as directory:
            home = pathlib.Path(directory).resolve()
            api_dir = home / '.aieyes/api'
            api_dir.mkdir(parents=True)
            history = api_dir / 'default-history.json'
            system = home / 'system.toml'
            env = dict(CODEX_HOME=str(home))
            launched = 1795695274.0
            plain = ['codex']
            forced_openai = ['codex', 'app-server', '-c', 'model_provider="openai"']
            forced_api = [
                'codex', '-c', 'model_provider="gateway"',
                '-c', 'model_providers.gateway.base_url="https://fixture.invalid/v1"',
                '-c', 'model_providers.gateway.experimental_bearer_token="FIXTURE_SECRET"',
                '-c', 'model_providers.gateway.requires_openai_auth=false',
            ]
            (home / 'config.toml').write_text('model_provider = "openai"\n')
            history.write_text(json.dumps([dict(startedAt=1795695274.003, completedAt=1795695274.019, before=dict(model_provider='openai', model_providers={}))]))
            self.assertEqual(a.process_auth_usage(plain, env, launched, system=system), 'account')
            self.assertEqual(a.process_auth_usage(forced_openai, env, launched, system=system), 'account')
            history.write_text(json.dumps([dict(startedAt=1795695274.003, completedAt=1795695274.019, before=dict(model_provider='gateway', model_providers=dict(gateway=dict(base_url='https://gateway.invalid', experimental_bearer_token='present', requires_openai_auth=False))))]))
            self.assertEqual(a.process_auth_usage(plain, env, launched, system=system), 'unknownProfile')
            self.assertEqual(a.process_auth_usage(forced_openai, env, launched, system=system), 'account')
            history.write_text(json.dumps([dict(startedAt=1795695274.003, before=dict(model_provider='openai', model_providers={}))]))
            self.assertEqual(a.process_auth_usage(plain, env, launched, system=system), 'unknownProfile')
            self.assertEqual(a.process_auth_usage(forced_openai, env, launched, system=system), 'account')
            self.assertEqual(a.process_auth_usage(forced_api, env, launched, system=system), 'independentApi')

if __name__=='__main__': unittest.main()
