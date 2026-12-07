#!/usr/bin/env python3
"""Deterministic product-preview RPC. Never reads user data or contacts providers."""
import copy
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
from datetime import date, timedelta

ROOT = Path(__file__).resolve().parents[2]
STAMP = 1792584060
LANGUAGE = os.environ.get("AIEYES_LANGUAGE", "en")
if LANGUAGE not in ("en", "zh-CN"): raise ValueError("Unsupported preview language")
env = dict(os.environ, AIEYES_UI_SCENARIO="workspace", AIEYES_UI_STAMP=str(STAMP))
data = json.loads(subprocess.check_output([sys.executable, str(ROOT / "scripts/preview-quota-core.py"), "--fixture"], env=env))
settings, dashboard = data["settings"], data["dashboard"]
for key in ["accounts", "sources"]:
    settings[key] = [r for r in settings[key] if r["provider"] != "deepseek"]
dashboard["quotas"] = [q for q in dashboard["quotas"] if q["provider"] != "deepseek"]
names = {"codex": "Personal workspace", "codex-team": "Studio workspace", "claude": "Claude workspace", "antigravity": "Gemini workspace", "deepseek": "DeepSeek API"}
if LANGUAGE == "zh-CN":
    names.update({"codex":"个人工作区","codex-team":"团队工作区","claude":"Claude 工作区","antigravity":"Gemini 工作区"})
for account in settings["accounts"]:
    account["name"] = names[account["id"]]
for source in settings["sources"]:
    source.update(name=names[source["accountId"]], path="/demo/agents/" + source["provider"])
    if source["provider"] == "antigravity":
        source["hostId"] = "preview-host"
for quota in dashboard["quotas"]:
    quota["name"] = names[quota["accountId"]]
    for window in quota["windows"]:
        window["resetsAt"] = STAMP + (7200 if window["windowMinutes"] == 300 else 259200)
settings.update(appearance=dict(language=LANGUAGE, theme="dark", accent="indigo", chartPalette="classic", chartContrast="high"), localDeviceName="Mac Studio", panelQuotaAccounts=["codex:codex", "claude:claude", "antigravity:antigravity"], panelQuotaSelectionMode="manual")
providers = json.loads((ROOT / "docs/core-contracts.json").read_text())["providers"]
settings["agents"] = [dict(provider=p["id"], enabled=p["id"] in {"codex", "claude", "antigravity", "opencode", "kimi", "pi"}, machineIds=["local", "preview-host"] if p["id"] in {"codex", "claude", "antigravity"} else ["local"]) for p in providers]
settings["codexApis"] = [dict(id="demo-api", sourceId="codex-source", name="Studio Responses API", baseUrl="https://api.example.invalid/v1", model="gpt-5.1-codex", effort="medium", revision="preview", prices=[])]
host = settings["hosts"][0]
host.update(name="GPU Lab", target="gpu-lab.example.invalid", metrics=["cpu", "memory", "gpu", "filesystems", "disk", "network"], details=["gpuMemory", "gpuThermals", "fsAvailable", "diskIops", "networkTotals"])
GiB = 1024 ** 3
sample = data["hosts"][0]["sample"]
sample.update(timestamp=STAMP, uptime=527040, load=[1.4, 1.2, 0.9], cpu=[dict(id="cpu", utilization=42)], memory=dict(total=128*GiB, available=77*GiB, cached=12*GiB, buffers=GiB, swapTotal=0, swapFree=0), gpu=[dict(id="0", name="NVIDIA A100 80GB", utilization=76, memoryUsedMiB=56320, memoryTotalMiB=81920, temperature=64, powerWatts=236), dict(id="1", name="NVIDIA RTX 4090", utilization=34, memoryUsedMiB=8192, memoryTotalMiB=24576, temperature=52, powerWatts=147)], filesystems=[dict(id="/", used=82*GiB, total=256*GiB, available=174*GiB, type="ext4"), dict(id="/datasets", used=1280*GiB, total=2048*GiB, available=768*GiB, type="ext4")], disk=[dict(id="nvme0n1", readBytesPerSecond=82*1024**2, writeBytesPerSecond=24*1024**2, readsPerSecond=340, writesPerSecond=120, busyPercent=28)], network=[dict(id="eth0", rxBytes=48*GiB, txBytes=12*GiB, rxBytesPerSecond=8*1024**2, txBytesPerSecond=2*1024**2)])

def usage(total, cost, key=""):
    return dict(key=key, total=total, cost=cost, pricedTokens=total, events=max(1, total//28000), tokens=dict(input=int(total*.42), output=int(total*.18), cacheRead=int(total*.36), cacheWrite=int(total*.04), reasoning=0))

models = [("gpt-5.1-codex", .46, 17.82), ("claude-sonnet-4.5", .34, 24.63), ("gemini-2.5-pro", .20, 6.31)]
dashboard["summary"] = usage(2840000, 48.76)
dashboard["models"] = [usage(int(2840000*ratio), cost, key) for key, ratio, cost in models]
dashboard["modelOptions"] = [m[0] for m in models]
today = date(2026, 10, 21)
dashboard["heatmap"] = [usage(0 if i%11 == 0 else 120000+(i*71239)%2800000, round(2+(i%23)*1.7, 2), (today-timedelta(days=364-i)).isoformat()) for i in range(365)]
dashboard["trendDays"] = [usage(total, round(total*.00001717, 2), (today-timedelta(days=6-i)).isoformat()) for i,total in enumerate([1240000, 1850000, 1560000, 2310000, 1980000, 2570000, 2840000])]
# Today so far against all of yesterday, as the analysis KPIs show it.
side = lambda day, total, cost, records: dict(start=day, end=day, total=total, cost=cost, pricedTokens=total, recordCount=records, pricingComplete=True)
dashboard["comparison"] = dict(current=side(today.isoformat(), 2840000, 48.76, 1840), previous=side((today-timedelta(days=1)).isoformat(), 2570000, 44.13, 1712), currentOpen=True)
dashboard["dayModels"] = [dict(day=day["key"], model=key, usage=usage(int(day["total"]*ratio), round(day["cost"]*ratio, 2))) for day in dashboard["trendDays"] for key,ratio,_ in models]
dashboard["sources"] = [dict(source, status=dict(updatedAt=STAMP)) for source in settings["sources"]]
for record in dashboard["quotaEstimates"] + dashboard["creditEstimates"]:
    record.update(sourceNames=["Personal workspace"], calculationNote="Rolling estimate · 12 observed quota windows", totalTokens=2840000, pricedTokens=2840000, cost=48.76)
for record in dashboard["quotaEstimates"]:
    if record["accountKey"] == "codex:codex":
        record.update(fiveHourValue=7.1, weeklyValue=43.2, weeklyDirectValue=43.2, weeklyRatioValue=43.2,
                      cost=.852, totalTokens=50000, pricedTokens=50000)
        record["capacity"].update(ratio=43.2/7.1, weeklyPercent=.852/43.2*100)
for record in dashboard["creditEstimates"]:
    if record["accountKey"] == "codex:codex":
        record.update(valuePer1000=40, cost=.4, totalTokens=25000, pricedTokens=25000,
                      weeklyDirectValue=None, weeklyRatioValue=None)
for row in data["wakeups"]:
    row["task"].update(name="Morning workspace", times=["08:30", "13:30"], model="gpt-5.1-codex", effort="medium")
    row["deployment"].update(task=row["task"], target="Local device", timezone="UTC+08:00")
local_label = "本机" if LANGUAGE == "zh-CN" else "Local device"
session_meta = {
    "codex": ("/demo/projects/aieyes-web", 192000, dict(sessionTokens=148200, turnTokens=24600, turnOutputTokens=4120, outputTokensPerSecond=86.0, measuredOutputTokensPerSecond=86.0, session=dict(input=58400, output=16200, cacheRead=68200, cacheWrite=5400), turn=dict(input=11200, output=4120, cacheRead=8400, cacheWrite=880))),
    "claude": ("/demo/projects/api-gateway", 754000, dict(sessionTokens=214500, turnTokens=31800, turnOutputTokens=5240, outputTokensPerSecond=72.0, measuredOutputTokensPerSecond=72.0, session=dict(input=82100, output=28900, cacheRead=94300, cacheWrite=9200), turn=dict(input=14600, output=5240, cacheRead=10800, cacheWrite=1160))),
    "antigravity": ("/srv/train/vision-lab", 67000, dict(sessionTokens=96400, turnTokens=18200, turnOutputTokens=2980, outputTokensPerSecond=94.0, measuredOutputTokensPerSecond=94.0, session=dict(input=39200, output=11800, cacheRead=41600, cacheWrite=3800), turn=dict(input=8100, output=2980, cacheRead=6400, cacheWrite=720))),
}
data["sessions"] = dict(
    sessions=[
        dict(
            id="preview-" + provider,
            sourceId=provider + "-source",
            source=label,
            provider=provider,
            machine="GPU Lab" if provider == "antigravity" else local_label,
            machineId="preview-host" if provider == "antigravity" else "local",
            phase=phase,
            updatedAt=STAMP,
            workspace=session_meta[provider][0],
            turnStartedAt=STAMP * 1000 - session_meta[provider][1],
            usage=session_meta[provider][2],
            inputKind="approval" if phase == "needsInput" else None,
        )
        for provider, label, phase in [
            ("codex", names["codex"], "working"),
            ("claude", names["claude"], "needsInput"),
            ("antigravity", names["antigravity"], "tool"),
        ]
    ],
    sources=[],
    warnings=[],
    unavailable=False,
    digimon=None,
)
data["network"] = dict(testedAt=STAMP, mode="system", averageMs=32, status="ok", sites=[dict(url="https://api.github.com", latencyMs=32)])
data["prices"] = [dict(id=key, name=key, input=.000003, output=.000015, cacheRead=.0000003, cacheWrite=.000003, fetchedAt=STAMP) for key,_,_ in models]
sprite = ROOT / ".local/website/pet-sheet.png"
data["petLibrary"] = {"pets": [], "warnings": []}
data["digimonStatus"] = {
    "enabled": True,
    "lineId": "agumon",
    "lineName": "亚古兽进化系",
    "lineNameEn": "Agumon Line",
    "availableLines": [
        {
            "id": "agumon",
            "name": "亚古兽进化系",
            "nameEn": "Agumon Line",
            "description": "黑球兽 → 滚球兽 → 亚古兽 → 暴龙兽 → 机械暴龙兽 → 战斗暴龙兽 → 战斗暴龙兽X",
            "descriptionEn": "Botamon → Koromon → Agumon → Greymon → MetalGreymon → WarGreymon → WarGreymon X",
        }
    ],
    "alwaysShowProgress": True,
    "previewStage": None,
    "startedAt": STAMP - 86400 * 14,
    "lifetimeTokens": 580_000_000,
    "naturalStageIndex": 1,
    "evolvedStageIndex": 1,
    "reachableStageIndex": 1,
    "activeStageIndex": 1,
    "canEvolve": False,
    "pendingEvolutions": 0,
    "overflowTokens": 0,
    "stageId": "koromon",
    "stageName": "滚球兽",
    "stageNameEn": "Koromon",
    "stageLevel": "幼年期Ⅱ",
    "stageLevelEn": "Baby II",
    "accentHex": "#F472B6",
    "currentThreshold": 300_000_000,
    "nextThreshold": 1_000_000_000,
    "nextStageName": "亚古兽",
    "nextStageNameEn": "Agumon",
    "nextStageLevel": "成长期",
    "nextStageLevelEn": "Rookie",
    "tokensInStage": 280_000_000,
    "tokensToNext": 420_000_000,
    "progress": 0.40,
    "isMaxStage": False,
    "skills": {
        "working": "泡泡",
        "workingEn": "Bubble Blow",
        "tool": "滚球撞击",
        "toolEn": "Koromon Tackle",
        "thinking": "",
        "thinkingEn": "",
    },
    "stages": [
        {
            "index": 0, "stageId": "botamon", "name": "黑球兽", "nameEn": "Botamon",
            "level": "幼年期Ⅰ", "levelEn": "Baby I", "threshold": 0, "accentHex": "#F5B82E",
            "unlocked": True, "active": False,
            "skills": {"working": "酸性泡泡", "workingEn": "Acid Bubbles", "tool": "酸性泡泡连吐", "toolEn": "Bubble Barrage", "thinking": "", "thinkingEn": ""},
        },
        {
            "index": 1, "stageId": "koromon", "name": "滚球兽", "nameEn": "Koromon",
            "level": "幼年期Ⅱ", "levelEn": "Baby II", "threshold": 300_000_000, "accentHex": "#F472B6",
            "unlocked": True, "active": True,
            "skills": {"working": "泡泡", "workingEn": "Bubble Blow", "tool": "滚球撞击", "toolEn": "Koromon Tackle", "thinking": "", "thinkingEn": ""},
        },
        {
            "index": 2, "stageId": "agumon", "name": "亚古兽", "nameEn": "Agumon",
            "level": "成长期", "levelEn": "Rookie", "threshold": 1_000_000_000, "accentHex": "#F59E0B",
            "unlocked": False, "active": False,
            "skills": {"working": "小型火焰", "workingEn": "Baby Flame", "tool": "利爪斩击", "toolEn": "Sharp Claw", "thinking": "", "thinkingEn": ""},
        },
        {
            "index": 3, "stageId": "greymon", "name": "暴龙兽", "nameEn": "Greymon",
            "level": "成熟期", "levelEn": "Champion", "threshold": 2_500_000_000, "accentHex": "#EA580C",
            "unlocked": False, "active": False,
            "skills": {"working": "超级火焰", "workingEn": "Mega Flame", "tool": "巨角冲撞", "toolEn": "Great Antler", "thinking": "", "thinkingEn": ""},
        },
        {
            "index": 4, "stageId": "metalgreymon", "name": "机械暴龙兽", "nameEn": "MetalGreymon",
            "level": "完全体", "levelEn": "Ultimate", "threshold": 5_500_000_000, "accentHex": "#8B5CF6",
            "unlocked": False, "active": False,
            "skills": {"working": "千兆破坏炮", "workingEn": "Giga Destroyer", "workingAlt": "千兆风暴", "workingAltEn": "Giga Storm", "workingAll": ["千兆破坏炮", "千兆风暴"], "workingAllEn": ["Giga Destroyer", "Giga Storm"], "tool": "三叉戟臂", "toolEn": "Trident Arm", "thinking": "", "thinkingEn": ""},
        },
        {
            "index": 5, "stageId": "wargreymon", "name": "战斗暴龙兽", "nameEn": "WarGreymon",
            "level": "究极体", "levelEn": "Mega", "threshold": 10_000_000_000, "accentHex": "#EAB308",
            "unlocked": False, "active": False,
            "skills": {"working": "盖亚能量炮", "workingEn": "Gaia Force", "workingAlt": "恐龙克星", "workingAltEn": "Dramon Killer", "workingAll": ["盖亚能量炮", "恐龙克星"], "workingAllEn": ["Gaia Force", "Dramon Killer"], "tool": "战斗龙卷风", "toolEn": "Brave Tornado", "thinking": "", "thinkingEn": ""},
        },
        {
            "index": 6, "stageId": "wargreymon-x", "name": "战斗暴龙兽X", "nameEn": "WarGreymon X",
            "level": "究极体·X", "levelEn": "Mega X", "threshold": 15_000_000_000, "accentHex": "#0EA5E9",
            "unlocked": False, "active": False,
            "skills": {"working": "盖亚能量炮 ZERO", "workingEn": "Gaia Force ZERO", "workingAlt": "波塞冬能量炮", "workingAltEn": "Poseidon Force", "workingAll": ["盖亚能量炮 ZERO", "波塞冬能量炮", "后爆发"], "workingAllEn": ["Gaia Force ZERO", "Poseidon Force", "Afterburst"], "tool": "战斗龙卷风", "toolEn": "Brave Tornado", "thinking": "", "thinkingEn": ""},
        },
    ],
}
if sprite.exists():
    info = json.loads((sprite.parent / "pet-info.json").read_text())
    lib_sprite = sprite.parent / "pet-library-sheet.png"
    lib_pet = dict(
        id="digimon-agumon-koromon",
        displayName="滚球兽" if LANGUAGE == "zh-CN" else "Koromon",
        contentHash="preview-digimon-koromon-lib",
        spritePath=str(lib_sprite if lib_sprite.exists() else sprite),
        spriteVersionNumber=1,
        rows=4 if lib_sprite.exists() else info.get("rows", 9),
        columns=6 if lib_sprite.exists() else info.get("columns", 8),
        cellWidth=192 if lib_sprite.exists() else info.get("cellWidth", info["width"] // 8),
        cellHeight=208 if lib_sprite.exists() else info.get("cellHeight", info["height"] // 9),
        libraryId="preview-digimon-koromon",
        creator="Aieyes",
        source="数码兽 · 亚古兽进化系" if LANGUAGE == "zh-CN" else "Digimon Agumon Line",
        importedAt="2026-12-06T12:00:00Z",
    )
    pet = dict(
        id="digimon-agumon-koromon",
        displayName="滚球兽" if LANGUAGE == "zh-CN" else "Koromon",
        contentHash="preview-digimon-koromon",
        spritePath=str(sprite),
        spriteVersionNumber=1,
        rows=info.get("rows", 9),
        columns=info.get("columns", 8),
        cellWidth=info.get("cellWidth", info["width"] // 8),
        cellHeight=info.get("cellHeight", info["height"] // 9),
        anchorWidth=info.get("anchorWidth", 192),
        anchorHeight=info.get("anchorHeight", 208),
        anchorX=info.get("anchorX", 0),
        anchorY=info.get("anchorY", 48),
        rowFrames=info.get("rowFrames", [6] * 9),
        rowDurationsMs=info.get("rowDurationsMs", []),
        libraryId="preview-digimon-koromon",
        creator="Aieyes",
        source="数码兽 · 亚古兽进化系" if LANGUAGE == "zh-CN" else "Digimon Agumon Line",
        importedAt="2026-12-06T12:00:00Z",
    )
    data["petLibrary"] = dict(pets=[lib_pet], selectedLibraryId=lib_pet["libraryId"], warnings=[])
    data["petAsset"] = dict(pet=pet, imageDataUrl="data:image/png;base64," + base64.b64encode(sprite.read_bytes()).decode())
data["hostHistory"] = {"hosts": [{"id": h["id"], "points": [{"timestamp": STAMP - (11 - i) * 60, "cpu": max(5, min(95, (h["sample"]["cpu"][0]["utilization"] if h.get("sample", {}).get("cpu") else 30) + ((i * 7) % 11 - 5))), "memory": 40 + (i % 5), "gpu": max(5, min(98, (h["sample"]["gpu"][0]["utilization"] if h.get("sample", {}).get("gpu") else 0) + ((i * 5) % 9 - 4))) if h.get("sample", {}).get("gpu") else None} for i in range(12)]} for h in data["hosts"]]}
if "--fixture" in sys.argv:
    print(json.dumps(data)); sys.exit(0)
rpc = {
    "hello": {"version": "preview", "runtimeInvalidations": True, "hostMonitoring": True},
    "settings.get": settings,
    "dashboard": dashboard,
    "dashboard.summary": dashboard,
    "dashboard.status": dashboard,
    "prices.list": data["prices"],
    "hosts.sample": data["hosts"],
    "hosts.monitor.configure": {"rows": data["hosts"], "inFlight": [], "pending": [], "sampleSession": "preview", "version": 1, "paused": False},
    "hosts.monitor.refresh": {"rows": data["hosts"], "inFlight": [], "pending": [], "sampleSession": "preview", "version": 1, "paused": False},
    "hosts.history": data["hostHistory"],
    "wakeups.list": data["wakeups"],
    "quotas.refresh": dashboard["quotas"],
    "quotas.schedule": {"nextDueAt": STAMP + 300},
    "sessions.list": data["sessions"],
    "sessions.interaction.status": {"enabled": True, "terminalAdapter": True},
    "sources.scan": [],
    "accounts.status.get": data["accountStatuses"],
    "accounts.status.refreshBatch": data["accountStatuses"],
    "accounts.status.refresh": data["accountStatuses"][0] if data["accountStatuses"] else {},
    "accounts.cleanup.list": [],
    "accounts.targets": [],
    "network.status": data["network"],
    "network.test": data["network"],
    "pets.list": data["petLibrary"],
    "pets.current": data.get("petAsset", {}),
    "pets.digimon.status": data["digimonStatus"],
    "pets.digimon.asset": data.get("petAsset", {}),
    "channels.status": {"enabled": False, "appId": "", "hasSecret": False, "revision": 0, "paired": False, "allowTerminal": False, "connection": {"state": "disabled"}, "pending": 0, "undelivered": 0},
    "channels.sessions": {"sessions": []},
    "channels.commands": {"commands": []},
    "operations.status": {"busy": False, "operations": []},
    "quotaResetNotifications.take": [],
    "hostAlerts.take": [],
    "settings.patch": settings,
    "accounts.deployments.sync": {"failedTasks": []},
    "codexApi.status": {"configRevision": "preview", "installed": True, "ready": True},
    "codexAuth.inspect": {"profiles": [], "processes": [], "storageMode": "file", "warnings": []},
    "agyAuth.inspect": {"authenticated": False, "workspaces": [], "warnings": []},
}
rpc["wakeups.status"] = dict(installed=True, enabled=True, timezone="UTC+08:00", nextRunAt=1792629000, history=[dict(startedAt=1792542600, endedAt=1792542602, status="success", model="gpt-5.1-codex", effort="medium", message="Completed")])
for line in sys.stdin:
    request = json.loads(line)
    print(json.dumps(dict(jsonrpc="2.0", id=request["id"], result=copy.deepcopy(rpc.get(request["method"], {})))), flush=True)
