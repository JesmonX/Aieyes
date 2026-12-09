"""Hermetic checks for the separate Hub Gemini quota source."""
import copy
import unittest
from script_loader import load_script

model_quota = load_script('agy_model_quota', 'agy_model_quota.py')


class ModelQuotaTests(unittest.TestCase):
    def test_production_fallback_drops_unrelated_gemini_pool_only(self):
        claude = {'displayName': 'Claude and GPT models', 'buckets': [
            {'window': '5h', 'remainingFraction': 0.8}]}
        future = {'name': 'Future Models', 'buckets': []}
        original = {'groups': [
            {'displayName': 'Gemini Models', 'buckets': [{'window': 'weekly', 'remainingFraction': 1}]},
            claude, {'id': 'gemini-4-argon', 'buckets': []}, future]}
        before = copy.deepcopy(original)
        result = model_quota.agy_without_gemini_groups(original)
        self.assertEqual(result['groups'], [claude, future])
        self.assertEqual(original, before)
        self.assertEqual(model_quota.agy_without_gemini_groups({}), {})

    def test_missing_gemini_is_fetched_from_hub_and_preserves_other_groups(self):
        original = {'groups': [{'displayName': 'Claude and GPT models', 'buckets': [
            {'window': 'weekly', 'remainingFraction': 1}, {'window': '5h', 'remainingFraction': 0.8}]}]}
        before = copy.deepcopy(original)
        calls = []
        def request(url, body):
            calls.append((url, body))
            if url == model_quota.AGY_MODEL_ASSIST_URL:
                return {'cloudaicompanionProject': 'daily-project'}
            self.assertEqual(url, model_quota.AGY_MODELS_URL)
            self.assertEqual(body, {'project': 'daily-project'})
            return {'models': {'gemini-3-flash': {'quotaInfo': {
                'remainingFraction': 0.029014766, 'resetTime': '2026-12-13T04:39:09Z'},
                'modelExperiments': {'prompt': 'PRIVATE'}}}}
        result = model_quota.agy_supplement_model_quota(original, request)
        self.assertEqual(result['groups'][0], original['groups'][0])
        self.assertEqual(result['groups'][1]['id'], 'Gemini Models')
        self.assertEqual(result['groups'][1]['buckets'][0]['remaining_fraction'], 0.029014766)
        self.assertEqual(result['groups'][1]['buckets'][0]['window'], 'model')
        self.assertNotIn('PRIVATE', str(result))
        self.assertEqual(original, before)
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(url.startswith('https://daily-cloudcode-pa.googleapis.com/') for url, _ in calls))

    def test_limiting_fraction_keeps_its_own_reset_and_skips_disabled_or_missing_quota(self):
        groups = model_quota.agy_project_model_quota({'models': {
            'gemini-3-flash': {'quotaInfo': {'remainingFraction': 0.2, 'resetTime': '2026-12-13T04:39:09Z'}},
            'gemini-3.5-flash': {'quotaInfo': {'remainingFraction': 0.8, 'resetTime': '2026-12-10T00:00:00Z'}},
            'gemini-disabled': {'disabled': True, 'quotaInfo': {'remainingFraction': 0}},
            'gemini-missing': {},
            'gemini-4-argon-high': {'quotaInfo': {'remainingFraction': 0.75}},
            'tab_flash_lite_preview': {'quotaInfo': {'remainingFraction': 0}},
        }})
        group = next(value for value in groups if value['id'] == 'Gemini Models')
        self.assertEqual(group['buckets'][0]['remaining_fraction'], 0.2)
        self.assertEqual(group['buckets'][0]['reset_time'], '2026-12-13T04:39:09Z')
        self.assertEqual(len(groups), 2)
        for fraction in (-0.1, 1.1, float('nan')):
            with self.assertRaises(ValueError):
                model_quota.agy_project_model_quota({'models': {'gemini-test': {'quotaInfo': {'remainingFraction': fraction}}}})

    def test_existing_authoritative_gemini_does_not_trigger_another_query(self):
        data = {'groups': [{'name': 'Gemini Models', 'buckets': []}]}
        def request(*args):
            raise AssertionError('existing Gemini must remain authoritative')
        self.assertIs(model_quota.agy_supplement_model_quota(data, request), data)

    def test_missing_model_quota_is_an_error_instead_of_fabricated_full_allowance(self):
        def request(url, body):
            return {'models': {'gemini-no-quota': {}}}
        with self.assertRaisesRegex(ValueError, '未返回 Gemini'):
            model_quota.agy_supplement_model_quota({'groups': []}, request)

    def test_supplement_failure_preserves_available_quota_and_sanitizes_error(self):
        data = {'groups': [{'name': 'Claude and GPT models', 'buckets': [
            {'window': 'weekly', 'remainingFraction': 0.8}]}]}
        def request(url, body):
            raise ValueError('PRIVATE-HTTP-RESPONSE')
        result, error = model_quota.agy_supplement_model_quota_or_preserve(data, request, 'credits unavailable')
        self.assertIs(result, data)
        self.assertIn('credits unavailable', error)
        self.assertIn('Gemini', error)
        self.assertNotIn('PRIVATE', error)


if __name__ == '__main__':
    unittest.main()
