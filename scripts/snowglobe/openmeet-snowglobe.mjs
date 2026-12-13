#!/usr/bin/env node
// Local atproto integration testing for openmeet-api, on a Snowglobe
// (https://github.com/OpenMeet-Team/snowglobe) of this checkout's own.
//
//   node scripts/snowglobe/openmeet-snowglobe.mjs up        bring the Snowglobe up, write the env files, seal it
//   node scripts/snowglobe/openmeet-snowglobe.mjs test [p]  run the e2e suite (or specs matching p) sealed
//   node scripts/snowglobe/openmeet-snowglobe.mjs verify    prove the test network cannot reach outside
//   node scripts/snowglobe/openmeet-snowglobe.mjs down      remove the test stack and the Snowglobe
//   node scripts/snowglobe/openmeet-snowglobe.mjs info      what this checkout's Snowglobe is called
//   node scripts/snowglobe/openmeet-snowglobe.mjs sg ...    any snowglobe command, on this Snowglobe
//
// Settings (environment):
//   OPENMEET_SNOWGLOBE_DIR       a Snowglobe checkout or unpacked package to run (bin/snowglobe.mjs in it)
//   OPENMEET_SNOWGLOBE_VERSION   else: the @openmeet/snowglobe version npx runs (default below)
//   OPENMEET_GLOBE      the globe's name (default: "om" + a hash of this checkout's path)
//
// It only ever touches what it made: the globe named below, the compose project named after it,
// and .snowglobe/ in this checkout. It needs Docker with Compose 2.24+ and Node 20+, nothing else.
// No dependencies, so it runs before `npm install`.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_SNOWGLOBE_VERSION = '0.9.1';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = realpathSync(resolve(HERE, '..', '..'));
const WORK = join(REPO, '.snowglobe'); // git-ignored and docker-ignored
const GLOBE_FILE = join(WORK, 'snowglobe.yml');
const API_ENV = join(WORK, 'openmeet.env'); // what the API container is given; holds local secrets
const COMPOSE_ENV = join(WORK, 'compose.env'); // what the compose files interpolate; nothing secret
const BASE_ENV = join(REPO, 'env-example-relational-ci');
const COMPOSE_FILES = ['docker-compose.relational.ci.yaml', 'docker-compose.snowglobe.yml'];

const GLOBE = globeName();
const PROJECT = `${GLOBE}-api`; // the e2e stack's compose project
const SNOWGLOBE_NETWORK = `${GLOBE}_snowglobe`; // the network `snowglobe up` makes for the globe

function globeName() {
  const named = process.env.OPENMEET_GLOBE;
  if (named !== undefined && named !== '') {
    if (!/^[a-z][a-z0-9]{0,30}$/.test(named)) fail(`OPENMEET_GLOBE=${named}: use lowercase letters and digits, starting with a letter`);
    return named;
  }
  // One globe per checkout: two workspaces of this repo get two names, two networks, two states.
  const path = process.platform === 'win32' ? REPO.toLowerCase() : REPO;
  return `om${createHash('sha1').update(path).digest('hex').slice(0, 8)}`;
}

function fail(message, code = 1) {
  console.error(`openmeet-snowglobe: ${message}`);
  process.exit(code);
}

const say = (message) => console.error(`openmeet-snowglobe: ${message}`);

/** Runs a program. inherit: its output goes to the terminal; else it is returned. Never a shell. */
function run(cmd, args, { inherit = false, env = process.env, cwd = REPO, input } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    stdio: inherit ? ['ignore', 'inherit', 'inherit'] : ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) fail(`cannot run ${cmd}: ${r.error.message}`);
  return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? '' };
}

const docker = (args, opts) => run('docker', args, opts);

/** The snowglobe command: a checkout or unpacked package when OPENMEET_SNOWGLOBE_DIR is set, else npx at a pinned version. */
function snowglobeCommand() {
  const dir = process.env.OPENMEET_SNOWGLOBE_DIR;
  if (dir) {
    const bin = join(resolve(dir), 'bin', 'snowglobe.mjs');
    if (!existsSync(bin)) fail(`OPENMEET_SNOWGLOBE_DIR=${dir}: no bin/snowglobe.mjs there`);
    if (!existsSync(join(resolve(dir), 'node_modules')) && !resolve(dir).includes('node_modules'))
      fail(`OPENMEET_SNOWGLOBE_DIR=${dir} has no node_modules: run npm ci in it first`);
    return { cmd: process.execPath, args: [bin], label: bin };
  }
  const version = process.env.OPENMEET_SNOWGLOBE_VERSION || DEFAULT_SNOWGLOBE_VERSION;
  // npx's own script, run with this node: no shell, and no npx.cmd to spawn on Windows.
  const npx = [
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  ].find(existsSync);
  if (!npx) fail('cannot find npx beside node; set OPENMEET_SNOWGLOBE_DIR to a Snowglobe checkout');
  return { cmd: process.execPath, args: [npx, '--yes', `@openmeet/snowglobe@${version}`], label: `@openmeet/snowglobe@${version}` };
}

/** Runs snowglobe on this checkout's globe. SG_FILE names the file, so every command finds it. */
function sg(args, opts = {}) {
  const { cmd, args: pre } = snowglobeCommand();
  const env = { ...process.env, ...(opts.env ?? {}), SG_FILE: GLOBE_FILE };
  // The project is the globe's name: an inherited SG_PROJECT would point at someone else's.
  delete env.SG_PROJECT;
  return run(cmd, [...pre, ...args], { ...opts, env });
}

function requireDocker() {
  // Snowglobe runs on Linux and on Windows under WSL 2. On native Windows, 0.9.1's `up` fails
  // writing its secrets file (EPERM on a rename), so stop here with the way through.
  if (process.platform === 'win32' && process.env.OPENMEET_SNOWGLOBE_NATIVE_WINDOWS !== '1')
    fail('run this from WSL 2 (or Linux), as Snowglobe needs: wsl -e bash -lc "cd <this checkout under /mnt/c> && npm run snowglobe:test"');
  if (docker(['version', '--format', '{{.Server.Version}}']).code !== 0) fail('Docker is not running (docker version failed)');
  const v = docker(['compose', 'version', '--short']);
  const m = /^v?(\d+)\.(\d+)/.exec(v.out.trim());
  if (v.code !== 0 || !m) fail('docker compose is not installed');
  if (Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 24)) fail(`docker compose ${v.out.trim()} is too old: 2.24 or later is needed (!reset in docker-compose.snowglobe.yml)`);
}

function writeGlobeFile() {
  mkdirSync(WORK, { recursive: true });
  const text = readFileSync(join(HERE, 'snowglobe.template.yml'), 'utf8').replaceAll('__GLOBE__', GLOBE);
  if (!existsSync(GLOBE_FILE) || readFileSync(GLOBE_FILE, 'utf8') !== text) writeFileSync(GLOBE_FILE, text);
}

/** NAME=value lines, as `snowglobe env --dotenv` and Snowglobe's own env files write them. */
function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) {
      const quote = v[0];
      v = v.slice(1, -1);
      if (quote === '"') v = v.replace(/\\(["\\$])/g, '$1');
    }
    out[m[1]] = v;
  }
  return out;
}

const containerRunning = (name) => docker(['inspect', '-f', '{{.State.Running}}', name]).out.trim() === 'true';
const globeIsUp = () => containerRunning(`${GLOBE}-nginx-1`) && containerRunning(`${GLOBE}-plc-1`) && containerRunning(`${GLOBE}-pds-main-1`);

/** What the API is told, from `snowglobe env`. No secret in it. */
function globeSettings() {
  const r = sg(['env', '--dotenv', '--app', 'openmeet']);
  if (r.code !== 0) fail(`snowglobe env failed:\n${r.err || r.out}`);
  const s = parseEnv(r.out);
  for (const k of ['PDS_URL', 'DID_PLC_URL', 'OMSG_DOMAIN', 'OMSG_ACCOUNTS_FILE', 'OMSG_CA_FILE'])
    if (!s[k]) fail(`snowglobe env did not print ${k}; is the Snowglobe up? (npm run snowglobe:up)`);
  return s;
}

/**
 * Writes the two env files from the running Snowglobe. The API's file holds the PDS admin
 * password and an invite code, both made by this Snowglobe and worthless outside it; it is
 * mode 600, git-ignored and kept out of the image.
 */
function writeEnvFiles() {
  const s = globeSettings();
  const state = dirname(s.OMSG_ACCOUNTS_FILE);
  const secrets = existsSync(join(state, 'secrets.env')) ? parseEnv(readFileSync(join(state, 'secrets.env'), 'utf8')) : {};
  const adminPassword = process.env.SG_PDS_ADMIN_PASSWORD || secrets.SG_PDS_ADMIN_PASSWORD;
  if (!adminPassword) fail(`no SG_PDS_ADMIN_PASSWORD in ${join(state, 'secrets.env')}`);

  // An invite code of our own, for the API's custodial sign-ups. Snowglobe writes it to the
  // file we name and prints nothing.
  const inviteFile = join(WORK, 'invite.env');
  if (!parseEnv(existsSync(inviteFile) ? readFileSync(inviteFile, 'utf8') : '').PDS_INVITE_CODE) {
    const r = sg(['invite', 'PDS_INVITE_CODE', inviteFile], { env: { INVITE_USES: '100000' } });
    if (r.code !== 0) fail(`snowglobe invite failed:\n${r.err || r.out}`);
  }
  const invite = parseEnv(readFileSync(inviteFile, 'utf8')).PDS_INVITE_CODE;
  if (!invite) fail(`snowglobe invite wrote no PDS_INVITE_CODE to ${inviteFile}`);

  const api = {
    // Where things are: all inside the Snowglobe.
    PDS_URL: s.PDS_URL,
    PDS_HOSTNAME: s.PDS_HOSTNAME,
    PDS_SERVICE_HANDLE_DOMAINS: s.PDS_SERVICE_HANDLE_DOMAINS,
    DID_PLC_URL: s.DID_PLC_URL,
    CONTRAIL_PLC_URL: s.CONTRAIL_PLC_URL,
    CONTRAIL_ALLOWED_PDS_ENDPOINTS: s.CONTRAIL_ALLOWED_PDS_ENDPOINTS,
    CONTRAIL_ALLOWED_HOSTS: s.CONTRAIL_ALLOWED_HOSTS,
    CONTRAIL_JETSTREAM_URLS: s.CONTRAIL_JETSTREAM_URLS,
    CONTRAIL_SLINGSHOT_URL: s.CONTRAIL_SLINGSHOT_URL,
    CONTRAIL_RELAYS: s.CONTRAIL_RELAYS,
    BLUESKY_SERVICE_URL: s.PDS_URL,
    // The Snowglobe's mail catcher (the PDS's password resets land there), through sg-gateway.
    PDS_MAIL_URL: 'http://sg-gateway:1080/api',
    OMSG_DOMAIN: s.OMSG_DOMAIN,
    // No fallback to the public network, whatever is down.
    ATPROTO_SEALED_NETWORK: 'true',
    // The Snowglobe's certificate authority, mounted by docker-compose.snowglobe.yml.
    NODE_EXTRA_CA_CERTS: '/snowglobe/ca.crt',
    CURL_CA_BUNDLE: '/snowglobe/ca.crt',
    // Local secrets, made by this Snowglobe.
    PDS_ADMIN_PASSWORD: adminPassword,
    PDS_INVITE_CODE: invite,
  };
  const lines = (o) => `${Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
  writeFileSync(API_ENV, `# Written by scripts/snowglobe/openmeet-snowglobe.mjs for globe ${GLOBE}. Local test secrets; do not commit.\n${lines(api)}`, { mode: 0o600 });
  try {
    chmodSync(API_ENV, 0o600);
  } catch {
    // Windows has no modes; the file is in the user's own checkout.
  }
  const compose = {
    OMSG_DOMAIN: s.OMSG_DOMAIN,
    OMSG_PDS_HOST: s.PDS_HOSTNAME,
    OMSG_MAIL_HOST: `${GLOBE}-maildev-1`,
    OMSG_NETWORK: SNOWGLOBE_NETWORK,
    OMSG_CA_FILE: s.OMSG_CA_FILE.replaceAll('\\', '/'),
  };
  writeFileSync(COMPOSE_ENV, `# Written by scripts/snowglobe/openmeet-snowglobe.mjs for globe ${GLOBE}. Nothing secret.\n${lines(compose)}`);
  return { settings: s, state };
}

const sleep = (ms) => spawnSync(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`]);
// A small image the stack already uses (sg-gateway), for looking inside a network namespace.
const PROBE_IMAGE = 'alpine/socat:1.8.0.3';
const SEALED_LABEL = 'openmeet.snowglobe.sealed';

/** This globe's containers (Snowglobe's compose project is the globe's name), as `docker inspect` gives them. */
function globeContainers() {
  const names = docker(['ps', '-a', '--filter', `label=com.docker.compose.project=${GLOBE}`, '--format', '{{.Names}}']).out.split(/\s+/).filter(Boolean);
  if (!names.length) return [];
  const r = docker(['inspect', ...names]);
  if (r.code !== 0) fail(`docker inspect failed:\n${r.err}`);
  return JSON.parse(r.out).map((c) => ({
    name: c.Name.replace(/^\//, ''),
    id: c.Id,
    running: c.State.Running,
    health: c.State.Health?.Status,
    created: c.Created,
    mode: c.HostConfig.NetworkMode,
    networks: c.NetworkSettings.Networks ?? {},
  }));
}

const networkInfo = (name) => {
  const r = docker(['network', 'inspect', name]);
  return r.code === 0 ? JSON.parse(r.out)[0] : null;
};

/** The routing table of a running container's network namespace, read from a throwaway container in it. */
function routesOf(container) {
  const r = docker(['run', '--rm', '--network', `container:${container}`, '--entrypoint', 'sh', PROBE_IMAGE, '-c', 'ip route && ip -6 route']);
  return r.code === 0 ? r.out : null;
}

/**
 * Seals the Snowglobe itself. `snowglobe up` puts the globe on an ordinary Docker network, with
 * a route to the internet and a DNS that asks the machine's resolver for any name it does not
 * know. Snowglobe needs that network's published ports once, to make the accounts and the
 * invite code from this machine. After that nothing here does, so the network is made again
 * as an `internal` one, with the same name, labels and aliases: Docker then gives its
 * containers no route off the machine, forwards none of their DNS questions, and publishes
 * none of their ports, and that holds across a container or Docker restart.
 *
 * Fails closed: the containers are stopped before the network is touched and started only on
 * the internal one, so a failure half way leaves the globe down, not open.
 */
function sealGlobe() {
  const net = networkInfo(SNOWGLOBE_NETWORK);
  if (!net) fail(`no network ${SNOWGLOBE_NETWORK}: is the Snowglobe up?`);
  if (net.Internal) return;
  const all = globeContainers();
  const mine = new Set(all.map((c) => c.id));
  const strangers = Object.entries(net.Containers ?? {}).filter(([id]) => !mine.has(id)).map(([, c]) => c.Name);
  if (strangers.length) fail(`cannot seal ${SNOWGLOBE_NETWORK}: ${strangers.join(', ')} is attached to it. Remove the e2e stack first (npm run snowglobe:down).`);

  say(`sealing ${SNOWGLOBE_NETWORK}: making it an internal network (stops and starts this globe's containers)`);
  const must = (args, what) => {
    const r = docker(args);
    if (r.code !== 0) fail(`${what} failed; the globe is left stopped, not open. npm run snowglobe:down removes it.\n${r.err.trim()}`);
  };
  const sharing = (c) => c.mode.startsWith('container:'); // lives in another container's namespace
  const wasRunning = all.filter((c) => c.running);
  for (const group of [wasRunning.filter(sharing), wasRunning.filter((c) => !sharing(c))])
    if (group.length) must(['stop', '-t', '10', ...group.map((c) => c.name)], 'stopping the globe');
  const attached = all.filter((c) => c.networks[SNOWGLOBE_NETWORK]);
  for (const c of attached) must(['network', 'disconnect', '-f', SNOWGLOBE_NETWORK, c.name], `disconnecting ${c.name}`);
  must(['network', 'rm', SNOWGLOBE_NETWORK], `removing ${SNOWGLOBE_NETWORK}`);
  // The same labels, so Snowglobe (docker compose) still takes the network for its own and removes it on down.
  const labels = { ...(net.Labels ?? {}), [SEALED_LABEL]: 'true' };
  must(['network', 'create', '--internal', '--driver', net.Driver, ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]), SNOWGLOBE_NETWORK], `creating ${SNOWGLOBE_NETWORK} as an internal network`);
  for (const c of attached) {
    const aliases = (c.networks[SNOWGLOBE_NETWORK].Aliases ?? []).filter((a) => a !== c.name);
    must(['network', 'connect', ...aliases.flatMap((a) => ['--alias', a]), SNOWGLOBE_NETWORK, c.name], `connecting ${c.name}`);
  }
  // In the order Snowglobe made them, with those that share a namespace after its owner.
  const byAge = (a, b) => a.created.localeCompare(b.created);
  for (const c of [...wasRunning.filter((c) => !sharing(c)).sort(byAge), ...wasRunning.filter(sharing).sort(byAge)]) must(['start', c.name], `starting ${c.name}`);
  const deadline = Date.now() + 300_000;
  for (;;) {
    const now = globeContainers().filter((c) => wasRunning.some((w) => w.name === c.name));
    const waiting = now.filter((c) => !c.running || (c.health && c.health !== 'healthy'));
    if (!waiting.length) break;
    if (Date.now() > deadline) fail(`after sealing, ${waiting.map((c) => `${c.name} (${c.running ? c.health : 'stopped'})`).join(', ')} did not come back healthy. npm run snowglobe:down removes the globe.`);
    sleep(2000);
  }
  say(`sealed: ${SNOWGLOBE_NETWORK} is internal`);
}

/**
 * What must hold whenever tests run, as a list of what does not. Looks at Docker's own records
 * and at the routing table inside every running container of the globe (and the gateway's, when
 * it runs). Contacts nothing.
 */
function sealProblems() {
  const problems = [];
  const net = networkInfo(SNOWGLOBE_NETWORK);
  if (!net) return [`no network ${SNOWGLOBE_NETWORK}`];
  if (!net.Internal) problems.push(`network ${SNOWGLOBE_NETWORK} is not internal`);
  const all = globeContainers();
  const ids = new Set(all.map((c) => c.id));
  for (const c of all) {
    const nets = Object.keys(c.networks);
    if (c.mode.startsWith('container:')) {
      if (!ids.has(c.mode.slice('container:'.length))) problems.push(`${c.name} shares the network of a container outside the globe`);
    } else if (c.mode !== SNOWGLOBE_NETWORK || nets.some((n) => n !== SNOWGLOBE_NETWORK)) {
      problems.push(`${c.name} is on ${[c.mode, ...nets].filter((n, i, a) => a.indexOf(n) === i).join(', ')}, not only ${SNOWGLOBE_NETWORK}`);
    }
    if (c.running && !c.mode.startsWith('container:')) {
      const routes = routesOf(c.name);
      if (routes === null) problems.push(`could not read the routes of ${c.name}`);
      else if (/^default\b/m.test(routes)) problems.push(`${c.name} has a default route`);
    }
  }
  // The forwarder: on the two internal networks and nothing else.
  const gateway = `${PROJECT}-sg-gateway-1`;
  const g = docker(['inspect', gateway]);
  if (g.code === 0) {
    const c = JSON.parse(g.out)[0];
    const allowed = [`${PROJECT}_default`, SNOWGLOBE_NETWORK];
    for (const n of Object.keys(c.NetworkSettings.Networks ?? {})) {
      if (!allowed.includes(n)) problems.push(`${gateway} is on network ${n}`);
      else if (!networkInfo(n)?.Internal) problems.push(`${gateway}'s network ${n} is not internal`);
    }
    if (c.State.Running) {
      const routes = routesOf(gateway);
      if (routes === null) problems.push(`could not read the routes of ${gateway}`);
      else if (/^default\b/m.test(routes)) problems.push(`${gateway} has a default route`);
    }
  }
  return problems;
}

function assertSealed(when) {
  const problems = sealProblems();
  if (problems.length) fail(`${when}: the Snowglobe is not sealed from the internet:\n  ${problems.join('\n  ')}\nnpm run snowglobe:down, then start again.`);
}

function up() {
  requireDocker();
  writeGlobeFile();
  const { label } = snowglobeCommand();
  if (globeIsUp() && process.env.OPENMEET_SNOWGLOBE_RERUN !== '1') {
    say(`Snowglobe ${GLOBE} is already up`);
  } else {
    say(`bringing up Snowglobe ${GLOBE} with ${label} (the first run pulls and builds images)`);
    const r = sg(['up', GLOBE_FILE], { inherit: true });
    if (r.code !== 0) {
      // `up` ends by checking that the globe's names reach it from this machine. Where the name
      // router does not run (Docker Desktop, macOS) that check fails with the globe up and
      // seeded. The tests never use the names from this machine, only from inside Docker, so a
      // globe that is running and seeded is enough.
      const seeded = globeIsUp() && sg(['env', '--dotenv', '--app', 'openmeet']).out.includes('OMSG_ACCOUNTS_FILE=');
      if (!seeded) fail(`snowglobe up failed (exit ${r.code}); see its output above`);
      say(`snowglobe up exited ${r.code}, but the globe is running and seeded; continuing (see the note in scripts/snowglobe/README.md about the name check)`);
    }
  }
  // The invite code is made through a published port, so before the seal.
  const { settings } = writeEnvFiles();
  sealGlobe();
  assertSealed('after up');
  say(`Snowglobe ${GLOBE} is up at ${settings.OMSG_DOMAIN} (PDS ${settings.PDS_URL}, PLC ${settings.DID_PLC_URL})`);
  say(`wrote ${API_ENV} and ${COMPOSE_ENV}`);
  return settings;
}

const composeArgs = () => ['compose', '-p', PROJECT, ...COMPOSE_FILES.flatMap((f) => ['-f', f]), '--env-file', BASE_ENV, '--env-file', COMPOSE_ENV];

function test(patterns) {
  up();
  const env = { ...process.env, TEST_PATH_PATTERN: patterns.join('|') };
  say(`running e2e ${patterns.length ? `specs matching ${env.TEST_PATH_PATTERN}` : 'suite'} in compose project ${PROJECT}, sealed`);
  // The forwarder first, alone, so its seal is checked before any OpenMeet container starts.
  if (docker([...composeArgs(), 'up', '-d', '--build', 'sg-gateway', 'sg-names'], { inherit: true, env }).code !== 0) fail('could not start sg-gateway and sg-names');
  assertSealed('before the tests');
  const r = docker([...composeArgs(), 'up', '--build', '--exit-code-from', 'api'], { inherit: true, env });
  const after = sealProblems();
  // The API's own log, for a failure that the test output does not explain.
  docker(['cp', `${PROJECT}-api-1:/usr/src/app/prod.log`, join(WORK, 'prod.log')]);
  if (process.env.OPENMEET_SNOWGLOBE_KEEP === '1') say(`left the e2e stack up (OPENMEET_SNOWGLOBE_KEEP=1); npm run snowglobe:down removes it`);
  else docker([...composeArgs(), 'down', '-v', '--remove-orphans'], { inherit: true, env });
  if (after.length) fail(`the seal did not hold through the run, so the result does not count:\n  ${after.join('\n  ')}`);
  say(r.code === 0 ? 'e2e passed' : `e2e failed (exit ${r.code}); the API log is ${join(WORK, 'prod.log')}`);
  process.exit(r.code);
}

/**
 * Negative tests of the seal, from outside the containers. Starts only the gateway and the DNS
 * container (the namespace the API runs in), and checks that namespace, the gateway's and
 * every Snowglobe container's. Contacts no real host:
 * the one address it dials, 203.0.113.1, is reserved for documentation (RFC 5737).
 */
function verify() {
  const settings = up();
  const domain = settings.OMSG_DOMAIN;
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  };
  const r0 = docker([...composeArgs(), 'up', '-d', '--build', 'sg-gateway', 'sg-names'], { inherit: true });
  if (r0.code !== 0) fail('could not start sg-gateway and sg-names');
  const names = `${PROJECT}-sg-names-1`;
  const inNames = (...cmd) => docker(['exec', names, ...cmd]);
  const curl = (url) => inNames('curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '8', '--cacert', '/tmp/ca.crt', url);
  docker(['cp', settings.OMSG_CA_FILE, `${names}:/tmp/ca.crt`]);
  // dnsmasq waits for the gateway's address before it answers.
  for (let i = 0; i < 30 && inNames('getent', 'hosts', `plc.${domain}`).code !== 0; i++) sleep(1000);

  // 1. The network the API is on has no route out.
  const net = docker(['network', 'inspect', '-f', '{{.Internal}}', `${PROJECT}_default`]).out.trim();
  check(`network ${PROJECT}_default is internal`, net === 'true', `Internal=${net}`);
  const attached = docker(['inspect', '-f', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}', names]).out.trim();
  check('the API namespace is on that network only', attached === `${PROJECT}_default`, attached);
  const routes = inNames('ip', 'route').out;
  check('the API namespace has no default route', !/^default\b/m.test(routes), routes.trim().replace(/\n/g, '; '));
  const dial = inNames('curl', '-sS', '-o', '/dev/null', '--max-time', '5', 'https://203.0.113.1/');
  check('an address outside the machine is unreachable', dial.code !== 0, dial.err.trim().split('\n').pop());

  // 2. Public names do not resolve; the Snowglobe's do.
  for (const host of ['plc.directory', 'bsky.social', 'public.api.bsky.app', 'jetstream2.us-east.bsky.network', 'slingshot.microcosm.blue', 'example.com']) {
    const r = inNames('getent', 'hosts', host);
    check(`${host} does not resolve`, r.code !== 0, r.out.trim());
  }
  const local = inNames('getent', 'hosts', `anyone.${domain}`);
  check(`a handle under ${domain} resolves to the gateway`, local.code === 0, local.out.trim().split(/\s+/)[0]);

  // 3. The Snowglobe answers through the gateway.
  const pds = curl(`${settings.PDS_URL}/xrpc/_health`);
  check('the PDS answers over https with the Snowglobe CA', pds.out === '200', `HTTP ${pds.out} ${pds.err.trim()}`);
  const plc = curl(`${settings.DID_PLC_URL}/_health`);
  check('the PLC answers', plc.out === '200', `HTTP ${plc.out} ${plc.err.trim()}`);

  // 4. The Snowglobe's own containers and the forwarder are sealed too. Each is looked at from
  // a throwaway container in its network namespace, with its DNS settings.
  const globeNet = networkInfo(SNOWGLOBE_NETWORK);
  check(`network ${SNOWGLOBE_NETWORK} is internal`, globeNet?.Internal === true, `Internal=${globeNet?.Internal}`);
  const published = docker(['ps', '--filter', `label=com.docker.compose.project=${GLOBE}`, '--format', '{{.Names}} {{.Ports}}']).out.split('\n').filter((l) => l.includes('->'));
  check('no port of the Snowglobe is published on this machine', published.length === 0, published.join('; '));
  const publicNames = ['plc.directory', 'bsky.social', 'example.com'];
  const probe = (container) => {
    const script = `ip route; ip -6 route; echo ---; for h in ${publicNames.join(' ')}; do getent hosts $h; done; echo ---; curl -sS -o /dev/null --max-time 4 https://203.0.113.1/ 2>&1; echo "dial=$?"`;
    const r = docker(['run', '--rm', '--network', `container:${container}`, '--entrypoint', 'sh', `${PROJECT}-sg-names`, '-c', script]);
    const [routes = '', resolved = '', dial = ''] = r.out.split('---');
    return { ran: r.code === 0 && /dial=\d+/.test(dial), routes, resolved: resolved.trim(), dialed: /dial=0\b/.test(dial) };
  };
  const sealedContainer = (container) => {
    const p = probe(container);
    check(`${container}: no default route`, p.ran && !/^default\b/m.test(p.routes), p.ran ? p.routes.trim().replace(/\n/g, '; ') : 'probe did not run');
    check(`${container}: ${publicNames.join(', ')} do not resolve`, p.ran && p.resolved === '', p.resolved.replace(/\n/g, '; '));
    check(`${container}: an address outside the machine is unreachable`, p.ran && !p.dialed);
  };
  for (const c of globeContainers().filter((c) => c.running && !c.mode.startsWith('container:'))) sealedContainer(c.name);
  sealedContainer(`${PROJECT}-sg-gateway-1`);
  const leftover = sealProblems();
  check('the seal checks that guard every test run pass', leftover.length === 0, leftover.join('; '));

  // 5. With the PLC down nothing stands in for it: no public directory is reachable.
  const plcContainer = `${GLOBE}-plc-1`;
  say(`stopping ${plcContainer} (this checkout's own PLC) for the fallback check`);
  docker(['stop', plcContainer]);
  try {
    const down = curl(`${settings.DID_PLC_URL}/_health`);
    check('with the PLC stopped, its name answers no DID lookups', down.out !== '200', `HTTP ${down.out}`);
    const pub = inNames('curl', '-sS', '-o', '/dev/null', '--max-time', '5', 'https://plc.directory/did:plc:ewvi7nxzyoun6zhxrhs64oiz');
    check('with the PLC stopped, plc.directory is still unreachable', pub.code !== 0, pub.err.trim().split('\n').pop());
  } finally {
    docker(['start', plcContainer]);
    let healthy = false;
    for (let i = 0; i < 60 && !healthy; i++) {
      healthy = docker(['inspect', '-f', '{{.State.Health.Status}}', plcContainer]).out.trim() === 'healthy';
      if (!healthy) sleep(1000);
    }
    check('the PLC is back and healthy', healthy);
    const again = routesOf(plcContainer);
    check('the restarted PLC still has no default route', again !== null && !/^default\b/m.test(again), (again ?? 'could not read').trim().replace(/\n/g, '; '));
  }

  if (process.env.OPENMEET_SNOWGLOBE_KEEP !== '1') docker([...composeArgs(), 'down', '-v', '--remove-orphans'], { inherit: true });
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

function down(args) {
  requireDocker();
  const purge = args.includes('--purge');
  // The e2e stack: this checkout's compose project, by name, so no env file is needed.
  say(`removing compose project ${PROJECT}`);
  docker(['compose', '-p', PROJECT, 'down', '-v', '--remove-orphans'], { inherit: true });
  let state = null;
  if (existsSync(GLOBE_FILE)) {
    const r = sg(['env', '--dotenv', '--app', 'openmeet']);
    const file = parseEnv(r.out).OMSG_ACCOUNTS_FILE;
    if (file) state = dirname(file);
    say(`removing Snowglobe ${GLOBE} and its data`);
    const d = sg(['down', '-v', GLOBE_FILE], { inherit: true });
    if (d.code !== 0) fail(`snowglobe down failed (exit ${d.code})`);
  } else {
    say(`no ${GLOBE_FILE}: this checkout has not brought a Snowglobe up`);
  }
  for (const f of [API_ENV, COMPOSE_ENV, join(WORK, 'invite.env'), join(WORK, 'prod.log')]) rmSync(f, { force: true });
  if (purge) {
    // Snowglobe keeps a downed globe's state folder (and the loopback address it reserved).
    // Remove ours, and only ours: the folder must be named for this globe.
    if (state && basename(state) === GLOBE && existsSync(state)) {
      rmSync(state, { recursive: true, force: true });
      say(`removed ${state}`);
    }
    rmSync(WORK, { recursive: true, force: true });
  }
  say('down');
}

function info() {
  const { label } = snowglobeCommand();
  console.log(`globe            ${GLOBE}`);
  console.log(`domain           ${GLOBE}.local.snowglobe.at`);
  console.log(`snowglobe        ${label}`);
  console.log(`globe file       ${GLOBE_FILE}`);
  console.log(`e2e project      ${PROJECT}`);
  console.log(`globe network    ${SNOWGLOBE_NETWORK}`);
  console.log(`running          ${globeIsUp() ? 'yes' : 'no'}`);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case 'up':
    up();
    break;
  case 'test':
    test(rest);
    break;
  case 'verify':
    verify();
    break;
  case 'down':
    down(rest);
    break;
  case 'info':
    info();
    break;
  case 'sg': {
    writeGlobeFile();
    process.exit(sg(rest, { inherit: true }).code);
    break;
  }
  default:
    console.error('usage: openmeet-snowglobe.mjs up | test [pattern...] | verify | down [--purge] | info | sg <snowglobe command...>');
    process.exit(2);
}
