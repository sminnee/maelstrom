@type:Task @unit
Feature: Purge task
  Deletes the media attachments and the session transcripts of one Sensitive task, once the work
  is over. The task stays, with its content, its Task log and its Task documents. A Purge cannot
  be undone.

  The task must exist: see task.feature.

  @id:R1
  Rule: A Purge runs only on a Sensitive task that is Done or cancelled, or is being deleted, and has no Live session
    Else it deletes nothing.

  @id:E2
  Rule: A Purge deletes each media attachment of the task, unless another unfinished task links it
    The media attachments are the files in the Bucket of the task, in the Bucket of each of its
    agents, and in each draft Bucket that its content links, and each other file that its content
    links. An unfinished task is one that is neither Done nor cancelled.
    A Template never ends, so a file that a Template links stays, and no later Purge waits for it.
    Example: a file that two tasks link
      Given the Sensitive task "a" (Done) and its copy "b" (todo) link one file
      When "a" is purged
      Then the file stays
      And it is deleted at the next Purge of "a" after "b" is Done

  @id:E3
  Rule: A Purge deletes the harness's files and the Task session log of each session of the task

  @id:E4
  Rule: The task keeps its other fields and its Task documents
    A note replaces each link to a deleted file in its content, and the Task log gets one line.
    The media of a Task document stay, except a copy of a deleted attachment.

  @id:E5
  Rule: A second Purge changes nothing, and a file that cannot be deleted is tried again at the next Purge

  # --- Code ---
  # Primary seam: `mael_domain.task_purge.purge`
  # Held today at: `task_purge.purge`. The orchestrator server decides what is a Live session.
  # Outer seams: the orchestrator server, once a minute, and its `task.delete` command
