"""Temporary Google access tokens shared by standalone Antigravity adapters."""
import base64
import hashlib
import json
import os
import pathlib
import re
import subprocess
import threading
import time
import urllib.parse

_OAUTH_CLIENTS_JSON = r"""__AIEYES_AGY_OAUTH_CLIENTS__"""
if not _OAUTH_CLIENTS_JSON.lstrip().startswith('['):
    _OAUTH_CLIENTS_JSON = (pathlib.Path(__file__).resolve().parent.parent / 'crates' / 'core'
                          / 'assets' / 'antigravity-oauth-clients.json').read_text(encoding='utf-8')
_OAUTH_CLIENTS = json.loads(_OAUTH_CLIENTS_JSON)
_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token'
_OAUTH_TOKEN_CACHE = {}
_OAUTH_LOCK = threading.Lock()
_OAUTH_LIMIT = 1024 * 1024
_OAUTH_INVALID = 'Antigravity 凭据续期响应格式不支持'


class OAuthError(ValueError):
    pass


def _oauth_valid_token(value):
    return isinstance(value, str) and 0 < len(value) <= 4096 and re.fullmatch(r'[A-Za-z0-9._~+/=-]+', value)


def _oauth_client_order(credential, preferred):
    audience = credential.get('client_id') or (credential.get('token') or {}).get('client_id')
    if not audience:
        raw = credential.get('id_token')
        if isinstance(raw, str) and len(raw) <= 64 * 1024:
            try:
                part = raw.split('.')[1]
                audience = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4))).get('aud')
            except (ValueError, IndexError, TypeError, AttributeError):
                pass
    for index, client in enumerate(_OAUTH_CLIENTS):
        if client['client_id'] == audience:
            return [index]
    order = [preferred] if preferred in range(len(_OAUTH_CLIENTS)) else []
    return order + [index for index in range(len(_OAUTH_CLIENTS)) if index not in order]


def _oauth_exchange(refresh, client):
    form = urllib.parse.urlencode({'grant_type': 'refresh_token', 'refresh_token': refresh,
                                   'client_id': client['client_id'], 'client_secret': client['client_secret']})
    config = 'header = "Content-Type: application/x-www-form-urlencoded"\ndata = ' + json.dumps(form) + '\n'
    try:
        result = subprocess.run(
            ['curl', '-q', '--silent', '--proto', '=https', '--connect-timeout', '5',
             '--max-time', '10', '--max-filesize', str(_OAUTH_LIMIT), '--write-out', '%{stderr}%{http_code}',
             '--config', '-', _OAUTH_TOKEN_URL],
            input=config.encode('utf-8'), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            timeout=12, check=False)
    except FileNotFoundError:
        raise OAuthError('Antigravity 查询需要 curl，请检查安装与 PATH') from None
    except subprocess.TimeoutExpired:
        raise OAuthError('Antigravity 查询超时，请检查网络与代理') from None
    if result.returncode:
        if result.returncode == 28:
            raise OAuthError('Antigravity 查询超时，请检查网络与代理')
        raise OAuthError('Antigravity 网络连接失败，请检查代理、DNS 与证书')
    if len(result.stdout) > _OAUTH_LIMIT:
        raise OAuthError(_OAUTH_INVALID)
    try:
        status = int(result.stderr.strip())
    except (ValueError, TypeError):
        raise OAuthError(_OAUTH_INVALID) from None
    if status == 429:
        raise OAuthError('Antigravity 查询过于频繁，请稍后重试')
    try:
        value = json.loads(result.stdout)
    except (ValueError, UnicodeError):
        value = None
    if not 200 <= status < 300:
        if (status in (400, 401, 403) and isinstance(value, dict)
                and value.get('error') in ('invalid_grant', 'invalid_client', 'unauthorized_client')):
            return None
        raise OAuthError('Antigravity 服务暂不可用，请稍后重试')
    if not isinstance(value, dict):
        raise OAuthError(_OAUTH_INVALID)
    token, expiry, kind = value.get('access_token'), value.get('expires_in'), value.get('token_type', 'Bearer')
    if (not _oauth_valid_token(token) or not isinstance(expiry, int) or isinstance(expiry, bool)
            or not 61 <= expiry <= 86400 or not isinstance(kind, str) or kind.lower() != 'bearer'):
        raise OAuthError(_OAUTH_INVALID)
    # Ignore refresh_token and id_token in the response: never persist or replace the saved grant.
    return token, time.time() + expiry


def temporary_access_token(credential, validator, force=False):
    """Validate/renew for a read without changing the supplied credential."""
    original, original_error = None, None
    try:
        original = validator(credential)
    except ValueError as error:
        original_error = error
    refresh = (credential.get('token') or {}).get('refresh_token')
    if not refresh:
        if force:
            raise OAuthError('Antigravity 登录已失效，请重新登录')
        if original_error:
            raise original_error
        return original
    if credential.get('auth_method') not in (None, '', 'consumer'):
        raise original_error or OAuthError('此登录方式暂不支持只读额度查询')
    if original_error and '有效期无法确认' in str(original_error):
        raise original_error
    proxy = {name: os.environ.get(name, '') for name in
             ('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy')}
    key = hashlib.sha256(json.dumps([credential, proxy], sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    with _OAUTH_LOCK:
        cached = _OAUTH_TOKEN_CACHE.get(key, {})
        if not force:
            if cached.get('expires_at', 0) > time.time() + 60:
                return cached['token']
            if original is not None:
                return original
        preferred = cached.get('client')
        _OAUTH_TOKEN_CACHE.pop(key, None)
        if not _oauth_valid_token(refresh):
            raise OAuthError('Antigravity 续期凭据格式不支持')
        for index in _oauth_client_order(credential, preferred):
            result = _oauth_exchange(refresh, _OAUTH_CLIENTS[index])
            if result is None:
                continue
            token, expires_at = result
            if len(_OAUTH_TOKEN_CACHE) >= 64:
                _OAUTH_TOKEN_CACHE.clear()
            _OAUTH_TOKEN_CACHE[key] = {'token': token, 'expires_at': expires_at, 'client': index}
            return token
    raise OAuthError('Antigravity 登录已失效，请重新登录')
