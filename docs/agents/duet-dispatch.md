# Duet dispatch

How a driven session spends an account's Claude Duet credit on workflow-core build tickets: one run a day per account, until the credit ends on 8 Jan 2027. A person types the session or the refill loop launches it; nothing on a timer starts one (`docs/agents/autonomy-ceiling.md`). Each run drives Duet through two desktop children: one sends the day's single message, and one reads replies. The trial that set this shape is #7890. Its finding was that most of the driving cost went on failed sends and reading the chat.

## Standing rules

- **Usage credits stay Off on both accounts.** Read Settings › Usage in step 4's child before it sends anything. If usage credits read On, the child sends nothing and the run stops and tells the founder: past the credit, Duet bills the plan and then paid credits (#7869).
- **Only workflow-core.** Duet threads attach no adopter repo (R7879-1).
- **A thread takes only a `takes:implement` ticket whose change stays in `scripts/` code and its tests**, pushed to its own `queue/duet-<n>` ref for the lander (R7871-2). `node scripts/duet-dispatch.mts pick` applies the mechanical half of that test, and you apply the rest at step 3.
- **Threads never reach the tracker.** This session claims, gates, comments on and closes every ticket.

## Accounts and sizing

| Account | Chrome profile | Duet project |
|---|---|---|
| mantahostels | `Profile 2` | lists workflow-core (added in #7890) |
| luc.moseley.travel | `Profile 1` | lacks workflow-core. #7891 asks for a run "each day on each account" (R7862-3: make the most of the credit), but Duet's `add_repo` cannot be undone, so the first run there asks the founder before it asks Duet to add the repository |

`pick` takes at most `THREADS_PER_ACCOUNT_DAY` tickets (`scripts/lib/duet-dispatch.mts`): $75 a day ÷ $7.04 a thread, the #7890 trial's cost, gives 10. On 13 Dec 2026, 6 of the 41 frontier `takes:implement` tickets passed `pick`, so ticket supply runs out before the credit does. Run mantahostels each day. Run luc.moseley.travel only on a day when `pick` lists tickets **over the cap**, sending it those. After three runs, re-derive the cost per thread from the run records (step 7) and correct the constant.

## The run

1. **Settle earlier threads.** List the open tickets that carry a `**Gated on:**` line naming `queue/duet-`, and run `node scripts/duet-dispatch.mts status <n>…` on them.
   - `met: … landed` — close the ticket with `node scripts/resolve-ticket.js <n> --comment-file <f>`, naming the landed sha and summarising the thread's report. The refill loop's gate sweep may already have launched `/triage` for it, so check that it is still open first.
   - `met: … dropped` — the lander moved the ref under `dropped/` and filed a fix ticket. Strip both gate lines (`node scripts/issue-body.js delete-lines <n> --match "queue/duet-<n>"`, then `--match "**Gate basis:** an event, not a window: the queue lander"`), comment with the dropped ref `status` names and the lander's ticket, and unassign it (`gh issue edit <n> --remove-assignee @me`).
   - `unmet: … not pushed` a day after its message — its report says why. Post the report as a comment, strip the gate the same way, and unassign it.
   - `unmet: … queued` — leave it for the lander.
2. **Pick.** Run `node scripts/duet-dispatch.mts pick`. It lists the frontier's `takes:implement` tickets whose `Paths:` line names only `scripts/` code that no guard digest reaches, up to the cap, and why each other ticket was skipped. A change to a file a guard digest reaches expires guard-registry anchors, and a thread may not commit the re-anchor (#7890). Read each listed ticket and drop any that needs this machine: Chrome or the desktop, Windows or WSL paths, the lander, the main checkout, live load or memory readings, a running service. `pick` cannot tell.
3. **Claim and gate each.** `node scripts/claim-issue.js <n>`; drop a ticket whose claim is refused. Then gate it: write `node scripts/duet-dispatch.mts gate <n>`'s output to a scratch file and run `node scripts/issue-body.js append <n> --file <that file>`. The gate holds the ticket off the frontier after this session ends, which a claim alone does not do. Its check lets the refill loop's gate sweep see the land.
4. **Send one message.** Write `node scripts/duet-dispatch.mts message <n>…` to a scratch file. It is one line, holds every ticket's text, and points each thread at `docs/agents/duet-thread-brief.md`. Brief one desktop child on the account's profile to read Settings › Usage (the credit spent so far today, and whether usage credits read Off), then open Claude Duet, run `act --pattern SetValue --value "<the line>"` on the "Message Claude Duet" edit box, then `act --pattern Invoke` on the send button, one helper call per Bash call. In #7890, focus, click and key were refused every time because the Chrome window never came to the front, and only these two acts worked.
5. **Read replies, once.** Late in the day, run step 1's `status` again. Then brief one desktop child, for all the threads at once, to read Settings › Usage again and each final message (the report `docs/agents/duet-thread-brief.md` lays out) of the threads still `not pushed`. Post each report on its ticket. A thread that asked a question and stopped gets no reply in Duet: post the question on its ticket, release the claim and strip the gate lines as step 1 does for a drop, so a local session takes the ticket.
6. **Close the children.** Name each window or tab a child left open, and close the claude.ai tabs it opened.
7. **Record the run** as a comment on #7869 (the Duet credit map): the account; credit before and after; the tickets sent; each ticket's `status` line; the local plan usage the desktop children cost; and anything a thread did that a guard would have refused.
