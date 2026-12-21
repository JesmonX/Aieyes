"""Aieyes Codex auth protocol v1, Linux/SSH only; credentials never leave this host.

Also imported by the deployed wake runner. Only Python standard-library dependencies.
"""
import base64
import contextlib
import datetime
import hashlib
import json
import os
import pathlib
import queue
import re
import signal
import subprocess
import sys
import threading
import time
import uuid

VERSION = 1
CLIENT_VERSION = globals().get('_aieyes_client_version', 'development')


def api_helpers():
    global _aieyes_api
    if '_aieyes_api' not in globals():
        # Local offline tests load this module by filename; SSH and deployed runners embed it.
        source = pathlib.Path(__file__).with_name('remote_codex_api.py').read_text()
        _aieyes_api = {'__name__': 'aieyes_api', 'TOMLI': globals().get('_aieyes_tomli_sources', {})}
        exec(compile(source, '<aieyes-api>', 'exec'), _aieyes_api)
        _aieyes_api['parse_toml'] = parse_toml
    return _aieyes_api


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
    if not path.exists() and ".aieyes" in path.parent.parts:
        private(path.parent)
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.stat().st_uid != os.getuid():
        raise ValueError('管理目录不属于当前用户')
    path.chmod(0o700)
    return path


def read(path):
    with safe(path).open('rb') as f:
        raw = f.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise ValueError('管理记录过大')
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError):
        raise ValueError('凭据或管理记录格式无效') from None


def atomic(path, value):
    path = safe(path)
    temp = path.with_name('.aieyes-' + uuid.uuid4().hex + '.tmp')
    try:
        fd = os.open(str(temp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as f:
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
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


class Lock:
    def __init__(self, root, wait=False, name='凭据保存或续期', patience=0):
        import fcntl
        state = private(root / '.aieyes/state')
        fd = os.open(str(safe(state / 'coordinator.lock')), os.O_RDWR | os.O_CREAT, 0o600)
        self.file = os.fdopen(fd, 'r+')
        end = time.monotonic() + (30 if wait else patience)
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= end:
                    self.file.close()
                    if wait:
                        try: owner = read(state / 'coordinator-operation.json')['name']
                        except (OSError, ValueError, KeyError): owner = '凭据写入'
                        raise ValueError('等待' + owner + '完成超时，请稍后重试切换') from None
                    raise ValueError('此 Codex 目录有正在执行的账户操作，请稍后重试') from None
                time.sleep(.05)
        try: atomic(state / 'coordinator-operation.json', dict(name=name))
        except Exception:
            self.file.close()
            raise

    def __enter__(self): return self
    def __exit__(self, *args): self.file.close()


def query_epoch(root):
    path = root / '.aieyes/state/query-epoch.json'
    return read(path) if path.exists() else None


def check_query_epoch(root, epoch):
    if query_epoch(root) != epoch: raise ValueError('账户切换已开始，已取消旧查询')


@contextlib.contextmanager
def query_lock(path):
    import fcntl
    fd = os.open(str(safe(path / 'query.lock')), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        try: fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: raise ValueError('此账户已有查询，等待下次刷新') from None
        yield
    finally: os.close(fd)


def claims(token):
    try:
        payload = token.split('.')[1]
        return json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
    except (ValueError, IndexError, UnicodeError):
        return {}


def identity(auth):
    if auth.get('auth_mode') == 'apikey':
        raise ValueError('需要 ChatGPT 订阅登录')
    tokens = auth.get('tokens') or {}
    access = tokens.get('access_token')
    if not access:
        raise ValueError('缺少 ChatGPT 访问凭据')
    a, i = claims(access), claims(tokens.get('id_token', ''))
    meta, imeta = a.get('https://api.openai.com/auth', {}), i.get('https://api.openai.com/auth', {})
    workspace = tokens.get('account_id') or meta.get('chatgpt_account_id') or imeta.get('chatgpt_account_id')
    user = meta.get('chatgpt_user_id') or imeta.get('chatgpt_user_id') or i.get('sub')
    if not user or not workspace:
        raise ValueError('无法确认 ChatGPT 用户与工作区，请重新登录')
    return dict(key=hashlib.sha256((user + '\0' + workspace).encode()).hexdigest(), workspace=workspace,
                email=i.get('email') or a.get('https://api.openai.com/profile', {}).get('email', ''),
                plan=meta.get('chatgpt_plan_type') or imeta.get('chatgpt_plan_type') or 'unknown')


def subscription_expires_at(auth):
    tokens, ends = auth.get('tokens') or {}, []
    for key in ('access_token', 'id_token'):
        end = claims(tokens.get(key, '')).get('https://api.openai.com/auth', {}).get('chatgpt_subscription_active_until')
        try: ends.append(int(datetime.datetime.fromisoformat(end.replace('Z', '+00:00')).timestamp()))
        except (AttributeError, ValueError): pass
    return max(ends, default=None)


def external(auth):
    i = identity(auth)
    return dict(type='chatgptAuthTokens', accessToken=auth['tokens']['access_token'], chatgptAccountId=i['workspace'], chatgptPlanType=i['plan'])


def profile_path(root, profile):
    return root / '.aieyes/accounts' / identifier(profile)


def profiles(root):
    folder = safe(root / '.aieyes/accounts')
    if not folder.exists():
        return []
    return sorted((read(p / 'metadata.json') for p in folder.iterdir() if (p / 'metadata.json').exists()), key=lambda v: v['id'])


def profile(root, profile_id):
    return read(profile_path(root, profile_id) / 'metadata.json')


def save_profile(root, profile_id, name, auth):
    folder = private(profile_path(root, profile_id))
    ident = identity(auth)
    if (folder / 'metadata.json').exists() and profile(root, profile_id)['identity']['key'] != ident['key']:
        raise ValueError('账户身份发生变化，原档案已保留')
    value = dict(id=profile_id, name=name.strip() or ident['email'].strip() or 'Codex 账户', identity=ident, updatedAt=int(time.time()))
    atomic(folder / 'auth.json', auth)
    atomic(folder / 'metadata.json', value)
    return value


def active(root):
    try:
        return identity(read(root / 'auth.json'))['key']
    except (OSError, ValueError, KeyError):
        return None


def authority(root, p):
    path = root / 'auth.json'
    if path.exists():
        auth = read(path)
        if auth.get('auth_mode') != 'apikey' and identity(auth)['key'] == p['identity']['key']:
            return path
    return profile_path(root, p['id']) / 'auth.json'


def current_auth(root, p):
    auth = read(authority(root, p))
    if identity(auth)['key'] != p['identity']['key']:
        raise ValueError('账户身份改变，已停止操作')
    return auth


def running(root):
    result = []
    for entry in pathlib.Path('/proc').iterdir():
        if not entry.name.isdigit() or int(entry.name) == os.getpid():
            continue
        name = ''
        try:
            if entry.stat().st_uid != os.getuid():
                continue
            name = (entry / 'comm').read_text().strip()
            if name.lower() != 'codex' and not name.lower().startswith('codex-'):
                continue
            env = (entry / 'environ').read_bytes().split(b'\0')
            home = next((v[len(b'CODEX_HOME='):].decode() for v in env if v.startswith(b'CODEX_HOME=')), str(pathlib.Path.home() / '.codex'))
            actual = pathlib.Path(home)
            if actual != root:
                continue
            stat = (entry / 'stat').read_text().rsplit(')', 1)[1].split()
            result.append(dict(pid=int(entry.name), fingerprint=revision([entry.name, stat[19]]), name='Codex', canClose=True))
        except (OSError, ValueError, IndexError):
            # If the process remains alive but cannot be identified, do not guess ownership.
            if entry.exists() and name.lower().startswith('codex'):
                result.append(dict(pid=int(entry.name), fingerprint='unknown', name='Codex（请手动关闭）', canClose=False))
    return sorted(result, key=lambda v: v['pid'])


def process_auth_usage(args, env, started, system=pathlib.Path('/etc/codex/config.toml')):
    """Return only a classification; never return/log argv, URLs, or keys."""
    profile, overrides, index = None, [], 1
    while index < len(args):
        arg = args[index]
        if arg == '--': break
        if arg in ('--profile', '-p', '--config', '-c'):
            index += 1
            if index >= len(args): return 'unknownProfile'
            if arg in ('--profile', '-p'): profile = args[index]
            else: overrides.append(args[index])
        elif arg.startswith('--profile='): profile = arg.split('=', 1)[1]
        elif arg.startswith('-p') and len(arg) > 2: profile = arg[3:] if arg[2:3] == '=' else arg[2:]
        elif arg.startswith('--config='): overrides.append(arg.split('=', 1)[1])
        elif arg.startswith('-c') and len(arg) > 2: overrides.append(arg[3:] if arg[2:3] == '=' else arg[2:])
        index += 1
    fallback = 'unknownProfile' if profile is not None else 'account'
    def merge(base, layer):
        for key, value in layer.items():
            if isinstance(value, dict) and isinstance(base.get(key), dict): merge(base[key], value)
            else: base[key] = copy.deepcopy(value)
    def load(path, check_launch=False):
        try:
            with path.open('rb') as file:
                metadata = os.fstat(file.fileno())
                if metadata.st_size > 1024*1024 or (check_launch and started is not None and metadata.st_mtime > started + 1):
                    raise ValueError('unconfirmed config')
                text = file.read(1024*1024+1)
                if len(text) > 1024*1024: raise ValueError('unconfirmed config')
                return parse_toml(text.decode())
        except FileNotFoundError: return None
    def override(config, text):
        key, value = text.split('=', 1)
        table = parse_toml(key.strip() + ' = 0')
        keys = []
        while isinstance(table, dict):
            if len(table) != 1: raise ValueError('invalid key')
            name, table = next(iter(table.items())); keys.append(name)
        try: value = parse_toml('value = ' + value.strip())['value']
        except ValueError: value = value.strip()
        for key in keys[:-1]:
            if not isinstance(config.get(key), dict): config[key] = {}
            config = config[key]
        config[keys[-1]] = value
    def classify(config):
        provider = config.get('model_provider', 'openai')
        if provider == 'openai': return 'account'
        table = config.get('model_providers', {}).get(provider)
        if not isinstance(table, dict): return 'unknownProfile'
        required = table.get('requires_openai_auth', False)
        if required is True: return 'account'
        if required is not False: return 'unknownProfile'
        url = urllib.parse.urlparse(table.get('base_url', ''))
        token = table.get('experimental_bearer_token')
        key = env.get(table.get('env_key', ''))
        credential = any(isinstance(v, str) and v.strip() for v in (token, key))
        helper = (table.get('auth') or {}).get('command')
        credential = credential or isinstance(helper, str) and os.path.isabs(helper)
        return 'independentApi' if url.scheme in ('http', 'https') and url.hostname and credential else 'unknownProfile'
    import copy
    import math
    import urllib.parse
    unconfirmed = fallback
    try:
        home = pathlib.Path(env['CODEX_HOME']) if env.get('CODEX_HOME') else pathlib.Path(env['HOME']) / '.codex'
        if not home.is_absolute(): return fallback
        config, incomplete_base, history_ambiguous = {}, False, False
        for path in (system, home / 'config.toml'):
            try: merge(config, load(path) or {})
            except (OSError, ValueError): config, incomplete_base = {}, True
        base_configs = [config]
        history_path = home / '.aieyes/api/default-history.json'
        if started is not None and history_path.exists():
            def apply_snapshot(base, before):
                if not isinstance(before, dict): raise ValueError('invalid config history')
                value = copy.deepcopy(base)
                for key in ('model_provider', 'model_providers'):
                    if before.get(key) is None: value.pop(key, None)
                    else: value[key] = copy.deepcopy(before[key])
                return value
            def timestamp(value):
                if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                    raise ValueError('invalid config history timestamp')
                return float(value)
            try:
                if history_path.stat().st_size > 4*1024*1024: raise ValueError('unconfirmed config history')
                entries = json.loads(history_path.read_text())
                if not isinstance(entries, list): raise ValueError('invalid config history')
                candidates, matched = [], False
                for entry in entries:
                    entry_start = timestamp(entry['startedAt'])
                    if started + 1 < entry_start:
                        candidates.append(apply_snapshot(config, entry['before']))
                        matched = True
                        break
                    entry_end = timestamp(entry['completedAt'])
                    if started <= entry_end + 1:
                        candidates.append(apply_snapshot(config, entry['before']))
                if not matched:
                    candidates.append(config)
                base_configs = candidates
                history_ambiguous = len(base_configs) > 1
            except (OSError, ValueError, KeyError, TypeError):
                incomplete_base, history_ambiguous = True, True
                base_configs = [{}]
        unconfirmed = 'unknownProfile' if history_ambiguous else fallback
        alternatives = []
        if profile is not None:
            if not re.fullmatch(r'[A-Za-z0-9_-]+', profile): return 'unknownProfile'
            file = load(home / (profile + '.config.toml'), check_launch=True)
            for base in base_configs:
                legacy = base.get('profiles', {}).get(profile)
                if file is None and legacy is None: return 'unknownProfile'
                for layer in (file, legacy):
                    if layer is not None:
                        value = copy.deepcopy(base); merge(value, layer); alternatives.append(value)
        else: alternatives = [copy.deepcopy(base) for base in base_configs]
        answers = set()
        for config in alternatives:
            for text in overrides: override(config, text)
            usage = classify(config)
            if usage == 'unknownProfile' and profile is None: return unconfirmed
            if incomplete_base:
                selected = config.get('model_provider')
                explicit = config.get('model_providers', {}).get(selected, {}).get('requires_openai_auth') is False
                if not (usage == 'independentApi' and explicit or selected == 'openai'): return unconfirmed
            answers.add(usage)
        return answers.pop() if len(answers) == 1 else 'unknownProfile'
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return unconfirmed


def default_selection(args):
    index = 1
    while index < len(args):
        arg = args[index]
        if arg == '--': break
        if arg == '--profile' or arg.startswith(('--profile=', '-p')): return False
        raw = None
        if arg in ('--config', '-c'):
            index += 1
            if index < len(args): raw = args[index]
        elif arg.startswith('--config='): raw = arg.split('=', 1)[1]
        elif arg.startswith('-c'): raw = arg[2:].lstrip('=')
        if raw and raw.split('=', 1)[0].strip().strip('\'"') == 'model_provider': return False
        index += 1
    return True


def switch_running(confirmed=(), proc_root=pathlib.Path('/proc'), preserved=None, home=None):
    """Switch scope covers this user's app trees, independently of CODEX_HOME."""
    rows = []
    try:
        boot = next(int(line.split()[1]) for line in (proc_root / 'stat').read_text().splitlines() if line.startswith('btime '))
        ticks = os.sysconf('SC_CLK_TCK')
    except (OSError, ValueError, StopIteration): boot, ticks = None, None
    for entry in proc_root.iterdir():
        if not entry.name.isdigit() or int(entry.name) == os.getpid():
            continue
        name = ''
        try:
            if entry.stat().st_uid != os.getuid():
                continue
            name = (entry / 'comm').read_text().strip().lower()
            try:
                executable = os.readlink(str(entry / 'exe'))
                name = pathlib.Path(executable).name.lower()
            except OSError:
                executable = name
            stat = (entry / 'stat').read_text().rsplit(')', 1)[1].split()
            if stat[0] == 'Z':
                continue
            usage = 'account'
            if name == 'codex':
                try:
                    args = (entry / 'cmdline').read_bytes().rstrip(b'\0').decode().split('\0')
                    env = dict(item.decode().split('=', 1) for item in (entry / 'environ').read_bytes().split(b'\0') if b'=' in item)
                    usage = process_auth_usage(args, env, boot + int(stat[19]) / ticks if boot is not None else None)
                    if home is not None and usage == 'independentApi' and default_selection(args):
                        launch_home = pathlib.Path(env['CODEX_HOME']) if env.get('CODEX_HOME') else pathlib.Path(env['HOME'])/'.codex'
                        if launch_home.resolve() == home.resolve(): usage = 'account'
                except (OSError, ValueError): pass
            rows.append(dict(pid=int(entry.name), parentPid=int(stat[1]), name=name,
                             fingerprint=revision([entry.name, stat[19], executable, usage]), canClose=True, authUsage=usage))
        except (OSError, ValueError, IndexError):
            if entry.exists() and name.startswith(('codex', 'chatgpt')):
                rows.append(dict(pid=int(entry.name), name=name, fingerprint='unknown', canClose=False))
    known = {'codex', 'chatgpt', 'codex-code-mode-host'}
    independent = {p['pid'] for p in rows if p.get('authUsage') == 'independentApi'}
    while True:
        expanded = independent | {p['pid'] for p in rows if p['name'] != 'codex' and p.get('parentPid') in independent}
        if independent == expanded: break
        independent = expanded
    ancestors = set()
    for row in rows:
        if row['pid'] not in independent: continue
        parent = row.get('parentPid')
        while parent and parent not in ancestors:
            ancestors.add(parent)
            parent = next((p.get('parentPid') for p in rows if p['pid'] == parent), None)
    selected = {p['pid'] for p in rows if p['pid'] not in independent and p['canClose'] and (p['name'] in known or any(
        old['pid'] == p['pid'] and old['fingerprint'] == p['fingerprint'] for old in confirmed))}
    while True:
        expanded = selected | {p['pid'] for p in rows if p['pid'] not in independent and p.get('parentPid') in selected}
        if expanded == selected:
            break
        selected = expanded
    result = []
    for p in rows:
        usage = p.pop('authUsage', 'account')
        if p['pid'] not in independent and p['pid'] not in selected and p['name'] not in known and not p['name'].startswith(('codex-', 'chatgpt-')):
            continue
        p['canClose'] = p['canClose'] and p['pid'] in selected
        if not p['canClose']:
            p['blockingReason'] = '无法确认辅助进程归属，请手动关闭后重新检查'
        if usage == 'unknownProfile':
            p.update(canClose=False, blockingReason='无法确认此进程的 profile 认证方式，请手动处理后重新检查')
        if p['pid'] in ancestors:
            p.update(canClose=False, blockingReason='此进程仍承载独立 API 实例，请先分离或手动关闭后重新检查')
        if p['name'] == 'chatgpt': p['name'] = 'ChatGPT 应用'
        if p['name'] == 'codex': p['name'] = 'Codex'
        if p['pid'] in independent:
            p.update(canClose=False, blockingReason='已确认使用独立 API 凭据，将保留')
            if preserved is not None: preserved.append(p)
        else: result.append(p)
    return sorted(result, key=lambda p: p['pid'])


def close_processes(root, expected):
    if any(not p['canClose'] for p in expected):
        raise ValueError('无法确认部分进程归属，请手动关闭 Codex 和 ChatGPT 后重试')
    confirmed = list(expected)
    signalled = set()
    end = time.monotonic() + 10
    def checked():
        actual = switch_running(confirmed, home=root)
        if any(not p['canClose'] for p in actual):
            raise ValueError('无法确认进程认证方式或依赖，请手动处理后重试切换')
        for p in actual:
            if not any(v['pid'] == p['pid'] and v['fingerprint'] == p['fingerprint'] for v in confirmed): confirmed.append(p)
        return actual
    def depth(p):
        seen = set()
        while p.get('parentPid') and p['pid'] not in seen:
            seen.add(p['pid'])
            parent = next((v for v in confirmed if v['pid'] == p['parentPid']), None)
            if parent is None: break
            p = parent
        return len(seen)
    while True:
        actual = checked()
        if not actual: return
        for p in sorted(actual, key=lambda p: (depth(p), p['pid'])):
            key = (p['pid'], p['fingerprint'])
            if key not in signalled and any(v['pid'] == p['pid'] and v['fingerprint'] == p['fingerprint'] for v in checked()):
                signalled.add(key)
                try: os.kill(p['pid'], signal.SIGTERM)
                except ProcessLookupError: pass
        if not checked(): return
        if time.monotonic() >= end: raise ValueError('Codex / ChatGPT 未退出或持续重新启动，账户未切换，请手动关闭后重试')
        time.sleep(.05)


def config(root):
    path = safe(root / 'config.toml')
    if not path.exists():
        return {}
    return parse_toml(path.read_text())


def parse_toml(text):
    try:
        import tomllib
    except ImportError:
        # Remote payloads include Tomli; source-tree runs use the same vendored code.
        sources = globals().get('_aieyes_tomli_sources')
        if sources:
            import types
            package = types.ModuleType('_aieyes_tomli')
            package.__path__ = []
            sys.modules['_aieyes_tomli'] = package
            for name in ('_types', '_re', '_parser', '__init__'):
                key = '_aieyes_tomli' + ('.' + name if name != '__init__' else '')
                module = package if name == '__init__' else types.ModuleType(key)
                module.__package__ = '_aieyes_tomli'
                sys.modules[key] = module
                exec(compile(sources[name], '<aieyes-tomli/' + name + '>', 'exec'), module.__dict__)
            tomllib = package
        else:
            from vendor import tomli as tomllib
    try:
        return tomllib.loads(text)
    except ValueError:
        raise ValueError('Codex 配置格式无效') from None


def mode(root):
    c = config(root)
    if 'profile' in c:
        raise ValueError('请先移除 home 配置的默认 profile，避免认证策略歧义')
    return c.get('cli_auth_credentials_store', 'file')


def policy(root, auth):
    c = config(root)
    if c.get('forced_login_method', 'chatgpt') != 'chatgpt':
        raise ValueError('此 home 限制了登录方式')
    if c.get('forced_chatgpt_workspace_id', identity(auth)['workspace']) != identity(auth)['workspace']:
        raise ValueError('此 home 限制了 ChatGPT 工作区')


def require_file(root):
    if mode(root) != 'file':
        raise ValueError('此 home 使用 keyring/auto 或其他认证存储，不能直接切换 auth.json')


def layout(root, profile_id, kind):
    return private(root / '.aieyes/codex' / identifier(profile_id) / kind)


def cli_argv(loc, args):
    binary = resolve_cli(loc)
    if not loc.get('preCommand', '').strip():
        return [binary] + args
    import shlex
    script = 'set -e\n{\n' + loc['preCommand'] + '\n} </dev/null >&2\n'
    return [loc.get('shell') or '/bin/bash', '-c', script + 'exec ' + ' '.join(shlex.quote(a) for a in [binary] + args)]


def resolve_cli(loc):
    import shutil
    binary = os.path.expanduser(loc.get('binary') or 'codex')
    if binary != 'codex' or loc.get('preCommand', '').strip():
        return binary
    found = shutil.which(binary)
    if found:
        return found
    for path in ('~/.local/bin/codex', '~/bin/codex', '~/.codex/packages/standalone/current/bin/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex'):
        expanded = os.path.expanduser(path)
        if os.path.isfile(expanded) and os.access(expanded, os.X_OK):
            return expanded
    return binary


def probe_cli(loc, root, env=None):
    result = dict(resolvedBinary=resolve_cli(loc), cliAvailable=False, version=None)
    try:
        output = subprocess.check_output(cli_argv(loc, ['--version']), env=env, cwd=root, timeout=5, stderr=subprocess.DEVNULL).decode()
        match = re.search(r'(\d+)\.(\d+)\.(\d+)', output)
        if not match:
            result.update(cliErrorCode='invalidVersion', cliError='无法识别 Codex CLI 版本输出，请检查“Codex 程序”是否指向正确的 CLI')
        elif (int(match[1]), int(match[2])) < (0, 99):
            result.update(version='codex-cli ' + match[0], cliErrorCode='incompatible', cliError='接口不兼容：内存凭据查询需要 Codex 0.99.0 或更新版本')
        else:
            result.update(version='codex-cli ' + match[0], cliAvailable=True)
    except FileNotFoundError:
        result.update(cliErrorCode='notFound', cliError='未找到 Codex CLI，请检查“Codex 程序”路径、PATH 和前置命令')
    except PermissionError:
        result.update(cliErrorCode='permission', cliError='无法执行 Codex CLI，请检查程序执行权限')
    except subprocess.TimeoutExpired:
        result.update(cliErrorCode='timeout', cliError='Codex CLI 版本检查超时（5 秒），请检查程序启动速度和前置命令')
    except (OSError, subprocess.SubprocessError, UnicodeError):
        result.update(cliErrorCode='failed', cliError='Codex CLI 版本检查失败，请检查程序路径、运行环境和前置命令')
    return result


class Rpc:
    def __init__(self, loc, root, managed=False):
        env = dict(os.environ, CODEX_HOME=str(root))
        for key in ('OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'CHATGPT_ACCESS_TOKEN'):
            env.pop(key, None)
        proxy = loc.get('proxy') or {}
        if proxy.get('mode') in ('custom', 'direct'):
            for key in ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy'):
                env.pop(key, None)
        if proxy.get('mode') == 'custom':
            env.update({key: proxy['url'] for key in ('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY')})
        if not managed:
            probe = probe_cli(loc, root, env)
            if not probe['cliAvailable']:
                raise ValueError(probe['cliError'])
        self.child = subprocess.Popen(cli_argv(loc, ['-c', 'cli_auth_credentials_store="%s"' % ('file' if managed else 'ephemeral'), '-c', 'features.plugins=false', 'app-server']), cwd=root, env=env,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
        self.messages, self.notifications, self.next = queue.Queue(maxsize=64), [], 0
        self.query_guard = None
        def reader():
            try:
                while True:
                    line = self.child.stdout.readline(4 * 1024 * 1024 + 1)
                    if not line or len(line) > 4 * 1024 * 1024:
                        break
                    try:
                        self.messages.put(json.loads(line))
                    except ValueError:
                        continue
            finally:
                self.messages.put(None)
        threading.Thread(target=reader, daemon=True).start()
        try:
            self.call('initialize', dict(clientInfo=dict(name='aieyes', title='Aieyes', version=CLIENT_VERSION), capabilities=dict(experimentalApi=True)))
            self.send(dict(method='initialized'))
        except Exception:
            self.close()
            raise

    def send(self, value):
        self.child.stdin.write(json.dumps(value, separators=(',', ':')) + '\n')
        self.child.stdin.flush()

    def receive(self, timeout=30):
        if self.notifications:
            return self.notifications.pop(0)
        return self.wire(timeout)

    def wire(self, timeout):
        end = time.monotonic() + max(timeout, 0)
        while True:
            if self.query_guard: check_query_epoch(*self.query_guard)
            remaining = end - time.monotonic()
            if remaining <= 0: raise TimeoutError('Codex 响应超时')
            try: value = self.messages.get(timeout=min(remaining, .1))
            except queue.Empty: continue
            if value is None: raise ValueError('Codex 连接已断开')
            return value

    def call(self, method, params, refresh=None):
        self.next += 1
        request = self.next
        self.send(dict(id=request, method=method, params=params))
        deadline = time.monotonic() + 30
        while True:
            v = self.wire(deadline - time.monotonic())
            if 'method' in v:
                if 'id' in v:
                    result = refresh(v.get('params') or {}) if refresh and v['method'] == 'account/chatgptAuthTokens/refresh' else None
                    self.send(dict(id=v['id'], result=result) if result else dict(id=v['id'], error=dict(code=-32000, message='Credential refresh deferred by host')))
                elif len(self.notifications) < 64:
                    self.notifications.append(v)
                continue
            if v.get('id') != request:
                continue
            if 'error' in v:
                text = str(v['error'].get('message', '')).lower()
                code = v['error'].get('code', -32000)
                kind = '认证已失效' if any(s in text for s in ('401', 'unauthorized', 'refresh token', 'not authenticated', 'not logged in')) else ('接口不兼容' if code in (-32601, -32602) or 'experimental' in text else '请求失败')
                raise ValueError('Codex %s：%s（%s）' % (method, kind, code))
            return v.get('result')

    def login(self, auth):
        self.call('account/login/start', external(auth))
        response = self.call('account/read', dict(refreshToken=False))
        a, ident = response.get('account') or {}, identity(auth)
        if a.get('type') != 'chatgpt':
            raise ValueError('查询进程未使用 ChatGPT 登录')
        workspace = (response.get('workspaceRouting') or {}).get('chatgptAccountId')
        if workspace and workspace != ident['workspace'] or a.get('email') and ident['email'] and a['email'].lower() != ident['email'].lower():
            raise ValueError('查询用户或工作区与档案不一致')
        return response

    def close(self):
        if self.child.poll() is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(self.child.pid, signal.SIGKILL)
        self.child.wait(timeout=5)
        self.child.stdin.close()
        self.child.stdout.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


def recover(root):
    journal = root / '.aieyes/state/refresh.json'
    if not journal.exists():
        return
    record = read(journal)
    p = profile(root, record['profileId'])
    auth = read(layout(root, p['id'], 'managed') / 'auth.json')
    if identity(auth)['key'] != p['identity']['key']:
        raise ValueError('续期恢复身份冲突，请重新登录')
    target = root / 'auth.json' if record['current'] else profile_path(root, p['id']) / 'auth.json'
    original = read(target)
    if revision(original) not in (record['revision'], revision(auth)):
        raise ValueError('凭据在续期期间被外部修改；已保留两份结果，请重新登录解除冲突')
    if record['current'] and running(root):
        raise ValueError('续期待恢复，请先关闭此位置的 Codex')
    atomic(target, auth)
    save_profile(root, p['id'], p['name'], auth)
    journal.unlink()


def renew(loc, root, p):
    recover(root)
    is_current = active(root) == p['identity']['key']
    if is_current and running(root):
        raise ValueError('当前账户由运行中的 Codex 续期；暂时显示缓存额度')
    auth = current_auth(root, p)
    managed = layout(root, p['id'], 'managed')
    atomic(managed / 'auth.json', auth)
    atomic(root / '.aieyes/state/refresh.json', dict(profileId=p['id'], current=is_current, revision=revision(auth)))
    try:
        with Rpc(loc, managed, True) as rpc:
            rpc.call('account/read', dict(refreshToken=True))
    finally:
        recover(root)
    return current_auth(root, p)


def quota(loc, root, profile_id):
    def observation():
        key = active(root) if api_helpers()['direct_selected'](root)['kind'] == 'account' else None
        return dict(identityKey=key or '', stamp=int(time.time()))
    with Lock(root): epoch, before = query_epoch(root), observation()
    result = quota_read(loc, root, profile_id)
    with Lock(root):
        check_query_epoch(root, epoch)
        after = observation()
        if before['identityKey'] != after['identityKey']: raise ValueError('日常账户已改变，已丢弃旧查询结果')
        result['_aieyesIdentityObservations'] = [before,after]
    return result


def quota_read(loc, root, profile_id):
    with Lock(root):
        require_file(root)
        recover(root)
        p = profile(root, profile_id)
        active_before = active(root)
        auth = current_auth(root, p)
        query = layout(root, profile_id, 'query')
        epoch = query_epoch(root)
    def attempt(auth):
        check_query_epoch(root, epoch)
        with Rpc(loc, query) as rpc:
            rpc.query_guard = (root, epoch)
            rpc.login(auth)
            def refresh(params):
                if params.get('previousAccountId') not in (None, p['identity']['workspace']):
                    raise ValueError('刷新请求工作区不一致')
                latest = current_auth(root, p)
                if latest['tokens']['access_token'] == auth['tokens']['access_token']:
                    return None
                value = external(latest)
                value.pop('type')
                return value
            result = rpc.call('account/rateLimits/read', None, refresh)
            check_query_epoch(root, epoch)
            if active(root) != active_before:
                raise ValueError('日常账户已改变，已丢弃旧查询结果')
            end = subscription_expires_at(current_auth(root, p))
            if end is not None and isinstance(result, dict): result['subscriptionExpiresAt'] = end
            return result
    try:
        with query_lock(query): return attempt(auth)
    except ValueError as error:
        check_query_epoch(root, epoch)
        latest = current_auth(root, p)
        if revision(latest) != revision(auth):
            with query_lock(query): return attempt(latest)
        if active_before == p['identity']['key'] and running(root):
            raise
        if not any(s in str(error) for s in ('认证已失效', '接口不兼容')):
            raise
        with Lock(root, name='凭据续期'):
            check_query_epoch(root, epoch)
            fresh = renew(loc, root, p)
        try:
            with query_lock(query): return attempt(fresh)
        except ValueError as second:
            with Lock(root):
                check_query_epoch(root, epoch)
                if '接口不兼容' not in str(second):
                    raise
                if active(root) == p['identity']['key'] and running(root):
                    raise ValueError('当前账户暂时显示缓存额度') from None
                managed = layout(root, profile_id, 'managed')
                atomic(managed / 'auth.json', fresh)
                atomic(root / '.aieyes/state/refresh.json', dict(profileId=p['id'], current=active(root) == p['identity']['key'], revision=revision(fresh)))
                try:
                    with Rpc(loc, managed, True) as rpc:
                        return rpc.call('account/rateLimits/read', None)
                finally:
                    recover(root)


def operation(root, op):
    return root / '.aieyes/state' / (identifier(op) + '.json')


def login_worker(loc, root, op, name, replacement=None, before=None):
    profile_id = uuid.uuid4().hex
    managed = layout(root, profile_id, 'managed')
    cancelled = root / '.aieyes/state' / (op + '.cancel')
    try:
        with Rpc(loc, managed, True) as rpc:
            auth = rpc.call('account/login/start', dict(type='chatgptDeviceCode'))
            url = auth.get('verificationUrl') or ''
            from urllib.parse import urlparse
            parsed = urlparse(url)
            if parsed.scheme != 'https' or parsed.hostname not in ('auth.openai.com', 'chatgpt.com', 'auth0.openai.com'):
                raise ValueError('CLI 未提供受支持的设备码登录地址，请升级 CLI 或在远端手动登录后接入')
            atomic(operation(root, op), dict(operationId=op, status='awaitingAuthorization', authUrl=url, userCode=auth.get('userCode'), startedAt=int(time.time())))
            deadline = time.monotonic() + 600
            while True:
                if cancelled.exists():
                    rpc.call('account/login/cancel', dict(loginId=auth['loginId']))
                    raise ValueError('登录已取消')
                if time.monotonic() >= deadline:
                    raise ValueError('登录等待超时，请重试')
                try:
                    v = rpc.receive(.25)
                except TimeoutError:
                    continue
                if v.get('method') == 'account/login/completed' and v.get('params', {}).get('loginId') == auth['loginId']:
                    if not v['params'].get('success'):
                        raise ValueError('登录未成功，请重试')
                    break
            response = rpc.call('account/read', dict(refreshToken=False))
            if (response.get('account') or {}).get('type') != 'chatgpt':
                raise ValueError('需要 ChatGPT 登录')
        credential = read(managed / 'auth.json')
        ident = identity(credential)
        policy(root, credential)
        with Rpc(loc, layout(root, profile_id, 'query')) as rpc:
            rpc.login(credential)
            rpc.call('account/rateLimits/read', None)
        if replacement:
            if replacement['identity']['key'] != ident['key']:
                raise ValueError('重新登录必须使用原用户与工作区')
            if snapshot(root) != before:
                raise ValueError('授权期间凭据已改变，原凭据已保留，请重试')
            if active(root) == ident['key']:
                if running(root):
                    raise ValueError('请关闭日常 Codex 后重新授权')
            original = current_auth(root, replacement)
            atomic(layout(root, replacement['id'], 'managed') / 'auth.json', credential)
            atomic(root / '.aieyes/state/refresh.json', dict(profileId=replacement['id'], current=active(root)==ident['key'], revision=revision(original)))
            recover(root)
            p = save_profile(root, replacement['id'], name, credential)
        else:
            if any(p['identity']['key'] == ident['key'] for p in profiles(root)):
                raise ValueError('此用户与工作区已有档案，请使用重新登录')
            p = save_profile(root, profile_id, name, credential)
        state = dict(operationId=op, status='succeeded', result=dict(profile=p), finishedAt=int(time.time()))
    except Exception as error:
        state = dict(operationId=op, status='cancelled' if cancelled.exists() else 'failed', error=public_error(error), finishedAt=int(time.time()))
    import shutil
    shutil.rmtree(safe(root / '.aieyes/codex' / profile_id), ignore_errors=True)
    atomic(operation(root, op), state)


def public_error(error):
    return str(error) if isinstance(error, (ValueError, TimeoutError)) else '账户操作失败，请检查权限、CLI 与连接；凭据内容未写入诊断'


def snapshot(root):
    try:
        auth = revision(read(root / 'auth.json'))
    except FileNotFoundError:
        auth = None
    return dict(auth=auth, config=revision(config(root)), profiles=[dict(id=p['id'], auth=revision(read(profile_path(root, p['id']) / 'auth.json'))) for p in profiles(root)])


def call(request):
    if request.get('version') != VERSION:
        raise ValueError('账户助手版本不兼容')
    loc, method, params = request['location'], request['method'], request.get('params') or {}
    root = safe(pathlib.Path(os.path.expanduser(loc['path'])))
    if not root.is_dir():
        raise ValueError('Codex 目录不存在')
    root = root.resolve()
    if method == 'status':
        stored = active(root)
        selected = api_helpers()['direct_selected'](root)
        active_key = stored if selected['kind'] == 'account' else None
        rows = []
        for p in profiles(root):
            try:
                available = identity(current_auth(root, p))['key'] == p['identity']['key']
            except (OSError, ValueError, KeyError):
                available = False
            rows.append(dict(id=p['id'], identityKey=p['identity']['key'], credential=available))
        return dict(storageMode=mode(root), observedAt=int(time.time()), currentIdentity=active_key, currentCredential=active_key is not None, storedIdentity=stored, storedCredential=stored is not None, selected=selected, profiles=rows)
    if method in ('inspect', 'list', 'profiles.list'):
        stored = active(root)
        selected = api_helpers()['direct_selected'](root)
        current = stored if selected['kind'] == 'account' else None
        rows = profiles(root)
        for p in rows:
            p['current'] = current == p['identity']['key']
        if method == 'profiles.list':
            return dict(protocolVersion=1, path=str(root), observedAt=int(time.time()), storageMode=mode(root), currentIdentity=current, storedIdentity=stored, selected=selected, profiles=rows)
        return dict(protocolVersion=1, path=str(root), storageMode=mode(root), currentIdentity=current, storedIdentity=stored, selected=selected, profiles=rows, processes=running(root), **probe_cli(loc, root, dict(os.environ, CODEX_HOME=str(root))))
    if method == 'model.list':
        with Lock(root):
            require_file(root)
            recover(root)
            p = profile(root, params['profileId'])
            auth = current_auth(root, p)
            query = layout(root, p['id'], 'query')
            epoch = query_epoch(root)
        with query_lock(query), Rpc(loc, query) as rpc:
            rpc.query_guard = (root, epoch)
            check_query_epoch(root, epoch)
            info = rpc.login(auth)
            info['models'] = rpc.call('model/list', dict(includeHidden=False))
            check_query_epoch(root, epoch)
            return info
    if method == 'quota':
        return quota(loc, root, params['profileId'])
    if method == 'login.status':
        op = identifier(params['operationId'])
        state = read(operation(root, op))
        if state['status'] in ('running', 'awaitingAuthorization'):
            try:
                with Lock(root):
                    state = dict(operationId=op, status='failed', error='登录进程已退出，请重新登录')
                    atomic(operation(root, op), state)
            except ValueError:
                pass
        return state
    if method == 'login.cancel':
        op = identifier(params['operationId'])
        read(operation(root, op))
        atomic(root / '.aieyes/state' / (op + '.cancel'), True)
        return dict(cancelRequested=True)
    if method == 'home.identity':
        return read(root / '.aieyes/state/home.json')
    with Lock(root, wait=method in ('switch.prepare', 'switch.commit'), name='账户切换' if method.startswith('switch.') else '账户登录或凭据保存'):
        if method == 'enable':
            require_file(root)
            marker = root / '.aieyes/state/home.json'
            if not marker.exists():
                atomic(marker, dict(homeId=uuid.uuid4().hex, version=1))
            return read(marker)
        replacement = None
        if method == 'login.start' and params.get('profileId'):
            require_file(root)
            replacement = profile(root, params['profileId'])
            if active(root) == replacement['identity']['key'] and running(root):
                raise ValueError('请先关闭日常 Codex，再重新登录')
            journal = root / '.aieyes/state/refresh.json'
            if journal.exists() and read(journal)['profileId'] != replacement['id']:
                raise ValueError('请先重新登录发生续期冲突的账户')
        else:
            recover(root)
        if method == 'login.start':
            require_file(root)
            before = snapshot(root)
            name = (params.get('name') or '').strip()
            if len(name) > 100:
                raise ValueError('账户名称不能超过 100 字')
            op = uuid.uuid4().hex
            atomic(operation(root, op), dict(operationId=op, status='running', startedAt=int(time.time())))
            pid = os.fork()
            if pid == 0:
                os.setsid()
                fd = os.open(os.devnull, os.O_RDWR)
                for target in (0, 1, 2):
                    os.dup2(fd, target)
                if fd > 2:
                    os.close(fd)
                try:
                    login_worker(loc, root, op, name, replacement, before)
                finally:
                    os._exit(0)
            return dict(operationId=op, status='running')
        if method == 'adopt':
            require_file(root)
            auth = read(root / 'auth.json')
            ident = identity(auth)
            old = next((p for p in profiles(root) if p['identity']['key'] == ident['key']), None)
            if old:
                return dict(profile=old)
            with Rpc(loc, layout(root, 'verify', 'query')) as rpc:
                rpc.login(auth)
                policy(root, auth)
                rpc.call('account/rateLimits/read', None)
            if revision(read(root / 'auth.json')) != revision(auth):
                raise ValueError('登录状态已改变，请重新读取')
            return dict(profile=save_profile(root, uuid.uuid4().hex, params.get('name') or '', auth))
        if method == 'switch.prepare':
            require_file(root)
            target = dict(params.get('target') or dict(kind='account', profileId=params.get('profileId')))
            if target['kind'] == 'account':
                p = profile(root, target['profileId'])
                policy(root, current_auth(root, p))
                target['name'] = p['name']
            target = api_helpers()['direct_prepare'](root, target)
            op = uuid.uuid4().hex
            preserved = []
            value = dict(operationId=op, status='prepared', profileId=target.get('profileId'), target=target, revision=revision(snapshot(root)), processes=switch_running(preserved=preserved, home=root), preservedProcesses=preserved, expiresAt=int(time.time())+120)
            atomic(operation(root, op), value)
            return value
        if method == 'switch.commit':
            require_file(root)
            op = identifier(params['operationId']); record = read(operation(root, op))
            if record['status'] == 'succeeded': return record
            target = record.get('target')
            if not target: raise ValueError('切换检查版本已更新，请重新检查')
            def auth_revision():
                return revision(read(root/'auth.json')) if (root/'auth.json').exists() else None
            if record['status'] == 'committing':
                if auth_revision() == record.get('targetRevision') and api_helpers()['revision'](root) == record.get('targetConfigRevision'):
                    record.update(status='succeeded', switchedAt=int(time.time())); atomic(operation(root, op), record); return record
                raise ValueError('上次切换未完成，请重新检查当前登录方式')
            if record['status'] != 'prepared' or record['expiresAt'] < time.time(): raise ValueError('切换检查已过期，请重新检查')
            if record['revision'] != revision(snapshot(root)): raise ValueError('凭据或配置已更新，请重新检查后切换')
            validated = api_helpers()['direct_prepare'](root, target)
            if validated['configRevision'] != target['configRevision']: raise ValueError('Codex 配置已变化，请重新检查')
            atomic(root / '.aieyes/state/query-epoch.json', uuid.uuid4().hex)
            auth = None
            if target['kind'] == 'account':
                p = profile(root, target['profileId']); auth = current_auth(root, p); policy(root, auth)
                with Rpc(loc, layout(root, p['id'], 'switch-query')) as rpc:
                    rpc.login(auth); rpc.call('account/rateLimits/read', None)
            if record['revision'] != revision(snapshot(root)): raise ValueError('验证期间凭据已改变，请重新检查后切换')
            if record['processes'] and not params.get('closeProcesses'): raise ValueError('Codex / ChatGPT 正在运行，尚未授权关闭')
            if params.get('closeProcesses'): close_processes(root, record['processes'])
            if switch_running(home=root): raise ValueError('Codex / ChatGPT 已重新启动，尚未切换')
            if record['revision'] != revision(snapshot(root)): raise ValueError('关闭进程期间凭据或配置已更新，请重新检查')
            old = read(root/'auth.json') if (root/'auth.json').exists() else None
            if old:
                try: ident = identity(old)
                except ValueError: ident = None
                if ident:
                    prior = next((p for p in profiles(root) if p['identity']['key'] == ident['key']), None)
                    save_profile(root, prior['id'] if prior else uuid.uuid4().hex, prior['name'] if prior else '之前的 ChatGPT', old)
            before = config(root)
            if params.get('captureQuotaBoundary') and old:
                try:
                    with Rpc(loc, layout(root, 'switch-boundary', 'query')) as rpc:
                        rpc.login(old)
                        record['previousQuota'] = rpc.call('account/rateLimits/read', None)
                        record['previousQuotaAt'] = int(time.time())
                except Exception:
                    pass  # An unavailable final observation must not prevent switching.
            record.update(switchStartedAt=int(time.time()), previousIdentity=active(root), currentIdentity=identity(auth)['key'] if auth else None)
            record.update(status='committing', targetRevision=revision(auth or old) if auth or old else None)
            atomic(operation(root, op), record)
            written = api_helpers()['direct_select'](root, target)
            record['targetConfigRevision'] = written
            try:
                atomic(operation(root, op), record)
                if params.get('closeProcesses'): close_processes(root, record['processes'])
                if switch_running(home=root): raise ValueError('仍有 Codex / ChatGPT 进程，尚未授权关闭')
                if (read(root/'auth.json') if (root/'auth.json').exists() else None) != old: raise ValueError('外部凭据已变化，尚未切换')
                if auth is not None: atomic(root/'auth.json', auth)
                if auth_revision() != record['targetRevision']: raise ValueError('切换后凭据被其他程序修改，请重新检查')
            except Exception:
                api_helpers()['direct_restore'](root, before, written)
                record['status'] = 'failed'; atomic(operation(root, op), record)
                raise
            record.update(status='succeeded', switchedAt=int(time.time()), message='登录方式已切换，请按需重新打开 Codex 或 ChatGPT 并恢复会话')
            atomic(operation(root, op), record)
            return record
        if method == 'profiles.remove':
            import shutil
            p = profile(root, params['profileId'])
            if active(root) == p['identity']['key']:
                raise ValueError('不能移除日常使用中的账户，请先切换')
            shutil.rmtree(safe(profile_path(root, p['id'])))
            runtime = safe(root / '.aieyes/codex' / p['id'])
            if runtime.exists():
                shutil.rmtree(runtime)
            return dict(removed=True)
        raise ValueError('未知账户操作')



@contextlib.contextmanager
def with_credentials(loc, profile_id):
    root = safe(pathlib.Path(os.path.expanduser(loc['path']))).resolve()
    with Lock(root):
        require_file(root)
        recover(root)
        p = profile(root, profile_id)
        is_current = active(root) == p['identity']['key']
        if is_current and running(root):
            raise ValueError('日常 Codex 正在使用此账户，已跳过唤醒')
        auth = current_auth(root, p)
        managed = layout(root, profile_id, 'managed')
        atomic(managed / 'auth.json', auth)
        atomic(root / '.aieyes/state/refresh.json', dict(profileId=profile_id, current=is_current, revision=revision(auth)))
        try:
            yield managed
        finally:
            recover(root)


def wakeup(loc, profile_id, manifest, cwd):
    """Use access-token auth while the daily CLI keeps refresh-token authority."""
    root = safe(pathlib.Path(os.path.expanduser(loc['path']))).resolve()
    # Tasks on one home start together and hold this lease for a whole model turn.
    with Lock(root, patience=25):
        require_file(root)
        recover(root)
        p = profile(root, profile_id)
        auth = current_auth(root, p)
        try:
            token_claims = json.loads(base64.urlsafe_b64decode(auth['tokens']['access_token'].split('.')[1] + '==='))
        except (KeyError, IndexError, ValueError):
            token_claims = {}
        if token_claims.get('exp', time.time() + 3600) <= time.time() + 30 and (active(root) != p['identity']['key'] or not running(root)):
            auth = renew(loc, root, p)
        initial_identity = identity(auth)
        access = auth['tokens']['access_token']
        def refresh(params):
            nonlocal access
            if params.get('previousAccountId', initial_identity['workspace']) != initial_identity['workspace']:
                raise ValueError('刷新请求工作区不一致')
            latest = current_auth(root, p)
            if identity(latest)['key'] != initial_identity['key']:
                raise ValueError('账户已改变，已停止唤醒')
            if latest['tokens']['access_token'] == access:
                return None
            access = latest['tokens']['access_token']
            value = external(latest)
            return {k: value[k] for k in ('accessToken', 'chatgptAccountId', 'chatgptPlanType')}
        deadline = time.monotonic() + 120
        with Rpc(loc, layout(root, profile_id, 'wake')) as rpc:
            rpc.login(auth)
            thread = rpc.call('thread/start', dict(model=manifest['model'], modelProvider='openai', cwd=str(cwd), approvalPolicy='never', sandbox='read-only', ephemeral=True, baseInstructions='Reply briefly. Do not use tools.', config={'features.shell_tool':False}), refresh)['thread']['id']
            params = dict(threadId=thread, input=[dict(type='text', text=manifest['args'][-1])])
            if manifest.get('effort'):
                params['effort'] = manifest['effort']
            turn = rpc.call('turn/start', params, refresh)['turn']['id']
            while time.monotonic() < deadline:
                event = rpc.receive(deadline - time.monotonic())
                if 'id' in event:
                    result = refresh(event.get('params') or {}) if event.get('method') == 'account/chatgptAuthTokens/refresh' else None
                    rpc.send(dict(id=event['id'], result=result) if result else dict(id=event['id'], error=dict(code=-32000, message='Wakeup does not authorize tools or credential rotation')))
                params = event.get('params') or {}
                if event.get('method') == 'turn/completed' and params.get('threadId') == thread and (params.get('turn') or {}).get('id') == turn:
                    if params['turn'].get('status') != 'completed':
                        raise ValueError('Codex 模型调用未完成；请检查认证、模型及网络')
                    return
            raise TimeoutError('Codex 唤醒超时')

if __name__ == '__main__':
    try:
        output = dict(version=VERSION, result=call(json.loads(sys.argv[1])))
    except Exception as error:
        output = dict(version=VERSION, error=public_error(error))
    print(json.dumps(output, separators=(',', ':'), ensure_ascii=False))
