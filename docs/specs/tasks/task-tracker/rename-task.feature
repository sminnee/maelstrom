@type:Task @unit
Feature: Rename task
  Gives one task a new id. Each task that names the old id then names the new one, so no Chain
  breaks.

  The new id must be legal, and the task must exist: see task.feature.

  @id:R1
  Rule: The new id must be free in the project
    Example: a taken id
      Given the tasks "a" and "b"
      When "a" is renamed to "b"
      Then it is refused: the task b already exists
    Example: the id that the task has
      Given the task "a"
      When "a" is renamed to "a"
      Then it is not refused, and nothing changes

  @id:R2
  Rule: A task with a Live session is not renamed
    When the server cannot read the process table, it refuses.
    Example: an agent runs on the task
      Given the task "a" and a live agent on "a"
      When "a" is renamed to "x"
      Then it is refused: the task a has a live session

  @id:R6
  Rule: A Sensitive task is not renamed
    Its Bucket holds the old id.

  @id:R7
  Rule: An in-progress task is not renamed
    Its worktree and its branch were chosen under the old id.
    Example: an in-progress task
      Given the task "a" with the Status in-progress
      When "a" is renamed to "x"
      Then it is refused: move it back to todo first

  @id:E3
  Rule: The renamed task keeps its Status, its content, its Task log and its Task runs

  @id:E4
  Rule: Each task that named the old id, as Follows or as Parent, names the new id, unless it is Done or cancelled
    Example: one follower waits and one is Done
      Given "b" (todo) and "c" (Done) follow "a"
      When "a" is renamed to "x"
      Then "b" follows "x"
      And "c" still names "a"
    Example: a child keeps its own id
      Given the task "a.1" with the Parent "a"
      When "a" is renamed to "x"
      Then the task "a.1" has the Parent "x" and the id "a.1"

  @id:E5
  Rule: A rename changes the task and each task that names it, or changes nothing

  @id:E8
  Rule: A renamed task on the desk stays on the desk, under its new id
    It keeps the time it first came to the desk.

  # --- Code ---
  # Primary seam: `mael_domain.task.rename`
  # Held today at: R1, R6 and E3 to E5 in `task.rename`. R7 in
  #   `validate_command("task.rename")`. R2 and E8 in the orchestrator server's `task.rename`.
  # Outer seams: `mael task update --id`, `POST /api/tasks/{project}/{id}/rename`
