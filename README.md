# clean-remote

我把电脑端插件、中继服务和手机浏览器入口放进一个独立项目。电脑主动连你自己的中继；手机扫码，在电脑上核对六位码后，继续使用这台电脑上的 DeepSeek Harness 会话。远控组件不需要平台账号、订阅、作者服务器或手机原生应用，也不接收 SSH 密码和私钥。

**0.1.0-beta.1 · 本地演示构建 · Windows DSH 0.3.0-rc.2。** 安装后在「设置 → clean-remote」配置。远程访问默认关闭，无预置地址。已完成隔离进程和本机回环测试；真实手机、跨网和旧版组合尚未验收。

## 先试哪一步

- **只验证代码**：解压源码，从项目根目录执行下方命令。需要 Node.js 24.22.1 或更新的受支持版本、npm。Windows PowerShell 用 `npm.cmd`，其他平台用 `npm`。
- **已有演示包**：用 Node.js 运行解压出的中继，静态网页已在包内，服务器不用安装 DSH，不用安装 npm 依赖。见[自建指南](docs/SELF-HOST.md)。
- **准备手机试用**：先准备独立的 HTTPS 入口和仅带测试资料的 DSH 环境。对照[演示清单](docs/VERIFICATION.md)验收，先不动常用环境。

```powershell
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run check
npm.cmd run smoke:desktop
npm.cmd pack --ignore-scripts
```

`check` 包括类型检查、构建、自动测试。`smoke:desktop` 需要从已安装目标版本的 Windows DSH 会话执行，使用 DSH 自带 Node 加载官方组件，创建临时用户目录和回环端口，退出时释放；没有该运行时可跳过这条，并标记“桌面联验未做”。`pack` 仅产生本地压缩包，不会发布。

## 使用顺序

1. 在自己的服务器部署中继，反向代理同时转发 HTTPS 和 WebSocket。只把中继入口开放给手机，不开放电脑的 DSH 端口。
2. 加载本地插件包 `@ff-workcli/clean-remote`。进入 **设置 → clean-remote**，填写中继地址和独立随机接入密钥，保存并测试。确认接入验证通过，再开启“允许远程访问”。
3. 选择“添加设备”，在手机系统浏览器扫描二维码或打开邀请链接。手机点“开始配对”，在电脑上逐位核对六位码，再点“允许”。不要把二维码发到群里。
4. 下次直接打开中继地址。在手机顶部可回到电脑列表。撤权请在电脑端的“已配对设备”完成；关开关只断开连接，手机端移除只忘记本浏览器记录。

**只配对本人控制的设备。** 配对设备能读工作区文件、发送任务和回答审批，可能间接触发工具执行。中继负责发放网页，因此也必须可信。详见[权限和信任边界](SECURITY.md)。

## 维护

- [上游、许可与取用记录](UPSTREAM.md) · [MIT](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
- [自建、换地址与恢复](docs/SELF-HOST.md) · [验收与发布前检查](docs/VERIFICATION.md) · [版本变更](CHANGELOG.md)
- [English quick start](docs/EN.md)

本项目独立维护，源自 ECNU/EduWork 远控模块 0.1.2 的历史 MIT 提交。感谢 JunieXD 和 Paraso42。未引入上游整套工作台，也不代表上游团队。
