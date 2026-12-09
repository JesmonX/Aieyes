"""Hermetic tests for temporary access tokens; no real grants or HTTP requests."""
import copy
import datetime
import json
import subprocess
import time
import unittest
import urllib.parse
from unittest.mock import patch
from script_loader import load_script

oauth = load_script('agy_oauth', 'agy_oauth.py')


def credential():
    return {'auth_method': 'consumer', 'token': {
        'access_token': 'private-old-access', 'refresh_token': 'private-refresh',
        'expiry': '2001-01-01T00:00:00Z'}}


def validate(current):
    if current.get('auth_method') != 'consumer':
        raise ValueError('unsupported login')
    token = current['token']
    expiry = datetime.datetime.fromisoformat(token['expiry'].replace('Z', '+00:00')).timestamp()
    if expiry <= time.time() + 60:
        raise ValueError('expired login')
    return token['access_token']


class OAuthTests(unittest.TestCase):
    def setUp(self):
        oauth._OAUTH_TOKEN_CACHE.clear()

    def test_expired_grant_refresh_is_cached_and_does_not_modify_credentials(self):
        current = credential()
        before = copy.deepcopy(current)
        with patch.object(oauth, '_oauth_exchange', side_effect=[None, ('temporary-access', time.time() + 3600)]) as exchange:
            self.assertEqual(oauth.temporary_access_token(current, validate), 'temporary-access')
            self.assertEqual(oauth.temporary_access_token(current, validate), 'temporary-access')
            self.assertEqual(exchange.call_count, 2)
            self.assertEqual(current, before)
            self.assertNotIn('private-refresh', repr(oauth._OAUTH_TOKEN_CACHE))
        # A grant/identity change cannot reuse the previous account's cached token.
        changed = copy.deepcopy(current)
        changed['token']['refresh_token'] = 'other-private-refresh'
        with patch.object(oauth, '_oauth_exchange', return_value=('other-access', time.time() + 3600)) as exchange:
            self.assertEqual(oauth.temporary_access_token(changed, validate), 'other-access')
            exchange.assert_called_once()

    def test_live_token_missing_refresh_and_unsupported_login_never_exchange(self):
        with patch.object(oauth, '_oauth_exchange', side_effect=AssertionError('must not exchange')):
            live = credential()
            live['token']['expiry'] = '2099-01-01T00:00:00Z'
            self.assertEqual(oauth.temporary_access_token(live, validate), 'private-old-access')
            expired = credential()
            del expired['token']['refresh_token']
            with self.assertRaisesRegex(ValueError, 'expired login'):
                oauth.temporary_access_token(expired, validate)
            unsupported = credential()
            unsupported['auth_method'] = 'enterprise'
            with self.assertRaisesRegex(ValueError, 'unsupported login'):
                oauth.temporary_access_token(unsupported, validate)

    def test_known_client_audience_limits_exchange_to_issuing_client(self):
        current = credential()
        current['client_id'] = oauth._OAUTH_CLIENTS[1]['client_id']
        with patch.object(oauth, '_oauth_exchange', return_value=('temporary-access', time.time() + 3600)) as exchange:
            oauth.temporary_access_token(current, validate)
            self.assertEqual(exchange.call_args.args[1]['client_id'], current['client_id'])
            exchange.assert_called_once()

    def test_transport_keeps_grant_on_stdin_and_projects_only_access(self):
        result = subprocess.CompletedProcess([], 0, json.dumps({
            'access_token': 'temporary-access', 'expires_in': 3600,
            'token_type': 'Bearer', 'refresh_token': 'never-save-returned-refresh'}).encode(), b'200')
        with patch.object(oauth.subprocess, 'run', return_value=result) as run:
            token, expiry = oauth._oauth_exchange('private-refresh', oauth._OAUTH_CLIENTS[0])
            self.assertEqual(token, 'temporary-access')
            self.assertGreater(expiry, time.time() + 3500)
            self.assertEqual(run.call_args.args[0][-1], 'https://oauth2.googleapis.com/token')
            self.assertNotIn('private-refresh', str(run.call_args.args))
            config = run.call_args.kwargs['input'].decode()
            body = json.loads(next(line[7:] for line in config.splitlines() if line.startswith('data = ')))
            self.assertEqual(urllib.parse.parse_qs(body)['refresh_token'], ['private-refresh'])

    def test_revocation_malformed_and_network_errors_do_not_leak_http_content(self):
        private = b'{"error":"invalid_grant","error_description":"private-refresh"}'
        with patch.object(oauth.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, private, b'400')):
            self.assertIsNone(oauth._oauth_exchange('private-refresh', oauth._OAUTH_CLIENTS[0]))
        for status, body in [(b'500', private), (b'200', b'private-refresh'),
                             (b'200', b'{"access_token":"private-refresh","expires_in":1}'),
                             (b'429', private)]:
            with patch.object(oauth.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, body, status)):
                with self.assertRaises(oauth.OAuthError) as caught:
                    oauth._oauth_exchange('private-refresh', oauth._OAUTH_CLIENTS[0])
                self.assertNotIn('private-refresh', str(caught.exception))
        with patch.object(oauth.subprocess, 'run', return_value=subprocess.CompletedProcess([], 7, private, b'000')):
            with self.assertRaisesRegex(oauth.OAuthError, '网络连接失败'):
                oauth._oauth_exchange('private-refresh', oauth._OAUTH_CLIENTS[0])


if __name__ == '__main__':
    unittest.main()
