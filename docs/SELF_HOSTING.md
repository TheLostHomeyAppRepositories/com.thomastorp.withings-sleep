# Run your own copy

[← Back to the README](../README.md)

**This guide is for running the app from source, or for using your own
Withings application instead of the built-in one.** People who install from the
Homey App Store add the device and sign in; the app owner's credentials reach
the app through `Homey.env`, uploaded with the build and never packed into the
archive.

Note that `Homey.env` does reach a published build, but reads empty on Homey
Pro 13.4.0 in a devkit install (`homey app run --remote` and `homey app
install`). For local development, enter the same values on the app's settings
page, which override the environment.

Do the steps in this order, since the Withings application needs the webhook
ID: registering the webhook first saves a round trip.

## 1. Register a Homey webhook

At [tools.developer.homey.app/webhooks](https://tools.developer.homey.app/webhooks),
create a new webhook and pick **Query Parameter** as the matching strategy.
That is what makes `?homey=<homeyId>` route an incoming POST to the right
Homey. Copy its ID and secret into `env.json`.

This gives Withings a public HTTPS endpoint to POST to. Withings requires a
real domain on port 443 that answers `HEAD` with a 2xx. Athom's webhook
service satisfies this.

Without it the app still works, but falls back to polling and loses realtime
triggering.

## 2. Register a Withings application

At [developer.withings.com/dashboard/create](https://developer.withings.com/dashboard/create),
create a **Public API integration**. The other integration types are only
available under contract.

Register **both** of these URLs on the application:

```
https://callback.athom.com/oauth2/callback/
https://webhooks.athom.com/webhook/<WEBHOOK_ID>
```

The first is the OAuth redirect. The trailing slash on it matters:
`WITHINGS_REDIRECT_URI` sends the slashed form, and Withings compares that one
byte for byte.

The second is the webhook base. Every installation subscribes with its own
Homey appended as a query parameter:

```
https://webhooks.athom.com/webhook/<WEBHOOK_ID>/?homey=<HOMEY_ID>
```

Registering the base covers all of them, which is what makes one Withings
application usable by more than one Homey: the webhook ID is per app, the
Homey ID is per install. If a subscription is ever rejected as an unregistered
URL, add the full form with your own Homey ID as well.

Copy the client ID and secret into `env.json`. The secret is shown once; use
**Renew** on the application's overview page if you lose it or need to rotate.

The app requests the `user.info`, `user.metrics`, `user.activity` and
`user.sleepevents` scopes. **`user.sleepevents` is the one that carries
bed-in/bed-out**. Without it the subscriptions succeed but no events are ever
delivered. `user.activity` is what the polling fallback needs; without it the
`v2/sleep` call returns 403 while the webhook path keeps working.

## 3. Fill in `env.json`

```json
{
  "WITHINGS_CLIENT_ID": "...",
  "WITHINGS_CLIENT_SECRET": "...",
  "WEBHOOK_ID": "...",
  "WEBHOOK_SECRET": "..."
}
```

`env.json` is the only place the app owner's credentials live, for both
development and publishing. It is gitignored; `env.json.example` is the
template.

**The CLI keeps these values out of the app archive.** `homey app run`,
`install` and `publish` each read `env.json` separately and deliver its
contents to the running app as `Homey.env`, inside an `App` subclass that is
`this.homey.env`. The archive itself never contains the file, so no secret
ships in a published build. `.homeyignore` states the exclusion explicitly
rather than relying on the CLI's defaults.

`app.js` resolves each key as an app-settings override first, then `Homey.env`.
There is no third source and no credentials compiled into the source tree.

## 4. Verify

Open the app's settings and press **Test connection**. It asks Withings for a
nonce, which is the same signed call the app makes when refreshing a token, so a
wrong secret fails there exactly as it would in use. It also sends `HEAD` to the webhook
the way Withings does before accepting a subscription, and reports which
source supplied the credentials, without revealing them.

The settings page carries the same instructions in a collapsible guide, so you
do not need this file while setting up. It works from the phone, where the guide
prints the subscription URL with a copy button, but a desktop browser at
[tools.developer.homey.app/apps](https://tools.developer.homey.app/apps) makes
pasting long keys easier, and you will be in a browser at Withings anyway.

## OAuth notes

Withings' token endpoint is not plain OAuth2: every call to `/v2/oauth2` needs
an `action=requesttoken` parameter plus a `nonce` fetched from `/v2/signature`,
and both requests carry an HMAC-SHA256 signature over their parameters sorted by
name and joined with commas. `lib/withings-api.js` handles this; it is the part
most third-party clients get wrong.

Access tokens last 3 hours, refresh tokens 1 year.

## Publishing

```bash
npm test
npm run validate            # publish level
homey app publish
```

`homey app publish` uploads a build to the Homey App Store and opens it for
Athom's review. The version in `app.json` must be bumped for every submission,
and every version needs a matching entry in `.homeychangelog.json`.

The Withings application backing the app is in production mode, whose free
tier allows 1000 active users. It sat in development mode, capped at ten, until
September 2026; the cap was never enforced, and users kept linking past it.
