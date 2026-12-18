**I will never operate a public relay or sell memberships. I share clean-remote freely as open source.**

# clean-remote

Continue a DeepSeek Harness (DSH) session from your phone’s browser. Check progress, send tasks and respond to approvals. Your computer connects to your own relay, so you can keep the desktop DSH port private. No mobile app is required.

<!-- download:start -->
**[Download v0.1.2](../../../releases/tag/v0.1.2)** · Windows DSH 0.3.x (from `0.3.0-rc.2`) · [中文](../README.md)

Choose `ff-workcli-clean-remote-0.1.2.tgz` and [verify the signatures](ARTIFACTS.md) before installing. The package includes the desktop plugin, relay and mobile web client.
<!-- download:end -->

## First connection

1. **Server:** Set up a [self-hosted HTTPS relay](SELF-HOST.md) with WebSocket support. Skip this step if you already have one.
2. **Computer:** Install the `.tgz` in the DSH plugin manager. Open **Settings → clean-remote**. Enter your relay URL and access key, or select **Import JSON**. Save, select **Test connection**, then turn on **Allow remote access** after both checks pass.
3. **Phone:** Select **Add new device** on the computer. Scan the QR code with your regular browser and tap **Pair**. Select **Allow** on the computer only if all six digits match. Next time, open the relay URL in the same browser or use **Scan to reconnect**.

**Check for updates:** Select **Check for updates** in the plugin details or settings. Only a click contacts GitHub. Nothing installs automatically. Install this version manually if upgrading from an older release. Keep existing pairings. To recognize repeat invitations, also update the [web client on the relay](SELF-HOST.md).

## Safety

Pair only devices you control. They can read workspace files, submit tasks and answer approvals. The access file contains a plaintext key for the computer. Never share it, a QR code or an invitation link.

**Lost a phone?** Turn off remote access on the computer, then select **Paired devices → Revoke access**. Leave access off until the removal is saved. [Report security issues privately](../SECURITY.md), not in a public issue.

---

Derivative author and maintainer: **天下粮仓** · [MIT license and credits](../UPSTREAM.md) · [Changelog](../CHANGELOG.md) · [Technical history](TECHNICAL-HISTORY.md) · [Build and contribute](../CONTRIBUTING.md)
