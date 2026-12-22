# Contributing to Role-X

You don't need an X login to develop or test the extension. Please use fictional bios and handles for examples; don't submit screenshots of real accounts, raw page responses, cookies or local storage dumps.

## Where to start

- **Wrong or missing badge:** start in `src/core/`. Give the smallest example that produces the wrong result and add a nearby test. Include a counterexample that should **not** match, especially for former roles, negation, and unrelated mentions.
- **Badges appearing on the wrong post:** inspect `src/content/`. X can reuse an element for another person. Test navigation and reused rows, not only the initial render.
- **X changes its layout:** keep classic and redesigned page fixtures separate. Derive selectors from the page structure, not transient class names or real profile data. A badge needs both a clear owner and supported bio evidence. If either is missing, render nothing rather than guessing.
- **Observations or settings:** `src/passive/` reads supported public data already loaded by the page; `src/shared/` contains shared settings and display helpers. Preserve the local-only data model. Keep [Privacy](public/PRIVACY.md) accurate when those behaviors change.

## Check a change

Use the Node.js 26 patch pinned in `.node-version` (the same one CI uses). After `npm ci --ignore-scripts`, run `npm run check` to typecheck, test, and build. The browser checks use local, synthetic pages. Install the Chromium version matching the project's Playwright dependency, then run the checks against the freshly built extension:

```sh
npx --no-install playwright install chromium
npm run test:browser
npm run test:extension
npm run test:feed
npm run test:context
```

On Linux, use `npx --no-install playwright install --with-deps chromium` if system dependencies are missing.

If testing changes by hand, load `dist/` using the [source install steps](README.md#install-from-source). To create a ZIP, run `npm run package`; it runs the main checks and packages only the extension's runtime files. Packaging also requires the `zip` command. Checked-in icons are ready to build; regenerating them from the original PNG is optional.

## Opening a change

Use a descriptive branch and commit (for example, `fix/former-role-badge` and `fix: skip former roles in bio badges`). Describe what the user sees before and after, and list the checks you actually ran. For potential security or privacy issues, follow [Security](SECURITY.md) rather than including sensitive material in a public issue.
