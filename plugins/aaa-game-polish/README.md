# aaa-game-polish

Claude Code plugin that raises a game or app, as a whole or one feature, to AAA quality.

It runs a split loop:

- **Implementers**, one per area per round, fix the last verdict's blockers and capture their own evidence.
- **Critics** at max effort judge each area independently and default to fail (pass = score ≥ 90 with 0 blocking).
- A **merger** ratchet-merges any round that beats the area's last merged score into the integration branch.
- An **integrated critic** judges the whole product every few merges and at the end.
- Blockers that survive a root-cause round become held questions for the user while other areas keep working.

## Use

Ask for it in plain words, for example "AAAクオリティ化して", "インベントリ画面だけAAA化", "polish the onboarding flow", or "continue the last AAA pass". The skill `aaa-game-polish:aaa-game-polish` triggers on those.

Before anything starts, the skill asks every open question at once (areas, goals, limits, notifications) and shows you the plan.

## Requirements

- Claude Code with the Workflow tool (multi-agent orchestration).
- `python3` and `git`.
- A project profile in the repository: `.aaa-polish/profile.json`, `Docs/AAA-Polish/profile.json` or `aaa-polish/profile.json`. If there is none, the skill writes one with you first (format: `skills/aaa-game-polish/references/profile.md`).
- Optional: Xcode command line tools, for projects whose profile uses iOS simulators.

Run state lives outside the repository (the profile's `stateRoot`, default `<parent>/<repo>-aaa`), so updating or reinstalling the plugin does not touch it.

## What it runs, changes and sends

The plugin has no hooks, MCP servers or background processes. Everything below happens only after you ask for an AAA pass, and runs as you, through Claude Code's own tools and permission prompts.

**Local commands (`scripts/aaa.py`)**
- `git`: lists worktrees and branches, creates one worktree and branch per area (`<branchPrefix><run>-<area>`, cut from your integration branch), and makes a WIP commit in an area worktree when you stop a run.
- `xcrun simctl` (only when the profile uses `ios-simulator` resources): finds or creates one dedicated simulator per area, shuts down the run's simulators when you stop it and, with `stop --delete-created`, deletes the ones the run created. Simulators it did not create are never deleted.
- `sysctl -n vm.loadavg`: reads the host load for `status`.
- Writes files only to the state folder: notes, verdicts, evidence, questions, answers, `args.json`, `run.json`, `ledger.jsonl` and `SUMMARY.md`. It refuses a state folder inside a checkout or in a temporary folder.

**Agents started by the workflow (`workflow/aaa-game-polish.js`)**
- Implementer and critic agents edit, build, test and capture screenshots in their own area worktree, using the build, test and capture commands from your profile (which may boot that area's simulator). Each agent shuts down what it booted.
- A merger merges an improved area branch into your **local** integration branch after checking ancestry, tests and the merged tree.
- Every agent is told to never push, never touch the production branch, never rewrite history and never merge another area's branch. Pushing needs your explicit OK.
- A low-effort monitor reads the host load and can ask implementers to pause when it is high.
- Areas the profile marks for generated assets use the generation tools the profile names (for example a browser session with an image or 3D tool). When those tools are unavailable, the agents file a request instead of making a substitute.

**What it sends or fetches**
- Phone notifications through Claude Code's `PushNotification` tool, only for the events your profile's `notify` settings turn on (for example a pass, a merge, a held question or the end of a run).
- Open issues are read with the command in your profile's `issueTracker` (for example `gh issue list`). Nothing is created on GitHub or anywhere else: the integrated critic writes issue proposals for you to approve.
- The plugin itself makes no network requests and sends no data anywhere. Any other access comes from the tools and commands your profile names.

**Cost**
A full pass runs many agents in parallel (default cap 4, critics at max effort) and can use a large amount of tokens over hours or days. Use `--max-rounds`, `--cap` and `--token-cap` to bound it, and `aaa.py stop` to stop it.

## Contents

| Path | What |
| --- | --- |
| `skills/aaa-game-polish/SKILL.md` | Orchestrator instructions |
| `skills/aaa-game-polish/scripts/aaa.py` | Helper CLI: setup, live, status, answer, carry, stop, summary |
| `skills/aaa-game-polish/workflow/aaa-game-polish.js` | Workflow script the orchestrator launches |
| `skills/aaa-game-polish/references/` | Profile format and lessons learned |

## Install

From GitHub:

```
/plugin marketplace add YutaHasimoto/aaa-game-polish-marketplace
/plugin install aaa-game-polish@aaa-game-polish-marketplace
```

From a local checkout of this marketplace:

```
/plugin marketplace add /path/to/aaa-game-polish-marketplace
/plugin install aaa-game-polish@aaa-game-polish-marketplace
```

## License

MIT © YutaHashimoto. See `LICENSE`.
