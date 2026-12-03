# Contributing to Nanocoder Desktop

Thanks for your interest in Nanocoder Desktop. Contributors of every skill level are welcome: code, documentation, design, testing and triage all count. The project is pre-v0.1, so most of the work right now is building the first version.

## Code of Conduct

Everyone taking part follows the Nano Collective [Code of Conduct](https://docs.nanocollective.org/collective/organisation/community). For anything about paid contribution, see the [Economics Charter](https://docs.nanocollective.org/collective/organisation/economics-charter). Neither is restated here.

What reviewers look for before merging is written up once for every Nano Collective project in [MAINTAINING.md](https://github.com/Nano-Collective/.github/blob/main/MAINTAINING.md).

## Finding work

- **Work list.** [Issue #17](https://github.com/Nano-Collective/nanocoder-desktop/issues/17) lists every phase of the [roadmap](planning/roadmap.md). Comment on it to claim a phase before you start, so two people do not build the same thing.
- **Open decisions.** Issues labelled `question` hold decisions still being made. Read the relevant one before building anything that depends on it.
- **The plan.** The [planning set](planning/index.md) covers scope, architecture, security and each feature. [DESIGN.md](DESIGN.md) covers how the app looks.

Each roadmap phase has a "Build" checklist and a "Results we want" checklist. A phase is done when every result is verified.

## Development setup

The scaffold (roadmap phases S.1 to S.5) is in place, and the technical gate has started: the app can open a project folder, ask before trusting it, start Nanocoder there over ACP, open a session in `normal` mode, run a turn and ask before a protected tool runs. Features arrive from Milestone 1.

### Prerequisites

- Node.js 22.16 or newer.
- pnpm 11, through Corepack.
- Git.
- Nanocoder 1.32.0 or newer, for `pnpm dev`. Install it globally and the app finds `nanocoder` and `node` on your `PATH`, or point it at one with `NANOCODER_DESKTOP_CLI=/absolute/path/to/nanocoder/dist/cli.js`, and at a Node.js with `NANOCODER_DESKTOP_NODE`. A packaged app does not look at your `PATH`: it runs the Nanocoder and Node.js it ships, unless you set those two variables.
- To open your Nanocoder checkout as a project, do not use a `nanocoder` linked to that same checkout with `npm link`: the desktop refuses an agent inside the project it opens. Point `NANOCODER_DESKTOP_CLI` at a build in another folder instead, as [Setup](docs/getting-started/setup.md#a-nanocoder-inside-the-project) describes.
- On Linux only: Python 3, `make` and a C++ compiler, because `node-pty` has no prebuilt Linux binary and builds from source.

### Setup steps

```bash
git clone https://github.com/Nano-Collective/nanocoder-desktop.git
cd nanocoder-desktop
corepack enable
pnpm install
pnpm test:all
```

When updating an existing checkout from tar 7 to tar 8, move `node_modules` aside before running `pnpm install --frozen-lockfile`. pnpm 11.0.9 can skip the native build tool patches during an in-place install.

Then:

```bash
pnpm dev          # run the app, rebuilding on change
pnpm test:e2e     # build, then drive the app with Playwright
pnpm package:dir  # build an unpacked app for your platform in release/
node scripts/smoke-packaged.mjs  # start that app and run a turn with its bundled runtime
```

`pnpm package:dir` first stages the runtime the app ships: the pinned Node.js (checksum verified) and the pinned Nanocoder with its locked dependencies (`pnpm prepare:runtime`, about 400 MB in `.cache/runtime`). It needs network access and `npm` the first time.

Electron downloads its binary the first time it runs. On Linux without a display, run the end-to-end tests under `xvfb-run`.

## Testing

`pnpm test:all` is the single gate, the same as every Nano Collective TypeScript project. It runs `pnpm test:release`, then `pnpm test:audit`:

- `pnpm test:format`: format check with Biome
- `pnpm test:types`: type check with `tsc --noEmit`
- `pnpm test:lint`: lint check with Biome
- `pnpm test:ava`: the AVA test suite
- `pnpm test:knip`: unused files, exports and dependencies
- `pnpm test:audit`: dependency audit at high severity and above. An advisory with no fix fails it until it is fixed or ignored by id, so nothing is ignored silently. The release workflow runs `pnpm test:release` without it, so an advisory published after the Version Packages pull request merges cannot stop that release. The Dependency Audit workflow runs it on every push to `main` and every day, and opens an issue when it fails
- `pnpm test:security`: Semgrep, if installed

Tests use AVA through `tsx`, live in `.spec.ts` files beside the code they test, and run serially. End-to-end tests live in `e2e/`, use Playwright against the built app, and run with `pnpm test:e2e`, separately from `pnpm test:all`. ACP integration tests are `*.acp.ts` files run with `pnpm test:acp` against a real Nanocoder build, whose `dist/cli.js` path goes in `NANOCODER_CLI`. Use a build of Nanocoder `main` with the ACP directory trust check. The tests keep Nanocoder's configuration in a temporary folder, so yours is never touched, and they use a scripted model provider, so no API key is needed. Coverage is measured with c8, with an 80% line floor that cannot drop. The full strategy, including cross-platform and end-to-end tests, is in [`planning/testing-strategy.md`](planning/testing-strategy.md).

## Coding standards

- **Strict TypeScript.** Avoid `any`. Import from `source/` through the `@/` alias.
- **Privileged work stays in the main process.** The renderer gets data, never a capability, and every IPC method validates its input and its sender.
- **No transcripts on disk.** The desktop never stores chat messages, file contents, tool results or Nanocoder's stderr.
- **No shells.** Processes start from an absolute path with an argument array.
- **Formatting** is handled by Biome. Do not disable a lint rule without a comment saying why.
- **Writing** follows the [Brand Guidelines](https://docs.nanocollective.org/collective/organisation/brand), including British spelling in docs and UI text.

The rules behind these are in [`planning/security.md`](planning/security.md).

## Where this project differs from the Nano Collective defaults

The defaults are in [Stack Suggestions](https://docs.nanocollective.org/collective/projects/stack-suggestions) and [Project Infrastructure](https://docs.nanocollective.org/collective/projects/project-infrastructure). An Electron app needs a few things they do not cover, agreed in [#3](https://github.com/Nano-Collective/nanocoder-desktop/issues/3):

| Area | Here | Why |
|---|---|---|
| Build | `electron-vite`, output in `out/` | Electron needs separate main, preload and renderer builds |
| Packaging | `electron-builder`, installers on GitHub Releases, not npm | It is a desktop app, not a package |
| End-to-end tests | Playwright, against a test build with the `nodeCliInspect` fuse on | The shipped build turns that fuse off |
| Native modules | `node-pty`, built from source on Linux | The terminal needs a real PTY |
| Spec files | Linted by Biome | Nanocoder and Nanotune exclude them; we want security tests linted too |
| CI | Local macOS, Windows, ACP integration and packaging jobs beside the shared Linux checks, advisory at first ([#10](https://github.com/Nano-Collective/nanocoder-desktop/issues/10)) | The app must work on all three platforms |
| Visual identity | The designer-approved neutral-black/refined-light palette in hex, dark first with a full light theme, set in Fira Code ([`DESIGN.md`](DESIGN.md)), instead of the Tokyo Night default in OKLch ([#11](https://github.com/Nano-Collective/nanocoder-desktop/issues/11)) | The revision-4 mockup and user approval are recorded in `DEC-40`. Tokyo Night in Nanocoder is dark only and its muted ink is below AA on its base, so it could not meet the text contrast target in both themes |

The visual identity is the designer's call. `DESIGN.md` is the source for every colour, type and spacing value; change them there, not in code.

## Commit messages

- `feat: <description>`: new feature
- `fix: <description>`: bug fix
- `mod: <description>`: change to existing behaviour
- `chore(deps): <description>`: dependency update
- `docs: <description>`: documentation only
- An optional scope goes in brackets, as in `feat(terminal): ...`
- Lowercase, imperative mood, no trailing full stop

## Pull requests

- Keep each pull request to one phase, or one fix.
- Say which roadmap phase it belongs to and which requirement IDs it covers (for example `CHAT-04`).
- Run `pnpm test:all` before opening it.
- Add a changeset (`pnpm changeset`) for user-facing changes. Docs-only changes and chores need none.
- If it changes a decision, update [`planning/decisions.md`](planning/decisions.md) in the same pull request.
- If it changes the structure, commands or conventions, update [`AGENTS.md`](AGENTS.md) in the same pull request.

## Release process

Contributors never bump versions or edit the changelog by hand; that is a maintainer task. Versions are managed with [changesets](https://github.com/changesets/changesets) in `alpha` prerelease mode: changesets build up on `main`, a bot keeps a Version Packages pull request open, and merging it starts a release. The planned stages are in [#13](https://github.com/Nano-Collective/nanocoder-desktop/issues/13) and [`planning/release-and-distribution.md`](planning/release-and-distribution.md).

## Questions

Ask in [Discord](https://discord.gg/ktPDV6rekE) or open an issue.
