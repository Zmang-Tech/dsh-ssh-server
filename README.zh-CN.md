# dsh-ssh-server

DeepSeek Harness（DSH）插件包：在左侧栏「SSH远程」面板中管理 SSH 远程主机，把保存的主机列表放在
插件安装目录内的一个配置文件里，在管理页中浏览、编辑和删除远程文件、执行远程命令，并为模型提供
`ssh_server` 工具，让 Agent 可以直接在对话中操作远程文件。

[![CI](https://github.com/Zmang-Tech/dsh-ssh-server/actions/workflows/ci.yml/badge.svg)](https://github.com/Zmang-Tech/dsh-ssh-server/actions/workflows/ci.yml)
[Apache-2.0](LICENSE) · [English](README.md) · [插件详情](docs/DETAIL.md) · [更新日志](CHANGELOG.md)

## 这是什么

`dsh-ssh-server` 是一个 DSH 插件包（bundle），不是独立应用。它给运行中的 DeepSeek Harness 增加两部分：

- **宿主端（Host）**（`index.js` + `lib/*.js`，ESM，Node ≥ 22）：通过 `ssh2` 持有 SSH 连接，注册
  `/api/ssh-server/*` 下的同源 fetch 路由，把主机保存在插件配置文件中，并定义 `ssh_server` Agent 工具。
- **浏览器端（Browser）**（`client.js`，单个经典浏览器脚本）：在左侧栏注册「SSH远程」图标及其打开的管理页，
  只使用 React Hooks 和宿主主题 token。

仅安装包还不够：需要在 DSH 中启用该 bundle 并刷新 Web GUI。之后点击左侧栏图标即可在主栏打开页面，页面有
四个视图标签：**文件**、**终端**、**主机**、**设置**。

## 功能一览

- **保存的主机集中在一个插件自有的配置文件里**：填写标签、地址、端口、用户和认证方式，保存在
  `<插件安装目录>/config/ssh-hosts.json`（version 1，原子写入，界面中的密钥始终以掩码显示）。见
  [配置文件](#配置文件)。
- **密码、私钥或 ssh-agent 三种认证方式**，**测试连接** 会返回延迟、服务器主机密钥指纹和 SSH banner。
- **连接 / 断开**：状态胶囊显示 `已连接`、`连接中`、`未连接`、`错误`，并显示当前 `user@host:port`。
- **远程工作目录**：输入远程路径后点 **确定**（由宿主端校验是否为目录），或用 **上级**、**刷新**；
  下方的文件浏览器列出该目录内容。
- **文件浏览器**：目录在前、文件在后，显示大小、修改时间和权限。点击目录进入，点击文件打开编辑标签页。
  工具栏包含 **新建文件**、**新建文件夹**、**上传**、**下载**、**重命名**、**删除**、**刷新** 和
  **复制路径**。
- **文件查看 / 编辑**：打开的文件以标签页组织，文本用 textarea 编辑并显示未保存状态，**保存** 或
  Ctrl/Cmd+S 写入。二进制文件可下载，常见图片（PNG/JPEG/GIF/WebP/BMP/ICO/AVIF）提供 base64 预览；
  超大文件会显示截断提示并以只读方式打开。
- **命令终端**：输入远程命令，通过 SSH `exec` 通道运行，显示 stdout、stderr、退出码和耗时，并保留
  当前页面最近若干次执行记录。
- **从 `~/.ssh/config` 导入**：主机下拉框底部入口和 **主机** 标签页会读取本机 SSH 配置，把其中的主机
  导入为已保存主机（已存在的主机会被跳过）。
- **主机标签页**：新建/编辑/删除已保存主机、测试连接、设为当前或默认主机、连接/断开、从 SSH 配置导入。
- **设置标签页**：显示配置文件路径及 **重新加载**、**打开路径**、**复制路径**，以及主机指纹校验方式、
  超时、最大读取大小、最大目录条目和默认主机。
- **Agent 工具 `ssh_server`**：28 个 action，覆盖主机、会话、远程文件、命令、传输、搜索和设置，即使
  管理页没有打开，模型也能操作远程机器；它与面板共享当前主机和工作目录。
- **密钥不会进入浏览器**，除非你在表单中通过眼睛图标显式查看某个字段；所有 SSH 流量都留在宿主端。

## 界面截图

以下截图均来自在 DSH Web GUI 中安装并启用后的插件页面。

**文件**——主机下拉框、远程会话卡片、目录浏览器和文件编辑器。

![文件标签页：主机下拉框、远程文件浏览器与编辑器](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/files.png)

**终端**——在当前 SSH 会话中执行远程命令。

![终端标签页](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/terminal.png)

**主机**——已保存主机的连接/测试/编辑操作、默认标记与 SSH 配置导入。

![主机标签页](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/hosts.png)

**设置**——配置文件路径与重新加载、主机指纹校验、超时与读取上限。

![设置标签页](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/settings.png)

## 安装到 DSH

### bundle 如何加载

包根目录就是 bundle 根目录：

- `cordis.patch.yml` 插入 `ssh-server` 宿主行；该行加载 `index.js`（它会 import `lib/*.js`），
  注册 `/api/ssh-server/*` 路由和 `ssh_server` 工具。
- `package.json` 中的 `dsh.client` 声明让 Web GUI 加载单个浏览器文件 `client.js`，由它注册左侧栏
  图标和管理页。
- `ssh2` 是唯一的运行时依赖，已写入 `package.json`；它是纯 JS 的 SSH/SFTP 客户端，可选的原生加速
  组件不是必需的。

### 从 npm 安装（推荐）

插件已发布为 **`dsh-ssh-server`**：<https://www.npmjs.com/package/dsh-ssh-server>。

1. 在 DSH 中打开 **插件 → 添加插件**。
2. 输入裸包名 `dsh-ssh-server`，选择默认 npm 官方源（或已配置的镜像源）安装；如 DSH 询问是否启用，
   确认启用。
3. 刷新 Web GUI。左侧栏出现「SSH远程」图标。

也可以先用 npm 安装，再添加包目录：

```bash
npm install dsh-ssh-server
```

然后在 **插件 → 添加插件** 中选择安装后的 `node_modules/dsh-ssh-server` 目录。Agent 会话中等价的调用为：

```text
plugin_manager install_bundle target = "dsh-ssh-server"
plugin_manager install_bundle target = "<node_modules/dsh-ssh-server 的绝对路径>"
```

### 从 Release ZIP 安装

1. 从 [GitHub Releases](https://github.com/Zmang-Tech/dsh-ssh-server/releases) 下载
   `dsh-ssh-server-v1.0.0.zip`。
2. 解压。压缩包内只有一个顶层目录 `dsh-ssh-server/`，包含 `index.js`、`lib/`、`client.js`、
   `cordis.patch.yml`、`locale/`、`docs/`、`icon.svg`、`README.md`、`README.zh-CN.md`、
   `CHANGELOG.md`、`LICENSE`，以及保留了 `dependencies` 的 `package.json`。
3. 在 DSH 中打开 **插件 → 添加插件**，选择解压出的 `dsh-ssh-server/` 目录（或用
   `plugin_manager install_bundle` 指向其绝对路径），启用 bundle 后刷新页面。

`ssh2` 会作为 bundle 依赖从 npm 获取。如果以目录形式添加解压包后插件提示无法加载 `ssh2`，在解压出的
`dsh-ssh-server/` 目录中执行一次 `npm install` 补齐依赖。

### 安装之后

如果 DSH 询问是否启用 `dsh-ssh-server`，请启用，然后重新加载 Web GUI。左侧栏入口在中文界面显示为
「SSH远程」，在英文界面显示为 "SSH remote"，点击后在主栏打开管理页。如果没有出现入口，请确认 bundle
行已启用并再刷新一次（刚用 npm 安装的包可能需要重启 DSH）。

## 首次使用

1. 点击左侧栏的「SSH远程」图标。页面默认打开 **文件** 标签页，可通过顶部标签栏在 **文件**、**终端**、
   **主机**、**设置** 之间切换。
2. 打开 **主机** 标签页并点 **新建主机**：填写显示名称、主机地址、端口、用户名、认证方式（密码 / 私钥 /
   ssh-agent）、对应的密码或私钥路径，以及可选的远程根目录（留空表示使用 SSH 用户的家目录）和可选标签。
   **测试连接** 可在保存前验证连接，**保存主机** 写入主机。
3. 在页面顶部的主机下拉框中选择该主机。选中已保存主机会将其设为当前主机，点 **连接** 建立会话
   （主机列表中也提供 **连接**）。页头显示状态胶囊和当前 `user@host:port`。
4. 在 **文件** 标签页的工作目录栏输入远程目录并按 **确定**，文件浏览器会列出该目录。**上级** 返回父目录，
   **刷新** 重新读取当前目录。
5. 浏览资源：点击目录进入，点击文件在编辑标签页中打开。修改后点 **保存**（或 Ctrl/Cmd+S）。
   浏览器工具栏可以新建文件/文件夹、上传、下载、重命名、删除和复制路径。
6. 打开 **终端** 标签页，输入命令并按 **运行**。界面显示输出、stderr、退出码和耗时；命令在当前远程
   工作目录中执行。
7. 如需导入已有连接，在主机下拉框底部选择 **从 ~/.ssh/config 导入**，或在 **主机** 标签页使用导入对话框；
   导入的主机会像手动添加的主机一样保存。
8. 在 **设置** 标签页查看配置文件路径（**重新加载**、**打开路径**、**复制路径**），并配置主机指纹校验、
   超时、读取/列表限制和默认主机。

## 配置文件

远程连接保存在 **插件安装目录内的一个 JSON 文件**中：

```text
<插件安装目录>/config/ssh-hosts.json
```

`<插件安装目录>`（代码中称 `packageDir`）是安装后 `index.js` 所在目录，由 `import.meta.url` 解析。
常见位置：

- Windows：`<DSH profile>\node_modules\dsh-ssh-server\config\ssh-hosts.json`
- Linux / macOS：`<DSH profile>/node_modules/dsh-ssh-server/config/ssh-hosts.json`

`config/` 目录在首次保存时惰性创建（平台支持时为模式 `0700`），文件使用严格权限（POSIX 模式 `0600`）。
文件采用原子写入：先写 `<file>.tmp-<pid>-<时间戳>` 并关闭，chmod 为 `0600` 后再 rename 覆盖目标文件，
因此崩溃不会留下半个 JSON 文件。在 Windows 沙箱中若 rename 跨越设备边界（`EXDEV`），存储层会退化为复制。

### Schema（version 1）

```json
{
  "version": 1,
  "updatedAt": "2026-12-08T06:20:00.000Z",
  "settings": {
    "defaultHostId": "h_172_17_1_174",
    "connectTimeoutMs": 15000,
    "keepaliveIntervalMs": 10000,
    "commandTimeoutMs": 60000,
    "maxReadBytes": 1048576,
    "maxListEntries": 5000,
    "hostVerification": "accept-new"
  },
  "hosts": [
    {
      "id": "h_172_17_1_174",
      "label": "main",
      "host": "172.17.1.174",
      "port": 22,
      "username": "root",
      "authType": "password",
      "password": "",
      "privateKeyPath": "",
      "passphrase": "",
      "remoteRoot": "/root",
      "lastDirectory": "/root/app",
      "lastConnectedAt": "2026-12-08T06:20:00.000Z",
      "fingerprint": "SHA256:...",
      "tags": [],
      "createdAt": "2026-12-08T06:20:00.000Z",
      "updatedAt": "2026-12-08T06:20:00.000Z"
    }
  ]
}
```

### 存储行为

- **`version`** 为 `1`。加载时会对缺失或未知字段做规范化；最多保留 **200 个主机**。
- **`settings.defaultHostId`** 是没有活动主机时使用的主机（首个保存的主机会自动成为默认主机；默认主机被
  删除时会重新指向）。超时单位为毫秒；`maxReadBytes` 限制单次远程读取（默认 1 MiB），
  `maxListEntries` 限制单次目录列表条数（默认 5000）。`hostVerification` 选择主机密钥校验策略：
  `accept-new`（默认）、`strict` 或 `off`，见 [安全](#安全)。
- **`hosts[].id`** 是由连接元组派生的稳定 slug：`h_` + 小写地址（连续非字母数字字符变为 `_`），端口不是
  22 时加 `_<port>`，用户名不是 `root` 时加 `_<username>`；冲突时追加数字后缀。`host_save` 不带 `id`
  时创建主机，带 `id` 时更新该主机。
- **`authType`** 为 `password`、`privateKey` 或 `agent`。`privateKeyPath` 是宿主机器上的私钥路径
  （支持 `~` 展开）；ssh-agent 认证使用宿主环境中的 agent。
- **`remoteRoot`** 是该主机的初始远程目录；为空时会话从 SSH 用户的家目录开始。`lastDirectory` 记录上次
  进入的目录并在下次连接时优先使用；`lastConnectedAt` 和 `fingerprint` 在连接成功时记录。
- **`tags`** 是可选的字符串数组（最多 20 项），随主机关联保存并出现在公开视图中。
- **`password` / `passphrase`** 只在保存请求包含它们时写入；除非请求带
  `clearPassword: true` / `clearPassphrase: true`，保存不会清除已存密钥。浏览器常规快照只包含
  `hasPassword`、`hasPassphrase`、`hasKey` 和 `fingerprint`。

### 手工编辑与重新加载

插件加载期间可以手工编辑该文件。请保持 JSON 合法、`version` 为 `1`，然后在 **设置** 标签页点
**重新加载**（宿主 action `config_reload`），让宿主端重新读取文件。配置卡片还会显示生效路径、回退路径
（启用回退时）、可写性、是否存在和最近读取时间，并提供 **复制路径** 与 **打开路径**；**打开路径** 只是
向宿主端查询并显示路径，方便你用本地编辑器打开（本版本不会启动外部编辑器）。损坏的文件**不会被覆盖**：
存储层会把原始错误记录在 `state.config.error` 中，并在再次保存前以空主机列表运行；首次成功覆盖前会把
无法解析的文件备份为 `<file>.corrupt-<时间戳>.json`。

### 覆盖路径与只读回退

- 宿主端插件 `Config` 的 `configPath` 字段可以覆盖文件位置（高级用法，面向受管安装）。
- 如果插件目录不可写（只读安装、权限不足），插件会回退到
  `$DSH_HOME/ssh-server/ssh-hosts.json`（`$DSH_HOME` 是 DSH 主目录，通常是 `~/.dsh`）。状态中会报告
  生效路径 `path`、原始主路径 `primaryPath`、`fallbackPath`、`writable`、`exists` 和 `error`，界面显示
  警告横幅。文档规定的主路径仍是插件目录内的文件，回退只是避免插件不可用。
- 文件属于每次安装而不是某个仓库：DSH 插件以宿主用户权限运行，请用操作系统权限保护该文件，且不要提交到
  版本库。

> **警告：** 只有在你选择记住密码/口令时，它们才会以**明文**保存在该文件中（密钥输入框留空则不会写入
> 文件）。在支持 POSIX 权限的平台上文件以模式 `0600` 创建，但这在不支持 POSIX 权限的平台或文件系统上
> 没有保护作用。优先使用私钥或 ssh-agent 认证，并把配置文件视为敏感数据。

## Agent 工具

宿主端注册一个面向模型的工具 **`ssh_server`**。它与面板使用同一套配置存储、会话管理器和远程文件系统，
因此当前主机和远程工作目录在面板与工具之间双向共享。先执行 `action=status` 查看已配置主机和当前工作区。
参数名为 snake_case；`host` 接受已保存主机的 id、标签或主机名，缺省时依次使用当前主机、默认主机、第一个
已保存主机。需要会话的 action 会按需自动连接。工具不会抛异常：返回 JSON 对象，例如
`{ "ok": true, "action": "read_file", ... }` 或
`{ "ok": false, "action": "...", "error": { "code": "...", "message": "..." } }`，并以 JSON 文本
呈现给模型。它不会返回已保存的密码或口令。确切的 JSON schema 定义在 `lib/tools.js`。

`host_save` 可以为自动化提供凭据，但通常应在面板中录入。工具的读取默认上限 256 KiB、最大 4 MiB，`ls`
最多返回 500 个精简条目，因此大文件应使用 `offset` 分页或 `download`。

| Action | 作用 | 主要参数 |
|---|---|---|
| `status` | 配置信息、主机数量、会话和当前工作区。 | — |
| `list_hosts` | 已保存主机的公开视图（不含密钥）及其连接状态。 | — |
| `host_save` | 创建或更新已保存主机。 | `id?`、`label?`、`hostname`、`port?`、`username?`、`auth_type?`、`password?`、`private_key_path?`、`passphrase?`、`remote_root?`、`clear_password?`、`clear_passphrase?` |
| `host_delete` | 删除已保存主机并断开连接。 | `id`（或 `host` 引用） |
| `import_ssh_config` | 从 SSH 配置文件导入主机。 | `path?`（默认 `~/.ssh/config`） |
| `connect` / `disconnect` | 打开或关闭 SSH 会话；connect 还会把该主机设为当前主机。 | `host?` |
| `use` | 设置活动主机和可选工作目录。 | `host?`、`cwd?` |
| `cd` / `pwd` | 切换 / 读取远程工作目录。 | `path`（cd）、`host?` |
| `ls` / `stat` | 列出目录 / 查看单个路径元数据。 | `path?`、`host?` |
| `read_file` | 读取文件的文本或 base64 窗口。 | `path`、`encoding?`（`utf8`/`base64`）、`max_bytes?`、`offset?` |
| `write_file`、`append_file` | 写入或追加内容（UTF-8 或 base64）。 | `path`、`content`、`encoding?`、`create_parents?` |
| `edit_file` | 替换文本，并校验匹配次数。 | `path`、`old_text`、`new_text`、`replace_all?`、`expected_count?` |
| `create_file` / `mkdir` | 创建文件 / 目录。 | `path`、`content?`（文件）、`create_parents?`、`recursive?`（目录） |
| `delete` | 删除文件或目录。 | `path`、`recursive?` |
| `move` / `copy` | 在远程侧重命名/移动或复制。 | `from`、`to`、`overwrite?`、`create_parents?`（copy） |
| `chmod` | 修改路径的 POSIX 权限。 | `path`、`mode`（例如 `755`） |
| `exec` | 在会话工作目录中执行非交互命令。 | `command`、`cwd?`、`timeout_ms?`、`max_bytes?` |
| `upload` / `download` | 在 DSH 宿主文件系统与远程之间传输文件。 | `local_path`、`remote_path` |
| `search` | 在远程路径下按文件名或文件内容搜索。 | `path?`、`pattern`、`kind?`（默认 `name` / `content`）、`nocase?`（默认 true）、`max_results?`（默认 200） |
| `settings_save` | 保存插件设置的补丁。 | `settings` 对象 |
| `config_reload` | 手工编辑配置文件后重新读取。 | — |

对话中的示例提示词：

```text
连上 main 主机，把 /root/app/config.yml 里的 debug 改成 true
```

Agent 可以只用该工具完成：例如先 `status` 或 `connect`，再 `read_file` + `edit_file`（或直接 `exec`），
需要时会自动建立会话。

## 安全

- **密钥留在宿主端。** 浏览器快照永远不会包含 `password` 或 `passphrase`；主机公开视图只带
  `hasPassword`、`hasPassphrase`、`hasKey` 和 `fingerprint`。只有用户在主机表单中点击眼睛图标
  （`host_secret_reveal` 单字段）时才会返回保存的明文，且界面不得缓存它。Agent 工具不会返回已保存密钥。
- **所有 SSH 流量均在宿主端。** 浏览器只通过同源 `/api/ssh-server/*` fetch 路由访问宿主端，认证依赖
  已有的 DSH 会话 cookie；插件不会看到或返回 token。SSH 字节、密钥和 agent socket 都不经过浏览器。
- **连接时校验主机密钥**，由 `hostVerification` 设置决定：`accept-new` 首次接受未知密钥并固定指纹
  （之后拒绝指纹变化），`strict` 只接受已记录指纹的主机并拒绝未知主机，`off` 跳过校验。连接成功时会记录
  指纹，**测试连接** 也会显示服务器当前指纹。
- **配置文件为明文。** 选择记住的密码/口令会保存在插件配置文件中；优先使用私钥或 agent 认证，确保安装
  目录只有你可写，并且不要把 `config/` 提交或分享出去。
- **远程命令以 SSH 用户权限运行。** 命令通过 SSH `exec` 通道在真实远程机器上执行：没有远程沙箱，也
  没有除你（或 Agent）发送的命令之外的额外确认步骤。文件编辑和删除都是真实生效的。

## 限制

- **不支持端口转发**：没有本地/远程/动态转发，也没有 SOCKS 代理；插件只管理 SSH 会话、SFTP 和
  一次性命令。
- **没有交互式 PTY shell**：命令通过 `exec` 通道运行，因此交互式程序以及依赖终端的操作（REPL、
  全屏编辑器、需要交互输入的 `sudo`）不受支持。SSH 服务器必须提供 `exec` 服务。
- **服务器必须支持 SFTP**，文件浏览器、编辑器、上传、下载和远程文件类 action 才能使用；即使命令可用，
  没有 SFTP 子系统时这些功能不可用。
- **远程路径是 POSIX 路径**，会规范化 `.`/`..` 并拒绝 NUL。
- **读取有上限**：`maxReadBytes`（默认 1 MiB，最大 64 MiB）限制单次读取，`maxListEntries` 限制目录
  列表；超过上限的文件会报告截断，需要改用下载 action。
- **主机密钥信任**：`accept-new` 采用首次信任（TOFU），对重要主机请与服务器管理员核对指纹；
  `strict` 需要已有指纹记录。
- **记住的密钥在配置文件中是明文**；回退路径同样如此。
- **本版本的「打开路径」只报告配置文件路径**，不会启动外部编辑器。

## 开发

要求：Node.js ≥ 22 和 npm。`ssh2` 是唯一的运行时依赖。

```bash
npm install
npm test                                           # node scripts/run-tests.mjs
node --check index.js && node --check client.js    # 语法检查
```

GitHub Actions 在 push 和 pull request 时运行同样的检查；推送 `v*` 标签会构建发布包并创建 GitHub Release。
配置了 `NPM_TOKEN` 仓库 secret 时，发布工作流还会把包发布到 npm。

仓库：<https://github.com/Zmang-Tech/dsh-ssh-server>

## 目录结构

| 路径 | 作用 |
|---|---|
| `index.js` | 宿主端入口：bundle 导出、`apply(ctx, config)`、路由与工具注册 |
| `lib/config-store.js` | version 1 主机存储：加载/落盘、主机、设置、密钥 |
| `lib/ssh-manager.js` | `ssh2` 连接、会话、`exec`、串行化的 SFTP |
| `lib/remote-fs.js` | 路由与工具共用的远程文件系统操作 |
| `lib/routes.js` | `/api/ssh-server/*` fetch 路由处理 |
| `lib/tools.js` | `ssh_server` Agent 工具定义 |
| `lib/paths.js`、`lib/util.js`、`lib/ssh-config.js` | 远程路径工具、错误与通用工具、`~/.ssh/config` 解析 |
| `client.js` | 浏览器端：左侧栏图标、管理页、中英文词典 |
| `cordis.patch.yml` | 插入 `ssh-server` 宿主行的 bundle patch |
| `locale/*.json`、`icon.svg`、`docs/DETAIL.md` | 插件管理器元数据、图标与详情页 |
| `tests/` | CI 使用的 Node test runner 测试 |

## 许可证

[Apache License 2.0](LICENSE)。
