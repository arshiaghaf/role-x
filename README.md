<p align="center">
  <img src="assets/role-x-dark-1024.png" width="96" alt="Role-X icon">
</p>

<h1 align="center">Role-X</h1>

Role-X is a Chrome extension that adds company and role badges beside people on X, so you get the context without opening their profile. It uses public bios X has already loaded and shows the company’s logo when its avatar is available. Bio-based badges reflect self-described roles, not verified employment.

<img src="docs/screenshots/role-x-on-x-light.png" width="640" alt="On a public X post by Wojciech Zaremba, Role-X places the OpenAI logo and Co-Founder label beside his handle.">

*Role-X on a [public X post](https://x.com/woj_zaremba/status/2134614694430449913). The badge reflects a self-described role, not an endorsement.*

## Install from source

**You need:** Chrome 111 or newer, and [Node.js 26](https://nodejs.org/en/download) (26.15.1 or newer in the 26.x line) with npm. Role-X doesn't need its own account, API key, or server.

1. Download this repository with **Code → Download ZIP** and extract it, or clone it with Git. Open a terminal in the extracted or cloned folder (the one with `package.json`).
2. Run:

   ```sh
   npm ci --ignore-scripts
   npm run build
   ```

   A successful build creates `dist/` in that folder. You should see `dist/manifest.json`.
3. In Chrome, type `chrome://extensions` in the address bar. Turn on **Developer mode**, click **Load unpacked**, and select **dist**, not the repository root.
4. Open Role-X from Chrome’s Extensions menu. Read the disclosure and choose **Enable Role-X**, then refresh any open X tabs. After rebuilding later, click **Reload** on the Role-X extension card, then refresh X again.

## Set up with a coding agent

Open this repository in your coding agent or give it the repository URL, then paste:

```text
Set up Role-X in this checkout.
If it isn’t already local, clone the repository URL I gave you.
Use the Node.js version in .node-version.

Run npm ci --ignore-scripts, then npm run check.
Confirm that dist/manifest.json exists and names Role-X.
Give me the absolute path to dist/ and report any failed checks.

Explain how to load that folder in Chrome and find the
first-run disclosure. Leave installation and the choice
to enable Role-X to me.

Don't request credentials, sign in to X, use my browser
profile, or publish anything.
```

`npm run check` typechecks, runs the unit tests, and builds the unpacked extension. For isolated browser tests and ZIP packaging, see [Contributing](CONTRIBUTING.md). Those tests use synthetic pages and don't require an X login.

## Using Role-X

Hover or click a badge for details. You can also focus it and press Enter. **Observed** is when Role-X saw the information, not when someone started a job. In the toolbar popup, you can pause the extension or hide role text. Pausing stops new observations without erasing saved data or resetting your opt-in. **Clear bios** removes saved bios and related image and identity records.

If a badge is missing, make sure Role-X is enabled and try refreshing. An ordinary badge needs both a clear author and a supported public bio. Role-X skips former roles and unclear claims rather than guessing. Automated fixtures cover both the classic and redesigned X layouts, but actual coverage depends on what X exposes.

## Privacy

Role-X starts off until you choose **Enable Role-X** in its popup or options, including after an update from a build that did not ask for consent. Before you opt in, Role-X does not process public profile data from X pages or add it to its caches. Parsing and storage stay on your device. There are no background profile lookups or analytics. The browser may request an image from X when showing an avatar. Role-X stores up to 500 bio entries for up to seven days. See [Privacy](public/PRIVACY.md) for image requests, retention, and data controls.

## Credits and license

See the [MIT license](LICENSE), [third-party notices](public/THIRD-PARTY-NOTICES.txt), and [asset notes](public/ASSET-NOTICES.md). Role-X is independent and not affiliated with X. Role-X adapts parts of [X-Posed](https://github.com/xaitax/x-account-location-device) by Alexander Hagenah. 
