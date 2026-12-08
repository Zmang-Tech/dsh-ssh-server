/**
 * dsh-ssh-server — browser half.
 *
 * A single classic-script plugin module: host list + remote file explorer,
 * file editor/viewer, command terminal, host management and plugin settings.
 * The VM exposes the plugin shape through window.__ModuleLoader__.load; all
 * data access goes through the Host routes under /api/ssh-server/.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ssh-server',
  factory(require) {
    'use strict'
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef, useCallback } = React

    const NS = 'sshServer'
    const PANEL_ID = 'ssh-server'
    const API = '/api/ssh-server'
    const POLL_IDLE_MS = 4000
    const POLL_ACTIVE_MS = 2000
    const TOAST_CLEAR_MS = 6000
    const CONFIRM_CLEAR_MS = 8000
    const MAX_TERMINAL_RUNS = 20
    const MAX_OUTPUT_LINES = 4000

    /** Tab ids in display order; labels come from the dictionaries. */
    const TAB_IDS = ['files', 'terminal', 'hosts', 'settings']

    /** Auth modes accepted by the Host config store. */
    const AUTH_TYPES = ['password', 'privateKey', 'agent']

    /** Host verification modes offered in the settings tab. */
    const VERIFY_MODES = ['accept-new', 'strict', 'off']

    /**
     * Image extensions that can be previewed through GET /read?mode=base64.
     * Everything else that the Host flags as binary is offered as download.
     */
    const IMAGE_MIME = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      bmp: 'image/bmp',
      ico: 'image/x-icon',
      avif: 'image/avif',
    }

    // ---------------------------------------------------------------------------
    // Dictionaries. Chinese is the primary copy; English mirrors every key.
    // ---------------------------------------------------------------------------
    const ZH = {
      'sidebar.label': 'SSH远程',
      'app.title': 'SSH 远程主机',
      'app.loading': '正在读取主机状态…',
      'app.errorTitle': '无法读取插件状态',
      'app.staleHint': '刷新失败，当前显示的是上次读取的数据',

      'auth.lostTitle': '页面已失去 Host 验证',
      'auth.lostBody': '请刷新页面并重新登录 DSH 后再试。',
      'auth.refreshPage': '刷新页面',

      'header.refresh': '刷新状态',
      'header.settings': '打开设置',
      'header.connectionLine': '{user}@{host}:{port}',
      'header.noHost': '尚未选择主机',
      'header.notConnected': '未连接',
      'header.connect': '连接',
      'header.disconnect': '断开',
      'header.connecting': '连接中…',

      'tabs.label': '页面视图',
      'tab.files': '文件',
      'tab.terminal': '终端',
      'tab.hosts': '主机',
      'tab.settings': '设置',

      'common.confirm': '确认',
      'common.cancel': '取消',
      'common.close': '关闭',
      'common.retry': '重试',
      'common.refresh': '刷新',
      'common.loading': '加载中…',
      'common.saving': '保存中…',
      'common.processing': '处理中…',
      'common.none': '—',
      'common.unknown': '未知',
      'common.copy': '复制',
      'common.copyPath': '复制路径',
      'common.copied': '已复制路径',
      'common.copyFailed': '无法写入剪贴板，请手动复制：{path}',
      'common.open': '打开',
      'common.edit': '编辑',
      'common.delete': '删除',
      'common.download': '下载',
      'common.dismiss': '关闭提示',
      'toast.done': '操作完成',

      'status.connected': '已连接',
      'status.connecting': '连接中',
      'status.disconnected': '未连接',
      'status.error': '错误',
      'status.closed': '已断开',

      'hostPicker.label': '选择主机',
      'hostPicker.placeholder': '选择已保存的主机',
      'hostPicker.search': '搜索主机',
      'hostPicker.empty': '还没有保存的主机',
      'hostPicker.noMatch': '没有匹配的主机',
      'hostPicker.new': '+ 新建主机…',
      'hostPicker.import': '从 ~/.ssh/config 导入',
      'hostPicker.sshConfig': 'SSH 配置：{path}',
      'hostPicker.sshConfigMissing': '未找到 ~/.ssh/config',
      'hostPicker.current': '当前',
      'hostPicker.defaultTag': '默认',
      'hostPicker.listLabel': '已保存的主机列表',

      'files.connectionTitle': '远程会话',
      'files.noHostsTitle': '还没有保存的主机',
      'files.noHostsHint': '新建主机或从 ~/.ssh/config 导入后即可连接。',
      'files.newHost': '新建主机',
      'files.importSshConfig': '从 ~/.ssh/config 导入',
      'files.selectHost': '选择一个主机',
      'files.noSessionTitle': '主机尚未连接',
      'files.noSessionHint': '点击上方“连接”建立 SSH 会话后即可浏览远程文件。',
      'files.connectingHint': '正在建立 SSH 会话…',
      'files.remoteRoot': '远程根目录',
      'files.fingerprint': '主机指纹',
      'files.connectedAt': '连接于 {time}',
      'files.lastError': '最近错误：{message}',
      'files.serverBanner': '服务器标识：{banner}',
      'files.sftpUnsupported': '当前主机不支持 SFTP，文件浏览不可用。',
      'files.explorerTitle': '文件浏览器',
      'files.pathLabel': '远程路径',
      'files.pathPlaceholder': '/root',
      'files.go': '确定',
      'files.up': '上级',
      'files.refresh': '刷新',
      'files.breadcrumbRoot': '根目录',
      'files.loading': '正在读取目录…',
      'files.loadFailed': '目录读取失败',
      'files.emptyDirTitle': '当前目录为空',
      'files.emptyDirHint': '可以在上方工具栏新建文件、文件夹或上传本地文件。',
      'files.colSelect': '选择',
      'files.colName': '名称',
      'files.colSize': '大小',
      'files.colMtime': '修改时间',
      'files.colMode': '权限',
      'files.selected': '已选择 {name}',
      'files.selectHint': '选择项目后可下载、重命名、删除或复制路径',
      'files.toolbar.newFile': '新建文件',
      'files.toolbar.newFolder': '新建文件夹',
      'files.toolbar.upload': '上传',
      'files.toolbar.download': '下载',
      'files.toolbar.rename': '重命名',
      'files.toolbar.delete': '删除',
      'files.toolbar.copyPath': '复制路径',
      'files.toolbar.refresh': '刷新',
      'files.newFileLabel': '新文件名',
      'files.newFolderLabel': '新文件夹名',
      'files.renameLabel': '新名称',
      'files.create': '创建',
      'files.rename': '重命名',
      'files.deleteFileQuestion': '删除文件 {name}？',
      'files.deleteDirQuestion': '删除文件夹 {name} 及其全部内容？',
      'files.nameInvalid': '名称不能为空，也不能包含斜杠',
      'files.uploading': '上传中…',
      'files.uploaded': '已上传 {count} 个文件',
      'files.uploadFailed': '上传失败：{message}',
      'files.entryCount': '{count} 个项目',
      'files.listTruncated': '目录条目过多，只显示前 {shown} 个（共 {total} 个）。',
      'files.openFileAria': '打开文件 {name}',
      'files.openFolderAria': '进入文件夹 {name}',
      'files.selectAria': '选择 {name}',
      'files.typeDir': '目录',
      'files.typeFile': '文件',
      'files.typeLink': '链接',
      'files.typeOther': '其他',
      'files.selectHintShort': '先选择列表中的一个项目',

      'editor.title': '文件编辑器',
      'editor.emptyTitle': '没有打开的文件',
      'editor.emptyHint': '在文件列表中点击文件即可打开查看或编辑。',
      'editor.save': '保存',
      'editor.reload': '重新加载',
      'editor.unsaved': '未保存',
      'editor.shortcut': 'Ctrl/Cmd+S 保存',
      'editor.loading': '正在读取文件…',
      'editor.loadFailed': '文件读取失败',
      'editor.binaryTitle': '二进制文件',
      'editor.binaryHint': '此文件无法以文本方式编辑，可下载后用本地工具打开。',
      'editor.imageTitle': '图片预览',
      'editor.imageLoadFailed': '图片预览加载失败，可下载后查看。',
      'editor.truncatedNotice': '内容已截断',
      'editor.truncatedHint': '文件超过最大读取大小，仅载入了前一部分内容；为避免覆盖远端文件，此处为只读。',
      'editor.imageTruncated': '图片超过最大读取大小，预览可能不完整；建议下载后查看。',
      'editor.size': '大小 {size}',
      'editor.mtime': '修改于 {time}',
      'editor.readOnly': '只读',
      'editor.savedToast': '已保存 {name}',
      'editor.discardQuestion': '关闭 {name}？未保存的修改会丢失。',
      'editor.openCount': '{count} 个已打开文件',
      'editor.switchHostBlocked': '编辑器中有未保存的修改，请先保存或关闭文件再切换主机。',
      'editor.reloadQuestion': '重新加载 {name}？未保存的修改会丢失。',
      'editor.closeAria': '关闭 {name}',
      'editor.downloadAria': '下载 {name}',

      'terminal.title': '命令终端',
      'terminal.commandLabel': '命令',
      'terminal.placeholder': '例如 ls -la 或 systemctl status nginx',
      'terminal.run': '运行',
      'terminal.running': '运行中…',
      'terminal.cwd': '当前目录 {cwd}',
      'terminal.hint': '命令在远程主机上通过当前 SSH 会话执行，页面保留最近 {count} 次运行结果。',
      'terminal.emptyTitle': '还没有运行过命令',
      'terminal.emptyHint': '输入命令后点击“运行”，结果会显示在这里。',
      'terminal.historyTitle': '运行记录',
      'terminal.clearHistory': '清空记录',
      'terminal.cleared': '已清空运行记录',
      'terminal.noSessionTitle': '主机尚未连接',
      'terminal.noSessionHint': '连接主机后才能执行命令。',
      'terminal.execUnsupported': '当前主机不支持命令执行。',
      'terminal.commandRequired': '请输入要执行的命令',
      'terminal.stdout': '标准输出',
      'terminal.stderr': '标准错误',
      'terminal.exitCode': '退出码 {code}',
      'terminal.exitCodeMissing': '退出码 —',
      'terminal.signal': '信号 {signal}',
      'terminal.duration': '耗时 {duration}',
      'terminal.truncated': '输出已截断',
      'terminal.noOutput': '（无输出）',
      'terminal.runCount': '最近 {count} 次',

      'hosts.title': '已保存的主机',
      'hosts.emptyTitle': '还没有保存的主机',
      'hosts.emptyHint': '新建主机或从 ~/.ssh/config 导入后即可连接。',
      'hosts.new': '新建主机',
      'hosts.savedToast': '主机已保存',
      'hosts.savedHint': '管理已保存的主机；密码与口令只保存在 Host 配置文件中。',
      'hosts.deleteQuestion': '删除主机 {label}？此操作不可撤销。',
      'hosts.use': '设为当前',
      'hosts.current': '当前',
      'hosts.default': '默认',
      'hosts.setDefault': '设为默认',
      'hosts.defaultSet': '已设为默认主机',
      'hosts.connect': '连接',
      'hosts.disconnect': '断开',
      'hosts.test': '测试连接',
      'hosts.testing': '测试中…',
      'hosts.edit': '编辑',
      'hosts.delete': '删除',
      'hosts.lastConnected': '上次连接 {time}',
      'hosts.neverConnected': '从未连接',
      'hosts.auth.password': '密码',
      'hosts.auth.privateKey': '私钥',
      'hosts.auth.agent': 'SSH Agent',
      'hosts.remoteRoot': '远程根目录',
      'hosts.fingerprint': '指纹',
      'hosts.importTitle': '从 ~/.ssh/config 导入',
      'hosts.importHint': '导入主机名、用户与端口；已存在的主机会被跳过。',
      'hosts.importPathLabel': 'SSH 配置文件',
      'hosts.importPathPlaceholder': '留空使用默认 ~/.ssh/config',
      'hosts.import': '导入',
      'hosts.importing': '正在导入…',
      'hosts.imported': '已导入 {imported} 个主机，跳过 {skipped} 个',
      'hosts.importFailures': '部分主机导入失败：{message}',
      'hosts.sshConfigPath': 'SSH 配置：{path}',
      'hosts.sshConfigMissing': '未找到 ~/.ssh/config',
      'hosts.form.titleNew': '新建主机',
      'hosts.form.titleEdit': '编辑主机 {label}',
      'hosts.form.label': '显示名称',
      'hosts.form.labelPlaceholder': '例如 测试机',
      'hosts.form.host': '主机地址',
      'hosts.form.hostPlaceholder': '例如 172.17.1.174',
      'hosts.form.port': '端口',
      'hosts.form.username': '用户名',
      'hosts.form.usernamePlaceholder': '例如 root',
      'hosts.form.authType': '认证方式',
      'hosts.form.password': '密码',
      'hosts.form.passwordKeep': '留空表示不修改已保存的密码',
      'hosts.form.passwordClear': '清除已保存的密码',
      'hosts.form.privateKeyPath': '私钥路径',
      'hosts.form.privateKeyPlaceholder': '例如 ~/.ssh/id_ed25519',
      'hosts.form.passphrase': '私钥口令',
      'hosts.form.passphraseKeep': '留空表示不修改已保存的口令',
      'hosts.form.passphraseClear': '清除已保存的口令',
      'hosts.form.remoteRoot': '远程根目录',
      'hosts.form.remoteRootPlaceholder': '/root',
      'hosts.form.tags': '标签',
      'hosts.form.tagsPlaceholder': '用逗号分隔，可留空',
      'hosts.form.hint': '密码与口令只在保存时写入 Host 配置文件，页面不会长期保留。',
      'hosts.form.keyHint': 'Host 所在机器上的私钥文件路径，支持 ~。',
      'hosts.form.remoteRootHint': '连接后默认打开的远程绝对路径。',
      'hosts.form.agentHint': '使用 Host 所在机器上运行的 ssh-agent 中的私钥。',
      'hosts.form.save': '保存主机',
      'hosts.form.cancel': '取消编辑',
      'hosts.form.revealPassword': '读取已保存的密码',
      'hosts.form.revealPassphrase': '读取已保存的口令',
      'hosts.form.revealEmpty': '没有保存该凭据',
      'hosts.form.testOk': '连接成功，耗时 {latency} ms',
      'hosts.form.testOkFingerprint': '连接成功，耗时 {latency} ms，主机指纹 {fingerprint}',
      'hosts.form.testFailed': '连接失败：{message}',
      'hosts.form.required': '{field}不能为空',
      'hosts.form.portInvalid': '端口必须是 1 到 65535 之间的整数',
      'hosts.form.keyRequired': '请填写私钥路径',

      'settings.title': '插件设置',
      'settings.configTitle': '配置文件',
      'settings.configPath': '配置路径',
      'settings.configFallback': '回退路径',
      'settings.configWritable': '可写',
      'settings.configReadOnly': '只读',
      'settings.configExists': '文件已存在',
      'settings.configMissing': '文件尚未创建',
      'settings.configReloadedAt': '读取于 {time}',
      'settings.configStatus': '状态',
      'settings.reload': '重新加载',
      'settings.reloading': '重新加载中…',
      'settings.copyPath': '复制路径',
      'settings.openPath': '打开路径',
      'settings.configError': '配置文件错误：{message}',
      'settings.fallbackWarning': '主配置目录不可写，正在使用回退路径保存主机。',
      'settings.pluginTitle': '插件设置',
      'settings.hostVerification': '主机指纹校验',
      'settings.hostVerificationHint': 'accept-new 接受首次连接的新主机，strict 仅接受已记录指纹的主机，off 跳过校验。',
      'settings.verify.acceptNew': '接受新主机（accept-new）',
      'settings.verify.strict': '严格校验（strict）',
      'settings.verify.off': '跳过校验（off）',
      'settings.connectTimeout': '连接超时',
      'settings.commandTimeout': '命令超时',
      'settings.keepaliveInterval': '保活间隔',
      'settings.maxReadBytes': '最大读取大小',
      'settings.maxListEntries': '最大目录条目',
      'settings.defaultHost': '默认主机',
      'settings.defaultHostNone': '不设置默认主机',
      'settings.secondsUnit': '单位：秒',
      'settings.mibUnit': '单位：MiB',
      'settings.entriesUnit': '单位：条',
      'settings.save': '保存设置',
      'settings.saving': '保存中…',
      'settings.saved': '设置已保存',
      'settings.invalidNumber': '{field}必须是大于 0 的数字',
      'settings.sshTitle': 'SSH 配置',
      'settings.sshPath': 'SSH 配置路径',
      'settings.sshImport': '导入',
      'settings.sshMissing': '未找到 ~/.ssh/config，可先创建该文件或在主机页手动填写路径。',

      'duration.ms': '{value} 毫秒',
      'duration.seconds': '{value} 秒',
      'duration.minutes': '{minutes} 分 {seconds} 秒',
      'size.bytes': 'B',
      'size.kb': 'KB',
      'size.mb': 'MB',
      'size.gb': 'GB',

      'error.unauthorized': '页面验证已失效',
      'error.network': '无法连接 Host，请检查网络',
      'error.timeout': '操作超时，请稍后重试',
      'error.noHost': '还没有选择主机',
      'error.notConnected': '主机尚未连接',
      'error.notFound': '路径不存在',
      'error.permissionDenied': '没有权限访问该路径',
      'error.notEmpty': '目录不为空',
      'error.exists': '目标已存在',
      'error.binary': '二进制文件不能以文本方式编辑',
      'error.sftpDisabled': '该主机不支持 SFTP',
      'error.editAmbiguous': '要替换的文本匹配到多处',
      'error.editNotFound': '没有找到要替换的文本',
      'error.invalidInput': '输入不合法，请检查后重试',
      'error.unknown': '操作失败，请稍后重试',
      'error.withHint': '{hint}：{message}',
    }

    const EN = {
      'sidebar.label': 'SSH remote',
      'app.title': 'SSH remote hosts',
      'app.loading': 'Reading host state…',
      'app.errorTitle': 'Could not read plugin state',
      'app.staleHint': 'Refresh failed; showing the last state that was read.',

      'auth.lostTitle': 'This page lost Host authentication',
      'auth.lostBody': 'Refresh the page and sign in to DSH again.',
      'auth.refreshPage': 'Refresh page',

      'header.refresh': 'Refresh state',
      'header.settings': 'Open settings',
      'header.connectionLine': '{user}@{host}:{port}',
      'header.noHost': 'No host selected',
      'header.notConnected': 'Not connected',
      'header.connect': 'Connect',
      'header.disconnect': 'Disconnect',
      'header.connecting': 'Connecting…',

      'tabs.label': 'Page views',
      'tab.files': 'Files',
      'tab.terminal': 'Terminal',
      'tab.hosts': 'Hosts',
      'tab.settings': 'Settings',

      'common.confirm': 'Confirm',
      'common.cancel': 'Cancel',
      'common.close': 'Close',
      'common.retry': 'Retry',
      'common.refresh': 'Refresh',
      'common.loading': 'Loading…',
      'common.saving': 'Saving…',
      'common.processing': 'Working…',
      'common.none': '—',
      'common.unknown': 'Unknown',
      'common.copy': 'Copy',
      'common.copyPath': 'Copy path',
      'common.copied': 'Path copied',
      'common.copyFailed': 'Could not write to the clipboard; copy it manually: {path}',
      'common.open': 'Open',
      'common.edit': 'Edit',
      'common.delete': 'Delete',
      'common.download': 'Download',
      'common.dismiss': 'Dismiss',
      'toast.done': 'Done',

      'status.connected': 'Connected',
      'status.connecting': 'Connecting',
      'status.disconnected': 'Not connected',
      'status.error': 'Error',
      'status.closed': 'Closed',

      'hostPicker.label': 'Select host',
      'hostPicker.placeholder': 'Select a saved host',
      'hostPicker.search': 'Search hosts',
      'hostPicker.empty': 'No saved hosts yet',
      'hostPicker.noMatch': 'No matching hosts',
      'hostPicker.new': '+ New host…',
      'hostPicker.import': 'Import from ~/.ssh/config',
      'hostPicker.sshConfig': 'SSH config: {path}',
      'hostPicker.sshConfigMissing': '~/.ssh/config not found',
      'hostPicker.current': 'Current',
      'hostPicker.defaultTag': 'Default',
      'hostPicker.listLabel': 'Saved hosts',

      'files.connectionTitle': 'Remote session',
      'files.noHostsTitle': 'No saved hosts yet',
      'files.noHostsHint': 'Create a host or import ~/.ssh/config to connect.',
      'files.newHost': 'New host',
      'files.importSshConfig': 'Import from ~/.ssh/config',
      'files.selectHost': 'Select a host',
      'files.noSessionTitle': 'Host is not connected',
      'files.noSessionHint': 'Use Connect above to open an SSH session and browse remote files.',
      'files.connectingHint': 'Opening the SSH session…',
      'files.remoteRoot': 'Remote root',
      'files.fingerprint': 'Host fingerprint',
      'files.connectedAt': 'Connected {time}',
      'files.lastError': 'Last error: {message}',
      'files.serverBanner': 'Server banner: {banner}',
      'files.sftpUnsupported': 'This host does not support SFTP; file browsing is unavailable.',
      'files.explorerTitle': 'File browser',
      'files.pathLabel': 'Remote path',
      'files.pathPlaceholder': '/root',
      'files.go': 'Go',
      'files.up': 'Up',
      'files.refresh': 'Refresh',
      'files.breadcrumbRoot': 'Root',
      'files.loading': 'Reading directory…',
      'files.loadFailed': 'Could not read the directory',
      'files.emptyDirTitle': 'This directory is empty',
      'files.emptyDirHint': 'Use the toolbar above to create a file or folder, or upload local files.',
      'files.colSelect': 'Select',
      'files.colName': 'Name',
      'files.colSize': 'Size',
      'files.colMtime': 'Modified',
      'files.colMode': 'Mode',
      'files.selected': 'Selected {name}',
      'files.selectHint': 'Select an item to download, rename, delete or copy its path',
      'files.toolbar.newFile': 'New file',
      'files.toolbar.newFolder': 'New folder',
      'files.toolbar.upload': 'Upload',
      'files.toolbar.download': 'Download',
      'files.toolbar.rename': 'Rename',
      'files.toolbar.delete': 'Delete',
      'files.toolbar.copyPath': 'Copy path',
      'files.toolbar.refresh': 'Refresh',
      'files.newFileLabel': 'New file name',
      'files.newFolderLabel': 'New folder name',
      'files.renameLabel': 'New name',
      'files.create': 'Create',
      'files.rename': 'Rename',
      'files.deleteFileQuestion': 'Delete file {name}?',
      'files.deleteDirQuestion': 'Delete folder {name} and everything inside it?',
      'files.nameInvalid': 'Name cannot be empty or contain slashes',
      'files.uploading': 'Uploading…',
      'files.uploaded': 'Uploaded {count} file(s)',
      'files.uploadFailed': 'Upload failed: {message}',
      'files.entryCount': '{count} items',
      'files.listTruncated': 'Too many entries; showing the first {shown} of {total}.',
      'files.openFileAria': 'Open file {name}',
      'files.openFolderAria': 'Open folder {name}',
      'files.selectAria': 'Select {name}',
      'files.typeDir': 'Folder',
      'files.typeFile': 'File',
      'files.typeLink': 'Link',
      'files.typeOther': 'Other',
      'files.selectHintShort': 'Select an item in the list first',

      'editor.title': 'File editor',
      'editor.emptyTitle': 'No open files',
      'editor.emptyHint': 'Click a file in the list to view or edit it.',
      'editor.save': 'Save',
      'editor.reload': 'Reload',
      'editor.unsaved': 'Unsaved',
      'editor.shortcut': 'Ctrl/Cmd+S to save',
      'editor.loading': 'Reading file…',
      'editor.loadFailed': 'Could not read the file',
      'editor.binaryTitle': 'Binary file',
      'editor.binaryHint': 'This file cannot be edited as text; download it and open it in a local tool.',
      'editor.imageTitle': 'Image preview',
      'editor.imageLoadFailed': 'Image preview failed; download the file to view it.',
      'editor.truncatedNotice': 'Content truncated',
      'editor.truncatedHint': 'The file is larger than the read limit, so only the first part was loaded. It is read-only to avoid overwriting the remote file.',
      'editor.imageTruncated': 'The image is larger than the read limit, so the preview may be incomplete; download it to view the whole file.',
      'editor.size': 'Size {size}',
      'editor.mtime': 'Modified {time}',
      'editor.readOnly': 'Read-only',
      'editor.savedToast': 'Saved {name}',
      'editor.discardQuestion': 'Close {name}? Unsaved changes will be lost.',
      'editor.openCount': '{count} open files',
      'editor.switchHostBlocked': 'The editor has unsaved changes; save or close the files before switching hosts.',
      'editor.reloadQuestion': 'Reload {name}? Unsaved changes will be lost.',
      'editor.closeAria': 'Close {name}',
      'editor.downloadAria': 'Download {name}',

      'terminal.title': 'Command terminal',
      'terminal.commandLabel': 'Command',
      'terminal.placeholder': 'For example: ls -la or systemctl status nginx',
      'terminal.run': 'Run',
      'terminal.running': 'Running…',
      'terminal.cwd': 'Working directory {cwd}',
      'terminal.hint': 'Commands run over the current SSH session; the page keeps the last {count} runs.',
      'terminal.emptyTitle': 'No commands run yet',
      'terminal.emptyHint': 'Type a command and press Run to see its output here.',
      'terminal.historyTitle': 'Run history',
      'terminal.clearHistory': 'Clear history',
      'terminal.cleared': 'Run history cleared',
      'terminal.noSessionTitle': 'Host is not connected',
      'terminal.noSessionHint': 'Connect a host to run commands.',
      'terminal.execUnsupported': 'This host does not support command execution.',
      'terminal.commandRequired': 'Enter a command to run',
      'terminal.stdout': 'stdout',
      'terminal.stderr': 'stderr',
      'terminal.exitCode': 'Exit code {code}',
      'terminal.exitCodeMissing': 'Exit code —',
      'terminal.signal': 'Signal {signal}',
      'terminal.duration': 'Took {duration}',
      'terminal.truncated': 'Output truncated',
      'terminal.noOutput': '(no output)',
      'terminal.runCount': 'Last {count} runs',

      'hosts.title': 'Saved hosts',
      'hosts.emptyTitle': 'No saved hosts yet',
      'hosts.emptyHint': 'Create a host or import ~/.ssh/config to connect.',
      'hosts.new': 'New host',
      'hosts.savedToast': 'Host saved',
      'hosts.savedHint': 'Manage saved hosts; passwords and passphrases live only in the Host config file.',
      'hosts.deleteQuestion': 'Delete host {label}? This cannot be undone.',
      'hosts.use': 'Make current',
      'hosts.current': 'Current',
      'hosts.default': 'Default',
      'hosts.setDefault': 'Make default',
      'hosts.defaultSet': 'Default host updated',
      'hosts.connect': 'Connect',
      'hosts.disconnect': 'Disconnect',
      'hosts.test': 'Test connection',
      'hosts.testing': 'Testing…',
      'hosts.edit': 'Edit',
      'hosts.delete': 'Delete',
      'hosts.lastConnected': 'Last connected {time}',
      'hosts.neverConnected': 'Never connected',
      'hosts.auth.password': 'Password',
      'hosts.auth.privateKey': 'Private key',
      'hosts.auth.agent': 'SSH agent',
      'hosts.remoteRoot': 'Remote root',
      'hosts.fingerprint': 'Fingerprint',
      'hosts.importTitle': 'Import from ~/.ssh/config',
      'hosts.importHint': 'Imports host aliases, users and ports; existing hosts are skipped.',
      'hosts.importPathLabel': 'SSH config file',
      'hosts.importPathPlaceholder': 'Leave blank to use the default ~/.ssh/config',
      'hosts.import': 'Import',
      'hosts.importing': 'Importing…',
      'hosts.imported': 'Imported {imported} host(s), skipped {skipped}',
      'hosts.importFailures': 'Some hosts could not be imported: {message}',
      'hosts.sshConfigPath': 'SSH config: {path}',
      'hosts.sshConfigMissing': '~/.ssh/config not found',
      'hosts.form.titleNew': 'New host',
      'hosts.form.titleEdit': 'Edit host {label}',
      'hosts.form.label': 'Display name',
      'hosts.form.labelPlaceholder': 'For example: staging',
      'hosts.form.host': 'Host address',
      'hosts.form.hostPlaceholder': 'For example: 172.17.1.174',
      'hosts.form.port': 'Port',
      'hosts.form.username': 'Username',
      'hosts.form.usernamePlaceholder': 'For example: root',
      'hosts.form.authType': 'Authentication',
      'hosts.form.password': 'Password',
      'hosts.form.passwordKeep': 'Leave blank to keep the saved password',
      'hosts.form.passwordClear': 'Clear the saved password',
      'hosts.form.privateKeyPath': 'Private key path',
      'hosts.form.privateKeyPlaceholder': 'For example: ~/.ssh/id_ed25519',
      'hosts.form.passphrase': 'Key passphrase',
      'hosts.form.passphraseKeep': 'Leave blank to keep the saved passphrase',
      'hosts.form.passphraseClear': 'Clear the saved passphrase',
      'hosts.form.remoteRoot': 'Remote root',
      'hosts.form.remoteRootPlaceholder': '/root',
      'hosts.form.tags': 'Tags',
      'hosts.form.tagsPlaceholder': 'Comma separated, optional',
      'hosts.form.hint': 'Password and passphrase are written to the Host config on save; the page does not keep them long-term.',
      'hosts.form.keyHint': 'Path to the private key file on the machine that runs the Host; ~ is supported.',
      'hosts.form.remoteRootHint': 'Absolute remote path opened by default after connecting.',
      'hosts.form.agentHint': 'Uses keys from the ssh-agent running on the Host machine.',
      'hosts.form.save': 'Save host',
      'hosts.form.cancel': 'Cancel editing',
      'hosts.form.revealPassword': 'Read saved password',
      'hosts.form.revealPassphrase': 'Read saved passphrase',
      'hosts.form.revealEmpty': 'No saved secret for this field',
      'hosts.form.testOk': 'Connected in {latency} ms',
      'hosts.form.testOkFingerprint': 'Connected in {latency} ms, host fingerprint {fingerprint}',
      'hosts.form.testFailed': 'Connection failed: {message}',
      'hosts.form.required': '{field} is required',
      'hosts.form.portInvalid': 'Port must be an integer between 1 and 65535',
      'hosts.form.keyRequired': 'Enter the private key path',

      'settings.title': 'Plugin settings',
      'settings.configTitle': 'Config file',
      'settings.configPath': 'Config path',
      'settings.configFallback': 'Fallback path',
      'settings.configWritable': 'Writable',
      'settings.configReadOnly': 'Read-only',
      'settings.configExists': 'File exists',
      'settings.configMissing': 'File not created yet',
      'settings.configReloadedAt': 'Read at {time}',
      'settings.configStatus': 'Status',
      'settings.reload': 'Reload',
      'settings.reloading': 'Reloading…',
      'settings.copyPath': 'Copy path',
      'settings.openPath': 'Open path',
      'settings.configError': 'Config file error: {message}',
      'settings.fallbackWarning': 'The primary config directory is not writable; the fallback path is used.',
      'settings.pluginTitle': 'Plugin settings',
      'settings.hostVerification': 'Host verification',
      'settings.hostVerificationHint': 'accept-new trusts new hosts on first connect, strict only accepts recorded fingerprints, off skips verification.',
      'settings.verify.acceptNew': 'Accept new hosts (accept-new)',
      'settings.verify.strict': 'Strict (strict)',
      'settings.verify.off': 'Skip verification (off)',
      'settings.connectTimeout': 'Connect timeout',
      'settings.commandTimeout': 'Command timeout',
      'settings.keepaliveInterval': 'Keepalive interval',
      'settings.maxReadBytes': 'Max read size',
      'settings.maxListEntries': 'Max directory entries',
      'settings.defaultHost': 'Default host',
      'settings.defaultHostNone': 'No default host',
      'settings.secondsUnit': 'Unit: seconds',
      'settings.mibUnit': 'Unit: MiB',
      'settings.entriesUnit': 'Unit: entries',
      'settings.save': 'Save settings',
      'settings.saving': 'Saving…',
      'settings.saved': 'Settings saved',
      'settings.invalidNumber': '{field} must be a positive number',
      'settings.sshTitle': 'SSH config',
      'settings.sshPath': 'SSH config path',
      'settings.sshImport': 'Import',
      'settings.sshMissing': '~/.ssh/config was not found; create it first or set a custom path on the Hosts tab.',

      'duration.ms': '{value} ms',
      'duration.seconds': '{value} s',
      'duration.minutes': '{minutes} min {seconds} s',
      'size.bytes': 'B',
      'size.kb': 'KB',
      'size.mb': 'MB',
      'size.gb': 'GB',

      'error.unauthorized': 'Page authentication expired',
      'error.network': 'Cannot reach the Host; check the network',
      'error.timeout': 'The operation timed out; try again',
      'error.noHost': 'No host selected yet',
      'error.notConnected': 'The host is not connected',
      'error.notFound': 'Path does not exist',
      'error.permissionDenied': 'Permission denied for this path',
      'error.notEmpty': 'The directory is not empty',
      'error.exists': 'The target already exists',
      'error.binary': 'Binary files cannot be edited as text',
      'error.sftpDisabled': 'This host does not support SFTP',
      'error.editAmbiguous': 'The text to replace matched more than once',
      'error.editNotFound': 'The text to replace was not found',
      'error.invalidInput': 'Invalid input; check the values and try again',
      'error.unknown': 'The operation failed; try again',
      'error.withHint': '{hint}: {message}',
    }

    // ---------------------------------------------------------------------------
    // Component-owned stylesheet. Every selector is scoped under .ssh- and every
    // color/radius comes from a Host theme token with a fallback.
    // ---------------------------------------------------------------------------
    const CSS = `
.ssh-page {
  --ssh-bg: var(--dsw-alias-bg-base, transparent);
  --ssh-layer-1: var(--dsw-alias-bg-layer-1, var(--ssh-bg));
  --ssh-layer-2: var(--dsw-alias-bg-layer-2, var(--ssh-layer-1));
  --ssh-overlay: var(--dsw-alias-bg-overlay, var(--ssh-layer-1));
  --ssh-border: var(--dsw-alias-border-l1, var(--dsw-alias-border-l2, currentColor));
  --ssh-border-strong: var(--dsw-alias-border-l2, var(--ssh-border));
  --ssh-text: var(--dsw-alias-label-primary, inherit);
  --ssh-text-2: var(--dsw-alias-label-secondary, var(--ssh-text));
  --ssh-text-3: var(--dsw-alias-label-tertiary, var(--ssh-text-2));
  --ssh-caption: var(--dsw-alias-label-caption, var(--ssh-text-3));
  --ssh-accent: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, var(--dsw-alias-state-business-primary, currentColor)));
  --ssh-accent-hover: var(--dsw-alias-button-primary-hover, var(--ssh-accent));
  --ssh-on-accent: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-label-primary-inverted, var(--dsw-alias-label-on-color, var(--ssh-bg))));
  --ssh-hover: var(--dsw-alias-interactive-bg-hover, var(--ssh-layer-2));
  --ssh-ok: var(--dsw-alias-state-success-primary, currentColor);
  --ssh-warn: var(--dsw-alias-state-warn-primary, currentColor);
  --ssh-err: var(--dsw-alias-state-error-primary, currentColor);
  --ssh-idle: var(--dsw-alias-state-idle-primary, var(--ssh-text-3));
  --ssh-run: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary, currentColor));
  --ssh-ring: var(--dsw-focus-ring-color, var(--ssh-run));
  --ssh-radius-card: var(--dsw-radius-lg, 12px);
  --ssh-radius-ctrl: var(--dsw-radius-sm, 6px);
  --ssh-mono: var(--ds-font-family-code, var(--dsh-font-family-code, ui-monospace, SFMono-Regular, Consolas, monospace));
  box-sizing: border-box;
  height: 100%;
  overflow-y: auto;
  padding-top: var(--dsh-frame-top-clearance, 48px);
  padding-right: 24px;
  padding-bottom: 56px;
  padding-left: 24px;
  background: var(--ssh-bg);
  color: var(--ssh-text);
  font-size: 13px;
  line-height: 20px;
}
.ssh-page *,
.ssh-page *::before,
.ssh-page *::after {
  box-sizing: border-box;
}
.ssh-inner {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 1180px;
  margin: 0 auto;
  min-width: 0;
}
.ssh-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
  min-width: 0;
}
.ssh-header-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ssh-brand {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--ssh-accent);
}
.ssh-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ssh-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
}
.ssh-subtitle {
  margin: 0;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--ssh-text-2);
  overflow-wrap: anywhere;
}
.ssh-header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ssh-tabs {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  padding-bottom: 2px;
  min-width: 0;
}
.ssh-tab {
  flex: none;
  height: 28px;
  padding: 0 12px;
  border: 0.5px solid transparent;
  border-radius: var(--ssh-radius-ctrl);
  background: transparent;
  color: var(--ssh-text-2);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.ssh-tab:hover {
  background: var(--ssh-hover);
  color: var(--ssh-text);
}
.ssh-tab[aria-selected='true'] {
  background: var(--ssh-layer-2);
  border-color: var(--ssh-border);
  color: var(--ssh-text);
}
.ssh-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.ssh-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-card);
  background: var(--ssh-layer-1);
}
.ssh-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 16px;
  min-width: 0;
}
.ssh-card-head-main {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ssh-card-title {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 600;
}
.ssh-card-sub {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--ssh-text-3);
  overflow-wrap: anywhere;
}
.ssh-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ssh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-1);
  color: var(--ssh-text);
  font: inherit;
  font-size: 13px;
  line-height: 18px;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
}
.ssh-btn:hover:not(:disabled) {
  background: var(--ssh-hover);
}
.ssh-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.ssh-btn-sm {
  height: 26px;
  padding: 0 10px;
  font-size: 12.5px;
}
.ssh-btn-primary {
  background: var(--ssh-accent);
  border-color: transparent;
  color: var(--ssh-on-accent);
}
.ssh-btn-primary:hover:not(:disabled) {
  background: var(--ssh-accent-hover);
}
.ssh-btn-danger {
  background: transparent;
  border-color: color-mix(in srgb, var(--ssh-err) 35%, transparent);
  color: var(--ssh-err);
}
.ssh-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--ssh-err) 10%, transparent);
}
.ssh-link-btn {
  align-self: flex-start;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ssh-text-2);
  font: inherit;
  font-size: 12px;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}
.ssh-link-btn:hover:not(:disabled) {
  color: var(--ssh-text);
}
.ssh-link-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.ssh-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--ssh-radius-ctrl);
  background: transparent;
  color: var(--ssh-caption);
  cursor: pointer;
}
.ssh-icon-btn:hover:not(:disabled) {
  background: var(--ssh-hover);
  color: var(--ssh-text);
}
.ssh-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.ssh-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 20px;
  padding: 0 8px;
  border: 0.5px solid color-mix(in srgb, var(--ssh-tone, var(--ssh-text-3)) 30%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--ssh-tone, var(--ssh-text-3)) 12%, transparent);
  color: var(--ssh-tone, var(--ssh-text-2));
  font-size: 11.5px;
  line-height: 1;
  white-space: nowrap;
}
.ssh-chip-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ssh-tone, currentColor);
}
.ssh-chip[data-tone='success'] { --ssh-tone: var(--ssh-ok); }
.ssh-chip[data-tone='running'] { --ssh-tone: var(--ssh-run); }
.ssh-chip[data-tone='warn'] { --ssh-tone: var(--ssh-warn); }
.ssh-chip[data-tone='error'] { --ssh-tone: var(--ssh-err); }
.ssh-chip[data-tone='idle'] { --ssh-tone: var(--ssh-idle); }
.ssh-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--ssh-tone, var(--ssh-text-3)) 14%, transparent);
  color: var(--ssh-tone, var(--ssh-text-2));
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}
.ssh-tag[data-tone='success'] { --ssh-tone: var(--ssh-ok); }
.ssh-tag[data-tone='running'] { --ssh-tone: var(--ssh-run); }
.ssh-tag[data-tone='warn'] { --ssh-tone: var(--ssh-warn); }
.ssh-tag[data-tone='error'] { --ssh-tone: var(--ssh-err); }
.ssh-tag[data-tone='idle'] { --ssh-tone: var(--ssh-idle); }
.ssh-dot {
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ssh-tone, var(--ssh-idle));
}
.ssh-dot[data-tone='success'] { --ssh-tone: var(--ssh-ok); }
.ssh-dot[data-tone='running'] { --ssh-tone: var(--ssh-run); }
.ssh-dot[data-tone='warn'] { --ssh-tone: var(--ssh-warn); }
.ssh-dot[data-tone='error'] { --ssh-tone: var(--ssh-err); }
.ssh-confirm {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.ssh-confirm-q {
  font-size: 12.5px;
  color: var(--ssh-text-2);
}
.ssh-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-card);
  background: var(--ssh-layer-2);
}
.ssh-banner-main {
  display: flex;
  flex: 1 1 320px;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ssh-banner-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ssh-text);
}
.ssh-banner-text {
  margin: 0;
  font-size: 12.5px;
  color: var(--ssh-text-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.ssh-banner-warn {
  border-color: color-mix(in srgb, var(--ssh-warn) 45%, transparent);
  background: color-mix(in srgb, var(--ssh-warn) 8%, transparent);
}
.ssh-banner-error {
  border-color: color-mix(in srgb, var(--ssh-err) 45%, transparent);
  background: color-mix(in srgb, var(--ssh-err) 8%, transparent);
}
.ssh-banner-error .ssh-banner-title,
.ssh-banner-error .ssh-banner-text {
  color: var(--ssh-err);
}
.ssh-meta-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  min-width: 0;
  font-size: 12px;
  color: var(--ssh-text-3);
}

.ssh-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--ssh-text-3);
  overflow-wrap: anywhere;
}
.ssh-hint-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--ssh-text-2);
  overflow-wrap: anywhere;
}
.ssh-mono {
  font-family: var(--ssh-mono);
  font-size: 12px;
}

.ssh-empty {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-start;
  padding: 8px 0;
  min-width: 0;
}
.ssh-empty-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 500;
}
.ssh-empty-action {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}
.ssh-state-card {
  align-items: center;
  padding: 32px 24px;
  text-align: center;
}
.ssh-state-title {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
}
.ssh-state-action {
  margin-top: 4px;
}
.ssh-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 2px solid color-mix(in srgb, currentColor 25%, transparent);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: ssh-spin 800ms linear infinite;
}
@keyframes ssh-spin {
  to { transform: rotate(360deg); }
}
.ssh-note {
  margin: 0;
  padding: 8px 12px;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
  color: var(--ssh-text-2);
  font-size: 12.5px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.ssh-note-warn {
  border-color: color-mix(in srgb, var(--ssh-warn) 45%, transparent);
  background: color-mix(in srgb, var(--ssh-warn) 8%, transparent);
  color: var(--ssh-text-2);
}
.ssh-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: 8px 16px;
  margin: 0;
  min-width: 0;
}
.ssh-fact {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ssh-fact-label {
  margin: 0;
  font-size: 11.5px;
  color: var(--ssh-text-3);
}
.ssh-fact-value {
  margin: 0;
  font-size: 12.5px;
  color: var(--ssh-text);
  overflow-wrap: anywhere;
}
.ssh-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.ssh-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 60;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-width: min(560px, calc(100vw - 32px));
  padding: 10px 12px 10px 14px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-card);
  background: var(--ssh-overlay);
  color: var(--ssh-text);
  box-shadow: var(--dsw-elevation-prominent, none);
  font-size: 13px;
  line-height: 19px;
  transform: translateX(-50%);
}
.ssh-toast-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.ssh-toast-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  margin: -2px -2px 0 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ssh-text-3);
  cursor: pointer;
}
.ssh-toast-close:hover {
  background: var(--ssh-hover);
  color: var(--ssh-text);
}
.ssh-toast[data-tone='success'] {
  border-color: color-mix(in srgb, var(--ssh-ok) 45%, transparent);
}
.ssh-toast[data-tone='error'] {
  border-color: color-mix(in srgb, var(--ssh-err) 45%, transparent);
  color: var(--ssh-err);
}
/* host combobox */
.ssh-picker {
  position: relative;
  min-width: 0;
}
.ssh-picker-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 200px;
  max-width: 320px;
  height: 32px;
  padding: 0 10px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
  color: var(--ssh-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ssh-picker-btn:hover {
  background: var(--ssh-hover);
}
.ssh-picker-btn[aria-expanded='true'] {
  border-color: var(--ssh-run);
}
.ssh-picker-label {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  color: var(--ssh-text);
  font-size: 12.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-picker-label.is-empty {
  color: var(--ssh-text-3);
  font-weight: 400;
}
.ssh-picker-sub {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ssh-text-3);
  font-family: var(--ssh-mono);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-picker-chevron {
  flex: none;
  color: var(--ssh-text-3);
}
.ssh-picker-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 50;
  display: flex;
  flex-direction: column;
  width: min(360px, calc(100vw - 48px));
  max-height: min(420px, calc(100vh - 140px));
  overflow: hidden;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: 10px;
  background: var(--ssh-overlay);
  box-shadow: var(--dsw-elevation-prominent, none);
}
.ssh-picker-search {
  flex: none;
  margin: 8px;
  width: calc(100% - 16px);
  height: 30px;
  padding: 0 10px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-1);
  color: var(--ssh-text);
  font: inherit;
  font-size: 12.5px;
}
.ssh-picker-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  margin: 0;
  padding: 0 6px 6px;
  overflow-y: auto;
  list-style: none;
}
.ssh-picker-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 7px 8px;
  border-radius: var(--ssh-radius-ctrl);
  cursor: pointer;
}
.ssh-picker-item[data-highlight='true'] {
  background: var(--ssh-hover);
}
.ssh-picker-item-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.ssh-picker-item-label {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12.5px;
}
.ssh-picker-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-picker-item-sub {
  overflow: hidden;
  color: var(--ssh-text-3);
  font-family: var(--ssh-mono);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-picker-item-side {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ssh-picker-footer {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border-top: 0.5px solid var(--ssh-border);
}
.ssh-picker-footer-btn {
  display: block;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: var(--ssh-radius-ctrl);
  background: transparent;
  color: var(--ssh-text);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.ssh-picker-footer-btn:hover:not(:disabled) {
  background: var(--ssh-hover);
}
.ssh-picker-footer-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.ssh-picker-path {
  margin: 2px 8px 6px;
  color: var(--ssh-text-3);
  font-family: var(--ssh-mono);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
}
.ssh-picker-empty {
  margin: 0;
  padding: 10px 12px;
  color: var(--ssh-text-3);
  font-size: 12.5px;
}
/* workspace bar and file table */
.ssh-workspace {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.ssh-workspace-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ssh-crumbs {
  display: flex;
  flex: 1 1 240px;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
  padding-bottom: 2px;
  white-space: nowrap;
}
.ssh-crumb {
  flex: none;
  max-width: 220px;
  overflow: hidden;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ssh-text-2);
  font: inherit;
  font-family: var(--ssh-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.ssh-crumb:hover {
  background: var(--ssh-hover);
  color: var(--ssh-text);
}
.ssh-crumb.is-current {
  color: var(--ssh-text);
}
.ssh-crumb-sep {
  flex: none;
  color: var(--ssh-text-3);
  font-family: var(--ssh-mono);
  font-size: 12px;
}
.ssh-path-form {
  display: flex;
  flex: 1 1 260px;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ssh-path-input {
  min-width: 120px;
}
.ssh-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ssh-toolbar-hint {
  margin: 0;
  color: var(--ssh-text-3);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.ssh-create-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
}
.ssh-create-input {
  flex: 1 1 200px;
  min-width: 120px;
}
.ssh-table-wrap {
  max-height: 52vh;
  overflow: auto;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
}
.ssh-table {
  width: 100%;
  min-width: 0;
  border-collapse: collapse;
  background: var(--ssh-layer-1);
}
.ssh-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 7px 8px;
  border-bottom: 0.5px solid var(--ssh-border);
  background: var(--ssh-layer-2);
  color: var(--ssh-text-3);
  font-size: 11.5px;
  font-weight: 500;
  text-align: left;
  white-space: nowrap;
}
.ssh-table td {
  padding: 5px 8px;
  border-bottom: 0.5px solid var(--ssh-border);
  color: var(--ssh-text-2);
  font-size: 12.5px;
  vertical-align: middle;
}
.ssh-row {
  cursor: pointer;
}
.ssh-row:hover td {
  background: var(--ssh-hover);
}
.ssh-row.is-selected td {
  background: color-mix(in srgb, var(--ssh-run) 10%, transparent);
}
.ssh-row:last-child td {
  border-bottom: 0;
}
.ssh-cell-select {
  width: 30px;
}
.ssh-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: 4px;
  background: var(--ssh-layer-2);
  color: var(--ssh-on-accent);
  cursor: pointer;
}
.ssh-check[aria-checked='true'] {
  border-color: transparent;
  background: var(--ssh-accent);
}
.ssh-cell-name {
  min-width: 0;
}
.ssh-name-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: 100%;
  min-width: 0;
  padding: 1px 2px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ssh-text);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.ssh-name-btn:hover .ssh-name-text {
  text-decoration: underline;
  text-underline-offset: 2px;
}
.ssh-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-file-icon {
  flex: none;
  color: var(--ssh-text-3);
}
.ssh-file-icon[data-kind='directory'] {
  color: var(--ssh-run);
}
.ssh-cell-size,
.ssh-cell-mtime,
.ssh-cell-mode {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.ssh-cell-mode {
  font-family: var(--ssh-mono);
  color: var(--ssh-text-3);
}
.ssh-table-empty {
  padding: 22px 12px;
  color: var(--ssh-text-3);
  text-align: center;
}

/* editor */

.ssh-editor-tabs {
  display: flex;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  padding-bottom: 2px;
}
.ssh-editor-tab-wrap {
  display: inline-flex;
  flex: none;
  align-items: center;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
}
.ssh-editor-tab-wrap[data-active='true'] {
  border-color: var(--ssh-border-strong);
  background: var(--ssh-layer-1);
}
.ssh-editor-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--ssh-radius-ctrl) 0 0 var(--ssh-radius-ctrl);
  background: transparent;
  color: var(--ssh-text-2);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ssh-editor-tab-wrap[data-active='true'] .ssh-editor-tab {
  color: var(--ssh-text);
}
.ssh-editor-tab-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-editor-tab-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ssh-warn);
}
.ssh-editor-tab-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 0 var(--ssh-radius-ctrl) var(--ssh-radius-ctrl) 0;
  background: transparent;
  color: var(--ssh-text-3);
  cursor: pointer;
}
.ssh-editor-tab-close:hover {
  background: var(--ssh-hover);
  color: var(--ssh-text);
}
.ssh-editor-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 16px;
  min-width: 0;
}
.ssh-editor-head-main {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ssh-editor-path {
  margin: 0;
  color: var(--ssh-text);
  font-family: var(--ssh-mono);
  font-size: 12.5px;
  overflow-wrap: anywhere;
}
.ssh-editor-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin: 0;
  color: var(--ssh-text-3);
  font-size: 11.5px;
}
.ssh-editor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ssh-editor-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.ssh-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 260px;
  max-height: 52vh;
  padding: 10px 12px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
  color: var(--ssh-text);
  font-family: var(--ssh-mono);
  font-size: 12.5px;
  line-height: 1.55;
  resize: vertical;
  tab-size: 4;
}
.ssh-textarea[readonly] {
  color: var(--ssh-text-2);
}
.ssh-image-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  max-height: 460px;
  padding: 12px;
  overflow: auto;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
}
.ssh-image {
  max-width: 100%;
  max-height: 420px;
  object-fit: contain;
}
.ssh-binary {
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
  padding: 16px;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
}
/* terminal */
.ssh-terminal {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.ssh-composer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.ssh-composer-input {
  flex: 1 1 280px;
  min-width: 160px;
}
.ssh-runs {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.ssh-run {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
}
.ssh-run-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  min-width: 0;
}
.ssh-run-command {
  flex: 1 1 220px;
  min-width: 0;
  color: var(--ssh-text);
  font-family: var(--ssh-mono);
  font-size: 12.5px;
  overflow-wrap: anywhere;
}
.ssh-run-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  color: var(--ssh-text-3);
  font-size: 11.5px;
}
.ssh-run-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.ssh-output {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ssh-output-label {
  color: var(--ssh-text-3);
  font-size: 11px;
}
.ssh-output-label.is-stderr {
  color: var(--ssh-err);
}
.ssh-pre {
  max-height: 240px;
  margin: 0;
  padding: 8px 10px;
  overflow: auto;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-1);
  color: var(--ssh-text-2);
  font-family: var(--ssh-mono);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
.ssh-pre.is-stderr {
  color: var(--ssh-err);
}
/* forms */
.ssh-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 12px 16px;
  min-width: 0;
}
.ssh-form-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.ssh-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.ssh-field-switch {
  grid-column: 1 / -1;
  gap: 4px;
}
.ssh-field-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 10px;
  min-width: 0;
}

.ssh-label {
  color: var(--ssh-text-2);
  font-size: 12.5px;
}
.ssh-input,
.ssh-select {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 0.5px solid var(--ssh-border-strong);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
  color: var(--ssh-text);
  font: inherit;
  font-size: 13px;
}
.ssh-select {
  cursor: pointer;
}
.ssh-input[aria-invalid='true'] {
  border-color: var(--ssh-err);
}
.ssh-field-error {
  margin: -2px 0 0;
  color: var(--ssh-err);
  font-size: 12px;
  line-height: 18px;
}
.ssh-secret-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--ssh-text-3);
  cursor: pointer;
}
.ssh-secret-toggle:hover,
.ssh-secret-toggle:focus-visible {
  background: var(--ssh-hover);
  color: var(--ssh-text);
}
.ssh-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.ssh-switch input {
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.ssh-switch-track {
  position: relative;
  flex: none;
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3, color-mix(in srgb, currentColor 18%, transparent));
  transition: background 120ms ease;
}
.ssh-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--dsw-alias-switch-thumb, var(--dsw-alias-bg-layer-1, white));
  transition: transform 120ms ease;
}
.ssh-switch input:checked + .ssh-switch-track {
  background: var(--dsw-alias-button-primary-fill, var(--ssh-accent));
}
.ssh-switch input:checked + .ssh-switch-track .ssh-switch-thumb {
  background: var(--dsw-alias-label-primary-foreground, var(--ssh-on-accent));
  transform: translateX(14px);
}
.ssh-switch input:focus-visible + .ssh-switch-track {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--ssh-ring);
  outline-offset: 2px;
}
.ssh-switch input:disabled + .ssh-switch-track {
  opacity: 0.5;
}
.ssh-switch-text {
  color: var(--ssh-text);
  font-size: 12.5px;
}
/* hosts */
.ssh-host-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ssh-host-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--ssh-border);
  border-radius: var(--ssh-radius-ctrl);
  background: var(--ssh-layer-2);
}
.ssh-host-main {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.ssh-host-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
}
.ssh-host-label {
  color: var(--ssh-text);
  font-size: 13px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.ssh-host-line {
  margin: 0;
  color: var(--ssh-text-2);
  font-family: var(--ssh-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.ssh-host-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin: 0;
  color: var(--ssh-text-3);
  font-size: 11.5px;
}
.ssh-host-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

/* focus */
.ssh-btn:focus-visible,
.ssh-icon-btn:focus-visible,
.ssh-tab:focus-visible,
.ssh-link-btn:focus-visible,
.ssh-input:focus-visible,
.ssh-select:focus-visible,
.ssh-link:focus-visible,
.ssh-check:focus-visible,
.ssh-crumb:focus-visible,
.ssh-name-btn:focus-visible,
.ssh-picker-btn:focus-visible,
.ssh-picker-search:focus-visible,
.ssh-picker-footer-btn:focus-visible,
.ssh-picker-item:focus-visible,
.ssh-editor-tab:focus-visible,
.ssh-editor-tab-close:focus-visible,
.ssh-secret-toggle:focus-visible,
.ssh-toast-close:focus-visible,
.ssh-textarea:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--ssh-ring);
  outline-offset: 1px;
}
@media (min-width: 900px) {
  .ssh-page {
    padding-right: 32px;
    padding-left: 32px;
  }
}
@media (max-width: 900px) {
  .ssh-col-size {
    display: none;
  }
}
@media (max-width: 720px) {
  .ssh-col-mtime,
  .ssh-col-mode {
    display: none;
  }
  .ssh-page {
    padding-right: 16px;
    padding-left: 16px;
    padding-bottom: 40px;
  }
  .ssh-title {
    font-size: 18px;
    line-height: 26px;
  }
  .ssh-card {
    padding: 12px;
  }
  .ssh-picker-btn {
    min-width: 0;
    max-width: 100%;
  }
  .ssh-header-actions {
    width: 100%;
  }
  .ssh-picker {
    flex: 1 1 200px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ssh-spinner {
    animation: none;
  }
  .ssh-switch-track,
  .ssh-switch-thumb {
    transition: none;
  }
}
`

    // ---------------------------------------------------------------------------
    // Translation helpers.
    // ---------------------------------------------------------------------------
    function interpolate(text, params) {
      if (!params) return text
      return String(text).replace(/\{(\w+)\}/g, function (match, name) {
        const value = params[name]
        return value === undefined || value === null ? match : String(value)
      })
    }

    /** Translator backed by the local dictionaries when the Host injects no t seat. */
    function localTranslate(key, params) {
      const text = Object.prototype.hasOwnProperty.call(ZH, key)
        ? ZH[key]
        : Object.prototype.hasOwnProperty.call(EN, key)
          ? EN[key]
          : key
      return interpolate(text, params)
    }

    /** Prefer the slot-injected translator; fall back to the local dictionaries. */
    function useT(props) {
      const provided = props && typeof props.t === 'function' ? props.t : null
      return useMemo(function () {
        return provided || localTranslate
      }, [provided])
    }

    // ---------------------------------------------------------------------------
    // Vocabulary maps.
    // ---------------------------------------------------------------------------
    const TAB_LABEL_KEYS = {
      files: 'tab.files',
      terminal: 'tab.terminal',
      hosts: 'tab.hosts',
      settings: 'tab.settings',
    }

    const SESSION_LABEL_KEYS = {
      connected: 'status.connected',
      connecting: 'status.connecting',
      error: 'status.error',
      closed: 'status.closed',
    }

    const SESSION_TONES = {
      connected: 'success',
      connecting: 'running',
      error: 'error',
      closed: 'idle',
    }

    const AUTH_LABEL_KEYS = {
      password: 'hosts.auth.password',
      privateKey: 'hosts.auth.privateKey',
      agent: 'hosts.auth.agent',
    }

    const VERIFY_LABEL_KEYS = {
      'accept-new': 'settings.verify.acceptNew',
      strict: 'settings.verify.strict',
      off: 'settings.verify.off',
    }

    const ERROR_CODE_KEYS = {
      unauthorized: 'error.unauthorized',
      network: 'error.network',
      timeout: 'error.timeout',
      'no-host': 'error.noHost',
      'not-connected': 'error.notConnected',
      'not-found': 'error.notFound',
      'permission-denied': 'error.permissionDenied',
      'not-empty': 'error.notEmpty',
      exists: 'error.exists',
      binary: 'error.binary',
      'sftp-disabled': 'error.sftpDisabled',
      'edit-ambiguous': 'error.editAmbiguous',
      'edit-not-found': 'error.editNotFound',
      'invalid-input': 'error.invalidInput',
    }

    function lookupKey(map, key) {
      if (typeof key !== 'string' || !key) return ''
      return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : ''
    }

    function sessionLabel(t, status) {
      const key = lookupKey(SESSION_LABEL_KEYS, status)
      return key ? t(key) : t('status.disconnected')
    }

    function sessionTone(status) {
      return lookupKey(SESSION_TONES, status) || 'idle'
    }

    function authTypeLabel(t, authType) {
      const key = lookupKey(AUTH_LABEL_KEYS, authType)
      return key ? t(key) : t('common.unknown')
    }

    /** Map an action error to localized hint text while always keeping the server message. */
    function actionErrorText(t, error) {
      if (!error) return t('error.unknown')
      const code = error.code ? String(error.code) : ''
      const key = lookupKey(ERROR_CODE_KEYS, code)
      const hint = key ? t(key) : ''
      const message = error.message ? String(error.message) : ''
      if (hint && message && hint !== message) return t('error.withHint', { hint: hint, message: message })
      if (hint) return hint
      if (message) return message
      return t('error.unknown')
    }

    // ---------------------------------------------------------------------------
    // Formatting and remote-path helpers.
    // ---------------------------------------------------------------------------
    function formatBytes(t, size) {
      if (typeof size !== 'number' || !isFinite(size) || size < 0) return t('common.none')
      if (size < 1024) return String(size) + ' ' + t('size.bytes')
      const units = [['size.kb', 1024], ['size.mb', 1048576], ['size.gb', 1073741824]]
      let unit = units[0]
      for (let index = units.length - 1; index >= 0; index -= 1) {
        if (size >= units[index][1]) {
          unit = units[index]
          break
        }
      }
      const value = Math.round((size / unit[1]) * 10) / 10
      return String(value) + ' ' + t(unit[0])
    }

    function formatDuration(t, ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return t('common.none')
      if (ms < 1000) return t('duration.ms', { value: String(Math.round(ms)) })
      if (ms < 60000) return t('duration.seconds', { value: String(Math.round(ms / 100) / 10) })
      const minutes = Math.floor(ms / 60000)
      const seconds = Math.round((ms % 60000) / 1000)
      return t('duration.minutes', { minutes: String(minutes), seconds: String(seconds) })
    }

    function formatTimestamp(t, value) {
      if (value === null || value === undefined || value === '') return t('common.none')
      const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
      if (!date || isNaN(date.getTime())) return t('common.none')
      try {
        return date.toLocaleString()
      } catch (cause) {
        return t('common.none')
      }
    }

    /** Remote modes arrive as octal strings, numbers, or full `drwxr-xr-x` strings. */
    function formatMode(t, mode) {
      if (mode === null || mode === undefined || mode === '') return t('common.none')
      if (typeof mode === 'number' && isFinite(mode)) {
        const octal = Math.floor(mode).toString(8)
        return ('000' + octal).slice(-3)
      }
      const text = String(mode)
      return /^[0-7]{3,4}$/.test(text) ? text : text
    }

    function splitList(value) {
      if (typeof value !== 'string' || !value) return []
      return value.split(/[,\s;]+/).map(function (part) { return part.trim() }).filter(Boolean)
    }

    function positiveNumber(value) {
      const parsed = Number(String(value === undefined || value === null ? '' : value).trim())
      return isFinite(parsed) && parsed > 0 ? parsed : null
    }

    function isAbortError(error) {
      return !!error && (error.name === 'AbortError' || error.code === 'abort')
    }

    function newController() {
      return typeof AbortController === 'function' ? new AbortController() : null
    }

    /** Keep terminal/log output DOM-safe: bounded lines, server truncation preserved. */
    function capOutputLines(text, limit) {
      if (typeof text !== 'string' || !text) return { text: '', truncated: false }
      const lines = text.split('\n')
      const max = typeof limit === 'number' && limit > 0 ? limit : MAX_OUTPUT_LINES
      if (lines.length <= max) return { text: text, truncated: false }
      return { text: lines.slice(-max).join('\n'), truncated: true }
    }

    function trimTrailingSlashes(path) {
      if (typeof path !== 'string') return ''
      const trimmed = path.replace(/\/+$/, '')
      return trimmed || (path.charAt(0) === '/' ? '/' : '')
    }

    function basenameRemote(path) {
      if (typeof path !== 'string' || !path) return ''
      const trimmed = trimTrailingSlashes(path)
      if (!trimmed || trimmed === '/') return '/'
      const index = trimmed.lastIndexOf('/')
      return index === -1 ? trimmed : trimmed.slice(index + 1)
    }

    function dirnameRemote(path) {
      if (typeof path !== 'string' || !path) return '/'
      const trimmed = trimTrailingSlashes(path)
      if (!trimmed || trimmed === '/') return '/'
      const index = trimmed.lastIndexOf('/')
      if (index <= 0) return '/'
      return trimmed.slice(0, index)
    }

    function joinRemotePath(base, name) {
      const rawName = typeof name === 'string' ? name.trim() : ''
      if (!rawName) return ''
      if (rawName.charAt(0) === '/') return rawName
      const basePath = typeof base === 'string' && base ? base : '/'
      if (basePath === '/') return '/' + rawName
      return trimTrailingSlashes(basePath) + '/' + rawName
    }

    function pathSegments(path) {
      const value = typeof path === 'string' ? path : '/'
      const parts = value.split('/').filter(Boolean)
      const segments = []
      let current = ''
      for (let index = 0; index < parts.length; index += 1) {
        current += '/' + parts[index]
        segments.push({ name: parts[index], path: current })
      }
      return segments
    }

    function imageMime(path) {
      if (typeof path !== 'string') return ''
      const base = basenameRemote(path).toLowerCase()
      const dot = base.lastIndexOf('.')
      if (dot === -1) return ''
      const extension = base.slice(dot + 1)
      return Object.prototype.hasOwnProperty.call(IMAGE_MIME, extension) ? IMAGE_MIME[extension] : ''
    }

    // ---------------------------------------------------------------------------
    // Same-origin HTTP helpers. The Host wraps every JSON reply in { ok, value }.
    // ---------------------------------------------------------------------------
    async function parseEnvelope(response) {
      let payload = null
      try {
        payload = await response.json()
      } catch (cause) {
        payload = null
      }
      if (response.status === 401) {
        const unauthorizedError = new Error((payload && payload.error && payload.error.message) || 'unauthorized')
        unauthorizedError.code = 'unauthorized'
        unauthorizedError.status = 401
        throw unauthorizedError
      }
      if (payload && payload.ok === false) {
        const serverError = payload.error || {}
        const actionFailure = new Error(serverError.message || 'request failed')
        actionFailure.code = serverError.code || 'unknown'
        actionFailure.status = response.status
        throw actionFailure
      }
      if (!response.ok) {
        const httpFailure = new Error('HTTP ' + response.status)
        httpFailure.code = 'http-' + response.status
        httpFailure.status = response.status
        throw httpFailure
      }
      if (payload === null) {
        const invalidFailure = new Error('invalid response')
        invalidFailure.code = 'invalid-response'
        throw invalidFailure
      }
      return payload.value
    }

    async function requestJson(path, options) {
      const opts = options || {}
      const init = {
        method: opts.method || 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }
      if (opts.signal) init.signal = opts.signal
      if (opts.headers) {
        Object.keys(opts.headers).forEach(function (name) {
          init.headers[name] = opts.headers[name]
        })
      }
      if (opts.rawBody !== undefined) {
        init.body = opts.rawBody
      } else if (opts.body !== undefined) {
        init.headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(opts.body)
      }
      let response
      try {
        response = await fetch(path, init)
      } catch (cause) {
        if (isAbortError(cause)) throw cause
        const networkError = new Error(cause && cause.message ? cause.message : 'network error')
        networkError.code = 'network'
        throw networkError
      }
      return parseEnvelope(response)
    }

    function getState(options) {
      const opts = options || {}
      const query = opts.refresh ? '?refresh=1' : ''
      return requestJson(API + '/state' + query, opts.signal ? { signal: opts.signal } : {})
    }

    function postAction(action, payload) {
      return requestJson(API + '/action', { method: 'POST', body: { action: action, payload: payload || {} } })
    }

    function readRemoteFile(options) {
      const opts = options || {}
      const query = []
      if (opts.hostId) query.push('hostId=' + encodeURIComponent(String(opts.hostId)))
      query.push('path=' + encodeURIComponent(String(opts.path === undefined || opts.path === null ? '' : opts.path)))
      query.push('mode=' + encodeURIComponent(opts.mode || 'text'))
      if (typeof opts.maxBytes === 'number' && opts.maxBytes > 0) query.push('maxBytes=' + String(Math.round(opts.maxBytes)))
      return requestJson(API + '/read?' + query.join('&'), opts.signal ? { signal: opts.signal } : {})
    }

    async function uploadRemoteFile(options) {
      const opts = options || {}
      const query = []
      if (opts.hostId) query.push('hostId=' + encodeURIComponent(String(opts.hostId)))
      query.push('path=' + encodeURIComponent(String(opts.path)))
      if (opts.overwrite) query.push('overwrite=1')
      const buffer = await opts.file.arrayBuffer()
      return requestJson(API + '/upload?' + query.join('&'), {
        method: 'POST',
        rawBody: buffer,
        headers: { 'Content-Type': 'application/octet-stream' },
      })
    }

    function downloadUrl(hostId, path) {
      const query = []
      if (hostId) query.push('hostId=' + encodeURIComponent(String(hostId)))
      query.push('path=' + encodeURIComponent(String(path === undefined || path === null ? '' : path)))
      return API + '/download?' + query.join('&')
    }

    function triggerDownload(hostId, path) {
      if (typeof document === 'undefined' || !path) return
      const anchor = document.createElement('a')
      anchor.href = downloadUrl(hostId, path)
      anchor.download = basenameRemote(path) || 'download'
      anchor.rel = 'noopener'
      anchor.click()
    }

    async function copyText(text) {
      if (!text) return false
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch (cause) {
        return false
      }
      return false
    }

    // ---------------------------------------------------------------------------
    // Snapshot polling: one self-rescheduling loop, one in-flight request, delayed
    // 2 s while a session is connecting or a mutation is running, 4 s otherwise.
    // ---------------------------------------------------------------------------
    function snapshotIsActive(snapshot) {
      if (!snapshot || !Array.isArray(snapshot.sessions)) return false
      for (let index = 0; index < snapshot.sessions.length; index += 1) {
        const session = snapshot.sessions[index]
        if (session && session.status === 'connecting') return true
      }
      return false
    }

    function useSnapshot() {
      const [snapshot, setSnapshot] = useState(null)
      const [status, setStatus] = useState('loading')
      const [error, setError] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      const snapshotRef = useRef(null)
      const inFlightRef = useRef(false)
      const pendingRefreshRef = useRef(false)
      const abortRef = useRef(null)
      const aliveRef = useRef(false)
      const activityRef = useRef(false)
      // Bumped whenever an action's state lands; an older in-flight read is
      // dropped instead of overwriting fresher action state.
      const mutationSeqRef = useRef(0)

      const applySnapshot = useCallback(function (value) {
        const next = value || null
        mutationSeqRef.current += 1
        snapshotRef.current = next
        setSnapshot(next)
        if (next) {
          setStatus('ready')
          setError(null)
        }
      }, [])

      const markUnauthorized = useCallback(function () {
        setStatus('unauthorized')
      }, [])

      const setActiveHint = useCallback(function (value) {
        activityRef.current = !!value
      }, [])

      const load = useCallback(async function (options) {
        const opts = options || {}
        if (inFlightRef.current) {
          if (opts.refresh) pendingRefreshRef.current = true
          return
        }
        inFlightRef.current = true
        const seq = mutationSeqRef.current
        if (opts.refresh) setRefreshing(true)
        const controller = newController()
        abortRef.current = controller
        try {
          const value = await getState({ refresh: !!opts.refresh, signal: controller ? controller.signal : undefined })
          if (!aliveRef.current) return
          if (seq !== mutationSeqRef.current) return
          if (value) {
            snapshotRef.current = value
            setSnapshot(value)
            setStatus('ready')
            setError(null)
          }
        } catch (cause) {
          if (!aliveRef.current) return
          if (isAbortError(cause)) return
          if (seq !== mutationSeqRef.current) return
          if (cause && cause.code === 'unauthorized') {
            setStatus('unauthorized')
            return
          }
          setError(cause)
          setStatus(function (current) {
            return current === 'ready' ? 'ready' : 'error'
          })
        } finally {
          inFlightRef.current = false
          if (abortRef.current === controller) abortRef.current = null
          if (aliveRef.current) setRefreshing(false)
          if (pendingRefreshRef.current && aliveRef.current) {
            pendingRefreshRef.current = false
            void load({ refresh: true })
          }
        }
      }, [])

      useEffect(function () {
        aliveRef.current = true
        let cancelled = false
        let timer = null
        const run = async function () {
          await load({ refresh: false })
          if (cancelled) return
          const active = snapshotIsActive(snapshotRef.current) || activityRef.current
          const delay = active ? POLL_ACTIVE_MS : POLL_IDLE_MS
          timer = setTimeout(function () {
            timer = null
            void run()
          }, delay)
        }
        void run()
        return function () {
          cancelled = true
          aliveRef.current = false
          if (timer !== null) clearTimeout(timer)
          const controller = abortRef.current
          if (controller) {
            abortRef.current = null
            controller.abort()
          }
        }
      }, [load])

      return {
        snapshot: snapshot,
        status: status,
        error: error,
        refreshing: refreshing,
        load: load,
        applySnapshot: applySnapshot,
        markUnauthorized: markUnauthorized,
        setActiveHint: setActiveHint,
      }
    }

    /** One inline-confirmation slot for the whole page; Escape cancels it. */
    function useConfirm() {
      const [pending, setPending] = useState(null)
      const timerRef = useRef(null)

      const cancel = useCallback(function () {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
        setPending(null)
      }, [])

      const arm = useCallback(function (key) {
        if (timerRef.current !== null) clearTimeout(timerRef.current)
        setPending(key)
        timerRef.current = setTimeout(function () {
          timerRef.current = null
          setPending(null)
        }, CONFIRM_CLEAR_MS)
      }, [])

      useEffect(function () {
        return function () {
          if (timerRef.current !== null) {
            clearTimeout(timerRef.current)
            timerRef.current = null
          }
        }
      }, [])

      useEffect(function () {
        if (pending === null) return undefined
        function onKeyDown(event) {
          if (event.key === 'Escape') cancel()
        }
        document.addEventListener('keydown', onKeyDown)
        return function () {
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [pending, cancel])

      return { pending: pending, arm: arm, cancel: cancel }
    }

    // ---------------------------------------------------------------------------
    // Icons.
    // ---------------------------------------------------------------------------
    const ICON_PATHS = {
      refresh: ['M13.2 8a5.2 5.2 0 1 1-1.6-3.7', 'M13.2 2.4v3h-3'],
      settings: [
        'M8 5.7a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6Z',
        'M8 1.6v1.5', 'M8 12.9v1.5', 'M1.6 8h1.5', 'M12.9 8h1.5',
        'M3.5 3.5l1.05 1.05', 'M11.45 11.45l1.05 1.05', 'M12.5 3.5l-1.05 1.05', 'M4.55 11.45L3.5 12.5',
      ],
      close: ['M4 4l8 8', 'M12 4l-8 8'],
      chevron: ['M4 6l4 4 4-4'],
      plus: ['M8 3.2v9.6', 'M3.2 8h9.6'],
      folder: ['M2.2 5.2a1.2 1.2 0 0 1 1.2-1.2h3l1.2 1.6h5a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2z'],
      file: ['M4 2.4h5l3.2 3.2v8H4z', 'M9 2.6v3.2h3'],
      terminal: [
        'M3.2 3.4h9.6a1.2 1.2 0 0 1 1.2 1.2v6.8a1.2 1.2 0 0 1-1.2 1.2H3.2a1.2 1.2 0 0 1-1.2-1.2V4.6a1.2 1.2 0 0 1 1.2-1.2Z',
        'M4.8 6.6l2 1.6-2 1.6', 'M8.6 10.2h2.6',
      ],
      server: ['M2.4 3.2h11.2v3.6H2.4z', 'M2.4 9.2h11.2v3.6H2.4z', 'M4.6 5h.01', 'M4.6 11h.01'],
      download: ['M8 2.8v8', 'M4.6 7.4L8 10.8l3.4-3.4', 'M2.8 13.2h10.4'],
      upload: ['M8 13.2v-8', 'M4.6 8.6L8 5.2l3.4 3.4', 'M2.8 2.8h10.4'],
      edit: ['M2.8 13.2h3l7-7-3-3-7 7z', 'M8.8 3.2l3 3'],
      trash: ['M3 4.6h10', 'M6.2 4.6V2.8h3.6v1.8', 'M4.4 4.6l.7 8.6h5.8l.7-8.6', 'M6.6 7v3.8', 'M9.4 7v3.8'],
      copy: ['M5.6 5.6h7.6v7.6H5.6z', 'M2.8 10.4V2.8h7.6'],
      check: ['M3.2 8.4l3.1 3.1 6.5-6.8'],
      search: ['M7 12.2a5.2 5.2 0 1 0 0-10.4 5.2 5.2 0 0 0 0 10.4Z', 'M11 11l2.6 2.6'],
      warning: ['M8 2.4l6 10.4H2z', 'M8 6.4v3', 'M8 11.2v.1'],
      arrowUp: ['M8 12.6V3.6', 'M4.4 7.2L8 3.6l3.6 3.6'],
    }

    /** Small monochrome glyph; every surrounding control carries its own label. */
    function Icon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 16
      const paths = ICON_PATHS[props.name] || []
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: '1.4',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, paths.map(function (path, index) {
        return h('path', { key: index, d: path })
      }))
    }

    /** Sidebar entry and page brand mark: a terminal monitor with a prompt. */
    function SshIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 18
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 36 36',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: '2',
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('rect', { x: '4.5', y: '5.5', width: '27', height: '19', rx: '3.2' }),
        h('path', { d: 'M10.5 11.5l4 3.2-4 3.2' }),
        h('path', { d: 'M17 17.9h6' }),
        h('path', { d: 'M18 24.5v5' }),
        h('path', { d: 'M12.5 30h11' }),
        h('circle', { cx: '26.5', cy: '10.8', r: '2.2', fill: 'currentColor', stroke: 'none' }))
    }

    /** The page's single component-owned stylesheet; unmounting the page removes it. */
    function GlobalStyle() {
      return h('style', { 'data-ssh-style': '1' }, CSS)
    }

    function Spinner() {
      return h('span', { className: 'ssh-spinner', 'aria-hidden': 'true' })
    }

    // ---------------------------------------------------------------------------
    // Presentation primitives.
    // ---------------------------------------------------------------------------
    function StatusChip(props) {
      const tone = props.tone || sessionTone(props.status)
      const label = props.label !== undefined ? props.label : sessionLabel(props.t, props.status)
      return h('span', { className: 'ssh-chip', 'data-tone': tone },
        h('span', { className: 'ssh-chip-dot', 'aria-hidden': 'true' }),
        h('span', null, label))
    }

    function Card(props) {
      const hasHead = props.title !== undefined || !!props.actions
      return h('section', { className: 'ssh-card' + (props.className ? ' ' + props.className : '') },
        hasHead
          ? h('div', { className: 'ssh-card-head' },
            h('div', { className: 'ssh-card-head-main' },
              props.title !== undefined ? h('h2', { className: 'ssh-card-title' }, props.title) : null,
              props.subtitle ? h('p', { className: 'ssh-card-sub' }, props.subtitle) : null),
            props.actions ? h('div', { className: 'ssh-card-actions' }, props.actions) : null)
          : null,
        props.children)
    }

    function EmptyState(props) {
      return h('div', { className: 'ssh-empty' },
        h('p', { className: 'ssh-empty-title' }, props.title),
        props.hint ? h('p', { className: 'ssh-hint' }, props.hint) : null,
        props.action ? h('div', { className: 'ssh-empty-action' }, props.action) : null)
    }

    /** A consequential action's inline confirmation; no window.confirm anywhere. */
    function InlineConfirm(props) {
      const question = props.question
      return h('span', { className: 'ssh-confirm', role: 'group', 'aria-label': question },
        h('span', { className: 'ssh-confirm-q' }, question),
        h('button', {
          type: 'button',
          className: 'ssh-btn ssh-btn-sm ' + (props.danger ? 'ssh-btn-danger' : 'ssh-btn-primary'),
          disabled: !!props.busy,
          autoFocus: true,
          onClick: props.onConfirm,
        }, props.busy ? props.t('common.processing') : props.t('common.confirm')),
        h('button', {
          type: 'button',
          className: 'ssh-btn ssh-btn-sm',
          disabled: !!props.busy,
          onClick: props.onCancel,
        }, props.t('common.cancel')))
    }

    function TextField(props) {
      const id = props.id
      const describedBy = [props.error ? id + '-error' : '', props.hint ? id + '-hint' : ''].filter(Boolean).join(' ') || undefined
      return h('div', { className: 'ssh-field' },
        h('label', { className: 'ssh-label', htmlFor: id }, props.label),
        h('input', {
          id: id,
          className: 'ssh-input' + (props.mono ? ' ssh-mono' : '') + (props.inputClassName ? ' ' + props.inputClassName : ''),
          type: props.type || 'text',
          value: props.value === undefined || props.value === null ? '' : props.value,
          placeholder: props.placeholder,
          autoComplete: props.autoComplete || 'off',
          spellCheck: false,
          inputMode: props.inputMode,
          min: props.min,
          step: props.step,
          disabled: !!props.disabled,
          'aria-invalid': props.error ? 'true' : undefined,
          'aria-describedby': describedBy,
          onKeyDown: props.onKeyDown,
          onChange: function (event) {
            props.onChange(event.target.value)
          },
        }),
        props.hint ? h('p', { id: id + '-hint', className: 'ssh-hint' }, props.hint) : null,
        props.error ? h('p', { id: id + '-error', className: 'ssh-field-error', role: 'alert' }, props.error) : null)
    }

    function SelectField(props) {
      const id = props.id
      return h('div', { className: 'ssh-field' },
        h('label', { className: 'ssh-label', htmlFor: id }, props.label),
        h('select', {
          id: id,
          className: 'ssh-select',
          value: props.value,
          disabled: !!props.disabled,
          onChange: function (event) {
            props.onChange(event.target.value)
          },
        }, (props.options || []).map(function (option) {
          return h('option', { key: option.value, value: option.value }, option.label)
        })),
        props.hint ? h('p', { className: 'ssh-hint' }, props.hint) : null,
        props.error ? h('p', { className: 'ssh-field-error', role: 'alert' }, props.error) : null)
    }

    /** Password/passphrase input with an eye toggle and an optional reveal-from-Host link. */
    function SecretField(props) {
      const [visible, setVisible] = useState(false)
      const id = props.id
      const describedBy = [props.error ? id + '-error' : '', props.hint ? id + '-hint' : ''].filter(Boolean).join(' ') || undefined
      const toggleLabel = visible ? props.t('common.close') : props.t('common.open')
      const eye = [
        h('path', { key: 'eye', d: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z' }),
        h('circle', { key: 'pupil', cx: 12, cy: 12, r: 3 }),
      ]
      if (visible) eye.push(h('line', { key: 'slash', x1: 3, y1: 3, x2: 21, y2: 21 }))
      return h('div', { className: 'ssh-field' },
        h('div', { className: 'ssh-field-head' },
          h('label', { className: 'ssh-label', htmlFor: id }, props.label),
          h('button', {
            type: 'button',
            className: 'ssh-secret-toggle',
            'aria-label': toggleLabel,
            'aria-pressed': visible ? 'true' : 'false',
            title: toggleLabel,
            onClick: function () { setVisible(function (value) { return !value }) },
          }, h('svg', {
            width: 16,
            height: 16,
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          }, eye))),
        h('input', {
          id: id,
          className: 'ssh-input',
          type: visible ? 'text' : 'password',
          value: props.value === undefined || props.value === null ? '' : props.value,
          placeholder: props.placeholder,
          autoComplete: props.autoComplete || 'off',
          spellCheck: false,
          disabled: !!props.disabled,
          'aria-invalid': props.error ? 'true' : undefined,
          'aria-describedby': describedBy,
          onChange: function (event) { props.onChange(event.target.value) },
        }),
        props.onReveal && !props.value
          ? h('button', {
            type: 'button',
            className: 'ssh-link-btn',
            disabled: !!props.disabled || !!props.revealing,
            onClick: props.onReveal,
          }, props.revealing ? props.t('common.loading') : props.revealLabel)
          : null,
        props.hint ? h('p', { id: id + '-hint', className: 'ssh-hint' }, props.hint) : null,
        props.error ? h('p', { id: id + '-error', className: 'ssh-field-error', role: 'alert' }, props.error) : null)
    }

    function SwitchField(props) {
      return h('div', { className: 'ssh-field ssh-field-switch' },
        h('label', { className: 'ssh-switch', htmlFor: props.id },
          h('input', {
            id: props.id,
            type: 'checkbox',
            role: 'switch',
            'aria-checked': props.checked ? 'true' : 'false',
            checked: !!props.checked,
            disabled: !!props.disabled,
            onChange: function (event) {
              props.onChange(event.target.checked)
            },
          }),
          h('span', { className: 'ssh-switch-track', 'aria-hidden': 'true' },
            h('span', { className: 'ssh-switch-thumb' })),
          h('span', { className: 'ssh-switch-text' }, props.label)),
        props.hint ? h('p', { className: 'ssh-hint' }, props.hint) : null)
    }

    function StateCard(props) {
      return h('div', { className: 'ssh-card ssh-state-card' },
        props.loading ? h(Spinner) : null,
        h('h2', { className: 'ssh-state-title' }, props.title),
        props.hint ? h('p', { className: 'ssh-hint' }, props.hint) : null,
        props.action ? h('div', { className: 'ssh-state-action' }, props.action) : null)
    }

    function Toast(props) {
      const toast = props.toast
      if (!toast) return null
      return h('div', {
        className: 'ssh-toast',
        'data-tone': toast.tone,
        role: 'status',
        'aria-live': 'polite',
      },
        h('span', { className: 'ssh-toast-text' }, toast.text),
        h('button', {
          type: 'button',
          className: 'ssh-toast-close',
          'aria-label': props.t('common.dismiss'),
          title: props.t('common.dismiss'),
          onClick: props.onDismiss,
        }, h(Icon, { name: 'close', size: 14 })))
    }

    // ---------------------------------------------------------------------------
    // Page chrome: host combobox, header and tab bar.
    // ---------------------------------------------------------------------------
    function hostConnectionLine(t, host) {
      if (!host) return ''
      return t('header.connectionLine', {
        user: host.username || t('common.unknown'),
        host: host.host || '',
        port: String(host.port || 22),
      })
    }

    function HostCombobox(props) {
      const { t, hosts, sessions, activeHostId, defaultHostId, sshConfig, busy, onSelect, onNew, onImport } = props
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [highlight, setHighlight] = useState(0)
      const rootRef = useRef(null)
      const buttonRef = useRef(null)
      const searchRef = useRef(null)
      const busyNow = !!busy

      const sessionsByHost = useMemo(function () {
        const map = {}
        const list = Array.isArray(sessions) ? sessions : []
        for (let index = 0; index < list.length; index += 1) {
          const session = list[index]
          if (session && session.hostId) map[session.hostId] = session
        }
        return map
      }, [sessions])

      const filtered = useMemo(function () {
        const needle = query.trim().toLowerCase()
        const list = Array.isArray(hosts) ? hosts : []
        if (!needle) return list
        return list.filter(function (host) {
          const haystack = [host && host.label, host && host.host, host && host.username, host && host.id, host && host.remoteRoot]
            .filter(Boolean).join(' ').toLowerCase()
          return haystack.indexOf(needle) !== -1
        })
      }, [hosts, query])

      const activeHost = useMemo(function () {
        const list = Array.isArray(hosts) ? hosts : []
        for (let index = 0; index < list.length; index += 1) {
          if (list[index] && list[index].id === activeHostId) return list[index]
        }
        return null
      }, [hosts, activeHostId])

      const safeHighlight = filtered.length === 0 ? 0 : Math.min(highlight, filtered.length - 1)

      // Close on an outside pointer press while the popover is open.
      useEffect(function () {
        if (!open) return undefined
        function onPointerDown(event) {
          const root = rootRef.current
          if (root && !root.contains(event.target)) setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        return function () {
          document.removeEventListener('pointerdown', onPointerDown)
        }
      }, [open])

      // Reset and focus the search field each time the popover opens.
      useEffect(function () {
        if (!open) return undefined
        setQuery('')
        setHighlight(0)
        const timer = setTimeout(function () {
          if (searchRef.current) searchRef.current.focus()
        }, 0)
        return function () {
          clearTimeout(timer)
        }
      }, [open])

      function move(delta) {
        if (filtered.length === 0) return
        setHighlight(function (current) {
          const basis = Math.min(current, filtered.length - 1)
          return (basis + delta + filtered.length) % filtered.length
        })
      }

      function choose(host) {
        if (!host) return
        setOpen(false)
        if (typeof onSelect === 'function') onSelect(host.id)
        if (buttonRef.current) buttonRef.current.focus()
      }

      function toggle() {
        setOpen(function (value) { return !value })
      }

      function onButtonKeyDown(event) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          setOpen(true)
        }
      }

      function onPopoverKeyDown(event) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          move(1)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          move(-1)
        } else if (event.key === 'Home') {
          event.preventDefault()
          setHighlight(0)
        } else if (event.key === 'End') {
          event.preventDefault()
          setHighlight(Math.max(0, filtered.length - 1))
        } else if (event.key === 'Enter') {
          if (filtered.length > 0) {
            event.preventDefault()
            choose(filtered[safeHighlight])
          }
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setOpen(false)
          if (buttonRef.current) buttonRef.current.focus()
        }
      }

      let buttonLabel = h('span', { className: 'ssh-picker-label is-empty' }, t('hostPicker.placeholder'))
      let buttonSub = null
      if (activeHost) {
        buttonLabel = h('span', { className: 'ssh-picker-label' }, activeHost.label || activeHost.host || activeHost.id)
        buttonSub = h('span', { className: 'ssh-picker-sub' }, hostConnectionLine(t, activeHost))
      }

      return h('div', { className: 'ssh-picker', ref: rootRef },
        h('button', {
          ref: buttonRef,
          type: 'button',
          className: 'ssh-picker-btn',
          'aria-haspopup': 'listbox',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': t('hostPicker.label'),
          title: t('hostPicker.label'),
          onClick: toggle,
          onKeyDown: onButtonKeyDown,
        },
          buttonLabel,
          buttonSub,
          h('span', { className: 'ssh-picker-chevron', 'aria-hidden': 'true' }, h(Icon, { name: 'chevron', size: 14 }))),
        open
          ? h('div', { className: 'ssh-picker-popover', onKeyDown: onPopoverKeyDown },
            h('input', {
              ref: searchRef,
              className: 'ssh-picker-search',
              type: 'search',
              value: query,
              placeholder: t('hostPicker.search'),
              'aria-label': t('hostPicker.search'),
              spellCheck: false,
              autoComplete: 'off',
              onChange: function (event) {
                setQuery(event.target.value)
                setHighlight(0)
              },
            }),
            filtered.length > 0
              ? h('ul', { className: 'ssh-picker-list', role: 'listbox', 'aria-label': t('hostPicker.listLabel') },
                filtered.map(function (host, index) {
                  const session = sessionsByHost[host.id]
                  const status = session && session.status ? session.status : 'disconnected'
                  const isCurrent = host.id === activeHostId
                  const tags = []
                  if (isCurrent) tags.push(h('span', { key: 'current', className: 'ssh-tag', 'data-tone': 'running' }, t('hostPicker.current')))
                  if (host.id === defaultHostId) tags.push(h('span', { key: 'default', className: 'ssh-tag', 'data-tone': 'idle' }, t('hostPicker.defaultTag')))
                  return h('li', {
                    key: host.id,
                    role: 'option',
                    'aria-selected': isCurrent ? 'true' : 'false',
                    'data-highlight': index === safeHighlight ? 'true' : 'false',
                    className: 'ssh-picker-item',
                    tabIndex: -1,
                    onMouseEnter: function () { setHighlight(index) },
                    onClick: function () { choose(host) },
                  },
                    h('span', { className: 'ssh-dot', 'data-tone': sessionTone(status), 'aria-hidden': 'true' }),
                    h('span', { className: 'ssh-picker-item-main' },
                      h('span', { className: 'ssh-picker-item-label' },
                        h('span', { className: 'ssh-picker-item-name' }, host.label || host.host || host.id),
                        tags),
                      h('span', { className: 'ssh-picker-item-sub' }, hostConnectionLine(t, host))),
                    h('span', { className: 'ssh-picker-item-side' },
                      h('span', { className: 'ssh-tag', 'data-tone': sessionTone(status) }, sessionLabel(t, status))))
                }))
              : h('p', { className: 'ssh-picker-empty' }, query.trim() ? t('hostPicker.noMatch') : t('hostPicker.empty')),
            h('div', { className: 'ssh-picker-footer' },
              h('button', {
                type: 'button',
                className: 'ssh-picker-footer-btn',
                onClick: function () {
                  setOpen(false)
                  if (typeof onNew === 'function') onNew()
                },
              }, t('hostPicker.new')),
              h('button', {
                type: 'button',
                className: 'ssh-picker-footer-btn',
                disabled: busyNow,
                onClick: function () {
                  setOpen(false)
                  if (typeof onImport === 'function') onImport()
                },
              }, t('hostPicker.import')),
              h('p', { className: 'ssh-picker-path' },
                sshConfig && sshConfig.exists && sshConfig.path
                  ? t('hostPicker.sshConfig', { path: sshConfig.path })
                  : t('hostPicker.sshConfigMissing'))))
          : null)
    }

    function PageHeader(props) {
      const {
        t, hosts, sessions, activeHost, activeHostId, defaultHostId, sshConfig,
        sessionStatus, busy, refreshing,
        onSelectHost, onNewHost, onImport, onRefresh, onGoSettings, onConnect, onDisconnect,
      } = props
      const busyNow = busy !== null
      const connected = sessionStatus === 'connected'
      const connecting = sessionStatus === 'connecting'

      let connectionControl = null
      if (activeHost) {
        if (connecting) {
          connectionControl = h('button', { type: 'button', className: 'ssh-btn ssh-btn-sm', disabled: true },
            h(Spinner), t('header.connecting'))
        } else if (connected) {
          connectionControl = h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: function () { onDisconnect(activeHost.id) },
          }, t('header.disconnect'))
        } else {
          connectionControl = h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            disabled: busyNow,
            onClick: function () { onConnect(activeHost.id) },
          }, t('header.connect'))
        }
      }

      return h('header', { className: 'ssh-header' },
        h('div', { className: 'ssh-header-main' },
          h('span', { className: 'ssh-brand' }, h(SshIcon, { size: 28 })),
          h('div', { className: 'ssh-heading' },
            h('h1', { className: 'ssh-title' }, t('app.title')),
            h('p', { className: 'ssh-subtitle' },
              activeHost ? hostConnectionLine(t, activeHost) : t('header.noHost')))),
        h('div', { className: 'ssh-header-actions' },
          h(HostCombobox, {
            t: t,
            hosts: hosts,
            sessions: sessions,
            activeHostId: activeHostId,
            defaultHostId: defaultHostId,
            sshConfig: sshConfig,
            busy: busyNow,
            onSelect: onSelectHost,
            onNew: onNewHost,
            onImport: onImport,
          }),
          h(StatusChip, {
            t: t,
            status: activeHost ? sessionStatus : 'closed',
            label: activeHost ? sessionLabel(t, sessionStatus) : t('header.notConnected'),
          }),
          connectionControl,
          h('button', {
            type: 'button',
            className: 'ssh-icon-btn',
            'aria-label': t('header.refresh'),
            title: t('header.refresh'),
            disabled: refreshing,
            onClick: onRefresh,
          }, refreshing ? h(Spinner) : h(Icon, { name: 'refresh', size: 16 })),
          h('button', {
            type: 'button',
            className: 'ssh-icon-btn',
            'aria-label': t('header.settings'),
            title: t('header.settings'),
            onClick: onGoSettings,
          }, h(Icon, { name: 'settings', size: 16 }))))
    }

    function TabBar(props) {
      const { t, active, onChange } = props
      function onKeyDown(event) {
        const index = TAB_IDS.indexOf(active)
        let nextIndex = -1
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % TAB_IDS.length
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TAB_IDS.length) % TAB_IDS.length
        else if (event.key === 'Home') nextIndex = 0
        else if (event.key === 'End') nextIndex = TAB_IDS.length - 1
        if (nextIndex >= 0) {
          event.preventDefault()
          onChange(TAB_IDS[nextIndex])
        }
      }
      return h('div', { className: 'ssh-tabs', role: 'tablist', 'aria-label': t('tabs.label'), onKeyDown: onKeyDown },
        TAB_IDS.map(function (id) {
          return h('button', {
            key: id,
            type: 'button',
            role: 'tab',
            id: 'ssh-server-tab-' + id,
            tabIndex: active === id ? 0 : -1,
            'aria-selected': active === id ? 'true' : 'false',
            'aria-controls': 'ssh-server-tabpanel',
            className: 'ssh-tab',
            onClick: function () { onChange(id) },
          }, t(TAB_LABEL_KEYS[id]))
        }))
    }

    // ---------------------------------------------------------------------------
    // File editor/viewer: tabs, text editing with dirty state, binary and image
    // previews, download, truncation guard.
    // ---------------------------------------------------------------------------
    function fileIsDirty(file) {
      return !!file && file.mode === 'text' && !file.readOnly && file.content !== file.savedContent
    }

    function FileEditorPane(props) {
      const { t, hostId, settings, busy, runAction, notify, reportError, confirm, openRequest, onDirtyChange } = props
      const [files, setFiles] = useState([])
      const [activeFile, setActiveFile] = useState(null)
      const filesRef = useRef([])
      const activeFileRef = useRef(null)
      const mountedRef = useRef(true)
      const controllersRef = useRef(null)
      if (controllersRef.current === null) controllersRef.current = new Set()
      const lastNonceRef = useRef(0)
      const busyNow = busy !== null

      useEffect(function () {
        mountedRef.current = true
        return function () {
          mountedRef.current = false
          const controllers = controllersRef.current
          if (!controllers) return
          controllers.forEach(function (controller) {
            try { controller.abort() } catch (cause) { /* already aborted */ }
          })
          controllers.clear()
        }
      }, [])

      // Files belong to one host; switching hosts must never write the old
      // buffer to a different machine, so the editor resets.
      useEffect(function () {
        filesRef.current = []
        activeFileRef.current = null
        setFiles([])
        setActiveFile(null)
        lastNonceRef.current = 0
      }, [hostId])

      // The page blocks host switching while a buffer has unsaved changes.
      const dirtyEditor = files.some(fileIsDirty)
      useEffect(function () {
        if (typeof onDirtyChange === 'function') onDirtyChange(dirtyEditor)
      }, [dirtyEditor, onDirtyChange])

      function setActive(path) {
        activeFileRef.current = path
        setActiveFile(path)
      }

      function replaceFiles(updater) {
        setFiles(function (previous) {
          const next = updater(previous)
          filesRef.current = next
          return next
        })
      }

      function updateFile(path, patch) {
        replaceFiles(function (previous) {
          return previous.map(function (file) {
            return file.path === path ? Object.assign({}, file, patch) : file
          })
        })
      }

      function loadFile(path) {
        const mime = imageMime(path)
        const controller = newController()
        if (controller) controllersRef.current.add(controller)
        const maxBytes = settings && typeof settings.maxReadBytes === 'number' && settings.maxReadBytes > 0
          ? settings.maxReadBytes
          : undefined
        return (async function () {
          try {
            if (mime) {
              const value = await readRemoteFile({
                hostId: hostId,
                path: path,
                mode: 'base64',
                maxBytes: maxBytes,
                signal: controller ? controller.signal : undefined,
              })
              if (!mountedRef.current) return
              const encoded = value && typeof value.content === 'string' ? value.content : ''
              updateFile(path, {
                loading: false,
                error: null,
                mode: 'image',
                binary: true,
                dataUrl: 'data:' + mime + ';base64,' + encoded,
                size: value && typeof value.size === 'number' ? value.size : null,
                mtime: value ? value.mtime : null,
                truncated: !!(value && value.truncated),
                imgError: false,
              })
            } else {
              const value = await readRemoteFile({
                hostId: hostId,
                path: path,
                mode: 'text',
                maxBytes: maxBytes,
                signal: controller ? controller.signal : undefined,
              })
              if (!mountedRef.current) return
              if (value && value.binary) {
                updateFile(path, {
                  loading: false,
                  error: null,
                  mode: 'binary',
                  binary: true,
                  size: value.size,
                  mtime: value.mtime,
                  truncated: !!value.truncated,
                })
              } else {
                const content = value && typeof value.content === 'string' ? value.content : ''
                const truncated = !!(value && value.truncated)
                updateFile(path, {
                  loading: false,
                  error: null,
                  mode: 'text',
                  binary: false,
                  content: content,
                  savedContent: content,
                  encoding: value && value.encoding ? String(value.encoding) : 'utf8',
                  size: value && typeof value.size === 'number' ? value.size : null,
                  mtime: value ? value.mtime : null,
                  truncated: truncated,
                  readOnly: truncated,
                })
              }
            }
          } catch (cause) {
            if (!mountedRef.current || isAbortError(cause)) return
            if (cause && cause.code === 'unauthorized') {
              reportError(cause)
              return
            }
            updateFile(path, { loading: false, error: cause })
          } finally {
            if (controller) controllersRef.current.delete(controller)
          }
        })()
      }

      function openFile(path, name) {
        if (!path) return
        setActive(path)
        if (filesRef.current.some(function (file) { return file.path === path })) return
        const mime = imageMime(path)
        const placeholder = {
          path: path,
          name: name || basenameRemote(path),
          loading: true,
          error: null,
          mode: mime ? 'image' : 'text',
          binary: false,
          truncated: false,
          readOnly: false,
          content: '',
          savedContent: '',
          encoding: '',
          size: null,
          mtime: null,
          dataUrl: '',
          saving: false,
          imgError: false,
        }
        replaceFiles(function (previous) { return previous.concat(placeholder) })
        void loadFile(path)
      }

      function removeFile(path) {
        const previous = filesRef.current
        const index = previous.findIndex(function (file) { return file.path === path })
        const next = previous.filter(function (file) { return file.path !== path })
        filesRef.current = next
        setFiles(next)
        if (activeFileRef.current === path) {
          const fallbackIndex = Math.max(0, Math.min(index, next.length - 1))
          const fallback = next.length > 0 ? next[fallbackIndex] : null
          setActive(fallback ? fallback.path : null)
        }
      }

      function requestClose(file) {
        if (!file) return
        if (fileIsDirty(file)) confirm.arm('editor-close:' + file.path)
        else removeFile(file.path)
      }

      function reloadFile(file) {
        if (!file) return
        updateFile(file.path, { loading: true, error: null })
        void loadFile(file.path)
      }

      function requestReload(file) {
        if (!file) return
        if (fileIsDirty(file)) confirm.arm('editor-reload:' + file.path)
        else reloadFile(file)
      }

      async function saveFile(file) {
        if (!file || file.mode !== 'text' || file.readOnly || file.saving) return
        updateFile(file.path, { saving: true })
        const savedContent = file.content
        const result = await runAction('editor-save', 'write_file', {
          hostId: hostId,
          path: file.path,
          content: savedContent,
          encoding: 'utf8',
        }, { toast: false })
        if (!mountedRef.current) return
        if (!result) {
          updateFile(file.path, { saving: false })
          return
        }
        const savedMtime = result.value && result.value.mtime ? result.value.mtime : file.mtime
        updateFile(file.path, { saving: false, savedContent: savedContent, mtime: savedMtime })
        notify('success', t('editor.savedToast', { name: file.name }))
      }

      // Open-file requests arrive from the explorer as a monotonically
      // increasing token so the request survives tab switches.
      const openNonce = openRequest ? openRequest.nonce : 0
      useEffect(function () {
        const request = openRequest
        if (!request || !request.path || request.nonce <= lastNonceRef.current) return
        lastNonceRef.current = request.nonce
        openFile(request.path, request.name)
      }, [openNonce])

      const active = useMemo(function () {
        if (files.length === 0) return null
        if (activeFile) {
          for (let index = 0; index < files.length; index += 1) {
            if (files[index].path === activeFile) return files[index]
          }
        }
        return files[0]
      }, [files, activeFile])

      function onEditorKeyDown(event) {
        if ((event.ctrlKey || event.metaKey) && (event.key === 's' || event.key === 'S')) {
          event.preventDefault()
          const current = filesRef.current.filter(function (file) { return file.path === activeFileRef.current })[0]
          if (current) void saveFile(current)
        }
      }

      const actions = []
      let confirmNode = null
      if (active) {
        const dirty = fileIsDirty(active)
        actions.push(h('button', {
          key: 'save',
          type: 'button',
          className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
          disabled: !dirty || !!active.readOnly || !!active.saving || busyNow,
          onClick: function () { void saveFile(active) },
        }, active.saving ? t('common.saving') : t('editor.save')))
        actions.push(h('button', {
          key: 'reload',
          type: 'button',
          className: 'ssh-btn ssh-btn-sm',
          disabled: !!active.loading || !!active.saving || busyNow,
          onClick: function () { requestReload(active) },
        }, t('editor.reload')))
        actions.push(h('button', {
          key: 'download',
          type: 'button',
          className: 'ssh-btn ssh-btn-sm',
          disabled: !!active.loading,
          onClick: function () { triggerDownload(hostId, active.path) },
        }, h(Icon, { name: 'download', size: 14 }), t('common.download')))

        if (confirm.pending === 'editor-close:' + active.path) {
          confirmNode = h(InlineConfirm, {
            t: t,
            question: t('editor.discardQuestion', { name: active.name }),
            danger: true,
            busy: busyNow,
            onCancel: confirm.cancel,
            onConfirm: function () {
              confirm.cancel()
              removeFile(active.path)
            },
          })
        } else if (confirm.pending === 'editor-reload:' + active.path) {
          confirmNode = h(InlineConfirm, {
            t: t,
            question: t('editor.reloadQuestion', { name: active.name }),
            danger: false,
            busy: busyNow,
            onCancel: confirm.cancel,
            onConfirm: function () {
              confirm.cancel()
              reloadFile(active)
            },
          })
        }
      }

      const tabList = files.length > 0
        ? h('div', { className: 'ssh-editor-tabs', role: 'tablist', 'aria-label': t('editor.title') },
          files.map(function (file) {
            const isCurrent = !!active && active.path === file.path
            return h('div', {
              key: file.path,
              className: 'ssh-editor-tab-wrap',
              'data-active': isCurrent ? 'true' : 'false',
            },
              h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': isCurrent ? 'true' : 'false',
                className: 'ssh-editor-tab',
                title: file.path,
                onClick: function () { setActive(file.path) },
              },
                fileIsDirty(file) ? h('span', { className: 'ssh-editor-tab-dot', 'aria-hidden': 'true' }) : null,
                h('span', { className: 'ssh-editor-tab-name' }, file.name)),
              h('button', {
                type: 'button',
                className: 'ssh-editor-tab-close',
                'aria-label': t('editor.closeAria', { name: file.name }),
                title: t('editor.closeAria', { name: file.name }),
                onClick: function (event) {
                  event.stopPropagation()
                  requestClose(file)
                },
              }, h(Icon, { name: 'close', size: 12 })))
          }))
        : null

      let head = null
      let body = null
      if (!active) {
        body = h(EmptyState, { title: t('editor.emptyTitle'), hint: t('editor.emptyHint') })
      } else if (active.loading) {
        head = h('div', { className: 'ssh-editor-head' },
          h('div', { className: 'ssh-editor-head-main' },
            h('p', { className: 'ssh-editor-path' }, active.path)),
          h('div', { className: 'ssh-editor-actions' }, h(Spinner)))
        body = h('p', { className: 'ssh-hint' }, t('editor.loading'))
      } else if (active.error) {
        head = h('div', { className: 'ssh-editor-head' },
          h('div', { className: 'ssh-editor-head-main' },
            h('p', { className: 'ssh-editor-path' }, active.path)),
          h('div', { className: 'ssh-editor-actions' },
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () { reloadFile(active) },
            }, t('common.retry'))))
        body = h('div', { className: 'ssh-banner ssh-banner-error', role: 'alert' },
          h('div', { className: 'ssh-banner-main' },
            h('strong', { className: 'ssh-banner-title' }, t('editor.loadFailed')),
            h('p', { className: 'ssh-banner-text' }, actionErrorText(t, active.error))))
      } else {
        const notices = []
        if (active.truncated) {
          notices.push(h('div', { key: 'truncated', className: 'ssh-note ssh-note-warn' },
            t(active.mode === 'image' ? 'editor.imageTruncated' : 'editor.truncatedHint')))
        }
        head = h('div', { className: 'ssh-editor-head' },
          h('div', { className: 'ssh-editor-head-main' },
            h('p', { className: 'ssh-editor-path' }, active.path),
            h('p', { className: 'ssh-editor-meta' },
              active.size !== null && active.size !== undefined
                ? h('span', { key: 'size' }, t('editor.size', { size: formatBytes(t, active.size) }))
                : null,
              active.mtime
                ? h('span', { key: 'mtime' }, t('editor.mtime', { time: formatTimestamp(t, active.mtime) }))
                : null,
              active.mode === 'text' ? h('span', { key: 'shortcut' }, t('editor.shortcut')) : null,
              active.readOnly ? h('span', { key: 'readonly', className: 'ssh-tag', 'data-tone': 'warn' }, t('editor.readOnly')) : null,
              fileIsDirty(active)
                ? h('span', { key: 'dirty', className: 'ssh-tag', 'data-tone': 'warn' }, t('editor.unsaved'))
                : null)),
          h('div', { className: 'ssh-editor-actions' }, actions, confirmNode))

        if (active.mode === 'image') {
          body = h('div', { className: 'ssh-editor-body' }, notices,
            active.imgError
              ? h('div', { className: 'ssh-binary' },
                h('p', { className: 'ssh-hint-text' }, t('editor.imageLoadFailed')),
                h('button', {
                  type: 'button',
                  className: 'ssh-btn ssh-btn-sm',
                  onClick: function () { triggerDownload(hostId, active.path) },
                }, h(Icon, { name: 'download', size: 14 }), t('common.download')))
              : h('div', { className: 'ssh-image-wrap' },
                h('img', {
                  className: 'ssh-image',
                  src: active.dataUrl,
                  alt: active.name,
                  onError: function () { updateFile(active.path, { imgError: true }) },
                })))
        } else if (active.mode === 'binary') {
          body = h('div', { className: 'ssh-editor-body' }, notices,
            h('div', { className: 'ssh-binary' },
              h('p', { className: 'ssh-empty-title' }, t('editor.binaryTitle')),
              h('p', { className: 'ssh-hint' }, t('editor.binaryHint')),
              active.size !== null && active.size !== undefined
                ? h('p', { className: 'ssh-hint' }, t('editor.size', { size: formatBytes(t, active.size) }))
                : null,
              h('button', {
                type: 'button',
                className: 'ssh-btn ssh-btn-sm',
                onClick: function () { triggerDownload(hostId, active.path) },
              }, h(Icon, { name: 'download', size: 14 }), t('common.download'))))
        } else {
          body = h('div', { className: 'ssh-editor-body' }, notices,
            h('textarea', {
              className: 'ssh-textarea',
              value: active.content,
              readOnly: !!(active.readOnly || active.saving),
              spellCheck: false,
              'aria-label': active.path,
              'aria-readonly': active.readOnly ? 'true' : undefined,
              onChange: function (event) { updateFile(active.path, { content: event.target.value }) },
              onKeyDown: onEditorKeyDown,
            }))
        }
      }

      return h(Card, {
        title: t('editor.title'),
        subtitle: files.length > 0 ? t('editor.openCount', { count: String(files.length) }) : undefined,
        actions: actions.length > 0 ? actions : undefined,
      },
        tabList,
        head,
        body)
    }

    // ---------------------------------------------------------------------------
    // Files tab: session summary, workspace bar with breadcrumbs, explorer and
    // the open-file editor.
    // ---------------------------------------------------------------------------
    function FilesTab(props) {
      const {
        t, snapshot, hosts, activeHost, activeSession, sessionStatus, activeCwd,
        settings, busy, runAction, notify, reportError, copyPath, confirm,
        onConnect, onDisconnect, onNewHost, onImport, onEditorDirty,
      } = props
      const hostId = activeHost ? activeHost.id : ''
      const connected = sessionStatus === 'connected'
      const busyNow = busy !== null
      const capabilities = snapshot && snapshot.capabilities ? snapshot.capabilities : {}
      const sftpReady = capabilities.sftp !== false
      const initialCwd = activeCwd || (activeHost && (activeHost.lastDirectory || activeHost.remoteRoot)) || '/'

      const [listing, setListing] = useState({ path: '', parent: '', entries: [], loading: false, error: null, truncated: false, total: 0 })
      const [pathInput, setPathInput] = useState('')
      const [selectedPath, setSelectedPath] = useState(null)
      const [createMode, setCreateMode] = useState(null)
      const [uploading, setUploading] = useState(false)
      const [openRequest, setOpenRequest] = useState({ nonce: 0, path: '', name: '' })
      const aliveRef = useRef(false)
      const listingSeqRef = useRef(0)
      const loadedKeyRef = useRef('')
      const uploadInputRef = useRef(null)

      useEffect(function () {
        aliveRef.current = true
        return function () {
          aliveRef.current = false
        }
      }, [])

      // A different host owns a different remote filesystem: drop the old tree.
      useEffect(function () {
        loadedKeyRef.current = ''
        listingSeqRef.current += 1
        setListing({ path: '', parent: '', entries: [], loading: false, error: null, truncated: false, total: 0 })
        setSelectedPath(null)
        setCreateMode(null)
        setPathInput('')
      }, [hostId])

      const selectedEntry = useMemo(function () {
        if (!selectedPath) return null
        for (let index = 0; index < listing.entries.length; index += 1) {
          if (listing.entries[index] && listing.entries[index].path === selectedPath) return listing.entries[index]
        }
        return null
      }, [listing.entries, selectedPath])

      const currentPath = listing.path || initialCwd

      const fetchListing = useCallback(async function (targetPath) {
        if (!hostId || !targetPath) return
        const seq = listingSeqRef.current + 1
        listingSeqRef.current = seq
        setListing(function (previous) {
          return Object.assign({}, previous, { loading: true, error: null })
        })
        const result = await runAction('files-list', 'list', { hostId: hostId, path: targetPath }, {
          toast: false,
          onFailure: function (cause) {
            if (!aliveRef.current || seq !== listingSeqRef.current) return
            setListing(function (previous) {
              return Object.assign({}, previous, { loading: false, error: cause })
            })
          },
        })
        if (!aliveRef.current || seq !== listingSeqRef.current) return
        if (!result) {
          setListing(function (previous) {
            if (previous.error) return previous
            return Object.assign({}, previous, { loading: false })
          })
          return
        }
        const value = result.value || {}
        const resolved = typeof value.path === 'string' && value.path ? value.path : targetPath
        const entries = Array.isArray(value.entries) ? value.entries : []
        loadedKeyRef.current = hostId + '|' + resolved
        setListing({
          path: resolved,
          parent: typeof value.parent === 'string' && value.parent ? value.parent : dirnameRemote(resolved),
          entries: entries,
          loading: false,
          error: null,
          truncated: !!value.truncated,
          total: typeof value.total === 'number' ? value.total : entries.length,
        })
        setSelectedPath(function (current) {
          if (!current) return null
          for (let index = 0; index < entries.length; index += 1) {
            if (entries[index] && entries[index].path === current) return current
          }
          return null
        })
      }, [hostId, runAction])

      // The first listing follows the session cwd once the Host reports connected.
      useEffect(function () {
        if (!hostId || !connected || !sftpReady) return
        const key = hostId + '|' + initialCwd
        if (loadedKeyRef.current === key) return
        void fetchListing(initialCwd)
      }, [hostId, connected, sftpReady, initialCwd, fetchListing])

      async function navigate(targetPath) {
        const target = typeof targetPath === 'string' ? targetPath.trim() : ''
        if (!target || !hostId) return false
        const seq = listingSeqRef.current + 1
        listingSeqRef.current = seq
        setListing(function (previous) {
          return Object.assign({}, previous, { loading: true, error: null })
        })
        const result = await runAction('files-cd', 'cd', { hostId: hostId, path: target }, {
          toast: false,
          onFailure: function (cause) {
            if (!aliveRef.current || seq !== listingSeqRef.current) return
            setListing(function (previous) {
              return Object.assign({}, previous, { loading: false, error: cause })
            })
          },
        })
        if (!aliveRef.current || seq !== listingSeqRef.current) return false
        if (!result) {
          setListing(function (previous) {
            if (previous.error) return previous
            return Object.assign({}, previous, { loading: false })
          })
          return false
        }
        const value = result.value || {}
        // `cd` returns the listing object under value.entries ({path,parent,entries}),
        // while `list` spreads it at the top level; accept both shapes.
        const rawEntries = value.entries
        const listed = rawEntries && !Array.isArray(rawEntries) && Array.isArray(rawEntries.entries) ? rawEntries : null
        const resolved = listed && typeof listed.path === 'string' && listed.path
          ? listed.path
          : (value && typeof value.path === 'string' && value.path
            ? value.path
            : (value && value.active && typeof value.active.cwd === 'string' && value.active.cwd ? value.active.cwd : target))
        const entries = listed ? listed.entries : (Array.isArray(rawEntries) ? rawEntries : [])
        let parentPath = ''
        if (listed && typeof listed.parent === 'string' && listed.parent) parentPath = listed.parent
        else if (typeof value.parent === 'string' && value.parent) parentPath = value.parent
        else parentPath = dirnameRemote(resolved)
        loadedKeyRef.current = hostId + '|' + resolved
        setListing({
          path: resolved,
          parent: parentPath,
          entries: entries,
          loading: false,
          error: null,
          truncated: listed ? !!listed.truncated : !!value.truncated,
          total: listed && typeof listed.total === 'number' ? listed.total : entries.length,
        })
        setSelectedPath(null)
        setCreateMode(null)
        setPathInput('')
        if (!listed && !Array.isArray(rawEntries)) void fetchListing(resolved)
        return true
      }

      function goToInput() {
        const target = pathInput.trim()
        if (!target || busyNow) return
        void navigate(target)
      }

      function goUp() {
        if (busyNow) return
        const parent = listing.parent || dirnameRemote(currentPath)
        if (!parent || parent === currentPath) return
        void navigate(parent)
      }

      function refreshListing() {
        if (busyNow) return
        void fetchListing(currentPath)
      }

      function toggleSelect(entry) {
        setSelectedPath(function (current) {
          return current === entry.path ? null : entry.path
        })
      }

      function openEntry(entry) {
        if (!entry) return
        if (entry.type === 'directory') {
          void navigate(entry.path)
          return
        }
        setOpenRequest(function (previous) {
          return { nonce: previous.nonce + 1, path: entry.path, name: entry.name }
        })
      }

      function startCreate(kind) {
        if (busyNow) return
        if (kind === 'rename') {
          if (!selectedEntry) return
          setCreateMode({ kind: 'rename', value: selectedEntry.name, from: selectedEntry.path })
        } else {
          setCreateMode({ kind: kind, value: '', from: '' })
        }
      }

      async function submitCreate() {
        if (!createMode || busyNow) return
        const name = createMode.value.trim()
        if (!name || name.indexOf('/') !== -1) {
          notify('error', t('files.nameInvalid'))
          return
        }
        const base = listing.path || initialCwd
        let action = ''
        let payload = null
        if (createMode.kind === 'newFile') {
          action = 'create_file'
          payload = { hostId: hostId, path: joinRemotePath(base, name) }
        } else if (createMode.kind === 'newFolder') {
          action = 'create_dir'
          payload = { hostId: hostId, path: joinRemotePath(base, name) }
        } else {
          const target = joinRemotePath(base, name)
          if (!createMode.from || target === createMode.from) {
            setCreateMode(null)
            return
          }
          action = 'move'
          payload = { hostId: hostId, from: createMode.from, to: target }
        }
        const result = await runAction('files-' + createMode.kind, action, payload, { toast: true })
        if (!result) return
        setCreateMode(null)
        setSelectedPath(null)
        void fetchListing(base)
      }

      async function deleteEntry(entry) {
        if (!entry) return
        confirm.cancel()
        const result = await runAction('files-delete', 'delete', {
          hostId: hostId,
          path: entry.path,
          recursive: entry.type === 'directory',
        }, { toast: true })
        if (!result) return
        setSelectedPath(null)
        void fetchListing(listing.path || initialCwd)
      }

      function pickUpload() {
        if (busyNow || uploading) return
        if (uploadInputRef.current) uploadInputRef.current.click()
      }

      async function handleUpload(event) {
        const picked = event.target.files ? Array.prototype.slice.call(event.target.files) : []
        event.target.value = ''
        if (!picked.length || !hostId) return
        setUploading(true)
        let uploaded = 0
        let firstError = null
        const base = listing.path || initialCwd
        for (let index = 0; index < picked.length; index += 1) {
          try {
            await uploadRemoteFile({
              hostId: hostId,
              path: joinRemotePath(base, picked[index].name),
              file: picked[index],
              overwrite: true,
            })
            uploaded += 1
          } catch (cause) {
            if (cause && cause.code === 'unauthorized') {
              reportError(cause)
              firstError = null
              break
            }
            if (!firstError) firstError = cause
          }
        }
        if (!aliveRef.current) return
        if (uploaded > 0) {
          notify('success', t('files.uploaded', { count: String(uploaded) }))
          void fetchListing(base)
        }
        if (firstError) notify('error', t('files.uploadFailed', { message: actionErrorText(t, firstError) }))
        if (aliveRef.current) setUploading(false)
      }

      function copySelectedPath() {
        if (!selectedEntry) return
        void copyPath(selectedEntry.path)
      }

      const deleteKey = selectedEntry ? 'files-delete:' + selectedEntry.path : ''

      // ---- session card -------------------------------------------------------
      let sessionCard = null
      if (!Array.isArray(hosts) || hosts.length === 0) {
        sessionCard = h(Card, { title: t('files.connectionTitle') },
          h(EmptyState, {
            title: t('files.noHostsTitle'),
            hint: t('files.noHostsHint'),
            action: [
              h('button', {
                key: 'new',
                type: 'button',
                className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
                onClick: function () { onNewHost() },
              }, t('files.newHost')),
              h('button', {
                key: 'import',
                type: 'button',
                className: 'ssh-btn ssh-btn-sm',
                disabled: busyNow,
                onClick: function () { onImport() },
              }, t('files.importSshConfig')),
            ],
          }))
      } else if (!activeHost) {
        sessionCard = h(Card, { title: t('files.connectionTitle') },
          h(EmptyState, { title: t('files.selectHost'), hint: t('header.noHost') }))
      } else {
        let control = null
        if (sessionStatus === 'connecting') {
          control = h('button', { type: 'button', className: 'ssh-btn ssh-btn-sm', disabled: true },
            h(Spinner), t('header.connecting'))
        } else if (connected) {
          control = h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: function () { onDisconnect(activeHost.id) },
          }, t('header.disconnect'))
        } else {
          control = h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            disabled: busyNow,
            onClick: function () { onConnect(activeHost.id) },
          }, t('header.connect'))
        }
        const facts = [
          h('div', { key: 'root', className: 'ssh-fact' },
            h('p', { className: 'ssh-fact-label' }, t('files.remoteRoot')),
            h('p', { className: 'ssh-fact-value ssh-mono' }, activeHost.remoteRoot || t('common.none'))),
        ]
        if (activeSession && activeSession.connectedAt) {
          facts.push(h('div', { key: 'connected', className: 'ssh-fact' },
            h('p', { className: 'ssh-fact-label' }, t('status.connected')),
            h('p', { className: 'ssh-fact-value' }, t('files.connectedAt', { time: formatTimestamp(t, activeSession.connectedAt) }))))
        }
        if (activeHost.fingerprint) {
          facts.push(h('div', { key: 'fingerprint', className: 'ssh-fact' },
            h('p', { className: 'ssh-fact-label' }, t('files.fingerprint')),
            h('p', { className: 'ssh-fact-value ssh-mono' }, activeHost.fingerprint)))
        }
        sessionCard = h(Card, {
          title: t('files.connectionTitle'),
          actions: [
            h(StatusChip, { key: 'chip', t: t, status: sessionStatus }),
            control,
          ],
        },
          h('p', { className: 'ssh-hint-text ssh-mono' }, hostConnectionLine(t, activeHost)),
          h('div', { className: 'ssh-facts' }, facts),
          activeSession && activeSession.serverBanner
            ? h('p', { className: 'ssh-hint' }, t('files.serverBanner', { banner: activeSession.serverBanner }))
            : null,
          activeSession && activeSession.lastError
            ? h('div', { className: 'ssh-banner ssh-banner-error', role: 'alert' },
              h('div', { className: 'ssh-banner-main' },
                h('p', { className: 'ssh-banner-text' }, t('files.lastError', { message: activeSession.lastError }))))
            : null,
          sessionStatus === 'connecting' ? h('p', { className: 'ssh-hint' }, t('files.connectingHint')) : null,
          !connected && sessionStatus !== 'connecting' ? h('p', { className: 'ssh-hint' }, t('files.noSessionHint')) : null)
      }

      // ---- explorer card ------------------------------------------------------
      let explorerContent = null
      if (!activeHost) {
        explorerContent = h(EmptyState, { title: t('files.selectHost'), hint: t('header.noHost') })
      } else if (!connected) {
        explorerContent = h(EmptyState, {
          title: t('files.noSessionTitle'),
          hint: t('files.noSessionHint'),
          action: h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            disabled: busyNow,
            onClick: function () { onConnect(activeHost.id) },
          }, t('header.connect')),
        })
      } else if (!sftpReady) {
        explorerContent = h(EmptyState, { title: t('files.explorerTitle'), hint: t('files.sftpUnsupported') })
      } else {
        const segments = pathSegments(listing.path || initialCwd)
        const crumbs = [h('button', {
          key: 'root',
          type: 'button',
          className: 'ssh-crumb' + (segments.length === 0 ? ' is-current' : ''),
          onClick: function () { void navigate('/') },
        }, '/')]
        segments.forEach(function (segment) {
          crumbs.push(h('span', { key: 'sep:' + segment.path, className: 'ssh-crumb-sep', 'aria-hidden': 'true' }, '/'))
          crumbs.push(h('button', {
            key: segment.path,
            type: 'button',
            className: 'ssh-crumb' + (segment.path === listing.path ? ' is-current' : ''),
            title: segment.path,
            onClick: function () { void navigate(segment.path) },
          }, segment.name))
        })

        let createBar = null
        if (createMode) {
          const labelKey = createMode.kind === 'newFile'
            ? 'files.newFileLabel'
            : createMode.kind === 'newFolder'
              ? 'files.newFolderLabel'
              : 'files.renameLabel'
          const submitLabel = createMode.kind === 'rename' ? t('files.rename') : t('files.create')
          createBar = h('div', { className: 'ssh-create-bar' },
            h('label', { className: 'ssh-label', htmlFor: 'ssh-server-create-name' }, t(labelKey)),
            h('input', {
              id: 'ssh-server-create-name',
              className: 'ssh-input ssh-mono ssh-create-input',
              value: createMode.value,
              autoFocus: true,
              spellCheck: false,
              onChange: function (event) {
                const value = event.target.value
                setCreateMode(function (previous) {
                  return previous ? Object.assign({}, previous, { value: value }) : previous
                })
              },
              onKeyDown: function (event) {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void submitCreate()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setCreateMode(null)
                }
              },
            }),
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
              disabled: busyNow,
              onClick: function () { void submitCreate() },
            }, submitLabel),
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () { setCreateMode(null) },
            }, t('common.cancel')))
        }

        const deleteConfirm = selectedEntry && confirm.pending === deleteKey
          ? h(InlineConfirm, {
            t: t,
            question: selectedEntry.type === 'directory'
              ? t('files.deleteDirQuestion', { name: selectedEntry.name })
              : t('files.deleteFileQuestion', { name: selectedEntry.name }),
            danger: true,
            busy: busyNow,
            onCancel: confirm.cancel,
            onConfirm: function () { void deleteEntry(selectedEntry) },
          })
          : null

        const toolbar = h('div', { className: 'ssh-toolbar' },
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: function () { startCreate('newFile') },
          }, h(Icon, { name: 'plus', size: 14 }), t('files.toolbar.newFile')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: function () { startCreate('newFolder') },
          }, h(Icon, { name: 'folder', size: 14 }), t('files.toolbar.newFolder')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || uploading,
            onClick: pickUpload,
          }, uploading ? h(Spinner) : h(Icon, { name: 'upload', size: 14 }), uploading ? t('files.uploading') : t('files.toolbar.upload')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || !selectedEntry || selectedEntry.type === 'directory',
            onClick: function () { if (selectedEntry) triggerDownload(hostId, selectedEntry.path) },
          }, h(Icon, { name: 'download', size: 14 }), t('files.toolbar.download')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || !selectedEntry,
            onClick: function () { startCreate('rename') },
          }, h(Icon, { name: 'edit', size: 14 }), t('files.toolbar.rename')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-danger',
            disabled: busyNow || !selectedEntry,
            onClick: function () { if (deleteKey) confirm.arm(deleteKey) },
          }, h(Icon, { name: 'trash', size: 14 }), t('files.toolbar.delete')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: refreshListing,
          }, h(Icon, { name: 'refresh', size: 14 }), t('files.toolbar.refresh')),
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || !selectedEntry,
            onClick: copySelectedPath,
          }, h(Icon, { name: 'copy', size: 14 }), t('files.toolbar.copyPath')),
          deleteConfirm,
          h('span', { className: 'ssh-toolbar-hint' },
            selectedEntry ? t('files.selected', { name: selectedEntry.name }) : t('files.selectHint')))

        const headerCells = [
          h('th', { key: 'select', className: 'ssh-cell-select' }, h('span', { className: 'ssh-sr' }, t('files.colSelect'))),
          h('th', { key: 'name' }, t('files.colName')),
          h('th', { key: 'size', className: 'ssh-cell-size ssh-col-size' }, t('files.colSize')),
          h('th', { key: 'mtime', className: 'ssh-cell-mtime ssh-col-mtime' }, t('files.colMtime')),
          h('th', { key: 'mode', className: 'ssh-cell-mode ssh-col-mode' }, t('files.colMode')),
        ]

        let tableRows = []
        if (listing.loading && listing.entries.length === 0) {
          tableRows = [h('tr', { key: 'loading' },
            h('td', { colSpan: 5, className: 'ssh-table-empty' }, h(Spinner), ' ', t('files.loading')))]
        } else if (listing.entries.length === 0) {
          tableRows = [h('tr', { key: 'empty' },
            h('td', { colSpan: 5, className: 'ssh-table-empty' },
              h('p', { className: 'ssh-empty-title' }, t('files.emptyDirTitle')),
              h('p', { className: 'ssh-hint' }, t('files.emptyDirHint'))))]
        } else {
          tableRows = listing.entries.map(function (entry) {
            const isSelected = entry.path === selectedPath
            return h('tr', {
              key: entry.path,
              className: 'ssh-row' + (isSelected ? ' is-selected' : ''),
              onClick: function () { openEntry(entry) },
            },
              h('td', { className: 'ssh-cell-select' },
                h('button', {
                  type: 'button',
                  className: 'ssh-check',
                  role: 'checkbox',
                  'aria-checked': isSelected ? 'true' : 'false',
                  'aria-label': t('files.selectAria', { name: entry.name }),
                  onClick: function (event) {
                    event.stopPropagation()
                    toggleSelect(entry)
                  },
                }, isSelected ? h(Icon, { name: 'check', size: 12 }) : null)),
              h('td', { className: 'ssh-cell-name' },
                h('button', {
                  type: 'button',
                  className: 'ssh-name-btn',
                  title: entry.path,
                  'aria-label': entry.type === 'directory'
                    ? t('files.openFolderAria', { name: entry.name })
                    : t('files.openFileAria', { name: entry.name }),
                  onClick: function (event) {
                    event.stopPropagation()
                    openEntry(entry)
                  },
                },
                  h('span', { className: 'ssh-file-icon', 'data-kind': entry.type, 'aria-hidden': 'true' },
                    h(Icon, { name: entry.type === 'directory' ? 'folder' : 'file', size: 15 })),
                  h('span', { className: 'ssh-name-text' }, entry.name))),
              h('td', { className: 'ssh-cell-size ssh-col-size' },
                entry.type === 'directory' ? t('common.none') : formatBytes(t, entry.size)),
              h('td', { className: 'ssh-cell-mtime ssh-col-mtime' }, formatTimestamp(t, entry.mtime)),
              h('td', { className: 'ssh-cell-mode ssh-col-mode ssh-mono' }, formatMode(t, entry.mode)))
          })
        }

        explorerContent = h('div', { className: 'ssh-workspace' },
          h('div', { className: 'ssh-workspace-row' },
            h('nav', { className: 'ssh-crumbs', 'aria-label': t('files.pathLabel') }, crumbs),
            h('form', {
              className: 'ssh-path-form',
              onSubmit: function (event) {
                event.preventDefault()
                goToInput()
              },
            },
              h('input', {
                className: 'ssh-input ssh-mono ssh-path-input',
                value: pathInput,
                placeholder: t('files.pathPlaceholder'),
                'aria-label': t('files.pathLabel'),
                spellCheck: false,
                onChange: function (event) { setPathInput(event.target.value) },
              }),
              h('button', {
                type: 'submit',
                className: 'ssh-btn ssh-btn-sm',
                disabled: busyNow || !pathInput.trim(),
              }, t('files.go')),
              h('button', {
                type: 'button',
                className: 'ssh-btn ssh-btn-sm',
                disabled: busyNow || currentPath === '/',
                onClick: goUp,
              }, h(Icon, { name: 'arrowUp', size: 14 }), t('files.up')))),
          toolbar,
          createBar,
          h('div', { className: 'ssh-table-wrap' },
            h('table', { className: 'ssh-table' },
              h('thead', null, h('tr', null, headerCells)),
              h('tbody', null, tableRows))),
          listing.truncated
            ? h('p', { className: 'ssh-hint' },
              t('files.listTruncated', {
                shown: String(listing.entries.length),
                total: String(listing.total || listing.entries.length),
              }))
            : null,
          listing.error
            ? h('div', { className: 'ssh-banner ssh-banner-error', role: 'alert' },
              h('div', { className: 'ssh-banner-main' },
                h('strong', { className: 'ssh-banner-title' }, t('files.loadFailed')),
                h('p', { className: 'ssh-banner-text' }, actionErrorText(t, listing.error)),
                h('button', {
                  type: 'button',
                  className: 'ssh-btn ssh-btn-sm',
                  disabled: busyNow,
                  onClick: refreshListing,
                }, t('common.retry'))))
            : null,
          h('input', {
            ref: uploadInputRef,
            type: 'file',
            multiple: true,
            tabIndex: -1,
            'aria-hidden': 'true',
            style: { display: 'none' },
            onChange: handleUpload,
          }))
      }

      const explorerCard = h(Card, {
        title: t('files.explorerTitle'),
        subtitle: connected && listing.path ? t('files.entryCount', { count: String(listing.entries.length) }) : undefined,
      }, explorerContent)

      return h('div', { className: 'ssh-body' },
        sessionCard,
        explorerCard,
        h(FileEditorPane, {
          t: t,
          hostId: hostId,
          settings: settings,
          busy: busy,
          runAction: runAction,
          notify: notify,
          reportError: reportError,
          confirm: confirm,
          openRequest: openRequest,
          onDirtyChange: onEditorDirty,
        }))
    }

    // ---------------------------------------------------------------------------
    // Terminal tab: exec over the active session with in-memory run history.
    // ---------------------------------------------------------------------------
    function TerminalTab(props) {
      const { t, snapshot, activeHost, sessionStatus, settings, busy, runAction, notify, onConnect } = props
      const [command, setCommand] = useState('')
      const [runs, setRuns] = useState([])
      const mountedRef = useRef(true)
      const runSeqRef = useRef(0)
      const connected = sessionStatus === 'connected'
      const busyNow = busy !== null
      const running = busy === 'terminal-exec'
      const capabilities = snapshot && snapshot.capabilities ? snapshot.capabilities : {}
      const execReady = capabilities.exec !== false
      const activeCwd = snapshot && snapshot.active && typeof snapshot.active.cwd === 'string'
        ? snapshot.active.cwd
        : ''

      useEffect(function () {
        mountedRef.current = true
        return function () {
          mountedRef.current = false
        }
      }, [])

      async function runCommand() {
        const text = command.trim()
        if (!text) {
          notify('error', t('terminal.commandRequired'))
          return
        }
        if (!connected || busyNow || !execReady) return
        const payload = { hostId: activeHost ? activeHost.id : '', command: text }
        const timeoutMs = positiveNumber(settings ? settings.commandTimeoutMs : null)
        if (timeoutMs) payload.timeoutMs = Math.round(timeoutMs)
        const maxBytes = positiveNumber(settings ? settings.maxReadBytes : null)
        if (maxBytes) payload.maxBytes = Math.round(maxBytes)
        const result = await runAction('terminal-exec', 'exec', payload, { toast: false })
        if (!mountedRef.current || !result) return
        const value = result.value || {}
        runSeqRef.current += 1
        const run = {
          id: 'run-' + Date.now() + '-' + runSeqRef.current,
          command: text,
          stdout: typeof value.stdout === 'string' ? value.stdout : '',
          stderr: typeof value.stderr === 'string' ? value.stderr : '',
          code: value.code === undefined || value.code === null ? null : value.code,
          signal: value.signal ? String(value.signal) : '',
          durationMs: typeof value.durationMs === 'number' ? value.durationMs : null,
          truncated: !!value.truncated,
          cwd: typeof value.cwd === 'string' && value.cwd ? value.cwd : activeCwd,
        }
        setRuns(function (previous) {
          return [run].concat(previous).slice(0, MAX_TERMINAL_RUNS)
        })
        setCommand('')
      }

      function onComposerKeyDown(event) {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void runCommand()
        }
      }

      let content = null
      if (!activeHost) {
        content = h(EmptyState, {
          title: t('files.selectHost'),
          hint: t('files.noSessionHint'),
        })
      } else if (!execReady) {
        content = h('p', { className: 'ssh-note ssh-note-warn' }, t('terminal.execUnsupported'))
      } else if (!connected) {
        content = h(EmptyState, {
          title: t('terminal.noSessionTitle'),
          hint: t('terminal.noSessionHint'),
          action: h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            disabled: busyNow,
            onClick: function () { onConnect(activeHost.id) },
          }, t('header.connect')),
        })
      } else {
        const composer = h('form', {
          className: 'ssh-composer',
          onSubmit: function (event) {
            event.preventDefault()
            void runCommand()
          },
        },
          h('input', {
            className: 'ssh-input ssh-mono ssh-composer-input',
            value: command,
            placeholder: t('terminal.placeholder'),
            'aria-label': t('terminal.commandLabel'),
            spellCheck: false,
            autoComplete: 'off',
            onKeyDown: onComposerKeyDown,
            onChange: function (event) { setCommand(event.target.value) },
          }),
          h('button', {
            type: 'submit',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            disabled: busyNow || !command.trim(),
          }, running ? h(Spinner) : null, running ? t('terminal.running') : t('terminal.run')))

        const cwdLine = h('p', { className: 'ssh-hint' },
          t('terminal.cwd', { cwd: activeCwd || (activeHost.remoteRoot || t('common.none')) }))

        let history = null
        if (runs.length === 0) {
          history = h(EmptyState, { title: t('terminal.emptyTitle'), hint: t('terminal.emptyHint') })
        } else {
          history = h('div', { className: 'ssh-runs' }, runs.map(function (run) {
            const exitTone = run.code === 0 ? 'success' : run.code === null ? 'warn' : 'error'
            const exitLabel = run.code === null ? t('terminal.exitCodeMissing') : t('terminal.exitCode', { code: String(run.code) })
            const stdout = capOutputLines(run.stdout)
            const stderr = capOutputLines(run.stderr)
            const outputBlocks = []
            if (run.stdout) {
              outputBlocks.push(h('div', { key: 'stdout', className: 'ssh-output' },
                h('span', { className: 'ssh-output-label' }, t('terminal.stdout')),
                h('pre', { className: 'ssh-pre' }, stdout.text + (stdout.truncated ? '\n' + t('terminal.truncated') : ''))))
            }
            if (run.stderr) {
              outputBlocks.push(h('div', { key: 'stderr', className: 'ssh-output' },
                h('span', { className: 'ssh-output-label is-stderr' }, t('terminal.stderr')),
                h('pre', { className: 'ssh-pre is-stderr' }, stderr.text)))
            }
            if (outputBlocks.length === 0) {
              outputBlocks.push(h('p', { key: 'empty', className: 'ssh-hint' }, t('terminal.noOutput')))
            }
            return h('div', { key: run.id, className: 'ssh-run' },
              h('div', { className: 'ssh-run-head' },
                h('span', { className: 'ssh-run-command' }, run.command),
                h('span', { className: 'ssh-run-tags' },
                  h('span', { className: 'ssh-tag', 'data-tone': exitTone }, exitLabel),
                  run.signal ? h('span', { className: 'ssh-tag', 'data-tone': 'warn' }, t('terminal.signal', { signal: run.signal })) : null,
                  run.truncated ? h('span', { className: 'ssh-tag', 'data-tone': 'warn' }, t('terminal.truncated')) : null)),
              h('div', { className: 'ssh-run-meta' },
                run.durationMs !== null ? h('span', null, t('terminal.duration', { duration: formatDuration(t, run.durationMs) })) : null,
                run.cwd ? h('span', { className: 'ssh-mono' }, run.cwd) : null),
              outputBlocks)
          }))
        }

        content = h('div', { className: 'ssh-terminal' },
          composer,
          cwdLine,
          h('p', { className: 'ssh-hint' }, t('terminal.hint', { count: String(MAX_TERMINAL_RUNS) })),
          h('div', { className: 'ssh-meta-line' },
            h('span', { className: 'ssh-card-title' }, t('terminal.historyTitle')),
            runs.length > 0 ? h('span', { className: 'ssh-hint' }, t('terminal.runCount', { count: String(runs.length) })) : null),
          h('div', { className: 'ssh-form-actions' },
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: runs.length === 0,
              onClick: function () {
                setRuns([])
                notify('success', t('terminal.cleared'))
              },
            }, t('terminal.clearHistory'))),
          history)
      }

      return h(Card, {
        title: t('terminal.title'),
        subtitle: activeHost ? t('terminal.cwd', { cwd: activeCwd || (activeHost.remoteRoot || t('common.none')) }) : undefined,
        actions: [h(StatusChip, { key: 'chip', t: t, status: activeHost ? sessionStatus : 'closed' })],
      }, content)
    }

    // ---------------------------------------------------------------------------
    // Hosts tab: saved hosts with inline actions, import and create/edit form.
    // ---------------------------------------------------------------------------
    function emptyHostDraft() {
      return {
        label: '',
        host: '',
        port: '22',
        username: '',
        authType: 'password',
        password: '',
        privateKeyPath: '',
        passphrase: '',
        remoteRoot: '',
        tags: '',
        clearPassword: false,
        clearPassphrase: false,
      }
    }

    function hostToDraft(host) {
      if (!host) return emptyHostDraft()
      return {
        label: host.label || '',
        host: host.host || '',
        port: String(host.port || 22),
        username: host.username || '',
        authType: host.authType || 'password',
        password: '',
        privateKeyPath: host.privateKeyPath || '',
        passphrase: '',
        remoteRoot: host.remoteRoot || '',
        tags: Array.isArray(host.tags) ? host.tags.join(', ') : '',
        clearPassword: false,
        clearPassphrase: false,
      }
    }

    function HostsTab(props) {
      const {
        t, snapshot, hosts, sessions, activeHostId, defaultHostId, busy,
        runAction, notify, confirm, newHostNonce,
        onUse, onConnect, onDisconnect, onImport,
      } = props
      const [editingKey, setEditingKey] = useState(null)
      const [draft, setDraft] = useState(emptyHostDraft)
      const [errors, setErrors] = useState({})
      const [importPath, setImportPath] = useState('')
      const [importBusy, setImportBusy] = useState(false)
      const [testingId, setTestingId] = useState('')
      const [revealing, setRevealing] = useState('')
      const busyNow = busy !== null
      const sshConfig = snapshot && snapshot.sshConfig ? snapshot.sshConfig : null

      const sessionsByHost = useMemo(function () {
        const map = {}
        const list = Array.isArray(sessions) ? sessions : []
        for (let index = 0; index < list.length; index += 1) {
          const session = list[index]
          if (session && session.hostId) map[session.hostId] = session
        }
        return map
      }, [sessions])

      const editingHost = useMemo(function () {
        if (!editingKey || editingKey === 'new') return null
        for (let index = 0; index < hosts.length; index += 1) {
          if (hosts[index].id === editingKey) return hosts[index]
        }
        return null
      }, [hosts, editingKey])

      useEffect(function () {
        if (!newHostNonce) return
        setEditingKey('new')
        setDraft(emptyHostDraft())
        setErrors({})
      }, [newHostNonce])

      // Editing host deleted from another tab/session: close the form.
      useEffect(function () {
        if (!editingKey || editingKey === 'new') return
        let found = false
        for (let index = 0; index < hosts.length; index += 1) {
          if (hosts[index].id === editingKey) {
            found = true
            break
          }
        }
        if (!found) setEditingKey(null)
      }, [hosts, editingKey])

      function updateDraft(name, value) {
        setDraft(function (previous) {
          const next = Object.assign({}, previous)
          next[name] = value
          return next
        })
        setErrors(function (previous) {
          if (!previous[name]) return previous
          const next = Object.assign({}, previous)
          delete next[name]
          return next
        })
      }

      function startNew() {
        setEditingKey('new')
        setDraft(emptyHostDraft())
        setErrors({})
      }

      function startEdit(host) {
        if (!host) return
        setEditingKey(host.id)
        setDraft(hostToDraft(host))
        setErrors({})
      }

      function validateDraft() {
        const next = {}
        if (!draft.host.trim()) next.host = t('hosts.form.required', { field: t('hosts.form.host') })
        if (!draft.username.trim()) next.username = t('hosts.form.required', { field: t('hosts.form.username') })
        const port = Number(draft.port)
        if (!isFinite(port) || Math.floor(port) !== port || port < 1 || port > 65535) next.port = t('hosts.form.portInvalid')
        if (draft.authType === 'privateKey' && !draft.privateKeyPath.trim()) next.privateKeyPath = t('hosts.form.keyRequired')
        setErrors(next)
        return Object.keys(next).length === 0
      }

      function buildPayload() {
        const payload = {
          host: draft.host.trim(),
          port: Number(draft.port),
          username: draft.username.trim(),
          label: draft.label.trim() || draft.host.trim(),
          authType: draft.authType,
          remoteRoot: draft.remoteRoot.trim(),
          privateKeyPath: draft.privateKeyPath.trim(),
          tags: splitList(draft.tags),
        }
        if (editingKey && editingKey !== 'new') payload.id = editingKey
        if (draft.authType === 'password' && draft.password) payload.password = draft.password
        if (draft.authType === 'privateKey' && draft.passphrase) payload.passphrase = draft.passphrase
        if (editingKey && editingKey !== 'new' && draft.clearPassword) payload.clearPassword = true
        if (editingKey && editingKey !== 'new' && draft.clearPassphrase) payload.clearPassphrase = true
        return payload
      }

      async function saveHost() {
        if (busyNow || !validateDraft()) return
        const result = await runAction('host-save', 'host_save', buildPayload(), { toast: false })
        if (!result) return
        notify('success', result.message ? String(result.message) : t('hosts.savedToast'))
        setEditingKey(null)
        setErrors({})
      }

      async function testHost() {
        if (busyNow || !validateDraft()) return
        setTestingId(editingKey || 'new')
        const result = await runAction('host-test', 'host_test', buildPayload(), { toast: false })
        setTestingId('')
        if (!result) return
        const value = result.value || {}
        if (value.ok === false) {
          const serverError = value.error && value.error.message ? String(value.error.message) : t('error.unknown')
          notify('error', t('hosts.form.testFailed', { message: serverError }))
          return
        }
        const latency = typeof value.latencyMs === 'number' ? String(Math.round(value.latencyMs)) : t('common.unknown')
        if (value.fingerprint) notify('success', t('hosts.form.testOkFingerprint', { latency: latency, fingerprint: String(value.fingerprint) }))
        else notify('success', t('hosts.form.testOk', { latency: latency }))
      }

      async function revealSecret(field) {
        if (!editingHost || busyNow) return
        setRevealing(field)
        const result = await runAction('host-reveal', 'host_secret_reveal', { id: editingHost.id, field: field }, { toast: false })
        setRevealing('')
        if (!result) return
        const secret = result.value && typeof result.value.secret === 'string' ? result.value.secret : ''
        if (!secret) {
          notify('error', t('hosts.form.revealEmpty'))
          return
        }
        setDraft(function (previous) {
          const next = Object.assign({}, previous)
          if (field === 'password') next.password = secret
          else next.passphrase = secret
          return next
        })
      }

      async function useHost(host) {
        if (!host || busyNow) return
        await onUse(host.id)
      }

      async function deleteHost(host) {
        if (!host) return
        confirm.cancel()
        const result = await runAction('host-delete', 'host_delete', { id: host.id }, { toast: true })
        if (!result) return
        if (editingKey === host.id) setEditingKey(null)
      }

      async function setDefaultHost(host) {
        if (!host || busyNow) return
        const result = await runAction('host-default', 'settings_save', { defaultHostId: host.id }, { toast: false })
        if (!result) return
        notify('success', t('hosts.defaultSet'))
      }

      async function importHosts() {
        if (importBusy || busyNow) return
        setImportBusy(true)
        const value = await onImport(importPath.trim())
        setImportBusy(false)
        if (value) setImportPath('')
      }

      // ---- saved host rows ----------------------------------------------------
      let rows = null
      if (!Array.isArray(hosts) || hosts.length === 0) {
        rows = h(EmptyState, {
          title: t('hosts.emptyTitle'),
          hint: t('hosts.emptyHint'),
          action: [
            h('button', {
              key: 'new',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
              onClick: startNew,
            }, t('hosts.new')),
            h('button', {
              key: 'import',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow || importBusy,
              onClick: function () { void importHosts() },
            }, t('hosts.import')),
          ],
        })
      } else {
        rows = h('ul', { className: 'ssh-host-list' }, hosts.map(function (host) {
          const session = sessionsByHost[host.id]
          const status = session && session.status ? session.status : 'disconnected'
          const isCurrent = host.id === activeHostId
          const isDefault = host.id === defaultHostId
          const isConnected = status === 'connected'
          const isConnecting = status === 'connecting'
          const deleteKey = 'host-delete:' + host.id
          const actions = [
            h('button', {
              key: 'use',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow || isCurrent,
              onClick: function () { void useHost(host) },
            }, isCurrent ? t('hosts.current') : t('hosts.use')),
          ]
          if (isConnecting) {
            actions.push(h('button', { key: 'connecting', type: 'button', className: 'ssh-btn ssh-btn-sm', disabled: true },
              h(Spinner), t('header.connecting')))
          } else if (isConnected) {
            actions.push(h('button', {
              key: 'disconnect',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () { onDisconnect(host.id) },
            }, t('hosts.disconnect')))
          } else {
            actions.push(h('button', {
              key: 'connect',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () { onConnect(host.id) },
            }, t('hosts.connect')))
          }
          actions.push(h('button', {
            key: 'test',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || testingId === host.id,
            onClick: function () {
              setTestingId(host.id)
              void (async function () {
                const result = await runAction('host-test-row', 'host_test', { id: host.id }, { toast: false })
                setTestingId('')
                if (!result) return
                const value = result.value || {}
                if (value.ok === false) {
                  const serverError = value.error && value.error.message ? String(value.error.message) : t('error.unknown')
                  notify('error', t('hosts.form.testFailed', { message: serverError }))
                  return
                }
                const latency = typeof value.latencyMs === 'number' ? String(Math.round(value.latencyMs)) : t('common.unknown')
                if (value.fingerprint) notify('success', t('hosts.form.testOkFingerprint', { latency: latency, fingerprint: String(value.fingerprint) }))
                else notify('success', t('hosts.form.testOk', { latency: latency }))
              })()
            },
          }, testingId === host.id ? t('hosts.testing') : t('hosts.test')))
          actions.push(h('button', {
            key: 'edit',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: function () { startEdit(host) },
          }, t('hosts.edit')))
          if (!isDefault) {
            actions.push(h('button', {
              key: 'default',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () { void setDefaultHost(host) },
            }, t('hosts.setDefault')))
          }
          if (confirm.pending === deleteKey) {
            actions.push(h(InlineConfirm, {
              key: 'confirm',
              t: t,
              question: t('hosts.deleteQuestion', { label: host.label || host.host || host.id }),
              danger: true,
              busy: busyNow,
              onCancel: confirm.cancel,
              onConfirm: function () { void deleteHost(host) },
            }))
          } else {
            actions.push(h('button', {
              key: 'delete',
              type: 'button',
              className: 'ssh-btn ssh-btn-sm ssh-btn-danger',
              disabled: busyNow,
              onClick: function () { confirm.arm(deleteKey) },
            }, t('hosts.delete')))
          }
          const meta = [authTypeLabel(t, host.authType)]
          if (host.remoteRoot) meta.push(t('hosts.remoteRoot') + ' ' + host.remoteRoot)
          if (host.lastConnectedAt) meta.push(t('hosts.lastConnected', { time: formatTimestamp(t, host.lastConnectedAt) }))
          else meta.push(t('hosts.neverConnected'))
          return h('li', { key: host.id, className: 'ssh-host-row' },
            h('div', { className: 'ssh-host-main' },
              h('div', { className: 'ssh-host-title' },
                h('span', { className: 'ssh-dot', 'data-tone': sessionTone(status), 'aria-hidden': 'true' }),
                h('span', { className: 'ssh-host-label' }, host.label || host.host || host.id),
                h('span', { className: 'ssh-tag', 'data-tone': sessionTone(status) }, sessionLabel(t, status)),
                isCurrent ? h('span', { className: 'ssh-tag', 'data-tone': 'running' }, t('hosts.current')) : null,
                isDefault ? h('span', { className: 'ssh-tag', 'data-tone': 'idle' }, t('hosts.default')) : null),
              h('p', { className: 'ssh-host-line' }, hostConnectionLine(t, host)),
              h('p', { className: 'ssh-host-meta' }, meta.join(' · ')),
              host.fingerprint
                ? h('p', { className: 'ssh-hint ssh-mono' }, t('hosts.fingerprint') + ' ' + host.fingerprint)
                : null),
            h('div', { className: 'ssh-host-actions' }, actions))
        }))
      }

      const listCard = h(Card, {
        title: t('hosts.title'),
        subtitle: t('hosts.savedHint'),
        actions: [
          h('button', {
            key: 'new',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            onClick: startNew,
          }, h(Icon, { name: 'plus', size: 14 }), t('hosts.new')),
        ],
      }, rows)

      // ---- import card --------------------------------------------------------
      const importCard = h(Card, {
        title: t('hosts.importTitle'),
        subtitle: t('hosts.importHint'),
      },
        h('p', { className: 'ssh-hint' },
          sshConfig && sshConfig.exists && sshConfig.path
            ? t('hosts.sshConfigPath', { path: sshConfig.path })
            : t('hosts.sshConfigMissing')),
        h('div', { className: 'ssh-form-grid' },
          h(TextField, {
            id: 'ssh-server-import-path',
            label: t('hosts.importPathLabel'),
            value: importPath,
            onChange: setImportPath,
            placeholder: t('hosts.importPathPlaceholder'),
            mono: true,
          })),
        h('div', { className: 'ssh-form-actions' },
          h('button', {
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || importBusy,
            onClick: function () { void importHosts() },
          }, importBusy ? h(Spinner) : null, importBusy ? t('hosts.importing') : t('hosts.import'))))

      // ---- create/edit form ---------------------------------------------------
      let formCard = null
      if (editingKey) {
        const showPassword = draft.authType === 'password'
        const showKey = draft.authType === 'privateKey'
        const showAgent = draft.authType === 'agent'
        const hasStoredPassword = !!(editingHost && editingHost.hasPassword)
        const hasStoredPassphrase = !!(editingHost && editingHost.hasPassphrase)
        const fields = [
          h(TextField, {
            key: 'label',
            id: 'ssh-server-host-label',
            label: t('hosts.form.label'),
            value: draft.label,
            onChange: function (value) { updateDraft('label', value) },
            placeholder: t('hosts.form.labelPlaceholder'),
          }),
          h(TextField, {
            key: 'host',
            id: 'ssh-server-host-host',
            label: t('hosts.form.host'),
            value: draft.host,
            onChange: function (value) { updateDraft('host', value) },
            placeholder: t('hosts.form.hostPlaceholder'),
            error: errors.host,
            mono: true,
          }),
          h(TextField, {
            key: 'port',
            id: 'ssh-server-host-port',
            label: t('hosts.form.port'),
            value: draft.port,
            onChange: function (value) { updateDraft('port', value) },
            error: errors.port,
            type: 'number',
            inputMode: 'numeric',
            min: '1',
            step: '1',
          }),
          h(TextField, {
            key: 'username',
            id: 'ssh-server-host-username',
            label: t('hosts.form.username'),
            value: draft.username,
            onChange: function (value) { updateDraft('username', value) },
            placeholder: t('hosts.form.usernamePlaceholder'),
            error: errors.username,
            autoComplete: 'username',
          }),
          h(SelectField, {
            key: 'auth',
            id: 'ssh-server-host-auth',
            label: t('hosts.form.authType'),
            value: draft.authType,
            onChange: function (value) { updateDraft('authType', value) },
            options: AUTH_TYPES.map(function (type) {
              return { value: type, label: authTypeLabel(t, type) }
            }),
          }),
        ]
        if (showPassword) {
          fields.push(h(SecretField, {
            key: 'password',
            t: t,
            id: 'ssh-server-host-password',
            label: t('hosts.form.password'),
            value: draft.password,
            onChange: function (value) { updateDraft('password', value) },
            placeholder: hasStoredPassword ? t('hosts.form.passwordKeep') : '',
            autoComplete: 'current-password',
            onReveal: hasStoredPassword ? function () { void revealSecret('password') } : undefined,
            revealLabel: t('hosts.form.revealPassword'),
            revealing: revealing === 'password',
            hint: hasStoredPassword ? t('hosts.form.passwordKeep') : undefined,
          }))
        }
        if (showKey) {
          fields.push(h(TextField, {
            key: 'key',
            id: 'ssh-server-host-key',
            label: t('hosts.form.privateKeyPath'),
            value: draft.privateKeyPath,
            onChange: function (value) { updateDraft('privateKeyPath', value) },
            placeholder: t('hosts.form.privateKeyPlaceholder'),
            error: errors.privateKeyPath,
            hint: t('hosts.form.keyHint'),
            mono: true,
          }))
          fields.push(h(SecretField, {
            key: 'passphrase',
            t: t,
            id: 'ssh-server-host-passphrase',
            label: t('hosts.form.passphrase'),
            value: draft.passphrase,
            onChange: function (value) { updateDraft('passphrase', value) },
            placeholder: hasStoredPassphrase ? t('hosts.form.passphraseKeep') : '',
            onReveal: hasStoredPassphrase ? function () { void revealSecret('passphrase') } : undefined,
            revealLabel: t('hosts.form.revealPassphrase'),
            revealing: revealing === 'passphrase',
          }))
        }
        if (showAgent) {
          fields.push(h('p', { key: 'agent-hint', className: 'ssh-hint' }, t('hosts.form.agentHint')))
        }
        fields.push(h(TextField, {
          key: 'root',
          id: 'ssh-server-host-root',
          label: t('hosts.form.remoteRoot'),
          value: draft.remoteRoot,
          onChange: function (value) { updateDraft('remoteRoot', value) },
          placeholder: t('hosts.form.remoteRootPlaceholder'),
          hint: t('hosts.form.remoteRootHint'),
          mono: true,
        }))
        fields.push(h(TextField, {
          key: 'tags',
          id: 'ssh-server-host-tags',
          label: t('hosts.form.tags'),
          value: draft.tags,
          onChange: function (value) { updateDraft('tags', value) },
          placeholder: t('hosts.form.tagsPlaceholder'),
        }))
        if (hasStoredPassword) {
          fields.push(h(SwitchField, {
            key: 'clear-password',
            id: 'ssh-server-host-clear-password',
            label: t('hosts.form.passwordClear'),
            checked: !!draft.clearPassword,
            onChange: function (value) { updateDraft('clearPassword', value) },
          }))
        }
        if (hasStoredPassphrase) {
          fields.push(h(SwitchField, {
            key: 'clear-passphrase',
            id: 'ssh-server-host-clear-passphrase',
            label: t('hosts.form.passphraseClear'),
            checked: !!draft.clearPassphrase,
            onChange: function (value) { updateDraft('clearPassphrase', value) },
          }))
        }
        const formTitle = editingKey === 'new'
          ? t('hosts.form.titleNew')
          : t('hosts.form.titleEdit', { label: editingHost ? (editingHost.label || editingHost.host || editingHost.id) : editingKey })
        formCard = h(Card, { title: formTitle, subtitle: t('hosts.form.hint') },
          h('div', { className: 'ssh-form-grid' }, fields),
          h('div', { className: 'ssh-form-actions' },
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
              disabled: busyNow,
              onClick: function () { void saveHost() },
            }, t('hosts.form.save')),
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () { void testHost() },
            }, testingId ? h(Spinner) : null, testingId ? t('hosts.testing') : t('hosts.test')),
            h('button', {
              type: 'button',
              className: 'ssh-btn ssh-btn-sm',
              disabled: busyNow,
              onClick: function () {
                setEditingKey(null)
                setErrors({})
              },
            }, t('hosts.form.cancel'))))
      }

      return h('div', { className: 'ssh-body' }, listCard, importCard, formCard)
    }

    // ---------------------------------------------------------------------------
    // Settings tab: config file, plugin settings and SSH config import.
    // ---------------------------------------------------------------------------
    function msToSecondsText(ms) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return ''
      return String(Math.round(ms / 100) / 10)
    }

    function bytesToMiBText(bytes) {
      if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return ''
      return String(Math.round((bytes / 1048576) * 100) / 100)
    }

    function settingsToForm(settings) {
      const value = settings || {}
      return {
        hostVerification: value.hostVerification || 'accept-new',
        defaultHostId: value.defaultHostId || '',
        connectTimeout: msToSecondsText(typeof value.connectTimeoutMs === 'number' ? value.connectTimeoutMs : 15000),
        commandTimeout: msToSecondsText(typeof value.commandTimeoutMs === 'number' ? value.commandTimeoutMs : 60000),
        keepaliveInterval: msToSecondsText(typeof value.keepaliveIntervalMs === 'number' ? value.keepaliveIntervalMs : 10000),
        maxReadMiB: bytesToMiBText(typeof value.maxReadBytes === 'number' ? value.maxReadBytes : 1048576),
        maxListEntries: value.maxListEntries === undefined || value.maxListEntries === null ? '5000' : String(value.maxListEntries),
      }
    }

    function SettingsTab(props) {
      const { t, snapshot, hosts, busy, runAction, notify, copyPath, onImport } = props
      const settings = snapshot && snapshot.settings ? snapshot.settings : {}
      const config = snapshot && snapshot.config ? snapshot.config : {}
      const sshConfig = snapshot && snapshot.sshConfig ? snapshot.sshConfig : null
      const [form, setForm] = useState(function () { return settingsToForm(settings) })
      const [errors, setErrors] = useState({})
      const [sshImportBusy, setSshImportBusy] = useState(false)
      const busyNow = busy !== null
      const settingsSignature = useMemo(function () {
        try {
          return JSON.stringify(settings)
        } catch (cause) {
          return ''
        }
      }, [settings])

      // Polls and config_reload carry authoritative settings; mirror them into
      // the form whenever the Host side changes.
      useEffect(function () {
        setForm(settingsToForm(settings))
        setErrors({})
      }, [settingsSignature])

      function updateForm(name, value) {
        setForm(function (previous) {
          const next = Object.assign({}, previous)
          next[name] = value
          return next
        })
        setErrors(function (previous) {
          if (!previous[name]) return previous
          const next = Object.assign({}, previous)
          delete next[name]
          return next
        })
      }

      function validateForm() {
        const next = {}
        const numericFields = [
          ['connectTimeout', 'settings.connectTimeout'],
          ['commandTimeout', 'settings.commandTimeout'],
          ['keepaliveInterval', 'settings.keepaliveInterval'],
          ['maxReadMiB', 'settings.maxReadBytes'],
          ['maxListEntries', 'settings.maxListEntries'],
        ]
        for (let index = 0; index < numericFields.length; index += 1) {
          const field = numericFields[index][0]
          const label = t(numericFields[index][1])
          if (positiveNumber(form[field]) === null) next[field] = t('settings.invalidNumber', { field: label })
        }
        setErrors(next)
        return Object.keys(next).length === 0
      }

      async function saveSettings() {
        if (busyNow || !validateForm()) return
        const payload = {
          hostVerification: form.hostVerification,
          defaultHostId: form.defaultHostId,
          connectTimeoutMs: Math.round(positiveNumber(form.connectTimeout) * 1000),
          commandTimeoutMs: Math.round(positiveNumber(form.commandTimeout) * 1000),
          keepaliveIntervalMs: Math.round(positiveNumber(form.keepaliveInterval) * 1000),
          maxReadBytes: Math.round(positiveNumber(form.maxReadMiB) * 1048576),
          maxListEntries: Math.round(positiveNumber(form.maxListEntries)),
        }
        const result = await runAction('settings-save', 'settings_save', payload, { toast: false })
        if (!result) return
        notify('success', result.message ? String(result.message) : t('settings.saved'))
      }

      async function reloadConfig() {
        if (busyNow) return
        await runAction('config-reload', 'config_reload', {}, { toast: true })
      }

      async function openConfig() {
        if (busyNow) return
        await runAction('config-open', 'config_open', {}, { toast: true })
      }

      async function importSshConfig() {
        if (busyNow || sshImportBusy) return
        setSshImportBusy(true)
        await onImport('')
        setSshImportBusy(false)
      }

      const configFacts = [
        h('div', { key: 'path', className: 'ssh-fact' },
          h('p', { className: 'ssh-fact-label' }, t('settings.configPath')),
          h('p', { className: 'ssh-fact-value ssh-mono' }, config.path || t('common.none'))),
      ]
      if (config.fallbackPath) {
        configFacts.push(h('div', { key: 'fallback', className: 'ssh-fact' },
          h('p', { className: 'ssh-fact-label' }, t('settings.configFallback')),
          h('p', { className: 'ssh-fact-value ssh-mono' }, config.fallbackPath)))
      }
      const statusBits = []
      statusBits.push(config.writable === false ? t('settings.configReadOnly') : t('settings.configWritable'))
      statusBits.push(config.exists === false ? t('settings.configMissing') : t('settings.configExists'))
      if (config.reloadedAt) statusBits.push(t('settings.configReloadedAt', { time: formatTimestamp(t, config.reloadedAt) }))
      configFacts.push(h('div', { key: 'status', className: 'ssh-fact' },
        h('p', { className: 'ssh-fact-label' }, t('settings.configStatus')),
        h('p', { className: 'ssh-fact-value' }, statusBits.join(' · '))))

      const configCard = h(Card, {
        title: t('settings.configTitle'),
        actions: [
          h('button', {
            key: 'reload',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow,
            onClick: function () { void reloadConfig() },
          }, t('settings.reload')),
          h('button', {
            key: 'open',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || !config.path,
            onClick: function () { void openConfig() },
          }, t('settings.openPath')),
          h('button', {
            key: 'copy',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: !config.path,
            onClick: function () { void copyPath(config.path) },
          }, t('settings.copyPath')),
        ],
      },
        config.error
          ? h('div', { className: 'ssh-banner ssh-banner-error', role: 'alert' },
            h('div', { className: 'ssh-banner-main' },
              h('p', { className: 'ssh-banner-text' }, t('settings.configError', { message: String(config.error) }))))
          : null,
        config.fallbackPath && config.writable === false
          ? h('div', { className: 'ssh-banner ssh-banner-warn' },
            h('div', { className: 'ssh-banner-main' },
              h('p', { className: 'ssh-banner-text' }, t('settings.fallbackWarning'))))
          : null,
        h('div', { className: 'ssh-facts' }, configFacts))

      const verifyOptions = VERIFY_MODES.map(function (mode) {
        return { value: mode, label: t(VERIFY_LABEL_KEYS[mode]) }
      })
      const defaultHostOptions = [{ value: '', label: t('settings.defaultHostNone') }].concat(
        (Array.isArray(hosts) ? hosts : []).map(function (host) {
          return { value: host.id, label: host.label || host.host || host.id }
        }))
      const settingsCard = h(Card, {
        title: t('settings.pluginTitle'),
        subtitle: t('settings.hostVerificationHint'),
        actions: [
          h('button', {
            key: 'save',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm ssh-btn-primary',
            disabled: busyNow,
            onClick: function () { void saveSettings() },
          }, busy === 'settings-save' ? h(Spinner) : null, busy === 'settings-save' ? t('settings.saving') : t('settings.save')),
        ],
      },
        h('div', { className: 'ssh-form-grid' },
          h(SelectField, {
            id: 'ssh-server-verify',
            label: t('settings.hostVerification'),
            value: form.hostVerification,
            onChange: function (value) { updateForm('hostVerification', value) },
            options: verifyOptions,
          }),
          h(SelectField, {
            id: 'ssh-server-default-host',
            label: t('settings.defaultHost'),
            value: form.defaultHostId,
            onChange: function (value) { updateForm('defaultHostId', value) },
            options: defaultHostOptions,
          }),
          h(TextField, {
            id: 'ssh-server-connect-timeout',
            label: t('settings.connectTimeout'),
            value: form.connectTimeout,
            onChange: function (value) { updateForm('connectTimeout', value) },
            error: errors.connectTimeout,
            hint: t('settings.secondsUnit'),
            type: 'number',
            inputMode: 'decimal',
            min: '1',
            step: '1',
          }),
          h(TextField, {
            id: 'ssh-server-command-timeout',
            label: t('settings.commandTimeout'),
            value: form.commandTimeout,
            onChange: function (value) { updateForm('commandTimeout', value) },
            error: errors.commandTimeout,
            hint: t('settings.secondsUnit'),
            type: 'number',
            inputMode: 'decimal',
            min: '1',
            step: '1',
          }),
          h(TextField, {
            id: 'ssh-server-keepalive',
            label: t('settings.keepaliveInterval'),
            value: form.keepaliveInterval,
            onChange: function (value) { updateForm('keepaliveInterval', value) },
            error: errors.keepaliveInterval,
            hint: t('settings.secondsUnit'),
            type: 'number',
            inputMode: 'decimal',
            min: '1',
            step: '1',
          }),
          h(TextField, {
            id: 'ssh-server-max-read',
            label: t('settings.maxReadBytes'),
            value: form.maxReadMiB,
            onChange: function (value) { updateForm('maxReadMiB', value) },
            error: errors.maxReadMiB,
            hint: t('settings.mibUnit'),
            type: 'number',
            inputMode: 'decimal',
            min: '0.1',
            step: '0.5',
          }),
          h(TextField, {
            id: 'ssh-server-max-entries',
            label: t('settings.maxListEntries'),
            value: form.maxListEntries,
            onChange: function (value) { updateForm('maxListEntries', value) },
            error: errors.maxListEntries,
            hint: t('settings.entriesUnit'),
            type: 'number',
            inputMode: 'numeric',
            min: '1',
            step: '1',
          })))

      const sshCard = h(Card, {
        title: t('settings.sshTitle'),
        actions: [
          h('button', {
            key: 'import',
            type: 'button',
            className: 'ssh-btn ssh-btn-sm',
            disabled: busyNow || sshImportBusy,
            onClick: function () { void importSshConfig() },
          }, sshImportBusy ? h(Spinner) : null, sshImportBusy ? t('hosts.importing') : t('settings.sshImport')),
        ],
      },
        h('div', { className: 'ssh-facts' },
          h('div', { className: 'ssh-fact' },
            h('p', { className: 'ssh-fact-label' }, t('settings.sshPath')),
            h('p', { className: 'ssh-fact-value ssh-mono' },
              sshConfig && sshConfig.path ? sshConfig.path : t('common.none')))),
        sshConfig && sshConfig.exists === false
          ? h('p', { className: 'ssh-hint' }, t('settings.sshMissing'))
          : null)

      return h('div', { className: 'ssh-body' }, configCard, settingsCard, sshCard)
    }

    // ---------------------------------------------------------------------------
    // The main-column page: header, tabs, one tab body, and the action toast.
    // ---------------------------------------------------------------------------
    function SshPage(props) {
      const t = useT(props)
      const [tab, setTab] = useState('files')
      const [toast, setToast] = useState(null)
      const [busy, setBusy] = useState(null)
      const [newHostNonce, setNewHostNonce] = useState(0)
      const toastTimerRef = useRef(null)
      const busyRef = useRef(null)
      const aliveRef = useRef(false)
      const confirm = useConfirm()
      const snapshotState = useSnapshot()
      const applySnapshot = snapshotState.applySnapshot
      const markUnauthorized = snapshotState.markUnauthorized
      const loadSnapshot = snapshotState.load
      const setActiveHint = snapshotState.setActiveHint

      useEffect(function () {
        aliveRef.current = true
        return function () {
          aliveRef.current = false
          if (toastTimerRef.current !== null) {
            clearTimeout(toastTimerRef.current)
            toastTimerRef.current = null
          }
        }
      }, [])

      useEffect(function () {
        setActiveHint(busy !== null)
      }, [busy, setActiveHint])

      const editorDirtyRef = useRef(false)
      const handleEditorDirty = useCallback(function (dirty) {
        editorDirtyRef.current = !!dirty
      }, [])

      const notify = useCallback(function (tone, text) {
        setToast({ tone: tone, text: text })
        if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current)
        toastTimerRef.current = setTimeout(function () {
          toastTimerRef.current = null
          if (aliveRef.current) setToast(null)
        }, TOAST_CLEAR_MS)
      }, [])

      const dismissToast = useCallback(function () {
        if (toastTimerRef.current !== null) {
          clearTimeout(toastTimerRef.current)
          toastTimerRef.current = null
        }
        setToast(null)
      }, [])

      const reportError = useCallback(function (cause) {
        if (!cause || isAbortError(cause)) return
        if (cause.code === 'unauthorized') {
          markUnauthorized()
          return
        }
        notify('error', actionErrorText(t, cause))
      }, [markUnauthorized, notify, t])

      const runAction = useCallback(async function (key, action, payload, options) {
        const opts = options || {}
        if (busyRef.current !== null) return null
        busyRef.current = key
        setBusy(key)
        try {
          const result = await postAction(action, payload || {})
          if (result && result.state) applySnapshot(result.state)
          if (aliveRef.current && opts.toast !== false) {
            notify('success', result && result.message ? String(result.message) : t('toast.done'))
          }
          return result
        } catch (cause) {
          if (cause && cause.code === 'unauthorized') markUnauthorized()
          if (aliveRef.current && opts.toastError !== false) notify('error', actionErrorText(t, cause))
          if (typeof opts.onFailure === 'function') {
            try {
              opts.onFailure(cause)
            } catch (callbackError) {
              /* callback must not break the action runner */
            }
          }
          return null
        } finally {
          busyRef.current = null
          if (aliveRef.current) setBusy(null)
        }
      }, [applySnapshot, markUnauthorized, notify, t])

      const copyPath = useCallback(async function (text) {
        if (!text) return
        const copied = await copyText(String(text))
        if (!aliveRef.current) return
        if (copied) notify('success', t('common.copied'))
        else notify('error', t('common.copyFailed', { path: String(text) }))
      }, [notify, t])

      const importSshConfig = useCallback(async function (path) {
        const trimmed = typeof path === 'string' ? path.trim() : ''
        const payload = trimmed ? { path: trimmed } : {}
        const result = await runAction('import-ssh-config', 'host_import_ssh_config', payload, { toast: false })
        if (!result) return null
        const value = result.value || {}
        const imported = typeof value.imported === 'number' ? value.imported : 0
        const skipped = typeof value.skipped === 'number' ? value.skipped : 0
        notify('success', t('hosts.imported', { imported: String(imported), skipped: String(skipped) }))
        const failures = Array.isArray(value.failures) ? value.failures : []
        if (failures.length > 0) {
          notify('error', t('hosts.importFailures', { message: String(failures[0]) }))
        }
        return value
      }, [notify, runAction, t])

      const currentActiveHostId = useCallback(function () {
        const current = snapshotState.snapshot
        const active = current && current.active ? current.active : null
        return active && active.hostId ? String(active.hostId) : ''
      }, [snapshotState.snapshot])

      const handleUseHost = useCallback(async function (id) {
        if (!id) return
        // The Host resolves connect/use/disconnect from hostId; also send id so
        // the contract payload stays compatible either way.
        if (editorDirtyRef.current && String(id) !== currentActiveHostId()) {
          notify('error', t('editor.switchHostBlocked'))
          return
        }
        await runAction('use-host', 'use', { id: id, hostId: id }, { toast: false })
      }, [currentActiveHostId, notify, runAction, t])

      const handleConnect = useCallback(function (id) {
        if (!id) return
        if (editorDirtyRef.current && String(id) !== currentActiveHostId()) {
          notify('error', t('editor.switchHostBlocked'))
          return
        }
        void runAction('connect', 'connect', { id: id, hostId: id }, { toast: true })
      }, [currentActiveHostId, notify, runAction, t])

      const handleDisconnect = useCallback(function (id) {
        if (!id) return
        void runAction('disconnect', 'disconnect', { id: id, hostId: id }, { toast: true })
      }, [runAction])

      const handleNewHost = useCallback(function () {
        setTab('hosts')
        setNewHostNonce(function (value) { return value + 1 })
      }, [])

      const handleImportShortcut = useCallback(function () {
        void importSshConfig('')
      }, [importSshConfig])

      const handleOpenSettings = useCallback(function () {
        setTab('settings')
      }, [])

      const snapshot = snapshotState.snapshot
      const status = snapshotState.status
      const hosts = snapshot && Array.isArray(snapshot.hosts) ? snapshot.hosts : []
      const sessions = snapshot && Array.isArray(snapshot.sessions) ? snapshot.sessions : []
      const settings = snapshot && snapshot.settings ? snapshot.settings : {}
      const activeState = snapshot && snapshot.active ? snapshot.active : null
      let activeHostId = activeState && activeState.hostId ? activeState.hostId : ''
      if (!activeHostId && settings.defaultHostId) activeHostId = settings.defaultHostId
      if (!activeHostId && hosts.length > 0) activeHostId = hosts[0].id
      let activeHost = null
      for (let index = 0; index < hosts.length; index += 1) {
        if (hosts[index] && hosts[index].id === activeHostId) {
          activeHost = hosts[index]
          break
        }
      }
      let activeSession = null
      for (let index = 0; index < sessions.length; index += 1) {
        if (sessions[index] && sessions[index].hostId === activeHostId) {
          activeSession = sessions[index]
          break
        }
      }
      const sessionStatus = activeSession && activeSession.status ? activeSession.status : 'disconnected'
      const activeCwd = sessionStatus === 'connected'
        ? (activeState && activeState.hostId === activeHostId && typeof activeState.cwd === 'string' && activeState.cwd
          ? activeState.cwd
          : (activeSession && typeof activeSession.cwd === 'string' ? activeSession.cwd : ''))
        : ''

      function renderBody() {
        if (status === 'unauthorized') {
          return h('div', { className: 'ssh-body' },
            h(StateCard, {
              title: t('auth.lostTitle'),
              hint: t('auth.lostBody'),
              action: h('button', {
                type: 'button',
                className: 'ssh-btn',
                onClick: function () {
                  if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
                    window.location.reload()
                  }
                },
              }, t('auth.refreshPage')),
            }))
        }
        if (!snapshot) {
          if (status === 'error') {
            const readError = snapshotState.error
            return h('div', { className: 'ssh-body' },
              h(StateCard, {
                title: t('app.errorTitle'),
                hint: readError && readError.message ? String(readError.message) : t('error.unknown'),
                action: h('button', {
                  type: 'button',
                  className: 'ssh-btn',
                  onClick: function () { void loadSnapshot({ refresh: true }) },
                }, t('common.retry')),
              }))
          }
          return h('div', { className: 'ssh-body' }, h(StateCard, { loading: true, title: t('app.loading') }))
        }

        const stale = snapshotState.error
          ? h('div', { key: 'stale', className: 'ssh-banner ssh-banner-warn', role: 'status' },
            h('div', { className: 'ssh-banner-main' },
              h('strong', { className: 'ssh-banner-title' }, t('app.staleHint')),
              h('p', { className: 'ssh-banner-text' },
                snapshotState.error.message ? String(snapshotState.error.message) : t('error.unknown'))))
          : null

        function paneStyle(id) {
          return { display: tab === id ? 'contents' : 'none' }
        }

        return h('div', {
          className: 'ssh-body',
          role: 'tabpanel',
          id: 'ssh-server-tabpanel',
          'aria-labelledby': 'ssh-server-tab-' + tab,
        },
          stale,
          h('div', { key: 'files', style: paneStyle('files') },
            h(FilesTab, {
              t: t,
              snapshot: snapshot,
              hosts: hosts,
              activeHost: activeHost,
              activeSession: activeSession,
              sessionStatus: sessionStatus,
              activeCwd: activeCwd,
              settings: settings,
              busy: busy,
              runAction: runAction,
              notify: notify,
              reportError: reportError,
              copyPath: copyPath,
              confirm: confirm,
              onConnect: handleConnect,
              onDisconnect: handleDisconnect,
              onNewHost: handleNewHost,
              onImport: handleImportShortcut,
              onEditorDirty: handleEditorDirty,
            })),
          h('div', { key: 'terminal', style: paneStyle('terminal') },
            h(TerminalTab, {
              t: t,
              snapshot: snapshot,
              activeHost: activeHost,
              sessionStatus: sessionStatus,
              settings: settings,
              busy: busy,
              runAction: runAction,
              notify: notify,
              onConnect: handleConnect,
            })),
          h('div', { key: 'hosts', style: paneStyle('hosts') },
            h(HostsTab, {
              t: t,
              snapshot: snapshot,
              hosts: hosts,
              sessions: sessions,
              activeHostId: activeHostId,
              defaultHostId: settings.defaultHostId || '',
              busy: busy,
              runAction: runAction,
              notify: notify,
              reportError: reportError,
              confirm: confirm,
              newHostNonce: newHostNonce,
              onUse: handleUseHost,
              onConnect: handleConnect,
              onDisconnect: handleDisconnect,
              onImport: importSshConfig,
            })),
          h('div', { key: 'settings', style: paneStyle('settings') },
            h(SettingsTab, {
              t: t,
              snapshot: snapshot,
              hosts: hosts,
              busy: busy,
              runAction: runAction,
              notify: notify,
              copyPath: copyPath,
              onImport: importSshConfig,
            })))
      }

      return h('div', { className: 'ssh-page' },
        h(GlobalStyle),
        h('div', { className: 'ssh-inner' },
          h(PageHeader, {
            t: t,
            hosts: hosts,
            sessions: sessions,
            activeHost: activeHost,
            activeHostId: activeHostId,
            defaultHostId: settings.defaultHostId || '',
            sshConfig: snapshot && snapshot.sshConfig ? snapshot.sshConfig : null,
            sessionStatus: sessionStatus,
            busy: busy,
            refreshing: snapshotState.refreshing,
            onSelectHost: handleUseHost,
            onNewHost: handleNewHost,
            onImport: handleImportShortcut,
            onRefresh: function () { void loadSnapshot({ refresh: true }) },
            onGoSettings: handleOpenSettings,
            onConnect: handleConnect,
            onDisconnect: handleDisconnect,
          }),
          snapshot && status !== 'unauthorized'
            ? h(TabBar, { t: t, active: tab, onChange: setTab })
            : null,
          renderBody()),
        h(Toast, { t: t, toast: toast, onDismiss: dismissToast }))
    }

    // ---------------------------------------------------------------------------
    // Plugin registration: dictionaries + main panel + sidebar entry.
    // ---------------------------------------------------------------------------
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(function () {
          return ctx.locale.register(NS, { zh: ZH, en: EN })
        }, 'ssh-server: dictionaries')
        const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : localTranslate
        ctx.slots.inject('main', function () {
          return ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
          }, SshPage)
        })
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 40,
            locale: NS,
            label: function () {
              return t('sidebar.label')
            },
          }, SshIcon)
        })
      },
    }
  },
})

