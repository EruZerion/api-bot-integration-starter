# Security Policy

## Supported versions

This is a starter template: security fixes land on the latest release only.

| Version | Supported |
| ------- | --------- |
| 0.1.x   | ✅        |

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report privately via GitHub's [Security Advisories](https://github.com/EruZerion/api-bot-integration-starter/security/advisories/new) for this repository, or contact the maintainer through the GitHub profile [@EruZerion](https://github.com/EruZerion).

Include:

- a description of the issue and its impact,
- steps to reproduce (minimal code if possible),
- affected version/commit,
- any suggested fix.

You can expect an acknowledgement within a few days and a coordinated disclosure once a fix is available.

## Security design notes

- Webhook signatures are HMAC-SHA256 over the **raw** request body and compared with `crypto.timingSafeEqual`.
- Request bodies are size-limited (`maxBodyBytes`, default 1 MB).
- The logger redacts values behind keys matching `/token|secret|key|password/i`.
- Config validation errors reference key **names**, never values.
- User-facing error replies never include stack traces or upstream internals.
- No secrets belong in the repository: `.env` is ignored and `.env.example` contains placeholders only.

If you use this starter in production, terminate TLS in front of the webhook server, rotate secrets regularly and keep Node.js up to date.
