# 取用记录与维护边界

**clean-remote 衍生版作者与维护者：天下粮仓。** 本版新增与修改部分沿用 MIT 许可。作者署名仅对应 clean-remote 的改动，不改变上游原作及第三方依赖的权利归属。

本仓库只提取一个历史模块。原仓库的其他目录和后续提交没有成为本仓库的 Git 历史；日常构建不需要上游仓库、子模块或 GitHub 账号。

| 证据 | 标识 |
| --- | --- |
| 固定来源 | [ECNU/EduWork：packages/dsh-remote-access](https://github.com/ECNU/EduWork/tree/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access)，提交 `a43a4d424c9d25668589dfe94a3871318ce299ff` |
| 包名及许可 | [@eduwork/dsh-remote-access 0.1.2](https://github.com/ECNU/EduWork/blob/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access/package.json)；[原始 MIT 全文](https://github.com/ECNU/EduWork/blob/a43a4d424c9d25668589dfe94a3871318ce299ff/packages/dsh-remote-access/LICENSE)，Copyright (c) 2026 East China Normal University |
| 首次导入 | `ccb575fc03979c6a82918c06254cb759120025ab`。按历史 Git 树逐项核对 82 个文件的路径与 blob，选入 61 个原样文件。`git ls-tree -r ccb575f` 可列出所选文件及 blob；源码快照本身不包含 Git 历史。 |
| 辅助对照 | [npm 0.1.2](https://registry.npmjs.org/@eduwork%2fdsh-remote-access/0.1.2) 压缩包 SHA-256 `770e97a4dcce9b24b87d6a053fc5483b019089dd437fdf60709318fd1a3041f3`。它是发布包，不是 Git 模块快照，不能互换哈希。 |

感谢 [JunieXD 的正式实现 #192](https://github.com/ECNU/EduWork/pull/192)、[Paraso42 的原型 #180](https://github.com/ECNU/EduWork/pull/180)及[合作贡献记录 #206](https://github.com/ECNU/EduWork/pull/206)。保留原版权声明和许可，不推断作者间的权利转让关系。

## 取用及修改

1. **作为独立 DSH 插件发布。** 从上游工作台提取远程访问模块，使用独立包名 `@ff-workcli/clean-remote`、插件标识 `clean-remote`、版本号和 Git 仓库。电脑通过 DSH 插件管理器单独安装、启用和更新，不需要安装整套 EduWork；服务器只运行随包提供的 `clean-remote-relay` 中继和网页，无需安装 DSH。当前是预发布候选，尚未对外发布。
2. **保留有来源依据的实现。** 首次导入包括宿主、协议、设备、加密隧道、中继和浏览器实现，以及构建入口、依赖锁、部分测试和版权材料。未导入校徽、上游图标、整套工作台、发布脚本或旧版部署文档。后续改动独立提交，可用 `git diff ccb575f HEAD` 查看。
3. **改为纯自建。** 不预置公共中继，不依赖机构账号或维护者提供的服务。中继首次初始化生成接入配置，电脑核对地址后导入。用户掌握服务器和密钥，SSH 运维由用户负责。
4. **适配新宿主和弱网。** 按 DSH 0.3 接口读取页面与插件资源，限定远端操作，分离设备身份和接入凭据。提供可视化超时、重试间隔与倒计时，断线后不自动重发任务或审批。技术沿革见[技术交底](docs/TECHNICAL-HISTORY.md)。

沿用 `eduwork-remote/1` 协议域分隔符与 `data-eduwork-remote` 浏览器标记。它们是协议或界面兼容字段，不指向外部服务器。保留 Noise IK、Ed25519 中继挑战签名、P-256 设备证明和加密流量控制等历史设计。版本差异见[变更记录](CHANGELOG.md)。

## 后续取用规则

- 我按[许可迁移前的固定父提交](https://github.com/ECNU/EduWork/commit/aa18a06a719653dad71bbfd5f255bd0cf5ba39c0)保留 MIT 许可，未把迁移后的贡献、补丁、脚本、测试或文案直接合入。新代码同样按 MIT 提供。分发须保留 [LICENSE](LICENSE) 及[各依赖的许可](THIRD_PARTY_NOTICES.md)。
- 如需升级，先记录可复现的行为与官方 DSH 接口，再写本项目的修复和回归测试。不能把上游最新版本直接合入后继续称为历史 MIT 版本。确需取用新贡献，先记录原作者、路径、提交和适用许可，必要时另行取权或保留相应许可。
- 本包不附带 DSH 本体、操作系统、反向代理或容器镜像。若把它们一起分发，须另查其许可与声明。
