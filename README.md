# Clona CLI setup

Install the `clona` CLI, set up the Clona agent skill, initialize `clona.toml`, and verify connectivity in one command.

## Quick start

Run from your project root (macOS and Linux, `amd64` and `arm64`, Node 18+ and Git):

```bash
npx github:clonahq/clona-npm init
```

What `init` does:

1. Downloads the `clona` binary for your OS and CPU from [`clonahq/clona-cli`](https://github.com/clonahq/clona-cli/releases) and verifies its SHA-256 against `checksums.txt` before installing to `~/.local/bin/clona`, or `/usr/local/bin/clona` as root (change it with `--dest` or `--prefix`).
2. Installs the bundled Clona agent skill (`skills/clona/SKILL.md`) into detected coding-agent skill directories (Claude Code, Codex, Cursor, Gemini / Antigravity, Open Skills).
3. Initializes `clona.toml` in the project root with `clona init` if one does not already exist.
4. Uses `CLONA_API_KEY` from your environment or prompts interactively with a link to the [Clona dashboard](https://clonahq.com/dashboard). Your API key is never written into `clona.toml` or any file in your project repository.
5. Verifies your key with `clona doctor`, and on an interactive terminal asks whether to run one short test sandbox (`clona run -- echo ok`). Without a TTY, it skips the test sandbox and prints `clona run -- echo ok` unless `--verify` is passed.

## Agent prompt

Paste this prompt into Claude Code, Cursor, Codex, Gemini CLI, or Antigravity:

```text
Add Clona to this project. Read https://clonahq.com/llms-full.txt for the integration reference, then run `npx github:clonahq/clona-npm init` from the project root and follow its prompts.
```

## Options

```text
npx github:clonahq/clona-npm init [options]

  --version TAG        Install a specific clona release tag (default: latest)
  --prefix DIR         Install clona as DIR/clona (default: ~/.local/bin)
  --dest PATH          Install clona at an exact file path
  --skip-skill         Skip agent skill installation
  --verify             Run the live test sandbox check without prompting
  --skip-smoke         Skip the live test sandbox check
  --non-interactive    Never prompt on stdin (reads CLONA_API_KEY from env)
  -h, --help           Show help
```

## Documentation

- [Getting started](https://clonahq.com/docs/sandboxes)
- [AI agents & MCP](https://clonahq.com/docs/ai-agents-mcp)
- [Full docs for agents](https://clonahq.com/llms-full.txt)

## License

[MIT](LICENSE)
