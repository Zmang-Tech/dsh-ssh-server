# SSH remote — dsh-ssh-server

`dsh-ssh-server` is a DeepSeek Harness (DSH) bundle for managing SSH remote hosts from a sidebar
panel. The left sidebar gains an **SSH远程** ("SSH remote") entry that opens a management page with
four tabs — **文件** (Files), **终端** (Terminal), **主机** (Hosts) and **设置** (Settings) — for
saved connections, remote directory browsing and editing, command execution, and plugin settings.
The saved-host list is kept in one JSON file inside the plugin installation directory, and a
Host-side `ssh_server` tool gives the model the same capabilities in chat.

License: Apache-2.0. Author: Zmang-Tech. Repository:
<https://github.com/Zmang-Tech/dsh-ssh-server>. This document follows the v1.0.0 contract and the
shipped v1.0.0 implementation; see [Verification status](#verification-status).

## Feature overview

- **Saved hosts in one config file.** One version-1 JSON document in
  `<plugin install dir>/config/ssh-hosts.json`; atomic writes, POSIX mode `0600` where supported,
  hand-editable with reload, and a read-only-install fallback.
- **Authentication and sessions.** Password, private key (optional passphrase) or local ssh-agent;
  test a host before saving (latency, host-key fingerprint, SSH banner); connect/disconnect with a
  status pill; current host and remote working directory (validated through `cd`).
- **Files.** Directories first, then files, with size, mtime and mode; editor tabs with dirty-state
  save (Ctrl/Cmd+S); create files/folders, upload, download, rename/move, delete (recursive
  confirmation), chmod, copy path; base64 image preview.
- **Terminal.** Commands run through the SSH `exec` channel in the current remote directory; stdout,
  stderr, exit code and duration are shown, and recent runs stay in memory for the page.
- **Import and settings.** Import hosts from `~/.ssh/config` (existing hosts skipped); host-key
  verification, timeouts, max read size and max list entries; config reload and path display.
- **Agent tool.** `ssh_server` with 28 actions for hosts, sessions, files, commands, transfers,
  search and settings; it shares the panel's active host and working directory, auto-connects on
  demand and returns JSON instead of throwing.

## Install

The package is a DSH bundle: `cordis.patch.yml` inserts the `ssh-server` Host row that loads
`index.js` (and `lib/*.js`), and the `dsh.client` declaration in `package.json` loads `client.js` into
the Web GUI; `ssh2` is the only runtime dependency. Install it from npm (or **Plugins → Add plugin**
with the package name) or from `dsh-ssh-server-v1.0.0.zip` on the
[GitHub releases page](https://github.com/Zmang-Tech/dsh-ssh-server/releases). See the README for
full install steps: <https://github.com/Zmang-Tech/dsh-ssh-server#readme>.

## Configuration file

### Location and lifecycle

```
<plugin install dir>/config/ssh-hosts.json
```

`<plugin install dir>` is the directory containing the installed `index.js`, resolved from
`import.meta.url` (for npm installs usually `<DSH profile>/node_modules/dsh-ssh-server/`). The
`config/` directory is created lazily on the first save, and every write is atomic: write
`<file>.tmp-<pid>-<stamp>`, chmod `0600`, rename over the target (`EXDEV` falls back to a copy);
writes are serialized.

A Host plugin `Config` field `configPath` may override the location. If the package directory is not
writable, the plugin falls back to `$DSH_HOME/ssh-server/ssh-hosts.json`; the state reports the
effective `path`, original `primaryPath`, `fallbackPath`, `writable`, `exists` and `error`, and the
page shows a warning banner.

### Version-1 schema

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

### Fields and defaults

- `hosts[].id`: stable slug from the connection tuple — `h_` + lowercased address with runs of
  non-alphanumeric characters replaced by `_`, plus `_<port>` when the port is not 22 and
  `_<username>` when the user is not `root`; collisions get a numeric suffix. Save without `id`
  creates a host, with `id` updates it; at most 200 hosts are kept.
- `hosts[].label`, `host`, `port` (default 22), `username` (default `root`): display name and SSH
  endpoint.
- `hosts[].authType`: `password`, `privateKey` or `agent`; `privateKeyPath` is a path on the Host
  machine (`~` expands).
- `hosts[].password` / `passphrase`: optional plaintext secrets (mode `0600` where POSIX
  permissions exist), written only when remembered; prefer key or agent authentication and keep the
  plugin directory private.
- `hosts[].remoteRoot`: initial remote directory; empty means the SSH user's home. `lastDirectory`
  (restored first on reconnect), `lastConnectedAt`, `fingerprint` are recorded by the Host.
- `hosts[].tags`: optional string array (max 20) exposed in the public host projection.
- `settings.defaultHostId`: host used when none is active (auto-set to the first saved host).
  `connectTimeoutMs` (15000), `keepaliveIntervalMs` (10000), `commandTimeoutMs` (60000);
  `maxReadBytes` (1048576) caps one read, `maxListEntries` (5000) caps one listing.
  `hostVerification` is `accept-new` (default: trust an unknown key once and pin it), `strict`
  (only an already recorded fingerprint) or `off` (skip the check).

Browsers never receive `password` or `passphrase`: the public projection exposes `hasPassword`,
`hasPassphrase`, `hasKey` and `fingerprint`. The host form can reveal one stored secret at a time
with the **eye toggle** (`host_secret_reveal`); the UI must not cache the result, and the agent tool
never reveals stored secrets.

### Hand-editing and errors

The file may be edited while the plugin is loaded: keep valid JSON with `"version": 1`, then press
**重新加载** in the **设置** tab (Host action `config_reload`) to re-read it. The config card also
offers **复制路径** and **打开路径**; in this release `config_open` only returns the effective path
for display/copy — it does not launch an external editor. A corrupt file is never overwritten on
load: the raw error is kept in `state.config.error`, the page starts with an empty host list, and the
unparseable file is copied aside as `<file>.corrupt-<timestamp>.json` before the first successful
overwrite.

## Remote file model

- **Listing.** Entries are sorted directories first, then files, case-insensitively by name; each is
  `{ name, path, type, size, mtime, mode, readable, target? }` with `type` one of `file`,
  `directory`, `symlink`, `other`.
- **Paths.** Remote paths are POSIX. Relative paths resolve against the session working directory
  (active `cwd`); `.` and `..` are collapsed and NUL is rejected.
- **Text vs binary.** A file is binary when a NUL byte appears in the first 8000 bytes or the bytes
  are not valid UTF-8. Binary files can be downloaded; images can be previewed as base64.
- **Size limits.** Reads default to 1 MiB (`maxReadBytes`); larger files return `truncated: true`
  and the first window, and a read with a byte offset returns a window plus `nextOffset`.
- **Writes and edits.** Write and append use UTF-8 unless `encoding: 'base64'`; parent directories
  are created only when the action asks for it. `edit_file` requires exactly one match unless
  `replace_all` is set or `expectedCount` matches (errors `edit-ambiguous` / `edit-not-found`).
- **Deletes.** A non-empty directory needs `recursive: true`, otherwise the action fails with
  `not-empty`.
- **Commands.** `exec` runs as `cd <quoted cwd> && <command>` unless the working directory is empty;
  a non-zero exit code is data, not an error. A timeout kills the channel and returns
  `code: null, signal: 'timeout', truncated: true`.

## Agent tool reference

One tool, `ssh_server`. It accepts an `action` plus snake_case parameters; `host` is a saved host id,
label or hostname and defaults to the active host, then the default host, then the first saved host.
Actions that need a session connect on demand. The tool never throws: every result is a JSON object
with `ok` and either the action result or `{ error: { code, message } }`, rendered to the model as
JSON text. It never reveals stored passwords. Tool reads default to 256 KiB and are capped at 4 MiB;
`ls` returns at most 500 compact entries, so use `offset` or `download` for large data.

| Action | Purpose | Key parameters |
|---|---|---|
| `status` | Config info, host count, sessions, active workspace. | — |
| `list_hosts` | Saved hosts (public form) and connection state. | — |
| `host_save` | Create or update a saved host. | `id?`, `label?`, `hostname`, `port?`, `username?`, `auth_type?`, `password?`, `private_key_path?`, `passphrase?`, `remote_root?`, `clear_password?`, `clear_passphrase?` |
| `host_delete` | Delete a saved host and disconnect it. | `id` (or `host`) |
| `import_ssh_config` | Import from an SSH config file. | `path?` |
| `connect` / `disconnect` | Open/close the session; connect makes the host current. | `host?` |
| `use` | Set the active host and optional cwd. | `host?`, `cwd?` |
| `cd` / `pwd` | Change/read the remote working directory. | `path` (cd), `host?` |
| `ls` / `stat` | List a directory / stat one path. | `path?`, `host?` |
| `read_file` | Read a text or base64 window. | `path`, `encoding?` (`utf8`/`base64`), `max_bytes?`, `offset?` |
| `write_file`, `append_file` | Write or append content. | `path`, `content`, `encoding?`, `create_parents?` |
| `edit_file` | Guarded text replacement. | `path`, `old_text`, `new_text`, `replace_all?`, `expected_count?` |
| `create_file` / `mkdir` | Create a file/directory. | `path`, `content?`, `create_parents?` / `recursive?` |
| `delete` | Remove a file or directory. | `path`, `recursive?` |
| `move` / `copy` | Rename/move or copy. | `from`, `to`, `overwrite?`, `create_parents?` (copy) |
| `chmod` | Change POSIX mode. | `path`, `mode` (e.g. `755`) |
| `exec` | Run a non-interactive command. | `command`, `cwd?`, `timeout_ms?`, `max_bytes?` |
| `upload` / `download` | Transfer between Host and remote. | `local_path`, `remote_path` |
| `search` | Search names or contents. | `path?`, `pattern`, `kind?`, `nocase?` (default true), `max_results?` (default 200) |
| `settings_save` | Persist a settings patch. | `settings` object |
| `config_reload` | Re-read the config file. | — |

Example prompt: `连上 main 主机，把 /root/app/config.yml 里的 debug 改成 true`. A typical tool
sequence is `status` or `connect`, then `read_file` + `edit_file`, or a single `exec`.

## Security model

- The browser authenticates with the existing DSH session cookie. All plugin routes are same-origin
  fetch handlers under `/api/ssh-server/`; the plugin never sees or returns that cookie.
- No secret is part of a normal snapshot. The eye toggle requests one field through
  `host_secret_reveal`; the result is not cached by the page and is unavailable to the tool.
- All SSH work happens in the Host process through `ssh2`: authentication, commands, SFTP and file
  transfers. Host keys use the `hostVerification` setting (`accept-new` / `strict` / `off`); with
  `accept-new` an unknown key is accepted once and pinned, and later mismatches are refused. A
  successful connection records `fingerprint` and `lastConnectedAt`.
- Remote commands run with the SSH user's privileges on the real machine: no remote sandbox, and file
  edits/deletes take effect immediately.

## How it works

```
Web GUI (client.js)
  │  same-origin fetch, DSH session cookie
  ▼
Host (index.js) ── lib/routes.js ──► lib/config-store.js ──► config/ssh-hosts.json
                                        lib/ssh-manager.js ──ssh2──► SSH server (exec channel)
                                        lib/remote-fs.js  ──SFTP──► SSH server (file operations)
                                        lib/tools.js  ──► ssh_server agent tool
```

`lib/ssh-manager.js` wraps `ssh2`. A session is created per saved host (`ensure`, `connect`) and
tracked as a `SessionView` (`hostId`, `label`, `user`, `host`, `port`, status, `cwd`, `connectedAt`,
`lastError`, `serverBanner`); the working directory resolves as `lastDirectory || remoteRoot || home`.
Commands run over an `exec` channel; file operations share SFTP, serialized per host (`withSftp`) so
concurrent requests cannot interleave. Errors map to coded `SshError`s instead of raw Node.js
failures.

Routes registered through `ctx.connection.fetch.register`:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/ssh-server/state` | Snapshot: config, settings, public hosts, sessions, active host/cwd, ssh-config path, capabilities. |
| `POST` | `/api/ssh-server/action` | One named action (`host_save`, `connect`, `cd`, `list`, `read_file`, `write_file`, `edit_file`, `copy`, `exec`, `search`, `settings_save`, `config_reload`, `config_open`, `refresh`, …); returns `{ message, state }`. |
| `GET` | `/api/ssh-server/read` | Text or base64 window of a remote file (`mode`, `offset`, `maxBytes`). |
| `GET` | `/api/ssh-server/download` | Binary attachment stream for a remote path. |
| `POST` | `/api/ssh-server/upload` | Raw request body written to a remote path. |

The plugin's persisted state is that one JSON document: host records, remembered secrets and settings
all live in the file (or its read-only fallback), which keeps the saved list across DSH restarts while
remaining easy to back up, diff and edit by hand. The active host/working directory is runtime-only,
not stored in the file.

`client.js` is one classic browser script loaded through `window.__ModuleLoader__.load`; its factory
may only `require('react')` and uses hooks without JSX. It registers the `main` and
`sidebar.panellist` slots and a `sshServer` locale namespace with complete zh/en dictionaries. The
page keeps one snapshot in `useState`, polls `/state` every 4 s (2 s while a connect/exec is in
flight) with a single in-flight guard and `AbortController`, and applies the `state` returned by
mutations. Styling uses `--dsw-alias-*` tokens in a `.ssh-` stylesheet rendered by the page.## Troubleshooting

### Connection refused

The Host could not open a TCP/SSH connection to the address and port.

- Confirm the address and port; a mistyped port is the most common cause, and non-22 ports must
  match the server's `sshd` configuration.
- Check that `sshd` is running (`systemctl status ssh`) and listening (`ss -ltnp | grep sshd`), and
  check firewall rules and cloud security groups on both the server and the path from the Host.
  If `ssh -p <port> <user>@<host>` from the Host machine also fails, fix the network/service first;
  increase `connectTimeoutMs` for slow links before assuming the host is down.

### Permission denied

The TCP connection worked but authentication or a later file operation was rejected.

- Password auth: verify the password and that the server allows it (`PasswordAuthentication yes`);
  some servers only offer keyboard-interactive.
- Private-key auth: `privateKeyPath` must be readable by the DSH Host process, the key must be
  authorized in the remote `~/.ssh/authorized_keys`, remote permissions must be sane (`~/.ssh` 700,
  `authorized_keys` 600), and the key format must be PEM/OpenSSH. Fill the passphrase field or load
  the key into ssh-agent if it is protected.
- ssh-agent auth: the agent must be running and visible to the DSH process (`ssh-add -l` from the
  same user environment); on Windows the agent service may not expose the same keys to GUI apps.
- If "permission denied" appears after login while reading or writing a file, it is a filesystem
  permission on the remote path; inspect ownership and mode over `exec`.

### Read-only config fallback

When `<plugin install dir>/config/ssh-hosts.json` cannot be written, the plugin keeps working from
`$DSH_HOME/ssh-server/ssh-hosts.json` and shows a warning banner; `state.config.writable` is `false`
and `state.config.fallbackPath` names the fallback.

- Make the package directory writable (fix install-directory permissions, or move the plugin off a
  read-only filesystem or network share) and reload.
- For managed installs, set the Host `Config` field `configPath` to a stable writable location.
- The fallback file uses the same version-1 schema; edit it and press **重新加载**. Secrets live in
  whichever file is active, so protect the fallback path the same way.

### Host key mismatch

A server host key that differs from the recorded fingerprint is refused on purpose (`accept-new` and
`strict`).

- Verify the new fingerprint out of band first, for example on the server console with
  `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. If the change is unexpected, stop and
  investigate: it can indicate a man-in-the-middle or a misdirected DNS/port entry.
- If the server really was rebuilt or re-keyed, update the stored fingerprint for that saved host (or
  deliberately change the host-verification setting) and reconnect; **测试连接** shows the
  fingerprint the server currently presents. Re-creating the saved host discards its pinned
  fingerprint and returns it to first-use trust under `accept-new`, so only do that after verifying
  the key.

### `ssh2` is missing or optional native modules warn

`ssh2` must be installed where the Host can resolve it. If it is missing (for example an extracted
release folder added by path), run `npm install` inside the extracted `dsh-ssh-server/` folder or
reinstall from npm. Warnings about optional native helper modules (`cpu-features`, `nan`,
`buildcheck`) do not block the plugin; `ssh2` works without them.

### No active host

File and command actions need a host; without one the route/tool reports error code `no-host`. Add a
host in the **主机** tab or import from `~/.ssh/config`, then select it (or pass `host` to the tool).

## Limitations

- No port forwarding, tunnels or SOCKS proxy.
- No interactive PTY shell: commands use the `exec` channel, so terminal-oriented programs are not
  supported; the server must provide the `exec` service.
- SFTP must be enabled on the server for the explorer, editor, upload, download and file actions.
- Remote paths are POSIX; Windows-style remote paths are not translated.
- Read and listing sizes are capped (`maxReadBytes`, `maxListEntries`); large files need download.
- Remembered secrets are plaintext in the config file; host-key trust is on first use with
  `accept-new`.
- **打开路径** only returns the config path in this release; it does not launch an external editor.

## Verification status

The config schema, host-id rules, settings modes/ranges, route set, tool schema and behaviour above
were checked against the shipped v1.0.0 Host implementation (`index.js`, `lib/*.js`) and the browser
dictionary (`client.js`). These are **unverified end-to-end** and should be confirmed before
relying on them: live SSH/SFTP sessions against real servers (including ssh-agent auth from the DSH
Host process on Windows); non-OpenSSH servers and servers with restricted SFTP roots; the rendered
UI (icon, tabs, detail page) in both themes; and exact wording of some generated error messages.

The release test suite exercises the Host store/path helpers; real-server checks remain required for
production use.
