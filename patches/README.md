# Why CodePi patches pi

`patch-package` applies `@earendil-works+pi-coding-agent+<version>.patch` on
`postinstall`. The patch exists only for what upstream pi still lacks for an
embedding host. Each section below says what a hunk does, why CodePi needs it,
who consumes it, and **what upstream change would make it unnecessary**. The
automated pi upgrade (`.github/workflows/pi-upgrade.yml`) reads this file to
decide whether a hunk can be dropped, so keep it current.

`src/__tests__/sdk-patch.test.ts` asserts every hunk below against the
installed tree and the patch text. Change both together.

## Rules for carrying the patch forward

- Keep the same intent, nothing more. A hunk that no longer applies is
  re-applied by hand on the new version and the patch is regenerated with
  `npx patch-package @earendil-works/pi-coding-agent --exclude '^$'`.
- **`package.json` hunk:** patch-package leaves `package.json` changes out of a
  regenerated patch by default (`--exclude` defaults to `package\.json$`). The
  `--exclude '^$'` above keeps it. Whatever the command, check that the
  regenerated patch still contains the `"require": "./dist/index.js"` hunk.
- The filename carries the version, so every bump renames the patch
  (`scripts/pi-bump.mjs` does this).
- If upstream now does what a hunk does, drop only that hunk, update this file,
  and name the upstream change (version and changelog entry) in the CHANGELOG.

## Hunks

### 1. `baseToolsOverride` on `createAgentSession` (`dist/core/sdk.js`, `dist/core/sdk.d.ts`)

- **What:** declares `baseToolsOverride?: Record<string, Tool>` on
  `CreateAgentSessionOptions` (plus the `Tool` type import, which upstream does
  not bind in `sdk.d.ts`), forwards it to `AgentSession`, and derives
  `defaultToolNames` from its keys, so `+name`/`-name` tool modifiers apply on
  top of the host's tools.
- **Why:** CodePi replaces pi's built-in tools (bash, read, edit, …) with
  VS Code-backed versions. `AgentSession` already accepts `baseToolsOverride`,
  but the SDK entry point neither declares nor forwards it.
- **Consumers:** `src/extension.ts`, `src/extensions-view.ts`,
  `src/tools/index.ts`, `src/tools/wrap-tool.ts`, `src/tools/bash.ts`.
- **Obsolete when:** `createAgentSession` accepts and forwards
  `baseToolsOverride` (or an equivalent public option) and seeds the default
  active tool set from it.

### 2. Prompt metadata and renderers in `createToolDefinitionFromAgentTool` (`dist/core/tools/tool-definition-wrapper.js`)

- **What:** passes `promptSnippet`, `promptGuidelines`, `renderShell`,
  `renderCall` and `renderResult` through when an `AgentTool` is wrapped into a
  tool definition.
- **Why:** without it, CodePi's override tools lose their system-prompt text and
  their TUI rendering.
- **Consumers:** `src/tools/wrap-tool.ts`, `src/context-tools.ts`,
  `resources/extensions/codepi-context.ts`, `resources/extensions/codepi-task.ts`.
- **Obsolete when:** upstream copies these fields itself.

### 3. Startup hints skip unbound keys (`dist/modes/interactive/interactive-mode.js`)

- **What:** leaves a startup hint out when its keybinding resolves to no key.
- **Why:** CodePi unbinds actions a VS Code webview cannot support (suspend,
  exit). Upstream would show the hint's description with an empty key.
- **Consumers:** the keybinding overrides in `src/extension.ts`
  (see `src/__tests__/keybinding-overrides.test.ts`).
- **Obsolete when:** upstream filters hints whose keybinding has no key.

### 4. Host clipboard hook (`dist/utils/clipboard.js`)

- **What:** `copyToClipboard` calls `globalThis.__piHostClipboardWrite(text)`
  when a host has registered it, instead of native tools or OSC 52.
- **Why:** inside VS Code (including remote hosts) neither native clipboard
  tools nor OSC 52 reach the user's clipboard; `vscode.env.clipboard` does.
- **Consumers:** `src/host-clipboard.ts`, `resources/extensions/bash-bridge.ts`,
  `resources/extensions/codepi-bash.ts`
  (see `src/__tests__/host-clipboard.test.ts`).
- **Obsolete when:** upstream offers a public way for a host to supply the
  clipboard writer.

### 5. CommonJS `require` export condition (`package.json`)

- **What:** adds `"require": "./dist/index.js"` to the `"."` entry of the
  exports map.
- **Why:** the extension host bundle is CommonJS (`esbuild.mjs`, `format:
  "cjs"`) with pi as an external, so it loads pi through `require`. Without the
  condition, resolution fails at activation.
- **Obsolete when:** upstream's exports map has a `require` or `default`
  condition for `"."`.
