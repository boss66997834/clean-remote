# 制品签名与构建来源验证

## 项目签名：下载后先核对

单人维护时，使用专用 ECDSA P-256 项目密钥对每份文件的原始字节分别签名（SHA-256，DER 编码）。签名表明持有该私钥的一方签过这些字节。它不证明 GitHub 运行器构建了该包，不是 Windows 代码签名或 HTTPS 证书，也不保证程序没有缺陷。

1. 独立确认期望的版本和项目公钥指纹。不要从下载的文件名推断应当使用哪个版本。不要只信任同一下载页所列的公钥和指纹。
2. 从同一发布页下载指定的插件 TGZ、带版本号的 `-source.zip`、`SHA256SUMS.txt`，以及这三份文件各自的 `.sig` 和 `clean-remote-signing-key-v1.pem`，共七份。不要用 GitHub 自动生成的 Source code 压缩包替代指定 ZIP。
3. 在验签前不要安装、执行或解压下载内容。使用已经独立核对的源码副本中的脚本，在源码根目录运行下方命令。示例核验 `0.1.0`，待验文件在 `downloads`。将版本和目录换成你确认的值，不加 `v`。如需验证旧预览版，填写 `0.1.0-rc.4`，并使用旧版的完整文件集合。

```sh
node scripts/verify-signatures.mjs 0.1.0 downloads
```

此脚本无需调用 npm 或联网，使用 Node.js 自带模块。它核对公钥指纹、三份签名、两个确切的文件名与校验和。任一步失败均停止。候选包或自行构建的包不会自动拥有签名。缺少预期签名时不要退回到只比对摘要。

项目公钥 v1 的 SHA-256 指纹（SubjectPublicKeyInfo 的 DER 字节）：

```text
fa52e8d7dd1c98bfdbd8fe265b3064d3b888371f6a6039f95255f8efaa1ca319
```

也可使用独立工具。在包含七个文件的目录中，用 Bash、OpenSSL、GNU `sha256sum`、`cut` 和 `cmp` 验证。以下命令按二进制计算摘要，并统一清单的双空格分隔符，适用于 Git Bash 和 Linux：

```bash
set -euo pipefail
key=clean-remote-signing-key-v1.pem
version=0.1.0
expected=fa52e8d7dd1c98bfdbd8fe265b3064d3b888371f6a6039f95255f8efaa1ca319
actual=$(openssl pkey -pubin -in "$key" -outform DER | sha256sum | cut -d ' ' -f1)
[[ "$actual" == "$expected" ]] || exit 1
pkg="ff-workcli-clean-remote-$version.tgz"
zip="clean-remote-$version-source.zip"
for file in SHA256SUMS.txt "$pkg" "$zip"; do
  openssl dgst -sha256 -verify "$key" -signature "$file.sig" "$file"
done
for file in "$pkg" "$zip"; do
  hash=$(sha256sum --binary "$file" | cut -d ' ' -f1)
  printf '%s  %s\n' "$hash" "$file"
done | cmp - SHA256SUMS.txt
printf '签名、文件名与摘要全部匹配。\n'
```

维护者应将项目签名密钥与中继凭据、设备身份、Git 登录凭据分开，只对已复核的最终文件签名。私钥丢失、疑似泄露或换钥时应停止签发并通过独立渠道公告影响范围、旧指纹和新指纹。验证者不能静默接受新钥。密钥正常轮换时，保留旧版原件和旧公钥，并在可能时用旧钥对轮换声明签名。

## 可选的 GitHub 构建来源证明

以下步骤只适用于另行启用 `Attest clean-remote` 的批次。只有一次实际成功的运行及其验签结果，才能作为该批制品的构建证明。项目签名、普通 CI 和版本号都不能代替它。

项目署名为天下粮仓。签名身份是指定仓库的 `.github/workflows/attest.yml` 工作流。GitHub Actions 用 OIDC 向 Sigstore 申请短期证书，对包含三个文件名和 SHA-256 摘要的同一份 SLSA 构建来源声明签名，不保存长期签名私钥。交付的是可验证的 Sigstore bundle，不是三个单独的文件签名、系统代码签名或中继的 HTTPS 证书。

## 维护者：启用与人工触发

仅在获准使用 GitHub 后操作。先确定仓库归属、可见性和计划。当前 GitHub.com 计划支持公开仓库制品证明；私有仓库需 GitHub Enterprise Cloud。本配置不面向 GitHub Enterprise Server。

1. 将 `main` 设为默认分支，启用分支保护或规则集，要求审查、双平台 CI 通过，限制直推、强推及绕过规则的权限。重点审查工作流、构建和检查脚本、依赖锁及 Action 的完整提交 SHA。`ref_protected` 只表明存在规则，无法证明上述要求均已落实。只允许可信 GitHub 托管运行器承接这些作业。
2. 在 Settings → Environments 预建 `artifact-signing` 环境，只允许 `main` 分支，设置必需审阅人，禁止自审和管理员绕过。需至少一位发起人之外的合格审阅人；如果只有本人，先不要启用此签名流程。工作流使用 `deployment: false`，保留人工审批且不创建部署记录，不兼容依赖部署对象的自定义保护应用。单写环境名不会自动配置审批；不存在的环境可能被自动创建且没有保护规则。
3. 确认保护生效后，在仓库的 Actions 变量中将 `ATTEST_REPOSITORY_ID` 设为本仓的数字 ID。不要放入令牌或私钥。变量未设置或不匹配时作业跳过。环境或规则发生变化时先停用此变量，重新核查。仓库 ID 可在获准访问时用 `gh api "repos/$REPO" --jq .id` 查询，`REPO` 为已确认的所有者和仓库名，以 `/` 分隔。
4. 核对同一提交的 Windows 和 Linux 检查及[演示清单](VERIFICATION.md)。在 Actions → **Attest clean-remote** → **Run workflow** 选择 `main`，输入已审阅的完整提交 SHA。只接受非 fork 仓库受保护的默认分支 `main`，输入须匹配触发提交；不能指定别的源码、包、制品 ID 或下载地址。每次重试都要重新手动触发，不复用旧运行。`workflow_dispatch` 也能由有权限的 API 客户端发起，独立人工审批依赖环境保护。
5. 审阅人核对本次运行的仓库、提交、检查和待签文件后，再批准 `sign`。如果提交、权限或保护状态有疑问，停止审批。仅在 `build` 和 `sign` 都成功后取用同一运行的两份 Actions artifact，跳过作业或只有构建包都不算签名成功。

## 取用范围

`clean-remote-assets-<运行 ID>` 包含下列三个文件，`<版本>` 取自该提交的 `package.json`。`clean-remote-proof-<运行 ID>` 只含 `provenance.sigstore.json`。两份 artifact 请求保留 7 天，受仓库策略约束；及时保存原件。签名不覆盖外层下载压缩包。

| 被签名声明覆盖的文件 | 来源与检查 |
| --- | --- |
| `ff-workcli-clean-remote-<版本>.tgz` | 最终安装包。`npm pack --ignore-scripts` 生成的文件必须和 `npm run verify:release` 实际解包检查的临时包具有相同的 SHA-256。 |
| `clean-remote-<版本>-source.zip` | 执行项目代码前，按触发提交用 `git archive` 生成，目录前缀 `clean-remote/`。不能用 GitHub 自动生成的源码压缩包、工作目录快照或重新压缩的文件替换。 |
| `SHA256SUMS.txt` | 依次列出上述安装包和源码 ZIP 的 SHA-256。声明同时签入清单本身的摘要，清单无需列出自己。 |

`build` 只有 `contents: read`，完整检出提交且不持久化凭据。安装前执行 `node scripts/preflight.mjs`，禁用安装脚本和自动依赖缓存，执行检查、依赖审计和发布预检。`sign` 在另一台运行器上按本次运行返回的单一制品 ID 下载，要求传输摘要匹配，再核对精确文件集合、清单字节和两份原件的摘要。它不检出源码、不安装依赖、不运行下载内容。只有该作业获 `id-token: write` 和 `attestations: write`，另有 `contents: read`。官方 Action 将证明提交到 GitHub 并导出原始 bundle，不推镜像、不建标签、不创建 Release、不发布到 npm。

## 使用者：验证另附的 Sigstore 证明

从可信渠道独立确认仓库全名 `REPO`、数字 ID `REPO_ID`、批准的完整提交 `COMMIT` 与清单中的版本 `VERSION`（不带 `v`）。不要从下载的清单或证明中反推这些期望值。将两份 artifact 的外层压缩包解到同一空目录，不解开待验的安装包和源码 ZIP。在该目录使用支持下列选项的新版 GitHub CLI、Bash、jq、GNU `sha256sum` 和 `cmp`，先设置上述四个变量，再执行：

```bash
set -euo pipefail
: "${REPO:?}" "${REPO_ID:?}" "${COMMIT:?}" "${VERSION:?}"
[[ "$REPO_ID" =~ ^[1-9][0-9]*$ && "$COMMIT" =~ ^[0-9a-f]{40}$ ]]
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]]
pkg="ff-workcli-clean-remote-$VERSION.tgz"
zip="clean-remote-$VERSION-source.zip"
jq -se 'length == 1 and (.[0] | type == "object")' provenance.sigstore.json >/dev/null
for file in SHA256SUMS.txt "$pkg" "$zip"; do
  id=$(gh attestation verify "$file" --repo "$REPO" \
    --bundle provenance.sigstore.json \
    --signer-workflow "$REPO/.github/workflows/attest.yml" \
    --source-ref refs/heads/main --source-digest "$COMMIT" \
    --deny-self-hosted-runners --format json \
    --jq '.[].verificationResult | select((.statement.subject | length) == 3) | .signature.certificate.sourceRepositoryIdentifier')
  [[ "$id" == "$REPO_ID" ]]
done
for file in "$pkg" "$zip"; do
  hash=$(sha256sum --binary "$file" | cut -d ' ' -f1)
  printf '%s  %s\n' "$hash" "$file"
done | cmp - SHA256SUMS.txt
printf '三份制品的签名来源和清单匹配。\n'
```

命令按 GitHub CLI 默认的 SLSA provenance v1 类型逐件验证同一份签名声明。任一步失败、字段缺失、身份不符或未见最后的成功提示，都应停止使用。不要放宽仓库、工作流、分支或提交限制来跳过失败。单独校验 SHA-256 不能确认来源。

使用 `--bundle` 时，CLI 只按签发时的名称核对仓库，所以上述命令还比对证书中的仓库数字 ID。若已获准联网，可另行从 GitHub 查询当前仓库的证明作补充核对。省略 `--bundle` 后可能返回多条记录；须至少一条合格，逐条核对所采用记录的仓库 ID 和提交，不要把多行结果当作单个 ID。完全离线验签须预先在可信联网环境执行 `gh attestation trusted-root > trusted_root.jsonl`，独立安全转交并及时更新信任根；在上面的 `gh attestation verify` 命令保留 `--bundle` 并增加 `--custom-trusted-root trusted_root.jsonl`。不要接受下载包自行提供的信任根。

## 公开范围与限制

签名审批只控制 `sign` 作业。`build` 成功后待签文件就已上传，有读取权限的人可能在审批前下载。启用前审查源码、历史、账号展示、文件名和日志；不能接受这些披露时不要触发。

公开仓库使用公共 Sigstore，证明会进入公开、不可变的透明日志。仓库和工作流标识、提交、触发事件、运行链接、制品名和摘要等信息可能长期可见，运行记录也可能关联发起人和审阅人的账号。项目署名和 artifact 到期都不能消除这种关联。私有仓库使用 GitHub 的私有 Sigstore，不写入公共透明日志。

证明把文件和构建身份、提交关联起来。判断是否信任该提交的代码、依赖、运行器和审查流程仍由使用者负责；签名不保证代码安全、可复现或已经通过实际演示。后续分发须另行批准，只取验签通过的原件，不能重打包后沿用证明。

官方参考：[签名与隐私边界](https://docs.github.com/en/actions/concepts/security/artifact-attestations) · [权限与计划](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations) · [环境保护](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) · [不创建部署记录](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments) · [多文件与 bundle](https://github.com/actions/attest/tree/1e69f48acb82d1966a394da916b4c1698aa569d6) · [验签参数](https://cli.github.com/manual/gh_attestation_verify) · [离线验证与仓库 ID](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline)
