# Agent biases: anti-patterns and counters

Each bias has a name, the **anti-pattern** that agents fall into, and its **counter**. Most of these biases follow from the enterprise default that the Context section of [SKILL.md](SKILL.md) corrects.

1. **Additive bias.** Anti-pattern: agents add a branch, a flag or a parallel function rather than change what exists. Counter: design as if the requirement had been known from the start, and say what the change deletes (Kent Beck: "make the change easy, then make the easy change"; Ousterhout: strategic vs tactical programming).
2. **Compatibility hedging.** Anti-pattern: agents leave shims, deprecated wrappers and fallback paths. Counter: change every caller, and leave no old path unless a named external consumer exists.
3. **Defensive noise.** Anti-pattern: agents add try/catch, null checks and silent fallbacks at every layer. Counter: the Errors section of [FUNCTIONAL-CORE.md](FUNCTIONAL-CORE.md) (King; Minsky; Ousterhout).
4. **Code-first planning.** Anti-pattern: agents plan control-flow edits and treat the data model as fixed. Counter: the Data first section of [FUNCTIONAL-CORE.md](FUNCTIONAL-CORE.md) (Brooks; Pike).
5. **Shallow modules.** Anti-pattern: many tiny functions and pass-through layers, from the Clean Code influence in training data. Counter: prefer deep modules with small interfaces, and count each new file or layer as a cost (Ousterhout). Use "Shape the seam" and its deletion test in [SKILL.md](SKILL.md).
6. **Speculative generality.** Anti-pattern: agents write interfaces with one implementation, config options and extension points. Counter: no abstraction without two real uses (Sandi Metz: duplication is far cheaper than the wrong abstraction). One adapter is hypothetical indirection. A port needs a real reason: an external system that you do not control.
7. **Reinvention.** Anti-pattern: agents write a new helper without looking for an existing one. Counter: search for an existing mechanism first. When you introduce a second way to do a thing, migrate the first (Brooks: conceptual integrity).
8. **Symptom patching.** Anti-pattern: agents fix a bug where it surfaces. Counter: fix it where the bad state starts.
9. **Easy over simple.** Anti-pattern: agents reach for the familiar pattern, even when it entangles concerns. Counter: prefer fewer interleaved concerns, and plain data over stateful objects (Rich Hickey, "Simple Made Easy"). Decompose by what changes, not by order of execution (David Parnas, "On the criteria to be used in decomposing systems into modules").

## Applying the rules

These biases are a reading from experience, not a measurement. The design reviewer in `planning` checks them against real plans. Correct this list when a bias does not show, or a new one does.
