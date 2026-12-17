**我绝不运营公共中继站，也绝不卖会员。clean-remote 只做纯净的开源分享。**

# clean-remote

**clean-remote 衍生版作者与维护者：天下粮仓** · MIT · [English quick start](docs/EN.md)

clean-remote 是一款独立的 DeepSeek Harness（DSH）插件。电脑安装 `@ff-workcli/clean-remote`，主动连接你自建的中继，手机浏览器扫码配对后就能继续电脑上的会话。无需安装整套 EduWork、开放电脑的 DSH 端口、注册额外账号或另装手机应用。远程访问默认关闭，没有预设中继。

**0.1.0 · 正式版 · 适用于 Windows DSH 0.3.0-rc.2。** 在 GitHub Releases 选择 `v0.1.0`，电脑插件安装包为 `ff-workcli-clean-remote-0.1.0.tgz`。从 rc.4 升级无需重新配对。手机网页由中继提供，升级电脑插件不会自动更新服务器。

**安装前先验签。** 从同一发布页下载插件包、指定源码 ZIP、摘要清单、三个同名 `.sig` 及项目公钥。使用独立可信来源的工具和公钥指纹，按照[离线验签说明](docs/ARTIFACTS.md)核对后再解压。GitHub 自动生成的 Source code 不是安装包。

本页下方的「关于与许可」收录项目来源、许可全文、第三方声明、版本变更与贡献方式。源码包另附[自建指南](docs/SELF-HOST.md)和[安全说明](SECURITY.md)。

**安全问题请私下报告。** 打开项目实际发布仓库的 **Security and quality → Advisories → Report a vulnerability**。若入口尚未开通，只请求开启，不要把问题细节、截图或凭据发到公开 Issue。管理员可参考 [GitHub 配置步骤](docs/GITHUB.md)和[制品签名与验签说明](docs/ARTIFACTS.md)。

## 首次连接

一份本地 `.tgz` 包含电脑插件、中继和手机网页。只有源码时，先按下方命令构建。已有中继可跳过第 1 步，在第 2 步手填原地址和密钥；旧配置不会自动迁移。

1. **服务器**：准备 Node.js ≥ 24.22.1、专用 HTTPS 域名和支持 WebSocket 的反向代理。自行通过 SSH 管理服务器，上传并解压已核验的包。在 `package` 目录的上一级执行以下命令，换成自己的地址和私有目录。中继默认在前台运行，保持终端开启。

   ```sh
   node package/lib/relay.js init --url https://relay.example.org/remote/ --dir "$HOME/.clean-remote"
   ```

2. **电脑**：在 DSH 演示环境加载同一份插件包。自行用 SFTP 将 `clean-remote.access.json` 传到电脑，进入 **设置 → clean-remote**，点「导入接入配置」。核对域名和路径，点「确认地址并保存」（手填时点「保存设置」），再点「测试连接」。中继可达、电脑接入验证通过后，再开启「允许远程访问」。
3. **手机**：等电脑显示「中继已连接」，点「添加设备」。用手机系统浏览器扫码，点「开始配对」。确认是本人发起、两端六位码逐位一致，再在电脑点「允许」。下次用同一浏览器打开中继地址即可。

**接入文件含一把明文密钥，只给电脑用。** 不要发到群聊、写入命令或日志，也不要转发配对二维码或邀请。保存后妥善保管或安全清理服务器和电脑上的导出副本，保留服务器运行所需的 `relay.env`。插件不接收 SSH 密码或私钥。

**只配对自己控制的设备。** 设备能读工作区文件、发送任务和处理审批，可能触发工具执行。中继提供手机网页，也必须可信。不要向他人开放个人工作环境。

**手机丢失：** 在电脑「设置 → clean-remote」关闭远程访问，直接在「已配对设备」找到丢失的手机，点「撤销授权 → 确认撤销」。无需重新打开远控。若提示未保存，请保持关闭，修复存储后重试。取消二维码只作废未使用的邀请，无法撤销已批准的手机。

网络较慢时，在「连接与重试」调整电脑中继检测和手机首个认证回复的等待时间（默认分别为 10、20 秒，可各设 3–120 秒）。重试默认自动，也可设为每隔 1–120 秒重试。首次配对按网页默认时间等待。新版手机网页在认证成功后同步设置，供后续连接使用。详见[自建与恢复指南](docs/SELF-HOST.md)。

**扫码后立刻显示「配对链接无效」：** 早期网页不认识附带时间设置的扩展链接。使用本版电脑插件重新添加设备，无需修改等待设置。请在系统浏览器打开新邀请，不要使用旧二维码、截短链接或转发给他人。

## 技术交底：从网页代理到加密中继

最早的思路是让手机复用电脑上的 DSH 网页。打开页面只解决了界面问题：读取一次文件列表靠请求，持续看到任务进度靠事件流，回答审批还要把决定送回原会话。早期原型在电脑前增加准入代理；后来为了跨网，改为电脑主动连接中继，由中继提供网页快照并转发密文。

[Paraso42 的跨网原型](https://github.com/ECNU/EduWork/pull/180)没有直接合入。随后 [JunieXD 的正式实现](https://github.com/ECNU/EduWork/pull/192)保留设备信任、接口限制和撤权设计，改用 Noise IK 加密通道，手机按需从电脑加载真实的 DSH 界面。clean-remote 以历史 MIT 版本为起点，独立实现纯自建首配、DSH 0.3 适配与弱网恢复。

仓库中的[完整技术交底](docs/TECHNICAL-HISTORY.md)列出时间线、原始提案与提交、关键设计取舍、一次审批的完整往返、信任边界，以及逐项复验的方法。

## 从源码构建

在源码根目录使用 Node.js ≥ 24.22.1 和 npm。以下为 Windows PowerShell 命令，其他系统将 `npm.cmd` 换为 `npm`。逐条执行，失败时先排查。

```powershell
node scripts/preflight.mjs
npm.cmd ci --ignore-scripts --no-audit --no-fund
npm.cmd run check
npm.cmd run verify:release
npm.cmd pack --ignore-scripts
```

`preflight` 在安装前离线核对依赖声明和安装策略；`check` 执行类型检查、构建和自动测试；`verify:release` 验证临时包；最后的 `pack` 生成可保留的本地包，不发布。另可在目标版本的 Windows DSH 会话中运行 `npm.cmd run smoke:desktop` 做隔离联验。它不验证实际安装或跨网连接。见[演示清单](docs/VERIFICATION.md)。

## 关于与许可

<!-- project-details:start -->

### 取用记录

**clean-remote 衍生版作者与维护者：天下粮仓。** 本版新增与修改部分沿用 MIT 许可。作者署名仅对应 clean-remote 的改动，不改变上游原作及第三方依赖的权利归属。

本仓库只提取一个历史模块。原仓库的其他目录和后续提交没有成为本仓库的 Git 历史；日常构建不需要上游仓库、子模块或 GitHub 账号。

| 证据 | 标识 |
| --- | --- |
| 固定来源 | [ECNU/EduWork：packages/dsh-remote-access](https://github.com/ECNU/EduWork/tree/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access)，提交 `a43a4d424c9d25668589dfe94a3871318ce299ff` |
| 包名及许可 | [@eduwork/dsh-remote-access 0.1.2](https://github.com/ECNU/EduWork/blob/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access/package.json)；[原始 MIT 全文](https://github.com/ECNU/EduWork/blob/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access/LICENSE)，Copyright (c) 2026 East China Normal University |
| 首次导入 | `ccb575fc03979c6a82918c06254cb759120025ab`。按历史 Git 树逐项核对 82 个文件的路径与 blob，选入 61 个原样文件。`git ls-tree -r ccb575f` 可列出所选文件及 blob；源码快照本身不包含 Git 历史。 |
| 辅助对照 | [npm 0.1.2](https://registry.npmjs.org/@eduwork%2fdsh-remote-access/0.1.2) 压缩包 SHA-256 `770e97a4dcce9b24b87d6a053fc5483b019089dd437fdf60709318fd1a3041f3`。它是发布包，不是 Git 模块快照，不能互换哈希。 |

感谢 [JunieXD 的正式实现 #192](https://github.com/ECNU/EduWork/pull/192)、[Paraso42 的原型 #180](https://github.com/ECNU/EduWork/pull/180)及[合作贡献记录 #206](https://github.com/ECNU/EduWork/pull/206)。保留原版权声明和许可，不推断作者间的权利转让关系。

#### 取用及修改

1. **作为独立 DSH 插件发布。** 从上游工作台提取远程访问模块，使用独立包名 `@ff-workcli/clean-remote`、插件标识 `clean-remote`、版本号和 Git 仓库。电脑通过 DSH 插件管理器单独安装、启用和更新，不需要安装整套 EduWork；服务器只运行随包提供的 `clean-remote-relay` 中继和网页，无需安装 DSH。
2. **保留有来源依据的实现。** 首次导入包括宿主、协议、设备、加密隧道、中继和浏览器实现，以及构建入口、依赖锁、部分测试和版权材料。未导入校徽、上游图标、整套工作台、发布脚本或旧版部署文档。后续改动独立提交，可用 `git diff ccb575f HEAD` 查看。
3. **改为纯自建。** 不预置公共中继，不依赖机构账号或维护者提供的服务。中继首次初始化生成接入配置，电脑核对地址后导入。用户掌握服务器和密钥，SSH 运维由用户负责。
4. **适配新宿主和弱网。** 按 DSH 0.3 接口读取页面与插件资源，限定远端操作，分离设备身份和接入凭据。提供可视化超时、重试间隔与倒计时，断线后不自动重发任务或审批。技术沿革见技术交底。

沿用 `eduwork-remote/1` 协议域分隔符与 `data-eduwork-remote` 浏览器标记。它们是协议或界面兼容字段，不指向外部服务器。保留 Noise IK、Ed25519 中继挑战签名、P-256 设备证明和加密流量控制等历史设计。版本差异见变更记录。

#### 后续取用规则

- 我按[许可迁移前的固定父提交](https://github.com/ECNU/EduWork/commit/aa18a06a719653dad71bbfd5f255bd0cf5ba39c0)保留 MIT 许可，未把迁移后的贡献、补丁、脚本、测试或文案直接合入。新代码同样按 MIT 提供。分发须保留 LICENSE 及各依赖的许可。
- 如需升级，先记录可复现的行为与官方 DSH 接口，再写本项目的修复和回归测试。不能把上游最新版本直接合入后继续称为历史 MIT 版本。确需取用新贡献，先记录原作者、路径、提交和适用许可，必要时另行取权或保留相应许可。
- 本包不附带 DSH 本体、操作系统、反向代理或容器镜像。若把它们一起分发，须另查其许可与声明。

### MIT 许可

```text
MIT License

Copyright (c) 2026 East China Normal University
Copyright (c) 2026 天下粮仓 (modifications and additions to clean-remote)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 第三方声明

本项目 @ff-workcli/clean-remote 基于 ECNU/EduWork 的 @eduwork/dsh-remote-access 0.1.2 历史 MIT 源码。Copyright (c) 2026 East China Normal University。感谢 JunieXD（实现，#192）和 Paraso42（原型，#180；合作贡献记录 #206）。

clean-remote 衍生版作者与维护者：天下粮仓。新增与修改部分按 MIT 提供，不改变原始代码与第三方依赖的许可。来源与改动见 UPSTREAM.md，完整版权声明与许可见 LICENSE。

构建按实际打包的依赖收集许可全文，随包放在 lib/THIRD_PARTY_LICENSES.txt，浏览器可在中继基址下的 licenses.txt 离线读取同一份声明与原文。精确版本由 package-lock.json 锁定。

- 加密与字节处理：noise-handshake、b4a（Apache-2.0），sodium-javascript、sodium-universal、blake2b-wasm、siphash24、xsalsa20（MIT），blake2b、chacha20-universal、nanoassert、sha256-universal、sha512-universal（ISC）。
- sha256-wasm 2.2.2 与 sha512-wasm 2.3.4 的 npm 清单声明 ISC，包中附带 MIT 文本，署名 Copyright (c) 2020 Christophe Diederichs。两者均保留所附 MIT 全文，并补充清单对应的 ISC 文本；不据此推定作者另行授予双许可证。
- 中继服务：ws（MIT）。
- RPC 数据校验与本地二维码：zod、uqr（MIT）。

DeepSeek Harness、Cordis、Schemastery 和 React 在运行时由宿主提供，不随包分发。图标为本项目新绘。本项目为独立衍生作品，不代表原项目、学校或平台，未获其官方背书。

### 版本变更

#### 0.1.0 · 2026-12-17 · 首个正式版

- 手机在生成电脑入口和应用地址前再次检查主机标识，只接受协议规定的 43 个字符，并将标识编码为单个路径段。
- 将中继启动日志和配置错误的检查改为完整匹配，确保诊断信息不会夹带真实部署参数。
- 源码附带仅使用 Node.js 自带模块的离线验签工具，可按指定版本核对三份独立签名和两份归档摘要。项目签名与 GitHub 构建证明分别说明。
- 沿用 rc.4 的配对协议和授权格式。已有的正常配对无需重建。手机网页由中继提供，需更新中继端随包网页才能使用新的导航检查。

#### 0.1.0-rc.4 · 2026-12-17 · Windows 中继初始化修复

- 修复 Windows 短路径与目录联接指向同一网页目录时，`init` 可能先创建空子目录再拒绝的问题。现在先核对已有父目录的真实位置，再决定是否允许创建目录。
- 保留原有目录和链接保护，新增长路径、短路径与多层子目录的回归测试。配对协议、接入密钥和设备授权格式均未变更。
- 此修复位于随包的中继命令。升级电脑插件不会自动更新已有服务器。下次在服务器上初始化时请使用新版命令，无需为本次更新重新配对或重置密钥。

#### 0.1.0-rc.3 · 2026-12-16 · 安全修复候选

- 电脑关闭远控后仍可查看当前已保存中继的配对设备，并逐台撤销授权，无需联网或重新开启服务。取消一次性邀请与设备撤权分别保留。
- 撤权先断开该设备并阻止原授权重连，保存失败时暂停服务。异常关停后须先核对授权，重试成功不会自动开启远控。
- 首次部署默认限制回环；前台 `init` 仅在显式选择 `--allow-non-loopback` 且外部地址为 HTTPS 时接受非回环 HOST。手动环境模式保留兼容性。
- 补充 GitHub 私下安全报告表单、依赖安装前校验、双平台 CI、Dependabot 与独立的人工签名和来源证明流程。远端功能需要仓库管理员单独配置。

#### 0.1.0-rc.2 · 2026-12-16 · 配对兼容修复

- 修复选择弱网预设、修改手机认证超时或使用固定重试间隔后，旧中继网页立即提示「配对链接无效」的问题。所有新二维码和复制链接都使用三段格式，无需改动服务器即可生成兼容邀请。
- 新网页继续识别已发出的有效扩展邀请。新邀请首次配对沿用网页默认等待时间，认证成功后通过加密回复同步手机偏好。一次性邀请、有效期、六位码核对和撤权规则不变。

#### 0.1.0-rc.1 · 2026-12-16 · 预发布候选

- 在项目首页及插件介绍首行写明维护者的开源分享承诺，MIT 授权范围不变。
- 本项目的衍生版作者和维护者统一署名为「天下粮仓」，原作与第三方署名不变。
- 缺省电脑别名改为 `DSH`，不再获取系统主机名。配对获准前隐藏自定义别名，网页标题和常规中继启动日志不再显示设备名称或监听地址。
- 「关于与许可」只在插件详情中展示，五项正文可直接阅读；设置页保留连接、设备管理和等待时间控制。
- 补入技术交底，记录从网页准入代理、跨网原型到自建加密中继的演进、取用范围及复验方法。

#### 0.1.0-beta.3 · 2026-12-16 · 本地测试版

- 在 DSH 插件详情直接展示五项说明，并曾在设置页提供离线阅读入口（rc.1 起统一移至插件详情）。
- 将天下粮仓列为 clean-remote 衍生版作者与维护者，保留上游原始版权行、MIT 许可正文及第三方署名。
- 包含 beta.2 的接入配置导入、等待时间与断线重试控制、倒计时、设置导航和标题小图标修复。已有中继可继续使用原配置；手机端的新功能需要配套网页。

#### 0.1.0-beta.2 · 本地演示，未发布

- 新中继可用 `init` 生成私有运行配置和电脑接入文件，默认前台启动。重复初始化不覆盖文件、不轮换密钥；移走原接入文件后可用 `export` 显式补发。保留环境变量启动和手填路径，不自动迁移旧中继。
- 电脑设置页支持导入接入文件、核对中继地址和分项测试。接入文件含一把明文密钥，需自行安全传输和保管。
- 修复设置导航图标读取宿主尺寸参数的方式，在标题前同步显示图标。测试中可关闭远控或撤权，导入失败时清空上一次的待保存密钥。
- 电脑中继检测、手机等待首个认证回复分别默认 10 秒、20 秒，可各设 3–120 秒。重试默认自动，可改为固定间隔 1–120 秒。当时的邀请可携带自定义值，rc.2 起改为只在认证成功后同步。六位码、人工确认时限和心跳不变。
- 新增 Git 历史与包内容预检、Windows 和 Linux 验证工作流。工作流不上传制品、不发布版本。
- 目标为 Windows DSH `0.3.0-rc.2`。真实手机跨网、插件安装与升级、新旧版本混用仍需用户在演示环境确认。

#### 0.1.0-beta.1 · 2026-12-16 · 本地演示，未发布

- 从历史 MIT 版本单独导入远控模块；使用独立包名、原创图标、凭据引用和设备存储。旧插件及其配对不会被自动迁移。
- 移除机构登录、身份令牌、账户额度和外部平台入口。中继只接受操作者发放的密钥与主机签名，默认仅监听回环，口令不写入浏览器配置。
- 按 DSH 0.3.0-rc.2 原生接口为每条连接分配 Peer，统一加载页面和插件资源。按路径限制调用，区分只读模型目录和更改默认模型，限制新会话的工作目录和设置写入。
- 新增中英文设置页、邀请与授权范围确认、撤权确认、手机端电脑列表和弱网恢复。控制连接重试不关闭已接通设备；不自动重投邀请、会话提交或审批。
- 增加回环联验、官方网关与会话控制器验证、离线许可入口。锁定 ws 8.23.2 与 zod 4.6.6；禁用 ws 可选原生扩展的动态加载。

详细来源见 UPSTREAM.md，当前可验证范围见验收说明。

### 参与贡献

clean-remote 由衍生版作者天下粮仓独立维护，按 MIT 许可 提供。`0.1.0` 正式版适用于 Windows DSH `0.3.0-rc.2`。请先阅读取用记录和安全说明。

#### 报告问题

普通故障请提供版本、最小复现、预期及实际结果。安全问题请在发布仓库使用 **Security and quality → Advisories → Report a vulnerability** 私下报告。若入口未开通，只请求维护者开启，不要在公开 Issue 或 PR 披露细节。见安全说明。

不要提交真实工作区资料、邀请、二维码、密钥、环境文件、接入文件、设备状态、未处理的日志或截图。示例只使用保留域名和临时测试数据。

维护者在本项目统一署名为「天下粮仓」。包清单、文档、许可、提交作者与提交者、发布说明及制品均沿用此署名，不公开维护者的本名、私人邮箱或账号。保留上游及其他贡献者各自的署名。

#### 修改与验证

1. 从独立分支开始，每次只解决一个问题。修复缺陷时先补能复现该问题的测试；改动交互时同步中英文文案和用法说明。修改项目署名、许可、变更记录或贡献说明后，用 `npm run docs:sync` 同步插件详情页。
2. 在源码根目录按构建说明准备 Node.js ≥ 24.22.1 和 npm。先用 `node scripts/preflight.mjs` 校验锁与安装策略，执行 `npm ci --ignore-scripts --no-audit --no-fund` 后运行 `npm run check`、`npm run verify:release` 和 `git diff --check`。Windows PowerShell 用 `npm.cmd`。验证临时包不会发布或保留安装包。
3. 涉及 DSH 接口时，在目标版本的 Windows DSH 会话运行 `npm run smoke:desktop`。缺少运行环境时，请标明未执行的检查。真实手机跨网、安装与升级、混合版本仍需用户在演示环境确认，不能用回环测试代替。
4. 提交变更时说明用户可见的影响、复现与验证结果、尚未验证的范围，以及是否影响旧配置、配对或回退。涉及权限、凭据或网络请求时，说明新增的访问范围和拒绝路径。

#### 许可和发布

- 仅提交有权按 MIT 提供的改动。保留上游署名和许可。引入第三方代码或资源时注明来源、精确版本、路径和许可，核对第三方声明。不要直接合并许可不同或授权不明的后续代码。
- 请勿随源码提交构建产物、依赖目录或本地安装包。变更不应自动安装插件、重启 DSH、打标签或发布。正式发布须另行完成演示和发布前检查并获得确认。

<!-- project-details:end -->
