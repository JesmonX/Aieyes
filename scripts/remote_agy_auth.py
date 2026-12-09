"""Aieyes Antigravity multi-account protocol v1, Linux/SSH only; credentials never leave this host.

Only Python 3.8+ standard-library dependencies. Secrets are never printed, logged, or passed in argv.
"""
import base64
import contextlib
import datetime
import fcntl
import hashlib
import hmac
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid

_AGY_OAUTH_CODE = r'''__AIEYES_AGY_OAUTH_HELPER__'''
if _AGY_OAUTH_CODE.startswith('__AIEYES_'):
    _AGY_OAUTH_CODE = pathlib.Path(__file__).with_name('agy_oauth.py').read_text(encoding='utf-8')
exec(_AGY_OAUTH_CODE, globals())

_AGY_MODEL_QUOTA_CODE = r'''__AIEYES_AGY_MODEL_QUOTA_HELPER__'''
if _AGY_MODEL_QUOTA_CODE.startswith('__AIEYES_'):
    _AGY_MODEL_QUOTA_CODE = pathlib.Path(__file__).with_name('agy_model_quota.py').read_text(encoding='utf-8')
exec(_AGY_MODEL_QUOTA_CODE, globals())

VERSION = 1
LIMIT = 1024 * 1024
USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
LICENSE_URL = 'https://aicode.googleapis.com/v1:fetchLicenses'
ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'
DAILY_QUOTA_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary'
QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary'
USER_AGENT = AGY_QUOTA_USER_AGENT
GO_KEYRING_B64_PREFIX = 'go-keyring-base64:'
DEFAULT_ROOT_NAMES = ('antigravity-cli', 'antigravity', 'antigravity-ide')


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,80}', value):
        raise ValueError('管理标识无效')
    return value


def safe(path):
    path = pathlib.Path(path)
    if '..' in path.parts:
        raise ValueError('管理路径不能包含上级目录')
    for p in (path, *path.parents):
        if p.is_symlink():
            raise ValueError('管理路径不能包含符号链接')
    return path


def private(path):
    path = safe(path)
    if not path.exists() and '.aieyes' in path.parent.parts:
        private(path.parent)
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.stat().st_uid != os.getuid():
        raise ValueError('管理目录不属于当前用户')
    path.chmod(0o700)
    return path


def read_json(path):
    with safe(path).open('rb') as f:
        raw = f.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError('管理记录过大')
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError):
        raise ValueError('凭据或管理记录格式无效') from None


def decode_blob(raw):
    if len(raw) > LIMIT:
        raise ValueError('凭据格式无法识别')
    raw = raw.strip()
    if raw.startswith(b'go-keyring-base64:'):
        raw = base64.b64decode(raw.split(b':', 1)[1], validate=True)
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError('凭据格式无法识别')
    return value


def encode_blob(value):
    raw = json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    if len(raw) > LIMIT:
        raise ValueError('凭据过大')
    return GO_KEYRING_B64_PREFIX + base64.b64encode(raw).decode('ascii')


def atomic(path, value):
    path = safe(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name('.aieyes-' + uuid.uuid4().hex + '.tmp')
    try:
        fd = os.open(str(temp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(value, f, separators=(',', ':'), ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, path)
        fd = os.open(str(path.parent), os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        with contextlib.suppress(FileNotFoundError):
            temp.unlink()


def revision(value):
    encoded = json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def new_id():
    return uuid.uuid4().hex


class Lock:
    def __init__(self, root, wait=False, name='凭据保存或续期', patience=0):
        self.root = pathlib.Path(root)
        self.wait = wait
        self.name = name
        self.patience = patience
        self.fd = None

    def __enter__(self):
        state = private(self.root / '.aieyes' / 'state')
        path = safe(state / 'coordinator.lock')
        self.fd = os.open(str(path), os.O_RDWR | os.O_CREAT, 0o600)
        deadline = time.monotonic() + (30 if self.wait else self.patience)
        while True:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                atomic(state / 'coordinator-operation.json', {'name': self.name})
                return self
            except BlockingIOError:
                if (not self.wait and not self.patience) or time.monotonic() >= deadline:
                    os.close(self.fd)
                    self.fd = None
                    if self.wait:
                        owner = {}
                        with contextlib.suppress(Exception):
                            owner = read_json(state / 'coordinator-operation.json')
                        raise ValueError(f"等待{owner.get('name', '凭据写入')}完成超时，请稍后重试切换")
                    raise ValueError('此 Antigravity 目录有正在执行的账户操作，请稍后重试')
                time.sleep(0.05)

    def __exit__(self, *_):
        if self.fd is not None:
            with contextlib.suppress(OSError):
                fcntl.flock(self.fd, fcntl.LOCK_UN)
                os.close(self.fd)
            self.fd = None


def query_epoch(root):
    p = pathlib.Path(root) / '.aieyes' / 'state' / 'query-epoch.json'
    return read_json(p) if p.exists() else None


def advance_query_epoch(root):
    state = private(pathlib.Path(root) / '.aieyes' / 'state')
    atomic(state / 'query-epoch.json', new_id())


def check_query_epoch(root, expected):
    if query_epoch(root) != expected:
        raise ValueError('账户切换已开始，已取消旧查询')


def expiry_timestamp(raw):
    raw = re.sub(r'\.(\d+)(?=Z|[+-]\d{2}:\d{2}$)', lambda m: '.' + m.group(1)[:6].ljust(6, '0'), raw)
    return datetime.datetime.fromisoformat(raw.replace('Z', '+00:00')).timestamp()


def is_consumer(cred):
    return cred.get('auth_method') in (None, '', 'consumer')


def ensure_consumer(cred):
    if not is_consumer(cred):
        raise ValueError('此登录方式暂不支持多账号切换，目前仅支持个人 Google 账户')


def jwt_identity(cred):
    if not is_consumer(cred):
        return None
    tok = cred.get('id_token', '')
    parts = tok.split('.') if isinstance(tok, str) else []
    if len(parts) != 3:
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(parts[1] + '=' * (-len(parts[1]) % 4)))
    except Exception:
        return None
    sub, email = claims.get('sub'), claims.get('email')
    if (claims.get('iss') not in ('accounts.google.com', 'https://accounts.google.com')
            or claims.get('email_verified') not in (True, 'true')
            or not isinstance(sub, str) or not sub or len(sub) > 255
            or not isinstance(email, str) or not re.fullmatch(r'[^\s@\x00-\x1f]{1,254}@[^\s@\x00-\x1f]{1,254}', email)):
        return None
    return {
        'key': 'google:' + hashlib.sha256(sub.encode()).hexdigest(),
        'email': email,
        'plan': '',
        'authMethod': 'consumer',
    }


def same_owner(left, right):
    a, b = jwt_identity(left), jwt_identity(right)
    if a and b:
        return a['key'] == b['key']
    for name in ('access_token', 'refresh_token'):
        x = (left.get('token') or {}).get(name)
        y = (right.get('token') or {}).get(name)
        if isinstance(x, str) and isinstance(y, str) and x and y and hmac.compare_digest(x.encode(), y.encode()):
            return True
    return False


def valid_access_token(cred):
    ensure_consumer(cred)
    token_obj = cred.get('token') or {}
    expiry = token_obj.get('expiry')
    if expiry:
        try:
            if expiry_timestamp(expiry) <= time.time() + 60:
                raise ValueError('Antigravity 访问凭据已过期')
        except ValueError:
            raise
        except Exception:
            raise ValueError('Antigravity 登录有效期无法确认')
    token = token_obj.get('access_token', '')
    if not isinstance(token, str) or not re.fullmatch(r'[A-Za-z0-9._~+/=-]+', token):
        raise ValueError('现有登录缺少有效访问凭据')
    return token


def has_usable_credential(cred):
    if not is_consumer(cred):
        return False
    refresh = (cred.get('token') or {}).get('refresh_token')
    if isinstance(refresh, str) and refresh.strip():
        return True
    try:
        valid_access_token(cred)
        return True
    except Exception:
        return False


def freshest(creds):
    if not creds:
        return None
    def rank(c):
        try:
            valid_access_token(c)
            valid = True
        except Exception:
            valid = False
        raw = (c.get('token') or {}).get('expiry')
        try:
            exp = expiry_timestamp(raw) if raw else 0
        except Exception:
            exp = 0
        has_ref = bool((c.get('token') or {}).get('refresh_token'))
        return (valid, exp, has_ref)
    return max(creds, key=rank)


def token_paths(root):
    root = pathlib.Path(root)
    if root.name in DEFAULT_ROOT_NAMES and root.parent.name == '.gemini':
        gemini = root.parent
        primary = (gemini / 'jetski-standalone-oauth-token'
                   if root.name in ('antigravity', 'antigravity-ide')
                   else root / 'antigravity-oauth-token')
        candidates = [
            primary,
            gemini / 'antigravity-cli' / 'antigravity-oauth-token',
            gemini / 'antigravity-cli' / 'antigravity-oauth-token-unified',
            gemini / 'antigravity-oauth-token',
            gemini / 'antigravity-oauth-token-unified',
            gemini / 'jetski-standalone-oauth-token',
            gemini / 'jetski-standalone-oauth-token-unified',
            gemini / 'antigravity' / 'antigravity-oauth-token',
            gemini / 'antigravity-ide' / 'antigravity-oauth-token',
        ]
        dedup = []
        for p in candidates:
            if p not in dedup:
                dedup.append(p)
        return primary, dedup
    if (root / '.gemini').is_dir():
        gemini = root / '.gemini'
        primary = gemini / 'antigravity-cli' / 'antigravity-oauth-token'
        candidates = [
            primary,
            gemini / 'antigravity-cli' / 'antigravity-oauth-token-unified',
            gemini / 'antigravity-oauth-token',
            gemini / 'antigravity-oauth-token-unified',
            gemini / 'jetski-standalone-oauth-token',
            gemini / 'jetski-standalone-oauth-token-unified',
        ]
        return primary, candidates
    primary = root / 'antigravity-oauth-token'
    return primary, [primary]


def is_default_root(root):
    resolved = pathlib.Path(root).resolve()
    gemini = pathlib.Path.home() / '.gemini'
    return any(resolved == (gemini / name).resolve() for name in DEFAULT_ROOT_NAMES)


def is_desktop_or_ide_root(root):
    p = pathlib.Path(root)
    return p.name in ('antigravity', 'antigravity-ide') and p.parent.name == '.gemini'


def storage_mode(root):
    if (os.environ.get('SSH_CONNECTION') or os.environ.get('SSH_TTY')
            or os.environ.get('AIEYES_AGY_FORCE_FILE_STORE') in ('1', 'true')
            or os.environ.get('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '').lower() in ('1', 'true', 'yes')
            or not is_default_root(root)):
        return 'file'
    if os.environ.get('DBUS_SESSION_BUS_ADDRESS') and shutil.which('secret-tool'):
        return 'secret-service'
    return 'file'


def read_secret_service(account):
    try:
        r = subprocess.run(['secret-tool', 'lookup', 'service', 'gemini', 'username', account],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=4, check=False)
        if r.returncode == 0 and r.stdout.strip():
            return decode_blob(r.stdout)
    except Exception:
        return None
    return None


def write_secret_service(account, cred):
    encoded = encode_blob(cred)
    r = subprocess.run(['secret-tool', 'store', f'--label={account}', 'service', 'gemini', 'username', account],
                       input=encoded.encode('utf-8'), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8, check=False)
    if r.returncode != 0:
        raise ValueError('无法写入系统凭据库（secret-tool）')


def read_active(root):
    _, paths = token_paths(root)
    file_vals = []
    for p in paths:
        if p.is_file():
            file_vals.append(decode_blob(safe(p).read_bytes()))
    if len(file_vals) > 1 and any(not same_owner(file_vals[0], v) for v in file_vals[1:]):
        raise ValueError('发现多个不同的 Antigravity 登录身份，请在客户端中确认当前账户')
    mode = storage_mode(root)
    kr_vals = []
    if mode == 'secret-service':
        unified_flag = (pathlib.Path.home() / '.gemini' / 'antigravity-unified-session').is_file()
        for account in ('antigravity-unified', 'antigravity'):
            v = read_secret_service(account)
            if v is not None:
                if unified_flag and account == 'antigravity-unified':
                    kr_vals = [v]
                    break
                kr_vals.append(v)
        if len(kr_vals) > 1 and any(not same_owner(kr_vals[0], v) for v in kr_vals[1:]):
            raise ValueError('系统凭据存在多个不同的 Antigravity 登录身份，请在客户端中确认当前账户')
    if kr_vals:
        if file_vals and not same_owner(kr_vals[0], file_vals[0]):
            raise ValueError('系统凭据与本地文件身份不同，请在 Antigravity 中确认当前账户')
        return freshest([*kr_vals, *file_vals])
    return freshest(file_vals)


def write_active(root, cred):
    ensure_consumer(cred)
    primary, paths = token_paths(root)
    mode = storage_mode(root)
    if mode == 'secret-service':
        update_unified = is_desktop_or_ide_root(root) or read_secret_service('antigravity-unified') is not None
        write_secret_service('antigravity', cred)
        if update_unified:
            write_secret_service('antigravity-unified', cred)
        for p in paths:
            if p.is_file():
                with contextlib.suppress(OSError):
                    safe(p).unlink()
        return
    atomic(primary, cred)
    for p in paths:
        if p != primary and p.is_file():
            with contextlib.suppress(OSError):
                safe(p).unlink()


def request_json(cred, url, body=None, retry_auth=True):
    if url not in (USERINFO_URL, LICENSE_URL, ASSIST_URL, DAILY_QUOTA_URL, QUOTA_URL, AGY_MODEL_ASSIST_URL, AGY_MODELS_URL):
        raise ValueError('Antigravity 查询地址不支持')
    token = temporary_access_token(cred, valid_access_token)
    config = f'header = "Authorization: Bearer {token}"\nuser-agent = "{USER_AGENT}"\n'
    if body is not None:
        config += 'header = "Content-Type: application/json"\n'
        config += 'data = ' + json.dumps(json.dumps(body, separators=(',', ':'))) + '\n'
    try:
        r = subprocess.run(
            ['curl', '-q', '--silent', '--fail', '--proto', '=https',
             '--connect-timeout', '5', '--max-time', '10', '--max-filesize', str(LIMIT),
             '--write-out', '%{stderr}%{http_code}', '--config', '-', url],
            input=config.encode('utf-8'), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=12, check=False
        )
    except FileNotFoundError:
        raise ValueError('Antigravity 查询需要 curl，请检查安装与 PATH')
    except subprocess.TimeoutExpired:
        raise ValueError('Antigravity 查询超时，请检查网络与代理')
    if r.returncode:
        status = (r.stderr or b'').strip()
        if r.returncode == 22 and status == b'401':
            if retry_auth and (cred.get('token') or {}).get('refresh_token'):
                temporary_access_token(cred, valid_access_token, force=True)
                return request_json(cred, url, body, retry_auth=False)
            raise ValueError('Antigravity 登录已失效，请重新登录')
        if r.returncode == 22 and status == b'403':
            raise ValueError('Antigravity 拒绝访问，请检查当前账户的服务权限')
        if r.returncode == 22 and status == b'429':
            raise ValueError('Antigravity 查询过于频繁，请稍后重试')
        raise ValueError('Antigravity 服务暂不可用，请稍后重试')
    value = json.loads(r.stdout)
    if not isinstance(value, dict):
        raise ValueError('Antigravity 响应格式不支持')
    return value


def parse_subscription(value):
    licenses = value.get('licenses')
    if not isinstance(licenses, list) or not licenses or not isinstance(licenses[0], dict):
        return ''
    first = licenses[0]
    if first.get('userTier') in ('free-tier', 'g1-free-tier'):
        return 'Free'
    label = first.get('tierDisplayName')
    if isinstance(label, str) and label.strip() and len(label) <= 120:
        return label.strip()
    return {'g1-pro-tier': 'Google AI Pro', 'g1-ultra-tier': 'Google AI Ultra'}.get(first.get('userTier'), '')


def resolve_identity(cred, fetch_plan=True):
    temporary_access_token(cred, valid_access_token)
    ident = jwt_identity(cred)
    if ident is None:
        user = request_json(cred, USERINFO_URL)
        sub, email = user.get('id'), user.get('email')
        if (not isinstance(sub, str) or not sub or len(sub) > 255
                or user.get('verified_email') is not True
                or not isinstance(email, str)
                or not re.fullmatch(r'[^\s@\x00-\x1f]{1,254}@[^\s@\x00-\x1f]{1,254}', email)):
            raise ValueError('现有登录未提供可靠的 Google 账户身份')
        ident = {
            'key': 'google:' + hashlib.sha256(sub.encode()).hexdigest(),
            'email': email,
            'plan': '',
            'authMethod': 'consumer',
        }
    if fetch_plan:
        with contextlib.suppress(Exception):
            ident['plan'] = parse_subscription(request_json(cred, LICENSE_URL))
    return ident


def list_profiles(root):
    base = pathlib.Path(root) / '.aieyes' / 'accounts'
    if not base.exists():
        return []
    safe(base)
    rows = []
    for entry in base.iterdir():
        meta = entry / 'metadata.json'
        if entry.is_dir() and meta.is_file():
            p = read_json(meta)
            identifier(p['id'])
            rows.append(p)
    rows.sort(key=lambda p: (p.get('name', ''), p.get('id', '')))
    return rows


def get_profile(root, profile_id):
    identifier(profile_id)
    meta = safe(pathlib.Path(root) / '.aieyes' / 'accounts' / profile_id / 'metadata.json')
    p = read_json(meta)
    if p.get('id') != profile_id:
        raise ValueError('账户档案标识不匹配')
    return p


def read_profile_cred(root, profile_id):
    identifier(profile_id)
    return read_json(safe(pathlib.Path(root) / '.aieyes' / 'accounts' / profile_id / 'credential.json'))


def save_profile(root, profile_id, name, ident, cred):
    ensure_consumer(cred)
    identifier(profile_id)
    d = private(pathlib.Path(root) / '.aieyes' / 'accounts' / profile_id)
    label = (name or '').strip() or ident['email']
    p = {'id': profile_id, 'name': label, 'identity': ident, 'updatedAt': int(time.time())}
    atomic(d / 'credential.json', cred)
    atomic(d / 'metadata.json', p)
    return p


def match_active_identity(root, active, profiles):
    if active is None:
        return None
    j = jwt_identity(active)
    if j:
        return j['key']
    for p in profiles:
        with contextlib.suppress(Exception):
            if same_owner(active, read_profile_cred(root, p['id'])):
                return p['identity']['key']
    return None


def resolve_binary(loc):
    binary = (loc.get('binary') or '').strip() or 'agy'
    found = shutil.which(binary)
    if not found and binary == 'agy':
        candidate = pathlib.Path.home() / '.local' / 'bin' / 'agy'
        if candidate.is_file():
            found = str(candidate)
    return found or binary


def inspect_cli(loc):
    binary = resolve_binary(loc)
    try:
        r = subprocess.run([binary, '--version'], stdin=subprocess.DEVNULL,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=6, check=False)
        if r.returncode == 0:
            ver = (r.stdout or r.stderr).decode('utf-8', 'replace').strip().splitlines()[0] if (r.stdout or r.stderr).strip() else ''
            return {'cliAvailable': True, 'resolvedBinary': binary, 'version': ver or None}
        return {'cliAvailable': False, 'resolvedBinary': binary, 'cliErrorCode': 'failed', 'cliError': 'agy CLI 返回错误'}
    except FileNotFoundError:
        return {'cliAvailable': False, 'resolvedBinary': binary, 'cliErrorCode': 'notFound', 'cliError': '未找到 agy CLI，请检查安装路径'}
    except PermissionError:
        return {'cliAvailable': False, 'resolvedBinary': binary, 'cliErrorCode': 'permission', 'cliError': 'agy CLI 缺少执行权限'}
    except subprocess.TimeoutExpired:
        return {'cliAvailable': False, 'resolvedBinary': binary, 'cliErrorCode': 'timeout', 'cliError': '检查 agy CLI 超时'}


def detect_desktop_client(root):
    if not is_default_root(root):
        return None
    for candidate in (
        shutil.which('antigravity'),
        '/opt/Antigravity/antigravity',
        '/usr/bin/antigravity',
        '/usr/local/bin/antigravity',
        str(pathlib.Path.home() / '.local' / 'bin' / 'antigravity'),
    ):
        if candidate and pathlib.Path(candidate).is_file():
            return str(candidate)
    gemini = pathlib.Path.home() / '.gemini'
    for name in ('antigravity', 'antigravity-ide'):
        if (gemini / name).is_dir():
            return str(gemini / name)
    return None


def _is_antigravity_ls(exe, args):
    low = exe.lower()
    if '/antigravity/' in low or '/antigravity ide/' in low or '/antigravity.app/' in low:
        return True
    for i, arg in enumerate(args):
        al = arg.lower()
        if al in ('--override_ide_name=antigravity', '--override_user_agent_name=antigravity'):
            return True
        if al in ('--app_data_dir=antigravity', '--app_data_dir=antigravity-ide', '--app_data_dir=antigravity-cli'):
            return True
        if al in ('--override_ide_name', '--override_user_agent_name') and i + 1 < len(args) and args[i + 1].lower() == 'antigravity':
            return True
        if al == '--app_data_dir' and i + 1 < len(args) and args[i + 1].lower() in DEFAULT_ROOT_NAMES:
            return True
    return False


def list_processes(root):
    if os.environ.get('AIEYES_AGY_IGNORE_PROCESSES') in ('1', 'true') or not is_default_root(root):
        return [], []
    uid = os.getuid()
    self_pid = os.getpid()
    api_provider = False
    with contextlib.suppress(Exception):
        api_provider = read_json(pathlib.Path(root) / 'settings.json').get('modelProvider') == 'gemini'
    running, preserved = [], []
    proc_root = pathlib.Path('/proc')
    if not proc_root.is_dir():
        return running, preserved
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        if pid == self_pid:
            continue
        try:
            st = entry.stat()
            if st.st_uid != uid:
                continue
            raw_cmd = (entry / 'cmdline').read_bytes()
            if not raw_cmd:
                continue
            args = [part.decode('utf-8', 'replace') for part in raw_cmd.rstrip(b'\0').split(b'\0')]
            exe = args[0]
            base = os.path.basename(exe).lower()
            is_ls = base == 'language_server' and _is_antigravity_ls(exe, args)
            if base not in ('agy', 'antigravity', 'antigravity-ide', 'agy-desktop-helper', 'agy-desktop-rtc', 'agy-desktop-script') and not is_ls:
                continue
            raw_env = b''
            with contextlib.suppress(OSError):
                raw_env = (entry / 'environ').read_bytes()
            env_map = {}
            for kv in raw_env.split(b'\0'):
                if b'=' in kv:
                    k, v = kv.split(b'=', 1)
                    env_map[k.decode('utf-8', 'replace')] = v.decode('utf-8', 'replace')
            if env_map.get('AIEYES_INTERNAL', '').lower() in ('1', 'true'):
                continue
            stat_text = (entry / 'stat').read_text(encoding='utf-8', errors='replace')
            after = stat_text.rsplit(')', 1)[-1].split()
            ppid = int(after[1]) if len(after) > 1 else 0
            starttime = after[19] if len(after) > 19 else ''
            fp = hashlib.sha256(f'{pid}:{starttime}:{exe}'.encode()).hexdigest()
            if base == 'agy':
                kind = 'daemon' if any(a in ('remote-control', 'mic-serve') for a in args[1:]) else 'cli'
            elif is_ls or base.startswith('agy-desktop-') or any(a.startswith('--type=') or a == '--type' for a in args[1:]):
                kind = 'helper'
            elif base == 'antigravity-ide':
                kind = 'ide'
            else:
                kind = 'app'
            independent = kind == 'cli' and (
                env_map.get('AGY_ADC_AUTH', '').lower() in ('1', 'true')
                or bool(env_map.get('AGY_LLM_GATEWAY_API_KEY'))
                or (api_provider and bool(env_map.get('GEMINI_API_KEY')))
            )
            cwd = None
            with contextlib.suppress(OSError):
                cwd = os.readlink(str(entry / 'cwd'))
            cascade_id, resume_cmd = None, None
            for i in range(1, len(args) - 1):
                if args[i] in ('--conversation', '--resume', '-r') and args[i + 1]:
                    cascade_id = args[i + 1]
                    break
            if cascade_id:
                resume_cmd = f"cd {json.dumps(cwd)} && agy --resume {cascade_id}" if cwd else f"agy --resume {cascade_id}"
            label = ('agy remote-control' if kind == 'daemon'
                     else 'Antigravity CLI (agy)' if kind == 'cli'
                     else 'Antigravity Language Server' if is_ls
                     else 'Antigravity Helper' if kind == 'helper'
                     else 'Antigravity IDE' if kind == 'ide'
                     else 'Antigravity')
            item = {
                'pid': pid, 'fingerprint': fp,
                'name': label,
                'canClose': True, 'kind': kind, 'cwd': cwd,
                'cascadeId': cascade_id, 'resumeCommand': resume_cmd,
            }
            if independent:
                preserved.append(item)
            else:
                running.append(item)
        except OSError:
            continue
    return running, preserved


def close_processes(root, binary):
    running, _ = list_processes(root)
    if not running:
        return
    if any(p.get('kind') == 'daemon' for p in running):
        with contextlib.suppress(Exception):
            subprocess.run([binary, 'remote-control', 'stop'], env=dict(os.environ, AIEYES_INTERNAL='1'),
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
    deadline = time.monotonic() + 8
    signaled = set()
    while True:
        alive, _ = list_processes(root)
        if not alive:
            return
        for p in alive:
            if p['fingerprint'] not in signaled:
                signaled.add(p['fingerprint'])
                recheck, _ = list_processes(root)
                if any(r['pid'] == p['pid'] and r['fingerprint'] == p['fingerprint'] for r in recheck):
                    with contextlib.suppress(OSError):
                        os.kill(p['pid'], signal.SIGTERM)
        if time.monotonic() >= deadline:
            names = '、'.join(f"{p['name']} (PID {p['pid']})" for p in alive)
            raise ValueError(f'以下 Antigravity 进程未能在 8 秒内退出，请手动关闭：{names}')
        time.sleep(0.12)


def snapshot_state(root):
    active = None
    with contextlib.suppress(Exception):
        active = read_active(root)
    profiles = []
    for p in list_profiles(root):
        rev = None
        with contextlib.suppress(Exception):
            rev = revision(read_profile_cred(root, p['id']))
        profiles.append({'id': p['id'], 'cred': rev})
    return {'active': revision(active) if active is not None else None, 'profiles': profiles}


def query_profile_quota(loc, root, profile_id, holds_lock=False):
    lock_ctx = (lambda: contextlib.nullcontext()) if holds_lock else (lambda: Lock(root))
    with lock_ctx():
        epoch = query_epoch(root)
        p = get_profile(root, profile_id)
        active = read_active(root)
        active_id = match_active_identity(root, active, list_profiles(root))
        is_current = active is not None and active_id == p['identity']['key']
        cred = active if is_current else read_profile_cred(root, profile_id)
        ensure_consumer(cred)
        before_obs = {'identityKey': active_id or '', 'stamp': int(time.time())}
        query_home = private(pathlib.Path(root) / '.aieyes' / 'runtime' / profile_id / 'query')
    query_lock = safe(query_home / 'query.lock')
    qfd = os.open(str(query_lock), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        try:
            fcntl.flock(qfd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('此账户已有查询，等待下次刷新')
        seed_dir = private(query_home / '.gemini' / 'antigravity-cli')
        seed_path = seed_dir / 'antigravity-oauth-token'
        binary = resolve_binary(loc)
        cli_result = None
        refreshed = cred
        access = temporary_access_token(cred, valid_access_token)
        try:
            cli_ready = valid_access_token(cred) == access
        except ValueError:
            cli_ready = False
        if cli_ready:
            atomic(seed_path, cred)
        work_context = tempfile.TemporaryDirectory(prefix='aieyes-agy-q-') if cli_ready else contextlib.nullcontext(None)
        with work_context as workdir:
            env = dict(os.environ, HOME=str(query_home), AGY_CLI_FORCE_FILE_TOKEN_STORAGE='true',
                       AGY_CLI_DISABLE_AUTO_UPDATE='true', AIEYES_INTERNAL='1')
            with contextlib.suppress(FileNotFoundError, OSError):
                if not cli_ready:
                    raise FileNotFoundError()
                r = subprocess.run([binary, '--log-file', os.devnull, 'usage', '--json'],
                                   cwd=workdir, env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, check=False)
                if r.returncode == 0 and len(r.stdout) <= LIMIT:
                    val = json.loads(r.stdout)
                    if val.get('status') == 'SUCCESS' and (val.get('command') or {}).get('name') == 'usage':
                        cli_result = val['command']['data']
                elif r.returncode != 0:
                    # Fallback for legacy CLI / fixtures that only implement `--print /usage`.
                    err_txt = (r.stderr or b'').decode('utf-8', 'replace').lower()
                    if 'unknown' in err_txt or 'usage' in err_txt:
                        try:
                            request_json(cred, USERINFO_URL)
                            r2 = subprocess.run([binary, '--log-file', os.devnull, '--print', '/usage', '--output-format', 'json'],
                                                cwd=workdir, env=env, stdin=subprocess.DEVNULL,
                                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20, check=False)
                            if r2.returncode == 0 and len(r2.stdout) <= LIMIT:
                                val2 = json.loads(r2.stdout)
                                if val2.get('status') == 'SUCCESS' and (val2.get('command') or {}).get('name') == 'usage':
                                    cli_result = val2['command']['data']
                        except Exception:
                            pass
        if cli_ready and seed_path.is_file():
            with contextlib.suppress(Exception):
                candidate = decode_blob(seed_path.read_bytes())
                if same_owner(cred, candidate) and revision(candidate) != revision(cred):
                    refreshed = candidate
                    with lock_ctx():
                        check_query_epoch(root, epoch)
                        atomic(safe(pathlib.Path(root) / '.aieyes' / 'accounts' / profile_id / 'credential.json'), candidate)
        assist, metadata_error = {}, None
        try:
            assist = request_json(refreshed, ASSIST_URL, {'metadata': {'ideType': 'ANTIGRAVITY'}})
        except Exception:
            metadata_error = 'AI Credits 暂不可用；模型组额度仍可查询'
        project = assist.get('cloudaicompanionProject', assist.get('cloudaicompanion_project'))
        needs_model_quota = cli_result is None
        if cli_result is None:
            body = {'project': project} if isinstance(project, str) and project else {}
            try:
                cli_result = request_json(refreshed, DAILY_QUOTA_URL, body)
                if not isinstance(cli_result.get('groups'), list) or not cli_result['groups']:
                    cli_result = agy_without_gemini_groups(request_json(refreshed, QUOTA_URL, body))
            except ValueError as err:
                if '登录已失效' in str(err):
                    raise
                cli_result = agy_without_gemini_groups(request_json(refreshed, QUOTA_URL, body))
        if not isinstance(cli_result.get('groups'), list):
            raise ValueError('Antigravity 未返回模型组额度')
        if needs_model_quota:
            cli_result, metadata_error = agy_supplement_model_quota_or_preserve(
                cli_result, lambda url, body: request_json(refreshed, url, body), metadata_error)
        groups = []
        for g in cli_result['groups']:
            name = g.get('displayName', g.get('display_name', g.get('name', '')))
            buckets = [{
                'id': b.get('bucketId', b.get('bucket_id', b.get('id'))),
                'name': b.get('displayName', b.get('display_name', b.get('name'))),
                'window': b.get('window'),
                'remaining_fraction': b.get('remainingFraction', b.get('remaining_fraction')),
                'remaining_amount': b.get('remainingAmount', b.get('remaining_amount')),
                'disabled': b.get('disabled', False),
                'reset_time': b.get('resetTime', b.get('reset_time')),
            } for b in g.get('buckets', []) if isinstance(b, dict)]
            groups.append({'id': name, 'name': name, 'buckets': buckets})
        tiers = {}
        for camel, snake in [('paidTier', 'paid_tier'), ('currentTier', 'current_tier')]:
            tier = assist.get(camel, assist.get(snake))
            if isinstance(tier, dict):
                credits = tier.get('availableCredits', tier.get('available_credits'))
                tiers[camel] = {k: tier[k] for k in ('id', 'name') if isinstance(tier.get(k), str)}
                if isinstance(credits, list):
                    tiers[camel]['availableCredits'] = [{
                        'creditType': c.get('creditType', c.get('credit_type')),
                        'creditAmount': c.get('creditAmount', c.get('credit_amount')),
                    } for c in credits if isinstance(c, dict)]
        plan = ''
        with contextlib.suppress(Exception):
            plan = parse_subscription(request_json(refreshed, LICENSE_URL))
        with lock_ctx():
            check_query_epoch(root, epoch)
            after_active = read_active(root)
            after_id = match_active_identity(root, after_active, list_profiles(root))
            if after_id != active_id:
                raise ValueError('日常账户已改变，已丢弃旧查询结果')
            after_obs = {'identityKey': after_id or '', 'stamp': int(time.time())}
        ident_out = {
            'key': p['identity']['key'],
            'email': p['identity']['email'],
            'subscription': plan or p['identity'].get('plan') or None,
            'checkedAt': int(time.time()),
            'stale': not bool(plan),
        }
        return {
            'status': 'SUCCESS',
            'command': {'name': 'usage', 'data': {'groups': groups, 'loadCodeAssist': tiers}},
            'identity': ident_out,
            'metadataError': metadata_error,
            '_aieyesIdentityObservations': [before_obs, after_obs],
        }
    finally:
        with contextlib.suppress(OSError):
            fcntl.flock(qfd, fcntl.LOCK_UN)
            os.close(qfd)


def handle(req):
    loc = req.get('location') or {}
    method = req.get('method', '')
    params = req.get('params') or {}
    raw_path = os.path.expanduser(loc.get('path') or '~/.gemini/antigravity-cli')
    root = pathlib.Path(raw_path)
    if method == 'enable':
        root.mkdir(parents=True, exist_ok=True)
    if not root.is_dir():
        raise ValueError('Antigravity 目录不存在')
    safe(root)
    root = root.resolve()

    if method == 'home.identity':
        return read_json(root / '.aieyes' / 'state' / 'home.json')

    if method == 'enable':
        with Lock(root):
            marker = root / '.aieyes' / 'state' / 'home.json'
            if marker.exists():
                return read_json(marker)
            info = {'homeId': new_id(), 'version': 1}
            atomic(marker, info)
            return info

    if method == 'status':
        profiles = list_profiles(root)
        active = None
        active_err = None
        try:
            active = read_active(root)
        except Exception as err:
            active_err = str(err)
        active_id = match_active_identity(root, active, profiles) if active is not None else None
        rows = []
        for p in profiles:
            has_cred = False
            with contextlib.suppress(Exception):
                has_cred = has_usable_credential(active if active_id == p['identity']['key'] and active else read_profile_cred(root, p['id']))
            rows.append({'id': p['id'], 'identityKey': p['identity']['key'], 'credential': has_cred})
        return {
            'storageMode': storage_mode(root),
            'observedAt': int(time.time()),
            'currentIdentity': active_id,
            'currentCredential': active is not None and has_usable_credential(active),
            'activeError': active_err,
            'profiles': rows,
        }

    if method in ('profiles.list', 'inspect'):
        profiles = list_profiles(root)
        active = None
        active_err = None
        try:
            active = read_active(root)
        except Exception as err:
            active_err = str(err)
        active_id = match_active_identity(root, active, profiles) if active is not None else None
        rows = [{
            'id': p['id'], 'name': p['name'], 'identity': p['identity'],
            'updatedAt': p.get('updatedAt', 0), 'current': active_id == p['identity']['key'],
        } for p in profiles]
        base = {
            'protocolVersion': 1, 'path': str(root), 'observedAt': int(time.time()),
            'storageMode': storage_mode(root), 'currentIdentity': active_id,
            'activeError': active_err, 'profiles': rows,
        }
        if method == 'profiles.list':
            return base
        running, preserved = list_processes(root)
        base.update(inspect_cli(loc))
        desktop_path = detect_desktop_client(root)
        base['desktopAvailable'] = desktop_path is not None
        if desktop_path:
            base['desktopPath'] = desktop_path
        base['processes'] = running
        base['preservedProcesses'] = preserved
        return base

    if method == 'adopt':
        with Lock(root):
            active = read_active(root)
            if active is None:
                raise ValueError('未找到当前 Antigravity 登录凭据，请先登录')
            ensure_consumer(active)
            ident = resolve_identity(active, fetch_plan=True)
            existing = next((p for p in list_profiles(root) if p['identity']['key'] == ident['key']), None)
            pid = existing['id'] if existing else new_id()
            name = (params.get('name') or '').strip() or (existing['name'] if existing else ident['email'])
            p = save_profile(root, pid, name, ident, active)
            return {'profile': p}

    if method == 'quota':
        pid = params.get('profileId')
        if not pid:
            raise ValueError('请选择账户档案')
        return query_profile_quota(loc, root, pid)

    if method == 'switch.prepare':
        with Lock(root, wait=True, name='账户切换'):
            pid = params.get('profileId')
            if not pid:
                raise ValueError('请选择目标账户')
            p = get_profile(root, pid)
            cred = read_profile_cred(root, pid)
            ensure_consumer(cred)
            if not has_usable_credential(cred):
                raise ValueError('目标账户凭据已失效，请重新登录')
            running, preserved = list_processes(root)
            op = new_id()
            record = {
                'operationId': op, 'status': 'prepared', 'profileId': pid,
                'target': {'kind': 'account', 'profileId': pid, 'name': p['name'], 'identity': p['identity']},
                'revision': revision(snapshot_state(root)),
                'processes': running, 'preservedProcesses': preserved,
                'fastSwitch': len(running) == 0,
                'expiresAt': int(time.time()) + 120,
            }
            atomic(private(root / '.aieyes' / 'state') / f'{op}.json', record)
            return record

    if method == 'switch.commit':
        with Lock(root, wait=True, name='账户切换'):
            op = params.get('operationId')
            if not op:
                raise ValueError('缺少切换操作标识')
            op_path = safe(root / '.aieyes' / 'state' / f'{identifier(op)}.json')
            record = read_json(op_path)
            if record.get('status') == 'succeeded':
                return record
            if record.get('status') != 'prepared' or record.get('expiresAt', 0) < int(time.time()):
                raise ValueError('切换检查已过期，请重新检查')
            if record.get('revision') != revision(snapshot_state(root)):
                raise ValueError('凭据或配置已更新，请重新检查后切换')
            pid = record['profileId']
            target_profile = get_profile(root, pid)
            target_cred = read_profile_cred(root, pid)
            ensure_consumer(target_cred)
            running = record.get('processes') or []
            if running and params.get('closeProcesses') is not True:
                raise ValueError('Antigravity 正在运行，尚未授权关闭')
            advance_query_epoch(root)
            if params.get('closeProcesses') is True:
                close_processes(root, resolve_binary(loc))
            alive, _ = list_processes(root)
            if alive:
                raise ValueError('Antigravity 仍在运行或已重新启动，尚未切换')
            old = read_active(root)
            prev_ident = None
            prev_pid = None
            if old is not None and is_consumer(old):
                profiles = list_profiles(root)
                prev_ident = match_active_identity(root, old, profiles)
                matched = next((x for x in profiles if x['identity']['key'] == prev_ident), None) if prev_ident else None
                if matched:
                    atomic(safe(root / '.aieyes' / 'accounts' / matched['id'] / 'credential.json'), old)
                    prev_pid = matched['id']
                else:
                    with contextlib.suppress(Exception):
                        ident = resolve_identity(old, fetch_plan=False)
                        prev_ident = ident['key']
                        backup_id = new_id()
                        save_profile(root, backup_id, ident['email'], ident, old)
                        prev_pid = backup_id
            if params.get('captureQuotaBoundary') is True and prev_pid:
                with contextlib.suppress(Exception):
                    record['previousQuota'] = query_profile_quota(loc, root, prev_pid, holds_lock=True)
                    record['previousQuotaAt'] = int(time.time())
            record['switchStartedAt'] = int(time.time())
            record['previousIdentity'] = prev_ident
            record['currentIdentity'] = target_profile['identity']['key']
            record['status'] = 'committing'
            atomic(op_path, record)
            write_active(root, target_cred)
            check = read_active(root)
            if check is None or not same_owner(check, target_cred):
                raise ValueError('切换后凭据校验失败，请重新检查')
            resume = [
                {'pid': r['pid'], 'cascadeId': r.get('cascadeId'), 'cwd': r.get('cwd'), 'command': r.get('resumeCommand')}
                for r in running if r.get('resumeCommand')
            ]
            record['status'] = 'succeeded'
            record['switchedAt'] = int(time.time())
            record['resumeSessions'] = resume
            record['message'] = 'Antigravity 账户已切换'
            atomic(op_path, record)
            return record

    if method == 'profiles.remove':
        with Lock(root):
            pid = params.get('profileId')
            if not pid:
                raise ValueError('请选择账户')
            p = get_profile(root, pid)
            active = None
            with contextlib.suppress(Exception):
                active = read_active(root)
            if active is not None and match_active_identity(root, active, list_profiles(root)) == p['identity']['key']:
                raise ValueError('不能移除日常使用中的账户，请先切换')
            shutil.rmtree(safe(root / '.aieyes' / 'accounts' / pid))
            rt = root / '.aieyes' / 'runtime' / pid
            if rt.exists():
                shutil.rmtree(safe(rt))
            return {'removed': True}

    raise ValueError('未知 Antigravity 账户操作')


if __name__ == '__main__':
    try:
        payload = json.loads(sys.argv[1]) if len(sys.argv) > 1 else json.loads(sys.stdin.read())
        print(json.dumps({'version': VERSION, 'result': handle(payload)}, ensure_ascii=True, separators=(',', ':')))
    except Exception as exc:
        print(json.dumps({'version': VERSION, 'error': str(exc)}, ensure_ascii=True, separators=(',', ':')))
