---
name: aaa-game-polish
description: Raise a game or app, as a whole or one feature, to AAA quality with a split loop of per-area implementer agents and independent max-effort harsh critics. Real improvements merge into the integration branch as they land, stuck blockers get root-cause rounds and then a held question for the user, and an integrated critic judges the whole product. Use this whenever the user asks for AAA polish, "AAAクオリティ化", "AAAに引き上げて", "磨き上げ", "作業用と批評用に分けて回して", "批評ループ", polish to shippable quality, or to continue, resume or re-run an earlier AAA pass, for the whole project or a named feature or screen ("インベントリ画面だけAAA化", "polish the onboarding flow"), even if they never say "skill" or "workflow". Do not use it for a single small visual fix or a plain code review.
---

# AAA polish: split implementer / critic loop

You are the orchestrator. You set up a run, launch one Workflow that does the work, relay what needs the user, and close the run cleanly. The work happens in subagents:

- **Implementer** (one per area per round, effort high; xhigh in a root-cause round). Merges the latest integration branch first, fixes the last verdict's blockers, captures and looks at its own evidence, then commits.
- **Critic** (max effort, independent, default to fail). Builds the branch and captures its own evidence. It judges only what its area owns. Pass = score ≥ 90 and 0 blocking.
- **Merger.** Ratchet-merges any round that beats the area's last merged score with no regressions into the integration branch, so other areas build on it at once.
- **Integrated critic.** Every few merges and at the end it judges the whole product and routes each finding to its owning area.
- **Pollers** (low effort). They watch host load, the generation tool and the user's answers.

Before your first run in a session, read `references/lessons.md`. Every mechanism below exists because something went wrong without it, and knowing why lets you handle the cases this file doesn't cover.

Paths: `SKILL=${CLAUDE_SKILL_DIR}`, helper CLI `python3 ${CLAUDE_SKILL_DIR}/scripts/aaa.py` (`-h` for every flag), workflow script `${CLAUDE_SKILL_DIR}/workflow/aaa-game-polish.js`.

**Where settings come from.** The profile is the source of truth for the project's defaults. If memory and the profile disagree (for example on which phone notifications to send), include that point in the up-front questions, then fix the profile.

## 1. Find the project profile

The profile says what "AAA" means for this project. It covers areas and their file ownership, code and scene prefixes, scenes and capture commands, build and test commands, simulators, the issue tracker, generation tools, the art bible and binding rules. It lives in the repository so it evolves with the code. `aaa.py` looks for `.aaa-polish/profile.json`, `Docs/AAA-Polish/profile.json` or `aaa-polish/profile.json`, in the current checkout first and then in the main checkout.

- **Found:** skim it, and check it against the code. New screens or files may have no owner yet, and listed paths may be gone (`git ls-files | grep` the owns patterns).
  - If it drifted, fix the profile on a branch and merge that into the integration branch (with the user's OK) before setup. Setup and every agent read it from the checkout.
- **Missing:** write one with the user before anything else, following `references/profile.md`. That is a project of its own: survey the code, propose areas and ownership, and confirm them.

## 2. Scout, then ask everything up front in one batch

The user wants every question before work starts. Questions that surface mid-run block a long run or force guesses. So first do the read-only scouting the questions depend on, then ask once, before setup and before any agent starts.

**Scout (read-only):**
- **What changed since the last run.**
  - Find the latest state folder under the state root (`aaa.py live` prints the root; folders are `<root>/<run>`), read its `run.json` → `integrationShaAtStart` and `SUMMARY.md`, then run `git log --oneline <that sha>..<integration branch>`.
  - If there is no earlier run, use the project memory's last AAA end state, or the integration branch's last ~2 weeks.
- **Open issues** from the profile's `issueTracker` (for example `gh issue list`).
- **The last run's leftovers:** held questions, integrated-critic proposals, and findings in `notes/crossarea/` for areas that were not running.
- **For a feature run,** the feature scouting in §3.
- **Live runs:** `aaa.py live`. Also check recent branches and running sessions that edit the same files.

**Ask** with `AskUserQuestion`. It takes at most 4 questions with 2–4 options each, so fold related points into one question and put the settled defaults in the question text. A typical set:
1. **Scope and goals.** Whole product, chosen areas, or the feature areas you propose. Give your proposed per-area goals as the recommended option.
2. **Budget and pace.**
   - Rounds per area (default 6).
   - Concurrency (default 4; lower is slower but lighter on the host and the usage limit).
   - An optional output-token cap after which no new round starts.
   - Give a rough cost: one area round (implement + max critic) has been about 200–300k output tokens, so a 9-area × 6-round run is on the order of 10–15M. When a usage limit hits, areas stop cleanly and resume with a carry.
3. **Generation tools.** If any selected area generates assets, check the tool now (the profile's `generationCheck`). If it is down, ask whether to connect it first or run with those areas writing requests only.
4. **Anything project-specific** not settled in the profile or memory: device checks, notification choices, rules for this run, a profile/memory disagreement.

Don't re-ask what the profile defaults already settle (pass = 90 with 0 blocking, ratchet merges, a root-cause round after 2, ask-and-hold after 3). Name them in the question text so the user can object. Write the answers to a `decisions.md` (dated, in the user's words where possible). Setup puts it at the top of `notes/orchestrator.md`, which every agent reads.

## 3. Feature runs

When the user names a feature, screen or flow instead of the whole product:

- **Scout it:**
  - the files that implement it (grep and glob);
  - the showcase scenes or test entry points that show it (the profile's capture command lists them);
  - the open issues about it;
  - the profile areas that currently own those files.
- **Make 1–3 ad-hoc areas** in an `extra-areas.json` (a JSON list), split by the kind of work: page UI / rendering / generated art; one area is fine for a small feature. Each area has:
  - `key`: short and distinct from profile keys, e.g. `inventory-ui`. The run id already names the scope, so `2026-11-10-inventory` + `grid` reads better than repeating it.
  - `title`;
  - `inherits`: the closest profile area. It fills `standards`, `criticExtra`, `effort`, `generation`, `priority`, `codePrefix`, `scenePrefix` and `simulators` when you leave them out, so the copies don't drift. The inherited simulator is reused too, instead of creating one per feature key.
  - `owns`: exact paths;
  - `notOwned`: "everything else; route needs through crossarea notes";
  - `scenes`;
  - `goals` (from the user's words), or give goals in `goals.json` instead.
- **Borrowing files.** A feature area may own files that a profile area owns, as long as that profile area is not in a live run (`aaa.py live`). Write "borrowed from <area>" in `owns`. If it is live, route through its crossarea notes instead. Never have two writers on one file.
- **Integrated critique** for a feature run judges the feature in context, including its seams with the rest of the product. Pass `--integrated-scenes` to setup (text or a `.md` file).

## 4. Set up and launch

```bash
python3 ${CLAUDE_SKILL_DIR}/scripts/aaa.py setup --run <yyyy-mm-dd-scope> \
  [--areas a,b,c] [--extra-areas extra-areas.json] --goals goals.json --decisions decisions.md \
  [--max-rounds N] [--cap N] [--token-cap N] [--integrated-scenes scenes.md] \
  --attribution "<the commit attribution line from your system reminder>"
```

- `goals.json` is `{"<area>": {"goals": "...", "issues": "..."}}`. Setup refuses keys that are not in the run.
- `--dry-run` writes nothing and prints the plan (`--print-args` shows the args object).
- `--state-root` overrides the profile's state root. Setup refuses temporary folders and anything inside a checkout.

Setup does the following:
- creates the state folder (outside the repo and outside /tmp, so a restart or another session cannot wipe it);
- creates one worktree per area on `<branchPrefix><run>-<area>`, cut from the latest local integration branch;
- finds or creates each area's dedicated simulator, recording the ones it created;
- writes the notes skeleton;
- writes `args.json`, which is everything the workflow needs.

Then launch. Load the Workflow tool with ToolSearch if it is deferred.

```
Workflow({ scriptPath: "${CLAUDE_SKILL_DIR}/workflow/aaa-game-polish.js", args: <the JSON object in STATE/args.json> })
```

Pass args as a JSON object, not a string. If the tool refuses a scriptPath outside the session, pass the file's text as `script` instead, and reuse the persisted path it returns next time. Then run `aaa.py mark STATE launched --id <runId>`; `live` and `status` rely on it. Tell the user, in their language, in a few lines:
- which areas run;
- the cap;
- that improvements merge into the local integration branch as they land (nothing is pushed);
- which phone notifications to expect;
- that a held question will reach their phone and they can answer whenever they like, while everything else keeps running.

## 5. While it runs

- **Don't poll.** The workflow notifies you when it finishes. If the user wants check-ins, run a self-paced `/loop` at 20–30 min. Each tick:
  - run `aaa.py status STATE`;
  - check the host load;
  - check the generation tool when a generation area is live;
  - report only what changed.
- **Held questions.** When a blocker survives a root-cause round, the workflow writes `STATE/questions/<area>--<key>--r<round>.md` and notifies the user's phone. That key waits; the area and every other area keep working.
  - When the user replies (or at a check-in, if they asked you to relay), give them the question's gist and options in a few lines.
  - Record their answer verbatim with `aaa.py answer STATE <area> <key> --text "..."`. It goes to the matching `answers/` file of the latest question for that key. The waiting area picks it up within ~5 min, or at its next round.
  - An answer is given to one implementer round as binding direction. If the blocker still survives after that, the cycle repeats and a new question, citing the old answer, is asked.
  - If the run already ended because only held work was left (it waits about an hour first), run `aaa.py carry` and relaunch.
- **Mid-run decisions** go to `STATE/notes/orchestrator.md` as a dated entry; agents read it at the start of each round. Never `SendMessage` a running workflow agent: that starts a second copy that edits the same worktree.
- **Load.** The monitor drops the cap and asks implementers to yield when the 5-minute load passes the profile's threshold, and restores the cap when the load falls. To change the cap yourself, write `STATE/runs/cap.json` with a new `cap` and a bumped `rev`. When you must stop work, stop implementers (they WIP-commit and resume), never critics: a cut critic loses its whole review.
- **Generation tool down.** Tell the user right away. Generation areas write `requests/generation-needed-*.md` and continue with other work. They never substitute code-made assets, and their critics block substitutes.
- **Other sessions' simulators or processes** are not yours. Touch them only under rules the user stated for this project (see memory).

## 6. Stop and resume

- **Stop.** `TaskStop` the workflow, then `aaa.py stop STATE`. That:
  - WIP-commits dirty worktrees;
  - shuts down the run's simulators;
  - clears yield flags;
  - marks the launch ended;
  - writes `SUMMARY.md`.

  Add `--delete-created` at the end of a feature run to delete the simulators the run created; reused ones stay. Then update memory (§7).
- **Resume.** `aaa.py carry STATE [--areas ...] [--max-rounds N] [--cap N]` rebuilds the carry from the files the agents wrote. That covers the last verdicts, blocker streaks, held and answered keys, merged scores, and unjudged WIP commits (those are judged first). Then launch a fresh run with the new `args.json` and mark it launched. Don't use `resumeFromRunId` for a multi-area run: it replays only the unchanged prefix of agent calls, and with parallel areas the order differs, so finished critics re-run live.
- After a usage or spend limit, agents return nothing, and their areas stop instead of burning rounds. Resume the same way once the limit resets.

## 7. End of a run

1. Run `aaa.py mark STATE ended` (stop does this too) and `aaa.py summary STATE`. Read the summary and the workflow's return value.
2. Report to the user, in their language:
   - the merges into the integration branch (local, not pushed), with scores from baseline to latest;
   - which areas passed;
   - which questions are held;
   - the integrated critic's score and issue proposals.

   Check a merge before calling it done (`git log`, the ledger).
3. **Issue proposals.** Combine the integrated critic's proposals with the findings filed for areas that were not running (the summary lists those crossarea files). Show the list (title / area / kind / priority) and wait for the user's OK before creating any issue anywhere.
4. **Memory.** Write or update the project memory with the end state: run id and state folder, what merged and passed, held questions, what to do next. A later session must be able to continue from memory alone; one pass was lost because the state folder vanished and memory had no end state.
5. **Profile upkeep.** If the run showed ownership gaps (new files nobody owned, an area that kept tripping over another's files), fix the profile on a branch and offer to merge it.
6. Pushing, the production branch and anything outward-facing need the user's explicit OK.

## Defaults (the profile's `defaults` can change them)

| Knob | Default | Why |
| --- | --- | --- |
| pass | score ≥ 90 and 0 blocking | the AAA bar; it stays a goal even when improvement merges keep landing |
| ratchet minGain | +2 over the last merged score, no regressions | critic scores wobble by ±1; small but real gains should still land |
| rootCauseAfter | 2 consecutive rounds | features piled on top never fixed a stuck blocker |
| askAfter | 3 (after the root-cause round) | then it needs a human decision; hold it, keep working |
| holdGraceWaits | 2 polls of ~30 min | when only held work is left, wait about an hour for a quick answer before ending |
| maxRounds | 6 critic rounds per area per run | rounds beyond that rarely moved scores without a new decision |
| cap | 4 concurrent agents, critics first | 5–7 overloaded the host and cut critics mid-review |
| integratedEvery | 4 merges, plus one at the end | area passes alone hid seams between areas |

## Files

- `scripts/aaa.py`: setup / status / summary / carry / answer / mark / live / stop.
- `workflow/aaa-game-polish.js`: the workflow; everything project-specific comes from args.
- `references/lessons.md`: what went wrong in earlier passes and which mechanism answers it.
- `references/profile.md`: the profile format and how to design areas.
- State folder layout:
  - `args.json`, `run.json` (launches, created simulators), `SUMMARY.md`;
  - `notes/` (orchestrator, per area, crossarea per owner);
  - `verdicts/<area>/rN-{impl,critic}.json` and `evidence/<area>/rN/{impl,critic}/`;
  - `requests/`;
  - `questions/` and `answers/` (`<area>--<key>--r<round>.md` pairs);
  - `ledger.jsonl` (merges);
  - `runs/` (cap.json, yield/, merge.lock, launches.txt);
  - `wt/<area>`.
