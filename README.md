# dsh-ssh-server

DeepSeek Harness (DSH) bundle that manages SSH remote hosts from a sidebar panel (`SSH远程`,
"SSH remote"): the saved-host list lives in one config file inside the plugin installation
directory, the management page browses, edits and deletes remote files and runs remote commands, and
the model gets an `ssh_server` tool so it can operate remote files directly in chat.

[![CI](https://github.com/Zmang-Tech/dsh-ssh-server/actions/workflows/ci.yml/badge.svg)](https://github.com/Zmang-Tech/dsh-ssh-server/actions/workflows/ci.yml)
[Apache-2.0](LICENSE) · [中文说明](README.zh-CN.md) · [Plugin details](docs/DETAIL.md) · [Changelog](CHANGELOG.md)

## What it is

`dsh-ssh-server` is a DSH bundle, not a standalone application. It adds two halves to a running
DeepSeek Harness installation:

- **Host half** (`index.js` + `lib/*.js`, ESM, Node ≥ 22): owns the SSH connections through `ssh2`,
  registers the same-origin fetch routes under `/api/ssh-server/`, stores hosts in a plugin config
  file, and defines the `ssh_server` agent tool.
- **Browser half** (`client.js`, one classic browser script): registers the `SSH远程` icon in the
  left sidebar and the management page it opens, using only React hooks and Host theme tokens.

Installing the package is not enough by itself: enable the bundle in DSH and refresh the Web GUI.
The sidebar icon then opens the page in the main column, with four view tabs — **文件** (Files),
**终端** (Terminal), **主机** (Hosts) and **设置** (Settings).

## What you get

- **Saved hosts in one plugin-owned config file** — add hosts with a label, address, port, user and
  authentication, and they are kept in `<plugin install dir>/config/ssh-hosts.json` (version 1,
  atomic writes, secrets masked in the UI). See [Configuration file](#configuration-file).
- **Password, private key or ssh-agent authentication**, with a **测试连接** that reports latency,
  the server's host-key fingerprint and its SSH banner.
- **Connect / disconnect** a saved host and see a status pill (`已连接`, `连接中`, `未连接`, `错误`)
  plus the active `user@host:port`.
- **Remote working directory** — type a remote path and press **确定** (the Host validates it as a
  directory) or use **上级** / **刷新**; the file explorer lists that directory.
- **File explorer** — directories first, then files, with size, mtime and mode. Click a directory to
  enter it; click a file to open an editor tab. The toolbar covers **新建文件**, **新建文件夹**,
  **上传**, **下载**, **重命名**, **删除**, **刷新** and **复制路径**.
- **File viewer / editor** — tabs for open files, textarea editing with a dirty state, **保存** and
  Ctrl/Cmd+S. Binary files can be downloaded and common images (PNG/JPEG/GIF/WebP/BMP/ICO/AVIF) get
  a base64 preview. Oversized files show a truncation notice and open read-only.
- **Terminal card** — type a remote command and run it through the SSH `exec` channel; stdout,
  stderr, exit code and duration are shown, and the last runs are kept in memory for this page.
- **Import from `~/.ssh/config`** — the host dropdown footer and the **主机** tab read the local SSH
  config and import its entries as saved hosts (existing hosts are skipped).
- **Hosts tab** — create/edit/delete saved hosts, test a connection, set the current or default
  host, connect/disconnect, and import from SSH config.
- **Settings tab** — the config file path with **重新加载**, **打开路径** and **复制路径**, host-key
  verification mode, timeouts, maximum read size and maximum list entries.
- **Agent tool `ssh_server`** — 28 actions for hosts, sessions, remote files, commands, transfers,
  search and settings, so the model can work on the remote machine without the page being open. It
  shares the panel's active host and working directory.
- **Secrets never reach the browser** unless you explicitly reveal one field with the eye toggle, and
  all SSH traffic stays on the Host.

## Screenshots

All screenshots are taken from the installed bundle in the DSH Web GUI.

**Files** — saved-host dropdown, the remote session card, the directory browser and the file editor.

![Files tab: host dropdown, remote file browser and editor](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/files.png)

**Terminal** — run commands on the remote host through the current SSH session.

![Terminal tab](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/terminal.png)

**Hosts** — saved hosts with connect/test/edit actions, the default marker and SSH-config import.

![Hosts tab](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/hosts.png)

**Settings** — config file path and reload, host-key verification, timeouts and read limits.

![Settings tab](https://raw.githubusercontent.com/Zmang-Tech/dsh-ssh-server/dev/images/settings.png)

## Install into DSH

### How the bundle loads

The package root is the bundle root:

- `cordis.patch.yml` inserts the `ssh-server` Host row; that row loads `index.js` (which imports
  `lib/*.js`), registering the `/api/ssh-server/*` routes and the `ssh_server` tool.
- `package.json`'s `dsh.client` declaration makes the Web GUI load the single browser file
  `client.js`, which registers the sidebar icon and the management page.
- `ssh2` is the only runtime dependency and is listed in `package.json`; it is a pure-JS SSH/SFTP
  client whose optional native helpers are not required.

### From npm (recommended)

The package is published as **`dsh-ssh-server`**:
<https://www.npmjs.com/package/dsh-ssh-server>.

1. Open **Plugins → Add plugin** in DSH.
2. Enter the bare package name `dsh-ssh-server` and install from the default npm registry (or a
   configured mirror), then enable the bundle when DSH asks.
3. Refresh the Web GUI. The `SSH远程` icon appears in the left sidebar.

You can also install it with npm first and add the package directory:

```bash
npm install dsh-ssh-server
```

Then use **Plugins → Add plugin** and select the installed
`node_modules/dsh-ssh-server` directory. From an agent session the equivalent calls are:

```text
plugin_manager install_bundle target = "dsh-ssh-server"
plugin_manager install_bundle target = "<absolute path to node_modules/dsh-ssh-server>"
```

### From the release zip

1. Download `dsh-ssh-server-v1.0.0.zip` from
   [GitHub Releases](https://github.com/Zmang-Tech/dsh-ssh-server/releases).
2. Extract it. The archive contains one top folder, `dsh-ssh-server/`, with `index.js`, `lib/`,
   `client.js`, `cordis.patch.yml`, `locale/`, `docs/`, `icon.svg`, `README.md`, `README.zh-CN.md`,
   `CHANGELOG.md`, `LICENSE` and a `package.json` whose `dependencies` are preserved.
3. In DSH open **Plugins → Add plugin** and select the extracted `dsh-ssh-server/` folder (or call
   `plugin_manager install_bundle` with its absolute path), then enable the bundle and refresh.

`ssh2` is fetched from npm as the bundle dependency. If you add the extracted folder by path and
the plugin reports that `ssh2` cannot be loaded, run `npm install` once inside the extracted
`dsh-ssh-server/` folder so the dependency is present.

### After installation

Enable the `dsh-ssh-server` bundle if DSH asked, then reload the Web GUI. The sidebar entry is
labelled `SSH远程` in Chinese and "SSH remote" in English; it opens the management page in the main
column. If the entry does not appear, confirm the bundle row is active and refresh once more
(restart DSH if the package was just installed from npm).

## First run

1. Click the `SSH远程` icon in the left sidebar. The page opens with the **文件** tab; switch between
   **文件**, **终端**, **主机** and **设置** with the tab bar.
2. Open the **主机** tab and choose **新建主机**: label, host address, port, username,
   authentication type (password / private key / ssh-agent), the matching secret or key path, an
   optional remote root (leave empty to start in the SSH user's home directory) and optional tags.
   **测试连接** verifies the connection before you save; **保存主机** stores it.
3. Pick the host in the host dropdown in the header. Selecting a saved host makes it current; press
   **连接** to open the session (the list also offers **连接** per host). The header shows the status
   pill and active `user@host:port`.
4. On the **文件** tab, type a remote directory in the workspace bar and press **确定**; the explorer
   lists it. **上级** moves to the parent, **刷新** re-reads the current directory.
5. Browse resources: click a directory to enter it, click a file to open it in an editor tab. Edit,
   then **保存** (or Ctrl/Cmd+S). The explorer toolbar creates files and folders, uploads and
   downloads, renames, deletes and copies paths.
6. Open the **终端** tab, type a command and press **运行**. The output, stderr, exit code and
   duration are shown; the command runs in the current remote working directory.
7. To import existing connections, use the host dropdown footer (**从 ~/.ssh/config 导入**) or the
   **主机** tab import dialog; imported entries are saved like manually added hosts.
8. Use **设置** for the config file path (**重新加载**, **打开路径**, **复制路径**), host-key
   verification, timeouts, read/list limits and the default host.

## Configuration file

Remote connections are stored in **one JSON file inside the plugin installation directory**:

```text
<plugin install dir>/config/ssh-hosts.json
```

`<plugin install dir>` (referred to as `packageDir` in the code) is the directory that contains the
installed `index.js`, resolved from `import.meta.url`. Typical locations:

- Windows: `<DSH profile>\node_modules\dsh-ssh-server\config\ssh-hosts.json`
- Linux / macOS: `<DSH profile>/node_modules/dsh-ssh-server/config/ssh-hosts.json`

The `config/` directory is created lazily on first save (mode `0700` where supported), with
restrictive file permissions (POSIX mode `0600`). The file is written atomically: a
`<file>.tmp-<pid>-<stamp>` file is written and closed, chmodded to `0600` and renamed over the
target, so a crash never leaves half a JSON file behind. On a Windows sandbox where `rename` crosses
a device boundary (`EXDEV`), the store falls back to a copy.

### Schema (version 1)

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

### How the store behaves

- **`version`** is `1`. Missing or unknown fields are normalized on load; up to **200 hosts** are
  kept.
- **`settings.defaultHostId`** is the host used when no host is active (set automatically to the
  first saved host and re-pointed if the default host is deleted). Timeouts are milliseconds;
  `maxReadBytes` caps one remote read (default 1 MiB) and `maxListEntries` caps one directory
  listing (default 5000). `hostVerification` selects the host-key policy: `accept-new` (default),
  `strict` or `off` — see [Security](#security).
- **`hosts[].id`** is a stable slug derived from the connection tuple: `h_` + the lowercased address
  (runs of non-alphanumeric characters become `_`), plus `_<port>` when the port is not 22 and
  `_<username>` when the user is not `root`; collisions get a numeric suffix. `host_save` without
  `id` creates a host; with `id` it updates that host.
- **`authType`** is `password`, `privateKey` or `agent`. `privateKeyPath` is a path on the Host
  machine (a leading `~` is expanded); ssh-agent authentication uses the Host environment's agent.
- **`remoteRoot`** is the initial remote directory for a host; when empty the session starts in the
  SSH user's home directory. `lastDirectory` remembers the last directory you entered and is
  preferred on the next connect; `lastConnectedAt` and `fingerprint` are recorded on a successful
  connection.
- **`tags`** is an optional string array (up to 20 entries) stored with the host and shown in the
  public projection.
- **`password` / `passphrase`** are written only when the save payload contains them, and a save
  never clears a stored secret unless `clearPassword: true` / `clearPassphrase: true` is sent. The
  normal browser snapshot contains only `hasPassword`, `hasPassphrase`, `hasKey` and `fingerprint`.

### Hand-editing and reloading

You may edit the file while the plugin is loaded. Keep the JSON valid and the `version` field at
`1`, then press **重新加载** in the **设置** tab (Host action `config_reload`) so the Host re-reads
the file. The config card also shows the effective path, fallback path (when active), writability,
existence and last reload time, and offers **复制路径** and **打开路径** — the latter asks the Host
for the path and shows it, so you can open it in your own editor (this release does not launch an
external editor). A corrupt file is **not overwritten**: the store keeps the raw error in
`state.config.error`, starts with an empty host list until you save, and copies the unparseable file
aside as `<file>.corrupt-<timestamp>.json` before the first successful overwrite.

### Override and read-only fallback

- A Host plugin `Config` field named `configPath` may override the file location (advanced; intended
  for managed installations).
- If the package directory is not writable (read-only install, permissions), the plugin falls back
  to `$DSH_HOME/ssh-server/ssh-hosts.json` (`$DSH_HOME` is the DSH home directory, normally
  `~/.dsh`). The state reports the effective `path`, the original `primaryPath`, `fallbackPath`,
  `writable`, `exists` and `error`; the UI shows a warning banner. The primary path is still the
  documented location; the fallback only keeps the plugin working.
- The file is per installation, not per repository: DSH plugins run with the Host user's
  permissions, so protect the file with OS permissions and never commit it.

> **Warning:** passwords and passphrases are stored in **plaintext** in this file, but only when you
> choose to remember them (leave the secret field empty to keep the secret out of the file). The
> file is created with POSIX mode `0600` where supported, which does not protect it on platforms or
> filesystems without POSIX permissions. Prefer private-key or ssh-agent authentication, and treat
> the config file as sensitive.

## Agent tool

The Host registers one model-facing tool named **`ssh_server`**. It uses the same config store,
session manager and remote file system as the page, so the active host and remote working directory
are shared with the panel in both directions. Start with `action=status` to see the configured
hosts and the active workspace. Parameter names are snake_case; `host` accepts a saved host id, its
label or its hostname, and defaults to the active host, then the default host, then the first saved
host. Actions that need a session connect it on demand. The tool never throws — it returns a JSON
object such as `{ "ok": true, "action": "read_file", ... }` or
`{ "ok": false, "action": "...", "error": { "code": "...", "message": "..." } }`, rendered for the
model as JSON text. It never reveals stored passwords or passphrases. The exact JSON schema lives in
`lib/tools.js`.

`host_save` accepts credentials for automation, but those are normally entered in the panel. Tool
reads default to 256 KiB and are capped at 4 MiB, and `ls` returns at most 500 compact entries, so
the agent should page with `offset` or use `download` for large files.

| Action | What it does | Key parameters |
|---|---|---|
| `status` | Config info, hosts count, sessions and the active workspace. | — |
| `list_hosts` | Saved hosts in public form (no secrets) plus their connection state. | — |
| `host_save` | Create or update a saved host. | `id?`, `label?`, `hostname`, `port?`, `username?`, `auth_type?`, `password?`, `private_key_path?`, `passphrase?`, `remote_root?`, `clear_password?`, `clear_passphrase?` |
| `host_delete` | Delete a saved host and disconnect it. | `id` (or a `host` reference) |
| `import_ssh_config` | Import hosts from an SSH config file. | `path?` (defaults to `~/.ssh/config`) |
| `connect` / `disconnect` | Open or close the SSH session; connect also makes the host current. | `host?` |
| `use` | Set the active host and optional working directory. | `host?`, `cwd?` |
| `cd` / `pwd` | Change / report the remote working directory. | `path` (cd), `host?` |
| `ls` / `stat` | List a directory / show metadata of one path. | `path?`, `host?` |
| `read_file` | Read a text or base64 window of a file. | `path`, `encoding?` (`utf8`/`base64`), `max_bytes?`, `offset?` |
| `write_file`, `append_file` | Write or append content (UTF-8, or base64). | `path`, `content`, `encoding?`, `create_parents?` |
| `edit_file` | Replace text, guarding the number of matches. | `path`, `old_text`, `new_text`, `replace_all?`, `expected_count?` |
| `create_file` / `mkdir` | Create a file / directory. | `path`, `content?` (file), `create_parents?`, `recursive?` (directory) |
| `delete` | Remove a file or directory. | `path`, `recursive?` |
| `move` / `copy` | Rename/move or copy on the remote side. | `from`, `to`, `overwrite?`, `create_parents?` (copy) |
| `chmod` | Change the POSIX mode of a path. | `path`, `mode` (e.g. `755`) |
| `exec` | Run a non-interactive command in the session working directory. | `command`, `cwd?`, `timeout_ms?`, `max_bytes?` |
| `upload` / `download` | Transfer between the DSH host filesystem and the remote. | `local_path`, `remote_path` |
| `search` | Search file names or file contents under a remote path. | `path?`, `pattern`, `kind?` (`name` default / `content`), `nocase?` (default true), `max_results?` (default 200) |
| `settings_save` | Persist a plugin-settings patch. | `settings` object |
| `config_reload` | Re-read the config file after hand-editing. | — |

Example prompt (from a chat session):

```text
连上 main 主机，把 /root/app/config.yml 里的 debug 改成 true
```

The agent can satisfy that with the tool alone — for example `status` or `connect`, then `read_file`
+ `edit_file` (or a single `exec`) — and the tool opens the session automatically when needed.

## Security

- **Secrets stay on the Host.** The browser never receives `password` or `passphrase` in a snapshot;
  the public host projection carries only `hasPassword`, `hasPassphrase`, `hasKey` and
  `fingerprint`. A saved secret is returned only when the user clicks the eye toggle in the host
  form (`host_secret_reveal` for one field), and the UI must not cache it. The agent tool never
  reveals stored secrets.
- **All SSH traffic is Host-side.** The browser talks to the Host over same-origin
  `/api/ssh-server/*` fetch routes authenticated by the existing DSH session cookie; the plugin never
  sees or returns a token. No SSH bytes, keys or agent sockets travel through the browser.
- **Host keys are verified on connect** with the `hostVerification` setting: `accept-new` trusts an
  unknown key once and pins its fingerprint (then refuses a changed key), `strict` only accepts a
  host whose fingerprint is already recorded and refuses unknown hosts, and `off` skips the check.
  The fingerprint is recorded on a successful connection and shown by **测试连接**.
- **Plaintext config file.** Remembered passwords/passphrases are stored in the plugin config file;
  prefer key or agent authentication, keep the install directory writable only by you, and never
  commit or share `config/`.
- **Remote commands run with the SSH user's privileges.** They are executed through the SSH `exec`
  channel against the real remote machine: there is no remote sandbox and no confirmation step
  beyond the command you (or the agent) send. File edits and deletions are live.

## Limitations

- **No port forwarding**: no local/remote/dynamic forwarding and no SOCKS proxy; the plugin only
  manages SSH sessions, SFTP and one-shot commands.
- **No interactive PTY shell**: commands run through the `exec` channel, so interactive programs and
  anything that depends on a terminal (REPLs, full-screen editors, prompted `sudo`) are not
  supported. The SSH server must provide the `exec` service.
- **SFTP is required on the server** for the explorer, editor, upload, download and remote file
  actions; if the server has no SFTP subsystem those features are unavailable even when commands
  work.
- **Remote paths are POSIX paths** with `.`/`..` normalized and NUL rejected.
- **Reads are capped** by `maxReadBytes` (1 MiB default, up to 64 MiB) and directory listings by
  `maxListEntries`; larger files report truncation and need the download action.
- **Host-key trust**: `accept-new` is trust-on-first-use, so verify the fingerprint with the server
  administrator for hosts that matter; `strict` needs a previously recorded fingerprint.
- **Remembered secrets are plaintext in the config file**; the fallback path inherits the same
  properties.
- **打开路径 only reports the config path** in this release; it does not launch an external editor.

## Development

Requirements: Node.js ≥ 22 and npm. `ssh2` is the only runtime dependency.

```bash
npm install
npm test                                           # node scripts/run-tests.mjs
node --check index.js && node --check client.js    # syntax checks
```

GitHub Actions runs the same checks on pushes and pull requests; pushing a `v*` tag builds the
release bundle and creates the GitHub release. The package is published to npm from the release
workflow when the `NPM_TOKEN` repository secret is configured.

Repository: <https://github.com/Zmang-Tech/dsh-ssh-server>

## Layout

| Path | Purpose |
|---|---|
| `index.js` | Host entry: bundle exports, `apply(ctx, config)`, routes and tool registration |
| `lib/config-store.js` | Version-1 host store: load/flush, hosts, settings, secrets |
| `lib/ssh-manager.js` | `ssh2` connections, sessions, `exec`, serialized SFTP |
| `lib/remote-fs.js` | Remote filesystem operations shared by routes and the tool |
| `lib/routes.js` | `/api/ssh-server/*` fetch route handlers |
| `lib/tools.js` | `ssh_server` agent tool definition |
| `lib/paths.js`, `lib/util.js`, `lib/ssh-config.js` | Remote path helpers, errors/utilities, `~/.ssh/config` parser |
| `client.js` | Browser half: sidebar icon, management page, zh/en dictionaries |
| `cordis.patch.yml` | Bundle patch inserting the `ssh-server` Host row |
| `locale/*.json`, `icon.svg`, `docs/DETAIL.md` | Plugin Manager metadata, icon and detail page |
| `tests/` | Node test runner suites used by CI |

## License

[Apache License 2.0](LICENSE).
