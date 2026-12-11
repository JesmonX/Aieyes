#!/usr/bin/env python3
"""定期用 agy 回答科普问题，每轮新建会话并保存结果。

示例：./agy-audit-retry.py --max-duration 2h --retry-delay 5s 15s
AnyRouter 非流式：./agy-audit-retry.py --profile any-edge4 --once
默认每个模型 API 请求最多重试 2 次，脚本循环运行直到中断。
"""

import argparse
import datetime
import json
import math
import os
from pathlib import Path
import random
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request


NONSTREAM_PROFILES = {
    "any2": "any2",
    "any-edge2": "any-edge2-22521090",
    "any-edge3": "any-edge3-3210102172",
    "any-edge4": "any-edge4-wargreymon",
}

QUESTIONS = (
    "为什么日出和日落时天空常常呈红色？",
    "雨后为什么有时能看到两道彩虹？",
    "朝霞和极光的成因有什么区别？",
    "为什么雪花通常具有六重对称？",
    "雷声为什么往往比闪电晚到？",
    "为什么地球上会有四季？",
    "为什么月亮总是大致以同一面朝向地球？",
    "为什么宇航员在空间站里会失重？",
    "为什么冰通常浮在水面上？",
    "高压锅为什么能更快煮熟食物？",
    "为什么金属摸起来常比木头凉？",
    "肥皂泡为什么会出现彩色条纹？",
    "切开的苹果为什么会变褐色？",
    "为什么盐能帮助冰融化？",
    "救护车经过时警笛音调为什么会变化？",
    "光纤为什么可以传输光信号？",
    "电磁炉为什么需要合适的锅具？",
    "为什么静电能吸起小纸屑？",
    "为什么仙人掌能适应干旱环境？",
    "萤火虫怎样发光？",
    "鸭子的羽毛为什么不容易被水浸透？",
    "章鱼怎样改变身体的颜色？",
    "为什么鱼在水中能获得氧气？",
    "嗅觉为什么会影响我们感受到的食物风味？",
)


def duration(value):
    match = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([smhd]?)", value.strip().lower())
    if not match:
        raise argparse.ArgumentTypeError("时间格式示例：0、5s、20m、2h、1d")
    seconds = float(match[1]) * {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400}[match[2]]
    if not math.isfinite(seconds):
        raise argparse.ArgumentTypeError("时间必须为有限值")
    return seconds


def args_for_run():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--project", type=Path, default=Path.cwd(), help="项目目录，默认当前目录")
    parser.add_argument("--model", help="agy 模型名称，默认使用 agy 当前配置")
    launcher = parser.add_mutually_exclusive_group()
    launcher.add_argument("--profile", metavar="NAME",
                          help="使用本机 AnyRouter 非流式入口：any2、any-edge2、any-edge3、any-edge4，或完整配置名")
    launcher.add_argument("--agy-bin", help="自定义 agy 启动程序，默认 agy")
    parser.add_argument("--retry-attempts", type=int, default=2,
                        help="单个模型 API 请求的重试次数，默认 %(default)s，0 表示关闭")
    parser.add_argument("--retry-delay", nargs=2, type=duration, metavar=("MIN", "MAX"), default=(1, 5),
                        help="整轮失败后到下一次启动的随机等待范围，默认 1s 5s")
    parser.add_argument("--interval", type=duration, default=360,
                        help="成功后的间隔中心值，随机波动 ±1/3，默认 6m（4–8m）")
    parser.add_argument("--max-duration", type=duration, help="循环总时限，包含执行和等待")
    parser.add_argument("--attempt-timeout", type=duration, default=0,
                        help="单轮执行时限，默认 0（由 agy 决定）")
    limit = parser.add_mutually_exclusive_group()
    limit.add_argument("--max-attempts", type=int, help="脚本最多启动 agy 的次数")
    limit.add_argument("--once", action="store_const", const=1, dest="max_attempts", help="仅执行一轮")
    parser.add_argument("--log-dir", type=Path, default=Path.home() / ".local/state/agy-audit",
                        help="日志根目录，默认 ~/.local/state/agy-audit")
    parser.add_argument("--webhook", default=os.environ.get("AGY_AUDIT_WEBHOOK_URL"),
                        help="可选企业微信通知地址，也可设 AGY_AUDIT_WEBHOOK_URL")
    args = parser.parse_args()
    if args.retry_attempts < 0:
        parser.error("--retry-attempts 必须为非负整数")
    if args.retry_delay[0] > args.retry_delay[1]:
        parser.error("--retry-delay 最小值不能大于最大值")
    if args.max_attempts is not None and args.max_attempts <= 0:
        parser.error("--max-attempts 必须为正整数")
    if args.max_duration == 0:
        parser.error("--max-duration 必须大于 0")
    args.project = args.project.expanduser().resolve()
    if not args.project.is_dir():
        parser.error("项目目录不存在：{}".format(args.project))
    bin_name = os.path.expanduser(args.agy_bin or "agy")
    if args.profile is not None:
        for name, profile in NONSTREAM_PROFILES.items():
            if args.profile in (name, profile):
                bin_name = f"agy-{name}-nonstream"
                args.profile = profile
                break
        else:
            parser.error(f"未知的非流式 profile：{args.profile}（可用：{', '.join(NONSTREAM_PROFILES)}）")
    executable = shutil.which(bin_name)
    if not executable and args.profile is not None:
        executable = shutil.which(str(Path.home() / ".local/bin" / bin_name))
    if not executable:
        parser.error(f"找不到 agy 启动程序：{bin_name}")
    # The non-streaming launcher selects its profile by its symlink name.
    args.agy_bin = os.path.abspath(executable)
    return args


def stop_process(process):
    # agy and any child tools run in a dedicated process group.
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=2)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        pass
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def run_attempt(command, prompt, cwd, env, timeout, stdout_path, stderr_path):
    with stdout_path.open("wb") as stdout, stderr_path.open("wb") as stderr:
        process = subprocess.Popen(command + ["-p", prompt], cwd=cwd, env=env,
                                   stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                                   start_new_session=True)
        try:
            return process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            stop_process(process)
            return 124
        except BaseException:
            stop_process(process)
            raise


def read_result(path):
    try:
        result = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except ValueError:
        return {}
    return result if isinstance(result, dict) else {}


def notify(url, message):
    if not url:
        return
    payload = json.dumps({"msgtype": "text", "text": {"content": message}}, ensure_ascii=False)
    try:
        request = urllib.request.Request(url, data=payload.encode("utf-8"),
                                        headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(request, timeout=5) as response:
            if json.load(response).get("errcode") == 0:
                return
    except (OSError, ValueError, AttributeError):
        pass
    print("企业微信通知发送失败。", file=sys.stderr)


def main():
    args = args_for_run()
    os.umask(0o077)
    log_root = args.log_dir.expanduser().resolve()
    log_root.mkdir(parents=True, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-")
    run_dir = Path(tempfile.mkdtemp(prefix=stamp, dir=log_root))
    print(f"项目：{args.project}\n启动程序：{args.agy_bin}\n"
          f"Profile：{args.profile or 'agy 当前配置'}\n模型：{args.model or '启动程序默认值'}\n"
          f"模型 API 重试上限：{args.retry_attempts}\n日志：{run_dir}", flush=True)

    command = [args.agy_bin, "--output-format", "json", "--disable-slash-commands"]
    if args.model:
        command += ["--model", args.model]
    child_env = dict(os.environ, AGY_CLI_MODEL_API_MAX_RETRIES=str(args.retry_attempts))
    started = time.monotonic()
    deadline = started + args.max_duration if args.max_duration else math.inf
    questions = []
    attempts, successes = 0, 0
    previous_success = None
    agy_code, session_id, report = None, None, None
    status, exit_code = "达到最长运行时间", 124

    def interrupted(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)
    try:
        while (remaining := deadline - time.monotonic()) > 0:
            if not questions:
                questions = random.sample(QUESTIONS, len(QUESTIONS))
            prompt = "请用中文简明回答下面的科普问题。不要调用工具或读写文件。\n" + questions.pop()
            attempts += 1
            prefix = f"attempt-{attempts:04d}"
            (run_dir / f"{prefix}.prompt.txt").write_text(prompt + "\n", encoding="utf-8")
            stdout_path = run_dir / f"{prefix}.stdout.json"
            stderr_path = run_dir / f"{prefix}.stderr.log"
            agy_code, session_id, report = None, None, None
            timeout = min(args.attempt_timeout or math.inf, remaining)
            agy_code = run_attempt(command, prompt, args.project, child_env,
                                   None if math.isinf(timeout) else timeout, stdout_path, stderr_path)
            result = read_result(stdout_path)
            session_id = result.get("conversation_id")
            response = result.get("response")
            succeeded = (agy_code == 0 and result.get("status") == "SUCCESS"
                         and not result.get("finished_reason") and bool(session_id)
                         and isinstance(response, str) and bool(response.strip()))
            if succeeded:
                successes += 1
                report = run_dir / f"{prefix}.report.md"
                report.write_text(response.rstrip() + "\n", encoding="utf-8")
                label = f"成功，会话 {session_id}"
            else:
                label = f"失败，agy 退出码 {agy_code}，结果 {result.get('status', '缺失')}"
            message = f"agy 第 {attempts} 轮{label}。日志：{run_dir}"
            print(message, flush=True)
            if succeeded != previous_success:
                notify(args.webhook, message)
            previous_success = succeeded

            if args.max_attempts is not None and attempts >= args.max_attempts:
                status, exit_code = "达到执行次数上限", 0 if succeeded else agy_code or 1
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            delay = (random.uniform(args.interval * 2 / 3, args.interval * 4 / 3)
                     if succeeded else random.uniform(*args.retry_delay))
            delay = min(delay, remaining)
            print(f"{delay:.1f}s 后启动新会话。", flush=True)
            time.sleep(delay)
    except KeyboardInterrupt:
        status, exit_code = "用户中断", 130
    except OSError as error:
        status, exit_code = f"本地执行失败（{error}）", 1

    outcome = {"status": status, "exit_code": exit_code, "agy_exit_code": agy_code,
               "attempts": attempts, "successes": successes, "conversation_id": session_id,
               "retry_attempts": args.retry_attempts, "retry_delay_seconds": args.retry_delay,
               "project": str(args.project), "model": args.model, "profile": args.profile,
               "launcher": args.agy_bin, "logs": str(run_dir),
               "elapsed_seconds": round(time.monotonic() - started, 2),
               "report": str(report) if report else None}
    (run_dir / "outcome.json").write_text(json.dumps(outcome, ensure_ascii=False, indent=2) + "\n",
                                         encoding="utf-8")
    print(f"{status}。共 {attempts} 轮，成功 {successes} 轮。日志：{run_dir}", flush=True)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
