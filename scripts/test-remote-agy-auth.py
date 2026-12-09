#!/usr/bin/env python3
"""Tests for scripts/remote_agy_auth.py (isolated temp HOME, never touches host Keychain)."""
from __future__ import annotations
import base64
import json
import os
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "scripts" / "remote_agy_auth.py"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def make_jwt(sub: str, email: str) -> str:
    header = b64url(b'{"alg":"RS256","typ":"JWT"}')
    payload = b64url(json.dumps({"iss": "https://accounts.google.com", "sub": sub, "email": email, "email_verified": True}).encode())
    return f"{header}.{payload}.sig"


def make_cred(sub: str, email: str, access: str, refresh: str) -> dict:
    return {
        "auth_method": "consumer",
        "id_token": make_jwt(sub, email),
        "id_token_email": email,
        "token": {
            "access_token": access,
            "refresh_token": refresh,
            "token_type": "Bearer",
            "expiry": "2099-01-01T00:00:00Z",
        },
    }


def call_helper(location: dict, method: str, params: dict, env_extra: dict | None = None) -> dict:
    env = os.environ.copy()
    env["AIEYES_AGY_FORCE_FILE_STORE"] = "1"
    if env_extra:
        env.update(env_extra)
    request = {
        "version": 1,
        "location": location,
        "method": method,
        "params": params,
    }
    proc = subprocess.run(
        [sys.executable, str(HELPER), json.dumps(request)],
        text=True,
        capture_output=True,
        env=env,
        timeout=20,
    )
    assert proc.returncode == 0, f"helper exited {proc.returncode}: stderr={proc.stderr!r} stdout={proc.stdout!r}"
    # Verify secrets never appear on stdout.
    assert "1//refresh-" not in proc.stdout, "refresh token leaked in stdout!"
    assert "ya29." not in proc.stdout, "access token leaked in stdout!"
    line = [l for l in proc.stdout.splitlines() if l.strip()][-1]
    resp = json.loads(line)
    assert resp.get("version") == 1, resp
    return resp


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp).resolve()
        agy_root = base / ".gemini" / "antigravity-cli"
        agy_root.mkdir(parents=True)
        tok_file = agy_root / "antigravity-oauth-token"
        legacy_file = base / ".gemini" / "antigravity-oauth-token"

        mock_agy = base / "mock-agy"
        mock_agy.write_text(
            """#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
if "--version" in args:
    print("antigravity-cli 1.5.24-remote-test")
    sys.exit(0)
if "usage" in args and "--json" in args:
    assert os.environ.get("AGY_CLI_FORCE_FILE_TOKEN_STORAGE") == "true"
    p = pathlib.Path(os.environ["HOME"]) / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
    raw = json.loads(p.read_text())
    if raw["token"]["access_token"] == "ya29.b-v1":
        raw["token"]["access_token"] = "ya29.b-refreshed"
        p.write_text(json.dumps(raw))
    print(json.dumps({
        "status": "SUCCESS",
        "command": {
            "name": "usage",
            "data": {
                "groups": [{"name": "Gemini Models", "buckets": [{"id": "5h", "name": "5h", "window": "5h", "remainingFraction": 0.8, "resetTime": "2099-01-01T05:00:00Z"}]}]
            }
        }
    }))
    sys.exit(0)
sys.exit(1)
""",
            encoding="utf-8",
        )
        mock_agy.chmod(mock_agy.stat().st_mode | stat.S_IXUSR)

        location = {"path": str(agy_root), "binary": str(mock_agy), "proxy": {"mode": "direct", "url": ""}}
        env = {"HOME": str(base)}

        # 1. Enable vault.
        res = call_helper(location, "enable", {}, env)
        assert "error" not in res, res
        assert res["result"]["homeId"]

        # 2. Adopt Account A and Account B.
        cred_a = make_cred("sub-a", "alice@example.test", "ya29.a-v1", "1//refresh-a")
        cred_b = make_cred("sub-b", "bob@example.test", "ya29.b-v1", "1//refresh-b")
        tok_file.write_text(json.dumps(cred_a), encoding="utf-8")
        adopted_a = call_helper(location, "adopt", {}, env)
        assert "error" not in adopted_a, adopted_a
        pid_a = adopted_a["result"]["profile"]["id"]

        tok_file.write_text(json.dumps(cred_b), encoding="utf-8")
        adopted_b = call_helper(location, "adopt", {}, env)
        assert "error" not in adopted_b, adopted_b
        pid_b = adopted_b["result"]["profile"]["id"]

        # Put A back as active, then query quota for inactive B.
        tok_file.write_text(json.dumps(cred_a), encoding="utf-8")
        quota_b = call_helper(location, "quota", {"profileId": pid_b}, env)
        assert "error" not in quota_b, quota_b
        assert quota_b["result"]["command"]["name"] == "usage"
        # Refreshed token for B must be written back to B's vault file.
        b_vault = json.loads((agy_root / ".aieyes" / "accounts" / pid_b / "credential.json").read_text())
        assert b_vault["token"]["access_token"] == "ya29.b-refreshed"
        # Active file must still be A.
        assert json.loads(tok_file.read_text())["id_token_email"] == "alice@example.test"

        # 3. Simulate A refreshing active token, then switch A -> B.
        cred_a_fresh = make_cred("sub-a", "alice@example.test", "ya29.a-fresh", "1//refresh-a")
        tok_file.write_text(json.dumps(cred_a_fresh), encoding="utf-8")
        prep = call_helper(location, "switch.prepare", {"profileId": pid_b}, env)
        assert "error" not in prep, prep
        assert prep["result"]["fastSwitch"] is True
        op_id = prep["result"]["operationId"]

        commit = call_helper(
            location,
            "switch.commit",
            {"operationId": op_id, "closeProcesses": True, "captureQuotaBoundary": True},
            env,
        )
        assert "error" not in commit, commit
        assert commit["result"]["status"] == "succeeded"
        assert commit["result"].get("previousQuota", {}).get("command", {}).get("name") == "usage", commit
        assert isinstance(commit["result"].get("previousQuotaAt"), int), commit
        # Active store is now B with refreshed token; A's vault got fresh writeback.
        assert json.loads(tok_file.read_text())["token"]["access_token"] == "ya29.b-refreshed"
        a_vault = json.loads((agy_root / ".aieyes" / "accounts" / pid_a / "credential.json").read_text())
        assert a_vault["token"]["access_token"] == "ya29.a-fresh"

        # 4. Split-brain conflicting files report activeError cleanly.
        legacy_file.write_text(json.dumps(cred_a_fresh), encoding="utf-8")
        inspected = call_helper(location, "inspect", {}, env)
        assert "error" not in inspected, inspected
        assert inspected["result"]["activeError"] and "多个不同" in inspected["result"]["activeError"]
        legacy_file.unlink()

        # 5. Removing active profile B is rejected; removing inactive profile A succeeds.
        rem_active = call_helper(location, "profiles.remove", {"profileId": pid_b}, env)
        assert "error" in rem_active and "不能移除日常使用中的账户" in rem_active["error"], rem_active
        rem_inactive = call_helper(location, "profiles.remove", {"profileId": pid_a}, env)
        assert "error" not in rem_inactive and rem_inactive["result"]["removed"] is True, rem_inactive
        listed = call_helper(location, "profiles.list", {}, env)
        assert len(listed["result"]["profiles"]) == 1
        assert listed["result"]["profiles"][0]["id"] == pid_b

    # 6. Desktop Client root (~/.gemini/antigravity) with jetski-standalone-oauth-token and no CLI.
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp).resolve()
        desk_root = base / ".gemini" / "antigravity"
        desk_root.mkdir(parents=True)
        standalone_tok = base / ".gemini" / "jetski-standalone-oauth-token"
        cred_d1 = make_cred("sub-d1", "desk1@example.test", "ya29.d1", "1//d1")
        cred_d2 = make_cred("sub-d2", "desk2@example.test", "ya29.d2", "1//d2")
        standalone_tok.write_text(json.dumps(cred_d1), encoding="utf-8")
        loc = {"path": str(desk_root), "binary": str(base / "missing-agy"), "proxy": {"mode": "direct", "url": ""}}
        env = {"HOME": str(base)}
        insp = call_helper(loc, "inspect", {}, env)
        assert "error" not in insp, insp
        assert insp["result"]["cliAvailable"] is False
        assert insp["result"]["desktopAvailable"] is True
        a1 = call_helper(loc, "adopt", {}, env)
        assert "error" not in a1, a1
        p1 = a1["result"]["profile"]["id"]
        standalone_tok.write_text(json.dumps(cred_d2), encoding="utf-8")
        a2 = call_helper(loc, "adopt", {}, env)
        assert "error" not in a2, a2
        prep = call_helper(loc, "switch.prepare", {"profileId": p1}, env)
        assert "error" not in prep, prep
        commit = call_helper(loc, "switch.commit", {"operationId": prep["result"]["operationId"], "closeProcesses": True}, env)
        assert "error" not in commit and commit["result"]["status"] == "succeeded", commit
        assert json.loads(standalone_tok.read_text())["id_token_email"] == "desk1@example.test"

    print("remote_agy_auth.py tests passed")


if __name__ == "__main__":
    main()
