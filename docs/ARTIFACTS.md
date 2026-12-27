# 下载与验签

先确认版本，再核对签名。验签前不要执行、安装或解压下载的文件。

## 下载哪些文件

在 GitHub Releases → `v0.1.5` → **Assets** 中下载以下七个文件，放到同一个空目录。

| 用途 | 原件 | 对应签名 |
| --- | --- | --- |
| 安装插件、部署中继 | `clean-remote-0.1.5.tgz` | `clean-remote-0.1.5.tgz.sig` |
| 查看源码 | `clean-remote-0.1.5-source.zip` | `clean-remote-0.1.5-source.zip.sig` |
| 校对两个归档的摘要 | `SHA256SUMS.txt` | `SHA256SUMS.txt.sig` |

第七个文件是公钥 `clean-remote-signing-key-v1.pem`。GitHub 自动生成的 **Source code** 不在这组签名范围内，不能替代上表中的源码 ZIP。

为兼容 0.1.2，另有 `ff-workcli-clean-remote-0.1.5.tgz` 及其 `.sig`。它们与短名的两份文件分别完全相同，只需下载一对。签名清单仍记录长名，勿改写。若使用旧版验签工具，选带前缀的一对；使用短名时按下方方法核对。

项目公钥 v1 指纹（SHA-256，SPKI DER）：

```text
fa52e8d7dd1c98bfdbd8fe265b3064d3b888371f6a6039f95255f8efaa1ca319
```

首次使用时，请从独立可信渠道确认并保存指纹。仅凭同一下载页的公钥和指纹，无法排除整页内容被替换的风险。

## 方法一：Node.js 离线核验

如果已有可信的源码副本，在它的根目录执行下列命令。把 `downloads` 换成存放七份文件的目录。版本号不带 `v`，无需安装依赖。没有可信源码时用方法二。

```sh
node scripts/verify-signatures.mjs 0.1.5 downloads
```

使用 0.1.3 或更新版本的脚本。显示 `PASS` 且退出码为零，表示公钥、签名、文件名和两个摘要均匹配。若九件全下载，脚本还会核对两份安装包和对应签名是否分别一致。

## 方法二：OpenSSL 核验

在下载目录中用 Bash、OpenSSL、GNU `sha256sum`、`cut` 和 `cmp` 执行。确认 `expected` 和你独立核对的指纹一致。

```bash
set -euo pipefail
key=clean-remote-signing-key-v1.pem
version=0.1.5
expected=fa52e8d7dd1c98bfdbd8fe265b3064d3b888371f6a6039f95255f8efaa1ca319
actual=$(openssl pkey -pubin -in "$key" -outform DER | sha256sum | cut -d ' ' -f1)
[[ "$actual" == "$expected" ]] || exit 1
pkg="clean-remote-$version.tgz"
zip="clean-remote-$version-source.zip"
for file in SHA256SUMS.txt "$pkg" "$zip"; do
  openssl dgst -sha256 -verify "$key" -signature "$file.sig" "$file"
done
pkg_hash=$(sha256sum --binary "$pkg" | cut -d ' ' -f1)
zip_hash=$(sha256sum --binary "$zip" | cut -d ' ' -f1)
printf '%s  %s\n' "$pkg_hash" "ff-workcli-$pkg" "$zip_hash" "$zip" | cmp - SHA256SUMS.txt
printf '签名、文件名与摘要全部匹配。\n'
```

应看到三次 `Verified OK` 和最后的匹配提示。任一步失败请停止安装，核实是否下载了同一版本的文件，必要时[私下报告](../SECURITY.md)。

签名采用 ECDSA P-256 / SHA-256，签名文件为 DER 格式。它证明项目密钥签过这些文件，不代表 GitHub 构建来源证明、Windows 代码签名证书或程序安全保证。
