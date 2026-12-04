# Contributing

Thanks for helping. A few rules keep the project healthy and legally clean:

- One pull request per change, branched from `main`. Use conventional commits (`feat:`, `fix:`,
  `docs:`, `test:`, `chore:`).
- Run `npm run lint`, `npm run format:check`, `npm test` and `npm run test:e2e` before pushing.
- Read [TRADEMARKS.md](TRADEMARKS.md). Never commit vendor icons or logos.
- Contributions are accepted under the Apache License 2.0 (see LICENSE), per section 5 of the
  license.

## Translations

UI strings live in `packages/app/src/i18n/<lang>.ts`, one file per language, typed against
`en.ts`. Corrections from native speakers are very welcome. Keep `{{placeholders}}` unchanged and
keep product names (Terraform, Mermaid, AWS…) untranslated. Right-to-left languages are marked
`rtl: true` in `packages/app/src/i18n/index.ts`.

## Accessibility checks

`packages/app/e2e/a11y.spec.ts` runs [axe-core](https://github.com/dequelabs/axe-core) on the main
screen, the command palette, the inspector, the Mermaid preview and the Hebrew (right-to-left) UI,
in both themes, as part of `npm run test:e2e`. Any `serious` or `critical` violation fails the run.
To run only these checks: `npm run test:e2e -w @opsdraw/app -- a11y`. Set `E2E_PORT` to serve the
build on another port than 4173 (for example when several checkouts run at once).

Fix a violation rather than hide it. When a fix has to wait, add the rule id to `KNOWN_EXCEPTIONS`
at the top of the spec with the selector it applies to, why it is accepted and the issue that
removes it, and delete the entry when that issue lands.
