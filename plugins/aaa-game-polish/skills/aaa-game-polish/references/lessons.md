# Lessons from earlier AAA passes

Two full passes on an iOS game shaped this skill.
- **Pass 1** ran 2026-10-18 to 10-29: 8 areas, 11 days, about 60M+ tokens.
- **Pass 2** ran 2026-11-05: 10 areas.

Each lesson gives what happened, then what the skill does about it. When a situation isn't covered, reason from these.

## Outcomes

**1. Area passes did not add up to a good product.**
- *What happened:*
  - Pass 1's area loop ran for 11 days, and only 3 of 8 areas passed.
  - When the rest were integrated anyway, the integrated critic found every one of the 9 blocking issues still present.
  - In pass 2 no area reached 90. The run ended by merging each area's best-scored commit in one batch.
- *Why:* area branches were isolated. Develop only received an area when it passed, so no area saw the others' fixes. The bar was reached so rarely that most work sat unmerged for days.
- *Now:*
  - **Ratchet merges.** Any round that beats the area's last merged score by `minGain`, with no regressions and green tests, merges into the integration branch at once.
  - Every round starts by merging the latest integration branch.
  - An **integrated critic** runs every few merges. It routes each finding to the owning area's crossarea notes, so that area fixes it in its next round.
  - The 90 bar stays the goal and marks an area done.

**2. Nobody owned the cross-area defects.**
- *What happened:* in pass 1, 5 of the 9 blocking issues in one round of one area belonged to other areas' code, which that area could not touch. The rule that a critic judges only its own area came on day 9.
- *Now:*
  - Every area has explicit `owns` / `notOwned` in the profile.
  - Critics score only owned defects. Everything else goes to `notes/crossarea/<owner>.md`, which the owner reads every round.
  - Shared files have exactly one owner. Others may add only small, documented hooks.

**3. The baseline was unclear.**
- *What happened:* pass 2 started with implementers' own audits. The first critic score already mixed the starting state with the first changes.
- *Now:*
  - Each area starts with a **baseline critic (round 0)** on the untouched branch. It sets the blocking keys, the starting score (the first ratchet reference) and the reference evidence that later critics compare against for regressions.
  - An area that is already AAA at baseline just stops.

## Stuck work

**4. The same blocker survived 8 rounds.**
- *What happened:* One area's entrance-animation stall and another area's main-thread stalls moved somewhere new each round. The implementers moved the cost around and kept adding features. A "root-cause only, with proof" rule finally appeared on day 11.
- *Now:*
  - After `rootCauseAfter` (2) consecutive rounds, the next round is **root-cause only** (effort xhigh, before/after proof required, nothing new added).
  - After `askAfter` (3), the key is **held**. A question goes to `questions/`, the user's phone gets a notification, and the area keeps working on everything else.
  - An area with only held blockers left waits for the answer while other areas run. If nothing else is left, the run ends with it held, and a carry relaunches it after the answer.
  - The user chose this on 2026-11-10: "the human may be busy; hold it until they answer, and do other work meanwhile."

**5. Questions came up mid-task.**
- *What happened:* the user said 「作業に手をつける前に、聞きたいことは聞いて」 (ask what you need to ask before starting the work) right after a run had already launched.
- *Now:* the skill gathers every open decision before setup and asks once.

## Cost, load and limits

**6. Too many agents overloaded the host.**
- *What happened:*
  - With 7 parallel agents (each running a simulator), the host load hit 400–990, simulators crashed, and usage-limit windows cut agents mid-round.
  - A cut critic loses everything. One area's critic was cut four times.
  - Five agents were still too many, even with one of them browser-bound.
  - Finished rounds left about 12 simulators booted.
- *Now:*
  - The default cap is 4, and critics and merges go before implementers.
  - A low-effort monitor sheds load: it asks implementers to yield through `runs/yield/<area>` (they WIP-commit and resume) and never stops critics. It restores the cap when the load drops.
  - Every agent shuts down what it booted. `aaa.py stop` shuts down the run's simulators.
  - Each area has its own dedicated simulator. Other sessions' simulators are never touched unless the user has set a rule for that.

**7. Usage limits burned rounds.**
- *What happened:*
  - When the spend limit hit, every agent returned null, and the old loop counted them as failed rounds.
  - Pass 1's weekly budget was gone in about 2 days.
  - Under load, an implementer that was "not finished" was hard to tell apart from a dead one.
- *Now:*
  - A null result stops that area, and a carry resumes it.
  - An implementer that changed nothing skips the critic (saves a max-effort review). Two idle rounds stop the area.
  - An optional `tokenCap` stops new rounds gracefully.

**8. Performance numbers taken under load misled.**
- *What happened:* frame-time "proofs" taken at a host load of 200+ swung both ways.
- *Now:* performance claims are measured at a quiet load (`quietLoad`), with at least 3 interleaved before/after pairs.

## Assets

**9. Code substitutes for generated art.**
- *What happened:* for 10 days the Chrome connection to ChatGPT and Tripo was down. Art and 3D implementers repainted illustrations with scripts and re-modelled meshes in Blender Python, without telling anyone; only their knownGaps mentioned it.
- *Now:*
  - Generation rules sit in the profile.
  - When the tool is down, the area writes `requests/generation-needed-*.md` and does other work.
  - Critics block any code-made substitute.
  - The orchestrator tells the user at once.

**10. Every area paused for Chrome.**
- *What happened:* in pass 2's last run, the Chrome check made all areas, including non-art ones, pause as "chrome-blocked".
- *Now:*
  - Only areas marked `generation` wait for the tool, and only when they had nothing else to do that round.
  - Other areas file requests to the producing area and carry on.

## State and continuity

**11. State was lost.**
- *What happened:*
  - A Mac restart wiped `/private/tmp`, the old session scratchpad holding all notes and evidence.
  - Pass 2's state folder disappeared later, and memory never recorded how pass 2 ended. It had to be reconstructed from workflow journals.
- *Now:*
  - The state folder lives outside the repo and outside tmp.
  - Agents write their own verdicts to `verdicts/`, and merges append to `ledger.jsonl`, so `aaa.py carry` can rebuild everything from files.
  - `SUMMARY.md` is written at every stop.
  - The orchestrator writes the end state to memory at every stop.

**12. Resume pitfalls.**
- `resumeFromRunId` replays only the longest unchanged prefix of agent calls. With parallel areas the order differs, so finished critics re-ran live. Now: stop → WIP commits → carry → fresh run.
- `SendMessage` to a running workflow subagent started a second copy, which edited the same worktree concurrently. Now: mid-run guidance goes to `notes/orchestrator.md`.
- An implementer merged another area's branch into its own. Now: forbidden in every prompt; areas share work only through the integration branch.
- `git merge -F -` does not read stdin. The merge message goes through a file.
- The integration branch moves while you work (other sessions merge too). Re-check ancestry right before merging, build the combined tree, and verify the merge commit's tree equals the tested tree.

## Quality of judgement

**13. Self-checks and independence.**
- Implementers that did not look at their own captures produced obvious defects the critic then spent a round on. Implementers must view every capture at full size and iterate.
- Critics must build and capture independently and never trust the implementer's screenshots.
- A critic defaults to fail, cites evidence for every blocker, and gives a direction for the fix.

**14. Scores carry noise.**
- Different critic instances score the same work ±1–2 apart. That is why ratchet merges need `minGain` and no regressions: a single higher number is not enough.
- Blocking keys must stay stable across rounds (the critic reuses a key while the defect persists). Otherwise streak counting and root-cause rounds break.
