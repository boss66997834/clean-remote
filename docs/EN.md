**I will never operate a public relay or sell memberships. I share clean-remote freely as open source.**

# clean-remote for DeepSeek Harness

[中文说明](../README.md) · [Self-hosting guide (Chinese)](SELF-HOST.md) · [Security (Chinese)](../SECURITY.md)

`@ff-workcli/clean-remote` is a standalone DSH plugin. It does not require the full EduWork suite. Continue a DSH session in your phone’s browser through **your own relay**. Your computer connects out. Keep the DSH desktop port private. Remote access is off by default, with no preset relay.

**0.1.0 is the first stable release for Windows DSH 0.3.0-rc.2.** The browser checks host identifiers before navigation. The pairing format is unchanged. Update the relay's bundled web client to use the new checks. Updating the desktop plugin does not deploy a new relay. Test cross-network use, upgrades and mixed versions separately.

Before installing a signed release, pin the project public-key fingerprint through a separate trusted channel. With a trusted copy of the verifier, run `node scripts/verify-signatures.mjs <version> <download-directory>` on the three original files, three matching `.sig` files and the public key. No npm install is needed. These signatures are separate from GitHub build attestations.

Report security issues privately in the distribution repository via **Security and quality → Advisories → Report a vulnerability**. If unavailable, request activation without disclosing details. See the [GitHub setup guide](GITHUB.md) and [signature verification](ARTIFACTS.md) (Chinese).

The [technical history (Chinese)](TECHNICAL-HISTORY.md) traces the move from a local web proxy to an outbound encrypted relay and explains which parts came from the MIT baseline.

**Author and maintainer of the clean-remote derivative: 天下粮仓.** Corrections and additions are licensed under MIT. The original East China Normal University copyright and upstream credits remain in effect. See **Plugins → clean-remote** for the offline documents.

## Build the local archive

Skip this step if you already have a verified `.tgz`. From the source root, use Node.js 24.22.1 or newer and npm (`npm.cmd` in Windows PowerShell):

```sh
node scripts/preflight.mjs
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

Use a dedicated HTTPS origin. Forward HTTP and WebSocket upgrades to `127.0.0.1:8787`, preserving the path, Host and Origin. An `ok` response from `/remote/healthz` confirms HTTP reachability only. `init` ignores forwarded address headers and refuses a non-loopback `HOST` unless `--allow-non-loopback` and an HTTPS base URL are explicitly supplied for that start. This flag does not turn on TLS. Restrict the HTTP listener to your proxy. Explicit environment mode is unchanged.

## Connect your phone

1. Load the verified archive in a dedicated DSH test environment. Transfer **only** `clean-remote.access.json` to the computer using SFTP. It contains **one plaintext key**. Never send it to the phone or put it in chat, commands, logs or source control.
2. In **Settings → clean-remote**, choose **Import access file**, check the domain, port and path, then choose **Confirm address and save** (**Save settings** for manual entry). Run **Test connection**. Check both HTTP reachability and WebSocket registration before turning on **Allow remote access**. Secure or safely remove the exported copies on the server and computer. Keep `relay.env` on the server.
3. Once connected, choose **Add a device**. Scan the QR code in the phone’s regular browser, then tap **Pair**. Check the device name and all six digits on both screens before choosing **Allow** on the computer. The one-use invitation expires in ten minutes. You have five minutes to approve. Do not share the invitation.
4. Reopen the relay address in the same browser to reconnect. If a phone is lost, turn off remote access and use **Paired devices → Revoke access → Confirm revocation** on your computer. This works without registering with the relay. If saving fails, keep access off, fix local storage and retry. After an interrupted shutdown, review the device list before enabling access again. Cancelling an invitation or forgetting a host in the browser does not revoke a device. If you lose a task or approval receipt, check the original session before trying again.

The desktop relay test defaults to 10 seconds per step. The phone waits 20 seconds for the first authentication reply. Each accepts 3–120 whole seconds. Retries use automatic delays by default, or a fixed interval of 1–120 whole seconds. New invitations always use three fields for compatibility. Generate a fresh one if an older page rejected a link. First pairing uses the page default. Updated phone clients sync settings after successful authentication for subsequent connections. Pairing codes, approval time and heartbeats are unchanged.

Only pair devices you control. They can read workspace files, submit tasks and answer approvals. The relay serves browser code, so it must also be trusted. Do not share its origin with other sites. DSH, tools and model providers retain their own network settings.

This independent MIT project derives from the historical ECNU/EduWork remote module 0.1.2. Thanks to JunieXD and Paraso42. See [provenance](../UPSTREAM.md), [MIT license](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md).
