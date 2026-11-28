# CazzTools

[简体中文](README.md) · [![CI](https://github.com/YangCazz/CazzTools/actions/workflows/ci.yml/badge.svg)](https://github.com/YangCazz/CazzTools/actions/workflows/ci.yml)

**Codex Quota** is a sidebar plugin for Codex in the ChatGPT desktop app. The outer rings show the percentage remaining in each quota window, with longer windows on the outside. The center number is the count of available resets. Its rim dims as the earliest available reset approaches expiry.

The expanded panel shows the plan, credit balance, used and remaining percentages by window, automatic reset times and countdowns, and the available reset count with its earliest expiry.

![Collapsed and expanded views of Codex Quota using example usage data](docs/images/codex-quota-panel.png)

## Install from source

You need Git, Node.js 22 or later, npm, and a Codex desktop build with MCP App sidebar support. Sign in to the local Codex CLI with a ChatGPT account and run `codex login status` to check. The desktop environment also needs `node` on its path.

```sh
git clone https://github.com/YangCazz/CazzTools.git
cd CazzTools
npm ci
npm run build
codex plugin marketplace add .
codex plugin add codex-quota@cazztools
```

After registering the marketplace, you can also install **Codex 用量** from the **CazzTools** marketplace in the desktop app. Reopen the desktop app after installation to load the entry points.

## Open the panel

- **Left navigation rail.** Select **⋯** in the narrow rail on the far left, then pin **Codex 用量** with the pin icon on its row. Some versions label this list **Explore** or **Your stuff**. The pinned icon appears in the middle section of the rail and opens the expanded panel. Drag it to reorder it within the pinned group. Codex manages the bottom section that contains its built-in usage button, and the plugin API provides no option to place the icon there.
- **Conversation sidebar.** In a local conversation's right sidebar, select **+ → More tools → Plugins and MCP → Codex 用量**. Select the dial to expand the panel.

The panel refreshes about once a minute while visible. You can also select **刷新** (Refresh). **管理用量** (Manage usage) opens OpenAI's [Codex usage settings](https://chatgpt.com/codex/settings/usage).

## Embedded dial for Microsoft Store Codex

On Windows 10 or 11, use Node.js 22 or newer and run `npm ci` and `npm run build` from the checkout. Double-click [`windows/Install-Embedded.cmd`](windows/Install-Embedded.cmd) to add **Codex + CazzTools** to the desktop and Start menu. Fully quit Codex before the first launch from this shortcut. Use it to open Codex and the numbered dial appears directly above the built-in usage button. Click the dial to open or close the full details. The original usage button remains available.

To name the shortcut **Codex** and use the installed Store app icon, run `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\windows\Start-Embedded.ps1 -Action Install -UseCodexAppearance` from the checkout. In File Explorer, right-click the shortcut and select **Show more options** → **Pin to taskbar**, then drag the pin to the position you want. The embedded window uses that shortcut's taskbar group, so the same button can also switch back to the running window. You can keep an existing CazzTools pin. [Windows taskbar controls](https://support.microsoft.com/en-us/windows/experience/personalization/customize-the-taskbar-in-windows)

The shortcut connects to the desktop renderer over a private debugging pipe inherited by the app process. The dial depends on the Codex rail structure. The window overlay below is available when using the original Codex icon or when a build cannot mount the dial. After updating CazzTools, rebuild with `npm run build`, fully quit Codex, and relaunch from the shortcut. To remove the shortcuts created by this project, run `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\windows\Start-Embedded.ps1 -Action Remove` from the checkout.

## Windows overlay

On Windows 10 or 11, double-click [`windows/Start-Overlay.cmd`](windows/Start-Overlay.cmd) for the first launch. Right-click the dial and check **登录 Windows 后自动启动** (Start at Windows sign-in). The overlay will then start in the background when you sign in to Windows and appear whenever Codex is in the foreground. It uses the existing Node.js installation and Codex sign-in.

The dial is centered above the built-in usage button by default. It follows the foreground Codex window and hides when you switch apps or minimize it. Click the dial to toggle the full details. Hold **Shift** and drag to fine-tune its position, or right-click and select **恢复默认位置** (Reset position). Previously saved positions still apply and are stored in `%LOCALAPPDATA%\CazzTools\QuotaOverlay\position.json`.

To remove the overlay, uncheck the sign-in setting in its context menu and select **退出浮层** (Exit overlay). Before moving the checkout, exit the overlay. Launch it from the new location and check the setting again to update the shortcut.

## Update and uninstall

Run these commands from the original clone, then reopen the desktop app.

```sh
git pull --ff-only
npm ci
npm run build
codex plugin add codex-quota@cazztools
```

To uninstall, run `codex plugin remove codex-quota@cazztools`. To unregister the local **CazzTools** marketplace as well, run `codex plugin marketplace remove cazztools`.

## Data source and privacy

The plugin queries usage through the local Codex App Server's read-only `account/rateLimits/read` method. Codex handles authentication and usage service requests through the local ChatGPT sign-in. The plugin receives usage fields through local standard input and output and passes them to the desktop panel for display. Account actions such as applying a reset take place in the official usage settings. [Codex App Server rate limits](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt)

The panel displays quota windows as percentages from the response. It marks missing fields as unavailable and shows reported zero balances and zero resets explicitly. Times use the desktop's local time zone. If a refresh fails after a successful response, the panel keeps the previous snapshot and marks it as stale.

## Troubleshoot

- **The entry point is missing.** Check **⋯** in the far-left navigation rail and use `codex plugin list` to confirm the plugin is enabled. On desktop builds with global MCP App entry points, you can also open `codex://plugins/codex-quota@cazztools/app/open_codex_quota_sidebar` directly. The conversation sidebar is another way to open the panel. [MCP App entry points](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#mcp-app-entrypoints)
- **The plugin cannot find the Codex CLI.** Add Codex to the desktop app's `PATH` or set `CODEX_QUOTA_EXECUTABLE` to the absolute path of the Codex executable. On Windows, point it at `codex.exe`. Reopen the desktop app after the change.
- **The panel reports an authentication or connection error.** Check `codex login status` and run `codex login` if you need to sign in with ChatGPT. Check your connection and retry in the panel.

## Contribute

[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Security reports](SECURITY.md) · [MIT license](LICENSE)
