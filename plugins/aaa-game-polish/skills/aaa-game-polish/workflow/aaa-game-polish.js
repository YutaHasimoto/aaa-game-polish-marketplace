export const meta = {
  name: 'aaa-game-polish',
  description: 'AAA polish loop: per area a baseline critic, then implementer and independent max-effort critic rounds; real improvements ratchet-merge into the integration branch; stuck blockers get a root-cause round, then a held question for the user; periodic integrated critic',
  whenToUse: 'Launched by the aaa-game-polish skill with args = the args.json that `aaa.py setup` or `aaa.py carry` wrote. Relaunch a stopped run with a fresh carry instead of resumeFromRunId.',
  phases: [
    { title: 'Areas', detail: 'one group per area: baseline critic, then implement and critic rounds' },
    { title: 'Merge', detail: 'improvements into the integration branch, one at a time, with build and tests' },
    { title: 'Integration', detail: 'integrated critic on the integration branch' },
    { title: 'Monitor', detail: 'host load, held questions, generation-tool waits, notifications' },
  ],
}

// ---------------------------------------------------------------------------
// Inputs. Everything project-specific comes from args (see ../references/profile.md).
// ---------------------------------------------------------------------------
const A = args || {}
if (!A.project || !Array.isArray(A.areas)) throw new Error('aaa-game-polish: args must be the object in <state>/args.json written by aaa.py')
const P = A.project
const S = P.stateDir
const IB = P.integrationBranch || 'develop'
const MAIN = P.mergeCheckout
const RUN = A.runId || 'run'
const LANG = P.lang || 'en'
const ATTR = A.attribution || ''
const MAX_ROUNDS = A.maxRounds || 6
const PASS_SCORE = (A.pass && A.pass.score) || 90
const RATCHET = !(A.ratchet && A.ratchet.enabled === false)
const MIN_GAIN = A.ratchet && A.ratchet.minGain != null ? A.ratchet.minGain : 2
const ROOT_CAUSE_AFTER = (A.stuck && A.stuck.rootCauseAfter) || 2
const ASK_AFTER = (A.stuck && A.stuck.askAfter) || 3
// After every other area is done, an area that only has held blockers keeps waiting this many
// ~30-minute polls for a quick answer before the run ends (the orchestrator relaunches later).
const HOLD_GRACE_WAITS = A.stuck && A.stuck.graceWaits != null ? A.stuck.graceWaits : 2
const INTEG_EVERY = A.integrated && A.integrated.everyMerges != null ? A.integrated.everyMerges : 4
const INTEG_AT_END = !(A.integrated && A.integrated.atEnd === false)
const INTEG_EFFORT = (A.integrated && A.integrated.effort) || 'high'
const TOKEN_CAP = A.tokenCap || null
const QUIET_LOAD = A.quietLoad || 35
const C = A.concurrency || {}
let MAXC = C.cap || 4
const SHED_CAP = C.shedCap || Math.max(1, MAXC - 1)
const SHED_LOAD5 = C.shedLoad5 || 150
const MONITOR = C.monitor !== false
let capRev = C.capRev || 0
let shed = false
const NOTIFY = Object.assign({ onPass: true, onMerge: true, onQuestion: true, onRunEnd: true }, A.notify || {})
const CARRY = A.carry || {}
const DONE_BEFORE = A.passed || []
const RES = A.resources || {}
const T = A.text || {}

function L(ja, en) { return LANG === 'ja' ? ja : en }
const short = s => String(s || '').slice(0, 8)

// ---------------------------------------------------------------------------
// Concurrency gate: at most MAXC gated agents. Lower prio runs first.
// Merges and the integrated critic go first, then critics, then implementers,
// each ordered by the area's priority tier. Requests made in the same tick are
// sorted before any is granted.
// ---------------------------------------------------------------------------
function prioFor(area, role) {
  const tier = (area && area.priority) || 0
  if (role === 'merge') return -2
  if (role === 'integration') return -1
  return tier * 10 + (role === 'critic' ? 0 : 2)
}
let active = 0
let seq = 0
let dispatchScheduled = false
const waiting = []
function scheduleDispatch() {
  if (dispatchScheduled) return
  dispatchScheduled = true
  Promise.resolve().then(() => 0).then(() => 0).then(() => 0).then(() => 0).then(() => {
    dispatchScheduled = false
    waiting.sort((a, b) => a.prio - b.prio || a.seq - b.seq)
    while (active < MAXC && waiting.length) { const next = waiting.shift(); active++; next.resolve() }
  })
}
function acquire(prio) { return new Promise(resolve => { waiting.push({ prio, seq: seq++, resolve }); scheduleDispatch() }) }
function release() { active--; scheduleDispatch() }
const running = new Map()
let runningSeq = 0
async function gated(prio, prompt, opts, who) {
  await acquire(prio)
  const token = runningSeq++
  running.set(token, { prio, since: token, area: who && who.area, role: who && who.role })
  try { return await agent(prompt, opts) } finally { running.delete(token); release() }
}

// ---------------------------------------------------------------------------
// Shared prompt text
// ---------------------------------------------------------------------------
const DEFAULT_RUBRIC = `
AAA RUBRIC: score each category 0-10, where 10 means it would not look out of place in a top-grossing current AAA title of this genre.
1. Visual fidelity: rendering quality, resolution, anti-aliasing, materials, lighting, no artifacts.
2. Art-direction coherence: matches the project's art bible and reference sheets; one unified world; no generic platform look.
3. Composition & hierarchy: readable at a glance, focal points, clutter control, safe areas.
4. Typography & copy: fonts, weights, tracking, no truncation or overlap, natural wording in the product's language.
5. Motion & animation, judged from video or burst frames: easing, anticipation, follow-through, idle life, transitions.
6. Juice & feedback: impacts, rewards and state changes are felt.
7. Polish details: alignment, spacing rhythm, consistent radii and strokes, no placeholder or debug text, nothing floating, sinking or stretched.
8. Technical health: clean build, no regressions, frame budget holds, no hacks (showcase-only visuals, disabled features).
overallScore (0-100) is a holistic judgement. pass = true ONLY if overallScore >= ${PASS_SCORE} AND blockingIssues is empty. A category below 8 is normally a blocking issue in itself.`
const RUBRIC = (T.rubric && T.rubric.trim()) ? T.rubric : DEFAULT_RUBRIC

const COMMON = `
RUN: AAA polish run "${RUN}" on ${P.name}. Persistent state folder: ${S} (worktrees in ${S}/wt, notes in ${S}/notes, verdicts in ${S}/verdicts, evidence in ${S}/evidence). If Write/Edit refuses a path there, write it with Bash.
FIRST, EVERY TIME: read ${S}/notes/orchestrator.md. It holds the user's decisions for this run and mid-run guidance; dated entries there override older ones and this prompt.

PROJECT CONTEXT AND BINDING RULES
${T.context || '(none given)'}

COMMANDS
${T.commands || '(see the project context)'}

KNOWN BASELINE FAILURES (they fail on ${IB} itself; never blame them on a change, and compare against a baseline run before investigating)
${T.baselineFailures || 'none recorded'}

STANDING RULES (learned in earlier AAA passes)
- Never push. Never touch the production branch. Never rewrite history. Never use bare git stash: set work aside with a WIP commit. Never merge another area's branch into yours; take other areas' work only through ${IB}.
- Use only the resources (simulators, devices, ports) assigned to you, and shut down everything you booted before you return. Never touch resources you did not boot.
- Every new file and new top-level name carries the area prefix, because all areas merge into one codebase.
- No showcase-only fakery, no disabled features, no removed content to make a screenshot look better.
- Performance claims need numbers: measure when the host is quiet (sysctl -n vm.loadavg, 5-minute value <= ${QUIET_LOAD}) with at least 3 interleaved before/after pairs. Numbers taken under heavy host load prove nothing either way.
- Fix causes, not symptoms. Moving a cost or a stall somewhere else is not a fix.
- Commit messages end with the line: ${ATTR || '(no attribution line given)'}`

const GEN = T.generation ? `
GENERATION RULES (this area produces generated assets)
${T.generation}
- If the generation tool is not available, do NOT make a code substitute for an illustration, a model surface or any other asset these rules say must be generated. Write ${S}/requests/generation-needed-<area>-<asset>.md (what, a prompt draft, size and format, why), do every other piece of work you can, and report blockedOn = "generation".` : ''

function critiqueText(c) {
  if (!c) return 'none yet'
  if (c.file) return `READ THE FULL VERDICT FIRST: ${c.file}. Summary: ${c.overallScore}/100 at ${short(c.commitReviewed)}; blocking keys: ${(c.blockingIssues || []).map(b => b.key).join(', ') || 'none'}.`
  const b = (c.blockingIssues || []).map((x, i) => `${i + 1}. [${x.key}] ${x.title}\n   evidence: ${x.evidence}\n   why not AAA: ${x.whyNotAAA || ''}\n   direction: ${x.direction}`).join('\n')
  const s = (c.scores || []).map(x => `${x.category}: ${x.score}${x.note ? ' (' + x.note + ')' : ''}`).join('\n')
  return `Overall ${c.overallScore}/100 at ${short(c.commitReviewed)}. Verdict: ${c.verdict}\nScores:\n${s}\nBlocking issues:\n${b || 'none'}\nRegressions: ${(c.regressions || []).join(' | ') || 'none'}\nMinor issues:\n${(c.minorIssues || []).join('\n')}\nCritic evidence: ${c.evidenceDir || ''}`
}

function areaBlock(area) {
  return `
AREA: ${area.title} (key ${area.key})
YOU OWN: ${area.owns}
NOT OWNED (other areas own these; route needs through ${S}/notes/crossarea/<owner>.md or ${S}/requests/): ${area.notOwned}
RESOURCES: ${area.resources || 'none assigned'}
SCENES / EVIDENCE: ${area.scenes}
AREA STANDARDS (always true for this area): ${area.standards || 'see the project context'}
GOALS FOR THIS RUN: ${area.goals || 'raise everything the area owns to AAA; start from the baseline verdict'}
ISSUES IN SCOPE: ${area.issues || 'none'}${area.codePrefix ? `
NEW NAMES: every new file and new top-level type or function of this area starts with "${area.codePrefix}".` : ''}${area.scenePrefix ? `
NEW SCENES: add showcase or test scenes only with the prefix "${area.scenePrefix}", in this area's own scene list.` : ''}
AREAS IN THIS RUN: ${RUN_KEYS.join(', ')}. Any other owner is not running now: its findings still go to its crossarea file, and the orchestrator turns them into issue proposals.`
}

// Question and answer files carry the round they were asked in, so a key asked again after an
// earlier answer gets a fresh pair (the old answer is never mistaken for the new one).
const RUN_KEYS = A.areas.filter(a => !(A.passed || []).includes(a.key) && !a.onHold).map(a => a.key)
// Blocking keys come from critic output: only a safe slug reaches a file path. Must match file_key() in aaa.py.
const fileKey = k => String(k).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'key'
const qfile = (area, key, round) => `${S}/questions/${fileKey(area.key)}--${fileKey(key)}--r${round}.md`
const afile = (area, key, round) => `${S}/answers/${fileKey(area.key)}--${fileKey(key)}--r${round}.md`
const vfile = (area, round, kind) => `${S}/verdicts/${area.key}/r${round}-${kind}.json`
const evid = (area, round, kind) => `${S}/evidence/${area.key}/r${round}/${kind}`

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------
function implPrompt(area, round, prev, st) {
  const wt = `${S}/wt/${area.key}`
  const held = Object.keys(st.held)
  const answered = Object.keys(st.answered)
  const heldText = held.length ? `
HELD FOR THE USER: these blocking keys wait for the user's decision: ${held.map(k => `${k} (question ${st.held[k].file}; answer will appear at ${st.held[k].answer})`).join('; ')}. Do not work on them this round. Spend the round on everything else the area owns. If one of those answer files appears while you work, follow it and list the key in answersApplied.` : ''
  const answeredText = answered.length ? `
THE USER ANSWERED: ${answered.map(k => `${k} -> ${st.answered[k]}`).join('; ')}. Read each answer before anything else. It is binding direction from the user: apply it this round, prove the result with evidence, and list each key you applied in answersApplied.` : ''
  const stuckText = st.stuck.length ? `
ROOT-CAUSE ROUND: these blocking issues survived ${ROOT_CAUSE_AFTER} or more critic rounds in a row: ${st.stuck.join(', ')}. This round you work ONLY on them. Find the actual root cause (not another workaround; not moving the cost elsewhere), fix it, and PROVE the fix with before/after evidence (measurements, frame captures, logs) under ${evid(area, round, 'impl')}/rootcause/. Summarise each proof in rootCauseProofs. Add nothing new until each one is proven fixed. If you conclude a fix needs a product decision (a design trade-off, scope or a rule change), say so plainly in knownGaps: the orchestrator asks the user.` : ''
  const firstText = !st.anyImplBefore ? `
FIRST IMPLEMENTER ROUND OF THIS AREA: the baseline critic's verdict above lists what is wrong today. Write a ranked audit (top defects, what you will change, in what order) into ${S}/notes/${area.key}.md before you change code.` : ''
  return `You are the lead implementer for the "${area.title}" area of ${P.name}, round ${round} of AAA polish run ${RUN}. A separate, extremely harsh critic at max effort will independently build your branch, capture its own evidence and FAIL it unless the result is unmistakably AAA: overall >= ${PASS_SCORE}/100 AND zero blocking issues. Aim far above "good enough"; timid tweaks fail.
${COMMON}
${area.generation ? GEN : ''}
YOUR WORKTREE: ${wt} (branch ${area.branch}). Work only there, with absolute paths.
${areaBlock(area)}

PREVIOUS CRITIC VERDICT (fix every blocking issue first, then raise the whole area further):
${critiqueText(prev)}
${heldText}${answeredText}${stuckText}${firstText}

PROCESS FOR THIS ROUND
${area.generation ? '0. Check the generation tool first (GENERATION RULES). If it is unavailable, follow that procedure.\n' : ''}1. cd ${wt}. If git status is not clean, commit the leftovers as "wip(aaa-${area.key}): leftovers before r${round}" (never discard them). Then git merge --no-edit ${IB} (the LATEST local ${IB}). Resolve conflicts: ${IB}'s side outside your ownership, both intents combined inside it, generated project files regenerated. Build before anything else. Record the ${IB} sha you merged (git rev-parse ${IB}).
2. Read ${S}/notes/orchestrator.md, ${S}/notes/${area.key}.md, ${S}/notes/crossarea/${area.key}.md (other areas' and the integrated critic's findings that you own: fix them), the requests in ${S}/requests/ addressed to you, the standards documents the project context names, and the code you own.
3. Plan the highest-impact changes and implement them in the real product paths.
4. Self-check: capture your scenes into ${evid(area, round, 'impl')}. LOOK at every capture at full size (Read the images, crop into details), judge it as harshly as the critic will, and iterate implement -> capture -> look several times before you finish.
5. Run the tests the commands name for what you touched. Fix failures you caused; compare with the known baseline failures.
6. Update ${S}/notes/${area.key}.md (contracts other areas rely on, status of each blocking key). Mark the crossarea items you fixed "fixed in <commit>". Producers publish shared assets with a manifest where the project context says.
7. git add -A in your worktree and commit with a descriptive message. Shut down every resource you booted.
8. Write your report (the same object you return) as JSON to ${vfile(area, round, 'impl')}, then return it. changedThisRound = false only if you committed no change at all this round.

LOAD SHEDDING (all round): before every build, capture, test or other long step, and at least every 10 minutes, check whether ${S}/runs/yield/${area.key} exists (test -f). If it does: stop, commit your work as "wip(aaa-${area.key}): yielded r${round} for host load", shut down what you booted, rm -f that file, and return at once with yielded = true (commit, what is done, what is left). If the file already exists when your round starts, delete it and carry on.

BLOCKERS: if a tool or an asset you need is unavailable, do all the other work you can, record what is missing in knownGaps and ${S}/requests/, and set blockedOn ("generation" for a missing generation tool, "other" otherwise). Set moreWorkPossible = false only when nothing else in your ownership can be improved right now.
${RUBRIC}`
}

function criticPrompt(area, round, impl, prev, st) {
  const wt = `${S}/wt/${area.key}`
  const held = Object.keys(st.held)
  const baseline = round === 0 || !prev
  const claim = impl ? (impl.file ? `read the implementer's report ${impl.file} (commit ${short(impl.commit)})` : JSON.stringify({ commit: impl.commit, mergedIntegration: impl.mergedIntegration, summary: impl.summary, knownGaps: impl.knownGaps, buildOk: impl.buildOk, testsRun: impl.testsRun, answersApplied: impl.answersApplied, rootCauseProofs: impl.rootCauseProofs })) : 'no implementer round: judge the branch as it is'
  const ref = baseline
    ? `BASELINE REVIEW: nothing has been implemented in this run yet; the branch equals ${IB}. Do a full fresh review of everything the area owns, establish the blocking list with short stable kebab-case keys, and capture complete reference evidence into ${evid(area, round, 'critic')}: later rounds compare against it. regressions is empty in a baseline review.`
    : `REGRESSIONS: list in regressions anything this area owns that is now worse than on ${IB} before this run (reference evidence: ${evid(area, 0, 'critic')}${st.mergedRound != null && st.mergedRound > 0 ? `, and the last merged round's evidence ${evid(area, st.mergedRound, 'critic')}` : ''}). A regression blocks merging this round into ${IB}.`
  const heldText = held.length ? `\nHELD KEYS: ${held.join(', ')} wait for the user's decision. Check them anyway; if the defect persists keep its exact key. They count as blocking.` : ''
  return `You are the AAA critic for the "${area.title}" area of ${P.name}, AAA polish run ${RUN}, round ${round}. You are the harshest creative director at a top-tier AAA studio, and your reputation depends on never approving work that is merely decent. DEFAULT TO FAIL. Pass only work that would ship today in a top-grossing AAA title with no visible compromise: overall >= ${PASS_SCORE}/100 AND zero blocking issues. Be independent: do not trust the implementer's claims or captures; gather your own evidence.
${COMMON}
WORKTREE UNDER REVIEW: ${wt} (branch ${area.branch}).
You only review: do NOT modify source files, and do not commit, merge or reset. Building, capturing, writing under ${evid(area, round, 'critic')}, writing your verdict file and appending to ${S}/notes/crossarea/*.md are fine.
Implementer's claim this round: ${claim}
Previous verdict (re-check each old blocking issue; when the SAME defect persists, reuse its exact key; give new defects new keys; otherwise review fresh and do not anchor on it):
${critiqueText(prev)}
Consecutive-round counts of the previous blocking keys: ${JSON.stringify(st.counts || {})}${heldText}
${areaBlock(area)}

${ref}

PROCEDURE
1. cd ${wt}; record git rev-parse HEAD (= commitReviewed) and git status --short (uncommitted work is a blocking issue). ${baseline ? '' : `Confirm the latest ${IB} was merged this round (git merge-base --is-ancestor ${IB} HEAD). `}Read git diff $(git merge-base HEAD ${IB})..HEAD --stat and the key changes. Look for hacks: showcase-only visuals, fake states, disabled or removed features, debug text, crash risks, edits outside the area's ownership, and anything the project context forbids (it may forbid balance changes or code-made substitutes for generated assets: those are blocking).
2. Build and capture fresh evidence yourself into ${evid(area, round, 'critic')}: every listed scene, plus video or burst frames (slowed down for fast effects) for anything that moves, and every zoom, theme or orientation the area's look depends on. If the build fails or the product crashes, FAIL at once with the log excerpt.${area.criticExtra ? ' ' + area.criticExtra : ''}
3. Look at EVERY capture at full resolution with the Read tool; crop and zoom into details (faces, hands, edges, text, icons, shadows, seams). Compare with the art bible, the reference sheets and the AAA bar.
4. Judge ONLY what this area owns. A defect owned by another area goes into crossArea (owner, issue, evidence) and minorIssues as "CROSS-AREA -> <owner>: ...", and is appended to ${S}/notes/crossarea/<owner>.md (date, ${area.key} r${round}, commit, evidence path, direction). It never lowers this area's scores and never blocks it. Stay exactly as harsh on what the area owns.
5. Issues in scope that this area owns: check each one; one that still reproduces is a blocking issue. Report each one's status in priorIssues.
6. Score with the rubric. Each blocking issue cites the exact evidence file (and region or time), says why it is not AAA, and gives a concrete art-direction or technical direction for the fix.
7. Shut down what you booted. Write your verdict (the object you return) as JSON to ${vfile(area, round, 'critic')}, then return it. pass = true ONLY if overallScore >= ${PASS_SCORE} AND blockingIssues is empty.
${RUBRIC}`
}

function mergePrompt(area, crit, round, kind, fromScore) {
  const what = kind === 'pass'
    ? `It PASSED its max-effort critic: commit ${crit.commitReviewed}, ${crit.overallScore}/100, 0 blocking (round ${round}).`
    : `It improved: its critic scored commit ${crit.commitReviewed} at ${crit.overallScore}/100 in round ${round}, up from ${fromScore}/100 at the last merge or baseline, with no regressions (not yet a pass: ${(crit.blockingIssues || []).length} blocking issues remain).`
  const push = NOTIFY.onMerge ? `9. Notify the user's phone once: load PushNotification with ToolSearch ("select:PushNotification") and call it with status "proactive" and the message "${L(`AAA（${P.name}）: 「${area.ja || area.title}」を ${IB} にマージしました（<short ${IB} sha>・${crit.overallScore}点${kind === 'pass' ? '・合格' : ''}）`, `AAA (${P.name}): merged "${area.title}" into ${IB} (<short ${IB} sha>, ${crit.overallScore}/100${kind === 'pass' ? ', passed' : ''})`)}". Send nothing else.` : '9. Send no notification.'
  return `You merge the AAA area "${area.title}" (key ${area.key}) of ${P.name} into ${IB}. ${what}
${COMMON}
AREA WORKTREE: ${S}/wt/${area.key} (branch ${area.branch}).
MERGE CHECKOUT: ${MAIN} (it has ${IB} checked out). Other sessions also merge into ${IB} there and may leave unrelated uncommitted files. NEVER touch, stash, add, commit, restore or delete anything there; only run the merge itself.
RESOURCES for the build and tests: ${RES.merge || 'the area resources: ' + (area.resources || 'none')}

STEPS
1. Lock: mkdir ${S}/runs/merge.lock (atomic). If it exists, another merge runs: sleep 60 and retry for up to 60 minutes; then return merged = false. Remove the lock (rmdir) on EVERY exit path.
2. In the area worktree: git status must be clean, and HEAD must be ${crit.commitReviewed} or a descendant that only adds merges of ${IB}. Otherwise return merged = false.
3. If ${IB} is not an ancestor of HEAD: git merge --no-edit ${IB} in the AREA worktree. Conflicts: generated project files are regenerated; files the area does not own take ${IB}'s side; files it owns combine both intents carefully. If you cannot resolve with confidence, git merge --abort and return merged = false with details.
4. In the area worktree run the merge verification from the commands (build and tests). Compare failures with the known baseline failures. Fix a NEW failure only if it is a trivial merge artifact (commit the fix); otherwise return merged = false.
5. Merge checkout checks: git -C ${MAIN} branch --show-current is ${IB}; no merge, rebase or cherry-pick is in progress; its uncommitted paths do not overlap the paths this merge changes (git diff --name-only ${IB} HEAD). If they overlap, return merged = false.
6. Re-check git merge-base --is-ancestor ${IB} HEAD in the area worktree. If ${IB} moved meanwhile, go back to step 3 (at most 3 times).
7. Write the commit message to a file under ${S}/runs/ (git merge -F - does not work): first line "merge(aaa-${area.key}): <what improved, at most 72 chars> into ${IB}", then a short body (run ${RUN}, round ${round}, score ${fromScore != null ? fromScore + ' -> ' : ''}${crit.overallScore}/100, ${kind === 'pass' ? 'passed' : 'improvement merge'}, the main changes), then the attribution line. Run git -C ${MAIN} merge --no-ff ${area.branch} -F <file>.
8. Verify: git -C ${MAIN} diff --quiet ${area.branch} ${IB} must succeed (treeIdentical = true: ${IB}'s tree is exactly the tree you built and tested). Never push.
${push}
10. Append one JSON line to ${S}/ledger.jsonl: {"area":"${area.key}","round":${round},"kind":"${kind}","score":${crit.overallScore},"from":${fromScore == null ? 'null' : fromScore},"commit":"<area HEAD>","integrationSha":"<new ${IB} sha>"}. rmdir the lock, shut down what you booted, and return the structured result.`
}

function askPrompt(area, key, crit, round, counts, asked) {
  return `An AAA polish blocker is stuck and needs the user's decision. Write the question, notify the user once, and stop.
Project ${P.name}, run ${RUN}, area "${area.title}" (${area.key}), blocking key "${key}". It has survived ${counts} critic rounds in a row, including a root-cause round.
Read: the critic verdicts ${S}/verdicts/${area.key}/r*-critic.json (the blocking issue with this key, round by round), the implementer reports ${S}/verdicts/${area.key}/r*-impl.json (what was tried, rootCauseProofs, knownGaps), and ${S}/notes/${area.key}.md.
Write ${asked.file} in ${LANG === 'ja' ? 'Japanese' : 'English'}, short and concrete, for a busy reader:
- the problem in one or two sentences, with the evidence paths to look at;
- what was tried and why it did not work (the root-cause round's finding);
- 2 to 4 options with their trade-offs (including "accept as is" or "drop the requirement" when sensible), and your recommendation;
- what happens meanwhile: the area keeps working on everything else; this key stays on hold until an answer is written to ${asked.answer}.${asked.previous ? ` The user already answered this key once (${asked.previous}); say what that answer changed and why the defect still persists.` : ''}
Then send ONE phone notification: load PushNotification with ToolSearch ("select:PushNotification") and call it with status "proactive" and the message "${L(`AAA（${P.name}）: 「${area.ja || area.title}」で相談があります（${key}）。回答までその件は保留して他を進めます`, `AAA (${P.name}): "${area.title}" needs your decision (${key}); it stays on hold while other work continues`)}"${NOTIFY.onQuestion ? '' : ' (skip the notification: notifications for questions are off)'}.
Do nothing else. Return the question file path.`
}

function waitAnswersPrompt(area, held) {
  const keys = Object.keys(held)
  const files = keys.map(k => held[k].answer)
  return `You wait for the user's answers, then stop. Every ~5 minutes check which of these files exist: ${files.join(' ')}. Use a Bash loop (for example: for i in 1 2 3 4 5 6 7 8 9 10; do sleep 30; done; split it if a long command is refused). Return as soon as at least one exists, with found = the keys (${keys.join(', ')}) whose file exists. After about 30 minutes in total, return found = [] anyway. Do nothing else: no other files, no git.`
}

function waitGenerationPrompt() {
  return `You wait until the generation tool is available again, then stop. Check: ${T.generationCheck || 'load mcp__claude-in-chrome__list_connected_browsers with ToolSearch and call it; available = it lists at least one browser'}. If available, return available = true at once. Otherwise wait about 5 minutes with a Bash loop (for example: for i in 1 2 3 4 5 6 7 8 9 10; do sleep 30; done) and check again, for up to 3 hours in total; then return available = false. Do nothing else.`
}

function notifyPrompt(message) {
  return `Send exactly ONE phone notification to the user, then stop. Load the tool with ToolSearch query "select:PushNotification", then call PushNotification with status "proactive" and this exact message: "${message}". Do nothing else. Return "sent", or the tool's reason if it did not send.`
}

function integratedPrompt(reason, areaKeys) {
  return `You are the INTEGRATED AAA critic for ${P.name} (run ${RUN}). Reason: ${reason}. Judge the integrated product on ${IB} as one product, including the seams between areas, as the harshest creative director at a top-tier AAA studio. DEFAULT TO HARSH.
${COMMON}
SETUP: record git -C ${MAIN} rev-parse ${IB} (= integrationSha). Use a detached worktree: if ${S}/wt/integration does not exist, git -C ${MAIN} worktree add --detach ${S}/wt/integration ${IB}; otherwise (it must be clean) git -C ${S}/wt/integration checkout --detach ${IB}. Build there.
RESOURCES: ${RES.integration || 'see the project context'}
CAPTURE into ${S}/evidence/integration/<short sha>: ${T.integratedScenes || 'every main screen and flow of the product, plus video of the motion-heavy flows'}. Make contact sheets per group and LOOK at everything at full resolution.
JUDGE: an overall score 0-100 with the rubric; whole-product coherence; seams between areas; performance at the heaviest moments; regressions against the run's baseline evidence in ${S}/evidence/*/r0/critic.
ROUTE every finding to the area that owns it (areas in this run: ${areaKeys.join(', ')}): append it to ${S}/notes/crossarea/<owner>.md (date, "integration", sha, evidence path, direction) so that area's next round fixes it. Findings whose owner is not in this run also go to that owner's crossarea file, and into issues.
OUTPUT the remaining problems as issue proposals (do NOT create anything on GitHub or elsewhere: the user approves the list first): a title in ${LANG === 'ja' ? 'Japanese' : 'English'}, area, kind (visual, perf, bug or copy), priority P1-P3, a body in the same language (symptom, how to reproduce or which scene, why it is not AAA, direction) and the evidence paths. Write the whole verdict as JSON to ${S}/verdicts/integration/<short sha>.json, shut down what you booted, and return it.
${RUBRIC}`
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
const IMPL_SCHEMA = {
  type: 'object',
  properties: {
    commit: { type: 'string' },
    mergedIntegration: { type: 'string' },
    changedThisRound: { type: 'boolean' },
    summary: { type: 'string' },
    changes: { type: 'array', items: { type: 'string' } },
    evidenceDir: { type: 'string' },
    buildOk: { type: 'boolean' },
    testsRun: { type: 'string' },
    answersApplied: { type: 'array', items: { type: 'string' } },
    rootCauseProofs: { type: 'array', items: { type: 'string' } },
    blockedOn: { type: 'string', enum: ['none', 'generation', 'other'] },
    moreWorkPossible: { type: 'boolean' },
    yielded: { type: 'boolean' },
    editsOutsideOwnership: { type: 'array', items: { type: 'string' } },
    knownGaps: { type: 'array', items: { type: 'string' } },
  },
  required: ['commit', 'changedThisRound', 'summary', 'buildOk', 'knownGaps'],
}
const SCORES = { type: 'array', items: { type: 'object', properties: { category: { type: 'string' }, score: { type: 'number' }, note: { type: 'string' } }, required: ['category', 'score'] } }
const CRITIC_SCHEMA = {
  type: 'object',
  properties: {
    pass: { type: 'boolean' },
    overallScore: { type: 'number' },
    commitReviewed: { type: 'string' },
    buildOk: { type: 'boolean' },
    scores: SCORES,
    blockingIssues: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, title: { type: 'string' }, evidence: { type: 'string' }, whyNotAAA: { type: 'string' }, direction: { type: 'string' } }, required: ['key', 'title', 'evidence', 'direction'] } },
    regressions: { type: 'array', items: { type: 'string' } },
    minorIssues: { type: 'array', items: { type: 'string' } },
    crossArea: { type: 'array', items: { type: 'object', properties: { owner: { type: 'string' }, issue: { type: 'string' }, evidence: { type: 'string' } }, required: ['owner', 'issue'] } },
    priorIssues: { type: 'array', items: { type: 'string' } },
    strengths: { type: 'array', items: { type: 'string' } },
    evidenceDir: { type: 'string' },
    verdict: { type: 'string' },
  },
  required: ['pass', 'overallScore', 'commitReviewed', 'scores', 'blockingIssues', 'regressions', 'verdict'],
}
const MERGE_SCHEMA = {
  type: 'object',
  properties: {
    merged: { type: 'boolean' },
    integrationSha: { type: 'string' },
    areaHead: { type: 'string' },
    conflicts: { type: 'array', items: { type: 'string' } },
    buildOk: { type: 'boolean' },
    testsSummary: { type: 'string' },
    treeIdentical: { type: 'boolean' },
    notified: { type: 'boolean' },
    notes: { type: 'string' },
  },
  required: ['merged', 'buildOk', 'notes'],
}
const INTEG_SCHEMA = {
  type: 'object',
  properties: {
    integrationSha: { type: 'string' },
    overallScore: { type: 'number' },
    verdict: { type: 'string' },
    scores: SCORES,
    evidenceDir: { type: 'string' },
    routed: { type: 'array', items: { type: 'string' } },
    issues: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, area: { type: 'string' }, kind: { type: 'string' }, priority: { type: 'string' }, body: { type: 'string' }, evidence: { type: 'string' } }, required: ['title', 'area', 'priority', 'body'] } },
  },
  required: ['integrationSha', 'overallScore', 'verdict', 'issues'],
}

// ---------------------------------------------------------------------------
// Run-wide state
// ---------------------------------------------------------------------------
const selected = A.areas.filter(a => !DONE_BEFORE.includes(a.key) && !a.onHold)
const selectedKeys = selected.map(a => a.key)
const doneSignal = {}
const doneResolve = {}
for (const a of A.areas) doneSignal[a.key] = new Promise(r => { doneResolve[a.key] = r })
for (const a of A.areas) if (!selectedKeys.includes(a.key)) doneResolve[a.key]('not-in-run')

let activeAreas = selected.length
let waitingAreas = 0
let mergesTotal = 0
let mergesSinceInteg = 0
let integRunning = null
const integResults = []
const mergeLog = []
const questions = []

let mergeTail = Promise.resolve()
function serialMerge(area, crit, round, kind, fromScore) {
  const run = mergeTail.then(() => gated(prioFor(area, 'merge'), mergePrompt(area, crit, round, kind, fromScore), { label: `${area.key}: merge r${round} into ${IB} (${kind})`, phase: 'Merge', schema: MERGE_SCHEMA, effort: 'high' }, { area: area.key, role: 'merge' }))
  mergeTail = run.then(() => null, () => null)
  return run
}

function startIntegrated(reason) {
  if (integRunning) return integRunning
  log(`integration: integrated critic starts (${reason})`)
  integRunning = gated(prioFor(null, 'integration'), integratedPrompt(reason, selectedKeys), { label: `integrated critic (${reason})`, phase: 'Integration', schema: INTEG_SCHEMA, effort: INTEG_EFFORT }, { role: 'integration' })
    .then(r => {
      if (r) { integResults.push(r); log(`integration: ${r.overallScore}/100 at ${short(r.integrationSha)}, ${(r.issues || []).length} issue proposals, ${(r.routed || []).length} findings routed to areas`) }
      else log('integration: the integrated critic returned nothing')
      integRunning = null
      return r
    })
  return integRunning
}

function notify(message, label) {
  return agent(notifyPrompt(message), { label, phase: 'Monitor', effort: 'low' })
}

function slimImpl(impl) {
  if (!impl) return null
  if (impl.file) return impl
  return { commit: impl.commit, summary: impl.summary, knownGaps: impl.knownGaps, buildOk: impl.buildOk, testsRun: impl.testsRun, answersApplied: impl.answersApplied }
}

function finish(area, status, st) {
  activeAreas--
  doneResolve[area.key](status)
  const last = st.prev && !st.prev.file ? st.prev : null
  return {
    key: area.key, status, history: st.history,
    lastScore: st.prev ? st.prev.overallScore : null,
    mergedScore: st.mergedScore, mergedRound: st.mergedRound,
    held: Object.keys(st.held),
    carry: {
      startRound: st.nextRound,
      criticFirst: !!st.criticFirst,
      lastCritic: last,
      lastCriticFile: st.prev && st.prev.file ? st.prev.file : (st.prevRound != null ? vfile(area, st.prevRound, 'critic') : null),
      blockerCounts: st.counts,
      held: st.held,
      answered: st.answered,
      lastAnswer: st.lastAnswer,
      mergedScore: st.mergedScore,
      mergedRound: st.mergedRound,
      anyImplBefore: st.anyImplBefore,
      lastImpl: slimImpl(st.lastImpl),
    },
  }
}

// ---------------------------------------------------------------------------
// One area: baseline critic -> (implement -> critic -> maybe merge)* until pass
// ---------------------------------------------------------------------------
async function runArea(area) {
  for (const dep of area.startAfter || []) {
    if (doneSignal[dep]) { log(`${area.key}: waits for ${dep} to finish`); await doneSignal[dep] }
  }
  const c = CARRY[area.key] || {}
  const st = {
    nextRound: c.startRound != null ? c.startRound : 0,
    prev: c.lastCritic || (c.lastCriticFile ? { file: c.lastCriticFile, overallScore: c.lastScore, commitReviewed: c.lastCommit || '', blockingIssues: (c.blockingKeys || []).map(k => ({ key: k })) } : null),
    prevRound: null,
    counts: c.blockerCounts || {},
    held: c.held || {},
    answered: c.answered || {},
    lastAnswer: c.lastAnswer || {},
    mergedScore: c.mergedScore != null ? c.mergedScore : null,
    mergedRound: c.mergedRound != null ? c.mergedRound : null,
    anyImplBefore: !!c.anyImplBefore,
    lastImpl: c.lastImpl || null,
    criticFirst: false,
    history: [],
  }
  let judgeFirst = c.criticFirst != null ? !!c.criticFirst : st.nextRound === 0
  let critics = 0
  let yields = 0
  let idle = 0
  let genWaits = 0

  while (critics < MAX_ROUNDS) {
    const round = st.nextRound
    if (TOKEN_CAP && budget.spent() >= TOKEN_CAP) {
      log(`${area.key}: token cap reached (${Math.round(budget.spent() / 1000)}k output tokens); no new round`)
      st.criticFirst = judgeFirst
      return finish(area, 'token-cap', st)
    }

    if (!judgeFirst) {
      const stuck = Object.keys(st.counts).filter(k => st.counts[k] >= ROOT_CAUSE_AFTER && !st.held[k] && !st.answered[k])
      const impl = await gated(prioFor(area, 'impl'), implPrompt(area, round, st.prev, { stuck, held: st.held, answered: st.answered, anyImplBefore: st.anyImplBefore }), {
        label: `${area.key}: implement r${round}${stuck.length ? ' (root cause)' : ''}${yields ? ` (resume ${yields})` : ''}`,
        phase: area.key, schema: IMPL_SCHEMA, effort: stuck.length ? 'xhigh' : (area.effort || 'high'),
      }, { area: area.key, role: 'impl' })
      if (!impl) { log(`${area.key} r${round}: implementer returned nothing; the area stops (relaunch it with a carry)`); return finish(area, 'impl-null', st) }
      st.lastImpl = impl
      st.anyImplBefore = true
      if (impl.yielded) {
        yields++
        log(`${area.key} r${round}: implementer yielded for host load (${yields}); the round resumes when a slot frees`)
        if (yields > 6) return finish(area, 'yield-loop', st)
        continue
      }
      yields = 0
      // An answer counts as applied once an implementer round has run with it (whether or not the
      // report lists it), so a forgotten answersApplied never pins the key as "answered" forever.
      for (const k of new Set([...(impl.answersApplied || []), ...Object.keys(st.answered)])) {
        if (st.answered[k]) st.lastAnswer[k] = st.answered[k]
        delete st.answered[k]; delete st.held[k]; st.counts[k] = 0
      }
      if (impl.changedThisRound === false) {
        idle++
        if (area.generation && impl.blockedOn === 'generation' && genWaits < 3) {
          genWaits++
          log(`${area.key} r${round}: nothing to do without the generation tool; waiting for it (${genWaits})`)
          const g = await agent(waitGenerationPrompt(), { label: `${area.key}: wait for generation tool`, phase: 'Monitor', effort: 'low', schema: { type: 'object', properties: { available: { type: 'boolean' } }, required: ['available'] } })
          if (g && g.available) { log(`${area.key}: generation tool is back`); continue }
          log(`${area.key}: generation tool did not come back`)
          return finish(area, 'blocked-generation', st)
        }
        if (idle >= 2) { log(`${area.key} r${round}: two rounds without any change; the area stops`); return finish(area, 'no-progress', st) }
        log(`${area.key} r${round}: implementer changed nothing (${impl.blockedOn || 'none'}); skipping the critic`)
        continue
      }
      idle = 0
    }
    judgeFirst = false

    const crit = await gated(prioFor(area, 'critic'), criticPrompt(area, round, st.lastImpl, st.prev, st), {
      label: `${area.key}: ${round === 0 ? 'baseline critic' : 'AAA critic'} r${round}`, phase: area.key, schema: CRITIC_SCHEMA, effort: 'max',
    }, { area: area.key, role: 'critic' })
    if (!crit) { log(`${area.key} r${round}: critic returned nothing; the area stops and judges first on relaunch`); st.criticFirst = true; return finish(area, 'critic-null', st) }
    critics++

    const blocking = crit.blockingIssues || []
    const next = {}
    for (const b of blocking) { const k = b.key || b.title; next[k] = (st.counts[k] || 0) + 1 }
    st.counts = next
    for (const k of Object.keys(st.held)) if (!(k in next)) { delete st.held[k]; log(`${area.key}: held key ${k} is gone`) }
    for (const k of Object.keys(st.answered)) if (!(k in next)) delete st.answered[k]
    const score = Number(crit.overallScore)
    const regressions = crit.regressions || []
    const passed = crit.pass === true && score >= PASS_SCORE && blocking.length === 0
    st.history.push({ round, implCommit: st.lastImpl ? st.lastImpl.commit : null, reviewed: crit.commitReviewed, score, blocking: blocking.length, regressions: regressions.length, passed })
    log(`${area.key} r${round}: ${passed ? 'PASS' : 'FAIL'} ${score}/100, ${blocking.length} blocking${regressions.length ? `, ${regressions.length} regressions` : ''} | ${Math.round(budget.spent() / 1000)}k output tokens`)
    st.prev = crit
    st.prevRound = round
    st.nextRound = round + 1
    if (st.mergedScore == null) { st.mergedScore = score; st.mergedRound = round }

    if (passed && !st.anyImplBefore) {
      log(`${area.key}: already AAA at the baseline review (${score}/100); nothing to merge`)
      return finish(area, 'passed-baseline', st)
    }
    if (passed) {
      if (NOTIFY.onPass) notify(L(`AAA（${P.name}）: 「${area.ja || area.title}」が合格しました（${score}点・r${round}）。${IB} へのマージを始めます`, `AAA (${P.name}): "${area.title}" passed (${score}/100, r${round}); merging into ${IB}`), `${area.key}: notify pass`)
      const m = await serialMerge(area, crit, round, 'pass', st.mergedScore)
      if (m && m.merged) {
        mergesTotal++; mergesSinceInteg++
        mergeLog.push({ area: area.key, round, kind: 'pass', score, sha: m.integrationSha })
        st.mergedScore = score; st.mergedRound = round
        if (INTEG_EVERY > 0 && mergesSinceInteg >= INTEG_EVERY) { mergesSinceInteg = 0; startIntegrated(`${INTEG_EVERY} merges since the last integrated critique`) }
        return finish(area, 'passed-merged', st)
      }
      log(`${area.key}: passed but the merge did not complete: ${m ? m.notes : 'the merge agent returned nothing'}`)
      return finish(area, 'passed-unmerged', st)
    }

    if (RATCHET && round > 0 && score >= st.mergedScore + MIN_GAIN && regressions.length === 0 && crit.buildOk !== false) {
      const from = st.mergedScore
      const m = await serialMerge(area, crit, round, 'ratchet', from)
      if (m && m.merged) {
        mergesTotal++; mergesSinceInteg++
        mergeLog.push({ area: area.key, round, kind: 'ratchet', score, from, sha: m.integrationSha })
        st.mergedScore = score; st.mergedRound = round
        log(`${area.key}: merged r${round} into ${IB} (${from} -> ${score}) at ${short(m.integrationSha)}`)
        if (INTEG_EVERY > 0 && mergesSinceInteg >= INTEG_EVERY) { mergesSinceInteg = 0; startIntegrated(`${INTEG_EVERY} merges since the last integrated critique`) }
      } else {
        log(`${area.key}: improvement merge of r${round} did not complete: ${m ? m.notes : 'the merge agent returned nothing'}`)
      }
    }

    const toAsk = Object.keys(st.counts).filter(k => st.counts[k] >= ASK_AFTER && !st.held[k] && !st.answered[k])
    for (const k of toAsk) {
      st.held[k] = { askedRound: round, file: qfile(area, k, round), answer: afile(area, k, round), previous: st.lastAnswer[k] || null }
      questions.push({ area: area.key, key: k, file: st.held[k].file, answer: st.held[k].answer, round })
      log(`${area.key}: "${k}" survived ${st.counts[k]} rounds; asking the user (${st.held[k].file}) and holding it`)
      await agent(askPrompt(area, k, crit, round, st.counts[k], st.held[k]), { label: `${area.key}: ask the user about ${k}`, phase: 'Monitor', effort: 'medium' })
    }

    const open = blocking.filter(b => !st.held[b.key || b.title])
    if (blocking.length > 0 && open.length === 0 && Object.keys(st.answered).length === 0) {
      const keys = Object.keys(st.held)
      waitingAreas++
      log(`${area.key}: only held blockers remain (${keys.join(', ')}); waiting for the user's answer while other work continues`)
      let found = []
      let grace = HOLD_GRACE_WAITS
      while (!found.length) {
        const othersWorking = activeAreas - waitingAreas > 0 || integRunning
        if (!othersWorking) { if (grace <= 0) break; grace-- }
        const r = await agent(waitAnswersPrompt(area, st.held), { label: `${area.key}: wait for answers`, phase: 'Monitor', effort: 'low', schema: { type: 'object', properties: { found: { type: 'array', items: { type: 'string' } } }, required: ['found'] } })
        if (!r) break
        found = (r.found || []).filter(k => keys.includes(k))
      }
      waitingAreas--
      if (!found.length) { log(`${area.key}: no other work is left; the run ends with this area held for the user's answer`); return finish(area, 'held-for-answer', st) }
      for (const k of found) { st.answered[k] = st.held[k].answer; delete st.held[k] }
      log(`${area.key}: the user answered ${found.join(', ')}; continuing`)
    }
  }
  return finish(area, 'rounds-exhausted', st)
}

// ---------------------------------------------------------------------------
// Host-load monitor: lowers the cap and asks implementers to yield when the
// host is overloaded (critics are never stopped). runs/cap.json {"cap":N,"rev":K}
// changes the cap without a restart.
// ---------------------------------------------------------------------------
let allDone = false
const BASE_CAP = MAXC
const RESTORE_LOAD5 = Math.round(SHED_LOAD5 * 0.6)
function monitorPrompt() {
  const trigger = shed ? `the 5-minute average is below ${RESTORE_LOAD5}` : `the 5-minute average is above ${SHED_LOAD5}`
  return `You watch the host load for an AAA polish workflow and return as soon as something needs action. Repeat: run "sysctl -n vm.loadavg" (it prints "{ load1 load5 load15 }"; on Linux read /proc/loadavg) and "cat ${S}/runs/cap.json" (it holds {"cap": N, "rev": K}; it may be missing). Return immediately when (a) ${trigger}, or (b) cap.json's rev is not ${capRev}. Otherwise wait about 3 minutes with a Bash loop (for example: for i in 1 2 3 4 5 6; do sleep 30; done) and check again. After about 90 minutes in total, return anyway. Do nothing else. Return load1, load5, load15, cap and rev (when present) and checks.`
}
function yieldPrompt(keys) {
  return `Run exactly this one command, then stop: mkdir -p ${S}/runs/yield && touch ${keys.map(k => `${S}/runs/yield/${k}`).join(' ')}. Do nothing else. Return "done".`
}
async function monitorLoop() {
  let failures = 0
  while (!allDone) {
    const r = await agent(monitorPrompt(), {
      label: `monitor: host load (cap ${MAXC}${shed ? ', shed' : ''})`, phase: 'Monitor', effort: 'low',
      schema: { type: 'object', properties: { load1: { type: 'number' }, load5: { type: 'number' }, load15: { type: 'number' }, cap: { type: 'number' }, rev: { type: 'number' }, checks: { type: 'number' } }, required: ['load5'] },
    })
    if (allDone) break
    if (!r) { failures++; if (failures >= 3) { log(`monitor: stopped after 3 failed checks; the cap stays at ${MAXC}`); break } continue }
    failures = 0
    if (typeof r.rev === 'number' && r.rev !== capRev && typeof r.cap === 'number' && r.cap > 0) {
      capRev = r.rev; MAXC = r.cap; shed = false
      log(`monitor: cap set to ${MAXC} from runs/cap.json (rev ${capRev})`)
      scheduleDispatch()
      continue
    }
    if (shed && r.load5 < RESTORE_LOAD5) {
      shed = false
      MAXC = BASE_CAP
      log(`monitor: 5-min load ${r.load5} < ${RESTORE_LOAD5}; cap back to ${MAXC}`)
      scheduleDispatch()
      continue
    }
    if (!shed && r.load5 > SHED_LOAD5 && MAXC > SHED_CAP) {
      shed = true
      MAXC = SHED_CAP
      const impls = [...running.values()].filter(x => x.role === 'impl').sort((a, b) => b.prio - a.prio || b.since - a.since)
      const excess = Math.max(0, running.size - SHED_CAP)
      const keys = impls.slice(0, excess).map(x => x.area).filter(Boolean)
      log(`monitor: 5-min load ${r.load5} > ${SHED_LOAD5}; cap ${SHED_CAP}; asking implementers to yield: ${keys.join(', ') || 'none'} (critics keep running)`)
      if (keys.length) await agent(yieldPrompt(keys), { label: `monitor: yield ${keys.join(', ')}`, phase: 'Monitor', effort: 'low' })
    }
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
if (A.mode === 'integrated-only') {
  const r = await startIntegrated('requested on its own')
  return { mode: 'integrated-only', integration: r, outputTokensK: Math.round(budget.spent() / 1000) }
}

log(`AAA polish ${RUN}: areas ${selectedKeys.join(', ') || 'none'} | ${MAX_ROUNDS} critic rounds each | pass ${PASS_SCORE}+ & 0 blocking | improvement merges ${RATCHET ? `at +${MIN_GAIN}` : 'off'} | root cause after ${ROOT_CAUSE_AFTER}, ask after ${ASK_AFTER} | cap ${MAXC}${MONITOR ? ` (shed to ${SHED_CAP} above load ${SHED_LOAD5})` : ''}${DONE_BEFORE.length ? ` | done before: ${DONE_BEFORE.join(', ')}` : ''}`)
if (A.areas.some(a => a.onHold)) log('on hold (not run): ' + A.areas.filter(a => a.onHold).map(a => a.key).join(', '))
const monitorDone = MONITOR ? monitorLoop() : Promise.resolve()
const results = (await pipeline(selected, area => runArea(area))).filter(Boolean)
if (integRunning) await integRunning
if (INTEG_AT_END && mergesSinceInteg > 0) await startIntegrated('end of run')
allDone = true

const held = results.filter(r => r.held && r.held.length).map(r => ({ area: r.key, keys: r.held }))
if (NOTIFY.onRunEnd) {
  const merged = mergeLog.length
  const passed = results.filter(r => r.status === 'passed-merged').map(r => r.key)
  await notify(L(`AAA（${P.name}）: ${RUN} が終わりました。マージ ${merged} 件${passed.length ? `・合格 ${passed.join('、')}` : ''}${held.length ? `・回答待ち ${held.length} エリア` : ''}`, `AAA (${P.name}): run ${RUN} ended; ${merged} merges${passed.length ? `, passed ${passed.join(', ')}` : ''}${held.length ? `, ${held.length} areas wait for your answers` : ''}`), 'notify: run end')
}

return {
  runId: RUN,
  results: results.map(r => ({ key: r.key, status: r.status, history: r.history, lastScore: r.lastScore, mergedScore: r.mergedScore, held: r.held, carry: r.carry })),
  merges: mergeLog,
  questions,
  heldForAnswer: held,
  integration: integResults,
  outputTokensK: Math.round(budget.spent() / 1000),
}
