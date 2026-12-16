# 在自己的服务器部署中继

这份说明用于新的演示环境。需要一台可自行管理的服务器、受信任的 HTTPS 域名、支持 WebSocket 的反向代理，以及运行目标版本 DSH 的电脑。SSH 仅用于你自行上传和管理服务；插件和浏览器都不需要 SSH 账号。不要把 DSH 的桌面监听端口映射到公网。

下文示例用 `https://relay.example.org/remote/`。请把示例域名换成自己的专用域名，并确保电脑和手机都能访问。`127.0.0.1` 只适合同机自测，手机上的这个地址指手机自己。

## 1. 准备中继

用自己的 SSH 客户端上传已核对摘要的 `ff-workcli-dsh-remote-selfhost-0.1.0-beta.1.tgz`。下面的 Linux 示例由专用非管理员用户执行，要求 Node.js ≥ 24.22.1、OpenSSL、tar。每版用新目录，已有目录不要覆盖。不要用同一地址并行运行两套中继。

```sh
sha256sum ff-workcli-dsh-remote-selfhost-0.1.0-beta.1.tgz
mkdir selfhost-demo && tar -xzf ff-workcli-dsh-remote-selfhost-0.1.0-beta.1.tgz -C selfhost-demo
node selfhost-demo/package/lib/relay.js --help
```

解压后保留完整的 `package` 目录，包括网页和许可。中继已打包，无需 npm 安装。先用你掌控的密码管理器生成独立随机接入密钥；也可在服务器上首次创建受保护的环境文件。以下命令只用于新文件；先把 `RELAY_URL` 改为实际地址。密钥不显示在命令行中。

```sh
umask 077
(
  set -eC
  relay_key=$(openssl rand -hex 32)
  printf '%s\n' 'RELAY_URL=https://relay.example.org/remote/' \
    'HOST=127.0.0.1' 'PORT=8787' 'RELAY_CLIENT_IP_HEADER=X-Real-IP' \
    "RELAY_ACCESS_KEYS=$relay_key" > relay.env
)
```

用自己的安全工具将密钥转到电脑的 DSH 设置页一次。不要发到聊天、源代码、日志或工单。启动前确认这个文件只对服务用户可读，且不是他人提供的任意环境变量集合。启动后保留终端，先做前台验收；正式托管另行安排。

```sh
node --env-file=relay.env selfhost-demo/package/lib/relay.js
```

| 环境变量 | 约束 |
| --- | --- |
| `RELAY_URL` | 从浏览器看到的外部基址。HTTPS；HTTP 仅允许回环。允许简洁的 `/remote/` 子路径，禁止凭据、查询串、片段、百分号转义或点路径。按规范化后的地址签名。 |
| `RELAY_ACCESS_KEYS` | 逗号分隔，可用于轮换。每项至少 32 个可打印 ASCII 字符，不含空格、逗号。推荐 32 个随机字节编码为 64 个十六进制字符。 |
| `HOST`、`PORT` | 默认 `127.0.0.1:8787`，服务本身只提供 HTTP，建议与代理同机。`PORT=0` 仅用于分配临时测试端口。 |
| `RELAY_CLIENT_IP_HEADER` | 可不设置。仅信任回环直连的代理写入的单一 IP，反向代理必须覆盖同名头。若有容器或多层代理且无法保证来源，留空；届时按直连地址限流。 |

## 2. 配置 HTTPS 和 WebSocket

下面是添加到独立 Nginx HTTPS 虚拟主机的示例片段，证书、域名、监听端口和防火墙由部署者管理。先在演示站点用 `nginx -t` 验证。不要透传任意客户端提供的真实地址头。保持 Host 和 Origin 正确，保留 `/remote/` 前缀；`proxy_pass` 末尾不加斜线。为简化示例，要求访问者直接打开有尾斜线的基址。

```nginx
location = /remote { return 308 /remote/; }
location ^~ /remote/ {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 180s;
    proxy_send_timeout 180s;
    proxy_buffering off;
    access_log off;
}
```

不注入广告、分析脚本或第三方加速脚本，不缓存入口页和 Service Worker，不在代理重写路径。管理员应自行评估日志策略；主机公钥标识会出现在部分请求路径里。

```sh
curl --fail --silent --show-error https://relay.example.org/remote/healthz
```

返回 `ok` 只说明 HTTP 可达。**桌面“测试连接”还会核验 WSS 与密钥注册**，并在当前没有控制连接时短暂建立测试注册。测试会为该基址生成并保存一份本地身份；不会替你开启远程访问。

## 3. 在演示电脑上启用

1. 先核验 DSH 为 `0.3.0-rc.2`。只在获准的演示环境使用插件管理器安装本地 `.tgz`，指定文件的绝对路径。先检查同名包、来源和启用状态；若提示版本不符、必须重启或同名包已存在，暂停核对，不加版本豁免、不卸载在用插件。
2. 确认 `@ff-workcli/dsh-remote-selfhost` 已启用、条目 `ff-remote-selfhost` 已运行。安装会改变该环境的包清单；远程访问开关另行控制，默认关。浏览器按 DSH 提示刷新，在本机设置页保存基址、接入密钥及可选电脑名。只有本机管理入口可配置。
3. 测试通过再开启。等候“中继已连接”，点“添加设备”。使用手机系统浏览器，允许网站数据；不要用聊天软件的内置浏览器或无痕模式。核对电脑端与手机端全部六位数字及设备名再允许。
4. 若用 iOS 主屏幕入口，先把网页添加到主屏幕，再从该入口粘贴新邀请。不同浏览器及主屏幕应用可能各自保存独立配对。手机需支持 WebCrypto、Service Worker、IndexedDB、`Promise.withResolvers` 和 `DecompressionStream`。

## 4. 断网、迁移与恢复

| 现象 | 处理 |
| --- | --- |
| 可达但验证失败 | 核对代理是否透传 Upgrade、路径和 Origin；再核对规范化地址、接入密钥是否配套。拒绝或协议不符时先修配置，勿循环提交。 |
| 手机提示电脑离线 | 保持电脑开机且 DSH 在运行，检查开关与中继状态。回到前台会检查旧连接。连续失败按 1、2、5、10、30 秒等待，之后暂停；手动重试开始下一轮。 |
| 未收到任务或审批回执 | 打开原会话核对任务或待办状态，再决定是否再次操作。自动恢复连接不会重发写请求；刷新页面可能丢失未保存的输入。 |
| 中继连通但页面未就绪 | 等待 DSH 事件流就绪；30 秒未就绪时可选择重新加载。如果没有进入配对界面，检查可信证书、浏览器版本和网站数据权限。 |
| 手机丢失或不再授权 | 在电脑上逐台撤销。只有撤销才会使设备旧授权失效。仅改中继口令或在手机上移除记录不能替代撤销。 |
| 换密钥、地址或服务器 | 同基址换接入密钥时，服务端可短期同时接受新旧密钥；电脑先关闭开关，再换密钥、测试、开启，最后停止接受旧值。服务重载会影响现有连接。更换基址须重填密钥并重新配对；回到旧址可能重新读出旧授权，弃用前先撤销。 |
| 身份文件损坏或丢失 | 不会自动用新身份覆盖损坏文件。先关开关，保留副本；只恢复可信且包含最近撤权状态的备份。无可靠备份则使用新身份，逐台重新确认。 |

中继默认每主机最多 16 条等待或已接通的设备连接，按令牌桶限制每主机每分钟 60 次接入、每直连来源每分钟 10 次失败登记；心跳间隔 25 秒。限额用于资源保护，不对应付费资格。代码位于 `src/relay/relay.ts`，修改后需重建并复测。
