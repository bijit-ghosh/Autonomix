# Contributing

Use Node.js 24+ and install dependencies with `npm ci`. Run `npm run dev` for the console and API. Read [repository structure](docs/REPOSITORY_STRUCTURE.md), [architecture](docs/ARCHITECTURE.md), and [financial behavior](docs/HOW_IT_WORKS.md) first.

Before submitting code:

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Keep changes reviewable and describe the user-visible behavior, financial or permission implications, and validation. Never commit credentials, private keys, runtime databases, or live customer data. Preserve the explicit simulation labels. New external execution or financial integrations must include policy enforcement and reconciliation design, rather than silently replacing sandbox behavior.

Commit and push completed, validated milestones as development proceeds. Use feature branches and pull requests for subsequent changes so CI results and reviews remain attached to the implementation. Do not force-push shared history.
