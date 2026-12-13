# Local atproto testing on a Snowglobe

The API's atproto integration (custodial PDS accounts, publishing events and RSVPs, service auth,
contrail) is tested against a [Snowglobe](https://github.com/OpenMeet-Team/snowglobe): an atproto
network of this checkout's own, on this machine, with its own PDS, PLC directory, relay, Jetstream
and Slingshot. Nothing is deployed, no real account or credential is used, and neither the test
stack nor the Snowglobe has a route to the internet while tests run.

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
npm run snowglobe:verify                # prove the seal: about 50 checks, no API needed
npm run snowglobe:down                  # remove the test stack, the Snowglobe and its data
```

`snowglobe:test` brings the Snowglobe up if it is not running, so a fresh workspace needs only
that one command. The first run pulls and builds images and takes several minutes; later runs
reuse them. The API's own log from the last run is `.snowglobe/prod.log`.

Other commands:

```bash
npm run snowglobe:up                    # only bring the Snowglobe up, write the env files and seal it
npm run snowglobe -- info               # this checkout's globe name, domain and compose project
npm run snowglobe -- sg ls              # any snowglobe command, on this checkout's globe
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
 internal network (no route out)                    the Snowglobe's network, internal too
 +----------------------------------------+        +--------------------------+
 | postgres redis maildev matrix mas nginx |        | nginx -> pds-main, plc,  |
 |                                        |        |   relay, jetstream,      |
 | sg-names (DNS) + api and its tests ----+--443-->| sg-gateway   slingshot   |
 +----------------------------------------+        +--------------------------+
```

- Every OpenMeet container is on one Docker network marked `internal`: Docker gives it no route
  off the machine and publishes none of its ports ([`docker-compose.snowglobe.yml`](../../docker-compose.snowglobe.yml)).
- The Snowglobe's network is `internal` as well. `snowglobe up` makes it an ordinary network and
  uses its published ports once, to make the accounts and the invite code from this machine. Then
  the script stops the globe's containers, makes the network again as an internal one with the
  same name, labels and aliases, and starts them. From then on Docker gives the PDS, the PLC, the
  relay and the rest no route off the machine, forwards none of their DNS questions to the
  machine's resolver, and publishes none of their ports, and that survives a container or Docker
  restart. A failure half way leaves the globe stopped, not open.
- `sg-gateway` is the only container on both networks, so it has no route out either. It forwards
  port 443 to the Snowglobe's nginx and port 1080 to its mail catcher and nothing else, so the API
  reaches the PDS, the PLC, Jetstream and Slingshot at their
  https names (`https://main.<globe>.local.snowglobe.at`, ...) with the Snowglobe's CA, as an app
  reaches the real network, and cannot reach anything past them.
- `sg-names` answers DNS for names under the globe's domain with the gateway's address, a handle
  made a second ago included, and refuses every other name. The API and the tests run in its
  network namespace.
- `ATPROTO_SEALED_NETWORK=true` turns off the API's own fallbacks to `plc.directory`, and the API
  refuses to start if a setting names a public atproto host (`src/utils/atproto-network.ts`).
  Unset, as in every deployed environment, nothing changes.

Every `snowglobe:test` checks the seal before any OpenMeet container starts and again after the
run: both networks internal, every container of the globe and the gateway on those networks only,
and no default route inside any of them. If a check fails the run stops, or its result is thrown
away.

`npm run snowglobe:verify` checks all of it from outside the containers, the Snowglobe's
containers and the gateway one by one (no default route, public names do not resolve, an outside
address is unreachable), and `test/snowglobe/sealed-network.e2e-spec.ts` checks it from where the
API runs. Both include the PLC being down or not knowing a DID: nothing stands in for it. The
checks contact no real host: the one address they dial is reserved for documentation (RFC 5737).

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
- **The Snowglobe is open while it starts.** From `snowglobe up` until the seal (a minute or
  two, before any OpenMeet container exists) its containers are on an ordinary Docker network.
  They are configured to reach nothing public (no AppView, no crawlers). `snowglobe up` also looks
  its own domain up in public DNS once (the answer is `127.0.0.1`).
- **A sealed globe cannot be reached from this machine.** Its ports are no longer published, so
  `snowglobe account`, `snowglobe invite`, `snowglobe run` and a browser do not reach it. Add
  accounts in `snowglobe.template.yml`, or `snowglobe:down` and start again. Running `snowglobe up`
  yourself on a sealed globe may put it back on an open network; the next `snowglobe:up` or
  `snowglobe:test` seals it again, and no test runs until it has.
- **The name router is Snowglobe's, shared and not sealed.** `snowglobe-router` is one container
  for all globes of a user, on the host's network, listening on loopback only. This script does
  not touch it: other globes may be using it.
- **On Docker Desktop** `snowglobe up` ends with an error that its names do not reach it from this
  machine: its name router runs inside Docker's VM. The globe is up, and the tests use the names
  only from inside Docker, so the script goes on. A browser on the machine cannot open the globe
  there without Snowglobe's own steps (`docs/browser.md` in Snowglobe).
- **Native Windows does not work**: Snowglobe 0.9.1's `up` fails writing its secrets file. Use WSL 2.
- **No hot reload.** The e2e stack runs the built API, as CI does. Each `snowglobe:test` rebuilds
  the image (cached unless sources changed).
- **The firehose path is not covered.** `bsky-firehose-consumer` and `bsky-event-processor` are not
  in the e2e stack; the globe's Jetstream is there (`CONTRAIL_JETSTREAM_URLS`) for when they are.
