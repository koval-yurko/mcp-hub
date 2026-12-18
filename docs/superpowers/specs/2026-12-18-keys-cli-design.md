# Keys CLI: design and plan

Date: 2026-12-18. Status: approved by the owner. Small change.

## Intent

The owner manages API keys through a repo script, not by editing `.env` by hand.
The owner needs a plain key only 1 time, to paste it into Claude or an agent.
So the repo never stores plain keys.

## Design

```bash
npm run keys -- add <name> <paths>   # make a random key, write its hash entry to .env, show the key 1 time
npm run keys -- remove <name>        # remove the entry from .env
npm run keys -- list                 # names and paths, never hashes
```

- A key is 32 random bytes from `crypto.randomBytes`, as base64url (43 characters).
- Only the `MCP_HUB_API_KEYS` line in `.env` changes. Every other line stays as it is.
- `.env` keeps mode `600`. The script writes a temp file and renames it.
- The script uses `parseApiKeys` and `NAME_RE` from `src/config.ts`, so it accepts the same entries the app accepts.
- `add` refuses a duplicate name. `remove` fails on an unknown name. Both say: restart the app.
- If `.env` does not exist, the script stops and says: copy `.env.example` first.
- No plain-key file. A lost key: `remove`, then `add`.
- `npm run keygen` and `src/keygen.ts` are removed.

## Approaches considered

| Approach | Result |
|---|---|
| `keys` CLI that edits `.env` | chosen |
| A plain-key file managed by the repo | rejected: undoes the hashing; the owner needs a key only once |
| A separate keys file instead of `.env` | rejected: a second secrets file; the app already reads `.env` |

## Plan (1 task)

1. `src/keys.ts`: export `addKey(envText, name, paths, key)`, `removeKey(envText, name)`, `listKeys(envText)`; run the CLI only under `import.meta.main`.
2. `test/keys.test.ts`: add, remove, list, duplicate name, unknown name, bad name or path, other lines unchanged, line created when missing.
3. `package.json`: `keys` script replaces `keygen`. Delete `src/keygen.ts`.
4. README, `.env.example` and M3 runbook step 1 use `npm run keys`. The dev workflow adds a `dev` key with `keys add`.
5. Delete `~/mcp-hub-keys.txt` (1-time cleanup, owner approved).
