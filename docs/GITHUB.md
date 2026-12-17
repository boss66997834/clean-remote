# GitHub 发布与安全开通指南

适用项目：`@ff-workcli/clean-remote` · 维护者：天下粮仓。本文区分仓库随附的文件和管理员在 GitHub.com 上需要执行的操作。源码已公开；签名和发行状态以具体版本的证明与发布记录为准。仅完成配置文件不会自动开启安全功能。

## 1. 开通私下安全反馈

1. 在确认归属的公开仓库，用管理员账号打开 **Settings → Advanced Security**（部分界面归在 **Security and quality**）。启用 **Private vulnerability reporting**。这是 GitHub 的私下安全报告，不是私有 Issue。
2. 默认分支包含 `.github/VULNERABILITY_REPORT.yml` 与 `SECURITY.md` 后，使用有权测试的非维护者账号在仓库 **Security and quality → Advisories → Report a vulnerability** 检查表单。只确认能打开，不发真实安全材料。表单不出现时先检查默认分支、文件名和功能开关，不要改用公开 Issue 报告。
3. 维护者在 **Watch → Custom** 订阅安全通知，确认有人接收和处理。报告人只提供去除个人信息的复现条件与影响。双方在同一条报告中跟进，确认影响、验证修复后再商定公告时间。入口未启用时，公开区只能请求开启渠道，不写细节。

## 2. 运行 Windows 和 Linux 验证

1. 核对 Actions 权限：**Settings → Actions → General**，允许本项目使用经审核的 GitHub 官方 Actions。默认令牌保持只读，不给外部 PR 发布权限，也不向它们传递凭据。
2. 当获准将本仓库文件放上默认分支 `main` 后，选择 **Actions → Verify clean-remote → Run workflow → main**。也可由 `main` 的推送或 Pull Request 触发普通检查。普通验证不签名、不打标签、不创建 Release。
3. 检查同一完整提交的 `ubuntu-latest` 与 `windows-latest` 两个任务。执行顺序是安装前校验、禁用安装脚本的干净安装、类型检查 / 构建 / 自动测试、制品与历史预检、依赖公告审计、工作树检查。只有两个任务都成功、没有跳过关键步骤才计入验收。GitHub 托管环境不含用户桌面，不能替代本地 DSH 隔离联验或手机演示。
4. 首次成功后，在 **Settings → Rules → Rulesets** 为 `main` 创建启用的分支规则，限制直推、强推和删除，选择刚运行的两个实际检查作为合并条件。按维护团队规模设置审批要求，避免配置一个无人能批准的流程。对自动化脚本、权限、锁文件和发布相关变更另做人工审查。

安装前检查 `node scripts/preflight.mjs` 只使用 Node 自带模块，从项目根目录执行。覆盖安装命令、依赖图、来源、摘要格式和声明的安装钩子，不替代下载时的完整性核验，也不保证被提交的检查脚本自身可信。它不会审核用户级 npm 配置、已经安装的依赖或 Git 历史。仍需 `npm ci --ignore-scripts`，并在完整克隆中执行 `npm run verify:release`。

## 3. 启用安全功能并验证生效

在仓库 **Settings → Advanced Security** 核对下表。选项位置、默认状态与可用性受可见性、组织策略和订阅计划影响。先看现状，不重复创建相同扫描。

| 功能 | 管理员操作 | 通过标准 |
| --- | --- | --- |
| Dependabot | 确认 **Dependency graph**、**Dependabot alerts** 和 **Dependabot security updates** 已开启。`.github/dependabot.yml` 另行设置 npm 与 GitHub Actions 的每周常规更新。 | 依赖图识别清单与锁；更新任务可运行并可查看日志。没有可更新依赖时没有 PR 也正常。不得自动合并未审核更新。 |
| CodeQL | 在 **Code scanning → CodeQL analysis → Set up → Default** 启用。核对 JavaScript / TypeScript，若可选也纳入 GitHub Actions。已有高级配置时先决定保留哪一路。 | 在安全页查看默认分支的首次成功分析记录、覆盖语言和提交，处理告警；只显示 Enabled 不算扫描已完成。 |
| Secret scanning | 开启或确认 **Secret scanning**，按可用能力选用附加检测。 | 在安全页查看历史扫描与告警处置结果。命中实际凭据时先撤销或轮换，再处理仓库痕迹。 |
| Push protection | 在 Secret Protection 下开启或确认 **Push protection**，收紧绕过权限和审批。 | 保存开关及保护策略证据。不要为验收提交真实密钥。项目自定义导出文件、邀请和私人路径仍需本地扫描。 |

## 4. 签名、验签与发布

先确认上面所有检查与[演示验收](VERIFICATION.md)。单人维护使用[项目专用密钥签名](ARTIFACTS.md)，对指定源码 ZIP、安装包和校验清单逐一验签，公开相应签名、公钥和指纹。保留独立的指纹发布渠道。此方式不要求把私钥交给 GitHub。

如果还要签发 GitHub 构建来源证明，必须先完成受保护的默认分支、`artifact-signing` 环境和可信的第二位审阅人配置，再设置仓库级 **变量** `ATTEST_REPOSITORY_ID`。这个值是当前仓库的数字标识，不是密码或访问令牌。只有本人维护时，保持这个工作流未启用，不绕过独立审批。

选择 **Actions → Attest clean-remote → Run workflow**，选择 `main`，输入已审查的完整提交 SHA。审核构建结果后由第二人批准签名。工作流将安装包、指定源码快照和摘要清单绑定在一份由 Sigstore 签名的构建来源声明中。使用同次运行提供的证明文件逐件验签。详细环境规则、命令与隐私边界见[制品证明指南](ARTIFACTS.md)。

签名工作流不会直接发布。另行批准后，使用正确标签和目标提交创建 **Release 草稿**，将同批验签通过的原件、校验清单和证明放齐，写明依赖、已验证范围、限制及回退方法。候选版勾选 **Pre-release**。建议在正式发布前启用 **Immutable releases**；不可变发布生成的发布证明与构建流程签出的来源证明是两层不同记录。

## 5. 归档验收证据

- [ ] 已确认仓库可见性、分支规则、公开署名和私下报告入口；未公开部署配置或历史私有归档。
- [ ] 已保存两个平台的同提交运行结果、CodeQL 首次有效分析以及依赖与密钥告警处置记录。
- [ ] 已记录撤权、故障恢复、监听范围、升级回退、实际手机跨网和入口证书验证结果。
- [ ] 已记录签名公钥指纹、安装包与源码摘要、逐件验签记录；若另有构建证明，已核对工作流身份、审批结果及证明。
- [ ] 发布内容与已验文件一致，取得单独发布确认。更换任何一份文件后重新验证。

官方参考：[私下安全报告](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) · [手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) · [仓库安全设置](https://docs.github.com/en/code-security/getting-started/quickstart-for-securing-your-repository) · [CodeQL 默认设置](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/configure-code-scanning/configure-code-scanning) · [不可变发布](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)。
