import codecs
import contextlib
import hashlib
import json
import os
import re
import sys

_FAST_LINE_LIMIT = 2 * 1024 * 1024
_MAX_RAW_UNTERMINATED = 16 * 1024 * 1024
_HARD_LINE_LIMIT = 512 * 1024 * 1024
_MAX_PRUNED_BYTES = 1024 * 1024
_MAX_KEPT_STRING = 16 * 1024
_MAX_KEY_BYTES = 512
_MAX_DEPTH = 128
_MAX_SKIP_DEPTH = 4096
_MAX_KEPT_ARRAY = 4096

_WS_RE = re.compile(r'[ \t\r\n]*')
_STR_SPECIAL_RE = re.compile(r'["\\\x00-\x1f]')
_HEX4_RE = re.compile(r'[0-9a-fA-F]{4}')
_NORMALIZED_ROOT = frozenset((
    'id', 'sessionId', 'timestamp', 'timestampMs', 'time', 'model', 'tokens',
    'billing', 'intervalStart', 'intervalEvidence', 'requestTiming',
    'inheritance', 'nativeCredits', 'clineTaskUsageVersion',
))


class _PruneErr(Exception):
    def __init__(self, kind):
        self.kind = kind


def _history_action(provider, path, key):
    if provider == 'qoder-model':
        if path == (): return 'filter' if key == 'data' else 'keep' if key in ('type', 'ts') else 'skip'
        if path == ('data',): return 'filter' if key == 'hook_input' else 'keep' if key == 'hook_event_name' else 'skip'
        if path == ('data', 'hook_input'): return 'keep' if key in ('hook_event_name', 'session_id', 'model') else 'skip'
        return 'skip'
    if provider == 'codex':
        if path == ():
            return 'filter' if key == 'payload' else 'keep' if key in ('type', 'timestamp') else 'skip'
        if path == ('payload',):
            if key in ('item', 'info'): return 'filter'
            if key in ('type', 'turn_id', 'id', 'session_id', 'timestamp', 'model_provider',
                       'originator', 'creator_user_id', 'creator_account_id', 'creator_identity_key',
                       'history_base', 'model', 'role', 'started_at_ms', 'content_token_count', 'time_to_first_token_ms', 'completed_at_ms', 'rate_limits'):
                return 'keep'
            return 'skip'
        if path == ('payload', 'item'): return 'keep' if key == 'type' else 'skip'
        if path == ('payload', 'info'): return 'keep' if key in ('total_token_usage', 'last_token_usage') else 'skip'
        return 'skip'
    if provider in ('claude', 'qoder', 'qoder-cn'):
        if path == ():
            if key == 'message': return 'filter'
            if provider in ('qoder', 'qoder-cn') and key == 'businessIdentity': return 'filter'
            if provider in ('qoder', 'qoder-cn') and key == 'businessModelKey': return 'keep'
            if key in ('type', 'isApiErrorMessage', 'isSidechain', 'modelSource', 'uuid', 'parentUuid', 'requestId', 'requestRef') or key in _NORMALIZED_ROOT:
                return 'keep'
            return 'skip'
        if path == ('message',): return 'keep' if key in ('id', 'model', 'usage') else 'skip'
        if provider in ('qoder', 'qoder-cn') and path == ('businessIdentity',):
            return 'keep' if key == 'model_key' else 'skip'
        return 'skip'
    if provider in ('pi', 'omp'):
        if path == ():
            if key == 'message': return 'filter'
            if key in ('type', 'parentId', 'usage', 'provider', 'stopReason') or key in _NORMALIZED_ROOT:
                return 'keep'
            return 'skip'
        if path == ('message',): return 'keep' if key in ('role', 'model', 'provider', 'timestamp', 'stopReason', 'usage') else 'skip'
        return 'skip'
    if provider == 'kimi':
        if path == ():
            if key == 'message': return 'filter'
            if key in ('type', 'turnId', 'agentId', 'modelAlias', 'provider', 'usage') or key in _NORMALIZED_ROOT:
                return 'keep'
            return 'skip'
        if path == ('message',): return 'filter' if key == 'payload' else 'keep' if key == 'type' else 'skip'
        if path == ('message', 'payload'): return 'keep' if key in ('message_id', 'token_usage') else 'skip'
        return 'skip'
    if provider in ('codebuddy','workbuddy'):
        if path == ():
            if key == 'providerData': return 'filter'
            if key in ('type', 'role', 'status') or key in _NORMALIZED_ROOT: return 'keep'
            return 'skip'
        if path == ('providerData',):
            if key in ('model', 'requestModelId', 'messageId', 'conversationRequestId', 'requestId',
                       'rawUsage', 'usage', 'credit', 'source', 'stageId'):
                return 'keep'
            return 'skip'
        return 'skip'
    if provider == 'copilot':
        if path == ():
            if key == 'data': return 'filter'
            if key == 'type' or key in _NORMALIZED_ROOT: return 'keep'
            return 'skip'
        if path == ('data',): return 'keep' if key in ('usage', 'modelMetrics') else 'skip'
        return 'skip'
    if provider == 'grok':
        if path == ():
            if key == 'params': return 'filter'
            if key == 'method' or key in _NORMALIZED_ROOT: return 'keep'
            return 'skip'
        if path == ('params',): return 'filter' if key == 'update' else 'keep' if key in ('sessionId', '_meta') else 'skip'
        if path == ('params', 'update'): return 'filter' if key == 'usage' else 'keep' if key in ('sessionUpdate', 'prompt_id') else 'skip'
        if path == ('params', 'update', 'usage'): return 'keep' if key == 'modelUsage' else 'skip'
        return 'skip'
    if provider == 'deepseek-harness':
        if path == ():
            if key == 'data': return 'filter'
            if key in ('type', 'version', 'seedLength', 'isSeeded', 'seq') or key in _NORMALIZED_ROOT: return 'keep'
            return 'skip'
        if path == ('data',): return 'filter' if key == 'message' else 'keep' if key in ('turn', 'step', 'usage') else 'skip'
        if path == ('data', 'message'): return 'keep' if key == 'source' else 'skip'
        return 'skip'
    return 'keep' if path == () and key in _NORMALIZED_ROOT else 'skip'


class _LineTextStream:
    def __init__(self, prefix, stream, hasher, cap):
        self.stream = stream
        self.hasher = hasher
        self.cap = cap
        self.bytes_read = len(prefix)
        self.saw_newline = prefix.endswith(b'\n')
        self.eof = False
        self.hit_limit = False
        self._dec = codecs.getincrementaldecoder('utf-8')(errors='strict')
        if hasher is not None:
            hasher.update(prefix)
        self.buf = ''
        self.pos = 0
        self._pending_prefix = prefix

    def _decode(self, chunk, final=False):
        try:
            text = self._dec.decode(chunk, final=final)
        except UnicodeDecodeError:
            raise _PruneErr('syntax') from None
        if text:
            self.buf = self.buf[self.pos:] + text
            self.pos = 0

    def ensure(self, n=1):
        if self._pending_prefix is not None:
            chunk = self._pending_prefix
            self._pending_prefix = None
            self._decode(chunk, final=self.saw_newline)
        while len(self.buf) - self.pos < n:
            if self.saw_newline or self.eof or self.hit_limit:
                return False
            remaining = self.cap - self.bytes_read
            if remaining <= 0:
                self.hit_limit = True
                return False
            chunk = self.stream.readline(min(65536, remaining))
            if not chunk:
                self.eof = True
                self._decode(b'', final=True)
                return len(self.buf) - self.pos >= n
            self.bytes_read += len(chunk)
            if self.hasher is not None:
                self.hasher.update(chunk)
            if chunk.endswith(b'\n'):
                self.saw_newline = True
            self._decode(chunk, final=self.saw_newline)
        return True

    def drain(self):
        while not self.saw_newline and not self.eof and not self.hit_limit:
            remaining = self.cap - self.bytes_read
            if remaining <= 0:
                self.hit_limit = True
                break
            chunk = self.stream.readline(min(65536, remaining))
            if not chunk:
                self.eof = True
                break
            self.bytes_read += len(chunk)
            if self.hasher is not None:
                self.hasher.update(chunk)
            if chunk.endswith(b'\n'):
                self.saw_newline = True


class _JsonPruner:
    def __init__(self, action_fn):
        self.action_fn = action_fn
        self.out = []
        self.out_bytes = 0
        self.path = []
        self.root_is_object = False

    def _emit(self, text):
        size = len(text.encode('utf-8'))
        if self.out_bytes + size > _MAX_PRUNED_BYTES:
            raise _PruneErr('meta')
        self.out.append(text)
        self.out_bytes += size

    def _skip_ws(self, s):
        while True:
            if s.pos < len(s.buf):
                m = _WS_RE.match(s.buf, s.pos)
                s.pos = m.end()
                if s.pos < len(s.buf):
                    return s.buf[s.pos]
            if not s.ensure(1):
                return None

    def _need(self, s, n=1):
        if not s.ensure(n):
            raise _PruneErr('limit' if s.hit_limit else 'eof')

    def _read_string(self, s, keep_limit=None, key_mode=False):
        self._need(s, 1)
        if s.buf[s.pos] != '"':
            raise _PruneErr('syntax')
        s.pos += 1
        key_parts = ['"'] if key_mode else None
        key_len = 1
        too_long = False
        kept = 0
        if keep_limit is not None:
            self._emit('"')
        while True:
            if s.pos >= len(s.buf):
                self._need(s, 1)
            m = _STR_SPECIAL_RE.search(s.buf, s.pos)
            end = len(s.buf) if m is None else m.start()
            if end > s.pos:
                seg = s.buf[s.pos:end]
                s.pos = end
                if key_mode:
                    if not too_long:
                        seg_bytes = len(seg.encode('utf-8'))
                        if key_len + seg_bytes <= _MAX_KEY_BYTES + 1:
                            key_parts.append(seg); key_len += seg_bytes
                        else:
                            too_long = True; key_parts = None
                elif keep_limit is not None and kept < keep_limit:
                    take = seg[:keep_limit - kept]
                    self._emit(take); kept += len(take)
            if m is None:
                continue
            ch = s.buf[s.pos]; s.pos += 1
            if ch == '"':
                if key_mode:
                    if too_long: return None
                    key_parts.append('"')
                    return ''.join(key_parts)
                if keep_limit is not None:
                    self._emit('"')
                return None
            if ch != '\\':
                raise _PruneErr('syntax')
            self._need(s, 1)
            esc = s.buf[s.pos]; s.pos += 1
            if esc in '"\\/bfnrt':
                unit = '\\' + esc
            elif esc == 'u':
                self._need(s, 4)
                hx = s.buf[s.pos:s.pos + 4]
                if not _HEX4_RE.fullmatch(hx): raise _PruneErr('syntax')
                s.pos += 4
                code = int(hx, 16)
                if 0xDC00 <= code <= 0xDFFF: raise _PruneErr('syntax')
                if 0xD800 <= code <= 0xDBFF:
                    self._need(s, 6)
                    if s.buf[s.pos:s.pos + 2] != '\\u': raise _PruneErr('syntax')
                    hx2 = s.buf[s.pos + 2:s.pos + 6]
                    if not _HEX4_RE.fullmatch(hx2): raise _PruneErr('syntax')
                    low = int(hx2, 16)
                    if not (0xDC00 <= low <= 0xDFFF): raise _PruneErr('syntax')
                    s.pos += 6
                    unit = '\\u' + hx + '\\u' + hx2
                else:
                    unit = '\\u' + hx
            else:
                raise _PruneErr('syntax')
            if key_mode:
                if not too_long:
                    if key_len + len(unit) <= _MAX_KEY_BYTES + 1:
                        key_parts.append(unit); key_len += len(unit)
                    else:
                        too_long = True; key_parts = None
            elif keep_limit is not None and kept + len(unit) <= keep_limit:
                self._emit(unit); kept += len(unit)

    def _read_number(self, s, emit):
        parts = [] if emit else None
        count = 0
        def add(ch):
            nonlocal count
            if emit:
                if count >= 128: raise _PruneErr('meta')
                parts.append(ch); count += 1
        self._need(s, 1)
        if s.buf[s.pos] == '-':
            add('-'); s.pos += 1
        self._need(s, 1)
        ch = s.buf[s.pos]
        if ch == '0':
            add('0'); s.pos += 1
        elif '1' <= ch <= '9':
            add(ch); s.pos += 1
            while s.ensure(1) and '0' <= s.buf[s.pos] <= '9':
                add(s.buf[s.pos]); s.pos += 1
        else:
            raise _PruneErr('syntax')
        if s.ensure(1) and s.buf[s.pos] == '.':
            add('.'); s.pos += 1
            self._need(s, 1)
            if not ('0' <= s.buf[s.pos] <= '9'): raise _PruneErr('syntax')
            while s.ensure(1) and '0' <= s.buf[s.pos] <= '9':
                add(s.buf[s.pos]); s.pos += 1
        if s.ensure(1) and s.buf[s.pos] in 'eE':
            add(s.buf[s.pos]); s.pos += 1
            if s.ensure(1) and s.buf[s.pos] in '+-':
                add(s.buf[s.pos]); s.pos += 1
            self._need(s, 1)
            if not ('0' <= s.buf[s.pos] <= '9'): raise _PruneErr('syntax')
            while s.ensure(1) and '0' <= s.buf[s.pos] <= '9':
                add(s.buf[s.pos]); s.pos += 1
        if s.ensure(1) and s.buf[s.pos] not in ' \t\r\n,}]':
            raise _PruneErr('syntax')
        if emit:
            self._emit(''.join(parts))

    def _read_literal(self, s, word, emit):
        self._need(s, len(word))
        if s.buf[s.pos:s.pos + len(word)] != word:
            raise _PruneErr('syntax')
        s.pos += len(word)
        if emit:
            self._emit(word)

    def _skip_value(self, s):
        stack = []
        while True:
            ch = self._skip_ws(s)
            if ch is None:
                raise _PruneErr('limit' if s.hit_limit else 'eof')
            if ch == '{':
                s.pos += 1
                if len(stack) >= _MAX_SKIP_DEPTH: raise _PruneErr('depth')
                stack.append(['{', True])
            elif ch == '[':
                s.pos += 1
                if len(stack) >= _MAX_SKIP_DEPTH: raise _PruneErr('depth')
                stack.append(['[', True])
            elif ch == '"': self._read_string(s, None)
            elif ch == '-' or '0' <= ch <= '9': self._read_number(s, False)
            elif ch == 't': self._read_literal(s, 'true', False)
            elif ch == 'f': self._read_literal(s, 'false', False)
            elif ch == 'n': self._read_literal(s, 'null', False)
            else: raise _PruneErr('syntax')
            while True:
                if not stack:
                    return
                top = stack[-1]
                closing = '}' if top[0] == '{' else ']'
                nxt = self._skip_ws(s)
                if nxt is None:
                    raise _PruneErr('limit' if s.hit_limit else 'eof')
                if nxt == closing:
                    s.pos += 1; stack.pop(); continue
                if not top[1]:
                    if nxt != ',': raise _PruneErr('syntax')
                    s.pos += 1
                    after = self._skip_ws(s)
                    if after is None: raise _PruneErr('limit' if s.hit_limit else 'eof')
                    if after == closing: raise _PruneErr('syntax')
                top[1] = False
                if top[0] == '{':
                    if self._skip_ws(s) != '"': raise _PruneErr('syntax')
                    self._read_string(s, None)
                    if self._skip_ws(s) != ':': raise _PruneErr('syntax')
                    s.pos += 1
                break

    def _parse_value(self, s, root_action):
        stack = []
        next_action = root_action
        next_pushed = False
        while True:
            ch = self._skip_ws(s)
            if ch is None:
                raise _PruneErr('limit' if s.hit_limit else 'eof')
            if ch == '{':
                s.pos += 1
                if len(stack) >= _MAX_DEPTH: raise _PruneErr('depth')
                self._emit('{')
                stack.append(['{', next_action, False, next_pushed, True])
            elif ch == '[':
                s.pos += 1
                if len(stack) >= _MAX_DEPTH: raise _PruneErr('depth')
                self._emit('[')
                stack.append(['[', next_action, 0, next_pushed, True])
            elif ch == '"':
                self._read_string(s, _MAX_KEPT_STRING)
                if next_pushed: self.path.pop()
            elif ch == '-' or '0' <= ch <= '9':
                self._read_number(s, True)
                if next_pushed: self.path.pop()
            elif ch == 't':
                self._read_literal(s, 'true', True)
                if next_pushed: self.path.pop()
            elif ch == 'f':
                self._read_literal(s, 'false', True)
                if next_pushed: self.path.pop()
            elif ch == 'n':
                self._read_literal(s, 'null', True)
                if next_pushed: self.path.pop()
            else:
                raise _PruneErr('syntax')
            while True:
                if not stack:
                    return
                top = stack[-1]
                if top[0] == '{':
                    nxt = self._skip_ws(s)
                    if nxt is None: raise _PruneErr('limit' if s.hit_limit else 'eof')
                    if nxt == '}':
                        s.pos += 1; self._emit('}')
                        stack.pop()
                        if top[3]: self.path.pop()
                        continue
                    if not top[4]:
                        if nxt != ',': raise _PruneErr('syntax')
                        s.pos += 1
                        after = self._skip_ws(s)
                        if after is None: raise _PruneErr('limit' if s.hit_limit else 'eof')
                        if after != '"': raise _PruneErr('syntax')
                    elif nxt != '"':
                        raise _PruneErr('syntax')
                    top[4] = False
                    raw_key = self._read_string(s, key_mode=True)
                    colon = self._skip_ws(s)
                    if colon is None: raise _PruneErr('limit' if s.hit_limit else 'eof')
                    if colon != ':': raise _PruneErr('syntax')
                    s.pos += 1
                    decoded = None
                    if top[1] == 'keep':
                        act = 'keep' if raw_key is not None else 'skip'
                    elif raw_key is not None:
                        try: decoded = json.loads(raw_key)
                        except ValueError: raise _PruneErr('syntax') from None
                        act = self.action_fn(tuple(self.path), decoded)
                    else:
                        act = 'skip'
                    if act == 'skip':
                        self._skip_value(s)
                        continue
                    if top[2]: self._emit(',')
                    top[2] = True
                    self._emit(raw_key); self._emit(':')
                    if act == 'filter' and decoded is not None:
                        self.path.append(decoded); next_pushed = True
                    else:
                        next_pushed = False
                    next_action = act
                    break
                else:
                    nxt = self._skip_ws(s)
                    if nxt is None: raise _PruneErr('limit' if s.hit_limit else 'eof')
                    if nxt == ']':
                        s.pos += 1; self._emit(']')
                        stack.pop()
                        if top[3]: self.path.pop()
                        continue
                    if not top[4]:
                        if nxt != ',': raise _PruneErr('syntax')
                        s.pos += 1
                        after = self._skip_ws(s)
                        if after is None: raise _PruneErr('limit' if s.hit_limit else 'eof')
                        if after == ']': raise _PruneErr('syntax')
                    top[4] = False
                    if top[2] >= _MAX_KEPT_ARRAY:
                        self._skip_value(s)
                        continue
                    if top[2] > 0: self._emit(',')
                    top[2] += 1
                    if top[1] == 'filter':
                        self.path.append('*'); next_pushed = True; next_action = 'filter'
                    else:
                        next_pushed = False; next_action = 'keep'
                    break

    def parse_line(self, s):
        first = self._skip_ws(s)
        if first is None:
            raise _PruneErr('limit' if s.hit_limit else 'eof')
        if first == '{':
            self.root_is_object = True
            self._parse_value(s, 'filter')
        else:
            self._skip_value(s)
        if self._skip_ws(s) is not None:
            raise _PruneErr('syntax')
        if s.hit_limit:
            raise _PruneErr('limit')


def _read_jsonl_line(stream, provider, max_remaining=None, hasher=None, strict_boundary=False,
                     fast_limit=_FAST_LINE_LIMIT, max_unterminated=_MAX_RAW_UNTERMINATED,
                     hard_limit=_HARD_LINE_LIMIT):
    cap = hard_limit if max_remaining is None else min(max_remaining, hard_limit)
    fast_take = min(fast_limit, cap)
    probe_take = fast_take + 1 if fast_take < cap else fast_take
    raw = stream.readline(probe_take)
    if not raw:
        return ('eof', 0, None)
    ended = raw.endswith(b'\n')
    if ended and len(raw) <= fast_limit:
        if hasher is not None:
            hasher.update(raw)
        try:
            return ('ok', len(raw), json.loads(raw))
        except (ValueError, UnicodeDecodeError):
            return ('invalid', len(raw), None)
    if not ended and len(raw) < probe_take:
        return ('incomplete', len(raw), None)
    if not ended and max_remaining is not None and len(raw) >= max_remaining and len(raw) <= fast_limit:
        return ('incomplete', len(raw), None)
    s = _LineTextStream(raw, stream, hasher, cap)
    pruner = _JsonPruner(lambda path, key: _history_action(provider, path, key))
    err = None
    try:
        pruner.parse_line(s)
    except _PruneErr as problem:
        err = problem.kind
    s.drain()
    consumed = s.bytes_read
    if s.hit_limit:
        if strict_boundary and max_remaining is not None and max_remaining < hard_limit and consumed >= max_remaining:
            return ('incomplete', consumed, None)
        if not strict_boundary and max_remaining is not None and consumed >= max_remaining and consumed < hard_limit:
            # Reached snapshot size boundary without newline: check if valid in-flight JSON object.
            if err in (None, 'eof', 'limit') and pruner.root_is_object and consumed <= max_unterminated:
                return ('incomplete', consumed, None)
            if err in (None, 'eof', 'limit') and pruner.root_is_object:
                return ('incomplete', consumed, None)
            if consumed > max_unterminated:
                return ('oversized', consumed, None)
            return ('incomplete', consumed, None)
        return ('oversized', consumed, None)
    if not s.saw_newline:
        valid_in_flight = err in (None, 'eof') and pruner.root_is_object
        if consumed > max_unterminated and not valid_in_flight:
            return ('oversized', consumed, None)
        return ('incomplete', consumed, None)
    if err is None:
        if not pruner.root_is_object:
            return ('ok', consumed, None)
        try:
            return ('ok', consumed, json.loads(''.join(pruner.out)))
        except ValueError:
            return ('invalid', consumed, None)
    if err in ('meta', 'limit'):
        return ('oversized', consumed, None)
    return ('invalid', consumed, None)


def trae_helper():
    if '_TRAE' not in globals():
        from pathlib import Path
        source = globals().get('TRAE_SCRIPT')
        if source is None: source = Path(__file__).with_name('trae_remote.py').read_text(encoding='utf-8')
        scope = {}; exec(compile(source, '<aieyes-trae>', 'exec'), scope); globals()['_TRAE'] = scope
    return globals()['_TRAE']


def _kimi_inherited_prefix_end(stream):
    """Only complete fork boundaries prove that the preceding usage was copied."""
    position, boundary = stream.tell(), 0
    try:
        stream.seek(0)
        while True:
            status, _, value = _read_jsonl_line(stream, 'kimi')
            if status in ('eof', 'incomplete'):
                return boundary
            if status == 'oversized':
                raise ValueError('Kimi 单条记录过大')
            if status == 'ok' and isinstance(value, dict) and value.get('type') == 'forked':
                boundary = stream.tell()
    finally:
        stream.seek(position)

def _harness():
    if '_HARNESS' not in globals():
        from pathlib import Path
        source=globals().get('HARNESS_SCRIPT')
        if source is None:source=Path(__file__).with_name('harness_remote.py').read_text(encoding='utf-8')
        scope={};exec(compile(source,'<aieyes-harness>','exec'),scope);globals()['_HARNESS']=scope
    return globals()['_HARNESS']

def _native_database():
    if '_NATIVE_DATABASE' not in globals():
        from pathlib import Path
        source=globals().get('NATIVE_DATABASE_SCRIPT')
        if source is None:source=Path(__file__).with_name('native_database_remote.py').read_text(encoding='utf-8')
        scope={};exec(compile(source,'<aieyes-native-database>','exec'),scope);globals()['_NATIVE_DATABASE']=scope
    return globals()['_NATIVE_DATABASE']

def _codebuddy_ide():
    if '_CODEBUDDY_IDE' not in globals():
        from pathlib import Path
        source=globals().get('CODEBUDDY_IDE_SCRIPT')
        if source is None:source=Path(__file__).with_name('codebuddy_ide_remote.py').read_text(encoding='utf-8')
        scope={};exec(compile(source,'<aieyes-codebuddy-ide>','exec'),scope);globals()['_CODEBUDDY_IDE']=scope
    return globals()['_CODEBUDDY_IDE']

def _tasks():
    if '_TASKS' not in globals():
        from pathlib import Path
        source=globals().get('TASK_SCRIPT')
        if source is None:source=Path(__file__).with_name('task_remote.py').read_text(encoding='utf-8')
        scope={};exec(compile(source,'<aieyes-tasks>','exec'),scope);globals()['_TASKS']=scope
    return globals()['_TASKS']

def _opencode_database(root, required=True):
    if os.path.isfile(root) and not root.endswith('.db'):return None
    path=root if os.path.isfile(root) else next((p for p in (os.path.join(root,'opencode.db'),os.path.join(root,'kilo.db')) if os.path.isfile(p)),os.path.join(root,'opencode.db'))
    if not os.path.isfile(path):
        if required:raise FileNotFoundError('OpenCode native history database not found')
        return None
    return path

def _zcode_database(root):
    candidates=[root] if os.path.isfile(root) else [os.path.join(root,'cli/db/db.sqlite'),os.path.join(root,'db/db.sqlite')]
    return next((p for p in candidates if p.endswith('.sqlite') and os.path.isfile(p)),None)

# Matches the narrow statistical protobuf projection in core/antigravity.rs.
def _agy_varint(data, pos):
    result = 0
    for shift in range(0, 70, 7):
        if pos >= len(data):
            raise ValueError("Antigravity metadata truncated")
        byte = data[pos]; pos += 1
        if shift == 63 and byte > 1:
            raise ValueError("Antigravity metadata integer overflow")
        result |= (byte & 127) << shift
        if byte < 128:
            return result, pos
    raise ValueError("Antigravity metadata integer invalid")

def _agy_fields(data):
    if len(data) > 32 * 1024 * 1024:
        raise ValueError("Antigravity metadata too large")
    pos = 0; result = {}
    while pos < len(data):
        key, pos = _agy_varint(data, pos)
        if key >> 3 == 0:
            raise ValueError("Antigravity metadata field invalid")
        wire = key & 7
        if wire == 0:
            value, pos = _agy_varint(data, pos)
        elif wire in (1, 2, 5):
            if wire == 2:
                size, pos = _agy_varint(data, pos)
            else:
                size = 8 if wire == 1 else 4
            if size > len(data) - pos:
                raise ValueError("Antigravity metadata truncated")
            value = data[pos:pos+size]; pos += size
        else:
            raise ValueError("Antigravity metadata wire type unsupported")
        result.setdefault(key >> 3, []).append(value)
    return result

def _agy_message(fields, number):
    return _agy_fields(fields.get(number, [b''])[0])

def _agy_stamp_ms(fields, number):
    value = _agy_message(fields, number)
    return value.get(1, [0])[0] * 1000 + value.get(2, [0])[0] // 1000000

def _agy_text(fields, number):
    value = fields.get(number, [b''])[0]
    return value.decode('utf-8') if isinstance(value, bytes) else ''


def _agy_database_detailed(path):
    events, issues = [], []
    for row in _agy_iter(path):
        if 'event' in row: events.append(row['event'])
        else: issues.append(row['issue'])
    return dict(events=events, issues=issues)

def _agy_unique_identity(names):
    if not names:
        return None
    longest = max(names, key=len)
    if all(longest.startswith(name) for name in names):
        return longest
    def base(name):
        prefix, _, effort = name.rpartition('-')
        if prefix and not prefix.endswith('/') and not name.startswith('antigravity-unknown-') and effort in ('none','low','medium','high','xhigh','max'):
            return prefix
        return name
    bases = {base(name) for name in names}
    return bases.pop() if len(bases)==1 else None

def _agy_iter(path):
    import pathlib
    import sqlite3
    uri = pathlib.Path(path).absolute().as_uri()
    db = sqlite3.connect(uri + '?mode=ro', uri=True, timeout=2)
    try:
        try:
            db.execute('BEGIN')
        except sqlite3.OperationalError:
            if not os.path.exists(str(path) + '-wal'):
                db.close()
                db = sqlite3.connect(uri + '?mode=ro&immutable=1', uri=True, timeout=2)
                db.execute('BEGIN')
            else:
                raise
        # Newer agy executor metadata supplies the complete (not 16-byte
        # truncated) model name. `executor_metadata.idx` is a 0-based turn
        # counter, not a `steps.idx`; join rows by execution UUID (`field 9`
        # == `gen_metadata` `field 4`), falling back to `idx` only for legacy
        # fixtures without execution UUIDs.
        exec_by_id = {}
        exec_by_index = {}
        ext_exec_ids = set()
        ext_exec_indices = set()
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executor_metadata'").fetchone():
            for index, raw in db.execute('SELECT idx,data FROM executor_metadata'):
                try:
                    envelope = _agy_fields(raw)
                    config = _agy_message(envelope, 10)
                    name = _agy_text(_agy_message(config, 1), 28)
                    execution_id = _agy_text(envelope, 9)
                except (ValueError, TypeError, IndexError, UnicodeDecodeError):
                    # An optional, incompatible executor envelope must not lose usage.
                    continue
                if not name:
                    continue
                if name.startswith('agy-ext-'):
                    if execution_id:
                        ext_exec_ids.add(execution_id)
                    else:
                        ext_exec_indices.add(index)
                    continue
                if execution_id:
                    exec_by_id[execution_id] = name
                else:
                    exec_by_index[index] = name
        models = {}
        identities = {}
        clocks = {}
        ext_steps = set()
        ext_numeric = set()
        for (raw,) in db.execute('SELECT data FROM gen_metadata'):
            row = _agy_fields(raw)
            chat = _agy_message(row, 1)
            try:
                usage = _agy_message(chat, 4)
                request = _agy_text(usage, 7) or _agy_text(usage, 11)
                if request:
                    clocks[request] = {name: _agy_stamp_ms(chat, field)
                        for name, field in [('ttftMs',11), ('streamMs',12)]
                        if field in chat and _agy_message(chat,field).get(2,[0])[0] < 1000000000}
            except (ValueError, TypeError, IndexError, UnicodeDecodeError):
                pass
            exec_id = _agy_text(row, 4)
            cfg_name = _agy_text(_agy_message(row, 3), 28)
            gnum = chat.get(3, [0])[0]
            if (cfg_name and cfg_name.startswith('agy-ext-')) or (exec_id and exec_id in ext_exec_ids):
                if isinstance(gnum, int) and gnum > 0:
                    ext_numeric.add(gnum)
                for index in row.get(2, []):
                    if isinstance(index, int):
                        ext_steps.add(index)
                    else:
                        pos = 0
                        while pos < len(index):
                            step, pos = _agy_varint(index, pos); ext_steps.add(step)
                continue
            alias = _agy_text(chat, 19) or cfg_name
            full = exec_by_id.get(exec_id)
            model = full if (full and (not alias or full.startswith(alias))) else alias
            if not model:
                continue
            if isinstance(gnum, int) and gnum > 0:
                identities.setdefault(gnum, set()).add(model)
            for index in row.get(2, []):
                if isinstance(index, int):
                    models[index] = model
                else:
                    pos = 0
                    while pos < len(index):
                        step, pos = _agy_varint(index, pos); models[step] = model
        if not exec_by_id and not ext_exec_ids:
            ext_steps.update(ext_exec_indices)
            for index, name in exec_by_index.items():
                if index not in models or name.startswith(models[index]):
                    models[index] = name
        session = db.execute('SELECT cascade_id FROM trajectory_meta LIMIT 1').fetchone()[0]
        if not session:
            raise ValueError('Antigravity 会话标识缺失')
        rows = 'SELECT idx,status,metadata FROM steps WHERE length(metadata)>0 ORDER BY idx'
        for index, _, raw in db.execute(rows):
            if index in ext_steps:
                continue
            try:
                numeric = _agy_message(_agy_fields(raw), 9).get(1, [0])[0]
                if numeric and index in models:
                    identities.setdefault(numeric, set()).add(models[index])
            except (ValueError, TypeError):
                pass
        for index, status, raw in db.execute(rows):
            if index in ext_steps:
                continue
            try:
                row = _agy_fields(raw)
                if 9 not in row:
                    continue
                usage = _agy_message(row, 9)
                numeric = usage.get(1, [0])[0]
                if index not in models and numeric in ext_numeric:
                    continue
                end = max(_agy_message(row, 8).get(1, [0])[0], _agy_message(row, 7).get(1, [0])[0])
                if status != 3 and end == 0:
                    continue
                tokens = {name: usage.get(field, [0])[0] for name, field in [('input', 2), ('output', 3), ('cacheRead', 5), ('cacheWrite', 4), ('reasoning', 9)]}
                if sum(tokens[k] for k in ('input', 'output', 'cacheRead', 'cacheWrite')) == 0:
                    continue
                start = _agy_message(row, 1).get(1, [0])[0]
                if start <= 0 or end < start or tokens['reasoning'] > tokens['output']:
                    raise ValueError('Antigravity 调用时间或 Token 口径无效')
                identity = _agy_unique_identity(identities.get(numeric, set()))
                step_model = models.get(index)
                if step_model:
                    model = identity if (identity and identity.startswith(step_model)) else step_model
                elif identity:
                    model = identity
                else:
                    model = 'antigravity-unknown-' + str(numeric)
                if model.startswith('antigravity-unknown-'):
                    yield {'issue': dict(step=index, code='unknownModel', message='模型身份未知；已保留 Token，暂不计价')}
                request = _agy_text(usage, 7) or _agy_text(usage, 11)
                identity = request or 'step:' + str(index)
                duration_ms = max(_agy_stamp_ms(row, 8), _agy_stamp_ms(row, 7)) - _agy_stamp_ms(row, 1)
                timing = dict(durationMs=duration_ms, evidence='antigravity-request-v1', requestId=f'{session}:{identity}') if duration_ms > 0 else None
                if timing and request in clocks:
                    timing.update(clocks[request])
                yield {'event': dict(id=identity, sessionId=session, timestamp=end, timestampMs=max(_agy_stamp_ms(row, 8), _agy_stamp_ms(row, 7)), intervalStart=start,
                                   intervalEvidence='antigravity-step-v1', requestTiming=timing, model=model, tokens=tokens,
                                   inheritance=dict(origin=f'request:{request}:{start}:{end}',inherited=False) if request else None)}
            except (ValueError, TypeError, IndexError, OverflowError) as error:
                yield {'issue': dict(step=index, code='invalidRecord', message=str(error))}
    finally:
        db.close()

def _codex_home(root):
    home = os.path.dirname(root) if os.path.isfile(root) else root
    parts = home.split(os.sep)
    for index in range(len(parts) - 1, -1, -1):
        if parts[index] in ('sessions', 'archived_sessions'):
            return os.sep.join(parts[:index]) or os.sep
    return home


class _CodexHistoryError(ValueError):
    MESSAGES = dict(parentNotFound='继承历史记录尚未找到',
                    identityMismatch='继承历史文件与所属会话标识不一致',
                    boundaryInvalid='继承历史字节边界超出文件或未落在完整记录上',
                    cycle='继承历史引用形成循环或超过层数限制',
                    ambiguousHistory='继承历史存在内容不一致的同标识记录',
                    invalidRecord='继承历史包含损坏记录',
                    invalidCounter='继承历史累计用量无效',
                    invalidCompressedHistory='继承历史压缩记录损坏或不完整',
                    decoderUnavailable='读取压缩继承历史需要远程 Node 支持 Zstandard',
                    resourceLimit='继承历史超过压缩读取大小限制',
                    readError='无法读取完整继承历史')

    def __init__(self, reason):
        self.reason = reason if reason in self.MESSAGES else 'readError'
        super().__init__(self.MESSAGES[self.reason])


class _CodexHistory:
    """Resolve immutable rollout IDs; conversation text never leaves this host."""
    def __init__(self, root):
        import sqlite3
        self.paths, self.cache = {}, {}
        home = _codex_home(root)
        folders = sorted(set([root, os.path.join(home, 'sessions'), os.path.join(home, 'archived_sessions')]), key=len)
        visited = []
        def walk(folder):
            for directory, children, names in os.walk(folder, followlinks=False):
                children[:] = sorted(name for name in children if name != '.aieyes' and not os.path.islink(os.path.join(directory, name)))
                for name in sorted(names):
                    path = os.path.join(directory, name)
                    if name.endswith(('.jsonl', '.jsonl.zst')) and not os.path.islink(path):
                        yield path
        for folder in folders:
            if any(os.path.commonpath([folder, earlier]) == earlier for earlier in visited):
                continue
            visited.append(folder)
            for path in ([folder] if os.path.isfile(folder) else walk(folder)):
                self._index(path)
        database = os.path.join(home, 'state_5.sqlite')
        if os.path.isfile(database):
            try:
                from pathlib import Path
                with contextlib.closing(sqlite3.connect(Path(database).as_uri() + '?mode=ro', uri=True)) as db:
                    for _, path in db.execute('SELECT id,rollout_path FROM threads'):
                        # The DB points at the selected thread revision, not necessarily the base.
                        self._index(path)
            except (OSError, sqlite3.Error):
                pass

    @staticmethod
    def _representation(path):
        plain = path[:-4] if path.endswith('.zst') else path
        return plain if os.path.isfile(plain) else plain + '.zst' if os.path.isfile(plain + '.zst') else None

    def _index(self, path):
        import re
        from datetime import datetime
        path = self._representation(path)
        if path is None:
            return
        uuid = r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
        match = re.fullmatch(r'rollout-(.{19})-(' + uuid + r')(?:_(' + uuid + r'))?\.jsonl(?:\.zst)?', os.path.basename(path))
        if match:
            try:
                datetime.strptime(match[1], '%Y-%m-%dT%H-%M-%S')
            except ValueError:
                match = None
        try:
            if match:
                identity, rollout = match[2], match[3] or match[2]
            else:
                if path.endswith('.zst'):
                    value = _harness()['codex_prefix'](path)
                    if value.get('reason'):
                        return
                    identity = value.get('thread')
                else:
                    with open(path, 'rb') as stream:
                        status, _, row = _read_jsonl_line(stream, 'codex')
                    if status != 'ok' or not isinstance(row, dict) or row.get('type') != 'session_meta':
                        return
                    payload = row.get('payload') or {}
                    if not isinstance(payload, dict):
                        return
                    identity = payload.get('id') or payload.get('session_id')
                if not isinstance(identity, str) or not identity:
                    return
                rollout = identity
            candidates = self.paths.setdefault(rollout, [])
            if not any(self._representation(c[0]) == path for c in candidates):
                candidates.append((path, identity, bool(match)))
        except (OSError, ValueError, TypeError):
            pass

    def resolve(self, base):
        thread, end = base.get('thread_id', ''), base.get('end_byte_offset')
        try:
            return self._resolve(thread, end, [])
        except (OSError, ValueError, TypeError, KeyError) as error:
            reason = error.reason if isinstance(error, _CodexHistoryError) else 'readError' if isinstance(error, OSError) else 'invalidRecord'
            return dict(parentThread=thread if isinstance(thread, str) else '',
                        endByteOffset=end if type(end) is int and end >= 0 else 0,
                        tokens=None, timestamp=None, proof='', issue=str(_CodexHistoryError(reason)), issueCode=reason)

    def _resolve(self, thread, end, ancestors):
        if not isinstance(thread, str) or not thread:
            raise _CodexHistoryError('identityMismatch')
        if thread in ancestors or len(ancestors) >= 64:
            raise _CodexHistoryError('cycle')
        if type(end) is not int or not 0 <= end <= 2**64 - 1:
            raise _CodexHistoryError('boundaryInvalid')
        if (thread, end) in self.cache:
            return self.cache[(thread, end)]
        candidates = self.paths.get(thread, [])
        canonical = any(c[2] for c in candidates)
        candidates = sorted(c for c in candidates if not canonical or c[2])
        result, error = None, None
        for candidate in candidates:
            try:
                value = self._read(candidate, thread, end, ancestors + [thread])
            except (OSError, ValueError, TypeError, KeyError) as problem:
                if error is None:
                    error = problem
                continue
            if result and result['proof'] != value['proof']:
                raise _CodexHistoryError('ambiguousHistory')
            result = value
        if result is None:
            raise error or _CodexHistoryError('parentNotFound')
        self.cache[(thread, end)] = result
        return result

    def _read(self, candidate, thread, end, ancestors):
        from datetime import datetime
        path, identity, _ = candidate
        path = self._representation(path)
        if path is None:
            raise _CodexHistoryError('parentNotFound')
        tokens, stamp, parent, originator = None, None, None, ''
        if path.endswith('.zst'):
            value = _harness()['codex_prefix'](path, end)
            if value.get('reason'):
                raise _CodexHistoryError(value['reason'])
            if end and value.get('thread') != identity:
                raise _CodexHistoryError('identityMismatch')
            tokens, stamp, parent, proof = (value.get(k) for k in ('tokens', 'timestamp', 'parent', 'proof'))
            originator = value.get('originator') or ''
        else:
            digest, offset = hashlib.sha256(), 0
            with open(path, 'rb') as stream:
                while offset < end:
                    status, consumed, row = _read_jsonl_line(stream, 'codex', max_remaining=end - offset, hasher=digest, strict_boundary=True)
                    if status in ('eof', 'incomplete'):
                        raise _CodexHistoryError('boundaryInvalid')
                    if status != 'ok':
                        raise _CodexHistoryError('invalidRecord')
                    first = offset == 0
                    offset += consumed
                    if not isinstance(row, dict) or not isinstance(row.get('payload') or {}, dict):
                        raise _CodexHistoryError('invalidRecord')
                    payload = row.get('payload') or {}
                    if first:
                        if row.get('type') != 'session_meta' or (payload.get('id') or payload.get('session_id')) != identity:
                            raise _CodexHistoryError('identityMismatch')
                        base = payload.get('history_base')
                        parent = base if isinstance(base, dict) else None
                        originator = payload.get('originator') if isinstance(payload.get('originator'), str) else ''
                    if row.get('type') == 'event_msg' and payload.get('type') == 'token_count':
                        if not isinstance(payload.get('info'), dict):
                            continue
                        usage = (payload.get('info') or {}).get('total_token_usage')
                        if not isinstance(usage, dict):
                            continue
                        values = [usage.get(key, 0) for key in ('input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'reasoning_output_tokens')]
                        if 'input_tokens' not in usage or any(type(v) is not int or not 0 <= v <= 2**64 - 1 for v in values) or values[0] < values[2] + values[3]:
                            raise _CodexHistoryError('invalidCounter')
                        tokens = dict(input=values[0]-values[2]-values[3], output=values[1], cacheRead=values[2], cacheWrite=values[3], reasoning=values[4])
                        stamp = row.get('timestamp')
            proof = digest.hexdigest()
        if isinstance(stamp, str):
            try:
                stamp = int(datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp())
            except (ValueError, OverflowError):
                stamp = None
        elif type(stamp) is not int or not -(2**63) <= stamp < 2**63:
            stamp = None
        if (tokens is None or not originator) and parent:
            try:
                inherited = self._resolve(parent.get('thread_id'), parent.get('end_byte_offset'), ancestors)
            except (OSError, ValueError, TypeError, KeyError):
                if tokens is None:
                    raise
                inherited = None
            if inherited:
                proof = hashlib.sha256((proof + inherited['proof']).encode()).hexdigest()
                if tokens is None:
                    tokens, stamp = inherited['tokens'], inherited['timestamp']
                originator = originator or inherited.get('originator', '')
        result = dict(parentThread=thread, endByteOffset=end,
                    tokens=tokens if tokens is not None else dict(input=0, output=0, cacheRead=0, cacheWrite=0, reasoning=0),
                    timestamp=stamp, proof=proof, issue='')
        if originator:
            result['originator'] = originator
        return result


def _usage_problem(value,provider):
    limit=2**64-1
    def counter(n):
        return type(n) is int and 0<=n<=limit
    def valid_counts(data,keys):
        return isinstance(data,dict) and all(counter(data.get(k)) for k in keys) and sum(data[k] for k in keys)<=limit
    if provider=='kimi' and value.get('type')=='usage.record':
        return not valid_counts(value.get('usage'),('inputOther','output','inputCacheRead','inputCacheCreation'))
    if provider in ('codebuddy','workbuddy') and value.get('type') in ('function_call','model-usage','message') and value.get('status','completed')=='completed':
        p=value.get('providerData') or {}
        def valid(u):
            if not isinstance(u,dict):return False
            if set(u)=={'credit'}:return type(u['credit']) in (int,float)
            keys=('prompt_tokens','completion_tokens') if 'prompt_tokens' in u else ('input_tokens','output_tokens') if 'input_tokens' in u else ('inputTokens','outputTokens')
            if not valid_counts(u,keys):return False
            def optional(k):
                n=u.get(k)
                if n is None:return 0
                if not counter(n):raise ValueError()
                return n
            def detail(name,key):
                parts=u.get(name)
                if parts is None:return 0
                if isinstance(parts,dict):parts=[parts]
                if not isinstance(parts,list):raise ValueError()
                total=0
                for part in parts:
                    if not isinstance(part,dict):raise ValueError()
                    n=part.get(key)
                    if n is not None and not counter(n):raise ValueError()
                    total+=n or 0
                if total>limit:raise ValueError()
                return total
            try:
                exclusive=keys[0]=='input_tokens' and any(k in u for k in ('cache_read_input_tokens','cache_creation_input_tokens'))
                if exclusive:read,write,reasoning=optional('cache_read_input_tokens'),optional('cache_creation_input_tokens'),detail('output_tokens_details','reasoning_tokens')
                else:
                    names={'prompt_tokens':('prompt_tokens_details','completion_tokens_details'),'input_tokens':('input_tokens_details','output_tokens_details'),'inputTokens':('inputTokensDetails','outputTokensDetails')}[keys[0]]
                    read,write,reasoning=detail(names[0],'cached_tokens'),0,detail(names[1],'reasoning_tokens')
                total=u[keys[0]]+u[keys[1]]+(read+write if exclusive else 0)
                return total<=limit and reasoning<=u[keys[1]] and (exclusive or read<=u[keys[0]]) and all(counter(u[k]) and u[k]==total for k in ('total_tokens','totalTokens') if k in u)
            except ValueError:return False
        return any(p.get(k) is not None for k in ('rawUsage','usage')) and not any(valid(p.get(k)) for k in ('rawUsage','usage'))
    if provider=='grok' and value.get('method')=='_x.ai/session/update':
        update=(value.get('params') or {}).get('update') or {}
        models=(update.get('usage') or {}).get('modelUsage')
        if update.get('sessionUpdate')!='turn_completed' or models is None:return False
        if not isinstance(models,dict):return True
        for u in models.values():
            keys=('inputTokens','outputTokens','cachedReadTokens','cacheCreationTokens')
            if not valid_counts(u,keys):return True
            reasoning=u.get('reasoningTokens')
            if reasoning is not None and (not counter(reasoning) or reasoning>u['outputTokens']):return True
            total=u.get('totalTokens')
            if total is not None and (not counter(total) or total!=sum(u[k] for k in keys)):return True
    if provider in ('pi','omp'):
        data=value.get('message') if value.get('type')=='message' else value
        if not isinstance(data,dict) or data.get('usage') is None:return False
        u=data['usage']
        if not valid_counts(u,('input','output')):return True
        return any(not counter(u[k]) for k in ('cacheRead','cacheWrite','reasoning') if k in u) or sum(u.get(k,0) for k in ('input','output','cacheRead','cacheWrite'))>limit or u.get('reasoning',0)>u['output']
    return False


def _project(value, provider):
    if provider in ('kimi','codebuddy','workbuddy','grok','qoder','qoder-cn','pi','omp') and isinstance(value.get('tokens'),dict):
        event={k:value.get(k) for k in ('id','sessionId','timestamp','model','tokens','billing','intervalStart','intervalEvidence')}
        if isinstance(value.get('requestTiming'),dict) and value['requestTiming'].get('evidence')=='native-stream-v1':
            event['requestTiming']={k:value['requestTiming'].get(k) for k in ('durationMs','evidence','ttftMs','streamMs')}
        if isinstance(value.get('inheritance'),dict):
            event['inheritance']={k:value['inheritance'].get(k) for k in ('origin','inherited')}
        if provider in ('qoder','qoder-cn','codebuddy','workbuddy') and isinstance(value.get('nativeCredits'),dict):
            event['nativeCredits']={k:value['nativeCredits'].get(k) for k in ('credits','originalCredits','billable')}
        return event
    event = None
    if provider == "codex":
        payload = value.get("payload") or {}
        kind = value.get("type")
        if kind == "session_meta":
            event = {"type": kind, "timestamp": value.get("timestamp"), "payload": {"timestamp": payload.get("timestamp"), "id": payload.get("id", payload.get("session_id")), "model_provider": payload.get("model_provider")}}
            if isinstance(payload.get("originator"), str) and payload["originator"]:
                event["payload"]["originator"] = payload["originator"]
            user, account = payload.get('creator_user_id'), payload.get('creator_account_id')
            if isinstance(user, str) and user and isinstance(account, str) and account:
                event['payload']['creator_identity_key'] = hashlib.sha256((user + '\0' + account).encode()).hexdigest()
            if isinstance(payload.get('history_base'), dict):
                event['payload']['history_base'] = {k: payload['history_base'].get(k) for k in ('thread_id', 'end_byte_offset')}
        elif kind == "turn_context":
            event = {"type": kind, "payload": {"model": payload.get("model"), "turn_id": payload.get("turn_id")}}
        elif kind == "event_msg" and payload.get("type") in ("task_started", "task_complete", "turn_aborted"):
            event = {"type": kind, "timestamp": value.get("timestamp"), "payload": {"type": payload["type"]}}
            if isinstance(payload.get("turn_id"), str) and payload["turn_id"]:
                event["payload"]["turn_id"] = payload["turn_id"]
            if payload["type"] == "task_complete" and isinstance(payload.get("time_to_first_token_ms"), (int, float)):
                event["payload"]["time_to_first_token_ms"] = payload["time_to_first_token_ms"]
        elif kind == "event_msg" and payload.get("type") == "item_completed" and (payload.get("item") or {}).get("type") == "AgentMessage":
            fields = {k: payload.get(k) for k in ("type", "turn_id", "started_at_ms", "completed_at_ms", "content_token_count")}
            event = {"type": kind, "timestamp": value.get("timestamp"), "payload": dict(fields, item={"type": "AgentMessage"})}
        elif kind == "event_msg" and payload.get("type") == "token_count":
            event = {"type": kind, "timestamp": value.get("timestamp"), "payload": {
                "type": "token_count", "info": payload.get("info"), "rate_limits": payload.get("rate_limits")}}
    elif provider in ('pi','omp'):
        kind=value.get('type')
        if kind=='session':event={k:value[k] for k in ('type','id','timestamp','version') if k in value}
        elif kind in ('message','usage','model_usage','compaction','branch_summary'):
            data=value.get('message') if kind=='message' else value
            if isinstance(data,dict) and (kind!='message' or data.get('role') in ('user','assistant')):
                event={k:value[k] for k in ('type','id','timestamp','parentId') if k in value}
                fields={k:data[k] for k in ('role','model','provider','timestamp','stopReason') if k in data}
                if isinstance(data.get('usage'),dict):fields['usage']={k:data['usage'][k] for k in ('input','output','cacheRead','cacheWrite','reasoning','totalTokens') if k in data['usage']}
                if kind=='message':event['message']=fields
                else:event.update(fields)
    elif provider == 'copilot':
        if value.get('type') == 'session.usage_record':
            usage = (value.get('data') or {}).get('usage') or {}
            fields = {k: usage[k] for k in ('model', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'apiCallId', 'duration', 'timeToFirstTokenMs', 'interTokenLatencyMs') if k in usage}
            if isinstance(usage.get('accounting'), dict) and 'usageId' in usage['accounting']:
                fields['accounting'] = {'usageId': usage['accounting']['usageId']}
            event = {'type': 'session.usage_record', 'id': value.get('id'), 'timestamp': value.get('timestamp'), 'data': {'usage': fields}}
        elif value.get('type') == 'session.shutdown':
            # Empty shutdowns also delimit the run for per-model deduplication.
            data = value.get('data')
            metrics = data.get('modelMetrics') if isinstance(data, dict) else None
            counters = {}
            for model, metric in (metrics.items() if isinstance(metrics, dict) else ()):
                usage = metric.get('usage') if isinstance(metric, dict) else None
                if isinstance(usage, dict):
                    fields = {k: usage[k] for k in ('inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens') if type(usage.get(k)) is int}
                    if 'inputTokens' in fields and 'outputTokens' in fields:
                        counters[model] = {'usage': fields}
            event = {'type': 'session.shutdown', 'id': value.get('id'), 'timestamp': value.get('timestamp'), 'data': {'modelMetrics': counters}}
    elif provider == "kimi":
        if value.get('type') in ('metadata','llm.request','turn.prompt','usage.record'):
            event={k:value[k] for k in ('type','agentId','model','modelAlias','provider','time','turnId','usageScope') if k in value}
            if value.get('type')=='usage.record':
                event['usage']={k:(value.get('usage') or {}).get(k) for k in ('inputOther','output','inputCacheRead','inputCacheCreation')}
        elif (value.get('message') or {}).get('type')=='StatusUpdate':
            payload=value['message'].get('payload') or {}
            event=dict(timestamp=value.get('timestamp'),message=dict(type='StatusUpdate',payload=dict(message_id=payload.get('message_id'),token_usage={k:(payload.get('token_usage') or {}).get(k) for k in ('input_other','output','input_cache_read','input_cache_creation')})))
    elif provider in ('codebuddy','workbuddy'):
        if value.get('type')=='message' and value.get('role')=='user' and isinstance(value.get('sessionId'),str):
            event=dict(type='identity',sessionId=value['sessionId'])
        elif value.get('type') in ('function_call','model-usage','credit-usage') or value.get('type')=='message' and value.get('role')=='assistant':
            p=value.get('providerData') or {}; u=p.get('rawUsage') or {}
            event={k:value.get(k) for k in ('type','role','id','status','sessionId','timestamp')}
            def usage_fields(u):
                if not isinstance(u,dict):return None
                raw={k:u[k] for k in ('prompt_tokens','completion_tokens','input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens','inputTokens','outputTokens','total_tokens','totalTokens','credit') if k in u}
                for detail,key in [('prompt_tokens_details','cached_tokens'),('completion_tokens_details','reasoning_tokens'),('input_tokens_details','cached_tokens'),('output_tokens_details','reasoning_tokens'),('inputTokensDetails','cached_tokens'),('outputTokensDetails','reasoning_tokens')]:
                    value=u.get(detail)
                    if isinstance(value,dict):raw[detail]={key:value[key]} if key in value else {}
                    elif isinstance(value,list):raw[detail]=[{key:p[key]} if isinstance(p,dict) and key in p else {} for p in value]
                    elif detail in u:raw[detail]=value
                return raw
            event['providerData']=dict(model=p.get('model'),messageId=p.get('messageId'),conversationRequestId=p.get('conversationRequestId'),rawUsage=usage_fields(p.get('rawUsage')),usage=usage_fields(p.get('usage')))
            event['providerData'].update({k:p[k] for k in ('requestId','requestModelId','credit','source','stageId') if k in p})
    elif provider == "grok":
        p=value.get('params') or {}; update=p.get('update') or {}; meta=p.get('_meta') or {}
        if value.get('method')=='_x.ai/session/update' and update.get('sessionUpdate')=='turn_completed':
            models=(update.get('usage') or {}).get('modelUsage') or {}
            usage={model:{k:counts.get(k) for k in ('inputTokens','outputTokens','cachedReadTokens','cacheCreationTokens','reasoningTokens','totalTokens','modelCalls','apiDurationMs')} for model,counts in models.items() if isinstance(counts,dict)}
            event=dict(method=value['method'],params=dict(sessionId=p.get('sessionId'),update=dict(sessionUpdate='turn_completed',prompt_id=update.get('prompt_id'),usage=dict(modelUsage=usage)),_meta={k:meta.get(k) for k in ('eventId','agentTimestampMs')}))
    elif provider in ("claude","qoder","qoder-cn"):
        message = value.get("message") or {}
        if provider == 'claude' and value.get('type') == 'api-request':
            event = {k: value[k] for k in ('type', 'id', 'timestamp') if k in value}
        elif provider in ('qoder', 'qoder-cn') and value.get('type') == 'runtime-config' and isinstance(value.get('model'), str):
            event = {k: value[k] for k in ('type', 'sessionId', 'model', 'timestamp') if k in value}
        elif provider in ('qoder', 'qoder-cn') and value.get('type') == 'user':
            bmk = value.get('businessModelKey') if isinstance(value.get('businessModelKey'), str) else None
            bid = value.get('businessIdentity') if isinstance(value.get('businessIdentity'), dict) else {}
            mk = bid.get('model_key') if isinstance(bid.get('model_key'), str) else None
            if bmk is not None or mk is not None or (value.get('uuid') and value.get('timestamp')):
                event = {k: value[k] for k in ('type', 'sessionId','uuid','timestamp') if k in value}
                if bmk is not None:
                    event['businessModelKey'] = bmk
                if mk is not None:
                    event['businessIdentity'] = {'model_key': mk}
        elif value.get("type") == "assistant" and (message.get("usage") or provider in ('qoder','qoder-cn') and isinstance(message.get('model'), str)):
            event = {k: value.get(k) for k in ("type", "timestamp", "sessionId", "requestId", "requestRef", "uuid", "isApiErrorMessage")}
            usage=message.get('usage') or {}
            keys=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens']
            if provider in ('qoder','qoder-cn'):
                if 'parentUuid' in value: event['parentUuid']=value['parentUuid']
                keys+=['credits','original_credits','billable']
                event['modelSource']=value.get('modelSource')
                event['isSidechain']=value.get('isSidechain') is True
            event["message"] = {k: message.get(k) for k in ("id", "model")}
            event["message"]['usage']={k:usage[k] for k in keys if k in usage}
    elif "tokens" in value:
        event = {k: value.get(k) for k in ("id", "sessionId", "timestamp", "timestampMs", "model", "tokens", "billing", "intervalStart", "intervalEvidence")}
        if isinstance(value.get('requestTiming'),dict):
            event['requestTiming']={k:value['requestTiming'].get(k) for k in ('durationMs','evidence','requestId','ttftMs','streamMs')}
        if isinstance(value.get('inheritance'),dict):
            event['inheritance']={k:value['inheritance'].get(k) for k in ('origin','inherited')}
    return event


def _native_routes(root, cursor, emit):
    import hashlib
    import re
    import sqlite3
    from pathlib import Path
    from urllib.parse import urlsplit
    home = _codex_home(root)
    path = os.path.join(home, 'logs_2.sqlite')
    if not os.path.isfile(path):
        return
    metadata = os.stat(path)
    identity = [metadata.st_dev, metadata.st_ino]
    db = sqlite3.connect(Path(path).as_uri() + '?mode=ro', uri=True, timeout=5)
    try:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        maximum = db.execute('SELECT COALESCE(MAX(id),0) FROM logs').fetchone()[0]
        after = cursor.get('after', 0) if cursor.get('identity') == identity else 0
        if after > maximum:
            after = 0
        targets = ('codex_http_client::client', 'codex_api::endpoint::responses_websocket', 'codex_api::sse::responses', 'codex_core::client')
        patterns = {}
        def fields(body, key):
            if key not in patterns:
                patterns[key] = re.compile(r'(?<![\w.])' + re.escape(key) + r'=(?:"((?:\\.|[^"\\])*)"|([^\s}\]]+))')
            return [json.loads('"' + m.group(1) + '"') if m.group(1) is not None else m.group(2) for m in patterns[key].finditer(body)]
        def unique(body, keys, fallback=None):
            values = {v for key in keys for v in fields(body, key) if re.fullmatch(r'[\w-]{1,128}', v, re.ASCII)}
            if fallback:
                values.add(fallback)
            return next(iter(values)) if len(values) == 1 else None
        batch = []
        query = db.execute('SELECT id,ts,ts_nanos,target,feedback_log_body,thread_id,process_uuid FROM logs WHERE id>? AND id<=? AND target IN (?,?,?,?) ORDER BY id', (after, maximum, *targets))
        for row_id, stamp, nanos, target, body, thread, process in query:
            body = body or ''
            urls = fields(body, 'url') + fields(body, 'endpoint')
            if not urls and target != 'codex_http_client::client':
                urls = re.findall(r'(?:https|http|wss|ws)://[^\s"<>]+', body)
            session, turn = unique(body, ('thread_id', 'thread.id', 'conversation.id'), thread), unique(body, ('turn_id', 'turn.id'))
            statuses = fields(body, 'status')
            status = int(statuses[-1]) if statuses and statuses[-1].isdigit() else None
            for raw in set(urls):
                url = urlsplit(raw.rstrip('),.;\\'))
                path_name = url.path.rstrip('/')
                if url.scheme not in ('http', 'https', 'ws', 'wss') or not url.hostname or not path_name.endswith(('/responses', '/responses/compact', '/chat/completions')):
                    continue
                if len(url.hostname) > 253 or len(path_name) > 4096:
                    continue
                category = 'subscription' if url.hostname == 'chatgpt.com' and path_name.startswith('/backend-api/codex/') else 'api'
                safe_id = hashlib.sha256(json.dumps([row_id, stamp, nanos, process, url.hostname, path_name]).encode()).hexdigest()
                batch.append(dict(id=safe_id, stamp=stamp, nanos=nanos, sessionId=session, turnId=turn, processId=process, host=url.hostname, path=path_name, category=category, status=status))
            if len(batch) >= 256:
                emit('routes', routes=batch, cursor=dict(identity=identity, after=row_id))
                batch = []
        if batch or maximum != after or cursor.get('identity') != identity:
            emit('routes', routes=batch, cursor=dict(identity=identity, after=maximum))
    finally:
        db.close()


def _cursor_private_history(root):
    if os.path.isfile(root):return os.path.splitext(root)[1] in ('.db','.vscdb')
    for name in ('chats','acp-sessions'):
        base=os.path.join(root,name)
        for directory,dirs,files in os.walk(base,followlinks=False):
            if 'store.db' in files and not os.path.islink(os.path.join(directory,'store.db')):return True
            dirs[:]=[] if len(os.path.relpath(directory,base).split(os.sep))>=2 else [d for d in dirs if not os.path.islink(os.path.join(directory,d))]
    base=os.path.join(root,'projects')
    for directory,dirs,files in os.walk(base,followlinks=False):
        if 'agent-transcripts' in dirs:return True
        dirs[:]=[] if len(os.path.relpath(directory,base).split(os.sep))>=2 else [d for d in dirs if not os.path.islink(os.path.join(directory,d))]
    return False

def _qoder_keys(root, provider="qoder"):
    """Read the embedded state key only for the lifetime of this collector."""
    binary = "qoderclicn" if provider == "qoder-cn" else "qodercli"
    import base64
    import re
    import shutil
    candidates = []
    configured = os.environ.get('QODERCN_CLI_PATH' if provider == 'qoder-cn' else 'QODER_CLI_PATH')
    if configured:
        candidates.append(configured)
    found = shutil.which(binary)
    if found:
        candidates.append(found)
    home = os.path.expanduser('~')
    candidates.extend([
        os.path.join(home, '.local', 'bin', binary),
        os.path.join(home, 'bin', binary),
        '/usr/local/bin/' + binary,
        '/opt/homebrew/bin/' + binary,
    ])
    directory = os.path.join(root, 'bin', binary)
    if os.path.isdir(directory):
        try:
            candidates.extend(os.path.join(directory, name) for name in sorted(os.listdir(directory)))
        except OSError:
            pass
    keys = []
    # The minified variable name changes between platforms and CLI versions.
    marker = b'Buffer.from(['
    pattern = re.compile(re.escape(marker) + rb'([\d,]+)\]\)')
    for path in dict.fromkeys(candidates):
        if not path or not os.path.isfile(path):
            continue
        try:
            with open(path, 'rb') as stream:
                carry = b''
                while True:
                    chunk = stream.read(4 * 1024 * 1024)
                    if not chunk:
                        break
                    data = carry + chunk
                    for match in pattern.finditer(data):
                        try:
                            key = bytes(int(part) for part in match.group(1).split(b','))
                        except ValueError:
                            continue
                        if len(key) == 32 and key not in keys:
                            keys.append(key)
                    carry = data[-(len(marker) + 128):]
        except OSError:
            continue
        if len(keys) >= 8:
            break
    return [base64.b64encode(key).decode('ascii') for key in keys]


def _qoder_hash(path, preserve_case=False):
    import hashlib
    normalized = os.path.abspath(os.path.expanduser(path)).replace('\\', '/')
    if not preserve_case: normalized = normalized.lower()
    return hashlib.sha256(normalized.encode('utf-8')).hexdigest()


def _qoder_project_hashes(path, value, session_id):
    roots = []
    directories = value.get('workspaceDirectories')
    for root in directories if isinstance(directories, list) else []:
        if isinstance(root, str) and root:
            roots.append(root)
    project = os.path.dirname(os.path.dirname(path))
    transcript = os.path.join(project, session_id + '.jsonl')
    try:
        with open(transcript, 'rb') as stream:
            for _ in range(128):
                line = stream.readline(1024 * 1024)
                if not line:
                    break
                try:
                    row = json.loads(line)
                except (ValueError, UnicodeDecodeError):
                    continue
                cwd = row.get('cwd') if isinstance(row, dict) else None
                if isinstance(cwd, str) and cwd:
                    roots.append(cwd)
    except OSError:
        pass
    name = os.path.basename(project)
    if name.startswith('-') and len(name) > 1:
        # Best-effort fallback for legacy state files without workspace data.
        roots.append('/' + name[1:].replace('-', '/'))
    result = []
    for root in roots:
        for preserve_case in (True, False):
            digest = _qoder_hash(root, preserve_case)
            if digest not in result:
                result.append(digest)
    return result


def _qoder_states(root, request, emit, issue):
    import hashlib
    provider = request.get('provider')
    if provider not in ('qoder','qoder-cn'):
        return
    projects = os.path.join(root, 'projects') if os.path.isdir(os.path.join(root, 'projects')) else root
    if not os.path.isdir(projects):
        return
    paths = []
    try:
        for project in sorted(os.listdir(projects)):
            project_path = os.path.join(projects, project)
            if not os.path.isdir(project_path) or os.path.islink(project_path):
                continue
            for session in sorted(os.listdir(project_path)):
                session_path = os.path.join(project_path, session)
                state = os.path.join(session_path, 'state.json')
                if os.path.isdir(session_path) and os.path.isfile(state) and not os.path.islink(state):
                    paths.append(state)
    except OSError as error:
        issue(projects, error, 'qoderStateRead')
        return
    cursors = request.get('qoderStateCursors') or {}
    reset = bool(request.get('qoderStateReset'))
    keys = None
    batch, amount = [], 0

    def flush():
        nonlocal batch, amount
        if batch:
            emit('qoderState', keys=keys or [], states=batch)
            batch, amount = [], 0

    for path in paths:
        try:
            with open(path, 'rb') as stream:
                raw = stream.read()
            signature = hashlib.sha256(raw).hexdigest()
            if not reset and cursors.get(path) == signature:
                continue
            value = json.loads(raw)
            if not isinstance(value, dict):
                raise ValueError('Qoder 会话状态必须是对象')
        except (OSError, ValueError, UnicodeDecodeError) as error:
            issue(path, error, 'qoderStateRead')
            continue
        session_id = value.get('sessionId')
        if not isinstance(session_id, str) or not session_id:
            session_id = os.path.basename(os.path.dirname(path))
        item = ((value.get('items') or {}).get('s0')) if isinstance(value.get('items'), dict) else None
        if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in ('n', 'p', 't')):
            continue
        hashes = _qoder_project_hashes(path, value, session_id)
        if not hashes:
            issue(path, '无法确定 Qoder 会话项目路径，历史总量暂未补足', 'qoderStateRead')
            continue
        if keys is None:
            keys = _qoder_keys(root, provider)
        if not keys:
            issue(path, '未找到可读取的 qodercli 状态密钥，历史 Token 总量暂未补足', 'qoderStateKey')
            return
        state = dict(path=path, signature=signature, sessionId=session_id,
                     createdAt=value.get('createdAt'), updatedAt=value.get('updatedAt'),
                     segmentKey='s0', projectHashes=hashes,
                     n=item['n'], p=item['p'], t=item['t'])
        encoded = len(json.dumps(state).encode('utf-8'))
        if batch and amount + encoded > 700 * 1024:
            flush()
        batch.append(state)
        amount += encoded
    flush()


def _qoder_model_context(path, saved, overrides, catalog=()):
    context = _qoder_model_segments(path, saved, overrides)
    available, identified = set(catalog), set()
    for segment in context.get('files', {}).values():
        for observation in segment.get('observations', []):
            name = observation['model'].lower()
            if not re.fullmatch(r'[a-z0-9.-]+', name): continue
            for prefix, owner in (('minimax-m', 'minimax'), ('qwen', 'qwen'), ('glm-', 'z-ai'), ('kimi-k', 'moonshotai'), ('deepseek-v', 'deepseek')):
                if name.startswith(prefix) and name[len(prefix):len(prefix)+1] in '0123456789' and name[len(prefix):]:
                    model_id = owner + '/' + name
                    if model_id in available: identified.add(model_id)
    context['catalog'] = sorted(identified)
    return context


def _qoder_model_segments(path, saved, overrides):
    # Same session/project and bounded metadata reader as the local collector.
    import copy
    from datetime import datetime
    context = copy.deepcopy(saved or {'files': {}})
    context['overrides'] = sorted(set(overrides))
    project = os.path.dirname(path)
    projects = os.path.dirname(project)
    if os.path.basename(projects) != 'projects':
        return context
    session = os.path.splitext(os.path.basename(path))[0]
    folder = os.path.join(os.path.dirname(projects), 'logs', 'sessions', os.path.basename(project), session, 'segments')
    try:
        names = sorted(n for n in os.listdir(folder) if n.endswith('.jsonl'))[-128:]
    except OSError:
        return context
    files = context.setdefault('files', {})
    for name in names:
        try:
            with open(os.path.join(folder, name), 'rb') as stream:
                stat = os.fstat(stream.fileno())
                signature = ':'.join(str(n) for n in (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns))
                if files.get(name, {}).get('signature') == signature:
                    continue
                remaining, observations = min(stat.st_size, 16 * 1024 * 1024), []
                while remaining > 0 and len(observations) < 128:
                    status, consumed, value = _read_jsonl_line(stream, 'qoder-model', max_remaining=remaining, strict_boundary=False)
                    if status not in ('ok', 'invalid'):
                        break
                    remaining -= consumed
                    if not isinstance(value, dict): continue
                    data = value.get('data') or {}
                    if not isinstance(data, dict): continue
                    entry = data.get('hook_input') or {}
                    if not isinstance(entry, dict) or value.get('type') != 'hook.started' or data.get('hook_event_name') != 'SessionStart' or entry.get('hook_event_name') != 'SessionStart' or entry.get('session_id') != session:
                        continue
                    model, ts = entry.get('model'), value.get('ts')
                    if not isinstance(model, str) or not 0 < len(model.encode('utf-8')) <= 128:
                        continue
                    try:
                        stamp = round(datetime.fromisoformat(ts.replace('Z', '+00:00')).timestamp() * 1000) if isinstance(ts, str) else int(ts if ts > 10_000_000_000 else ts * 1000)
                    except (ValueError, TypeError, OverflowError):
                        continue
                    if stamp > 0:
                        observation = dict(timestamp=stamp, sessionId=session, model=model)
                        if observation not in observations: observations.append(observation)
                observations.sort(key=lambda o: (o['timestamp'], o['sessionId'], o['model']))
                files[name] = dict(signature=signature, observations=observations)
        except (OSError, ValueError, TypeError):
            continue
    while len(files) > 128 or sum(len(s.get('observations', [])) for s in files.values()) > 512:
        del files[min(files)]
    return context


def _qoder_model_fingerprint(context):
    context = context or {}
    observations = {json.dumps(o, sort_keys=True) for segment in context.get('files', {}).values() for o in segment.get('observations', [])}
    return (sorted(observations), sorted(context.get('overrides', [])), sorted(context.get('catalog', [])))


def _incremental(request):
    import hashlib
    root = os.path.abspath(os.path.expanduser(request['path']))
    provider = request['provider']
    cursor_native=provider=='cursor' and (os.path.basename(root)=='.cursor' or _cursor_private_history(root))
    grok_native = provider=='grok' and os.path.isdir(os.path.join(root,'sessions'))
    cursors = request.get('cursors', {})
    precise = bool(request.get('preciseCounting', request.get('codexPreciseCounting', True)))
    counting_generation = request.get('countingGeneration', 0)
    history = _CodexHistory(root) if provider == 'codex' else None
    fork_issues = []
    issues, failed, invalid_records, read_bytes, file_count, scanned_records = [], 0, 0, 0, 0, 0

    def emit(kind, **fields):
        line = json.dumps(dict(protocol=2, kind=kind, **fields), separators=(',', ':'))
        if len(line.encode('utf-8')) + 1 > 1024 * 1024:
            raise ValueError('远程统计批次超过 1 MiB')
        print(line, flush=True)

    def issue(path, error, code='fileRead', history=None):
        nonlocal invalid_records
        if code == 'missingHistoryBase':
            if len(fork_issues) < 128:
                detail = dict(path=os.path.basename(path), code=code, message=str(error)[:400])
                if history:
                    detail.update(reason=history.get('issueCode', ''), parentRolloutId=history.get('parentThread', ''), endByteOffset=history.get('endByteOffset', 0))
                fork_issues.append(detail)
            return
        if code == 'invalidRecord': invalid_records += 1
        if len(issues) < 128:
            issues.append(dict(path=os.path.basename(path), code=code, message=str(error)[:400]))

    def stat(path):
        try:
            value = os.stat(path)
            return [value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns]
        except FileNotFoundError:
            return None

    def digest(stream, start, size):
        stream.seek(start)
        return hashlib.sha256(stream.read(size)).hexdigest()

    def jsonl(path):
        nonlocal read_bytes
        old = cursors.get(path, {})
        if old.get('preciseCounting', old.get('codexPreciseCounting')) != precise or old.get('countingGeneration', 0) != counting_generation:
            old = {}
        model_context = None
        if provider in ('qoder', 'qoder-cn'):
            model_context = _qoder_model_context(path, old.get('qoderModelContext'), request.get('qoderModelOverrides', []), request.get('qoderModelIds', []))
            if _qoder_model_fingerprint(model_context) != _qoder_model_fingerprint(old.get('qoderModelContext')):
                old = {}
        inherited = old.get('inheritedHistory')
        if inherited and history:
            refreshed = history.resolve(dict(thread_id=inherited['parentThread'], end_byte_offset=inherited['endByteOffset']))
            if any(refreshed.get(k) != inherited.get(k) for k in ('tokens', 'proof', 'issue', 'issueCode', 'originator')):
                old = {}
                inherited = refreshed
        with open(path, 'rb') as stream:
            metadata = os.fstat(stream.fileno())
            size = metadata.st_size
            identity = [metadata.st_dev, metadata.st_ino]
            offset = int(old.get('offset', 0))
            prefix_start=0
            title_digest=None
            if provider=='omp':
                stream.seek(0);slot=stream.read(256)
                try:
                    if len(slot)==256 and slot.endswith(b'\n') and json.loads(slot).get('type')=='title':
                        prefix_start=256;title_digest=hashlib.sha256(slot).hexdigest()
                except (ValueError,UnicodeError):pass
            prefix_size = int(old.get('prefixBytes', min(size-prefix_start, 128)))
            valid = (old.get('fileVersion') == 2 and old.get('identity') == identity and 0 <= offset <= size
                     and 0 <= prefix_size <= min(size-prefix_start, 128) and old.get('prefixStart',0)==prefix_start
                     and old.get('prefix') == digest(stream, prefix_start, prefix_size)
                     and old.get('anchor') == digest(stream, max(0, offset - 128), min(offset, 128))
                     and not (size == old.get('size') and metadata.st_mtime_ns != old.get('mtimeNs')
                              and not (title_digest and old.get('titleDigest') and title_digest!=old['titleDigest'])))
            if not valid:
                inherited = None
                offset, prefix_size = 0, min(size-prefix_start, 128)
                if provider == 'kimi':
                    old['inheritedPrefixEnd'] = _kimi_inherited_prefix_end(stream)
            prefix_size = min(size-prefix_start, 128)
            prefix = digest(stream, prefix_start, prefix_size)
            reset, events, bytes_in_batch = not valid, [], 0
            last_commit = offset

            def flush():
                nonlocal reset, events, bytes_in_batch, last_commit
                cursor = dict(fileVersion=2, identity=identity, prefixStart=prefix_start, titleDigest=title_digest, prefixBytes=prefix_size, prefix=prefix,
                              offset=offset, size=size, mtimeNs=metadata.st_mtime_ns,
                              anchor=digest(stream, max(0, offset - 128), min(offset, 128)))
                cursor['preciseCounting'] = precise
                cursor['countingGeneration'] = counting_generation
                if provider == 'kimi': cursor['inheritedPrefixEnd'] = old.get('inheritedPrefixEnd', 0)
                if model_context is not None: cursor['qoderModelContext'] = model_context
                if inherited:
                    cursor['inheritedHistory'] = inherited
                emit('batch', path=path, reset=reset, events=events, cursor=cursor)
                reset, events, bytes_in_batch, last_commit = False, [], 0, offset
                stream.seek(offset)

            stream.seek(offset)
            while offset < size:
                start = stream.tell()
                status, consumed, value = _read_jsonl_line(stream, provider, max_remaining=size - start, strict_boundary=False)
                read_bytes += consumed
                if status in ('eof', 'incomplete'):
                    break
                if status == 'oversized':
                    flush()
                    raise ValueError('单条日志超过 16 MiB，保留失败位置供重试')
                if status == 'invalid':
                    flush()
                    issue(path,'记录格式无效，已保留失败位置供重试','invalidRecord')
                    return
                if not isinstance(value,dict) or _usage_problem(value,provider):
                    flush()
                    issue(path,'用量记录格式无效，已保留失败位置供重试','invalidRecord')
                    return
                event = _project(value, provider)
                if event and provider == 'kimi': event['_aieyesInherited'] = stream.tell() <= old.get('inheritedPrefixEnd', 0)
                if event and history and event['type'] == 'session_meta' and 'history_base' in event['payload']:
                    inherited = history.resolve(event['payload']['history_base'])
                    event['inheritedHistory'] = inherited
                encoded = len(json.dumps(event).encode('utf-8')) if event else 0
                if encoded > 768 * 1024:
                    raise ValueError('单条统计记录过大，保留上次游标')
                if bytes_in_batch + encoded > 768 * 1024:
                    # Commit before adding this record; seek back to the current record afterwards.
                    next_offset = stream.tell()
                    flush()
                    stream.seek(next_offset)
                offset = stream.tell()
                if event:
                    events.append(event)
                    bytes_in_batch += encoded
                if offset - last_commit >= 8 * 1024 * 1024:
                    flush()
            if offset != last_commit or reset or model_context is not None and model_context != old.get('qoderModelContext'):
                flush()
            if precise and inherited and history and inherited.get('tokens') is None:
                issue(path, inherited.get('issue') or '继承历史尚未确认；首段累计暂不计入', 'missingHistoryBase', inherited)

    try:
        if not os.path.exists(root):
            raise FileNotFoundError('数据目录不存在')
        native = root if os.path.basename(root) == 'conversations' else os.path.join(root, 'conversations')
        zcode_db = _zcode_database(root) if provider=='zcode' else None
        task_files = _tasks()['files'](provider, root) if provider in ('cline','roo','kilo') else []
        opencode_db = _opencode_database(root,required=not task_files) if provider in ('opencode','kilo') else None
        if opencode_db:task_files=[]
        harness_paths,discovery_issues=_harness()['discover'](root) if provider=='deepseek-harness' else ([],[])
        if provider == 'codebuddy' and _codebuddy_ide()['is_path'](root):
            stats = _codebuddy_ide()['history'](root, cursors, emit, issue)
            file_count += stats['files']; read_bytes += stats['readBytes']; scanned_records += stats['scannedRecords']
            failed += stats['failedFiles']
        elif harness_paths or discovery_issues:
            for item in discovery_issues:
                failed+=1;issue(item['path'],item['message'],item['code'])
            for path in harness_paths:
                path=str(path);file_count+=1
                signature=_harness()['fingerprint'](path)
                if cursors.get(path,{}).get('harness')==signature:continue
                try:
                    # project() validates the entire frame stream before yielding.
                    checkpoint={}
                    rows=_harness()['project'](path,'history',timeout=35,cursor=cursors.get(path,{}),checkpoint=checkpoint)
                    batch=[];amount=0;header=None;seeded=False
                    for event in rows:
                        encoded=len(json.dumps(event).encode())
                        if amount+encoded>768*1024:
                            emit('batch',path=path,reset=True,events=batch,cursor=None)
                            batch=[dict(header,isSeeded=seeded)];amount=len(json.dumps(batch[0]).encode())
                        if event.get('type')=='session':header=event;seeded=event.get('isSeeded') is True
                        elif event.get('type')=='session/end-seed':seeded=False
                        batch.append(event);amount+=encoded
                    read_bytes+=checkpoint.pop('readBytes');checkpoint.pop('reset')
                    emit('batch',path=path,reset=True,events=batch,cursor=checkpoint)
                except Exception as error:
                    failed+=1;issue(path,error)
        elif task_files:
            stats=_tasks()['history'](root,provider,cursors,emit,issue,precise,counting_generation)
            file_count+=stats['files'];failed+=stats['failedFiles']
            read_bytes+=stats['readBytes'];scanned_records+=stats['scannedRecords']
        elif zcode_db or opencode_db:
            path=zcode_db or opencode_db;file_count+=1
            if os.path.islink(path):raise ValueError('Select the actual native database rather than a symbolic link')
            try:
                stats=_native_database()['history_all'](path,provider,cursors,emit)
                read_bytes+=stats['readBytes'];scanned_records+=stats['scannedRecords']
            except Exception as error:
                failed+=1;issue(path,error)
        elif provider in ('antigravity', 'agy') and os.path.isdir(native):
            paths=[os.path.join(native,name) for name in sorted(os.listdir(native)) if name.endswith('.db')]
            for path in paths:
                if os.path.islink(path) or not os.path.isfile(path):continue
                file_count += 1
                signature = [stat(path), stat(path + '-wal')]
                if cursors.get(path, {}).get('database') == signature:
                    continue
                events, byte_count, clean = [], 0, True
                try:
                    for row in _agy_iter(path):
                        if 'issue' in row:
                            value = row['issue']
                            if value['code'] != 'unknownModel':
                                clean = False
                            issue(path, value['message'], value['code'])
                            continue
                        event = row['event']
                        amount = len(json.dumps(event).encode('utf-8'))
                        if amount > 768 * 1024:
                            raise ValueError('单条统计记录过大')
                        if amount + byte_count > 768 * 1024:
                            emit('batch', path=path, reset=True, events=events, cursor=None)
                            events, byte_count = [], 0
                        events.append(event)
                        byte_count += amount
                        read_bytes += amount
                    unchanged = signature == [stat(path), stat(path + '-wal')]
                    if not unchanged:
                        failed += 1
                        issue(path, '读取期间数据库发生变化，下次同步将重新读取', 'changedDuringRead')
                    emit('batch', path=path, reset=True, events=events,
                         cursor=dict(database=signature) if clean and unchanged else None)
                except Exception as error:
                    if events:
                        emit('batch', path=path, reset=True, events=events, cursor=None)
                    failed += 1
                    issue(path, error)
        elif provider == 'workbuddy':
            path = root if os.path.isfile(root) and os.path.basename(root) == 'workbuddy.db' else os.path.join(root, 'workbuddy.db')
            if os.path.isfile(path):
                file_count += 1
                try:
                    stats = _native_database()['workbuddy_history'](path, cursors.get(path, {}), emit)
                    read_bytes += stats['readBytes']; scanned_records += stats['scannedRecords']
                except Exception:
                    failed += 1
                    issue(path, 'WorkBuddy usage metadata could not be read', 'fileRead')
            # The database's `used` is context occupancy. Native request Tokens
            # are in project transcripts, independently of the turn Credits table.
            base = os.path.dirname(root) if os.path.basename(root) == 'workbuddy.db' else root
            projects = os.path.join(base, 'projects')
            if os.path.isdir(projects):
                folders = [projects]
            elif os.path.isfile(path):
                folders = []
            else:
                folders = [root]
            for folder in folders:
                def workbuddy_walk_error(error):
                    nonlocal failed
                    failed += 1
                    issue(folder, error)
                def workbuddy_paths():
                    for directory, directories, names in os.walk(folder, followlinks=False, onerror=workbuddy_walk_error):
                        directories[:] = sorted(n for n in directories if n != '.aieyes')
                        for name in sorted(names):
                            if name.endswith('.jsonl'):
                                yield os.path.join(directory, name)
                paths = [folder] if os.path.isfile(folder) else workbuddy_paths()
                for transcript in paths:
                    file_count += 1
                    try:
                        jsonl(transcript)
                    except Exception as error:
                        failed += 1
                        issue(transcript, error)
        else:
            roots = [root]
            if provider == 'codex' and os.path.isdir(root) and any(os.path.exists(os.path.join(root, p)) for p in ('sessions', 'archived_sessions', 'auth.json', 'config.toml', '.aieyes')) and os.path.basename(root) not in ('sessions', 'archived_sessions'):
                roots = [os.path.join(root, p) for p in ('sessions', 'archived_sessions')]
            elif provider in ('trae', 'trae-cn'):
                # Do not walk encrypted IDE storage. CLI trajectories use the
                # bounded whole-file importer below.
                roots = []
            elif provider in ('claude','codebuddy','qoder','qoder-cn') and os.path.isdir(os.path.join(root, 'projects')):
                roots = [os.path.join(root, 'projects')]
            elif provider in ('kimi','grok','pi','omp') and os.path.isdir(os.path.join(root,'sessions')):
                roots = [os.path.join(root,'sessions')]
            elif provider == 'copilot' and os.path.isdir(os.path.join(root,'session-state')):
                roots = [os.path.join(root,'session-state')]
            for folder in roots:
                if folder != root and not os.path.exists(folder):
                    continue
                if os.path.isfile(folder):
                    paths = iter([] if provider=='cursor' and _cursor_private_history(folder) else [folder])
                else:
                    def walk_error(error):
                        nonlocal failed
                        failed += 1
                        issue(folder, error)
                    def walk():
                        for directory, directories, names in os.walk(folder, followlinks=False, onerror=walk_error):
                            directories[:] = sorted(n for n in directories if n != '.aieyes' and not (cursor_native and directory==folder and n in ('chats','acp-sessions','projects')))
                            for name in sorted(names):
                                if name.endswith('.jsonl') and (provider!='kimi' or name=='wire.jsonl') and (provider!='copilot' or name=='events.jsonl') and (not grok_native or name=='updates.jsonl'):
                                    yield os.path.join(directory, name)
                    paths = walk()
                for path in paths:
                    file_count += 1
                    try:
                        jsonl(path)
                    except Exception as error:
                        failed += 1
                        issue(path, error)
        if provider in ('trae', 'trae-cn'):
            helper = trae_helper()
            for file in helper['files'](root):
                path = str(file)
                file_count += 1
                try:
                    signature = stat(path)
                    if signature is not None and cursors.get(path, {}).get('trajectory') == signature:
                        continue
                    value, amount = helper['read'](file)
                    read_bytes += amount
                    rows = list(helper['history'](value))
                    unchanged = signature == stat(path)
                    if not unchanged:
                        failed += 1
                        issue(path, 'Trae trajectory changed while reading')
                        continue
                    # A rewritten interactive trajectory represents a new task;
                    # preserve earlier imported tasks just like the local reader.
                    if not rows:
                        emit('batch', path=path, reset=False, events=[], cursor=dict(trajectory=signature))
                    for offset in range(0, len(rows), 256):
                        part = rows[offset:offset + 256]
                        scanned_records += len(part)
                        emit('batch', path=path, reset=False, events=part,
                             cursor=dict(trajectory=signature) if offset + 256 >= len(rows) else None)
                except (OSError, ValueError, TypeError):
                    failed += 1
                    issue(path, 'Trae trajectory metadata is unavailable')
        if provider == 'codex':
            _native_routes(root, request.get('routeCursor') or {}, emit)
        _qoder_states(root, request, emit, issue)
        if provider=='cursor' and _cursor_private_history(root):
            issue(root,'Cursor 私有会话库的请求 Token 暂未接入；仅导入标准 JSONL，上下文占用不计入累计用量。','unsupportedNativeHistory')
        emit('done', files=file_count, readBytes=read_bytes, scannedRecords=scanned_records, issues=issues,
             forkHistoryIssues=fork_issues,
             partial=any(row['code'] != 'unknownModel' for row in issues),
             failedFiles=failed, invalidRecords=invalid_records)
    except Exception as error:
        emit('error', error='远程记录读取失败：' + str(error)[:400])


if not globals().get('AIEYES_HISTORY_LIBRARY', False):
    if 'REQUEST' in globals():
        _incremental(REQUEST)
        raise SystemExit(0)

    try:
        root = os.path.expanduser(sys.argv[1])
        provider = sys.argv[2]
        if not os.path.exists(root):
            raise FileNotFoundError("data directory")
        native = root if os.path.basename(os.path.normpath(root)) == 'conversations' else os.path.join(root, 'conversations')
        if provider in ('antigravity', 'agy') and os.path.isdir(native):
            result, issues = [], []
            size, failed = 0, 0
            for name in sorted(os.listdir(native)):
                path = os.path.join(native, name)
                if not name.endswith('.db') or os.path.islink(path) or not os.path.isfile(path):
                    continue
                try:
                    data = _agy_database_detailed(path)
                except Exception as error:
                    failed += 1
                    issues.append(dict(path=name, code='fileRead', message=str(error)))
                    continue
                events = data['events']
                issues.extend(dict(issue, path=name) for issue in data['issues'])
                size += len(json.dumps(events))
                if size > 48 * 1024 * 1024:
                    raise ValueError('远程记录超过单批大小，请缩小数据目录范围')
                result.append(dict(path=path, events=events))
            response = dict(files=result, issues=issues,
                            partial=any(row['code'] != 'unknownModel' for row in issues), failedFiles=failed)
            if failed and not result:
                response['error'] = 'Antigravity 会话文件读取失败：' + '；'.join(issue['path'] + ' · ' + issue['message'] for issue in issues[:3])
            print(json.dumps(response, separators=(',', ':')))
            raise SystemExit(0)

        roots = [root]
        if provider == "codex" and os.path.isdir(root) and (os.path.basename(root) == ".codex" or any(os.path.exists(os.path.join(root, name)) for name in ("sessions", "archived_sessions", "auth.json", "config.toml", ".aieyes"))) and os.path.basename(os.path.normpath(root)) not in ("sessions", "archived_sessions"):
            roots = [os.path.join(root, part) for part in ("sessions", "archived_sessions")]
        elif provider == "claude" and os.path.isdir(os.path.join(root, "projects")):
            roots = [os.path.join(root, "projects")]

        files = []
        for folder in roots:
            if os.path.isfile(folder):
                files.append(folder)
            else:
                for directory, directories, names in os.walk(folder, followlinks=False):
                    directories[:] = [n for n in directories if n != '.aieyes']
                    files.extend(os.path.join(directory, n) for n in names if n.endswith(".jsonl"))

        result = []
        size = 0
        for path in sorted(files):
            events = []
            with open(path, "rb") as stream:
                inherited_prefix_end = _kimi_inherited_prefix_end(stream) if provider == 'kimi' else 0
                for line in stream:
                    if not line.endswith(b"\n"):
                        continue
                    try:
                        value = json.loads(line)
                    except (ValueError, UnicodeDecodeError):
                        continue
                    event = _project(value, provider)
                    if event and provider == 'kimi': event['_aieyesInherited'] = stream.tell() <= inherited_prefix_end
                    if event:
                        size += len(json.dumps(event))
                        if size > 48 * 1024 * 1024:
                            raise ValueError("history exceeds batch size")
                        events.append(event)
            result.append({"path": path, "events": events})
        print(json.dumps({"files": result}, separators=(",", ":")))
    except Exception as error:
        print(json.dumps(dict(error='远程记录读取失败：' + str(error)[:400]), separators=(',', ':')))
