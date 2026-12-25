# Security Policy

## Educational Sandbox & Local-Only Notice

This repository is an educational training sandbox for the [AI & Agentic Observability for Software Testers course](https://learn.jonsalud.net/ai-agentic-observability/). It contains **intentional observability bug fixtures, runaway agent loop simulations, and synthetic PII / secret / cross-tenant leak test cases** for local and Codespaces lab exercises and must never be deployed as a production AI service.

Do not paste real customer data, proprietary prompts, or production API keys into sandbox fixtures, trace collectors, or third-party AI tools. Intentional lab fault modes and synthetic secret strings inside `fixtures/` are out of scope for vulnerability reports.

## Reporting Unintentional Security Issues

If you find an unintentional vulnerability in the sandbox runners, build scripts, collector configs, dependencies, or CI workflows, please report it privately rather than opening a public issue:

- Use **GitHub Private Vulnerability Reporting** on this repository (if enabled), or
- Email `me@jonsalud.net` with a description and reproduction steps.
