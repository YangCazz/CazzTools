# CazzTools

## Codex 用量

Codex 桌面端的会话侧栏插件。外侧圆环显示各额度周期的剩余比例，较长周期在外。中央圆环里的数字显示可用重置次数。最早的一次重置机会临近到期时，中央边环会逐渐变暗。点击图案展开套餐来源、已用及剩余额度、下次自动重置时间、积分余额和可用重置次数。

### 安装与打开

需要 Node.js 22 或更高版本，以及已用 ChatGPT 登录的 Codex CLI。先在仓库根目录运行：

```powershell
npm ci
npm run build
codex plugin marketplace add .
```

1. 重新打开 Codex 桌面端，在插件目录中选择 **CazzTools**，安装 **Codex 用量**。
2. 点击左侧栏里的 **Codex 用量**，直接打开带数字圆环的完整面板。

也可以在本地 Codex 会话的右侧栏点击 **+ → 更多工具 → 插件和 MCP → Codex 用量**，再点击圆环展开详情。面板打开时每分钟刷新，也可以手动刷新。

如果桌面端的 PATH 中没有 Codex CLI，可以在系统环境变量 `CODEX_QUOTA_EXECUTABLE` 中指定 `codex` 可执行文件的绝对路径，然后重新打开桌面端。Windows 请指定 `codex.exe`。

### 数据来源

插件通过本机 Codex App Server 的 `account/rateLimits/read` 读取数据，沿用本机 Codex 登录状态。额度窗口按接口返回的百分比显示，字段缺失时显示为未提供，零余额和零次重置单独显示。获得的重置机会只用于展示，详情中的「管理用量」打开官方用量设置页。

参考 [Codex App Server 额度协议](https://learn.chatgpt.com/docs/app-server#6-rate-limits-chatgpt) 和 [OpenAI 会话侧栏面板规范](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint)。
