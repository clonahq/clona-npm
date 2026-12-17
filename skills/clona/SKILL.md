---
name: clona
description: Operate Clona hardware-isolated Linux sandboxes, instant snapshots/forks, multi-service stacks (clona.toml), Git worktree environments, shared volumes, private VPCs, reusable NAT gateways, built-in DNS filtering, CI runner pools, and runtime security forensics via the clona CLI, MCP server, or REST API. Use when creating disposable dev/test/agent machines, running untrusted code safely, setting up worktree stacks, configuring VPC egress or DNS filtering, or investigating forensic bundles.
---

# Clona Agent Skill

Use Clona to create isolated Linux sandboxes in milliseconds, clone running environments like Git, wire multi-service stacks, and inspect untrusted workloads safely.

Full reference: fetch `https://clonahq.com/llms-full.txt` (complete Markdown docs) or `https://clonahq.com/llms.txt` (index).

## 1. Install and Check

Install the CLI once (macOS and Linux, amd64 and arm64):

```bash
brew install clonahq/tap/clona
# or
curl -fsSL https://github.com/clonahq/clona-cli/releases/latest/download/install.sh | sh
```

The Python SDK installs with `pip install "git+https://github.com/clonahq/clona-python-sdk"` (Python 3.11+, no dependencies).

The CLI, the MCP server and the Python SDK need one setting: the user's API key in `CLONA_API_KEY`. They use the Clona
API by default; there is nothing else to configure. Before running commands, check it:

```bash
clona doctor
```

Never hardcode the API key or commit it.

`clona mcp` is the MCP server (stdio). If MCP tools (`clona_sandbox_create`, `clona_sandbox_exec`, `sandbox_screenshot`, etc.) are available in your harness, prefer them for structured JSON responses; otherwise invoke the `clona` CLI directly.

## 2. Choose the Right Primitive

| Need | Use | Command / Config |
| --- | --- | --- |
| Quick disposable command | One-shot sandbox | `clona run -- <cmd>` |
| Interactive dev / coding agent box | Persistent sandbox | `clona create ubuntu24 --size s --auto-resize --max-size l --local-tz` |
| Parallel experiments or retries | Live snapshot + fork | `clona snapshot <id> --label warm` then `clona fork <id> --count 4` |
| App + DB + Cache together | Named Stack (`clona.toml`) | `clona stack up` / `clona stack fork <src> --to <dst>` |
| Per-branch isolated dev env | Git Worktree integration | `clona worktree init` + `clona daemon status` + `git worktree add` |
| Shared repo across VMs | Shared Volume | `clona volume create <name> --git <url>` |
| Fixed static IP or Proxy/WG exit | Reusable NAT Gateway | `clona nat create ...` + `clona vpc nat attach <vpc> <nat>` |
| Ad/tracker/malware domain blocking | Built-in DNS Filter | `clona create ... --dns-filter` or `clona vpc dns-filter set <vpc>` |
| Detonate untrusted code / malware | Security Box + Forensics | `clona create ubuntu24 --security-monitor --on-match pause` + `clona security bundle <id>` |
| Boot any Docker/OCI image natively | Native OCI Boot | `clona create oci://redis:7-alpine --stack dev --service redis` |
| Standard `docker` / `docker compose` / `k3d` | Clona Docker Driver (1 VM/container) | `clona docker serve` + `clona docker install-context --use`, or auto-enable inside a VM with `clona create --docker-driver` / `clona.toml` (`docker_driver = true`) / `clona docker enable-in-sandbox <id>` |

## 3. Examples

### Boot, Warm, Snapshot & Fork for Parallel Tasks

```bash
# Boot once and install dependencies
SBX=$(clona create ubuntu24 --size m --auto-resize --max-size xl --local-tz | jq -r .sandbox_id)
clona exec "$SBX" "git clone https://github.com/org/repo /workspace && cd /workspace && npm ci"

# Capture warm state and fork N isolated copies in milliseconds
clona snapshot "$SBX" --label deps-warm
clona fork "$SBX" --count 3
```

### Multi-Service Stack (`clona.toml`)

Services reach each other on private DNS as `<service>.<stack>.internal`:

```toml
[stack]
name = "dev"

[services.db]
image = "ci-runner"
size = "m"

[services.api]
image = "ci-runner"
size = "s"
depends_on = ["db"]

[services.api.env]
DB_HOST = "${dns.db}"
```

```bash
clona stack up
clona stack fork dev --to dev-exp-1
```

### Private VPC + Reusable NAT Gateway + DNS Filter

```bash
clona vpc create prod --cidr 10.77.0.0/16
clona nat create eu-egress --mode proxy --proxy-url http://proxy.example.com:8080 --default-action allow
clona vpc nat attach prod eu-egress
clona dns blocklist add team-list --url https://lists.example.org/domains.txt
clona dns blocklist sync team-list
clona vpc dns-filter set prod --sinkhole zero-ip --category ads --category trackers --category malware --feed team-list
```

### Security Box and Forensic Workbench

```bash
SBX=$(clona create ubuntu24 --security-monitor --on-match pause --dns-filter | jq -r .sandbox_id)
clona exec "$SBX" "printf 'monitor check'"
clona security bundle "$SBX" -o report.clona-bundle.json
```

Inspect bundles visually at `/dashboard/security-box/investigate` or query `/v1/security/alerts`.

### Warm CI jobs

Use an existing pool. Check the job report’s exit code before marking a build successful.

```bash
clona ci build-snapshot --pool ci-test --repo . --warmup-cmd "cargo fetch"
clona ci run --pool ci-test --repo . --job unit --command "cargo test"
```

See [Python SDK](https://clonahq.com/docs/python-sdk), [Kubernetes](https://clonahq.com/docs/kubernetes), [MCP tools](https://clonahq.com/docs/ai-agents-mcp#mcp-tools), [CLI](https://clonahq.com/docs/cli-reference) and [REST API](https://clonahq.com/docs/api-reference).

## 4. Operational Guardrails

- Always clean up ephemeral sandboxes (`clona destroy <id>`) or stacks (`clona stack down <name>`) when finished unless the user explicitly wants them kept running.
- Use `--auto-resize --max-size l --scale-down` for builds or tests with unpredictable RAM spikes instead of over-provisioning fixed `xl` boxes.
- Pass `--local-tz` when running browser tests or timestamp-sensitive suites so the guest clock matches the host timezone.
- Never print or commit the API key, whichever variable holds it, WireGuard private keys, or Tailscale auth keys.
- Use `clona vpc nat detach <vpc>` before deleting a NAT gateway (deleting an attached NAT returns `409 Conflict`).
