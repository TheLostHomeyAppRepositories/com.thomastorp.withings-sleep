# Withings Sleep for Homey

<p align="center">
  <img src="docs/images/overview.png" alt="Withings Sleep for Homey: the Sleep Analyzer reports to the Withings cloud, which calls Homey" width="100%">
</p>

<p>
  <a href="https://homey.app/a/com.thomastorp.withings-sleep/"><img src="docs/images/badge-homey.svg" alt="Homey: App Store"></a>
  <img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fthotorp%2Fhomey-withings-sleep%2Fmain%2Fapp.json&query=%24.version&label=version&color=2ea44f" alt="App version">
  <img src="https://img.shields.io/badge/Homey%20Pro-%E2%89%A5%2012.2.0-475569" alt="Requires Homey Pro 12.2.0 or newer">
</p>

**[Installation](#installation)** · **[Screenshots](#screenshots)** · **[Flow cards](#flow-cards)** · **[How it works](#how-it-works)** · **[Run your own copy](docs/SELF_HOSTING.md)** · **[Development](#development)**

**Withings Sleep for Homey** brings bed presence and sleep data from the Withings Sleep
Analyzer into Homey. It is built to survive the failure that silences the official
integration: Withings can drop the bed notifications without anything reporting an error.

> [!IMPORTANT]
> You need a Homey Pro, a Withings Sleep Analyzer and the Withings account it belongs to.
> The app goes through the Withings cloud, so it needs an internet connection.

## Highlights

- **Bed in, bed out.** Withings calls Homey when someone gets into or out of bed, so
  Flows start right away.
- **Watches its own subscriptions.** The app checks both bed subscriptions on a timer and
  recreates any that have vanished. The state is shown on the device, and a Flow can warn you.
- **Corrects missed events.** If a scored night has no out-of-bed event, the state is put
  right afterwards and the subscriptions are rebuilt.
- **Recovers from a power cut.** The app keeps trying until its notifications work again. If
  it may have missed something, the device says so, and two buttons put the bed status right.
- **Sleep data.** Bedtime, wake-up time, time in bed and the length of the night, with
  history in Insights.
- **13 languages.**

## Installation

1. Install [Withings Sleep from the Homey App Store](https://homey.app/a/com.thomastorp.withings-sleep/).
2. Add the device in Homey and sign in to Withings.

That is all. Building from source or using your own Withings application takes more steps,
described in [Run your own copy](docs/SELF_HOSTING.md).

## Screenshots

<p>
  <a href="docs/screenshots/device.png"><img src="docs/screenshots/device.png" alt="Bed presence" width="250"></a>
  <a href="docs/screenshots/sleep-data.png"><img src="docs/screenshots/sleep-data.png" alt="Sleep data" width="250"></a>
</p>

The times and sleep values shown are sample data.

## Flow cards

| Type | Card |
| --- | --- |
| Trigger | Someone gets into bed |
| Trigger | Someone gets out of bed |
| Trigger | An out-of-bed event went missing |
| Trigger | The Withings notification subscription is lost |
| Trigger | A new sleep summary is available |
| Trigger | The Withings connection needs authorizing again |
| Condition | Someone is / isn't in bed |
| Condition | Time in bed is / is not more than |
| Action | Renew the Withings notification subscription |

The subscription triggers are the point: if the callback ever lapses or starts
dropping deliveries, you get told rather than discovering it weeks later.

"An out-of-bed event went missing" fires when Withings has scored a night that
no out-of-bed notification arrived for. The app corrects the state itself at
that moment, silently, because replaying the transition as live would run a
morning routine hours late. The trigger exists for the things that must simply
be true regardless, such as a sleeping flag, and it carries the time Withings
says you got up along with how late the correction was. The same evidence also
rebuilds the notification subscriptions at once: Withings will happily list a
subscription that no longer delivers, so a scored night with no bed-out is the
only proof that the pipe dropped something.

## How it works

```
Sleep Analyzer  ──▶  Withings cloud  ──webhook──▶  Homey  ──▶  Flows
```

A poll of the sleep series runs alongside as a safety net, and a subscription check runs
every few hours (configurable per device).

### Why bed events go missing

Withings' notification API uses a **separate subscription per data category**
(`appli`). The official Homey app subscribes once at pair time and never checks
again. When the bed-in (`50`) and bed-out (`51`) subscriptions lapse, weight
(`appli 1`) keeps flowing, the OAuth token stays valid, and the device looks
perfectly healthy in Homey's developer tools, but the bed triggers never fire
again, with nothing anywhere reporting an error.

This app verifies both bed subscriptions on a timer and recreates any that have
vanished, exposing the subscription state as a capability so the failure is
visible instead of silent.

### After a power cut

Homey is often up minutes before the internet, and what happens at the bed in the
meantime is not sent again. The app keeps setting up its webhook until it succeeds:
every half minute at first, later less often.

If it was without notifications for five minutes or more, the device shows a warning
with the times, since the bed status may be wrong. The next bed event clears it. So do
the two buttons under maintenance in the device settings, **Change to "In bed"** and
**Change to "Out of bed"**. They start the same Flows as the real event and renew the
subscriptions.

## Development

```bash
npm test                    # node --test, no network
npm run validate            # homey app validate
homey app run --remote      # upload to the Homey Pro and run there
```

Use `--remote`. Without it, CLI v4 builds the app into a local Docker container
and requires Docker Desktop to be running; `--remote` uploads straight to the
Homey Pro instead and needs no Docker.

The full setup with your own webhook and Withings application is in
[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md). Version history is in
[.homeychangelog.json](.homeychangelog.json).

## Disclaimer

This is a community project. It is not made by, affiliated with or endorsed by Withings.
Product names and logos belong to their owners and are used only to show what the app
works with. The Homey logo is a trademark of Athom B.V.
