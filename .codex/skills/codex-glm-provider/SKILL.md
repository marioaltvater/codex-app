---
name: codex-glm-provider
description: Use when configuring, debugging, rebuilding, or preserving Mario's Codex Desktop GLM 5.1/Z.ai custom model provider integration, including provider switching in the Codex app, LiteLLM/relay compatibility, config.toml provider profiles, and avoiding ChatGPT-account unsupported-model errors.
metadata:
  short-description: Codex Desktop GLM/Z.ai provider setup
---

# Codex GLM/Z.ai Provider

This skill documents the working GLM 5.1 setup for Mario's personal Codex Desktop fork.

## Core rule

Never make GLM the top-level default in `/home/mario/.codex/config.toml`.

Keep global/default Codex on OpenAI:

```toml
model = "gpt-5.5"
model_reasoning_effort = "medium"
model_provider = "openai"
```

Use GLM only through a custom provider/profile:

```toml
[model_providers.glm-relay]
name = "Z.ai"
base_url = "http://100.79.236.50:4000/v1"
wire_api = "responses"
supports_websockets = false

[profiles.glm51]
model_provider = "glm-relay"
model = "glm-5.1"
model_reasoning_effort = "none"
model_context_window = 200000
model_catalog_json = "/home/mario/.codex/glm-relay-models.json"
```

If top-level `model_provider = "glm-relay"` or `model = "glm-5.1"` leaks into defaults, ChatGPT-account Codex/iOS can fail with:

```json
{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The 'glm-5.1' model is not supported when using Codex with a ChatGPT account."}}
```

## Official route

Use Codex custom model providers, not an OpenAI model-list hack.

Relevant official docs:

- https://developers.openai.com/codex/config-advanced#custom-model-providers
- https://developers.openai.com/codex/auth#alternative-model-providers
- https://developers.openai.com/codex/config-advanced#oss-mode-local-providers

Important interpretation:

- `openai` is a reserved provider id.
- Custom providers live under `[model_providers.<id>]`.
- Switching must change `model_provider`, not just `model`.
- A relay can expose an OpenAI-compatible `/v1/responses` endpoint.
- Do not inject GLM into the OpenAI model list; that routes GLM through the ChatGPT/OpenAI account path and fails.

## What was changed in the personal fork

Main file:

`/home/mario/Repositories/Personal/codex-app/desktop/scripts/assemble-codex-runtime.mjs`

The fork patches the packaged desktop web assets during runtime assembly. The relevant patches are:

- `patchCodexModelSettingsBundle(...)`
- `patchCodexProviderSwitcherBundle(...)`

The model settings patch does four things:

- Exposes provider metadata from config into composer model settings: `model_provider`, `model_providers`, and `profiles`.
- Preserves provider metadata when an active conversation overlays next-turn model settings.
- Extends `setModelAndReasoningEffort` to accept a third argument: provider id.
- Persists provider switches through `batch-write-config-value`, writing `model`, `model_reasoning_effort`, and `model_provider`.

The provider switcher patch does three things:

- Removes the old bad GLM-as-OpenAI-model injection.
- Adds a `Provider` submenu to the composer intelligence dropdown.
- Lists OpenAI plus custom providers derived from config/provider/profile metadata.

The key behavior: selecting `Z.ai` must write:

```toml
model_provider = "glm-relay"
model = "glm-5.1"
model_reasoning_effort = "none"
```

for the active profile/config scope, not as an OpenAI model.

## How the nice Provider menu was added

The visible menu is not a native Codex feature in this build. It is injected into the bundled composer renderer during `app.asar` assembly.

The relevant bundled composer component is the intelligence dropdown. In the minified bundle this shape was patched:

```js
function AR(e) { ... }
```

`AR` builds the top-level intelligence menu:

```text
Intelligence
Low
Medium
High
Extra High
GPT-5.5
Speed
```

The stock model submenu is a separate function:

```js
function jR(e) { ... }
```

`jR` renders the model flyout such as `GPT-5.5`, `GPT-5.4`, and `Other models`.

The fork injects a new helper before `jR`:

```js
function CodexProviderOptions(modelSettings) { ... }
function CodexProviderSwitcher(props) { ... }
```

`CodexProviderOptions(...)` builds the provider list:

- Always includes OpenAI:

```js
{ id: "openai", name: "OpenAI", model: "gpt-5.5", reasoningEffort: "medium" }
```

- Reads custom provider metadata from:

```js
modelSettings.modelProviders
modelSettings.profiles
modelSettings.modelProvider
```

- For `glm-relay`, it finds the profile with:

```toml
model_provider = "glm-relay"
model = "glm-5.1"
model_reasoning_effort = "none"
```

- It uses `[model_providers.glm-relay].name` as the display label, so this config:

```toml
[model_providers.glm-relay]
name = "Z.ai"
```

produces this UI:

```text
Provider
OpenAI
Z.ai
```

`CodexProviderSwitcher(...)` renders the flyout using the existing menu primitives:

```js
Pc.FlyoutSubmenuItem({
  label: "Provider",
  children: [
    Pc.Title("Provider"),
    Pc.Item("OpenAI"),
    Pc.Item("Z.ai")
  ]
})
```

The selected provider gets the same checkmark icon Codex already uses for selected models/reasoning:

```js
RightIcon: selected ? hl : void 0
```

The provider flyout is inserted into the top-level intelligence menu between reasoning effort and model selection:

```text
Intelligence
Low
Medium
High
Extra High
Provider
GPT-5.5
Speed
```

The patch also increases the compiler memo cache size for `AR` because the injected JSX adds new memoized values:

```js
function AR(e){let t=(0,$.c)(92), ...}
```

Without the cache-size patch, the injected menu can collide with existing React compiler cache slots.

When a provider is selected, the injected item calls the existing model settings setter with a third argument:

```js
await setModelAndReasoningEffort(provider.model, provider.reasoningEffort, provider.id)
```

That third argument is the key part. The model settings bundle was patched so the setter accepts:

```js
async (model, reasoningEffort, providerId = null) => { ... }
```

and writes:

```toml
model = "glm-5.1"
model_reasoning_effort = "none"
model_provider = "glm-relay"
```

via:

```js
batch-write-config-value
```

This is why the menu works as a real provider switch instead of merely changing the visible model label.

## Known working relay

Current GLM relay base URL:

```text
http://100.79.236.50:4000/v1
```

Known checked surfaces:

- `GET /v1/models`
- `POST /v1/responses`
- response streaming
- function-call/tool-call compatibility shape

Do not store API keys in this skill.

## Build and install workflow

From the personal fork:

```bash
cd /home/mario/Repositories/Personal/codex-app
mkdir -p /home/mario/.cache/codex-build-tmp
TMPDIR=/home/mario/.cache/codex-build-tmp rtk ./.codex/skills/codex-linux-rpm-update/scripts/update.sh prepare
```

Install the produced RPM only when explicitly requested:

```bash
rtk /home/mario/Repositories/Personal/secure-askpass/agent-sudo rpm -Uvh --replacepkgs /home/mario/Repositories/Personal/codex-app/desktop/out/make/rpm/x64/codex-desktop-26.429.61741-1.x86_64.rpm
```

Restart only the Electron desktop process, not arbitrary Codex backend/proxy processes:

```bash
rtk proxy bash -lc 'nohup bash -lc '\''pkill -TERM -u mario -x Codex 2>/dev/null || true; sleep 2; exec env XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus ELECTRON_OZONE_PLATFORM_HINT=wayland /usr/lib/codex-desktop/Codex --ozone-platform=wayland'\'' >/home/mario/.codex/codex-desktop-restart.log 2>&1 &'
```

If launching without killing:

```bash
rtk proxy bash -lc 'setsid -f env XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 DISPLAY=:0 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus ELECTRON_OZONE_PLATFORM_HINT=wayland /usr/lib/codex-desktop/Codex --ozone-platform=wayland >/home/mario/.codex/codex-desktop-restart.log 2>&1'
```

## Failure modes and fixes

`Provider` submenu missing:

- Check whether composer receives `modelProviders` and `profiles`.
- Active conversations can drop metadata if the next-turn model overlay constructs a new object without spreading existing model settings.
- The fix was to preserve provider metadata in conversation overlay objects.

Provider submenu appears but selecting `Z.ai` does nothing:

- Check whether the persistence patch matched the current `use-model-settings-*` bundle.
- The failing variant still called `set-default-model-config-for-host`, which cannot write `model_provider`.
- The fix was adding a bundle-specific replacement that calls `batch-write-config-value`.

`openai GLM 5.1` appears in the composer:

- That is the bad state.
- It means GLM is being presented as an OpenAI model instead of a custom provider.
- Remove GLM from OpenAI model-list injection and use provider switching.

iOS or ChatGPT-account Codex errors on `glm-5.1`:

- Check top-level `/home/mario/.codex/config.toml`.
- Top-level defaults must remain OpenAI.
- GLM belongs only in `[profiles.glm51]` and `[model_providers.glm-relay]`.

Menu still says `GLM Relay` after changing config name to `Z.ai`:

- The running desktop app may have cached config data.
- Relaunch Codex Desktop or start a fresh composer/thread after config reload.

## Current desired UX

Composer intelligence dropdown:

```text
Provider
OpenAI
Z.ai
```

OpenAI remains the default provider. Selecting `Z.ai` switches the actual provider to `glm-relay` and model to `glm-5.1`.
