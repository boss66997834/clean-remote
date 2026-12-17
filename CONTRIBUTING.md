# 构建与贡献

## 从源码构建

安装现成的插件包不需要编译。自行构建时，请在源码根目录使用 Node.js ≥ 24.22.1、npm、Git 和 tar。按顺序执行，任一步失败先排查。Windows PowerShell 请将 `npm` 换成 `npm.cmd`。

```sh
node scripts/preflight.mjs
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run verify:release
npm pack --ignore-scripts
```

第一步离线检查依赖声明和安装策略。`check` 执行类型检查、构建和测试；`verify:release` 只核对临时包；最后一步生成本地 `.tgz`。自行构建的文件不自动获得项目签名。

## 报告问题

普通故障请提供版本、最小复现、预期和实际结果。[安全问题请私下报告](SECURITY.md)。不要上传接入文件、配对码、邀请、真实地址、会话内容或完整日志。

## 提交变更

1. 从独立分支开始，一次解决一个问题。修复缺陷时先补回归测试，改动交互时同步中英文说明。版本或宿主要求变化后，运行 `npm run docs:sync` 更新两份指南的下载信息。
2. 执行上面的检查和 `git diff --check`。涉及 DSH 接口时，在目标 Windows DSH 会话执行 `npm run smoke:desktop`。验证范围和人工场景见[验收清单](docs/VERIFICATION.md)。
3. 在 PR 中说明用户可见的变化、验证结果、未覆盖场景以及对权限、旧配置、配对或回退的影响。不要提交依赖目录、构建结果或本机配置。
4. 只提交有权按项目许可提供的改动。引入外部代码或资源时，注明来源、版本、路径与授权依据，保留原署名。详见[许可与来源](UPSTREAM.md)。
