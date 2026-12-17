const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('../apps/desktop/node_modules/playwright');

function fixture() {
  window.setInterval = () => 0;
  const at = Math.floor(Date.now() / 1000);
  const settings = {
    version: 2,
    accounts: [
      { id: 'acc-a', name: 'Alice', provider: 'antigravity', quotaEnabled: true, archived: false, identityKey: 'google:sub-a', quotaProfileId: 'home-1:prof-a', connections: [{ sourceId: 'src-agy', profileId: 'home-1:prof-a' }] },
      { id: 'acc-b', name: 'Bob', provider: 'antigravity', quotaEnabled: true, archived: false, identityKey: 'google:sub-b', quotaProfileId: 'home-1:prof-b', connections: [{ sourceId: 'src-agy', profileId: 'home-1:prof-b' }] },
    ],
    sources: [
      { id: 'src-agy', provider: 'antigravity', name: 'Antigravity', path: '/fixture/.gemini/antigravity-cli', agyHomeId: 'home-1', accountId: '', hostId: null, enabled: true, agyBinary: 'agy' },
    ],
    agents: [
      { provider: 'antigravity', enabled: true, machineIds: ['local'] },
    ],
    hosts: [],
    modelMappings: {},
    proxy: { mode: 'direct', url: '' },
    refreshSeconds: 300,
    serverRefreshSeconds: 10,
  };
  const empty = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, total: 0, cost: 0, pricedTokens: 0, events: 0 };
  const quota = (id, name, email) => ({
    provider: 'antigravity',
    accountId: id,
    sourceId: 'src-agy',
    name,
    identity: { key: id === 'acc-a' ? 'google:sub-a' : 'google:sub-b', email, subscription: 'Google AI Pro', checkedAt: at, stale: false },
    plan: 'Google AI Pro',
    updatedAt: at,
    origin: 'live',
    windows: [{ id: 'Gemini Models:300', name: 'Gemini Models · 5h', groupId: 'Gemini Models', groupName: 'Gemini Models', windowMinutes: 300, usedPercent: 15, resetsAt: at + 18000 }],
  });

  window.agySwitchFixture = {
    activeProfile: 'prof-a',
    runningProcesses: [],
    preservedProcesses: [],
    resumeSessions: [],
    loginStep: 0,
    calls: [],
    settings,
  };

  window.__TAURI__ = {
    event: { async listen() { return () => {}; } },
    window: { getCurrentWindow: () => ({ async isMaximized() { return false; }, async onResized() { return () => {}; } }) },
    core: {
      async invoke(command, args) {
        if (command === 'desktop_info') return { platform: 'macos', mode: 'main', effectiveMode: 'main', panelOpen: false, sessions: [] };
        if (command !== 'engine_call') return {};
        const f = window.agySwitchFixture;
        const { method, params } = args;
        f.calls.push({ method, params });

        if (method === 'hello') return { version: 'test' };
        if (method === 'settings.get') return f.settings;
        if (method === 'settings.patch') { f.settings = structuredClone(params.settings); return f.settings; }
        if (method === 'dashboard' || method === 'dashboard.status') {
          return {
            generatedAt: at,
            summary: empty,
            quotas: [quota('acc-a', 'Alice', 'alice@example.test'), quota('acc-b', 'Bob', 'bob@example.test')],
            quotaOrder: ['antigravity:acc-a', 'antigravity:acc-b'],
            quotaEstimates: [],
            automaticEstimateSummaries: [],
            creditEstimates: [],
            modelOptions: [],
            models: [],
            dayModels: [],
            trendDays: [],
            heatmap: [],
            sources: [],
            pricingGaps: [],
          };
        }
        if (method === 'accounts.status.get' || method === 'accounts.status.refreshBatch') {
          return [
            { accountKey: 'antigravity:acc-a', sourceId: 'src-agy', machineId: 'local', credential: true, current: f.activeProfile === 'prof-a', checkedAt: at },
            { accountKey: 'antigravity:acc-b', sourceId: 'src-agy', machineId: 'local', credential: true, current: f.activeProfile === 'prof-b', checkedAt: at },
          ];
        }
        if (method === 'accounts.cleanup.list') return [];
        if (method === 'accounts.targets') {
          const makeTarget = (id, name, prof) => ({
            accountKey: 'antigravity:' + id,
            accountName: name,
            provider: 'antigravity',
            sourceId: 'src-agy',
            machineId: 'local',
            machineName: '本机',
            path: '/fixture/.gemini/antigravity-cli',
            profileId: 'home-1:' + prof,
            current: f.activeProfile === prof,
            credential: true,
            bound: true,
            available: true,
            canSwitch: f.activeProfile !== prof,
            canDraft: true,
          });
          const all = [makeTarget('acc-a', 'Alice', 'prof-a'), makeTarget('acc-b', 'Bob', 'prof-b')];
          return params?.accountKey ? all.filter((r) => r.accountKey === params.accountKey) : all;
        }
        if (method === 'agyAuth.reconcile') return { issues: [] };
        if (method === 'agyAuth.profiles.inspect') {
          return {
            protocolVersion: 1,
            storageMode: 'keychain',
            version: f.cliAvailable === false ? null : 'antigravity-cli 1.5.24',
            cliAvailable: f.cliAvailable !== false,
            desktopAvailable: Boolean(f.desktopAvailable),
            desktopPath: f.desktopAvailable ? '/Applications/Antigravity.app' : null,
            cliError: f.cliAvailable === false ? '未找到 agy CLI，请检查安装路径' : null,
            resolvedBinary: 'agy',
            processes: f.runningProcesses,
            preservedProcesses: f.preservedProcesses,
            profiles: [
              { id: 'prof-a', name: 'Alice', identity: { key: 'google:sub-a', email: 'alice@example.test', plan: 'Google AI Pro' }, current: f.activeProfile === 'prof-a' },
              { id: 'prof-b', name: 'Bob', identity: { key: 'google:sub-b', email: 'bob@example.test', plan: 'Google AI Pro' }, current: f.activeProfile === 'prof-b' },
            ],
          };
        }
        if (method === 'agyAuth.switch.prepare') {
          return {
            operationId: 'op-switch-' + params.profileId,
            status: 'prepared',
            profileId: params.profileId,
            processes: f.runningProcesses,
            preservedProcesses: f.preservedProcesses,
            fastSwitch: f.runningProcesses.length === 0,
          };
        }
        if (method === 'agyAuth.switch.commit') {
          f.activeProfile = params.operationId.endsWith('prof-b') ? 'prof-b' : 'prof-a';
          return {
            operationId: params.operationId,
            status: 'succeeded',
            profileId: f.activeProfile,
            resumeSessions: f.resumeSessions,
            relaunchApps: [],
          };
        }
        if (method === 'agyAuth.adopt') {
          return { profileId: 'prof-a', accountId: 'acc-a', created: false, accountArchived: false };
        }
        if (method === 'agyAuth.login.submitCode') {
          f.submittedCode = params.code;
          f.loginStep = 2;
          return { operationId: 'op-login-1', status: 'running', message: '已提交授权码，等待验证…', authUrl: 'https://accounts.google.com/o/oauth2/auth?state=fixture', workspaceConfirmationRequired: false };
        }
        if (method === 'agyAuth.login.start') {
          f.loginStep = 1;
          return {
            operationId: 'op-login-1',
            status: 'running',
            message: '正在独立目录等待授权网址；不会影响当前登录账户',
            authUrl: 'https://accounts.google.com/o/oauth2/auth?state=fixture',
            workspaceConfirmationRequired: true,
          };
        }
        if (method === 'agyAuth.login.confirmWorkspace') {
          return {
            operationId: 'op-login-1',
            status: 'running',
            message: '已确认，等待授权完成…',
            authUrl: 'https://accounts.google.com/o/oauth2/auth?state=fixture',
            workspaceConfirmationRequired: false,
          };
        }
        if (method === 'agyAuth.login.status') {
          return f.loginStep >= 2
            ? { operationId: 'op-login-1', status: 'succeeded', message: '登录已保存', accountId: 'acc-b', quotaEnabled: true, accountArchived: false }
            : { operationId: 'op-login-1', status: 'running', message: '正在独立目录等待授权网址；不会影响当前登录账户', authUrl: 'https://accounts.google.com/o/oauth2/auth?state=fixture', workspaceConfirmationRequired: true };
        }
        return [];
      },
    },
  };
}

(async () => {
  const root = path.resolve(__dirname, '../apps/desktop/web');
  const server = http.createServer(require('./ui-test-helpers.cjs').serveWebRoot(root));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ locale:'zh-CN', viewport: { width: 1200, height: 860 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(fixture);
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    await page.evaluate(() => AieyesApp.ready);

    // 1. Expand Bob's quota card and verify "切换账户" button is rendered.
    const bobCard = page.locator('[data-quota="antigravity:acc-b"]');
    await bobCard.waitFor();
    if (!(await bobCard.locator('.quota-disclosure').evaluate((el) => el.open))) {
      await bobCard.locator('.quota-title').click();
    }
    const switchBtn = bobCard.locator('[data-switch-account="antigravity:acc-b"]');
    await switchBtn.waitFor({ state: 'visible' });

    // 2. Click switch -> single split-pane window opens with inline fast-switch preflight (NO nested dialog).
    await switchBtn.click();
    await page.locator('#account-targets[open]').waitFor({ state: 'visible' });
    const commitBtn = page.locator('#account-targets [data-switch-action="commit"]:not([disabled])');
    await commitBtn.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#agy-switch').count(), 0, 'single-window switch must not open a nested confirmation dialog');
    assert.equal((await commitBtn.textContent()).trim(), '立即切换');
    assert.match(await page.locator('#account-targets .switch-preflight').innerText(), /可立即原地切换/);
    await commitBtn.click();

    // Verify commit RPC ran and dialog closed cleanly.
    await page.waitForFunction(() => !document.querySelector('#account-targets')?.open);
    assert.equal(await page.evaluate(() => window.agySwitchFixture.activeProfile), 'prof-b');
    assert(await page.evaluate(() => window.agySwitchFixture.calls.some((c) => c.method === 'agyAuth.reconcile')));
    assert(await page.evaluate(() => window.agySwitchFixture.calls.some((c) => c.method === 'agyAuth.switch.commit')));

    // 3. Switch back Bob -> Alice WITH active-turn running process + preserved API process + resume command!
    await page.evaluate(() => {
      window.agySwitchFixture.runningProcesses = [
        { pid: 4242, name: 'agy', canClose: true, kind: 'cli', activeTurn: true, cwd: '/workspace/demo' },
      ];
      window.agySwitchFixture.preservedProcesses = [
        { pid: 5151, name: 'agy', canClose: true, kind: 'cli' },
      ];
      window.agySwitchFixture.resumeSessions = [
        { pid: 4242, cascadeId: 'casc-1', cwd: '/workspace/demo', command: 'agy --resume casc-1' },
      ];
    });
    const aliceCard = page.locator('[data-quota="antigravity:acc-a"]');
    if (!(await aliceCard.locator('.quota-disclosure').evaluate((el) => el.open))) {
      await aliceCard.locator('.quota-title').click();
    }
    await aliceCard.locator('[data-switch-account="antigravity:acc-a"]').click();
    await page.locator('#account-targets [data-switch-action="commit"]:not([disabled])').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#agy-switch').count(), 0, 'process-warning switch stays inside the single window');
    const dialogText = await page.locator('#account-targets .switch-preflight').innerText();
    assert.match(dialogText, /确认后将关闭 1 个进程及应用，已确认通过 API 启动的进程会保留，但仍存在误杀可能。切换后需手动重启应用。/);
    assert.match(dialogText, /受影响进程：1 个 · 保留 1 个 API 进程/);
    assert.match(dialogText, /正在执行任务的 agy 会话/);
    assert.equal(await page.locator('#account-targets .switch-processes').count(), 0, 'process details stay collapsed until clicked');
    await page.locator('#account-targets [data-switch-action="toggleProcesses"]').click();
    assert.match(await page.locator('#account-targets .switch-processes').innerText(), /agy · PID 4242/);
    assert.equal((await page.locator('#account-targets [data-switch-action="commit"]').textContent()).trim(), '关闭并切换');
    await page.locator('#account-targets [data-switch-action="commit"]').click();

    // Dialog stays open inline to show resume command for closed sessions!
    await page.locator('#account-targets [data-switch-action="copyResume"]').waitFor({ state: 'visible' });
    assert.match(await page.locator('#account-targets').innerText(), /agy --resume casc-1/);
    assert.equal(await page.evaluate(() => window.agySwitchFixture.activeProfile), 'prof-a');
    await page.locator('#target-close').click();

    // 4. Test adopt stays inside multi-account view with inline status (no menu exit, no switch toast).
    await page.evaluate(() => openSettings({ category: 'integrations', provider: 'antigravity', section: 'accounts' }));
    await page.locator('[data-account-add="antigravity"]').click();
    await page.locator('[data-agy-auth="adopt"]').waitFor({ state: 'visible' });
    await page.locator('[data-agy-auth="adopt"]').click();
    await page.locator('p[role="status"]', { hasText: '已同步当前登录账户的状态。' }).waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-agy-auth="login"]').isVisible(), true, 'adopt must keep user inside multi-account view');
    assert.equal(await page.locator('#message').evaluate((el) => el.hidden), true, 'adopt must not trigger global account-flow toast');

    // 5. Test isolated login flow with step-by-step code submission, disabled empty button, warning hint, and Enter submit.
    await page.locator('[data-agy-auth="login"]').click();
    await page.locator('#agy-login-confirm [data-login-start]').click();
    await page.locator('[data-agy-auth="confirmWorkspace"]').waitFor({ state: 'visible' });
    await page.locator('[data-agy-auth="confirmWorkspace"]').click();
    await page.waitForFunction(() => window.agySwitchFixture.calls.some((c) => c.method === 'agyAuth.login.confirmWorkspace'));
    const codeInput = page.locator('#agy-managed-code');
    const submitCodeBtn = page.locator('[data-agy-auth="submitCode"]');
    const codeHint = page.locator('#agy-managed-code-hint');
    await codeInput.waitFor({ state: 'visible' });
    assert.equal(await submitCodeBtn.isDisabled(), true, 'submit code button must be disabled while empty');
    assert.equal(await codeHint.isHidden(), true, 'unsubmitted code hint stays hidden while empty');
    await codeInput.fill('4/0AQSTgQ-test-code');
    assert.equal(await submitCodeBtn.isDisabled(), false, 'typing code enables submit button');
    assert.equal(await codeHint.isVisible(), true, 'typing code shows unsubmitted warning hint');
    await codeInput.press('Enter');
    await page.waitForFunction(() => window.agySwitchFixture.submittedCode === '4/0AQSTgQ-test-code');
    await page.waitForFunction(() => window.agySwitchFixture.calls.some((c) => c.method === 'agyAuth.login.submitCode'));

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);

    // 6. Test Desktop-Client-only mode (no agy CLI, desktopAvailable: true) shows calm desktop notice instead of CLI error.
    // Wait for step 5's isolated login poll to auto-complete and return to the accounts list.
    await page.locator('[data-account-add="antigravity"]').waitFor({ state: 'visible' });
    await page.evaluate(() => {
      window.agySwitchFixture.cliAvailable = false;
      window.agySwitchFixture.desktopAvailable = true;
    });
    await page.locator('[data-account-add="antigravity"]').click();
    await page.locator('[data-desktop-ready]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.error.cli-diagnostic').count(), 0, 'desktop-ready install must not show scary CLI error');
    assert.match(await page.locator('#settings-panel').innerText(), /桌面客户端/);

    // 7. Test live quota-display reactivity on Windows when Antigravity quotas arrive with 2 model groups.
    await page.locator('#accounts-back').click();
    assert.equal(await page.locator('#agent-section-quota-display').count(), 0, 'single-group quota hides quota-display section');
    await page.evaluate(() => {
      document.documentElement.dataset.platform = 'windows';
      const at = Math.floor(Date.now() / 1000);
      const multi = {
        provider: 'antigravity',
        accountId: 'acc-a',
        sourceId: 'src-agy',
        name: 'Alice',
        plan: 'Google AI Pro',
        updatedAt: at + 10,
        origin: 'live',
        windows: [
          { id: 'Gemini Models:model', name: 'Gemini Models · 模型额度（最低剩余）', groupId: 'Gemini Models', groupName: 'Gemini Models', windowMinutes: null, usedPercent: 97.0985234, resetsAt: at + 345600 },
          { id: 'Claude and GPT Models:5h', name: 'Claude and GPT Models · 5h', groupId: 'Claude and GPT Models', groupName: 'Claude and GPT Models', windowMinutes: 300, usedPercent: 25, resetsAt: at + 18000 },
        ],
      };
      window.agySwitchFixture.multiQuota = multi;
      window.AieyesAgentSettings.syncQuotaTypes([multi]);
    });
    await page.locator('#agent-section-quota-display').waitFor({ state: 'visible' });
    const toggles = await page.locator('#agent-section-quota-display [data-quota-display]').evaluateAll((els) => els.map((el) => el.dataset.quotaDisplay));
    assert.deepEqual(toggles, ['window:gemini', 'window:claude-gpt']);

    const modelQuota = await page.evaluate(() => {
      const quota = window.agySwitchFixture.multiQuota;
      const holder = document.createElement('div');
      holder.innerHTML = quotaCard(quota);
      document.querySelector('#content').append(holder);
      const group = holder.querySelector('[data-quota-type="window:gemini"]');
      const ring = AieyesQuotaRings.ring(quota, quota.windows.filter(w => w.groupId === 'Gemini Models'));
      const result = {
        label: group.textContent,
        reset: group.querySelector('[data-reset-at]').dataset.resetAt,
        minutes: group.querySelector('[data-window-minutes]').dataset.windowMinutes,
        ringKind: ring.kind,
        remaining: ring.top.remaining,
        ringMinutes: ring.top.windowMinutes,
      };
      holder.remove();
      return result;
    });
    assert.match(modelQuota.label, /模型额度（最低剩余）/);
    assert.match(modelQuota.label, /剩余 2\.9%/);
    assert.doesNotMatch(modelQuota.label, /5h|7d/);
    assert(Number(modelQuota.reset) > Date.now() / 1000);
    assert.equal(modelQuota.minutes, '');
    assert.equal(modelQuota.ringKind, 'single');
    assert.equal(modelQuota.ringMinutes, null);
    assert(Math.abs(modelQuota.remaining - 2.9014766) < 0.000001);

    await page.evaluate(() => setLanguage('en'));
    const englishModelQuota = await page.evaluate(() => {
      const holder = document.createElement('div');
      holder.innerHTML = quotaCard(window.agySwitchFixture.multiQuota);
      return holder.querySelector('[data-quota-type="window:gemini"]').textContent;
    });
    assert.match(englishModelQuota, /Model quota \(lowest remaining\)/);
    assert.doesNotMatch(englishModelQuota, /[\u3400-\u9fff]/);

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    console.log('Antigravity multi-account switch UI test passed (fast-switch, active-turn guard, preserved processes, resume command, isolated login, desktop-only mode, Windows quota-display reactivity, bilingual Gemini model quota)');
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
