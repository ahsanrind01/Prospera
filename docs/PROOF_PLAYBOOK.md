# Pages and demos

A hot lead gets a page of its own with what we found. When we offer the AI assistant, it also gets a chat that the owner can try. For another service a chat would show the wrong thing. The first email links to the page.

```
facts on the lead ──► page /proof/… ──► button ──► demo /demo/…
        ▲                  │                          │
        │                  ▼                          ▼
        └──── opened: 35, +10 points      wrote: 50, booked: 60, +20 points
```

**Why:** the first number to watch is how many people open the page. It arrives in hours, an answer takes days, and a visit tells you that the subject and the first line work.

## When they are made

- Only for a hot lead, and only when `PUBLIC_BASE_URL` is an address that others can open. Set `APP_PASSWORD` first: the pages stay open to everybody, the rest of the app must not.
- Without a public address the email offers to send an example. It is a complete email.
- Page and demo stay open for 30 days.

## What the page may say

1. Only facts that stand on the lead as signals, with the day when we saw them and a link to check them. (`proofAssetRenderer.ts`)
2. The same facts as in the email. Both come from `agents/drafting/talkingPoints.ts`.
3. **No estimates.** Older versions showed a lost amount of money that nobody had measured. The owner knows the real number, so an invented one ends the conversation.
4. No fact, no page.
5. Search engines are asked not to list it (`noindex`).

## What the demo may say

- It lives in a client of its own (`isDemo: true`), so it never mixes with a real client.
- It knows what the listing and the website say: services, address, opening hours, phone.
- **It has no price** (`price: null`) and says that the team confirms prices.
- It has no calendar. Somebody who wants an appointment is asked for a name, a phone number and a time.
- When the free AI requests are used up, it still takes the message.
- At most 30 messages for each visitor and 200 for each demo.

## What counts as a visit

- The page reports itself after 3 seconds in a browser. Programs that check links in emails do not count.
- Nothing counts before your first message was recorded as sent. Until then the only visitor is you.
- "Open" inside the app adds `?preview`, which never counts.
- Interest stays on the lead for 45 days and makes it hot.

## In the app

**Operations > Pages and demos** lists every business with a page, the last visitor first.

| It says | Do this |
|---|---|
| Wanted to book, or wrote to the demo | Answer them personally, today if you can |
| Looked at least two days ago and did not write | Send one short message |
| Not opened yet (many of them) | Change the subject line or check if your emails arrive |

**Take down** closes the page and the demo at once. The link in the email then shows "Not found". Do that when an owner asks for it.
