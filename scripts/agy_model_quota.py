"""Project public Gemini catalogue quotas into the existing quota-group protocol."""
import copy
import datetime
import math

AGY_MODEL_ASSIST_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'
AGY_MODELS_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels'
AGY_MODEL_QUOTA_UNAVAILABLE = 'Gemini 模型额度暂不可用；已保留其他模型组额度'
# The service omits Gemini windows for a generic/unknown client profile. This
# verified quota protocol works without installing or launching the CLI.
AGY_QUOTA_USER_AGENT = 'antigravity/cli/1.5.27 (aieyes read-only quota)'


def _agy_group_kind(group):
    names = ('id', 'displayName', 'display_name', 'name')
    for key in names:
        name = group.get(key)
        if isinstance(name, str):
            normalized = name.lower()
            if normalized in ('gemini', 'gemini models'):
                return 'gemini'
            if normalized in ('gemini-4-argon', 'gemini 4 argon'):
                return 'gemini-4-argon'
    return None


def agy_without_gemini_groups(data):
    """Do not substitute production Gemini quotas for the separate Hub pool."""
    if not isinstance(data.get('groups'), list):
        return data
    result = copy.deepcopy(data)
    result['groups'] = [group for group in result['groups']
                        if not isinstance(group, dict) or _agy_group_kind(group) is None]
    return result


def agy_project_model_quota(data):
    models = data.get('models')
    if not isinstance(models, dict):
        raise ValueError('Antigravity 模型额度格式不支持')
    groups = {}
    for identifier, model in sorted(models.items()):
        if not isinstance(model, dict) or model.get('disabled') is True or not identifier.startswith('gemini-'):
            continue
        name = 'Gemini 4 Argon' if identifier == 'gemini-4-argon' or identifier.startswith('gemini-4-argon-') else 'Gemini Models'
        quota = model.get('quotaInfo', model.get('quota_info'))
        if not isinstance(quota, dict):
            continue
        fraction = quota.get('remainingFraction', quota.get('remaining_fraction'))
        if not isinstance(fraction, (int, float)) or isinstance(fraction, bool):
            continue
        if not math.isfinite(fraction) or not 0 <= fraction <= 1:
            raise ValueError('Antigravity 模型额度格式不支持')
        reset = quota.get('resetTime', quota.get('reset_time'))
        try:
            if not isinstance(reset, str):
                raise ValueError()
            datetime.datetime.fromisoformat(reset.replace('Z', '+00:00'))
        except (ValueError, TypeError):
            reset = None
        current = groups.get(name)
        if current is None or fraction < current[0]:
            groups[name] = (fraction, reset)
        elif fraction == current[0] and current[1] is None:
            groups[name] = (fraction, reset)
    return [{'id': name, 'name': name, 'buckets': [{
        'id': 'model-quota', 'name': '模型额度（最低剩余）', 'window': 'model',
        'remaining_fraction': fraction, 'reset_time': reset, 'disabled': False,
    }]} for name, (fraction, reset) in sorted(groups.items())]


def agy_supplement_model_quota(data, request):
    groups = data.get('groups')
    if not isinstance(groups, list):
        raise ValueError('Antigravity 模型额度格式不支持')
    if any(isinstance(group, dict) and _agy_group_kind(group) == 'gemini' for group in groups):
        return data
    assist = request(AGY_MODEL_ASSIST_URL, {'metadata': {'ideType': 'ANTIGRAVITY'}})
    project = assist.get('cloudaicompanionProject', assist.get('cloudaicompanion_project'))
    body = {'project': project} if isinstance(project, str) and project else {}
    models = request(AGY_MODELS_URL, body)
    extras = agy_project_model_quota(models)
    if not extras:
        raise ValueError('Antigravity 未返回 Gemini 模型额度')
    result = copy.deepcopy(data)
    for extra in extras:
        if not any(isinstance(group, dict) and _agy_group_kind(group) == _agy_group_kind(extra) for group in result['groups']):
            result['groups'].append(extra)
    return result


def agy_supplement_model_quota_or_preserve(data, request, metadata_error=None):
    try:
        return agy_supplement_model_quota(data, request), metadata_error
    except Exception:
        error = '\n'.join(filter(None, (metadata_error, AGY_MODEL_QUOTA_UNAVAILABLE)))
        return data, error
