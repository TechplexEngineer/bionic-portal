# Setting up orders

The portal reads emails labeled `orders` from one Gmail mailbox, has Workers AI turn them into orders, and
follows parcels with EasyPost. A small second Worker, `workers/orders-cron`, asks the portal to check every 30
minutes.

> **Deploying the portal changes the production database.** The build command in `wrangler.jsonc` applies every
> new migration with `--remote`. `npm run preview` starts Wrangler with the same build command, so it does too.
> Read the new files in `drizzle/` before you run either. For local work use `npm run dev`.

Run all commands from the repository's root. `PORTAL` below stands for the portal's address, such as
`https://portal.example.org`.

## Before you start

The Cloudflare account needs the **Workers Paid** plan. The Free plan allows 50 outside requests, 50 database
queries and 10 ms of processor time for each run, and one check for emails needs more than that.

Before the first deployment, note where the database is now, so you can go back to it. Cloudflare keeps 30 days
of history on the Paid plan (D1 Time Travel):

```sh
npx wrangler d1 time-travel info bionic_portal_db
```

Keep the bookmark it prints. Restoring it (`npx wrangler d1 time-travel restore bionic_portal_db
--bookmark=...`) puts the **whole** portal database back, not only orders, and loses everything saved since.

## 1. Label the emails

In the Gmail mailbox, create a label named `orders`. Add Gmail filters that put it on emails from your vendors,
or add it by hand. The portal only reads emails that have this label, and never changes anything in Gmail.

## 2. Google

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project.
2. Under **APIs & Services → Library**, enable the **Gmail API**.
3. Set up the **OAuth consent screen** (also called Google Auth Platform), and add the scope
   `https://www.googleapis.com/auth/gmail.readonly`. Choose who can use it:
   - The mailbox is in your Google Workspace and the project belongs to that organization: choose **Internal**.
   - Otherwise choose **External**, then **publish the app to Production**. Don't leave it in Testing: sign-ins
     to a Testing app expire after 7 days and Gmail would have to be connected again every week. Google warns
     that the app isn't verified when you connect; choose **Advanced** to continue.
4. Under **Credentials**, create an **OAuth client ID** of type **Web application** with these authorized
   redirect URIs, exactly as written:
   - `PORTAL/oauth/gmail/callback`
   - `http://localhost:5173/oauth/gmail/callback` (only for local work)
5. Keep the client ID and client secret for step 4.

## 3. EasyPost (optional)

Without EasyPost, orders still work, but parcels don't get live updates.

1. Create an EasyPost account and copy its **production API key**.
2. Make a webhook secret: `openssl rand -hex 32`.
3. In EasyPost, add a webhook with the URL `PORTAL/api/orders/easypost` and that secret.

## 4. Portal secrets

First see which secrets are already set (this shows names, not values):

```sh
npx wrangler secret list
```

**If `INTERNAL_API_KEY` is listed, don't replace it without a plan.** The attendance API (`/api/attend`) uses it
too, and whatever calls that API stops working when it changes. Use the value your team has saved. Cloudflare
can't show it to you. If nobody has it, make a new one with `openssl rand -hex 32` and update every caller of
`/api/attend` at the same time.

Run each command and paste the value when asked. Never put these values in a file that is committed.

| Command                                           | Value                                                    |
| ------------------------------------------------- | -------------------------------------------------------- |
| `npx wrangler secret put GOOGLE_CLIENT_ID`        | The OAuth client ID                                      |
| `npx wrangler secret put GOOGLE_CLIENT_SECRET`    | The OAuth client secret                                  |
| `npx wrangler secret put ORDERS_TOKEN_KEY`        | The output of `openssl rand -base64 32`                  |
| `npx wrangler secret put EASYPOST_API_KEY`        | The EasyPost key (optional)                              |
| `npx wrangler secret put EASYPOST_WEBHOOK_SECRET` | The webhook secret from step 3 (optional)                |
| `npx wrangler secret put INTERNAL_API_KEY`        | The existing value, or `openssl rand -hex 32` if not set |

- `ORDERS_TOKEN_KEY` encrypts the saved Gmail sign-in. If you change it, connect Gmail again.

Workers AI needs no key. The `AI` binding is in `wrangler.jsonc`, and its use counts toward the Cloudflare
account's Workers AI limits.

## 5. Deploy the portal

Deploy the portal the way you normally do. See the warning at the top: this applies the new migrations to the
production database.

## 6. Connect Gmail

Sign in to the portal as an admin, open **Orders → Emails**, and connect Gmail. Choose the mailbox that has the
`orders` label. Then use **Check now** to read the first emails.

Each run stores up to 40 emails and reads a few of them, oldest first, so a mailbox with many old orders takes
several runs to catch up.

## 7. Deploy the schedule

The portal must be deployed first. Always pass `--config`: without it, Wrangler deploys the portal.

```sh
npx wrangler deploy --config workers/orders-cron/wrangler.jsonc
npx wrangler secret put INTERNAL_API_KEY --config workers/orders-cron/wrangler.jsonc
```

Use the same `INTERNAL_API_KEY` value as the portal.

To check it, open the `bionic-portal-orders-cron` Worker in the Cloudflare dashboard and look at its past cron
events after the next half hour. A failed event means that the portal didn't accept the request: `401` is a
different key, `503` is a portal with no `INTERNAL_API_KEY`. Gmail problems don't fail the event; the portal
shows those.

## When the AI limit is used up

**Check now** says "The AI has reached its usage limit. The app will read the rest later." Emails stay `New`,
nothing is lost, and later runs continue. This is most likely on the first import of a full mailbox. You can see
the use under **AI → Workers AI** in the Cloudflare dashboard. The same message appears when Cloudflare is briefly
out of capacity; that clears by itself.

## Pausing

To stop the half-hourly checks, set `"crons": []` in `workers/orders-cron/wrangler.jsonc` and deploy that Worker
again with the command in step 7. **Check now** still works. Put the schedule back and deploy again to resume.

To stop reading Gmail completely, also remove the app's access in the Google Account of the mailbox (**Security →
Third-party connections**). Orders already in the portal stay.

## Local work

`npm run dev` needs no Cloudflare login. The AI only runs at Cloudflare and is turned off there
(`remoteBindings: false` in `svelte.config.js`), so emails are not read locally.

## Testing with real emails

Saved order emails can be run through the portal without Gmail or the AI. They hold addresses and
payment details, so keep them in a private folder and never add them to this repository. The folder
holds `emails/<Vendor>/*.eml` and `answers/<Vendor>/*.json`, where an answer is what the AI should
read from that email.

```bash
export ORDER_EMAILS_DIR=<private folder>
npm run emails:review   # check and correct the answers in a browser, on this computer only
npm run emails:test     # run every email through the portal
npm run emails:update   # after changing an answer, store the orders the portal now makes
```

Without `ORDER_EMAILS_DIR`, the normal test run skips these.
