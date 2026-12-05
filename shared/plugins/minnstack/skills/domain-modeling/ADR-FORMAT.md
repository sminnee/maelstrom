# ADR Format

An ADR is one topic of the architecture, such as "Host install" or "Merge queue". It is a section of an architecture document, not a log entry. It states the decisions that are in effect now, and why. Git history of the file is the record of the earlier versions.

ADRs live in `docs/adr/`. Create the directory only when the first ADR needs it.

## Find the topic first

1. List `docs/adr/` and read the titles.
2. Read each ADR whose topic could hold the decision.
3. When an ADR covers the topic, edit it, as "Edit an ADR" says.
4. When no ADR covers the topic, add a file, as "Template" and "Numbering" say.

The step is done when you can name the one ADR you edit or the reason no ADR covers the topic.

- When a decision changes two topics, edit both.
- When two ADRs turn out to be one topic, merge them into the lowest number that no other topic uses. Delete the other files, and fix every link to them: grep each file name. Name the deleted files in the Earlier decisions pointer.

## Template

```md
# {Topic}

{What the topic covers, and its main decision and why, in 1-3 sentences.}

{The decisions of the topic, as sections or bullets.}
```

The title names the topic, not one change: `# Host install`, or `# Host install: a release bundle and host services`. A small topic can be a single paragraph.

## Optional sections

Include these only when they add value:

- **Considered options** — when the rejected options are worth remembering.
- **Consequences** — when downstream effects are not obvious.
- **Rollout** — required when a decision is not in effect at once. See "Rollout" below.
- **Earlier decisions** — one line for each replaced decision a reader would ask about: what it was, and why it changed. End with "`git log -p` of this file has the old text."

A `Status:` line is only needed with a Rollout: `Status: accepted, <date of the last change>`. Update the date when you edit the ADR or tick a rollout line.

## Edit an ADR

- Rewrite the changed decision in place, in present tense. Delete the text it replaces.
- Do not add a dated note, an `_Amended:_` note, a `superseded by` status, or a "this replaces ADR N" header.
- Add a line to Earlier decisions only when a reader would ask why the old way was dropped.
- Fix each doc that restates the old decision, in the same change.
- When a topic no longer applies, delete its ADR and remove the links to it.

## Numbering

A new topic gets the highest number in `docs/adr/` plus one. The slug names the topic: `0008-host-install.md`. A topic keeps its number when it is edited.

## When to offer an ADR

All three of these must be true of a new decision, in a new or an existing topic:

1. **Hard to reverse** — the cost of changing your mind later is meaningful
2. **Surprising without context** — a future reader will look at the code and wonder "why on earth did they do it this way?"
3. **The result of a real trade-off** — there were genuine alternatives and you picked one for specific reasons

If a decision is easy to reverse, skip it — you'll just reverse it. If it's not surprising, nobody will wonder why. If there was no real alternative, there's nothing to record beyond "we did the obvious thing."

### What qualifies

- **Architectural shape.** "We're using a monorepo." "The write model is event-sourced, the read model is projected into Postgres."
- **Integration patterns between contexts.** "Ordering and Billing communicate via domain events, not synchronous HTTP."
- **Technology choices that carry lock-in.** Database, message bus, auth provider, deployment target. Not every library — just the ones that would take a quarter to swap out.
- **Boundary and scope decisions.** "Customer data is owned by the Customer context; other contexts reference it by ID only." The explicit no-s are as valuable as the yes-s.
- **Deliberate deviations from the obvious path.** "We're using manual SQL instead of an ORM because X." Anything where a reasonable reader would assume the opposite. These stop the next engineer from "fixing" something that was deliberate.
- **Constraints not visible in the code.** "We can't use AWS because of compliance requirements." "Response times must be under 200ms because of the partner API contract."
- **Rejected alternatives when the rejection is non-obvious.** If you considered GraphQL and picked REST for subtle reasons, record it — otherwise someone will suggest GraphQL again in six months.
- **A system-wide refactor that more than one session rolls out.** "Each money value is a `Money` value object, not a float." Without the ADR, a reader sees two forms and cannot tell which is the target.

## Rollout

A decision that is in effect at once has no rollout. A decision that the code reaches component by component records its own progress: a `Status:` line, a `Rollout:` line below it, and a `## Rollout` checklist.

```md
Status: accepted, 2026-11-20
Rollout: partial, 2 of 5

## Rollout

Done for a component means: {one or two checks an agent can run}.

- [x] orders — #212
- [x] billing — #215
- [ ] warehouse
- [ ] frontend/admin
- [x] voice — n/a: it has no unit tests of business rules
```

`Rollout:` is `none` when no line is ticked, then `partial, <ticked> of <total>`, then `complete`. An `n/a` line counts as ticked.

When you write the ADR:

- Write one line for each component. Each component is small enough for one agent session.
- Take the components from the subsystem list in `docs/README.md`, grouped by subdomain when the map has subdomains. When a subsystem is too large for one session, split it by code directory. When the project has no map, use its top-level packages.
- A line that is part done stays open, and says what is done and what is open.
- The lines cover the whole repo. Tick a component that the decision does not apply to as `n/a`, with the reason.
- State once what "done" means, as a check that an agent can run.

When you continue a rollout:

1. Take one open line.
2. Do the work, then run the "done" check.
3. Tick the line with the PR number, and update the `Rollout:` count, in the PR that finishes the component. Write `complete` when no line is open.
4. When you tried a component and left it, write the reason on its line and leave it open.
