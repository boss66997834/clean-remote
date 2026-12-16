# clean-remote

**clean-remote 衍生版作者与维护者：天下粮仓** · MIT · [English quick start](docs/EN.md)

用手机浏览器继续电脑上的 DeepSeek Harness（DSH）会话。电脑主动连接你自建的中继，手机扫码配对。无需开放电脑的 DSH 端口、注册额外账号或另装手机应用。远程访问默认关闭，没有预设中继。

**0.1.0-beta.3 · 本地测试版 · Windows DSH 0.3.0-rc.2。** 真实手机跨网、新旧版本混用仍需演示确认。请使用独立测试环境和不含个人资料的工作区。

在 DSH 中打开 **设置 → clean-remote → 关于与许可**，可以直接展开下方五项的全文，无需联网。源码包另附[自建指南](docs/SELF-HOST.md)和[安全说明](SECURITY.md)。

## 首次连接

一份本地 `.tgz` 包含电脑插件、中继和手机网页。只有源码时，先按下方命令构建。已有中继可跳过第 1 步，在第 2 步手填原地址和密钥；旧配置不会自动迁移。

1. **服务器**：准备 Node.js ≥ 24.22.1、专用 HTTPS 域名和支持 WebSocket 的反向代理。自行通过 SSH 管理服务器，上传并解压已核验的包。在 `package` 目录的上一级执行以下命令，换成自己的地址和私有目录。中继默认在前台运行，保持终端开启。

   ```sh
   node package/lib/relay.js init --url https://relay.example.org/remote/ --dir "$HOME/.clean-remote"
   ```

2. **电脑**：在 DSH 演示环境加载同一份插件包。自行用 SFTP 将 `clean-remote.access.json` 传到电脑，进入 **设置 → clean-remote**，点「导入接入配置」。核对域名和路径，点「确认地址并保存」（手填时点「保存设置」），再点「测试连接」。中继可达、电脑接入验证通过后，再开启「允许远程访问」。
3. **手机**：等电脑显示「中继已连接」，点「添加设备」。用手机系统浏览器扫码，点「开始配对」。确认是本人发起、两端六位码逐位一致，再在电脑点「允许」。下次用同一浏览器打开中继地址即可。

**接入文件含一把明文密钥，只给电脑用。** 不要发到群聊、写入命令或日志，也不要转发配对二维码或邀请。保存后妥善保管或安全清理服务器和电脑上的导出副本，保留服务器运行所需的 `relay.env`。插件不接收 SSH 密码或私钥。

**只配对自己控制的设备。** 设备能读工作区文件、发送任务和处理审批，可能触发工具执行。中继提供手机网页，也必须可信。撤权请在电脑「已配对设备」中操作；关闭远程访问只断开连接，手机「移除」只清除本浏览器的记录。

网络较慢时，在「连接与重试」调整电脑中继检测和手机首个认证回复的等待时间（默认分别为 10、20 秒，可各设 3–120 秒）。重试默认自动，也可设为每隔 1–120 秒重试。手机需加载新版网页；已配对设备在下次成功认证后同步，供后续连接使用。详见[自建与恢复指南](docs/SELF-HOST.md)。

## 从源码构建

在源码根目录使用 Node.js ≥ 24.22.1 和 npm。以下为 Windows PowerShell 命令，其他系统将 `npm.cmd` 换为 `npm`。逐条执行，失败时先排查。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run check
npm.cmd run verify:release
npm.cmd pack --ignore-scripts
```

`check` 执行类型检查、构建和自动测试；`verify:release` 验证临时包；最后的 `pack` 生成可保留的本地包，不发布。另可在目标版本的 Windows DSH 会话中运行 `npm.cmd run smoke:desktop` 做隔离联验。它不验证实际安装或跨网连接。见[演示清单](docs/VERIFICATION.md)。

## 取用记录

本项目基于 [ECNU/EduWork 远控模块 0.1.2](https://github.com/ECNU/EduWork/tree/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access) 的历史 MIT 源码，保留加密隧道和设备配对设计。感谢 JunieXD 的正式实现与 Paraso42 的原型贡献。天下粮仓负责 clean-remote 的独立改造与维护，包括纯自建接入、DSH 0.3 适配和弱网恢复。项目不代表上游团队。详见[取用记录全文](UPSTREAM.md)。

## MIT 许可

原始代码版权声明：Copyright (c) 2026 East China Normal University。

clean-remote 新增与修改部分：Copyright (c) 2026 天下粮仓。

允许使用、修改、再分发及商用。分发软件副本或实质性部分时，须保留版权声明和许可声明。软件按原样提供，不附带担保。以随包的 [MIT 英文全文](LICENSE) 为准。

## 第三方声明

构建共收录 17 项依赖许可。加密与字节处理包含 noise-handshake、b4a 和 sodium-javascript 等；中继使用 ws，数据校验和二维码使用 zod、uqr。各自的 MIT、ISC、Apache-2.0 条款继续适用。可在中继首页选择「开源许可」阅读全部原文。详见[依赖及声明](THIRD_PARTY_NOTICES.md)。

## 版本变更

- **beta.3**：明确衍生版作者，在设置页加入五项离线全文，插件详情直接展示各项说明。
- **beta.2**：加入中继初始化、电脑导入、分项检测、可调等待时间和倒计时，修复设置导航小图标。
- **beta.1**：完成独立自建、加密配对、逐台撤权和 DSH 0.3 适配。

每版的范围与限制见[变更记录](CHANGELOG.md)。

## 参与贡献

报告问题时请给出版本、失败步骤、预期和实际结果。请勿提交密钥、邀请、日志原文或个人会话。修改代码请从独立分支开始，补充复现测试，运行 `npm run check` 与 `npm run verify:release` 后再提交。贡献须有权按 MIT 提供。详见[贡献指南](CONTRIBUTING.md)。
