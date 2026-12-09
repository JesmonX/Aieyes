"""Hermetic identity/entitlement tests: never read a real credential store."""
import base64
import json
import os
import pathlib
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from script_loader import load_script

agy = load_script('agy_identity', 'agy_identity.py')


def credential(sub='one', email='one@example.test'):
    claims = {'iss': 'https://accounts.google.com', 'email_verified': True,
              'sub': sub, 'email': email, 'exp': 1}
    encoded = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
    return {'token': {'access_token': 'fake-private-access', 'refresh_token': 'fake-private-refresh'},
            'auth_method': 'consumer', 'id_token': 'header.' + encoded + '.signature'}


def wire(number, value):
    def varint(value):
        data = bytearray()
        while value >= 128:
            data.append((value & 127) | 128)
            value >>= 7
        data.append(value)
        return bytes(data)
    if isinstance(value, int):
        return varint(number << 3) + varint(value)
    return varint(number << 3 | 2) + varint(len(value)) + value


def ide_topic(legacy=False, expiry=4070908800):
    if legacy:
        raw = json.dumps({'accessToken': 'private-ide-access', 'tokenType': 'Bearer',
                          'refreshToken': 'private-ide-refresh', 'expiryDateSeconds': expiry}).encode()
    else:
        # Independent native descriptor: OAuthTokenInfo fields 1 access, 2 type,
        # 3 refresh, 4 Timestamp expiry. Topic and Row each wrap field 1.
        raw = base64.b64encode(wire(1, b'private-ide-access') + wire(2, b'Bearer')
                              + wire(3, b'private-ide-refresh') + wire(4, wire(1, expiry)))
    entry = wire(1, b'oauthTokenInfoSentinelKey') + wire(2, wire(1, raw))
    return base64.b64encode(wire(1, entry)).decode()


def ide_store(root, value, name='Antigravity IDE'):
    path = pathlib.Path(root) / '.config' / name / 'User' / 'globalStorage' / 'state.vscdb'
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.execute('CREATE TABLE IF NOT EXISTS ItemTable (key TEXT PRIMARY KEY, value TEXT)')
    if value is not None:
        db.execute('INSERT OR REPLACE INTO ItemTable VALUES (?, ?)',
                   ('antigravityUnifiedStateSync.oauthToken', value))
    db.commit()
    db.close()
    return path


class IdentityTests(unittest.TestCase):
    def setUp(self):
        agy._OAUTH_TOKEN_CACHE.clear()
        # REST fixtures must never discover or launch a developer's real CLI.
        self.native = patch.object(agy, 'native_quota', return_value=None)
        self.native_mock = self.native.start()
        self.addCleanup(self.native.stop)

    def test_cli_groups_are_authoritative_even_when_rest_would_omit_gemini(self):
        current = credential()
        groups = [{'name': name, 'buckets': [{'id': name, 'name': 'Weekly', 'window': 'weekly',
                   'remaining_fraction': 1, 'reset_time': '2099-01-01T00:00:00Z'}]}
                  for name in ('Gemini Models', 'Claude and GPT models', 'Gemini 4 Argon')]
        self.native_mock.return_value = {'groups': groups, 'private': 'must-not-return'}
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy, 'request_json', return_value={'paidTier': {'name': 'Google AI Pro'}}) as request:
            result = agy.quota()
            self.assertEqual([g['name'] for g in result['command']['data']['groups']], [g['name'] for g in groups])
            self.assertEqual(request.call_count, 1)
            self.assertEqual(request.call_args.args[1], agy.ASSIST_URL)
            self.assertNotIn('must-not-return', json.dumps(result))

    def test_variable_fractional_expiry_on_system_python(self):
        for fraction in ('1', '12', '123', '1234', '31502', '123456', '123456789'):
            current = credential()
            current['token']['expiry'] = '2099-01-01T08:00:00.' + fraction + '+08:00'
            self.assertEqual(agy.access_token(current), 'fake-private-access')
            self.assertAlmostEqual(agy.expiry_timestamp(current['token']['expiry']),
                                   agy.expiry_timestamp('2099-01-01T00:00:00Z') + float('0.' + fraction[:6]), places=5)

    def test_expired_identity_without_refresh_reports_manual_login_without_running_cli(self):
        old = credential()
        old['token']['expiry'] = '2001-01-01T00:00:00Z'
        del old['token']['refresh_token']
        with patch.object(agy.subprocess, 'run', side_effect=AssertionError('no login process')):
            with self.assertRaisesRegex(agy.PublicError, '手动重新登录'):
                agy.identity_credential(old)
            with patch.object(agy, 'read_credential', return_value=old):
                self.assertEqual(agy.observe()['metadataError'], agy.RELOGIN)
        self.native_mock.assert_not_called()

    def test_newer_same_owner_file_is_used_and_conflict_is_reported(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root, 'SSH_CONNECTION': 'fixture'}, clear=True):
            home = pathlib.Path(root) / '.gemini'
            (home / 'antigravity-cli').mkdir(parents=True)
            old = credential(); old['token']['expiry'] = '2001-01-01T00:00:00Z'
            new = credential(); new['token']['expiry'] = '2099-01-01T00:00:00Z'
            (home / 'antigravity-oauth-token').write_text(json.dumps(old))
            target = home / 'antigravity-cli' / 'antigravity-oauth-token'
            target.write_text(json.dumps(new))
            self.assertEqual(agy.read_credential(), new)
            target.write_text(json.dumps(credential('other')))
            self.assertIn('多个不同', agy.observe()['metadataError'])

    def test_network_diagnostics_do_not_expose_response_or_stderr(self):
        for code, status, expected in [(22, b'401', agy.RELOGIN), (22, b'403', '拒绝访问'),
                                       (22, b'429', '过于频繁'), (28, b'000', '超时'), (7, b'000', '网络连接失败')]:
            result = subprocess.CompletedProcess([], code, b'private-response', status)
            with patch.object(agy, 'read_credential', return_value=credential()), \
                    patch.object(agy, '_oauth_exchange', return_value=None), \
                    patch.object(agy.subprocess, 'run', return_value=result):
                value = agy.quota()
                self.assertIn(expected, value['error'])
                self.assertNotIn('private', json.dumps(value))

    def test_ide_proto_and_legacy_json_retain_refresh_only_inside_credential_adapter(self):
        for legacy in (False, True):
            with tempfile.TemporaryDirectory() as root, \
                    patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root}, clear=True), \
                    patch.object(agy.sys, 'platform', 'linux'):
                path = ide_store(root, ide_topic(legacy))
                before = path.read_bytes()
                value = agy.read_ide_credential()
                self.assertEqual(value['_origin'], 'ide')
                self.assertEqual(value['token']['access_token'], 'private-ide-access')
                self.assertEqual(value['token']['token_type'], 'Bearer')
                self.assertEqual(value['token']['refresh_token'], 'private-ide-refresh')
                self.assertEqual(path.read_bytes(), before)
                self.assertEqual(list(path.parent.iterdir()), [path])
                with self.assertRaises(ValueError):
                    agy.ide_token(base64.b64encode(wire(1, b'\x0a\xff')).decode())

    def test_cli_presence_never_falls_through_to_another_ide_account(self):
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root, 'SSH_CONNECTION': 'fixture'}, clear=True), \
                patch.object(agy, 'read_ide_credential', side_effect=AssertionError('CLI owns this login')) as ide_reader, \
                patch.object(agy, 'request_json', side_effect=AssertionError('must not make an HTTP request')):
            folder = pathlib.Path(root) / '.gemini'
            folder.mkdir()
            path = folder / 'antigravity-oauth-token'
            for raw in (b'', b'not-json', b'{}'):
                path.write_bytes(raw)
                self.assertIsNone(agy.observe()['identity'])
            current = {'auth_method': 'consumer', 'id_token_email': 'cli@example.test',
                       'token': {'access_token': 'private-cli', 'expiry': '2001-01-01T00:00:00Z'}}
            path.write_text(json.dumps(current))
            self.assertEqual(agy.read_credential(), current)
            self.assertEqual(agy.quota(), {'error': agy.RELOGIN})
            ide_reader.assert_not_called()

    def test_ide_identity_requires_userinfo_and_revoked_grant_requests_manual_login(self):
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root}, clear=True), \
                patch.object(agy.sys, 'platform', 'linux'), \
                patch.object(agy.subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, b'')):
            ide_store(root, ide_topic())
            with patch.object(agy, 'request_json', side_effect=[
                    {'id': 'one', 'email': 'ide@example.test', 'verified_email': True},
                    {'licenses': [{'userTier': 'g1-pro-tier'}]}]) as request:
                result = agy.observe()
                self.assertEqual(result['identity']['key'], agy.identity(credential())['key'])
                self.assertEqual(result['identity']['email'], 'ide@example.test')
                self.assertNotIn('private-ide', json.dumps(result))
            ide_store(root, ide_topic(expiry=1))
            with patch.object(agy, '_oauth_exchange', return_value=None), \
                    patch.object(agy, 'request_json', side_effect=AssertionError('revoked IDE must not call quota HTTP')):
                self.assertEqual(agy.quota(), {'error': agy.RELOGIN_IDE})

    def test_expired_desktop_grant_reads_identity_without_writing_credentials(self):
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root, 'SSH_CONNECTION': 'fixture'}, clear=True):
            path = pathlib.Path(root) / '.gemini' / 'jetski-standalone-oauth-token'
            path.parent.mkdir()
            current = credential()
            current['token']['expiry'] = '2001-01-01T00:00:00Z'
            path.write_text(json.dumps(current))
            before = path.read_bytes()
            with patch.object(agy, '_oauth_exchange', return_value=('temporary-access', 4070908800)) as exchange, \
                    patch.object(agy, 'fetch_license', return_value='Google AI Pro'):
                result = agy.observe()
                self.assertEqual(result['identity']['email'], 'one@example.test')
                self.assertNotIn('private', json.dumps(result))
                self.assertEqual(path.read_bytes(), before)
                exchange.assert_called_once()

    def test_http_401_renews_once_and_retries_without_exposing_grant(self):
        current = credential()
        results = [subprocess.CompletedProcess([], 22, b'private-error', b'401'),
                   subprocess.CompletedProcess([], 0, b'{"access_token":"temporary-access","expires_in":3600}', b'200'),
                   subprocess.CompletedProcess([], 0, b'{"verified_email":true,"id":"one","email":"one@example.test"}', b'200')]
        with patch.object(agy.subprocess, 'run', side_effect=results) as run:
            result = agy.request_json(current, agy.USERINFO_URL)
            self.assertEqual(result['email'], 'one@example.test')
            self.assertEqual(run.call_count, 3)
            self.assertIn(b'temporary-access', run.call_args.kwargs['input'])
            self.assertEqual(current['token']['access_token'], 'fake-private-access')
            self.assertNotIn('fake-private-refresh', str(run.call_args_list[1].args))

    def test_identity_only_rejects_account_change_during_refresh(self):
        current = credential()
        current['token']['expiry'] = '2001-01-01T00:00:00Z'
        with patch.object(agy, 'read_credential', side_effect=[current, credential('other')]), \
                patch.object(agy, '_oauth_exchange', return_value=('temporary-access', 4070908800)):
            result = agy.observe(identity_only=True)
            self.assertIsNone(result['identity'])
            self.assertIn('账户已变化', result['metadataError'])

    def test_signed_out_current_ide_does_not_reuse_legacy_ide_login(self):
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root}, clear=True), \
                patch.object(agy.sys, 'platform', 'linux'):
            ide_store(root, None)
            ide_store(root, ide_topic(), 'Antigravity')
            self.assertIsNone(agy.read_ide_credential())

    def test_current_cli_email_hint_requires_verified_userinfo(self):
        current = {'token': {'access_token': 'private-current', 'refresh_token': 'never-use-this',
                            'expiry': '2099-01-01T00:00:00Z'},
                   'auth_method': 'consumer', 'id_token_email': 'old@example.test'}
        with patch.object(agy, 'request_json', return_value={
                'id': 'one', 'email': 'renamed@example.test', 'verified_email': True}) as request:
            resolved = agy.resolve_identity(current)
            self.assertEqual(resolved['key'], agy.identity(credential())['key'])
            self.assertEqual(request.call_args.args[1], agy.USERINFO_URL)
            self.assertTrue(agy.same_owner(current, current))
            self.assertFalse(agy.same_owner(current, {**current, 'token': {'access_token': 'different'}}))
            # A refreshed keychain entry and a stale file copy share only the grant.
            refreshed = {**current, 'token': {**current['token'], 'access_token': 'private-refreshed'}}
            self.assertTrue(agy.same_owner(current, refreshed))
            self.assertFalse(agy.same_owner(current, {**refreshed, 'token': {**refreshed['token'], 'refresh_token': 'other-grant'}}))
        with patch.object(agy, 'request_json', return_value={'email': 'old@example.test'}):
            with self.assertRaises(ValueError):
                agy.resolve_identity(current)

    def test_quota_expiry_without_refresh_never_calls_token_endpoint(self):
        current = credential()
        current['token']['expiry'] = '2001-01-01T00:00:00Z'
        del current['token']['refresh_token']
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy.subprocess, 'run', side_effect=AssertionError('expired token must not run a process')):
            self.assertEqual(agy.quota(), {'error': agy.RELOGIN})

    def test_native_quota_proto_projection_and_partial_credits(self):
        current = credential()
        native = {'groups': [{'displayName': 'Gemini Models', 'buckets': [
            {'bucketId': 'gemini-five-hour', 'window': '5h', 'remainingFraction': 0.4,
             'resetTime': '2099-01-01T00:00:00Z'}]}], 'private': 'never-return'}
        assist = {'paidTier': {'id': 'g1-pro-tier', 'name': 'Google AI Pro',
                  'availableCredits': [{'creditType': 'GOOGLE_ONE_AI', 'creditAmount': '1000'}]},
                  'cloudaicompanionProject': 'private-project', 'secret': 'never-return'}
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy, 'request_json', side_effect=[assist, native]) as request:
            result = agy.quota()
            data = result['command']['data']
            self.assertEqual(data['groups'][0]['buckets'][0]['remaining_fraction'], 0.4)
            self.assertEqual(data['loadCodeAssist']['paidTier']['availableCredits'][0]['creditAmount'], '1000')
            self.assertEqual(request.call_args_list[1].args[2], {'project': 'private-project'})
            self.assertNotIn('private', json.dumps(result))
            self.assertNotIn('never-return', json.dumps(result))
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy, 'request_json', side_effect=[ValueError('private'), native]):
            result = agy.quota()
            self.assertEqual(result['status'], 'SUCCESS')
            self.assertTrue(result['metadataError'])

    def test_rest_quota_supplements_gemini_using_the_hub_project(self):
        current = credential()
        summary = {'groups': [{'displayName': 'Claude and GPT models', 'buckets': [
            {'window': 'weekly', 'remainingFraction': 0.8}]}]}
        models = {'models': {'gemini-3-flash': {'quotaInfo': {
            'remainingFraction': 0.029014766, 'resetTime': '2026-12-13T04:39:09Z'}}}}
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy, 'native_quota', return_value=None), \
                patch.object(agy, 'request_json', side_effect=[
                    {'cloudaicompanionProject': 'prod-project'}, summary,
                    {'cloudaicompanionProject': 'hub-project'}, models]) as request:
            result = agy.quota()
            self.assertEqual(result['status'], 'SUCCESS')
            self.assertIsNone(result['metadataError'])
            groups = result['command']['data']['groups']
            self.assertEqual(groups[0]['buckets'][0]['remaining_fraction'], 0.8)
            self.assertEqual(groups[1]['name'], 'Gemini Models')
            self.assertEqual(groups[1]['buckets'][0]['window'], 'model')
            self.assertEqual(groups[1]['buckets'][0]['remaining_fraction'], 0.029014766)
            self.assertEqual(request.call_args.args[1:], (agy.AGY_MODELS_URL, {'project': 'hub-project'}))
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy, 'native_quota', return_value=None), \
                patch.object(agy, 'request_json', side_effect=[{}, summary, ValueError('PRIVATE-RESPONSE')]):
            partial = agy.quota()
            self.assertEqual(partial['status'], 'SUCCESS')
            self.assertEqual(len(partial['command']['data']['groups']), 1)
            self.assertIn('Gemini', partial['metadataError'])
            self.assertNotIn('PRIVATE', json.dumps(partial))

    def test_rest_client_profile_requests_both_gemini_windows_without_launching_cli(self):
        current = credential()
        summary = {'groups': [
            {'displayName': 'Gemini Models', 'buckets': [
                {'bucketId': 'gemini-weekly', 'window': 'weekly', 'remainingFraction': 0.0189981,
                 'resetTime': '2026-12-13T04:39:09Z'},
                {'bucketId': 'gemini-5h', 'window': '5h', 'remainingFraction': 0.63580114,
                 'resetTime': '2026-12-09T16:43:15Z'}]},
            {'displayName': 'Claude and GPT models', 'buckets': [
                {'bucketId': '3p-5h', 'window': '5h', 'remainingFraction': 1}]}]}

        def respond(args, **kwargs):
            config = kwargs['input'].decode()
            self.assertNotIn('fake-private-access', str(args))
            # The observed server response negotiates Gemini windows by client
            # family/version, not by auth_method or aidev_client alone.
            compatible = 'user-agent = "antigravity/cli/1.5.27 ' in config
            if args[-1] == agy.ASSIST_URL:
                value = {'cloudaicompanionProject': 'private-project'}
            else:
                self.assertEqual(args[-1], agy.DAILY_QUOTA_URL)
                value = summary if compatible else {'groups': summary['groups'][1:]}
            return subprocess.CompletedProcess(args, 0, json.dumps(value).encode(), b'200')

        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy.subprocess, 'run', side_effect=respond) as run:
            result = agy.quota()
            groups = result['command']['data']['groups']
            self.assertEqual(groups[0]['name'], 'Gemini Models')
            self.assertEqual([b['window'] for b in groups[0]['buckets']], ['weekly', '5h'])
            self.assertEqual([b['remaining_fraction'] for b in groups[0]['buckets']],
                             [0.0189981, 0.63580114])
            self.assertEqual(groups[1]['buckets'][0]['remaining_fraction'], 1)
            self.assertIsNone(result['metadataError'])
            self.assertEqual(run.call_count, 2)
            self.assertNotIn('private', json.dumps(result))

    def test_credential_encodings_and_stable_subject(self):
        c = credential()
        for raw in [json.dumps(c).encode(), b'go-keyring-base64:' + base64.b64encode(json.dumps(c).encode())]:
            self.assertEqual(agy.identity(agy.decode(raw))['email'], 'one@example.test')
        self.assertEqual(agy.identity(c)['key'], agy.identity(credential(email='renamed@example.test'))['key'])
        self.assertNotEqual(agy.identity(c)['key'], agy.identity(credential('two'))['key'])
        for raw in [b'{}', b'[]', b'bad', b'go-keyring-base64:!', b'x' * (agy.LIMIT + 1)]:
            with self.assertRaises(Exception):
                agy.identity(agy.decode(raw))
        for field, value in [('auth_method', 'enterprise'), ('id_token', ''), ('id_token', 'bad.secret.value')]:
            with self.assertRaises(Exception):
                agy.identity({**c, field: value})

    def test_license_first_entry_and_unknown_is_not_free(self):
        for tier, expected in [('g1-pro-tier', 'Google AI Pro'), ('g1-ultra-tier', 'Google AI Ultra'), ('free-tier', 'Free')]:
            self.assertEqual(agy.subscription({'licenses': [{'userTier': tier}]}), expected)
        self.assertEqual(agy.subscription({'licenses': [{'tierDisplayName': 'Google AI Pro'}, {'tierDisplayName': 'Free'}]}), 'Google AI Pro')
        # A free tier keeps one label whatever its display name says.
        for tier in ['free-tier', 'g1-free-tier']:
            self.assertEqual(agy.subscription({'licenses': [{'userTier': tier, 'tierDisplayName': 'Gemini for individuals'}]}), 'Free')
        self.assertEqual(agy.subscription({'licenses': [{'userTier': 'g1-pro-tier', 'tierDisplayName': 'Google AI Pro (2 TB)'}]}), 'Google AI Pro (2 TB)')
        for value in [{}, {'licenses': []}, {'licenses': [{}]}, {'licenses': [{'userTier': 'future-tier'}]}]:
            self.assertIsNone(agy.subscription(value))

    def test_curl_credential_stays_on_stdin_and_errors_are_sanitized(self):
        c = credential()
        with patch.object(agy.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'{"licenses":[{"tierDisplayName":"Google AI Pro"}]}')) as run:
            self.assertEqual(agy.fetch_license(c), 'Google AI Pro')
            self.assertNotIn('fake-private-access', str(run.call_args.args))
            self.assertIn(b'fake-private-access', run.call_args.kwargs['input'])
            self.assertNotIn('fake-private-refresh', str(run.call_args))
        with patch.object(agy, 'read_credential', return_value=c), patch.object(agy, 'fetch_license', side_effect=ValueError('fake-private-access')):
            result = agy.observe()
            self.assertTrue(result['identity']['stale'])
            self.assertEqual(result['identity']['email'], 'one@example.test')
            self.assertNotIn('fake-private', json.dumps(result))
        with patch.object(agy, 'read_credential', side_effect=[c, credential('two')]), patch.object(agy, 'fetch_license', return_value='Google AI Pro'):
            self.assertIsNone(agy.observe()['identity'])

    def test_remote_files_follow_home_and_conflicting_stores_are_unknown(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root, 'SSH_CONNECTION': 'fixture'}, clear=True), patch.object(agy.subprocess, 'run', side_effect=AssertionError('must not open keyring')):
            home = pathlib.Path(root) / '.gemini'
            home.mkdir()
            (home / 'antigravity-oauth-token').write_text(json.dumps(credential()))
            self.assertEqual(agy.identity(agy.read_credential())['email'], 'one@example.test')
            (home / 'antigravity-cli').mkdir()
            (home / 'antigravity-cli' / 'antigravity-oauth-token').write_text(json.dumps(credential('two')))
            self.assertIsNone(agy.observe()['identity'])
        with patch.dict(os.environ, {'GEMINI_API_KEY': 'fixture'}, clear=True):
            self.assertIsNone(agy.observe()['identity'])

    def test_desktop_standalone_token_and_unified_keyring_and_daily_quota_fallback(self):
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root, 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE': 'true'}, clear=True), \
                patch.object(agy.subprocess, 'run', side_effect=AssertionError('must not open keyring')):
            home = pathlib.Path(root) / '.gemini'
            home.mkdir()
            desk = credential('desk', 'desk@example.test')
            (home / 'jetski-standalone-oauth-token').write_text(json.dumps(desk))
            self.assertEqual(agy.identity(agy.read_credential())['email'], 'desk@example.test')

        # Unified + legacy keyring entries for same owner pick freshest; different owners report conflict.
        older = credential('same', 'same@example.test')
        older['token']['expiry'] = '2026-01-01T00:00:00Z'
        newer = credential('same', 'same@example.test')
        newer['token']['expiry'] = '2099-01-01T00:00:00Z'
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root}, clear=True), \
                patch.object(agy.sys, 'platform', 'darwin'), \
                patch.object(agy.subprocess, 'run', side_effect=[
                    subprocess.CompletedProcess([], 0, json.dumps(newer).encode()),
                    subprocess.CompletedProcess([], 0, json.dumps(older).encode()),
                ]):
            self.assertEqual(agy.read_credential(), newer)
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root}, clear=True), \
                patch.object(agy.sys, 'platform', 'darwin'), \
                patch.object(agy.subprocess, 'run', side_effect=[
                    subprocess.CompletedProcess([], 0, json.dumps(credential('a', 'a@example.test')).encode()),
                    subprocess.CompletedProcess([], 0, json.dumps(credential('b', 'b@example.test')).encode()),
                ]):
            self.assertIn('多个不同', agy.observe()['metadataError'])

        # Production fallback preserves Claude/GPT, never its unrelated Gemini pool.
        current = credential()
        native = {'groups': [
            {'displayName': 'Gemini Models', 'buckets': [{'bucketId': 'g5', 'window': '5h', 'remainingFraction': 0.9}]},
            {'displayName': 'Claude and GPT Models', 'buckets': [{'bucketId': 'c5', 'window': '5h', 'remainingFraction': 0.5}]},
        ]}
        with patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy, 'request_json', side_effect=[{}, agy.PublicError('Antigravity 服务暂不可用，请稍后重试'), native,
                                                             agy.PublicError('Antigravity 服务暂不可用，请稍后重试')]) as req:
            out = agy.quota()
            self.assertEqual(out['status'], 'SUCCESS')
            self.assertEqual([g['name'] for g in out['command']['data']['groups']], ['Claude and GPT Models'])
            self.assertIn('Gemini', out['metadataError'])
            self.assertEqual(req.call_args_list[1].args[1], agy.DAILY_QUOTA_URL)
            self.assertEqual(req.call_args_list[2].args[1], agy.QUOTA_URL)

    def test_unified_session_flag_and_utf16_decode_and_ascii_json_cli_output(self):
        # Unified session flag disambiguates `antigravity-unified` over an older `antigravity` slot.
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root}, clear=True), \
                patch.object(agy.sys, 'platform', 'darwin'), \
                patch.object(agy.subprocess, 'run', side_effect=[
                    subprocess.CompletedProcess([], 0, json.dumps(credential('unified', 'u@example.test')).encode()),
                    subprocess.CompletedProcess([], 0, json.dumps(credential('legacy', 'l@example.test')).encode()),
                ]):
            gemini = pathlib.Path(root) / '.gemini'
            gemini.mkdir()
            (gemini / 'antigravity-unified-session').write_text('')
            self.assertEqual(agy.identity(agy.read_credential())['email'], 'u@example.test')

        # `-unified` file fallback and UTF-16LE / trailing-NUL decode work cleanly.
        with tempfile.TemporaryDirectory() as root, \
                patch.dict(os.environ, {'HOME': root, 'USERPROFILE': root, 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE': 'true'}, clear=True):
            gemini = pathlib.Path(root) / '.gemini'
            gemini.mkdir()
            u = credential('uf', 'uf@example.test')
            (gemini / 'jetski-standalone-oauth-token-unified').write_bytes(json.dumps(u).encode('utf-16-le'))
            self.assertEqual(agy.identity(agy.read_credential())['email'], 'uf@example.test')
            self.assertEqual(agy.decode(json.dumps(u).encode() + b'\x00'), u)

        # CLI stdout MUST be pure ASCII UTF-8 JSON even on Chinese Windows codepages (GBK/cp936).
        script = pathlib.Path(__file__).resolve().with_name('agy_identity.py')
        with tempfile.TemporaryDirectory() as root:
            proc = subprocess.run(
                [agy.sys.executable, str(script)],
                env={**os.environ, 'HOME': root, 'USERPROFILE': root, 'APPDATA': root,
                     'XDG_CONFIG_HOME': root, 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE': 'true'},
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertTrue(proc.stdout.isascii(), f'non-ASCII stdout breaks GBK Windows: {proc.stdout!r}')
            parsed = json.loads(proc.stdout.decode('utf-8'))
            self.assertIsNone(parsed['identity'])
            self.assertTrue(parsed['metadataError'])


class NativeUsageTests(unittest.TestCase):
    def setUp(self):
        agy._OAUTH_TOKEN_CACHE.clear()

    def test_expired_and_revoked_logins_never_start_cli(self):
        expired = credential()
        expired['token']['expiry'] = '2001-01-01T00:00:00Z'
        del expired['token']['refresh_token']
        for current in [expired, credential()]:
            calls = []
            def run(args, **kwargs):
                calls.append(args)
                self.assertEqual(args[0], 'curl', 'background auth must never launch agy/browser')
                if args[-1] == agy._OAUTH_TOKEN_URL:
                    return subprocess.CompletedProcess(args, 0, b'{"error":"invalid_grant"}', b'400')
                return subprocess.CompletedProcess(args, 22, b'private-auth-response', b'401')
            with patch.dict(os.environ, {'AIEYES_AGY_BINARY': '/fixture/agy'}), \
                    patch.object(agy, 'read_credential', return_value=current), \
                    patch.object(agy.subprocess, 'run', side_effect=run):
                self.assertEqual(agy.quota(), {'error': agy.RELOGIN})
            self.assertEqual(len(calls), 0 if current is expired else 3)

    def test_expired_grant_uses_rest_and_never_starts_cli_or_changes_saved_access(self):
        current = credential()
        current['token']['expiry'] = '2001-01-01T00:00:00Z'
        original = json.dumps(current, sort_keys=True)
        calls = []
        def run(args, **kwargs):
            calls.append(args)
            self.assertEqual(args[0], 'curl')
            self.assertNotIn('fake-private', str(args))
            if args[-1] == agy._OAUTH_TOKEN_URL:
                return subprocess.CompletedProcess(args, 0, b'{"access_token":"temporary-access","expires_in":3600}', b'200')
            self.assertIn(b'temporary-access', kwargs['input'])
            value = {'groups': [{'displayName': 'Gemini Models', 'buckets': [{'window': '5h', 'remainingFraction': 0.7}]}]}
            return subprocess.CompletedProcess(args, 0, json.dumps(value).encode(), b'200')
        with patch.dict(os.environ, {'AIEYES_AGY_BINARY': '/fixture/agy'}), \
                patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy.subprocess, 'run', side_effect=run):
            result = agy.quota()
            self.assertEqual(result['status'], 'SUCCESS')
            self.assertEqual(result['command']['data']['groups'][0]['name'], 'Gemini Models')
            self.assertNotIn('temporary-access', json.dumps(result))
            self.assertEqual(json.dumps(current, sort_keys=True), original)
            self.assertEqual(sum(args[-1] == agy._OAUTH_TOKEN_URL for args in calls), 1)

    def test_network_failure_or_changed_login_does_not_start_cli(self):
        current = credential()
        with patch.dict(os.environ, {'AIEYES_AGY_BINARY': '/fixture/agy'}), \
                patch.object(agy, 'read_credential', return_value=current), \
                patch.object(agy.subprocess, 'run', return_value=subprocess.CompletedProcess([], 7, b'', b'000')) as run:
            self.assertIn('网络连接失败', agy.quota()['error'])
            self.assertEqual(run.call_count, 1)
            self.assertEqual(run.call_args.args[0][0], 'curl')
        with patch.dict(os.environ, {'AIEYES_AGY_BINARY': '/fixture/agy'}), \
                patch.object(agy, 'read_credential', return_value=credential('other')), \
                patch.object(agy, 'request_json', return_value={}), \
                patch.object(agy.subprocess, 'run', side_effect=AssertionError('changed login must not start CLI')):
            with self.assertRaisesRegex(agy.PublicError, '账户已变化'):
                agy.native_quota(current)

    def test_only_builtin_usage_runs_in_empty_workspace_and_raw_output_is_not_returned(self):
        def run(args, **kwargs):
            self.assertEqual(args[1:], ['--log-file', os.devnull, '--print', '/usage', '--output-format', 'json'])
            self.assertEqual(list(pathlib.Path(kwargs['cwd']).iterdir()), [])
            self.assertEqual(kwargs['stdin'], subprocess.DEVNULL)
            self.assertEqual(kwargs['env']['AIEYES_INTERNAL'], '1')
            self.assertNotIn('fake-private', str(args))
            return subprocess.CompletedProcess(args, 0, b'{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}},"private":"discard"}')
        with patch.dict(os.environ, {'AIEYES_AGY_BINARY': '/fixture/agy'}), \
                patch.object(agy, 'request_json', return_value={}) as preflight, \
                patch.object(agy, 'read_credential', return_value=credential()), \
                patch.object(agy.subprocess, 'run', side_effect=run):
            self.assertEqual(agy.native_quota(credential()), {'groups': []})
            preflight.assert_called_once_with(credential(), agy.USERINFO_URL)
        with patch.object(agy.subprocess, 'run', side_effect=AssertionError('IDE must not run CLI')):
            self.assertIsNone(agy.native_quota({'_origin': 'ide'}))
        with patch.dict(os.environ, {'AIEYES_AGY_BINARY': '/fixture/agy'}), \
                patch.object(agy, 'request_json', return_value={}), \
                patch.object(agy, 'read_credential', return_value=credential()), \
                patch.object(agy.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, b'{"status":"SUCCESS","response":"private"}')):
            with self.assertRaisesRegex(agy.PublicError, '未返回模型组'):
                agy.native_quota(credential())


if __name__ == '__main__':
    unittest.main()
