#!/usr/bin/env python3
"""Synthetic RPC fixture for native --render. No files, credentials or network reads."""
import json
import math
import os
from datetime import date, datetime, timedelta
from copy import deepcopy
import sys
import time
stamp = int(os.environ.get('AIEYES_UI_STAMP', time.time()))
def source(provider):
    return dict(id=provider+'-source',name=provider+' · 测试来源',provider=provider,accountId=provider,path='/tmp/aieyes-preview-missing',enabled=True,quotaCommand='',quotaPreCommand='',codexBinary='codex',agyBinary='agy')
def window(key,name,used,minutes=10080,group=None):
    return dict(id=key,name=name,usedPercent=used,windowMinutes=minutes,resetsAt=stamp+minutes*60,groupName=group,groupId=group)
settings=dict(version=2,sources=[source('codex'),source('antigravity')],accounts=[dict(id=p,name=n,provider=p,quotaEnabled=True) for p,n in [('codex','个人订阅'),('antigravity','Antigravity 工作空间')]],hosts=[],proxy=dict(mode='system',url=''),refreshSeconds=300,serverRefreshSeconds=10,menuMetric='icon',modelMappings={})
quotas=[dict(sourceId=p+'-source',accountId=p,provider=p,name=n,updatedAt=stamp,origin='live',windows=ws) for p,n,ws in [('codex','个人订阅',[window('codex:primary','5h',35,300),window('codex:secondary','7d',42)]),('antigravity','Antigravity 工作空间',[window(g+':'+str(m),g+' · '+('7d' if m==10080 else '5h'),v,m,g) for g,v in [('Claude and GPT Models',28),('Gemini Models',65)] for m in [300,10080]])]]
tokens=dict(input=30000,output=12000,cacheRead=28000,cacheWrite=0,reasoning=0)
usage=dict(key='',tokens=tokens,total=70000,cost=2.4,pricedTokens=70000,events=14)
price=dict(id='test-model',name='测试模型',input=0.00001,output=0.00003,cacheRead=0.000001,cacheWrite=0.00001,fetchedAt=stamp)
estimate=dict(id='preview',accountKey='codex:codex',windowId='codex:secondary',windowName='7d',sourceIds=['codex-source'],sourceNames=['本机 Codex'],status='pending',reason='额度已重置或异常回升；确认后开始新一段',startedAt=stamp-3600,checkpointAt=stamp-600,endedAt=None,consumedPercent=12,cost=2.4,totalTokens=70000,pricedTokens=70000,weeklyValue=20,calculationNote='手动采样估值 · 按本次模型组合估算',prices=[price])
estimate.update(valuationMode='fiveHour',windowId='codex:primary',windowName='5h',status='active',reason='',fiveHourValue=20,weeklyValue=100,weeklyDirectValue=100,weeklyRatioValue=110,calculationNote='5h 采样估值 · 7d 同期样本较少',capacity=dict(ratio=5.5,samples=6,weeklyPercent=12,updatedAt=stamp),segments=[])
dashboard=dict(generatedAt=stamp,summary=usage,days=[],heatmap=[],models=[],trendDays=[],dayModels=[],pricingGaps=[],modelOptions=[],quotas=quotas,quotaOrder=['codex:codex','antigravity:antigravity'],quotaEstimates=[estimate],sources=[])
quotas[0].update(plan='plus',credits=dict(hasCredits=True,unlimited=False,balance='990.125'),creditsUpdatedAt=stamp)
dashboard['creditEstimates']=[dict(estimate,id='credit-preview',kind='credits',windowId='credits',windowName='Credits',status='active',reason='',weeklyValue=None,consumedCredits=10,valuePer500=120,valuePer1000=240)]
dashboard['creditEstimates'][0]['valuationMode']=''
task=dict(id='wake-preview',name='每日订阅唤醒',sourceId='codex-source',times=['08:00','13:30'],model='测试模型',effort='low',prompt='Hi. Reply only OK.',binary='')
wakeups=[dict(task=task,deployment=dict(task=task,deployedAt=stamp,enabled=True,state='deployed',timezone='CST +08:00',target='本机（模拟）',changed=False))]
# Optional 10-06 regression scenarios; the default preserves the quota fixture.
scenario = os.environ.get('AIEYES_UI_SCENARIO', '')
hosts = []
if scenario:
    settings['modelMappings'] = {'log-model-'+str(i):'provider/model-'+str(i) for i in range(30)}
    host = dict(id='preview-host', name='训练服务器', target='fixture.invalid', identityFile='', shell='/bin/bash', preCommand='', enabled=True, metrics=['cpu'], devices=[], details=[])
    settings['hosts'] = [host]
    settings['sources'][0]['hostId'] = host['id']
    hosts = [dict(id=host['id'], name=host['name'], sample=dict(timestamp=stamp, uptime=3600, load=[0.1], errors={}, cpu=[dict(id='cpu', utilization=42)]))]
    dashboard['quotaEstimates'] = []; dashboard['creditEstimates'] = []
    # Match usage_cache::date_bounds: at least seven trend days and 365 heatmap days,
    # including explicit zero aggregates for dates with no events.
    today = datetime.fromtimestamp(stamp).date()
    zero = dict(tokens={key: 0 for key in tokens}, total=0, cost=0, pricedTokens=0, events=0)
    def series(count):
        return [dict(deepcopy(usage if offset in (0, 2, 6) else zero), key=(today-timedelta(days=offset)).isoformat()) for offset in range(count-1, -1, -1)]
    dashboard['trendDays'] = series(7)
    dashboard['days'] = deepcopy(dashboard['trendDays'])
    dashboard['heatmap'] = series(365)
    dashboard['models'] = [dict(usage, key='test-model')]
    dashboard['modelOptions'] = ['test-model']
    dashboard['dayModels'] = [dict(day=day['key'], model='test-model', usage=usage) for day in dashboard['trendDays'] if day['events']]
    if scenario in ['compact', 'workspace']:
        GiB = 1024**3
        host.update(metrics=['cpu','memory','gpu','filesystems'],details=['gpuMemory','gpuThermals','fsAvailable','fsType','inodes'])
        hosts[0]['sample'].update(memory=dict(total=32*GiB,available=24*GiB),gpu=[dict(id='0',name='NVIDIA A100 80GB PCIe',utilization=87,memoryUsedMiB=61440,memoryTotalMiB=81920),dict(id='1',name='NVIDIA RTX 4090',utilization=0,memoryUsedMiB=0,memoryTotalMiB=24576)],filesystems=[dict(id='/',used=25*GiB,total=100*GiB,available=75*GiB,type='ext4'),dict(id='/data',used=0,total=GiB,available=GiB)])
        dashboard['quotaEstimates'] = [estimate,dict(estimate,id='gemini-preview',accountKey='antigravity:antigravity',groupId='Gemini Models',sourceIds=['antigravity-source'],windowName='Gemini Models · 5h')]
        dashboard['creditEstimates'] = [dict(estimate,id='credit-preview',kind='credits',valuationMode='',windowId='credits',windowName='Credits',status='active',weeklyValue=None,fiveHourValue=None,consumedCredits=10,valuePer1000=240)]
        if scenario == 'workspace':
            quotas.insert(1, dict(quotas[0], accountId='codex-team', sourceId='codex-team-source', name='团队订阅', plan='pro'))
            quotas.insert(2, dict(sourceId='claude-source',accountId='claude',provider='claude',name='Claude 工作账户',plan='Max',updatedAt=stamp,origin='live',windows=[window('claude:5h','5h',81,300),window('claude:7d','7d',38)]))
            quotas.append(dict(sourceId='deepseek-source',accountId='deepseek',provider='deepseek',name='DeepSeek API',updatedAt=stamp,origin='live',windows=[],balances=[dict(currency='CNY',total='230.56',granted='30.00',toppedUp='200.56')],isAvailable=True))
            settings['accounts'] = [dict(id=q['accountId'], provider=q['provider'], name=q['name'], quotaEnabled=True) for q in quotas]
            settings['sources'] = [dict(source(q['provider']), id=q['sourceId'], accountId=q['accountId']) for q in quotas]
    elif scenario == 'single':
        settings['sources'] = settings['sources'][:1]; settings['accounts'] = settings['accounts'][:1]; quotas = quotas[:1]
    elif scenario in ['multi', 'capacity']:
        quotas = [dict(quotas[0], accountId='account-'+str(i), sourceId='source-'+str(i), name='订阅账户 '+str(i+1)) for i in range(20 if scenario == 'capacity' else 5)]
        settings['accounts'] = [dict(id=q['accountId'], provider='codex', name=q['name'], quotaEnabled=True) for q in quotas]
        settings['sources'] = [dict(source('codex'), id=q['sourceId'], accountId=q['accountId'], name='日志 '+str(i+1)) for i,q in enumerate(quotas)]
        settings['hosts'] = [dict(host, id='host-'+str(i), name='训练服务器 '+str(i+1), metrics=['cpu','memory','gpu']) for i in range(5)]
        hosts = [dict(id=h['id'], name=h['name'], sample=dict(timestamp=stamp, uptime=3600, load=[0.1], errors={}, cpu=[dict(id='cpu',utilization=20+i*12)], memory=dict(total=16000000000,available=8000000000,cached=0,buffers=0,swapTotal=0,swapFree=0),gpu=[dict(id='0',utilization=40+i*10)])) for i,h in enumerate(settings['hosts'])]
        dashboard['quotaEstimates'] = [dict(estimate,accountKey='codex:account-0',sourceIds=['source-0'],sourceNames=['日志 1'])]
    elif scenario == 'long':
        long_name = '团队账户与训练服务器的长名称示例' * 4
        quotas[0]['name'] = long_name; settings['sources'][0]['name'] = long_name; settings['accounts'][0]['name'] = long_name
        usage.update(total=2400000000,cost=100000.25,pricedTokens=2400000000,tokens=dict(input=1500000000,output=300000000,cacheRead=500000000,cacheWrite=100000000,reasoning=0))
        dashboard['trendDays'] = [dict(usage,key=(today-timedelta(days=99-i)).isoformat()) for i in range(100)]
        dashboard['heatmap'] = [dict(usage,key=(today-timedelta(days=364-i)).isoformat()) for i in range(365)]
        dashboard['models'] = [dict(usage,key='provider/long-model-identifier-'+str(i),total=usage['total']/(i+1),cost=i+1) for i in range(12)]
        dashboard['modelOptions'] = [m['key'] for m in dashboard['models']]
        dashboard['dayModels'] = [dict(day=day['key'],model=m['key'],usage=m) for day in dashboard['trendDays'] for m in dashboard['models']]
    elif scenario == 'empty':
        settings['sources'] = []; settings['accounts'] = []; quotas = []
        dashboard['summary'] = dict(key='',tokens=dict(input=0,output=0,cacheRead=0,cacheWrite=0,reasoning=0),total=0,cost=0,pricedTokens=0,events=0)
        for key in ['trendDays','heatmap','models','dayModels','modelOptions']: dashboard[key] = []
    elif scenario == 'failure':
        for q in quotas: q['error'] = '连接失败：模拟账户凭据失效'
        hosts[0]['error'] = '连接失败：模拟 SSH 不可读取'
    # Shared server summary fixtures cover different card capacities and missing readings.
    if scenario in ['single', 'multi', 'long', 'capacity', 'layout']:
        for i, h in enumerate(settings['hosts']):
            h['metrics'] = ['cpu', 'memory', 'gpu', 'network']
            h['details'] = ['uptime', 'cpuTimes', 'memoryCache', 'swap', 'gpuMemory', 'gpuThermals', 'networkTotals', 'networkErrors']
            sample = hosts[i]['sample']
            sample.update(uptime=90061, cpu=[dict(id='cpu', utilization=42), dict(id='cpu0', utilization=75)],
                          memory=dict(total=32*1024**3, available=24*1024**3, cached=1024**3, buffers=0, swapTotal=0, swapFree=0),
                          network=[dict(id='eth0', rxBytes=3*1024**3, txBytes=1024**3, rxBytesPerSecond=1024, txBytesPerSecond=2048)])
            sample['gpu'] = [dict(id='0', name='NVIDIA RTX 4090', utilization=0, memoryUsedMiB=0, memoryTotalMiB=24576, temperature=35, powerWatts=20)]
            if scenario != 'single':
                sample['gpu'] += [dict(id='1', name='NVIDIA A100 80GB PCIe', utilization=87, memoryUsedMiB=61440, memoryTotalMiB=81920, temperature=68, powerWatts=270),
                                  dict(id='2', name='缺失读数的显卡', utilization=None, memoryUsedMiB=None, memoryTotalMiB=0)]
    if scenario == 'layout':
        for entry in hosts:
            entry['sample']['gpu'].append(dict(id='3', name='NVIDIA RTX 4090', utilization=30, memoryUsedMiB=4096, memoryTotalMiB=24576))
        settings['sources'].append(dict(source('zcode'),enabled=False))
        settings['agents']=[dict(provider=p,enabled=p!='zcode',machineIds=['local']) for p in ['codex','antigravity','zcode']]
        dashboard['automaticEstimateSummaries']=[dict(estimate,id='rolling-preview',kind='quota',samplingMode='rolling',status='active',sampleCount=12,lookbackDays=90,halfLifeDays=7,calculationNote='滚动估值 · 最近 90 天 · 权重每 7 天减半 · 12 个有效额度片段')]
    # Already-filtered reachable addresses, as the core returns them: IPv4 first, then IPv6.
    for i, entry in enumerate(hosts):
        entry['sample']['addresses'] = [dict(interface='eth0', family='ipv4', address='10.20.0.%d' % (11 + i))] + \
            ([dict(interface='eth1', family='ipv4', address='192.168.8.%d' % (21 + i))] if i == 0 else []) + \
            [dict(interface='eth0', family='ipv6', address='2001:db8:20::%x' % (0x11 + i))]
    dashboard['sources'] = [dict(src,status=dict(updatedAt=stamp,error='模拟读取失败' if scenario == 'failure' else None)) for src in settings['sources']]
    dashboard['quotas'] = quotas
    dashboard['quotaOrder'] = [q['provider']+':'+q['accountId'] for q in quotas]
if scenario == 'api':
    api_source=settings['sources'][0]
    settings['codexApis']=[dict(id='fixture-api',sourceId=api_source['id'],name='Responses API · 团队接口',baseUrl='https://api.example.invalid/v1',model='test-model',effort='low',proxy=dict(mode='direct',url=''),prices=[price],revision='fixture-revision')]
    dashboard['billingSummary']=dict(apiCost=12.45,apiTokens=1000000,apiPricedTokens=950000,apiHistoryTokens=980000,apiUnmeteredTokens=20000,subscriptionEquivalentCost=34.56,subscriptionTokens=2200000,subscriptionPricedTokens=2200000,unknownTokens=1500,incompleteRequests=2,currency='USD')
scan = [dict(id=src['id'], error='连接失败：模拟日志不可读取') for src in settings['sources']] if scenario == 'failure' else []
network=dict(testedAt=stamp,mode='system',averageMs=73,status='ok',sites=[dict(url='https://api.github.com/rate_limit',latencyMs=60,error=None),dict(url='https://openrouter.ai',latencyMs=86,error=None)])
sessions=dict(sessions=[],sources=[],unavailable=scenario=='failure')
if scenario == 'workspace':
    sessions['sessions'] = [dict(id='preview-'+p,source=p,provider=p,machine='本机',machineId='local',sourceId=p+'-source',phase=phase,updatedAt=stamp) for p,phase in [('codex','needsInput'),('claude','working')]]
statuses = [dict(accountKey=a['provider']+':'+a['id'],sourceId=s['id'],machineId=s.get('hostId') or 'local',current=i == 0 and s.get('accountId') == a['id'],credential=s.get('accountId') == a['id'],checkedAt=stamp) for i,a in enumerate(settings['accounts']) for s in settings['sources'] if s['provider']==a['provider']]
# One hour of minute history per server, ending at the current minute. Minutes 22 to 30 are absent
# (a pause in sampling) and minutes 36 to 40 carry no GPU reading, so a trend line shows both as breaks.
def host_history():
    end = int(time.time()) // 60 * 60
    minutes = []
    for i in range(60):
        if 22 <= i < 31: continue
        cpu = 28 + 18 * math.sin(i / 6) + (max(0, i - 44) * 3.2)
        minutes.append(dict(t=end - (59 - i) * 60, cpu=cpu, cpuMax=min(100, cpu + 14), memory=52 + i * 0.35, gpu=None if 36 <= i < 41 else 55 + 35 * math.sin(i / 4)))
    return dict(hosts=[dict(id=h['id'], name=h['name'], minutes=minutes) for h in hosts])
# The browser and native renderer consume exactly the same synthetic data.
if '--fixture' in sys.argv:
    print(json.dumps(dict(settings=settings, dashboard=dashboard, prices=[price], hosts=hosts, wakeups=wakeups, accountStatuses=statuses, network=network, scan=scan, hostHistory=host_history())))
    sys.exit(0)
for line in sys.stdin:
    r=json.loads(line)
    if r['method'] == 'dashboard' and r.get('params', {}).get('model') == 'ui-filter-failure':
        print(json.dumps(dict(jsonrpc='2.0', id=r['id'], error=dict(code=-32000, message='模拟筛选查询失败'))), flush=True)
        continue
    result={'accounts.status.get':statuses,'accounts.status.refresh':next((v for v in statuses if v['accountKey']==r.get('params',{}).get('accountKey') and v['sourceId']==r.get('params',{}).get('sourceId')),{}),'accounts.cleanup.list':[],'accounts.deployments.sync':{'failedTasks':[]},'accounts.deletion.preview':{'tasks':[]},'settings.get':settings,'dashboard':dashboard,'dashboard.summary':dashboard,'prices.list':[price],'sessions.list':sessions,'wakeups.list':wakeups,'sources.scan':scan,'quotas.refresh':quotas,'hosts.sample':hosts,'network.test':network,'network.status':network}.get(r['method'],{})
    if r['method']=='hosts.history': result=host_history()
    if r['method']=='codexApi.status': result=dict(configRevision='fixture-config',defaultProvider='aieyes_api_fixture-api_fixture-revision',installed=True,ready=True)
    print(json.dumps(dict(jsonrpc='2.0',id=r['id'],result=result)),flush=True)
