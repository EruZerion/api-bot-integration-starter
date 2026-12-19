# Contributing

Thanks for taking a look! This project deliberately has **zero dependencies** - please keep it that way.

## Development setup

```bash
git clone https://github.com/EruZerion/api-bot-integration-starter.git
cd api-bot-integration-starter
cp .env.example .env      # optional, only for running examples
node --test              # Node.js 18.17+
```

There is nothing to install.

## Guidelines

- Use ESM (`import`/`export`), Node built-ins only.
- Keep modules small and single-purpose; put shared errors in `src/errors.js`.
- Every new behavior needs a test in `tests/` using `node:test` and `node:assert/strict`.
- Never log configuration values or secrets - use `describeConfig()` / the redacting logger.
- Do not weaken webhook signature verification; always compare over raw bytes with `crypto.timingSafeEqual`.
- Match the existing code style: 2-space indent, semicolons, JSDoc on exported functions.
- Update the README when you change the public behavior.

## Pull requests

1. Fork the repo and create a topic branch (`feat/typed-command-args`).
2. Make your change and add tests.
3. Run `node --test` - all tests must pass.
4. Describe what changed and why in the PR.

## Commit messages

Conventional-commit style is appreciated but not enforced:

```
feat(client): honor Retry-After on 429
fix(webhook): reject bodies over the size limit
docs(readme): document route return values
```

## Reporting bugs

Open an issue with a minimal reproduction (code snippet + expected vs actual output). For security issues, please read [SECURITY.md](SECURITY.md) instead of opening a public issue.
