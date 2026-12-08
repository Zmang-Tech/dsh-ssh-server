# Changelog

All notable changes to `dsh-ssh-server` are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-08

### Added

- DeepSeek Harness bundle with a sidebar panel `SSH远程` / "SSH remote" and a management page for
  saved SSH hosts, remote file management and remote command execution.
- Saved-host store in a single plugin-owned config file `<plugin install dir>/config/ssh-hosts.json`
  (version-1 schema, lazy creation, POSIX mode 0600, atomic tmp-file + rename writes,
  corrupt-file preservation, read-only-install fallback to `$DSH_HOME/ssh-server/ssh-hosts.json`,
  and hand-edit reload through `config_reload`).
- Authentication with a password, a private key file (optional passphrase) or the local ssh-agent;
  test connection with latency, host-key fingerprint and server banner; connect/disconnect; active
  host selection; remote working directory changes; import of saved hosts from `~/.ssh/config`.
- Remote file explorer: directory listing with size, mtime and mode (directories first), file
  viewer/editor with dirty state and save, create file, create folder, upload, download, rename/move,
  delete (recursive confirm), chmod, copy path, base64 image preview for binary files, binary
  detection (NUL byte / invalid UTF-8 in the first 8000 bytes) and 1 MiB read cap with truncation.
- Remote command execution through the SSH `exec` channel with working directory, timeout,
  bounded output, exit code, signal and duration; command history kept in memory.
- Host-side SSH transport through `ssh2`; browser traffic stays same-origin under
  `/api/ssh-server/` (`state`, `action`, `read`, `download`, `upload` routes).
- Saved secrets (`password`, `passphrase`) are only written when the user chooses to remember them
  and are never part of the browser snapshot; the settings form can reveal one field at a time
  through the Host action `host_secret_reveal`. Host keys are trusted on first use (`accept-new`),
  the fingerprint is remembered, and mismatches are refused unless the verification setting changes.
- Agent tool `ssh_server` with 28 actions covering host management, sessions, remote files,
  commands, transfers, search and settings, with automatic connection when needed.
- Settings page for host verification, connect/keepalive/command timeouts, maximum read size and
  maximum list entries, plus the config file path, reload and open actions.
- English and Simplified Chinese documentation (`README.md`, `README.zh-CN.md`, `docs/DETAIL.md`),
  plugin icon and Apache-2.0 license.

### Changed

- First public release: npm package metadata, bundle patch (`cordis.patch.yml`), plugin detail
  document, changelog and repository housekeeping (`.gitignore`, `.gitattributes`).

### CI

- `CI` workflow on `dev`/`main` pushes, pull requests and manual dispatch: Node 22 + npm cache,
  syntax checks for `index.js`, `client.js` and `lib/*.js`, `npm test` and `npm pack --dry-run`.
- `Release` workflow on `v*` tags: builds `dsh-ssh-server-<tag>.zip` containing a single
  `dsh-ssh-server/` folder with `package.json` dependencies preserved, creates the GitHub Release,
  then publishes `dsh-ssh-server` to npm when `NPM_TOKEN` is configured.
