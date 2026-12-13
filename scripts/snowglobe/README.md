# Local atproto testing on a Snowglobe

The API's atproto integration (custodial PDS accounts, publishing events and RSVPs, service auth,
contrail) is tested against a [Snowglobe](https://github.com/OpenMeet-Team/snowglobe): an atproto
network of this checkout's own, on this machine, with its own PDS, PLC directory, relay, Jetstream
and Slingshot. Nothing is deployed, no real account or credential is used, and the test stack has
no route to the internet.

This replaces the old `../atproto-devnet` setup (`scripts/devnet-up.sh`, Snowglobe v0.1.0's
plain-http compose file), which current Snowglobe no longer ships.

## Use it

You need Docker with Compose 2.24 or later and Node 20 or later, on Linux or on Windows under
WSL 2 (what Snowglobe itself supports). Nothing else: the script has no dependencies, so it runs
before `npm install`.

```bash
npm run snowglobe:test                  # the whole e2e suite, sealed (about 15 minutes)
npm run snowglobe:test:atproto          # only the atproto, PDS, contrail and seal specs (a few minutes)
npm run snowglobe:test -- event group   # only specs whose path matches any of these
npm run snowglobe:verify                # prove the seal: 16 checks, no API needed
npm run snowglobe:down                  # remove the test stack, the Snowglobe and its data
```

`snowglobe:test` brings the Snowglobe up if it is not running, so a fresh workspace needs only
that one command. The first run pulls and builds images and takes several minutes; later runs
reuse them. The API's own log from the last run is `.snowglobe/prod.log`.

Other commands:

```bash
npm run snowglobe:up                    # only bring the Snowglobe up and write the env files
npm run snowglobe -- info               # this checkout's globe name, domain and compose project
npm run snowglobe -- sg account carol CAROL   # any snowglobe command, on this checkout's globe
npm run snowglobe -- down --purge       # down, and also delete the globe's state folder
```

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `OPENMEET_SNOWGLOBE_DIR` | unset | A Snowglobe checkout (after `npm ci` in it) or unpacked package to run, in place of the published one |
| `OPENMEET_SNOWGLOBE_VERSION` | `0.9.1` | The `@openmeet/snowglobe` version `npx` runs when no directory is set |
| `OPENMEET_GLOBE` | `om` + a hash of the checkout's path | The globe's name. Each checkout gets its own, so two workspaces never share a network |
| `OPENMEET_SNOWGLOBE_KEEP` | unset | `1` leaves the (stopped) e2e containers after a run, for `docker logs` |
| `OPENMEET_SNOWGLOBE_RERUN` | unset | `1` runs `snowglobe up` again even when the globe is running (after editing the template) |

Do not name a setting `SNOWGLOBE_*`: Snowglobe reads those as old names for its own `SG_*` settings.

What the Snowglobe runs is in [`snowglobe.template.yml`](snowglobe.template.yml): the PDS image, the
seeded accounts (`alice`, `bob`, `organizer`), and the settings the API is handed. The script copies
it to `.snowglobe/snowglobe.yml` with the globe's name filled in.

## How it is sealed

```
 internal network (no route out)                    the Snowglobe's network
 +----------------------------------------+        +--------------------------+
 | postgres redis maildev matrix mas nginx |        | nginx -> pds-main, plc,  |
 |                                        |        |   relay, jetstream,      |
 | sg-names (DNS) + api and its tests ----+--443-->| sg-gateway   slingshot   |
 +----------------------------------------+        +--------------------------+
```

- Every OpenMeet container is on one Docker network marked `internal`: Docker gives it no route
  off the machine and publishes none of its ports ([`docker-compose.snowglobe.yml`](../../docker-compose.snowglobe.yml)).
- `sg-gateway` is the only container on both networks. It forwards port 443 to the Snowglobe's
  nginx and nothing else, so the API reaches the PDS, the PLC, Jetstream and Slingshot at their
  https names (`https://main.<globe>.local.snowglobe.at`, ...) with the Snowglobe's CA, as an app
  reaches the real network, and cannot reach anything past them.
- `sg-names` answers DNS for names under the globe's domain with the gateway's address, a handle
  made a second ago included, and refuses every other name. The API and the tests run in its
  network namespace.
- `ATPROTO_SEALED_NETWORK=true` turns off the API's own fallbacks to `plc.directory`, and the API
  refuses to start if a setting names a public atproto host (`src/utils/atproto-network.ts`).
  Unset, as in every deployed environment, nothing changes.

`npm run snowglobe:verify` checks all of it from outside the containers, and
`test/snowglobe/sealed-network.e2e-spec.ts` checks it from where the API runs. Both include the
PLC being down or not knowing a DID: nothing stands in for it.

## What it makes, and what `down` removes

| Made | Named | Removed by |
| --- | --- | --- |
| The Snowglobe (compose project, network, volumes) | the globe's name, e.g. `om5bc6e235` | `snowglobe:down` |
| The e2e stack (compose project, network, volumes) | `<globe>-api` | each `snowglobe:test`, and `snowglobe:down` |
| Env files with this Snowglobe's local secrets | `.snowglobe/` (git-ignored, kept out of images) | `snowglobe:down` |
| The globe's state folder (certificate, logins, its loopback address) | `~/.local/share/snowglobe/<globe>` | `down --purge` |

It never stops, removes or reads another globe or compose project. Snowglobe shares two things
between all globes of one user, and this leaves both alone: the CA in `~/.local/share/snowglobe/ca`,
and the name router (the container `snowglobe-router`), which Snowglobe itself removes with the
last globe.

## Limits

- **Setup is not offline.** Pulling images, `npx @openmeet/snowglobe`, and the API image's
  `npm install` use the network. Runtime does not.
- **Snowglobe's own containers are on an ordinary Docker network.** They are configured to reach
  nothing public (no AppView, no crawlers), but they are not sealed by Docker as the OpenMeet side
  is. `snowglobe up` also looks its own domain up in public DNS once (the answer is `127.0.0.1`).
- **On Docker Desktop** `snowglobe up` ends with an error that its names do not reach it from this
  machine: its name router runs inside Docker's VM. The globe is up, and the tests use the names
  only from inside Docker, so the script goes on. A browser on the machine cannot open the globe
  there without Snowglobe's own steps (`docs/browser.md` in Snowglobe).
- **Native Windows does not work**: Snowglobe 0.9.1's `up` fails writing its secrets file. Use WSL 2.
- **No hot reload.** The e2e stack runs the built API, as CI does. Each `snowglobe:test` rebuilds
  the image (cached unless sources changed).
- **The firehose path is not covered.** `bsky-firehose-consumer` and `bsky-event-processor` are not
  in the e2e stack; the globe's Jetstream is there (`CONTRAIL_JETSTREAM_URLS`) for when they are.
