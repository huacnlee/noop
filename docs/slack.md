# Slack (optional)

Noop can watch your Slack and bring what needs you to the fleet. It follows [openvigil](https://github.com/genkin-he/openvigil)'s design: Slack pushes messages to Noop over a websocket, through [slackctl](https://github.com/Cluas/slackctl) as openvigil does or through a Slack app of your own, and no AI runs while Slack is quiet.

## How it works

1. On the primary, Noop holds one push connection to Slack: [`slackctl listen`](https://github.com/Cluas/slackctl) (Slack's real-time websocket, signed in as you), or Slack's own [Socket Mode](https://api.slack.com/apis/socket-mode) websocket through an app you create.
2. Messages that concern you (DMs, @mentions, new messages in threads you or Noop spoke in) are written to `~/.noop/slack/spool.jsonl` first. Your own and Noop's messages are dropped. This file stays on the machine and is never synced.
3. Once a minute, if messages are waiting and the previous batch's task is closed, Noop starts one `lead` task for all of them. No messages, no task, no tokens spent.
4. The agent reads threads with `noop slack thread` and never posts to Slack itself. Every reply goes through `noop slack reply`, which checks it in code and posts through `slackctl` or the Web API — never through the Slack connector (MCP) of Claude or Codex, which appends its own footer to each message.

Pick one of the two setups below. Both need no public URL.

| | slackctl | Socket Mode app |
|---|---|---|
| Setup | install one binary, `slackctl auth import-desktop` | create an app from a manifest, copy two tokens |
| Workspace admin | not involved | some workspaces require approval to install apps |
| Signs in with | your Slack Desktop / browser session | an app token plus your user token |
| Not supported | Enterprise Grid org-level sessions | — |

## Setup with slackctl (quickest)

1. Install [slackctl](https://github.com/Cluas/slackctl) on the primary (`brew tap cluas/tap && brew install slackctl`, Scoop on Windows, or a release binary).
2. Sign in as yourself: `slackctl auth import-desktop` (or `import-chrome` / `import-firefox`), then check with `slackctl auth test`.
3. Add to `noop.toml` on the primary and restart Noop:

   ```toml
   [slack]
   channels = []        # channels where automatic replies may go; DMs are always allowed
   daily_limit = 10
   # bin = "slackctl"
   # stream = "slackctl listen --workspace myteam"   # pick a workspace when you have several
   ```

Noop runs `slackctl listen`; slackctl reconnects by itself. If your session expires, the journal says so and Noop retries every 10 minutes until you run `slackctl auth import-desktop` again. If Slack refuses the listener (Enterprise Grid org-level sessions), Noop stops it and says so; use Socket Mode there.

## Setup with a Socket Mode app

Needs nothing but a Slack app you create in your workspace; no extra tool.

1. Open <https://api.slack.com/apps> → **Create New App** → **From a manifest**, pick your workspace and paste:

   ```yaml
   display_information:
     name: Noop
     description: Brings Slack messages that need you to your Noop fleet
   oauth_config:
     scopes:
       user:
         - channels:history
         - groups:history
         - im:history
         - mpim:history
         - chat:write
   settings:
     event_subscriptions:
       user_events:
         - message.channels
         - message.groups
         - message.im
         - message.mpim
     socket_mode_enabled: true
     org_deploy_enabled: false
     token_rotation_enabled: false
   ```

2. **Basic Information → App-Level Tokens → Generate Token and Scopes**, add the `connections:write` scope. Copy the `xapp-…` token.
3. **Install App → Install to Workspace** and approve. Copy the **User OAuth Token** (`xoxp-…`). Noop reads and replies as you with it; it only sees conversations you are in.
4. On the primary, add to `noop.toml` (or set `NOOP_SLACK_APP_TOKEN` and `NOOP_SLACK_USER_TOKEN` instead of the two token lines), then restart Noop:

   ```toml
   [slack]
   app_token = "xapp-…"
   user_token = "xoxp-…"
   channels = []
   daily_limit = 10
   ```

Tokens stay in this machine's `noop.toml` or environment; they are never written to the hub. When both tokens are set, Noop uses Socket Mode even if slackctl is installed.

## What may be sent without you

`noop slack reply --kind fact|precedent --evidence <link> --text …` is refused unless all of these hold:

- the thread came in through the listener, and Noop has not replied there yet;
- you have not replied in the thread (re-read right before sending);
- the reply is a fact or a decided precedent, with evidence (a link, `D-`/`T-` id or `#number`);
- the channel is a DM or listed in `[slack] channels`;
- the text makes no commitment: no agreeing or promising, no dates or deadlines, no amounts of money;
- today's automatic replies are under `[slack] daily_limit`.

Everything else becomes a decision card with drafted replies. After you answer, `noop slack reply --decision <D-id>` sends the chosen reply, only from that card's own task, and not when you chose "do not reply". Every message Noop sends ends with `[slack] signature` (default "— sent by Noop for the owner"; set `signature = ""` for none). Noop remembers the messages it posted, so they are never mistaken for your own replies.

Other keys: `batch_seconds` (default 60), `enabled = false` to pause.
