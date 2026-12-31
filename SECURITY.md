# Security Policy

## Local Security Model

Agent Fleet is a 100% local desktop application with **zero telemetry** and **no cloud backend**:

- **Local IPC Broker**: Binds strictly to loopback (`127.0.0.1:0`, ephemeral port) and requires a freshly generated per-launch UUID v4 bearer token (`FLEET_TOKEN`) on every API request.
- **Zero-Intrusion CLI Config**: Never modifies `~/.claude`, `~/.codex`, or global agent settings. Temporary per-session MCP JSON configs are written to the OS temp directory and automatically deleted when sessions close or the app exits.
- **Proxy Isolation**: Loopback addresses (`127.0.0.1,localhost,::1`) are always enforced in `NO_PROXY` / `no_proxy` so local IPC and dev servers are never routed through external proxies.

## Reporting a Vulnerability

If you discover a security vulnerability, please open a private security advisory on GitHub Security Advisories or contact the maintainer directly rather than filing a public issue with exploit details.
