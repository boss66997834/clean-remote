# clean-remote

[English quick start](docs/EN.md) · [自建指南](docs/SELF-HOST.md) · [权限与风险](SECURITY.md)

用手机浏览器继续电脑上的 DeepSeek Harness（DSH）会话。电脑主动连接你自建的中继，手机扫码配对。无需开放电脑的 DSH 端口、注册额外账号或另装手机应用。远程访问默认关闭，没有预设中继。

**0.1.0-beta.2 · 本地演示版，未发布 · 目标为 Windows DSH 0.3.0-rc.2。** 真实手机跨网、插件安装与升级、新旧版本混用仍需用户在演示环境确认。请使用独立测试环境和不含个人资料的工作区。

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

## 来源与许可

本项目独立维护，源自 ECNU/EduWork 远控模块 0.1.2 的历史 MIT 提交。感谢 JunieXD 和 Paraso42。本项目不代表上游团队。

[取用记录](UPSTREAM.md) · [MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md) · [版本变更](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)
