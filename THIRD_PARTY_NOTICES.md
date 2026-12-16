# 第三方声明

本项目 @ff-workcli/clean-remote 基于 ECNU/EduWork 的 @eduwork/dsh-remote-access 0.1.2 历史 MIT 源码。Copyright (c) 2026 East China Normal University。感谢 JunieXD（实现，#192）和 Paraso42（原型，#180；合作贡献记录 #206）。

clean-remote 衍生版作者与维护者：天下粮仓。新增与修改部分按 MIT 提供，不改变原始代码与第三方依赖的许可。来源与改动见 UPSTREAM.md，完整版权声明与许可见 LICENSE。

构建按实际打包的依赖收集许可全文，随包放在 lib/THIRD_PARTY_LICENSES.txt，浏览器可在中继基址下的 licenses.txt 离线读取同一份声明与原文。精确版本由 package-lock.json 锁定。

- 加密与字节处理：noise-handshake、b4a（Apache-2.0），sodium-javascript、sodium-universal、blake2b-wasm、siphash24、xsalsa20（MIT），blake2b、chacha20-universal、nanoassert、sha256-universal、sha512-universal（ISC）。
- sha256-wasm 2.2.2 与 sha512-wasm 2.3.4 的 npm 清单声明 ISC，包中附带 MIT 文本，署名 Copyright (c) 2020 Christophe Diederichs。两者均保留所附 MIT 全文，并补充清单对应的 ISC 文本；不据此推定作者另行授予双许可证。
- 中继服务：ws（MIT）。
- RPC 数据校验与本地二维码：zod、uqr（MIT）。

DeepSeek Harness、Cordis、Schemastery 和 React 在运行时由宿主提供，不随包分发。图标为本项目新绘。本项目为独立衍生作品，不代表原项目、学校或平台，未获其官方背书。
