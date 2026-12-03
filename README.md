# AI-Test-Studio

**An AI-powered development, testing, and agent workspace.**

AI-Test-Studio is an independent AI application designed to bring AI-powered development, agent workflows, tools, and extensible capabilities together in one workspace.

It provides Web and Desktop experiences, supports multiple AI model providers, and includes an independent application account system.

**Bring your own model. Build your own workflow. Work with AI on your terms.**

[简体中文](README.zh.md)

---

## Features

### AI-powered development workspace

- An integrated workspace for AI-assisted development and agent workflows.
- Extensible capabilities through plugins and modular components.
- Tools for working with projects, files, terminals, and development tasks.
- Web and Desktop application experiences.

### Multiple AI model providers

AI-Test-Studio follows a Bring Your Own Key (BYOK) model.

- Configure your own DeepSeek API Key.
- Configure OpenAI API credentials.
- Support other compatible model providers according to their integration capabilities.
- Manage model configurations independently of your AI-Test-Studio application account.

AI-Test-Studio does not automatically provide model credits or include model API usage in its application accounts. Model API usage is subject to the provider and credentials configured by the user.

### Independent AI-Test-Studio accounts

AI-Test-Studio includes its own application identity system.

- Register and sign in using an email address and password.
- Access the application as a guest without creating an account.
- Manage the AI-Test-Studio application session independently.
- Keep application account credentials separate from model API credentials.

An AI-Test-Studio account identifies the application user. It is not a model provider account, does not grant model credits, and does not proxy model API requests.

Signing in or signing out of an AI-Test-Studio account is designed not to erase the user's locally configured model API credentials.

### Extensible architecture

The project uses a modular architecture to support extensible agent capabilities, tools, and workflows.

---

## Applications

### Web

Start the Web development environment:

```bash
pnpm dev:web
```

### Desktop

Start the Desktop development environment:

```bash
pnpm dev:desktop
```

For additional Desktop development information, see [apps/desktop](apps/desktop/README.md).

---

## Getting Started

### Requirements

- Node.js (use the version specified by the repository configuration, if available).
- pnpm.
- Git.

### Clone the repository

```bash
git clone https://github.com/win-123/AI-Test-Studio.git
cd AI-Test-Studio
```

### Install dependencies

```bash
pnpm install
```

### Start the Web application

```bash
pnpm dev:web
```

### Start the Desktop application

```bash
pnpm dev:desktop
```

---

## Model Configuration

AI-Test-Studio does not require users to use a single specific model provider.

To use AI features:

1. Open the model or provider settings in the application.
2. Select a supported model provider.
3. Enter your own API endpoint and API Key where required.
4. Select the model you want to use.
5. Save the configuration and start working.

API Key availability, billing, rate limits, and model access are controlled by the corresponding model provider.

**Important:** Your AI-Test-Studio application account and your model provider credentials are separate identities.

---

## AI-Test-Studio Account Service

The independent account service is located in:

`services/account-service/`

It provides application-level registration, authentication, session refresh, current-user information, and logout functionality.

The service is designed to manage AI-Test-Studio application identities only.

It does not:

- Provide AI model credits.
- Proxy requests to model providers.
- Store users' model API Keys.
- Replace the original authentication mechanisms of upstream components.

For local setup, environment configuration, API endpoints, and deployment instructions, see:

[Account Service Documentation](services/account-service/README.zh.md)

---

## Project Structure

| Directory | Description |
|---|---|
| `apps/desktop/` | Desktop application |
| `apps/` | Application packages |
| `packages/` | Shared libraries and modular capabilities |
| `services/account-service/` | AI-Test-Studio independent account service |
| `docs/` | Development and architecture documentation |
| `native/` | Native integrations and supporting components |
| `python/` | Python-related components |

---

## Development

For development information, see:

- [Development Guide](docs/development.md)
- [Architecture Documentation](docs/architecture.md)
- [Desktop Documentation](apps/desktop/README.md)
- [Agent Instructions](AGENTS.md)

For repository-specific development instructions, follow the applicable documentation in the relevant package or application directory.

---

## Upstream Project and Acknowledgements

AI-Test-Studio is independently developed from the open-source [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) codebase.

We acknowledge the upstream project's architecture, engineering work, and open-source contributions.

DeepSeek Harness is an upstream technical foundation, not the product identity of AI-Test-Studio.

Upstream-derived components and third-party dependencies remain subject to their respective licenses and notices.

---

## Contributing

Contributions, bug reports, and feature suggestions are welcome.

Before submitting changes:

1. Review the relevant development documentation.
2. Check the existing project conventions.
3. Run the appropriate tests for the code you changed.
4. Provide a clear description of your changes.

---

## License

This repository includes the [MIT License](LICENSE).

Third-party dependencies and their licenses are disclosed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

**AI-Test-Studio — Your AI workspace, your models, your workflow.**
