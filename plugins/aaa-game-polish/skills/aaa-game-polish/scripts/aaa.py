#!/usr/bin/env python3
"""aaa.py: setup, status, carry, answers and stop for the aaa-game-polish skill.

  aaa.py setup   --run RUN [--profile P] [--areas a,b] [--extra-areas F] [--goals F] [--decisions F] ...
  aaa.py status  STATE
  aaa.py carry   STATE [--areas a,b] [--max-rounds N] [--cap N] [--token-cap N]
  aaa.py answer  STATE AREA KEY (--text T | --file F)
  aaa.py stop    STATE [--keep-resources] [--delete-created]
  aaa.py mark    STATE launched|ended [--id RUNID]
  aaa.py live    [--profile P]            # runs that are launched and not ended
  aaa.py summary STATE

STATE is the run's state folder (printed by setup). Everything the workflow needs
is in STATE/args.json; everything it learned is in STATE/verdicts, STATE/ledger.jsonl,
STATE/questions and STATE/answers, so a run can be rebuilt after any interruption.
"""
import argparse
import datetime
import glob
import json
import os
import re
import subprocess
import sys

SKILL_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORKFLOW = os.path.join(SKILL_DIR, 'workflow', 'aaa-game-polish.js')
def file_key(k):
    """A blocking key as it appears in question/answer file names. Must match fileKey() in the workflow."""
    return re.sub(r'[^a-z0-9-]+', '-', str(k).lower()).strip('-')[:80] or 'key'


PROFILE_CANDIDATES = ['.aaa-polish/profile.json', 'Docs/AAA-Polish/profile.json', 'aaa-polish/profile.json']
DEFAULTS = {
    'maxRounds': 6, 'cap': 4, 'shedCap': 3, 'shedLoad5': 150, 'monitor': True,
    'pass': 90, 'minGain': 2, 'ratchet': True, 'rootCauseAfter': 2, 'askAfter': 3,
    'integratedEvery': 4, 'integratedAtEnd': True, 'integratedEffort': 'high', 'quietLoad': 35,
}


# ----------------------------------------------------------------------------- helpers
def die(msg):
    print('aaa.py: ' + msg, file=sys.stderr)
    sys.exit(1)


def sh(cmd, cwd=None, check=True, env=None):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env=env)
    if check and r.returncode != 0:
        die('command failed: %s\n%s%s' % (' '.join(cmd), r.stdout, r.stderr))
    return r


def git(args, cwd, check=True):
    return sh(['git'] + args, cwd=cwd, check=check)


def read_json(path, default=None):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def write_text(path, text, overwrite=True):
    if os.path.exists(path) and not overwrite:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        f.write(text)


def now():
    return datetime.datetime.now().strftime('%Y-%m-%d %H:%M')


def worktrees(repo):
    """[(path, branch or None)] from git worktree list --porcelain; the first is the main checkout."""
    out = git(['worktree', 'list', '--porcelain'], repo).stdout
    res, path, branch = [], None, None
    for line in out.splitlines() + ['']:
        if line.startswith('worktree '):
            path, branch = line[9:], None
        elif line.startswith('branch '):
            branch = line[7:].replace('refs/heads/', '', 1)
        elif not line and path:
            res.append((path, branch))
            path, branch = None, None
    return res


def find_profile(explicit):
    if explicit:
        p = os.path.abspath(explicit)
        if not os.path.exists(p):
            die('profile not found: ' + p)
        return p
    top = git(['rev-parse', '--show-toplevel'], os.getcwd()).stdout.strip()
    roots = [top] + [w[0] for w in worktrees(top)[:1]]
    for root in roots:
        for c in PROFILE_CANDIDATES:
            p = os.path.join(root, c)
            if os.path.exists(p):
                return p
    die('no profile found (looked for %s under %s). Write one first: see references/profile.md' % (', '.join(PROFILE_CANDIDATES), ', '.join(roots)))


def load_text(profile_dir, value):
    """A text field is inline text, or a path (relative to the profile) to a .md/.txt file."""
    if not value:
        return ''
    if isinstance(value, list):
        return '\n'.join(load_text(profile_dir, v) for v in value)
    if re.search(r'\.(md|txt)$', value) and '\n' not in value:
        p = value if os.path.isabs(value) else os.path.join(profile_dir, value)
        if not os.path.exists(p):
            die('text file named in the profile is missing: ' + p)
        with open(p) as f:
            return f.read().strip()
    return value


# ----------------------------------------------------------------------------- resources
def simctl(args, dev_dir, check=True):
    env = dict(os.environ)
    if dev_dir:
        env['DEVELOPER_DIR'] = dev_dir
    return sh(['xcrun', 'simctl'] + args, check=check, env=env)


def sim_devices(dev_dir):
    data = json.loads(simctl(['list', 'devices', '-j'], dev_dir).stdout)
    out = []
    for runtime, devs in data.get('devices', {}).items():
        for d in devs:
            out.append(dict(d, runtime=runtime))
    return out


def ensure_sim(name, device_type, runtime, dev_dir, dry):
    for d in sim_devices(dev_dir):
        if d['name'] == name and d.get('isAvailable', True):
            return d['udid'], False
    if dry:
        return '(would create)', True
    udid = simctl(['create', name, device_type, runtime], dev_dir).stdout.strip()
    return udid, True


def pretty_id(identifier):
    if not identifier:
        return ''
    s = identifier.rsplit('.', 1)[-1].replace('-', ' ')
    return re.sub(r'^(iOS|watchOS|tvOS|visionOS|xrOS) (\d+) (\d+)$', r'\1 \2.\3', s)


def assign_resources(profile, area_key, specs, dry, created, taken=None):
    """Return (text for prompts, [ {name, udid} ]). Names in `taken` (used by another area of this
    run, or by a live run) are replaced by one named after this area, so no two agents share a device."""
    res = profile.get('resources') or {}
    kind = res.get('type', 'none')
    if kind != 'ios-simulator':
        text = res.get('text', {}).get(area_key) if isinstance(res.get('text'), dict) else None
        return (text or res.get('defaultText') or 'none assigned'), []
    dev_dir = res.get('developerDir')
    lines, sims = [], []
    taken = taken if taken is not None else set()
    for i, spec in enumerate(specs or [{}]):
        suffix = spec.get('suffix') or area_key
        name = '%s %s' % (res.get('namePrefix', 'AAA'), suffix)
        if name in taken:
            alt = '%s %s%s' % (res.get('namePrefix', 'AAA'), area_key, '' if i == 0 else '-%d' % (i + 1))
            print('note: simulator "%s" is already used (this run or a live run); %s gets "%s"' % (name, area_key, alt))
            name = alt
        taken.add(name)
        dtype = spec.get('deviceType') or res['deviceType']
        rt = spec.get('runtime') or res['runtime']
        udid, made = ensure_sim(name, dtype, rt, dev_dir, dry)
        if made and name not in created:
            created.append(name)
        sims.append({'name': name, 'udid': udid})
        role = (' (%s)' % spec['label']) if spec.get('label') else ''
        lines.append('Simulator "%s" (%s, %s) = %s%s' % (name, pretty_id(dtype), pretty_id(rt), udid, role))
    prefix = 'Export DEVELOPER_DIR=%s before xcodebuild, simctl or swift. ' % dev_dir if dev_dir else ''
    return prefix + '; '.join(lines) + '.', sims


# ----------------------------------------------------------------------------- setup
ORCH_RULES = """## Standing rules (from earlier AAA passes; see the aaa-game-polish skill's references/lessons.md)
- Mid-run guidance goes here, dated. Nobody sends messages to running agents; every agent reads this file at the start of its round.
- Each critic judges only what its area owns. Defects owned by another area go to notes/crossarea/<owner>.md (also for owners that are not in this run: those become issue proposals) and never block the reporting area.
- An area round that beats its last merged score by the ratchet gain with no regressions merges into the integration branch at once, so other areas build on it. Pass = the score bar and 0 blocking.
- A blocker that survives the root-cause threshold gets a root-cause-only round (effort xhigh, proof required). If it survives the ask threshold, it is held: a question goes to questions/<area>--<key>--r<round>.md, the user is notified, the area keeps working on everything else, and the key waits for the answers/ file of the same name.
- Generated assets come only from the generation tools named in the project rules; never a code substitute. When the tool is down, write requests/generation-needed-*.md and carry on with other work.
- Performance proofs are measured at low host load with interleaved pairs.
- Never push, never touch the production branch, never merge another area's branch, never use bare git stash.
"""


def check_state_root(state_root, wts, allow_temp):
    """The state folder must survive restarts and must not sit inside a checkout."""
    real = os.path.realpath(state_root)
    temp_roots = [os.path.realpath(p) for p in ('/tmp', '/private/tmp', '/var/folders', '/private/var/folders')]
    if not allow_temp and any(real == t or real.startswith(t + os.sep) for t in temp_roots):
        die('state root %s is under a temporary folder that a restart wipes; choose a persistent folder (or pass --allow-temp-state for a test)' % state_root)
    for path, _ in wts:
        rp = os.path.realpath(path)
        if real == rp or real.startswith(rp + os.sep):
            die('state root %s is inside the checkout %s; keep it outside every checkout' % (state_root, path))


AREA_REQUIRED = ('key', 'title', 'owns', 'notOwned', 'scenes')
INHERITED = ('standards', 'criticExtra', 'effort', 'generation', 'priority', 'codePrefix', 'scenePrefix', 'simulators', 'ja')


def resolve_area(ar, catalog, source):
    ar = dict(ar)
    base = ar.get('inherits')
    if base:
        if base not in catalog:
            die('%s: area %s inherits unknown profile area %s' % (source, ar.get('key'), base))
        for f in INHERITED:
            if f not in ar and f in catalog[base]:
                ar[f] = catalog[base][f]
        if 'simulators' not in ar:
            # Reuse the parent area's simulator instead of creating one per feature key.
            ar['simulators'] = catalog[base].get('simulators') or [{'suffix': base}]
    missing = [f for f in AREA_REQUIRED if not ar.get(f)]
    if missing:
        die('%s: area %s is missing %s' % (source, ar.get('key', '<no key>'), ', '.join(missing)))
    if not re.match(r'^[a-z0-9][a-z0-9-]*$', ar['key']):
        die('%s: area key %r must be lowercase letters, digits and "-"' % (source, ar['key']))
    return ar


def owns_tokens(text):
    return set(t.rstrip('.,;)') for t in re.findall(r'[\w./*+-]+\.(?:swift|json|md|py|sh|js|ts|tsx|kt)|[\w./+-]+/\*\*', text or ''))


def default_state_root(prof, main):
    root = prof.get('stateRoot') or os.path.join(os.path.dirname(main), os.path.basename(main) + '-aaa')
    return root if os.path.isabs(root) else os.path.normpath(os.path.join(main, root))


def cmd_setup(a):
    profile_path = find_profile(a.profile)
    profile_dir = os.path.dirname(profile_path)
    prof = read_json(profile_path)
    if not prof:
        die('cannot parse profile ' + profile_path)
    repo = git(['rev-parse', '--show-toplevel'], profile_dir).stdout.strip()
    wts = worktrees(repo)
    main = wts[0][0]
    ib = prof.get('integrationBranch', 'develop')
    if not git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + ib], main, check=False).stdout.strip():
        die('integration branch %s does not exist' % ib)
    merge_co = prof.get('mergeCheckout', 'auto')
    if merge_co in (None, '', 'auto'):
        merge_co = next((p for p, b in wts if b == ib), None)
        if not merge_co:
            die('no checkout has %s checked out; set mergeCheckout in the profile or check it out somewhere' % ib)
    if a.state_root:
        state_root = os.path.abspath(a.state_root)  # a CLI path resolves against the cwd, like the other flags
    else:
        state_root = default_state_root(prof, main)  # profile paths resolve from the main checkout
    check_state_root(state_root, wts, a.allow_temp_state)
    run = a.run
    if not re.match(r'^[A-Za-z0-9._-]+$', run):
        die('run id may only contain letters, digits, ".", "_" and "-"')
    S = os.path.join(state_root, run)
    if os.path.exists(os.path.join(S, 'run.json')) and not a.reuse:
        die('%s already exists; use aaa.py carry to continue it, or --reuse to add areas' % S)

    d = dict(DEFAULTS)
    d.update(prof.get('defaults') or {})
    for k, v in (('maxRounds', a.max_rounds), ('cap', a.cap)):
        if v is not None:
            d[k] = v

    catalog = {x['key']: x for x in prof.get('areas', [])}
    extra_raw = read_json(a.extra_areas, None) if a.extra_areas else []
    if extra_raw is None or not isinstance(extra_raw, list):
        die('--extra-areas must be a readable JSON list of area objects')
    extra = [resolve_area(e, catalog, os.path.basename(a.extra_areas)) for e in extra_raw]
    extra_keys = [e['key'] for e in extra]
    clash = [k for k in extra_keys if k in catalog]
    if clash:
        die('extra area keys clash with profile areas: %s (pick feature-specific keys)' % ', '.join(clash))
    if a.areas:
        keys = [k.strip() for k in a.areas.split(',') if k.strip()]
        missing = [k for k in keys if k not in catalog and k not in extra_keys]
        if missing:
            die('unknown areas: %s (profile has %s)' % (', '.join(missing), ', '.join(catalog)))
    elif extra:
        keys = []
    else:
        keys = [k for k, v in catalog.items() if not v.get('onHold')]
    chosen = [resolve_area(catalog[k], catalog, 'profile') for k in keys if k in catalog] + extra
    seen = set()
    chosen = [c for c in chosen if not (c['key'] in seen or seen.add(c['key']))]
    if not chosen:
        die('no areas selected')
    goals = read_json(a.goals, None) if a.goals else {}
    if goals is None or not isinstance(goals, dict):
        die('--goals must be a readable JSON object {area: {goals, issues}}')
    stray = [k for k in goals if k not in [c['key'] for c in chosen] and not k.startswith('_')]
    if stray:
        die('--goals names areas that are not in this run: %s' % ', '.join(stray))

    live = [c for c in chosen if not c.get('onHold')]
    for i, x in enumerate(live):
        for y in live[i + 1:]:
            both = owns_tokens(x['owns']) & owns_tokens(y['owns'])
            if both:
                print('warning: %s and %s both own %s; give each file one owner' % (x['key'], y['key'], ', '.join(sorted(both))))

    dry = a.dry_run
    if not dry:
        for sub in ('wt', 'notes/crossarea', 'verdicts/integration', 'evidence', 'requests', 'questions', 'answers', 'runs/yield'):
            os.makedirs(os.path.join(S, sub), exist_ok=True)

    prefix = prof.get('branchPrefix', 'claude/aaa-')
    created, run_areas, args_areas = [], {}, []
    taken = set()
    for rj in glob.glob(os.path.join(state_root, '*', 'run.json')):
        other = read_json(rj, {}) or {}
        if os.path.dirname(rj) == S or not any(not l.get('end') for l in other.get('launches', [])):
            continue
        for oa in other.get('areas', {}).values():
            taken.update(x['name'] for x in oa.get('sims', []))
    for ar in chosen:
        key = ar['key']
        branch = '%s%s-%s' % (prefix, run, key)
        wt = os.path.join(S, 'wt', key)
        if not ar.get('onHold') and not dry and not os.path.exists(wt):
            if git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch], main, check=False).stdout.strip():
                git(['worktree', 'add', wt, branch], main)
            else:
                git(['worktree', 'add', '-b', branch, wt, ib], main)
        res_text, sims = ('none assigned', [])
        if not ar.get('onHold') and not a.no_resources:
            res_text, sims = assign_resources(prof, key, ar.get('simulators'), dry, created, taken)
        gv = goals.get(key)
        g = gv if isinstance(gv, dict) else ({'goals': gv} if gv else {})
        run_areas[key] = {'branch': branch, 'worktree': wt, 'sims': sims}
        args_areas.append({
            'key': key, 'ja': ar.get('ja', ''), 'title': ar.get('title', key), 'branch': branch,
            'priority': ar.get('priority', 0), 'effort': ar.get('effort', 'high'),
            'generation': bool(ar.get('generation')), 'onHold': bool(ar.get('onHold')),
            'startAfter': [k for k in ar.get('startAfter', []) if k in [c['key'] for c in chosen]],
            'owns': load_text(profile_dir, ar.get('owns')), 'notOwned': load_text(profile_dir, ar.get('notOwned')),
            'scenes': load_text(profile_dir, ar.get('scenes')), 'standards': load_text(profile_dir, ar.get('standards')),
            'criticExtra': load_text(profile_dir, ar.get('criticExtra')),
            'codePrefix': ar.get('codePrefix', ''), 'scenePrefix': ar.get('scenePrefix', ''),
            'goals': g.get('goals') or ar.get('goals', ''), 'issues': g.get('issues') or ar.get('issues', ''),
            'resources': res_text,
        })
        if not ar.get('onHold') and not dry:
            for sub in ('verdicts', 'evidence'):
                os.makedirs(os.path.join(S, sub, key), exist_ok=True)
            write_text(os.path.join(S, 'notes', key + '.md'), '# %s notes (run %s)\n\nContracts other areas rely on, the ranked audit, and the status of each blocking key.\n' % (key, run), overwrite=False)
    run_keys = [x['key'] for x in args_areas if not x['onHold']]
    if not dry:
        for owner in set(run_keys) | set(catalog):
            write_text(os.path.join(S, 'notes', 'crossarea', owner + '.md'),
                       '# Findings owned by %s\n\n%s\n' % (owner, 'Appended by other areas\' critics and the integrated critic. Mark each "fixed in <commit>".' if owner in run_keys else
                       'This area is NOT in the run. The orchestrator turns these findings into issue proposals at the end.'), overwrite=False)

    shared_text, shared_sims = {}, {}
    res_cfg = prof.get('resources') or {}
    for role in ('merge', 'integration'):
        specs = (res_cfg.get('shared') or {}).get(role)
        if specs is None:
            specs = [{'suffix': role}]
        if a.no_resources:
            shared_text[role], shared_sims[role] = 'none assigned', []
        else:
            shared_text[role], shared_sims[role] = assign_resources(prof, role, specs, dry, created)

    t = prof.get('text') or {}
    text = {k: load_text(profile_dir, t.get(k)) for k in ('context', 'commands', 'generation', 'baselineFailures', 'rubric', 'integratedScenes')}
    if a.integrated_scenes:
        text['integratedScenes'] = load_text(os.getcwd(), a.integrated_scenes)
    text['generationCheck'] = load_text(profile_dir, prof.get('generationCheck') or t.get('generationCheck'))
    ib_sha = git(['rev-parse', ib], main).stdout.strip()
    args = {
        'runId': run,
        'attribution': a.attribution or prof.get('attribution', ''),
        'maxRounds': d['maxRounds'],
        'pass': {'score': d['pass']},
        'ratchet': {'enabled': d['ratchet'], 'minGain': d['minGain']},
        'stuck': {'rootCauseAfter': d['rootCauseAfter'], 'askAfter': d['askAfter'], 'graceWaits': d.get('holdGraceWaits', 2)},
        'integrated': {'everyMerges': d['integratedEvery'], 'atEnd': d['integratedAtEnd'], 'effort': d['integratedEffort']},
        'tokenCap': a.token_cap,
        'quietLoad': d['quietLoad'],
        'concurrency': {'cap': d['cap'], 'shedCap': min(d['shedCap'], d['cap']), 'shedLoad5': d['shedLoad5'], 'monitor': d['monitor'], 'capRev': 0},
        'notify': prof.get('notify') or {},
        'project': {'name': prof.get('name', os.path.basename(main)), 'stateDir': S, 'integrationBranch': ib, 'mergeCheckout': merge_co, 'lang': prof.get('lang', 'en')},
        'text': text,
        'resources': shared_text,
        'areas': args_areas,
        'carry': {},
        'passed': [],
    }

    if dry:
        print('DRY RUN: nothing was written, no worktree, branch or simulator was created.')
        print('state folder would be: ' + S)
    else:
        write_json(os.path.join(S, 'args.json'), args)
        write_json(os.path.join(S, 'runs', 'cap.json'), {'cap': d['cap'], 'rev': 0})
        meta = read_json(os.path.join(S, 'run.json'), {}) or {}
        meta.update({
            'runId': run, 'created': meta.get('created', now()), 'profile': profile_path, 'mainCheckout': main,
            'mergeCheckout': merge_co, 'stateDir': S, 'integrationBranch': ib, 'integrationShaAtStart': meta.get('integrationShaAtStart', ib_sha),
            'productionBranch': prof.get('productionBranch', 'main'), 'workflow': WORKFLOW,
            'developerDir': res_cfg.get('developerDir'),
            'areas': dict(meta.get('areas', {}), **run_areas), 'sharedSims': shared_sims, 'launches': meta.get('launches', []),
            'createdSims': sorted(set(meta.get('createdSims', []) + created)),
        })
        write_json(os.path.join(S, 'run.json'), meta)
        decisions = ''
        if a.decisions:
            with open(a.decisions) as f:
                decisions = f.read().strip()
        orch = os.path.join(S, 'notes', 'orchestrator.md')
        if a.reuse and os.path.exists(orch):
            if decisions:
                with open(orch, 'a') as f:
                    f.write('\n## %s: added decisions (setup --reuse)\n%s\n' % (now(), decisions))
        else:
            write_text(orch, '# Orchestrator notes: run %s (%s)\n\nRead every round. Dated entries override older ones.\n\n## %s: the user\'s decisions for this run\n%s\n\n%s'
                       % (run, prof.get('name', ''), now(), decisions or '(none recorded)', ORCH_RULES))
        print('state folder: ' + S)
    print('integration branch: %s at %s; merges land in %s' % (ib, ib_sha[:8], merge_co))
    w = max([len(x['key']) for x in args_areas] + [11]) + 1
    for ar in args_areas:
        print('  %-*s %s%s' % (w, ar['key'], 'ON HOLD' if ar['onHold'] else ar['branch'], '' if ar['onHold'] else '  | ' + ar['resources'][:140]))
    for role in ('merge', 'integration'):
        print('  %-*s %s' % (w, role, shared_text[role][:160]))
    if created:
        print('%s simulators: %s' % ('would create' if dry else 'created', ', '.join(created)))
    if dry and a.print_args:
        print(json.dumps(args, ensure_ascii=False, indent=2))
    if not dry:
        print('\nnext: python3 %s mark %s launched, then Workflow(scriptPath=%s, args=<contents of %s>)' % (os.path.abspath(__file__), S, WORKFLOW, os.path.join(S, 'args.json')))


# ----------------------------------------------------------------------------- reading state
def verdicts(S, key, kind):
    out = []
    for p in glob.glob(os.path.join(S, 'verdicts', key, 'r*-%s.json' % kind)):
        m = re.search(r'/r(\d+)-%s\.json$' % kind, p)
        if m:
            out.append((int(m.group(1)), p, read_json(p, {}) or {}))
    return sorted(out)


def ledger(S):
    rows = []
    try:
        with open(os.path.join(S, 'ledger.jsonl')) as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except ValueError:
                        pass
    except OSError:
        pass
    return rows


def keys_of(v):
    return [b.get('key') or b.get('title') for b in (v.get('blockingIssues') or [])]


def area_state(S, key, wt):
    crit = verdicts(S, key, 'critic')
    impl = verdicts(S, key, 'impl')
    led = [r for r in ledger(S) if r.get('area') == key]
    events = sorted([(r, 1, 'impl', p, v) for r, p, v in impl] + [(r, 2, 'critic', p, v) for r, p, v in crit])
    counts = {}
    for r, _, kind, p, v in events:
        if kind == 'impl':
            for k in v.get('answersApplied') or []:
                counts[k] = 0
        else:
            counts = {k: counts.get(k, 0) + 1 for k in keys_of(v)}
    last_c = crit[-1] if crit else None
    last_i = impl[-1] if impl else None
    head = git(['rev-parse', 'HEAD'], wt, check=False).stdout.strip() if os.path.isdir(wt) else ''
    dirty = bool(git(['status', '--porcelain'], wt, check=False).stdout.strip()) if os.path.isdir(wt) else False
    reviewed = (last_c[2].get('commitReviewed') or '') if last_c else ''
    if not re.fullmatch(r'[0-9a-f]{7,40}', reviewed):
        reviewed = ''  # only a commit hash may reach git
    unjudged = bool(last_c and head and reviewed and not head.startswith(reviewed[:7]) and not reviewed.startswith(head[:7]))
    if last_c and unjudged:
        # Commits after the reviewed one that only merge the integration branch are not new work.
        log = git(['log', '--format=%P', '--end-of-options', reviewed + '..' + head], wt, check=False).stdout.split('\n')
        unjudged = any(len(l.split()) < 2 for l in log if l.strip())
    blocking = keys_of(last_c[2]) if last_c else []
    held, answered, last_answer = {}, {}, {}
    for k in blocking:
        qs = []
        for p in glob.glob(os.path.join(S, 'questions', '%s--%s--r*.md' % (key, file_key(k)))):
            m = re.search(r'--r(\d+)\.md$', p)
            if m:
                qs.append((int(m.group(1)), p))
        if not qs:
            continue
        qs.sort()
        rq, q = qs[-1]
        ans = os.path.join(S, 'answers', os.path.basename(q))
        entry = {'askedRound': rq, 'file': q, 'answer': ans}
        prev = [os.path.join(S, 'answers', os.path.basename(p)) for r, p in qs[:-1]
                if os.path.exists(os.path.join(S, 'answers', os.path.basename(p)))]
        if prev:
            entry['previous'] = prev[-1]
            last_answer[k] = prev[-1]
        if os.path.exists(ans):
            applied = any(r > rq and os.path.getmtime(p) >= os.path.getmtime(ans) for r, p, v in impl)
            if applied:
                last_answer[k] = ans
            else:
                answered[k] = ans
        else:
            held[k] = entry
    merged = led[-1] if led else None
    passed = any(r.get('kind') == 'pass' for r in led) or bool(last_c and last_c[2].get('pass') and not impl)
    return {
        'critics': crit, 'impls': impl, 'ledger': led, 'counts': counts, 'lastCritic': last_c, 'lastImpl': last_i,
        'head': head, 'dirty': dirty, 'unjudged': unjudged, 'blocking': blocking, 'held': held, 'answered': answered, 'lastAnswer': last_answer,
        'mergedScore': merged['score'] if merged else (crit[0][2].get('overallScore') if crit else None),
        'mergedRound': merged['round'] if merged else (crit[0][0] if crit else None), 'passed': passed,
    }


def load_run(S):
    S = os.path.abspath(S)
    meta = read_json(os.path.join(S, 'run.json'))
    args = read_json(os.path.join(S, 'args.json'))
    if not meta or not args:
        die('%s is not an aaa-game-polish state folder (run.json / args.json missing)' % S)
    return S, meta, args


def booted_sims(meta):
    try:
        devs = {d['udid']: d for d in sim_devices(meta.get('developerDir'))}
    except SystemExit:
        return []
    out = []
    for key, ar in meta.get('areas', {}).items():
        for s in ar.get('sims', []):
            if devs.get(s['udid'], {}).get('state') == 'Booted':
                out.append((key, s['name'], s['udid']))
    for role, sims in (meta.get('sharedSims') or {}).items():
        for s in sims:
            if devs.get(s['udid'], {}).get('state') == 'Booted':
                out.append((role, s['name'], s['udid']))
    return out


# ----------------------------------------------------------------------------- status / summary
def status_lines(S, meta, args):
    lines = ['run %s  (%s)  state %s' % (args['runId'], args['project']['name'], S)]
    try:
        lines.append('host load: ' + sh(['sysctl', '-n', 'vm.loadavg'], check=False).stdout.strip())
    except OSError:
        pass
    lines.append('')
    kw = max([len(x['key']) for x in args['areas']] + [11]) + 1
    lines.append('%-*s %-14s %-14s %-6s %-6s %-7s %s' % (kw, 'area', 'state', 'round', 'score', 'block', 'merged', 'notes'))
    for ar in args['areas']:
        key = ar['key']
        if ar.get('onHold'):
            lines.append('%-*s on hold' % (kw, key))
            continue
        st = area_state(S, key, meta['areas'].get(key, {}).get('worktree', ''))
        lc = st['lastCritic']
        rnd = ('r%d' % lc[0]) if lc else '-'
        if st['lastImpl'] and (not lc or st['lastImpl'][0] > lc[0]):
            rnd += ' (impl r%d)' % st['lastImpl'][0]
        state = 'passed' if st['passed'] else ('held' if st['held'] else ('not started' if not lc else 'in progress'))
        notes = []
        if st['held']:
            notes.append('held: ' + ', '.join(st['held']))
        if st['answered']:
            notes.append('answered, to apply: ' + ', '.join(st['answered']))
        stuck = [k for k, c in st['counts'].items() if c >= args['stuck']['rootCauseAfter']]
        if stuck:
            notes.append('stuck: ' + ', '.join('%s x%d' % (k, st['counts'][k]) for k in stuck))
        if st['dirty']:
            notes.append('DIRTY worktree')
        if st['unjudged']:
            notes.append('unjudged commits')
        if os.path.exists(os.path.join(S, 'runs', 'yield', key)):
            notes.append('yield flag set')
        lines.append('%-*s %-14s %-14s %-6s %-6s %-7s %s' % (
            kw, key, state, rnd, lc[2].get('overallScore', '?') if lc else '-', len(st['blocking']) if lc else '-',
            st['mergedScore'] if st['mergedScore'] is not None else '-', '; '.join(notes)))
    led = ledger(S)
    lines.append('')
    lines.append('merges into %s: %d' % (args['project']['integrationBranch'], len(led)))
    for r in led[-12:]:
        lines.append('  %s r%s %s %s -> %s at %s' % (r.get('area'), r.get('round'), r.get('kind'), r.get('from'), r.get('score'), str(r.get('integrationSha', ''))[:8]))
    open_q = [p for p in sorted(glob.glob(os.path.join(S, 'questions', '*.md'))) if not os.path.exists(os.path.join(S, 'answers', os.path.basename(p)))]
    lines.append('')
    lines.append('open questions: %d' % len(open_q))
    for p in open_q:
        lines.append('  ' + p)
    integ = sorted(glob.glob(os.path.join(S, 'verdicts', 'integration', '*.json')), key=os.path.getmtime)
    if integ:
        v = read_json(integ[-1], {}) or {}
        lines.append('latest integrated critic: %s/100 at %s, %d issue proposals (%s)' % (v.get('overallScore', '?'), str(v.get('integrationSha', ''))[:8], len(v.get('issues') or []), integ[-1]))
    run_keys = [x['key'] for x in args['areas'] if not x.get('onHold')]
    outside = []
    for p in sorted(glob.glob(os.path.join(S, 'notes', 'crossarea', '*.md'))):
        owner = os.path.basename(p)[:-3]
        if owner in run_keys:
            continue
        with open(p) as f:
            body = [l for l in f.read().splitlines()[3:] if l.strip()]
        if body:
            outside.append('%s (%d lines)' % (p, len(body)))
    if outside:
        lines.append('findings for areas outside this run (turn them into issue proposals): ' + '; '.join(outside))
    open_l = [l for l in meta.get('launches', []) if not l.get('end')]
    if open_l:
        lines.append('launched and not marked ended: ' + ', '.join('%s since %s' % (l.get('id') or '?', l.get('start')) for l in open_l))
    booted = booted_sims(meta)
    if booted:
        lines.append('booted run simulators: ' + ', '.join('%s (%s)' % (n, k) for k, n, _ in booted))
    if os.path.exists(os.path.join(S, 'runs', 'merge.lock')):
        lines.append('merge.lock is present (a merge is running, or a stale lock after an interruption)')
    return lines


def cmd_status(a):
    S, meta, args = load_run(a.state)
    print('\n'.join(status_lines(S, meta, args)))


def cmd_summary(a):
    S, meta, args = load_run(a.state)
    body = status_lines(S, meta, args)
    md = ['# AAA polish run %s: summary (%s)' % (args['runId'], now()), '', '```'] + body + ['```', '']
    md.append('## Next')
    md.append('- Continue: `python3 %s carry %s`, then launch the workflow with the new args.json.' % (os.path.abspath(__file__), S))
    md.append('- Answer a held question: `python3 %s answer %s <area> <key> --text "..."`.' % (os.path.abspath(__file__), S))
    md.append('- Nothing is pushed. Pushing and the production branch need the user\'s explicit OK.')
    write_text(os.path.join(S, 'SUMMARY.md'), '\n'.join(md) + '\n')
    print('\n'.join(md))


# ----------------------------------------------------------------------------- carry
def cmd_carry(a):
    S, meta, args = load_run(a.state)
    keep = [k.strip() for k in a.areas.split(',')] if a.areas else None
    carry, passed, areas = {}, [], []
    for ar in args['areas']:
        key = ar['key']
        if keep is not None and key not in keep:
            continue
        areas.append(ar)
        if ar.get('onHold'):
            continue
        st = area_state(S, key, meta['areas'].get(key, {}).get('worktree', ''))
        if st['dirty']:
            print('warning: %s has uncommitted changes; run aaa.py stop first (WIP commit)' % key)
        if st['passed']:
            passed.append(key)
            continue
        lc, li = st['lastCritic'], st['lastImpl']
        if not lc:
            carry[key] = {'startRound': 0, 'anyImplBefore': bool(li)}
            if li:
                carry[key].update({'startRound': li[0], 'criticFirst': True, 'lastImpl': {'file': li[1], 'commit': li[2].get('commit', '')}})
            else:
                wt = meta['areas'].get(key, {}).get('worktree', '')
                start = meta.get('integrationShaAtStart', '')
                ahead = git(['rev-list', '--count', start + '..HEAD'], wt, check=False).stdout.strip() if os.path.isdir(wt) and start else '0'
                if ahead not in ('', '0'):
                    # Work was committed (e.g. a WIP of an interrupted first round) before any baseline
                    # verdict: judge it as round 1, not as a baseline of the untouched branch.
                    carry[key].update({'startRound': 1, 'criticFirst': True, 'anyImplBefore': True})
                    print('note: %s has %s commits but no verdict yet; it starts with a critic at r1 (no baseline)' % (key, ahead))
            continue
        impl_after = bool(li and li[0] > lc[0])
        critic_first = impl_after or st['unjudged']
        start = (li[0] if impl_after else lc[0] + 1)
        c = {
            'startRound': start, 'criticFirst': critic_first,
            'lastCriticFile': lc[1], 'lastScore': lc[2].get('overallScore'), 'lastCommit': lc[2].get('commitReviewed', ''),
            'blockingKeys': st['blocking'], 'blockerCounts': {k: v for k, v in st['counts'].items() if k in st['blocking']},
            'held': st['held'], 'answered': st['answered'], 'lastAnswer': st['lastAnswer'],
            'mergedScore': st['mergedScore'], 'mergedRound': st['mergedRound'], 'anyImplBefore': bool(li),
        }
        if impl_after:
            c['lastImpl'] = {'file': li[1], 'commit': li[2].get('commit', '')}
        carry[key] = c
    args['areas'] = areas
    args['carry'] = carry
    args['passed'] = passed
    if a.max_rounds is not None:
        args['maxRounds'] = a.max_rounds
    if a.cap is not None:
        args['concurrency']['cap'] = a.cap
        args['concurrency']['shedCap'] = min(args['concurrency'].get('shedCap', a.cap), a.cap)
    if a.token_cap is not None:
        args['tokenCap'] = a.token_cap
    cap = read_json(os.path.join(S, 'runs', 'cap.json'), {}) or {}
    args['concurrency']['capRev'] = cap.get('rev', 0)
    write_json(os.path.join(S, 'args.json'), args)
    for key, c in carry.items():
        print('%-12s start r%s%s, last %s, blocking %s%s%s' % (
            key, c['startRound'], ' (judge first)' if c.get('criticFirst') else '', c.get('lastScore', '-'),
            ', '.join('%s x%d' % (k, c.get('blockerCounts', {}).get(k, 0)) for k in c.get('blockingKeys', [])) or '-',
            ('; held ' + ', '.join(c['held'])) if c.get('held') else '', ('; answered ' + ', '.join(c['answered'])) if c.get('answered') else ''))
    if passed:
        print('passed (left out): ' + ', '.join(passed))
    print('\nwrote %s; launch: Workflow(scriptPath=%s, args=<its contents>)' % (os.path.join(S, 'args.json'), WORKFLOW))


# ----------------------------------------------------------------------------- answer / stop
def cmd_answer(a):
    S, meta, args = load_run(a.state)
    if a.area not in [x['key'] for x in args['areas']]:
        die('unknown area ' + a.area)
    text = a.text
    if a.file:
        with open(a.file) as f:
            text = f.read()
    if not text:
        die('give --text or --file')
    qs = []
    for p in glob.glob(os.path.join(S, 'questions', '%s--%s--r*.md' % (a.area, file_key(a.key)))):
        m = re.search(r'--r(\d+)\.md$', p)
        if m:
            qs.append((int(m.group(1)), p))
    if a.round is not None:
        name = '%s--%s--r%d.md' % (a.area, file_key(a.key), a.round)
    elif qs:
        name = os.path.basename(sorted(qs)[-1][1])
    else:
        die('no question for %s / %s in %s/questions (pass --round to answer anyway)' % (a.area, a.key, S))
    p = os.path.join(S, 'answers', name)
    if os.path.exists(p):
        print('note: replacing the earlier answer in ' + p)
    write_text(p, '# Answer from the user (%s)\n\n%s\n' % (now(), text.strip()))
    print('wrote ' + p)


def cmd_mark(a):
    S, meta, args = load_run(a.state)
    launches = meta.get('launches', [])
    if a.what == 'launched':
        launches.append({'id': a.id or '', 'start': now(), 'end': None})
    else:
        for l in reversed(launches):
            if not l.get('end'):
                l['end'] = now()
                break
    meta['launches'] = launches
    write_json(os.path.join(S, 'run.json'), meta)
    with open(os.path.join(S, 'runs', 'launches.txt'), 'a') as f:
        f.write('%s %s %s\n' % (now(), a.what, a.id or ''))
    print('%s: %s %s' % (S, a.what, a.id or ''))


def cmd_live(a):
    profile_path = find_profile(a.profile)
    prof = read_json(profile_path) or {}
    main = worktrees(git(['rev-parse', '--show-toplevel'], os.path.dirname(profile_path)).stdout.strip())[0][0]
    root = os.path.abspath(a.state_root) if a.state_root else default_state_root(prof, main)
    print('state root: ' + root)
    found = 0
    for rj in sorted(glob.glob(os.path.join(root, '*', 'run.json'))):
        meta = read_json(rj, {}) or {}
        if not any(not l.get('end') for l in meta.get('launches', [])):
            continue
        found += 1
        args = read_json(os.path.join(os.path.dirname(rj), 'args.json'), {}) or {}
        print('LIVE %s (%s)' % (meta.get('runId'), os.path.dirname(rj)))
        for ar in args.get('areas', []):
            if not ar.get('onHold'):
                print('  %s owns %s' % (ar['key'], ', '.join(sorted(owns_tokens(ar.get('owns', ''))))[:300]))
    if not found:
        print('no live aaa-game-polish runs under ' + root)
    print('(other sessions may still edit the same files outside this skill: check recent branches and running sessions too)')


def cmd_stop(a):
    S, meta, args = load_run(a.state)
    attr = args.get('attribution', '')
    for key, ar in meta.get('areas', {}).items():
        wt = ar.get('worktree')
        if not wt or not os.path.isdir(wt):
            continue
        if git(['status', '--porcelain'], wt, check=False).stdout.strip():
            git(['add', '-A'], wt)
            msg = 'wip(aaa-%s): interrupted (run %s, %s)' % (key, args['runId'], now())
            if attr:
                msg += '\n\n' + attr
            git(['commit', '-q', '-m', msg], wt)
            print('%s: WIP commit %s' % (key, git(['rev-parse', '--short', 'HEAD'], wt).stdout.strip()))
    if not a.keep_resources:
        for owner, name, udid in booted_sims(meta):
            simctl(['shutdown', udid], meta.get('developerDir'), check=False)
            print('shut down %s (%s)' % (name, owner))
    if a.delete_created:
        busy = {u for _, _, u in booted_sims(meta)} if a.keep_resources else set()
        devs = {d['name']: d for d in sim_devices(meta.get('developerDir'))}
        for name in meta.get('createdSims', []):
            d = devs.get(name)
            if d and d['udid'] not in busy:
                simctl(['delete', d['udid']], meta.get('developerDir'), check=False)
                print('deleted simulator %s (created by this run)' % name)
    for f in glob.glob(os.path.join(S, 'runs', 'yield', '*')):
        os.remove(f)
    for l in reversed(meta.get('launches', [])):
        if not l.get('end'):
            l['end'] = now()
            write_json(os.path.join(S, 'run.json'), meta)
            break
    lock = os.path.join(S, 'runs', 'merge.lock')
    if os.path.isdir(lock):
        print('note: %s exists; remove it (rmdir) once you are sure no merge agent is still running' % lock)
    cmd_summary(a)


# ----------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('setup')
    p.add_argument('--run', required=True, help='run id, e.g. 2026-11-10-full or 2026-11-10-inventory')
    p.add_argument('--profile')
    p.add_argument('--areas', help='comma-separated area keys from the profile (default: all not on hold)')
    p.add_argument('--extra-areas', help='JSON list of ad-hoc area objects (feature mode)')
    p.add_argument('--goals', help='JSON {area: {goals, issues}} for this run')
    p.add_argument('--decisions', help='markdown file with the user\'s up-front answers')
    p.add_argument('--attribution', help='the commit attribution line to use')
    p.add_argument('--max-rounds', type=int)
    p.add_argument('--cap', type=int)
    p.add_argument('--token-cap', type=int, help='output tokens after which no new round starts')
    p.add_argument('--state-root', help='override the profile\'s stateRoot (state folders live in <root>/<run>); resolves against the cwd')
    p.add_argument('--allow-temp-state', action='store_true', help='allow a state root under /tmp (tests only)')
    p.add_argument('--integrated-scenes', help='what the integrated critic captures in this run (text or a .md file); feature runs set this')
    p.add_argument('--print-args', action='store_true', help='with --dry-run: print the args object')
    p.add_argument('--no-resources', action='store_true')
    p.add_argument('--reuse', action='store_true')
    p.add_argument('--dry-run', action='store_true')
    p.set_defaults(fn=cmd_setup)
    p = sub.add_parser('status')
    p.add_argument('state')
    p.set_defaults(fn=cmd_status)
    p = sub.add_parser('summary')
    p.add_argument('state')
    p.set_defaults(fn=cmd_summary)
    p = sub.add_parser('carry')
    p.add_argument('state')
    p.add_argument('--areas')
    p.add_argument('--max-rounds', type=int)
    p.add_argument('--cap', type=int)
    p.add_argument('--token-cap', type=int)
    p.set_defaults(fn=cmd_carry)
    p = sub.add_parser('answer')
    p.add_argument('state')
    p.add_argument('area')
    p.add_argument('key')
    p.add_argument('--text')
    p.add_argument('--file')
    p.add_argument('--round', type=int, help='the round the question was asked in (default: the latest question for that key)')
    p.set_defaults(fn=cmd_answer)
    p = sub.add_parser('stop')
    p.add_argument('state')
    p.add_argument('--keep-resources', action='store_true')
    p.add_argument('--delete-created', action='store_true', help='also delete the simulators this run created (not the reused ones)')
    p.set_defaults(fn=cmd_stop)
    p = sub.add_parser('mark')
    p.add_argument('state')
    p.add_argument('what', choices=['launched', 'ended'])
    p.add_argument('--id', help='the workflow run id')
    p.set_defaults(fn=cmd_mark)
    p = sub.add_parser('live')
    p.add_argument('--profile')
    p.add_argument('--state-root')
    p.set_defaults(fn=cmd_live)
    a = ap.parse_args()
    a.fn(a)


if __name__ == '__main__':
    main()
