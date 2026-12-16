#!/bin/sh
set -eu
PROJECT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$PROJECT_DIR"
export PATH="$HOME/.cargo/bin:$PATH"
. scripts/native-verifiers.sh
cargo build --workspace --locked
python3 scripts/test-streaming-core.py
build_native_app
# Most verifiers assert Chinese UI copy. The localization verifier exercises the actual system default.
export AIEYES_LANGUAGE=zh-CN
MODEL_FIXTURE=$(mktemp -d "$PROJECT_DIR/.build/model-fixture.XXXXXX")
trap 'rm -rf "$MODEL_FIXTURE"' EXIT HUP INT TERM
target/debug/aieyes-core --data-dir "$MODEL_FIXTURE" --call settings.save '{"version":6,"sources":[],"accounts":[],"hosts":[]}' > /dev/null
target/debug/aieyes-core --data-dir "$MODEL_FIXTURE" --call settings.get > "$MODEL_FIXTURE/settings.json"
target/debug/aieyes-core --data-dir "$MODEL_FIXTURE" --call dashboard > "$MODEL_FIXTURE/dashboard.json"
build_native_verifier models
.build/verify-models "$MODEL_FIXTURE/dashboard.json" "$MODEL_FIXTURE/settings.json"
target/debug/aieyes-core --data-dir "$MODEL_FIXTURE" --call qoderCli.status > "$MODEL_FIXTURE/qoder-cli.json"
build_native_verifier qoder-cli
.build/verify-qoder-cli "$MODEL_FIXTURE/qoder-cli.json" "$MODEL_FIXTURE/settings.json"
target/debug/aieyes-core --data-dir "$MODEL_FIXTURE" --call qoderCli.status '{"provider":"qoder-cn"}' > "$MODEL_FIXTURE/qoder-cn-cli.json"
.build/verify-qoder-cli "$MODEL_FIXTURE/qoder-cn-cli.json" "$MODEL_FIXTURE/settings.json" qoder-cn
build_native_verifier localization
env -u AIEYES_LANGUAGE .build/verify-localization
for verifier in dock-presence palette selection sessions session-interaction session-focus chat-channels quota-notifications proxy; do
  build_native_verifier "$verifier"
  ".build/verify-$verifier"
done
build_native_verifier prices
AIEYES_CORE_PATH="$PROJECT_DIR/scripts/pricing-test-core.py" AIEYES_PRICING_ISOLATION=1 .build/verify-prices
for verifier in macos-ui configuration wakeups setup-guide updates credit-format reset-format server-format configuration-lane platform-consistency; do
  build_native_verifier "$verifier"
  ".build/verify-$verifier"
done

AIEYES_SKIP_BUILD=1 sh scripts/test-native-pets.sh
AIEYES_SKIP_BUILD=1 python3 scripts/test-dashboard-cache.py

AIEYES_SKIP_BUILD=1 sh scripts/test-native-quota-layout.sh
AIEYES_SKIP_BUILD=1 sh scripts/test-cpu-optimization.sh
