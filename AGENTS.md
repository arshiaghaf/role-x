# Working on Role-X

- Preserve Role-X’s single purpose: show context from public bios already loaded by X. Do not add background lookups, credentials, telemetry, or new permissions.
- A badge is an unverified claim, not proof of employment. Prefer missing a badge over inventing a role or attaching it to the wrong person.
- Add cases with fictional bios and handles. Do not commit captured X data, screenshots of real accounts, local storage, or release ZIPs.
- Run `npm run check` before handing off changes. For DOM, storage, or settings changes, also exercise the affected Chromium fixture from [CONTRIBUTING.md](CONTRIBUTING.md).
- Keep [Privacy](public/PRIVACY.md) aligned with behavior, keep the package allowlist explicit, and preserve upstream notices. Use descriptive prefixes for branches and commits.
