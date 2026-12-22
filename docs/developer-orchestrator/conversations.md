# The Developer Orchestrator's own conversations

Owner decision, 2026-12-22: a software project starts only from a conversation opened for the Developer Orchestrator,
never from an ordinary conversation with Katie.

Earlier that day, a pasted chat with another assistant opened with an instruction that had been given to that
assistant and was already carried out. The classifier read it as a new software request and the ordinary conversation
started a project with the whole paste as its objective. "Stop the developer orchestrators work" was then answered by
the chat model with "I can't", because only fixed phrases reached the project controller.

## Which conversation is which

- `chats.purpose` is `conversation` or `developer` (`supabase/migrations/20261222083000_developer_conversations.sql`).
- It is set when the conversation is created: `POST /api/chats` with `purpose: "developer"`, which the "Developer
  Orchestrator" page (`/developer`) sends. Only a signed-in owner can create one. A conversation that holds a message
  can never become one, and nothing else writes the column.
- Conversations that had been opened for a project before this change were marked by the migration (their first project
  was created within the first four messages).
- An agent that commissions a project through the API creates its conversation with that purpose first.

## What each one does

| | Developer Orchestrator conversation | Ordinary conversation |
|---|---|---|
| Start, change or resume a project | yes | no, whatever the text or its classification says |
| Stop or pause a project active in it | any wording | fixed commands only ("stop the project") |
| Pasted conversation | asks whether to build something from it | ordinary chat |

The gate is `developerConversation` in `app/api/chat/route.ts`, checked again in `handleProjectChat`
(`lib/developer/project-conversation.ts`). In an ordinary conversation the saved project is not loaded as context
either, so a project left there no longer answers ordinary messages.

## Reading a message

Every text message in a Developer Orchestrator conversation goes through the project resolution of the control plane
(`resolveProjectTransition`, option `developer`), which also returns:

- `control`: `stop`, `pause`, `resume`, `status`, `unclear` or `none`, judged by meaning. `unclear` is answered with a
  question. Fixed commands still work without a model.
- `copiedReply`: the sentence in which someone answers a request or reports finished work. It marks a copied
  conversation when it is really in a message of several lines. Nothing starts or changes then; Katie asks whether to
  build something from it. The answer to that question starts the project, with the pasted text as reference only.

When no decision model answers, the reply says so and nothing is started, changed or stopped. When a message does not
concern the project, the chat model answers it and is told that this message had no effect on any project
(`developerConversationNote`), so it can neither claim an action nor deny that the controls exist.

With exactly one connected repository a new project uses it; with several, the project asks which one is meant.

Executive missions keep their own path (`lib/missions/worker.ts`): they need an explicit delegation approval and do not
read ordinary conversations.

Tests: `tests/developer-conversations.test.mjs`, `tests/developer-conversations-postgres.test.mjs`,
`tests/project-resolution.test.ts`, `tests/standalone-conversation-enrollment.test.mjs`.
