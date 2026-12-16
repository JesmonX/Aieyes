#!/usr/bin/env python3
"""Deterministic engine fixture: an unrelated request blocks its own IPC stream."""
import json
from pathlib import Path
import sys
import time

for line in sys.stdin:
    request = json.loads(line)
    if request['method'] == 'test.block':
        release = Path(request['params']['releaseFile'])
        print(json.dumps({'method': 'operations.progress', 'params': {'stage': 'blocked'}}), flush=True)
        deadline = time.monotonic() + 15
        while not release.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        result = {'id': 'completed' if release.exists() else 'timed-out'}
    elif request['method'] in ('prices.sync', 'prices.save', 'prices.recalculate', 'runtime.revisions'):
        result = {}
    elif request['method'] == 'settings.patch':
        result = request['params']['settings']
    elif request['method'] in ('dashboard', 'dashboard.summary'):
        result = dict(generatedAt=1, summary=dict(key='total', tokens=dict(input=0, output=0, cacheRead=0, cacheWrite=0),
                      total=0, cost=0, pricedTokens=0), heatmap=[], models=[], trendDays=[], dayModels=[], pricingGaps=[], quotas=[], sources=[])
    elif request['method'] == 'prices.list':
        result = [{'id': 'local/fixture', 'name': 'Fixture', 'fetchedAt': 0}]
    else:
        raise AssertionError(request['method'])
    print(json.dumps({'id': request['id'], 'result': result}), flush=True)
