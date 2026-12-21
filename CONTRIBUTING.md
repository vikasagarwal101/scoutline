# Contributing

Thanks for helping improve Scoutline and the skills marketplace.

## Development setup

```bash
cd packages/scoutline
npm install
npm run build
npm test
```

## Project structure

- `packages/scoutline` contains the CLI package.
- `packages/scoutline/skills/` contains marketplace skills (shipped in the npm package).

## Adding a skill

1. Create a new folder under `packages/scoutline/skills/` using lowercase letters, numbers, and hyphens.
2. Add a `SKILL.md` with YAML front matter (`name`, `description`) and concise instructions.
3. Add any optional resources in `references/`, `scripts/`, or `assets/`.

See `packages/scoutline/skills/scoutline/SKILL.md` for the full format.

## Quality checks

- Keep instructions concise and action-oriented.
- Prefer data-only output formats for CLI examples.
- Validate that all CLI examples work against the current version.

## Pull requests

- Open changes as a pull request against `main`. `main` is protected: it cannot be force-pushed or deleted, and every change needs a pull request.
- CI on a pull request from outside the repository may wait for maintainer approval before it starts.
- A pull request can merge when:
  - the `build-test (24)` check passes,
  - the branch is up to date with `main` (the "Update branch" button does this),
  - it has one approving review, and
  - every review conversation is resolved.
- A commit pushed after approval dismisses that approval, so ask for a fresh review.
- Fill in the pull request template. Update `CHANGELOG.md` under `Unreleased` for behavior changes.
- CI runs the offline suite (`node scripts/run-tests.mjs offline`). The raw suite (`node --test tests/*.test.js`) runs again as part of the release checks.

## Reporting issues

Please use the issue templates in GitHub for bugs or feature requests.
