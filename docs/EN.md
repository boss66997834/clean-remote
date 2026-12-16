**I will never operate a public relay or sell memberships. I share clean-remote freely as open source.**

# clean-remote for DeepSeek Harness

[中文说明](../README.md) · [Self-hosting guide (Chinese)](SELF-HOST.md) · [Security (Chinese)](../SECURITY.md)

`@ff-workcli/clean-remote` is a standalone DSH plugin. It does not require the full EduWork suite. Continue a DSH session in your phone’s browser through **your own relay**. Your computer connects out. Keep the DSH desktop port private. Remote access is off by default, with no preset relay.

**0.1.0-rc.2 is a release candidate targeting Windows DSH 0.3.0-rc.2.** Installation, upgrades, real phones on separate networks and mixed versions still need hands-on confirmation in a test environment. Use matching versions of the plugin, relay and web client.

The [technical history (Chinese)](TECHNICAL-HISTORY.md) traces the move from a local web proxy to an outbound encrypted relay and explains which parts came from the MIT baseline.

**Author and maintainer of the clean-remote derivative: 天下粮仓.** Corrections and additions are licensed under MIT. The original East China Normal University copyright and upstream credits remain in effect. See **Plugins → clean-remote** for the offline documents.

## Build the local archive

Skip this step if you already have a verified `.tgz`. From the source root, use Node.js 24.22.1 or newer and npm (`npm.cmd` in Windows PowerShell):

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run verify:release
npm pack --ignore-scripts
```

The verification step checks a temporary package. The last command keeps a local archive without publishing it. For an optional isolated test from a target Windows DSH session, run `npm run smoke:desktop`.

## Start the relay

Manage SSH and SFTP yourself. Neither the plugin nor the web client needs SSH credentials. Use a dedicated non-root user and Node.js 24.22.1 or newer. Verify and extract the archive. Run `init` and `export` in a shell without `RELAY_ACCESS_KEYS` or `RELAY_URL` set. From the directory containing `package/`, substitute your own HTTPS address and a private directory outside the web root:

```sh
node package/lib/relay.js init --url https://relay.example.org/remote/ --dir "$HOME/.clean-remote"
```

This creates `relay.env` and `clean-remote.access.json` and starts the relay in the foreground. Add `--no-start` to prepare the files only. Running the same command again reuses the configuration without overwriting files, rotating the key or replacing a missing export. Do not start a second listener. Once the old export has been moved away, explicitly reissue a single-key export with `node package/lib/relay.js export --dir "$HOME/.clean-remote"`.

Use a dedicated HTTPS origin. Forward HTTP and WebSocket upgrades to `127.0.0.1:8787`, preserving the path, Host and Origin. An `ok` response from `/remote/healthz` confirms HTTP reachability only. Existing relays can keep using `RELAY_URL` and `RELAY_ACCESS_KEYS` with `node package/lib/relay.js`; enter the matching URL and key manually. There is no automatic migration.

## Connect your phone

1. Load the verified archive in a dedicated DSH test environment. Transfer **only** `clean-remote.access.json` to the computer using SFTP. It contains **one plaintext key**. Never send it to the phone or put it in chat, commands, logs or source control.
2. In **Settings → clean-remote**, choose **Import access file**, check the domain, port and path, then choose **Confirm address and save** (**Save settings** for manual entry). Run **Test connection**. Check both HTTP reachability and WebSocket registration before turning on **Allow remote access**. Secure or safely remove the exported copies on the server and computer. Keep `relay.env` on the server.
3. Once connected, choose **Add a device**. Scan the QR code in the phone’s regular browser, then tap **Pair**. Check the device name and all six digits on both screens before choosing **Allow** on the computer. The one-use invitation expires in ten minutes. You have five minutes to approve. Do not share the invitation.
4. Reopen the relay address in the same browser to reconnect. To revoke access, remove the device **on the computer**. Removing it in the browser only forgets the local record. If you lose a task or approval receipt, check the original session before trying again.

The desktop relay test defaults to 10 seconds per step. The phone waits 20 seconds for the first authentication reply. Each accepts 3–120 whole seconds. Retries use automatic delays by default, or a fixed interval of 1–120 whole seconds. New invitations always use three fields for compatibility. Generate a fresh one if an older page rejected a link. First pairing uses the page default. Updated phone clients sync settings after successful authentication for subsequent connections. Pairing codes, approval time and heartbeats are unchanged.

Only pair devices you control. They can read workspace files, submit tasks and answer approvals. The relay serves browser code, so it must also be trusted. Do not share its origin with other sites. DSH, tools and model providers retain their own network settings.

This independent MIT project derives from the historical ECNU/EduWork remote module 0.1.2. Thanks to JunieXD and Paraso42. See [provenance](../UPSTREAM.md), [MIT license](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md).
