# Contributing to DineOS

Thank you for considering a contribution to DineOS! Contributions of all sizes are welcome, including bug fixes, tests, documentation, accessibility improvements, and carefully scoped features.

## Before you start

See the [API reference](./docs/API.md) for endpoint contracts and its maintenance process.

1. Read the [README](./README.md) to understand the product and its portals, and the [Architecture guide](./docs/ARCHITECTURE.md) for how portals, API routes, services, and the database fit together.
2. Search [existing issues](https://github.com/bhav-17/DineOS/issues) and pull requests before opening a new one.
3. For a substantial change, open or comment on an issue first so the approach can be discussed before you spend time implementing it.
4. If you want to work on an issue, leave a comment asking to be assigned. Please wait for confirmation before starting work that may overlap with someone else's contribution.

## Claiming an issue

DineOS uses a GitHub Actions issue bot to make issue claims straightforward.

1. Choose an open issue that is not already assigned or claimed. Read the discussion and check that nobody is actively working on it.
2. Comment with **`/assign`** on the issue (as a standalone command).
3. Wait for the bot's reply before starting. A successful reply confirms that your claim has been recorded.

The bot will assign you directly when GitHub allows it. If GitHub does not allow an outside contributor to be added as an assignee, the bot will instead add the `claimed` label and record your GitHub username in its confirmation comment. This fallback still reserves the issue so another contributor cannot claim it at the same time.

Available issue commands:

| Command | Description |
| --- | --- |
| `/assign` | Claim an open issue for yourself. |
| `/unassign` | Release your own assignment or claim. |
| `/help` | Show the available commands. |

Each contributor may have up to **5 active issue claims at a time**. The bot counts both direct GitHub assignments and fallback claims recorded with the `claimed` label. Once you reach the limit, `/assign` will be blocked until you release a claim with `/unassign` or one of your claimed issues is closed. This limit helps distribute work across more contributors.

Please do not claim issues unless you are ready to work on them. Keep the discussion updated and open a pull request that references the issue (for example, `Closes #123`). If your plans change, use `/unassign` so someone else can take it.

The bot only processes commands on open issues, not pull requests. Maintainers can still manage assignments manually.

## Development setup

### Requirements

- Node.js 22 or a version compatible with the repository's CI workflow
- npm
- A Supabase project for database-backed development

### Steps

1. Fork the repository on GitHub and clone your fork:

   ```bash
   git clone https://github.com/<your-username>/DineOS.git
   cd DineOS
   ```

2. Add the upstream repository:

   ```bash
   git remote add upstream https://github.com/bhav-17/DineOS.git
   ```

3. Install dependencies:

   ```bash
   npm ci
   ```

4. Copy the environment template and fill in the values for your own development services:

   ```bash
   cp .env.example .env.local
   ```

   Never use production credentials or commit real secrets. Keep `.env.local` local.

5. Configure a **development-only** Supabase project. Follow the database setup steps in the README and use the SQL migrations in the documented order. Do not run experimental migrations against a production database.

6. Start the application:

   ```bash
   npm run dev
   ```

## Before submitting a pull request

Run the checks relevant to your change:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

All four checks are also run by the GitHub Actions workflow for pull requests targeting `main`.

If a check fails, include the failure and the reason in your pull request description. Do not hide or disable a failing check to get a change merged.

## Branch and commit conventions

Create a focused branch from the latest `main`:

- `feat/short-description` for features
- `fix/short-description` for bug fixes
- `docs/short-description` for documentation
- `test/short-description` for tests
- `refactor/short-description` for refactoring

Use clear commit messages, for example:

- `feat: add menu CSV export`
- `fix: handle expired table sessions`
- `test: cover payment webhook retries`
- `docs: clarify local Supabase setup`

Keep pull requests focused. Avoid unrelated formatting changes, dependency upgrades, or drive-by refactors.

## Code and database guidelines

- Use TypeScript and preserve the project's strict type-safety.
- Follow the existing App Router, service-layer, validation, and error-handling patterns.
- Validate untrusted input at API boundaries; do not trust client-supplied prices, totals, roles, or tenant identifiers.
- Preserve tenant isolation and the existing permission model. Never weaken Row Level Security or authorization checks to make a feature work.
- Keep privileged Supabase credentials server-side. Never expose service-role keys or payment secrets to the browser.
- Treat payment, inventory, order, and table-session mutations as correctness-sensitive. Consider retries, duplicate requests, and concurrent updates.
- For database changes, include a migration where appropriate and explain rollout or data-backfill requirements.
- Add or update tests for changed business logic, authorization, and failure cases.
- Do not add real customer data, credentials, private keys, or production database exports.

## Pull request checklist

- [ ] The change is linked to an issue or its purpose is explained.
- [ ] The pull request is limited to one coherent change.
- [ ] I have tested the change locally.
- [ ] Lint, typecheck, tests, and build pass, or any failure is explained.
- [ ] I have added or updated tests where appropriate.
- [ ] I have updated documentation or environment examples if needed.
- [ ] I have not committed secrets, customer data, or generated build output.
- [ ] Database and tenant-isolation implications have been considered.

## Need help?

If you are unsure where to begin, look for issues labelled `good first issue` or `help wanted`, or ask a question in the relevant issue. Please be respectful and follow the [Code of Conduct](./CODE_OF_CONDUCT.md).
