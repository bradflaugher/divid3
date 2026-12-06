## What & why

<!-- What does this change, and why? Link any issue it closes. -->

## Checklist

- [ ] `npm run lint` and `npm run test:unit` pass locally
- [ ] Routing or UI changes have a Playwright and/or unit test
- [ ] `search-embeddings.json` regenerated if `scripts/search_phrases.json` changed (cache busting is automatic at deploy time)
- [ ] No new runtime dependencies; new dev-only top-level files are excluded in `deploy.yml`
- [ ] Docs (`README.md` / `AGENTS.md`) updated if behavior changed
