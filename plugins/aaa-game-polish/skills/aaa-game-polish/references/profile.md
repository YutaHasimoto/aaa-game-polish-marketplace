# Project profile format

A profile is one JSON file plus a few Markdown files in the project's repository, so it evolves with the code. `aaa.py` looks for `.aaa-polish/profile.json`, `Docs/AAA-Polish/profile.json` or `aaa-polish/profile.json`. Text fields take inline text or a path to a `.md` / `.txt` file next to the profile.

## Top level

| Field | Meaning |
| --- | --- |
| `name` | product name used in prompts and notifications |
| `lang` | language for questions, notifications and issue proposals (`ja`, `en`, …) |
| `integrationBranch` | where improvements merge (`develop`) |
| `productionBranch` | never touched by the loop (`main`) |
| `mergeCheckout` | `auto` (the checkout that has the integration branch checked out) or a path |
| `stateRoot` | where state folders go; relative paths resolve from the main checkout. Default `<parent>/<repo>-aaa`. Keep it outside the repo and outside tmp |
| `branchPrefix` | area branches are `<prefix><run>-<area>` |
| `attribution` | fallback commit attribution line (setup's `--attribution` wins) |
| `text.context` | project context and binding rules, given to every agent (see below) |
| `text.commands` | build, test, capture and merge-verification commands, with examples |
| `text.generation` | how generated assets are made (tools, accounts, recipes, quirks); only generation areas get it |
| `text.baselineFailures` | tests that fail on the integration branch itself |
| `text.rubric` | optional rubric override (the default is a generic 8-category AAA rubric) |
| `text.integratedScenes` | what the integrated critic captures |
| `generationCheck` | how an agent checks the generation tool is available |
| `issueTracker` | where open issues live and how to list them (e.g. `GitHub owner/repo: gh issue list -R owner/repo`; labels) |
| `resources` | per-area resources; see below |
| `defaults` | overrides for `maxRounds`, `cap`, `shedCap`, `shedLoad5`, `monitor`, `pass`, `minGain`, `ratchet`, `rootCauseAfter`, `askAfter`, `integratedEvery`, `integratedAtEnd`, `integratedEffort`, `quietLoad`, `holdGraceWaits` |
| `notify` | `{onPass, onMerge, onQuestion, onRunEnd}` booleans (all true by default) |
| `areas` | the area catalog |

## Areas

```json
{
  "key": "hud",                 // short, lowercase; used in branch, file and scene names
  "ja": "冒険中のHUD",           // display name in the profile's language
  "title": "Adventure HUD",
  "priority": 0,                // lower runs first when slots are scarce
  "effort": "high",             // implementer effort (critics are always max)
  "generation": false,          // true: produces generated assets and gets text.generation
  "onHold": false,              // true: listed but never run until the user lifts it
  "startAfter": [],             // area keys that must finish first in the same run
  "owns": "...",                // paths and globs this area may change
  "notOwned": "...",            // who owns the neighbouring things
  "scenes": "...",              // what to capture: scene names or prefixes, zooms, video
  "standards": "...",           // evergreen AAA standards for this area
  "criticExtra": "...",         // extra critic procedure (e.g. listen-free audio checks)
  "codePrefix": "HUD",          // new files and top-level names start with this
  "scenePrefix": "hud-",        // new showcase/test scenes use this prefix, in the area's own list
  "simulators": [{"suffix": "hud", "deviceType": "...", "runtime": "...", "label": "main device"}]
}
```

The block above is illustrative: real JSON has no comments. Required: `key`, `title`, `owns`, `notOwned`, `scenes`.

Ad-hoc feature areas (setup's `--extra-areas`) use the same fields plus `inherits` (a profile area key). Fields left out (`standards`, `criticExtra`, `effort`, `generation`, `priority`, `codePrefix`, `scenePrefix`, `simulators`) come from that area, so feature runs reuse its simulator and rules. Their keys must differ from profile keys.

Per-run goals and issues are not in the profile. The orchestrator proposes them in each run's up-front questions and passes them as `goals.json`.

## Designing areas

- **Split by ownership of code paths**, not by feature names. Every file a polish round would plausibly touch should have exactly one owner. Shared files (a root view, a design system, a renderer) get one owner; others may add only "small documented hooks". This is what keeps parallel areas from colliding and lets critics judge only what an area can fix.
- **6–10 areas for a whole product.** Fewer means huge areas that never pass; more overloads the host and multiplies seams.
- **Keep asset generation in its own areas** (2D art, 3D models, audio). They depend on external tools and have different checks. Other areas request assets from them through `requests/`.
- **Give each area a `codePrefix` and a `scenePrefix`**, so new names never collide when all branches merge into one codebase.
- **Scenes should be reproducible**: a showcase or debug launch that puts the product into a given state, deterministic enough for before/after comparisons. Prefer scene-name prefixes over long lists so new scenes are picked up.
- **Standards** are the evergreen rules: frame budget, scale, layout rules the user fixed, which design choices are final. Things that change per run (new features, issue numbers) belong in the run's goals.
- **On hold**: an area whose code is not in the integration branch yet, or that the user parked.

## text.context: what to put in

- What the product is, platform and stack, repository layout, where commands run.
- The art bible and reference sheets (paths), the reference bar (which titles count as AAA here).
- Binding rules from the user (no balance changes, no code-made substitutes for generated assets, wording rules, product rules such as an iPad layout policy).
- Environment quirks (toolchain variables, simulator naming rules, how to inspect video without ffmpeg, …).
- How to measure performance and what counts as a stall.

Keep it factual and current. Agents treat it as binding, so remove stale rules when the code changes.

## Resources

`resources.type` is `ios-simulator` or `none`.

- **`ios-simulator`:** the profile supplies:
  - `developerDir`, `namePrefix`, `deviceType`, `runtime`;
  - optionally `shared.merge` and `shared.integration`, each a list of `{suffix, deviceType, runtime, label}`.

  Setup finds simulators by exact name (`<namePrefix> <suffix|area>`) and creates them if they are missing. They are reused across runs.
- **`none`:** set `resources.text` (an `{area: text}` map) or `resources.defaultText` to describe ports, devices or accounts per area.

## Minimal example

```json
{
  "name": "Example", "lang": "en", "integrationBranch": "develop", "productionBranch": "main",
  "text": {"context": "context.md", "commands": "commands.md"},
  "resources": {"type": "none", "defaultText": "dev server on port 3000 + <area index>"},
  "areas": [
    {"key": "onboarding", "title": "Onboarding", "owns": "src/onboarding/**", "notOwned": "everything else", "scenes": "npm run storybook -- onboarding/*", "standards": "60 fps, WCAG AA contrast"}
  ]
}
```
