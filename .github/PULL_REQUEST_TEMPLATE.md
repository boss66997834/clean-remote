## 用户可见的变化

请勿通过公开 PR 披露未修复的安全问题，改用本仓库 Security and quality → Advisories → Report a vulnerability。

说明改动前后的使用流程、关联问题和未覆盖的情况。

## 验证与风险

- [ ] 安装依赖前已执行 `node scripts/preflight.mjs`，安装时禁用生命周期脚本，随后执行 `npm run check` 和 `npm run verify:release`，记录运行环境和结果。
- [ ] 涉及桌面接口时说明 `npm run smoke:desktop` 结果，未验证的系统或设备明确标注。
- [ ] 已说明兼容性、配置与配对迁移、权限影响，以及回退办法。
- [ ] 没有凭据、邀请、二维码、真实部署地址、会话资料、可识别的日志或截图。
- [ ] 新代码、图片和依赖的来源与许可可核对。
