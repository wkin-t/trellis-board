# Security Policy

## Security Model

Trellis Board is designed as a **100% local, strictly read-only** Antigravity sidecar plugin:

- Declares `allows_user_interactions: false` and registers `GET` HTTP routes only.
- Binds strictly to loopback (`127.0.0.1`) with strict Content Security Policy (`default-src 'self'`) and zero outbound telemetry or CDN requests.
- Enforces `realpath` boundary validation on every file URI passed to the host editor to prevent path traversal outside the active project root.
- Never mutates `.trellis/`, Git state, or `~/.gemini/config/config.json`.

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` | Yes       |

## Reporting a Vulnerability

If you discover a security issue (such as path traversal, XSS in rendered Markdown/channel content, or unintended write side effects), please report it privately through **[GitHub Private Vulnerability Reporting](https://github.com/wkin-t/trellis-board/security/advisories/new)** instead of opening a public issue.

Please include:
- A clear description of the vulnerability and its impact.
- Minimal reproduction steps or sample `.trellis/` / channel input.
- Your OS, Node.js version, and plugin version.

Reports will be acknowledged and triaged as quickly as possible.
