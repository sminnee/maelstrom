# Dev-env secrets live in a brokered Secret store

Status: accepted, 2026-11-28
Rollout: partial, 3 of 5

A project's secrets leave the `.env` files. Each **Secret** has one encrypted copy, in the
**Secret store** under the notebook root. A Service or a **Script** names the secrets it needs in
`.maelstrom.yaml`. The orchestrator server puts those values into that process at start, and into
nothing else. You unlock the store once per server start, and the server holds the key in its
memory only.

## Why

A secret in the project root `.env` is plaintext. Maelstrom copies that file into each worktree, so
one secret has as many copies as the project has worktrees. Each Service gets each value. So does
each agent, because a worktree's agent daemon is a Service. An agent can also read the file.

The design stops three things: plaintext at rest, an agent that reads a secret, and copies with no
one place to rotate. It must not make dev work slower.

## The decisions

| Decision | Choice |
|---|---|
| Source of truth | Maelstrom's own store, one for each host. Not an outside password manager. |
| Reference, not value | `.maelstrom.yaml` holds the names. The server injects the values at spawn, as `op run`, `doppler run` and `aws-vault exec` do. |
| Least privilege | A Service or a Script gets only the secrets that it declares. |
| Who opens the store | The orchestrator server alone. `mael secret` is a client of its routes and has no local path. |
| Who spawns | The server starts each environment that declares secrets. A value then never passes through a process that an agent started. An environment with no declared secrets still starts from the CLI. A Script follows the same rule. |
| What a Script request carries | The Script's name and its arguments, never a command or a variable. A caller that sets `PATH` could capture the secret. |
| Values are write-only | No CLI command and no API route returns a value. An agent holds the CLI's Host key, so such a route gives each value to each agent. The UI reveals a value only after a Passkey sign-in. |
| Unlock | A passphrase, or one touch of a passkey with a **Secret grant**, once per server start. The host grants a passkey on the CLI, with the passphrase. Each such passkey's PRF output wraps its own copy of the store key. The server writes the unlocked key to no file. A restart locks the store again. Running Services keep their values: a locked store stops only a new start. |
| Server memory | The server marks its process not dumpable. A process of the same user then cannot read `/proc/<pid>/mem` or attach a debugger. Linux only. |
| Names are not secret | `mael secret list` works on a locked store. An agent can see which names a Service needs and which are missing. |
| Scopes | A Secret has a project scope or the global scope. A project value wins over a global one. A worktree has no scope of its own. |
| Cipher | The `cryptography` package. scrypt turns the passphrase into a key. That key wraps a random store key. AES-256-GCM with the store key encrypts each value, bound to its scope and name. |
| Delegate keys | A Delegate key opens no secret route. |

## Considered options

- **Encrypted files in the repo**, as SOPS and dotenvx do. The key then has to reach each
  worktree, and an agent in the worktree can use it. Rejected: the user chose a host store.
- **An outside password manager as the source.** It adds a sign-in and a network call to each
  start. Rejected for now. The store's `resolve` is the place to add one.
- **The CLI opens the store.** An agent runs the CLI, so the unlocked key would be in a process
  that an agent started. Rejected.
- **The key in the OS keyring.** A process of the same user can ask the keyring for it, and an
  agent is such a process. Rejected.
- **A credential proxy.** The Service gets a placeholder, and a proxy outside the worktree puts in
  the real key for one allowed host. It needs a trusted certificate inside each Service. Deferred:
  see "The limit".

## The limit

An agent writes the code that a Service runs. An agent that changes that code to print a secret
gets the secret. So does a process of the same user that reads `/proc/<pid>/environ` of a Service.
A Script makes this one step shorter: an agent can declare a Script that prints its secrets, and
`mael run` shows it the output.

An agent also holds the Host key. With it, the agent can replace or remove a Secret while the
store is unlocked. It cannot read one.

An agent can also **Reveal** a value. It holds the Host key, so it can register a software
passkey and admit it with `mael auth verify`. This is no worse than a change to a Service that
prints the value. Each reveal is in the audit log, and `mael auth list` shows each passkey.

That software passkey gets no **Secret grant**: a grant needs the passphrase, and the Host key
alone cannot give one. So after a restart, an agent cannot unlock the store.

`mael self setup` writes two deny rules, Read and Edit below the store's folder, to Claude Code's
user settings. What they stop depends on Claude Code's sandbox:

- **Sandbox off**, its default: the rules stop the Read and Edit tools, and the commands that
  Claude Code recognises, such as `cat`. A script still reads the encrypted files. It gets no
  value, but it can guess the passphrase offline: a long passphrase is the defence.
- **Sandbox on**: Claude Code merges the rules into the sandbox, so a script cannot read the
  files. On Linux, bubblewrap's `--unshare-pid` hides the other processes, so
  `/proc/<pid>/environ` of a Service is out of reach. On macOS the sandbox profile probably
  allows that read.
- **Not covered**: a command that runs outside the sandbox, such as `mael task`; a Codex agent,
  which does not read Claude Code's settings; and `docker inspect`, which shows a container
  Service's environment to anyone who can reach Docker.

There is no redaction of values in logs or transcripts. A Service writes its own log file, so an
agent reads the file, and a mask in a viewer hides the leak from the user alone. By the time a
value is in a transcript, the model has it. After a restart, the locked server does not know the
values to mask.

This design stops the common paths: `cat .env`, `env`, a transcript that quotes a file, and a
prompt injection that sends `.env` out. It does not stop a deliberate attack through a Service.
Only a credential proxy does. Grants limit the damage for the secrets that matter most.

## Consequences

- After each restart of the orchestrator server, such as `mael self update`, the user must unlock
  the store before an environment or a Script that declares secrets can start. The restart also
  ends each Script that the server runs.
- A lost passphrase loses the store. The user sets each Secret again.
- Each host has its own store. A Remote host does not get a copy. Its Unlock prompt has no agent,
  so the parent server does not show it: the user unlocks that store on its own host.
- The store of a dev orchestrator is under its own notebook root, so it never opens the production
  store.

## Rollout

Done for a line means: its PR is merged, and a test in `tests/` runs its behaviour against a real
orchestrator server.

- [x] The Secret store in the orchestrator server, and `mael secret unlock`, `set`, `list`, `rm`
- [x] Services declare their secrets, and each gets its values at start from the server. `mael secret import` moves
      values out of the project `.env`.
- [x] The UI unlocks the store, shows missing secrets, and reveals a value after a Passkey
      prompt. Sandbox deny rules cover the store's files.
- [ ] Maelstrom's own credentials move into the store: the integration keys, the Orchestrator
      token, the Host keys and the Agent token.
- [ ] Grants: a Secret whose value comes from a handshake script, with an approval that ends
      after a set time.
