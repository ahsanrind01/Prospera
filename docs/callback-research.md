# Callback research

Use this workflow to find local businesses and prepare a first email for a human to review. Nothing in this workflow delivers an email. A mailbox validation result says nothing about consent.

## Configure the existing installation

Keep the existing database and encryption key. Back up the database before upgrading. Prospera adds missing columns on startup. Production requires PostgreSQL with pgvector, HTTPS and these server settings.

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | Connect to the existing PostgreSQL database. |
| `CHANNEL_CRED_KEY` | Keep the existing 64-character hexadecimal key for stored channel secrets. |
| `APP_ACCESS_TOKEN` and `ADMIN_TOKEN` | Set separate private values and enter both on the sign-in screen. Replace example values. |
| `APIFY_NAME1_API_TOKEN` | Enable Maps discovery. A different configured Apify account slot also works. |
| `ZEROBOUNCE_API_KEY` | Validate mailboxes before draft review. Keep `CONTACT_RESEARCH_ENABLED=true`. |
| `PRODUCTION_SENDING_ENABLED=false` | Keep dispatch in simulation mode. |

Run `npm ci`, `npm run build` and `npm start` with the deployment environment set. Keep secrets out of Git. Use the existing HTTPS proxy for production sessions. Development without configured tokens is for private testing only. Memory fallback loses records on restart.

## Review a small batch

1. Leave **Callback research** checked. Choose one trade and one city, then start with four businesses. Plumbers are the starting example. Discovery and validation can consume provider credits. Uncheck the box to use the full scoring pipeline.
2. Open a lead in **Leads**. Check the official site, category, location and responsible role. A missing form or timed-out page does not prove lost inquiries.
3. For an old or unknown mailbox, use **Check with ZeroBounce** if available. A positive check expires after 30 days or earlier if the stored expiry is sooner. Guessed addresses, domain conflicts and catch-all results stay out of the approval queue.
4. Enter the official page, intake role and one observation in your own words. Select **Prepare first email for review**. The review queue shows the recipient, source and opening message. Inspect each individually. Approval alone neither gives permission nor records contact.
5. Confirm permission, any previous outreach, sender identity, postal address and required disclosures separately. Keep live sending off until the delivery and reply workflow is configured. A simulation leaves the lead approved.

## Verify the update

Run `npm run lint`, `npm run test:client-engine` and `npm run eval:funnel`. Do not point tests at the live database. To check suppression, use a controlled fixture and confirm an opt-out remains blocked after a restart. Do not submit test inquiries to real businesses.
