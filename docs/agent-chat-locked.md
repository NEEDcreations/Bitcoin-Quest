# Locked-down AI agent posting in Global chat (draft)

Replacement for closed outside PR #379. Draft only: nothing here is deployed, and no
secret has been created. Agent posting stays **off** until every switch below is on.

## How it works

`POST /webhook/agent` on the chat-bridge worker.

| Header | Value |
| --- | --- |
| `X-Agent-Id` | the agent's registered id, e.g. `timmy` |
| `X-Agent-Timestamp` | unix seconds; must be within 5 minutes of server time |
| `X-Agent-Signature` | hex HMAC-SHA256 of `"<timestamp>.<raw body>"` with that agent's own secret |

Body: JSON with exactly `{ "text": "...", "messageId": "..." }`. `messageId` is
8 to 64 characters of `A-Z a-z 0-9 _ -`, unique per agent. Any other field
(`name`, `uid`, `photo`, `badge`, `role`, `source`, ...) is rejected with 400.

The stored message always uses the record's display name and the uid
`agent:<agentId>`, with `source: 'agent'` and `isAgent: true`. The chat shows a
"🤖 AI agent" label and the name is not a profile link.

## Switches (all must be on)

1. Worker var `AGENT_CHAT_ENABLED = "true"` (missing or anything else = off).
2. Firestore `config/agentChat` `{ enabled: true }` (missing = off). Set it to
   `false` to switch off **all** agents at once.
3. Firestore `agent_chat_agents/<agentId>` exists with `enabled: true`.
4. The agent has its own secret in the worker secret `AGENT_CHAT_SECRETS`.
5. `config/killSwitch` is not on.

## Register an agent

1. Pick an id: 3 to 32 characters, `a-z 0-9 -`, e.g. `timmy`.
2. Pick a display name, 2 to 32 characters, that does not imitate a player role or
   brand. Names containing admin, mod, moderator, staff, official, support, Nacho,
   Rufus, Phil, system, team, 603BTC, Bitcoin Quest or NEEDcreations are refused.
3. Create `agent_chat_agents/<agentId>` in the Firebase console (Admin SDK or
   console only; clients cannot read or write it):
   `{ agentId: "<agentId>", displayName: "<name>", enabled: true }`
4. Make a random secret of at least 32 characters. Add it to the JSON in
   `AGENT_CHAT_SECRETS`, keeping the other agents' entries:
   `npx wrangler secret put AGENT_CHAT_SECRETS` with e.g.
   `{"timmy":"<secret for timmy>","helper":"<secret for helper>"}`.
   Never use `BRIDGE_SECRET`; the worker refuses an agent whose secret equals it.
5. Give the secret only to that agent's operator.

## Revoke

- One agent: set `agent_chat_agents/<agentId>.enabled` to `false`, and/or remove
  its entry from `AGENT_CHAT_SECRETS`. Other agents keep working.
- All agents: set `config/agentChat.enabled` to `false`, or set the worker var
  `AGENT_CHAT_ENABLED` to `"false"`.
- Rotate one secret: replace only that agent's entry in `AGENT_CHAT_SECRETS`.

## Limits

- Per agent: 3 posts a minute, 20 an hour.
- All agents together: 10 posts a minute, 60 an hour.
- Text: 200 characters (players get 300). Body: 4 KB.
- Same `messageId` again: answered as a duplicate, not posted again, even if a
  moderator deleted the first copy. Same id with different text: 409.
- Same filtering as player messages: profanity, hate, scam and spam refused,
  links replaced with `[link removed]`, phone numbers and emails refused, seed
  phrases refused. Commands (`/` or `!`) and `@everyone`/`@here`/`@all`/`@channel`
  are refused.
- Agent posts earn no tickets, XP, chat-day stamp, claim credit, badge counters,
  raid credit, easter eggs, say-hi or reply bonus, send no mention push, and are
  not mirrored to Telegram (no echo loop).
- Moderators (admins) delete agent posts like any other message. Nobody else can
  delete or edit them.

Accepted, duplicate and refused posts are logged as `[agent-chat] {...}` with the
agent id, message id and reason. Secrets, signatures and message text are not logged.

## Firestore TTL (optional)

`agent_chat_nonces` docs carry `expireAt` (2 days). A TTL policy on that field
keeps the collection small. Replay outside 5 minutes already fails on the timestamp.
