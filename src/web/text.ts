const zh = {
  lang: 'zh-CN', title: 'clean-remote', intro: '通过自己的中继连接电脑，无需平台账号。', licenses: '开源许可',
  hosts: '已配对的电脑', first: '连接第一台电脑', noHosts: '在电脑的 DSH 中打开“设置 → clean-remote → 添加设备”。用手机扫描二维码，或在下方粘贴链接。',
  confirmForget: '从此浏览器移除“{name}”？再次连接需要重新配对。要撤销授权，请在电脑上移除此设备。',
  wrongRelay: '链接与当前中继地址不符。请核对电脑上的地址后直接打开原链接。',
  cancel: '取消', cancelled: '已取消配对。', pairing: '正在建立加密连接…', copyFailed: '复制失败，请在电脑上重新复制链接。',
  storage: '无法读写配对信息。请允许浏览器保存网站数据，再重新配对。', secure: '请使用 HTTPS 打开自己的中继地址。',
  connected: '已连接“{name}”', paused: '自动重连已暂停。请检查网络和电脑状态，再重试。', denied: '连接被拒绝，已停止重试。请检查电脑端的授权。',
  startFailed: '未能启动远程界面，请检查网络后重新加载。',
  starting: '加密已连接，正在启动 DSH…', later: '稍后', list: '电脑列表', leave: '断开并返回列表',
  noReceipt: '未收到操作回执。请先核对电脑上的任务或审批状态，避免重复提交。',
  limited: '此操作仅限在电脑上完成。', slowStart: 'DSH 仍未就绪。可继续等待，或重新加载页面。',
  open: '打开', forget: '移除',
  pasteLabel: '配对链接', pastePlaceholder: '粘贴电脑上显示的配对链接', pasteGo: '继续', badLink: '无法识别配对链接。请在电脑上重新添加设备，用系统浏览器扫码或粘贴完整链接（包括 # 后的内容）。',
  pairTitle: '添加这台设备', deviceName: '设备名称', deviceNameHint: '将显示在电脑上，用于识别此设备。', pairGo: '开始配对',
  pairOwn: '请只与自己的电脑配对。配对后，这台电脑提供的界面将在此浏览器中运行，并可使用此浏览器与其他电脑的配对。',
  iosInstall: '主屏幕应用与浏览器分别保存配对。若要从主屏幕连接，请复制链接，轻点“分享 → 添加到主屏幕”，再从主屏幕打开并粘贴链接。',
  copyLink: '复制配对链接', copied: '已复制', pairHere: '仍在此处配对',
  confirmTitle: '请在电脑上确认', confirmHint: '请核对电脑上显示的配对码与此处一致，然后在电脑上点击“允许”。',
  paired: '配对成功，正在打开…',
  refused: {
    'invalid-invite': '配对链接已失效，请在电脑上重新添加设备。',
    'unknown-device': '此设备已不在电脑的配对列表中，请重新配对。',
    declined: '电脑已拒绝此次配对。',
    timeout: '电脑未确认，配对已取消。',
    revoked: '此设备已在电脑上被移除，请重新配对。',
  },
  hostOffline: '电脑不在线。请确认电脑已开机、DSH 正在运行且已在 clean-remote 中允许远程访问。',
  connectFailed: '连接中断或超时。请检查网络，在电脑上重新生成配对链接。',
  authenticating: '等待电脑回复认证请求，剩余 {seconds} 秒',
  timingNotSaved: '未能保存等待时间设置。本页仍会使用新设置。',
  connecting: '正在连接“{name}”…', waitingOffline: '“{name}”不在线，{seconds} 秒后重试', waitingLost: '连接已断开，{seconds} 秒后重连',
  retry: '立即重试', back: '返回', update: '有新版本可用。', reload: '重新加载',
  noServiceWorker: '此浏览器不支持远程访问，请换用其他浏览器或退出无痕模式。',
}

const en: typeof zh = {
  lang: 'en', title: 'clean-remote', intro: 'Connect through your own relay. No platform account required.', licenses: 'Open-source licenses',
  hosts: 'Paired computers', first: 'Connect your first computer', noHosts: 'In DSH on your computer, open Settings → clean-remote → Add a device. Scan the QR code or paste the link below.',
  confirmForget: 'Remove “{name}” from this browser? You will need to pair again. To revoke access, remove this device on the computer.',
  wrongRelay: 'This link is for a different relay. Check the address on your computer and open the original link directly.',
  cancel: 'Cancel', cancelled: 'Pairing cancelled.', pairing: 'Making an encrypted connection…', copyFailed: 'Could not copy. Copy the link again on the computer.',
  storage: 'Could not access pairing data. Allow site storage in this browser, then pair again.', secure: 'Open your relay over HTTPS.',
  connected: 'Connected to “{name}”', paused: 'Automatic retries paused. Check your network and computer, then retry.', denied: 'Connection refused. Retries stopped. Check access on the computer.',
  startFailed: 'Could not start the remote interface. Check your connection and reload.',
  starting: 'Encrypted channel connected. Starting DSH…', later: 'Later', list: 'Computers', leave: 'Disconnect and return',
  noReceipt: 'No receipt. Check the task or approval on your computer before sending it again.',
  limited: 'Complete this action on your computer.', slowStart: 'DSH is not ready yet. Wait or reload the page.',
  open: 'Open', forget: 'Remove',
  pasteLabel: 'Pairing link', pastePlaceholder: 'Paste the pairing link shown on the computer', pasteGo: 'Continue', badLink: 'Unrecognized pairing link. Add the device again on the computer, then scan or paste the entire link, including the part after #, in your system browser.',
  pairTitle: 'Add this device', deviceName: 'Device name', deviceNameHint: 'Shown on the computer to identify this device.', pairGo: 'Pair',
  pairOwn: 'Pair only with your own computer. Once paired, the interface it provides runs in this browser and can use this browser\'s pairings with other computers.',
  iosInstall: 'The Home Screen app and browser save pairings separately. To use the app, copy the link, choose Share → Add to Home Screen, then open the app and paste the link.',
  copyLink: 'Copy pairing link', copied: 'Copied', pairHere: 'Pair here anyway',
  confirmTitle: 'Confirm on the computer', confirmHint: 'Check that the computer shows the same pairing code, then click Allow on the computer.',
  paired: 'Paired. Opening…',
  refused: {
    'invalid-invite': 'This pairing link has expired. Add the device again on the computer.',
    'unknown-device': 'This device is no longer paired with the computer. Pair it again.',
    declined: 'The computer declined the pairing.',
    timeout: 'The pairing was not confirmed on the computer and has been cancelled.',
    revoked: 'This device was removed on the computer. Pair it again.',
  },
  hostOffline: 'The computer is offline. Check that it is on, DSH is running and access is enabled in clean-remote.',
  connectFailed: 'Connection interrupted or timed out. Check your network and create a new pairing link on the computer.',
  authenticating: 'Waiting for the computer to authenticate this device. {seconds} s remaining',
  timingNotSaved: 'Could not save the new wait times. They still apply on this page.',
  connecting: 'Connecting to "{name}"…', waitingOffline: '"{name}" is offline. Retrying in {seconds} s', waitingLost: 'Disconnected. Reconnecting in {seconds} s',
  retry: 'Retry now', back: 'Back', update: 'A new version is available.', reload: 'Reload',
  noServiceWorker: 'This browser does not support remote access. Use another browser or leave private browsing.',
}

export const textFor = (language: string): typeof zh => language.toLowerCase().startsWith('zh') ? zh : en

export const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''))

/** Use the deadline rather than counting ticks: background tabs can miss many seconds. */
export const fillWait = (template: string, until: number, name = ''): string =>
  fill(template, { name, seconds: Math.max(0, Math.ceil((until - Date.now()) / 1000)) })
