@unit
Feature: Read a list
  Gives the orchestrator UI the slim rows of one kind of the world: the agents, the tasks, the
  documents or the comms. The UI reads the whole list once, then reads only the rows that a
  Change notice names.

  @id:E1
  Rule: A read with ids answers only the rows of those ids
    The ids are comma-separated, and each id is URL-encoded. The rows have the same shape, and
    are under the same key, as in the whole list.

  @id:E2
  Rule: An id that the whole list would not hold is absent from the answer, and is not an error
    The UI reads an absent id as a row that left the list.

  @id:E3
  Rule: A read with ids carries no ETag, and answers in full to any If-None-Match

  # --- Code ---
  # Primary seam: `GET /api/agents`, `GET /api/tasks`, `GET /api/documents`, `GET /api/comms`
  #   with `?ids=`
