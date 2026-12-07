<p align="center"><img src="apps/website/public/brand.png" width="76" alt="Aieyes"></p>

<h1 align="center">Aieyes</h1>
<p align="center"><strong>Your AI agents. One clear view.</strong></p>
<p align="center">A desktop command center for your AI coding workflow.<br>Usage, quotas, accounts, sessions and remote machines — together.</p>

<p align="center"><a href="https://aieyes.2h3ngy4n.space">Website</a> · <a href="https://github.com/JesmonX/Aieyes/releases/latest">Download</a> · <a href="README.zh-CN.md">简体中文</a></p>
<p align="center">macOS · Windows · Linux</p>

![Aieyes native macOS workspace with account quotas and token usage. Demo data; English interface.](apps/website/public/screenshots/macos-overview.webp)

Your agents live in different tools. Their quotas, usage and remote sessions do too. Aieyes gives you a clear place to check them, with a compact desktop panel for the moments when a full window is more than you need.

## Keep the whole workflow in sight

- **Know what’s left.** See supported account quotas as bars or circular rings, reset countdowns, credits, balances and rolling API-equivalent valuations alongside today’s token usage — in the main window, compact panel, menu bar or system tray.
- **Understand your usage.** Explore daily trends, model breakdowns, cache efficiency and an activity heatmap. Filter by agent, account or machine.
- **Bring accounts together.** Organize agents and their devices, configure supported APIs, and safely switch saved Codex or Antigravity accounts and API connections while keeping shared conversation history.
- **Notice — and act — when you’re needed.** Follow local and SSH sessions in the dedicated Sessions view, menu bar, tray or through a desktop pet that grows with you: the built-in **Digimon evolving pet** (Agumon line, 7 stages from Botamon & Koromon up to WarGreymon X) performs signature skills, displays active agent orbit badges and lets you approve, answer or reply directly from the desktop — or remotely via optional Feishu personal chat control and webhooks.
- **Keep remote machines close.** Monitor Linux hosts over SSH: CPU, memory, GPUs, filesystems, disk I/O, network, recent trends and sustained threshold alerts, with the metrics you choose.
- **Set a steady rhythm.** Schedule model wakeups locally or on SSH Linux hosts, with multiple daily times, recommended models, deployment status and run results.

## Made for your desktop

| Native macOS | Windows |
| --- | --- |
| ![Native macOS usage analytics, rendered with demo data and the English interface.](apps/website/public/screenshots/macos-analytics.webp) | ![Windows usage analytics, rendered from the actual frontend with demo data and the English interface.](apps/website/public/screenshots/windows-analytics.webp) |

macOS uses a native SwiftUI/AppKit interface. Windows and Linux share the Tauri desktop interface and Rust core. Prefer something smaller? Keep the compact panel or menu bar quota ring nearby, or let the evolving **Digimon desktop pet** (starting from Botamon and **Koromon**) reflect your agents’ state and handle session interactions right on your desktop. You can also import custom pets from a local file, supported resource link or npm package and switch anytime in your library.

[Explore all six features with macOS and Windows previews →](https://aieyes.2h3ngy4n.space/#overview)

<sub>Screenshots use synthetic data and the product’s English interface. Switch between English and Simplified Chinese in Appearance settings or with the panel language button. Windows images render the actual frontend; they do not represent real Windows desktop materials. Featured desktop pet: Koromon (Digimon Agumon evolution line, built into Aieyes).</sub>

## Bring the tools you already use

Codex · Claude Code · Antigravity · DeepSeek · ZCode · Qoder · Qoder CN · Grok · Cursor · OpenCode · Kimi Code · CodeBuddy · WorkBuddy · GitHub Copilot · Cline · Kilo Code · Roo Code · Kiro · Trae · Trae CN · Pi · Oh My Pi

History, quota queries, API setup and session status vary by integration. For example, Cursor’s private request-level token database is not a supported history source. See [integration details](docs/agent-subscriptions.md) for the current capabilities.

## Get started

1. **[Download the latest release](https://github.com/JesmonX/Aieyes/releases/latest)** for your system.
2. **Follow the setup guide** to enable your agents and select accounts and data sources.
3. **Make it yours:** connect an SSH host, choose your quota ring & panel layout, and evolve your Digimon desktop pet as you code.

| Platform | Packages |
| --- | --- |
| macOS 14+ | Apple Silicon and Intel DMG |
| Windows x64 | NSIS installer |
| Linux x64 | AppImage, DEB and RPM. Testing across Linux distributions has been limited; support is currently theoretical. If you find any issues or details that affect your experience, please [report them](https://github.com/JesmonX/Aieyes/issues). |

Release downloads include `SHA256SUMS`. Current macOS builds use ad-hoc signing and Windows builds do not have a publisher certificate; your operating system may ask you to allow the first launch. See [installation and release details](docs/releases.md).

## A few things to know

Usage history stays in a local SQLite database. Provider queries and SSH connections use the sources you configure. API-equivalent cost estimates help explain usage value; subscription charges and provider invoices are separate. Server monitoring shows current samples, while token history is retained. Scheduled model calls may consume quota and require the target device to be available.

## Explore further

- [Website](https://aieyes.2h3ngy4n.space) · [Releases](https://github.com/JesmonX/Aieyes/releases) · [Report an issue](https://github.com/JesmonX/Aieyes/issues)
- [Agents and accounts](docs/agents-and-accounts-settings.md) · [Desktop pets](docs/desktop-pets.md) · [Session interactions](docs/session-interaction.md) · [Chat channels](docs/chat-channels.md) · [Codex API connections](docs/codex-api.md)
- [Development and verification](docs/development.md) · [Architecture](docs/architecture.md) · [Website maintenance](docs/website.md)

Contributions, bug reports and integration samples are welcome. Please remove credentials and private account or server information before sharing diagnostics.
