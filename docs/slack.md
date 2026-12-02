# Slack (optional)

Noop can watch the owner's Slack and bring what needs them to the fleet. It follows [openvigil](https://github.com/genkin-he/openvigil)'s design: no AI runs while Slack is quiet.

## How it works

1. On the primary, Noop keeps a listener command running (`slackctl stream` by default). It prints one line per message:
   `SLACK <channel>:<ts> thread=<thread_ts|-> user=<id> dm=<0|1> mention=<0|1> self=<0|1> | <text>`
2. Lines that concern the owner (DMs, @mentions, new messages in threads the owner or Noop spoke in) are written to `~/.noop/slack/spool.jsonl` first. The owner's and Noop's own messages are dropped. This file stays on the machine and is never synced.
3. Once a minute, if lines are waiting and the previous batch's task is closed, Noop starts one `lead` task for all of them and only then marks them handled.
4. The agent reads threads with `slackctl` but never posts with it. Every reply goes through `noop slack reply`, which checks it in code.

## What may be sent without the owner

`noop slack reply --kind fact|precedent --evidence <link> --text …` is refused unless all of these hold:

- the thread came in through the listener, and Noop has not replied there yet;
- the owner has not replied in the thread (re-read right before sending);
- the reply is a fact or a decided precedent, with evidence (a link, `D-`/`T-` id or `#number`);
- the channel is a DM or listed in `[slack] channels`;
- the text makes no commitment: no agreeing or promising, no dates or deadlines, no amounts of money;
- today's automatic replies are under `[slack] daily_limit`.

Everything else becomes a decision card with drafted replies. After the owner answers, `noop slack reply --decision <D-id>` sends the chosen reply, only from that card's own task, and not when the owner chose "do not reply". Every message Noop sends ends with "— sent by Noop for the owner".

## Setup

Install and sign in to `slackctl` on the primary (it holds the owner's Slack session; Noop stores no Slack token), then add to `noop.toml`:

```toml
[slack]
channels = []        # channels where automatic replies may go; DMs are always allowed
daily_limit = 10
```

Optional keys: `stream` (another listener command printing the same lines), `bin` (path to slackctl), `batch_seconds` (default 60), `enabled = false` to pause.
