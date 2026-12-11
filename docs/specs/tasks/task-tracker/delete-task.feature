@type:Task @unit
Feature: Delete task
  Removes one task for good. The tasks that waited on it wait on it no longer.

  The task must exist: see task.feature.

  @id:R1
  Rule: A task with a running agent is not deleted
    Example: a working agent
      Given an agent that works on the task "a"
      When "a" is deleted
      Then it is refused: the agent is running on a, stop it first

  @id:E2
  Rule: A task that followed the deleted task no longer follows it, unless it is Done or cancelled
    Example: one follower waits and one is Done
      Given "b" (todo) and "c" (Done) follow "a"
      When "a" is deleted
      Then "b" follows nothing
      And "c" still names "a"

  @id:E3
  Rule: A delete removes the task and changes its followers, or does neither

  @id:E4
  Rule: A delete of a Sensitive task purges it first
    When the Purge fails, or leaves a file that an unfinished task links, the task stays and the
    caller gets the reason.

  # --- Code ---
  # Primary seam: `mael_domain.task.delete`
  # Held today at: R1 in `validate_command("task.delete")`, for both outer seams: `mael task rm`
  #   calls the route. E2 and E3 in `task.delete`. E4 in the `task.delete` command of the
  #   orchestrator server, because the model has no access to files.
  # Outer seams: `mael task rm`, `DELETE /api/tasks/{project}/{id}`
