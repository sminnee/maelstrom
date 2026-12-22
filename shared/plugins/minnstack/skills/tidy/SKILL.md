---
name: tidy
description: Re-check the tidy list and the open ADR rollouts, and propose units of work. With `sweep [path]`, first review the code section by section and refresh the list. Invoked as `/tidy`.
---

# Tidy

The tidy list, `docs/tidy.md`, is the project's record of architectural debt. Its format is in `domain-modeling`'s TIDY-FORMAT.md: read it first. An entry uses the words of `codebase-design` for the code and of `domain-modeling` for the domain.

This skill edits only `docs/tidy.md`, its state files, and, after the user chooses, task drafts. Do not fix entries here.

Keep all state under `.drafts/tidy/`, so a compaction or a new session loses nothing:

- `inventory.json`: the output of `inventory.py` (sweep only).
- `ledger.md`: one line per section: checkbox, section name, paths, line count, churn (sweep only).
- `findings/<section>.md`: one reviewer report per section (sweep only).
- `recheck.md`: the verdict of each tidy entry and rollout item.
- `proposal.md`: the proposed units of work.

## 1. Resume or start

- When the session is in plan mode, stop and tell the user to relaunch the task with `--mode normal`. Plan mode blocks the state-file writes.
- When `$ARGUMENTS` starts with `sweep` and `ledger.md` names another target, ask the user before you start again.
- When `proposal.md` exists, show it as in step 5 and go to step 6.
- When `recheck.md` exists and has a verdict for each entry, go to step 5.
- When `$ARGUMENTS` starts with `sweep`:
  - When every section in `ledger.md` is ticked and `docs/tidy.md` has the collated findings, go to step 4.
  - When every section in `ledger.md` is ticked, go to the collation in step 3.
  - When `ledger.md` exists, go to step 3 at the first unticked section.
  - Otherwise continue at step 2.
- Otherwise go to step 4.

## 2. Inventory (sweep only)

Make the inventory with [inventory.py](inventory.py), from the project root. `<path>` is the rest of `$ARGUMENTS`, or nothing for the whole repo:

```bash
mkdir -p .drafts/tidy
python3 <this skill's directory>/inventory.py <path> > .drafts/tidy/inventory.json
```

It leaves out lockfiles, docs, data and config, test data, and vendored or built code, and counts them in `excluded_files`.

- When the project has generated or vendored code that the script counts, run it again with `--exclude <glob>` for each path. Use the same flags in each later run.
- Write `ledger.md`. Its header gives the target and the inventory's `counter`, `total_lines`, `units`, and `excluded_files`. Then write one line per inventory section, in the inventory's order: checkbox, section name, each path in backticks, line count, churn. Paths are relative to the repository root.
- You can rename a section. You can merge small sections of the same unit. Do not drop a section, and do not drop a unit.
- For each section with `tests_only: true`, find the code that its test files import: by import, not by file name. Move each test file to the line of that code's section. When one test file covers code in two sections, give it to one section and name it in both lines. Keep a test-only line only for tests that import no section's code, such as E2E tests.
- Run `python3 <this skill's directory>/inventory.py <path> --check .drafts/tidy/ledger.md`. When it lists `uncovered` files, add each to a ledger line and run the check again. The ledger is complete when the check exits 0.
- Write a `<note>` with the unit, section, and batch counts, and start step 3.

## 3. Sweep (sweep only)

1. Read [section-reviewer-prompt.md](section-reviewer-prompt.md). Spawn three read-only `Explore` reviewers in parallel, one for each of the next three unticked sections. Give each the prompt, its section name and paths, and the paths of `code-review/review-guide.md` and `code-review/reviewer-prompt.md` in the skills directory. When all three return, write each report to `findings/<section>.md`, then tick the three sections in `ledger.md`.
2. Compact only at a batch boundary. When the system prompt teaches `<compact-session>` and the batch is on disk, write `<compact-session min-tokens="200k">Running /tidy sweep. Ledger: .drafts/tidy/ledger.md; continue at the next unticked section</compact-session>` and end the turn. Do not compact while a reviewer runs: its report is not on disk yet.
3. Repeat until every section is ticked.
4. Collate. Run the step 2 check again, and confirm that each ledger section has a findings file. Read every findings file. Merge the same smell from several sections into one entry with a list of locations: the "Outside this section" field shows candidates. Write each hotspot to `docs/tidy.md` as an entry, under its subsystem's section. When an entry for the same location and rule exists, update it in place. When a hotspot is the same target across many subsystems, do not write one entry per location: step 5 proposes an ADR with a rollout for it.

## 4. Re-check

1. List each entry in `docs/tidy.md` and each open item of a `## Rollout` in `docs/adr/`. When there are none, tell the user and stop.
2. Spawn read-only `Explore` reviewers in parallel, one per batch of tidy sections and rollouts, three at most at once. Give each its entries, the path of TIDY-FORMAT.md, and the paths of `codebase-design` and `language-style`. Ask for one verdict for each entry:
   - **fixed**: the code no longer breaks the rule.
   - **changed**: the code or the guides changed; give the rewritten entry.
   - **open**: the entry still holds.
3. Edit `docs/tidy.md`: delete each fixed entry, rewrite each changed one, and set today's date on each open one. Tick each rollout item that is done, as ADR-FORMAT.md says. Then write the verdicts to `recheck.md`.

## 5. Propose

Propose one to three units of work. A unit is a cluster of entries or rollout items that one task fixes, or an ADR to write for a hotspot that spans many subsystems. For each, write:

- The entries or rollout items it fixes, or the target of the ADR and the locations of its rollout.
- Why it pays now: how broad the debt is, and how often changes pass through the area (`git log --since=3.months --format= --name-only -- <paths> | sort | uniq -c`).
- Its size: `S`, `M` or `L`.

Leave out an entry that a change on its way will pass through. Write `proposal.md` and show it with `<doc-file kind="review" review="true" filename=".drafts/tidy/proposal.md" title="Tidy proposal">`.

## 6. Choose

Stop for the user to choose the units. A bare document approval is not a choice: ask which units to take.

Commit the edits to `docs/tidy.md` and the ADRs before you draft, so the tasks build on a committed list. When no edit was made, skip the commit.

For each chosen unit, load `planning` and draft one plan-mode task. Its content names the unit and cites each entry or rollout item it fixes. Present the drafts and promote them as `planning` says. Do not end the session there: step 7 runs first.

## 7. Ship the list

Delete `.drafts/tidy/`, so the next `/tidy` starts fresh. When a commit was made in step 6, run the task-completion flow in `/mael`, if that skill is available.

Do not add project-specific rules to this skill: they belong in the project's review documents, which the reviewers load.
