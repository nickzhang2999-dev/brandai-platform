import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = readFileSync('cds-release.sh', 'utf8');
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

test('preview startup overrides only an explicit valid origin before migration and serving', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'novart-preview-origin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'apps/web/scripts'), { recursive: true });
  for (const file of ['runtime-security.mjs', 'runtime-data-scope.mjs', 'scripts/check-runtime-security.mjs', 'scripts/resolve-preview-origin.mjs']) {
    copyFileSync(path.join('apps/web', file), path.join(root, 'apps/web', file));
  }
  const start = path.join(root, 'start-web.sh');
  // Execute the actual startup, with only package commands replaced by a recorder.
  writeFileSync(start, 'pnpm() { printf "PACKAGE %s ORIGIN %s\\n" "$*" "$AUTH_URL"; }\n'
    + readFileSync('deploy/novart/start-web.sh', 'utf8').replaceAll('exec pnpm', 'pnpm'));
  const env = { ...process.env, NODE_ENV: 'production', AUTH_SECRET: 'synthetic-startup-test-secret-only', AUTH_URL: 'https://main.example.invalid', NOVART_PUBLIC_ORIGIN: '' };
  const run = override => spawnSync('bash', [start], { cwd: root, env: { ...env, ...override }, encoding: 'utf8' });
  for (const [override, origin] of [[{}, env.AUTH_URL], [{ NOVART_PUBLIC_ORIGIN: 'https://preview.example.invalid' }, 'https://preview.example.invalid']]) {
    const result = run(override);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim().split('\n').length, 2);
    assert.match(result.stdout, /PACKAGE -F @brandai\/db exec prisma migrate deploy/);
    assert.match(result.stdout, /PACKAGE -F web start/);
    for (const line of result.stdout.trim().split('\n')) assert.ok(line.endsWith('ORIGIN ' + origin));
  }
  for (const value of ['http://preview.example.invalid', 'https://preview.example.invalid/path', 'https://u:p@preview.example.invalid', 'https://preview.example.invalid?q=x', 'https://preview.example.invalid#x', 'https://preview.example.invalid/']) {
    const result = run({ NOVART_PUBLIC_ORIGIN: value });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /NOVART_PUBLIC_ORIGIN must be an HTTPS origin/);
    assert.ok(!result.stderr.includes(value));
  }
  const badSecret = run({ AUTH_SECRET: '', NOVART_PUBLIC_ORIGIN: 'https://preview.example.invalid' });
  assert.equal(badSecret.status, 1); assert.equal(badSecret.stdout, '');
});
test('the standard project release entry is valid Bash and rejects missing/unknown actions', () => {
  assert.equal(spawnSync('bash', ['-n', 'cds-release.sh']).status, 0);
  for (const args of [[], ['skip-checks'], ['--force']]) assert.equal(spawnSync('bash', ['cds-release.sh', ...args]).status, 64);
});
test('the exact project script check succeeds with no production settings or Docker', () => {
  const result = spawnSync('bash', ['cds-release.sh', 'check'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
});
test('check rejects a release entry changed after the selected commit', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'novart-release-dirty-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  writeFileSync(path.join(root, 'cds-release.sh'), script, { mode: 0o755 });
  execFileSync('git', ['add', 'cds-release.sh'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Release Test', '-c', 'user.email=release@example.invalid', 'commit', '-qm', 'Fixture'], { cwd: root });
  writeFileSync(path.join(root, 'cds-release.sh'), script + '\n# Uncommitted release change\n');
  const result = spawnSync('bash', ['cds-release.sh', 'check'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Release script differs from the selected Git commit/);
  assert.doesNotMatch(result.stdout, /"sha256"/);
});
test('deployment rejects wrong branch, wrong commit and wrong target before Docker', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'novart-release-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'docker'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  const env = { ...process.env, PATH: root + path.delimiter + process.env.PATH, CDS_BRANCH_NAME: 'main', CDS_COMMIT_SHA: sha, CDS_RELEASE_ID: 'rel-test', CDS_TARGET_ID: 'brandai-novartlab-local-prod' };
  for (const override of [{ CDS_BRANCH_NAME: 'feature' }, { CDS_COMMIT_SHA: '0'.repeat(40) }, { CDS_TARGET_ID: 'other-project' }]) {
    const result = spawnSync('bash', ['cds-release.sh', 'deploy'], { env: { ...env, ...override }, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
  }
});
test('the deploy branch cannot omit check, migration/readiness or served-resource checks', () => {
  assert.match(script, /\n    check\n    docker compose/);
  assert.doesNotMatch(script, /SKIP|--no-check|local-prod-release/);
  const compose = readFileSync('deploy/novart/production/compose.yml', 'utf8');
  assert.match(compose, /migrate: \{condition: service_completed_successfully\}/);
  assert.match(compose, /release-check: \{condition: service_completed_successfully\}/);
});
test('deploy uses the reviewed Compose only after check and stops on a failed prerequisite', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'novart-release-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = path.join(root, 'docker-args');
  writeFileSync(path.join(root, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CLI_LOG"\ncase "$*" in *check-studio-release.cjs) exit "${RECEIPT_EXIT:-0}";; esac\nif [ "$1 $2" = "image inspect" ]; then printf \'["CDS_COMMIT_SHA=%s"]\\n\' "${CLI_IMAGE_SHA:-$CDS_COMMIT_SHA}"; fi\nexit "${CLI_EXIT:-0}"\n', { mode: 0o755 });
  const env = { ...process.env, PATH: root + path.delimiter + process.env.PATH, CLI_LOG: log, CDS_BRANCH_NAME: 'main', CDS_COMMIT_SHA: sha, CDS_RELEASE_ID: 'rel-test', CDS_TARGET_ID: 'brandai-novartlab-local-prod' };
  const ok = spawnSync('bash', ['cds-release.sh', 'deploy'], { env, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const commands = readFileSync(log, 'utf8').trim().split('\n').map(line => line.replace('compose -p brandai-prod -f deploy/novart/production/compose.yml ', ''));
  assert.equal(commands[0], 'config --quiet');
  for (const [index, service] of ['web', 'ai'].entries()) {
    const image = `ghcr.io/nickzhang2999-dev/brandai-platform/novart-product-${service}:sha-${sha}`;
    assert.equal(commands[1 + index*2], `pull ${image}`);
    assert.equal(commands[2 + index*2], `image inspect ${image} --format {{json .Config.Env}}`);
  }
  assert.deepEqual(commands.slice(5, 9), ['up -d --remove-orphans',
    'exec -T web pnpm -F web exec node scripts/check-studio-release.cjs',
    'exec -T worker pnpm -F web exec node scripts/check-studio-release.cjs', 'logs --no-color release-check']);
  assert.equal(commands.length, 12);
  for (const [index, origin] of ['https://deepflare.cn', 'https://deepflare.com.cn', 'https://www.novartlab.com'].entries()) assert.equal(commands[index + 9], `exec -T -e NOVART_VERIFY_ORIGIN=${origin} -e CDS_RELEASE_ID=rel-test web node /release/verify.mjs served`);
  writeFileSync(log, '');
  const missing = spawnSync('bash', ['cds-release.sh', 'deploy'], { env: { ...env, RECEIPT_EXIT: '12' }, encoding: 'utf8' });
  assert.equal(missing.status, 12);
  const stopped = readFileSync(log, 'utf8');
  assert.match(stopped, /check-studio-release/);
  assert.doesNotMatch(stopped, /upgrade-image26|NOVART_VERIFY_ORIGIN/);
  assert.doesNotMatch(missing.stdout, /Project release completed/);
  writeFileSync(log, '');
  const stale = spawnSync('bash', ['cds-release.sh', 'deploy'], { env: { ...env, CLI_IMAGE_SHA: '2'.repeat(40) }, encoding: 'utf8' });
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /Image baked commit/);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /up -d/);
  writeFileSync(log, '');
  const failed = spawnSync('bash', ['cds-release.sh', 'deploy'], { env: { ...env, CLI_EXIT: '17' }, encoding: 'utf8' });
  assert.equal(failed.status, 17);
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1);
  assert.doesNotMatch(failed.stdout, /Project release completed/);
});
test('Compose cannot consume the next commands from the CDS parent shell', () => {
  // CDS pipes the parent script into Bash. Model an attached Compose stdin,
  // including the case in which its child reads all remaining input.
  const parent = [
    'set -euo pipefail',
    'docker() {',
    '  if [[ "$1 $2" == "image inspect" ]]; then printf \'["CDS_COMMIT_SHA=%s"]\\n\' "$CDS_COMMIT_SHA"; fi',
    '  if [[ " $* " == *" exec -T "* && " $* " != *" --interactive=false "* ]]; then cat >/dev/null; fi',
    '}',
    'export -f docker',
    'bash cds-release.sh deploy',
    'printf "CDS_PARENT_RECORDED\\n"',
    '',
  ].join('\n');
  const result = spawnSync('bash', [], {
    input: parent, encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, DOCKER_CONTEXT: '', DOCKER_HOST: 'tcp://127.0.0.1:1',
      CDS_BRANCH_NAME: 'main', CDS_COMMIT_SHA: sha, CDS_RELEASE_ID: 'rel-test', CDS_TARGET_ID: 'brandai-novartlab-local-prod' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Project release completed:/);
  assert.match(result.stdout, /CDS_PARENT_RECORDED/);
});
test('the dedicated current-role check cannot publish or run arbitrary container commands', t => {
  const entry = 'deploy/novart/production/check-running.sh';
  const root = mkdtempSync(path.join(tmpdir(), 'novart-role-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const trace = path.join(root, 'read-only.log');
  const cli = String.raw`#!/usr/bin/env bash
set -eu
case "$1" in
  ps)
    case "$*" in
      *service=web) n=1 ;;
      *service=worker) n=2 ;;
      *service=ai) n=3 ;;
      *service=postgres) n=4 ;;
      *service=redis) n=5 ;;
      *) exit 81 ;;
    esac
    [[ "$*" == *"project=brandai-prod"* && "$*" == *"status=running"* ]]
    printf '%064d\n' "$n"
    if [[ $SCENARIO == duplicate && $n == 1 ]]; then printf '%064d\n' 6; fi ;;
  inspect)
    [[ $2 == --format ]]
    case "$3" in
      '{{.Config.Image}}')
        kind=web; source=$CDS_COMMIT_SHA
        if [[ $4 == *3 ]]; then kind=ai; fi
        if [[ $4 == *2 && $SCENARIO == stale ]]; then source=other; fi
        printf 'ghcr.io/nickzhang2999-dev/brandai-platform/novart-product-%s:sha-%s\n' "$kind" "$source" ;;
      '{{.Image}}') printf 'sha256:%s\n' "$4" ;;
      *'.Mounts'*)
        if [[ $4 == *4 ]]; then
          printf 'brandai-prod_pgdata /var/lib/postgresql/data\n'
        elif [[ $SCENARIO != volume ]]; then
          printf 'brandai-prod_redisdata /data\n'
        fi ;;
      *) exit 82 ;;
    esac ;;
  image)
    [[ $2 == inspect && $3 == --format && $4 == *'.RepoDigests'* ]]
    if [[ $SCENARIO == digest ]]; then exit 3; fi
    kind=web; n=1
    if [[ $5 == *3 ]]; then kind=ai; n=2; fi
    printf 'ghcr.io/nickzhang2999-dev/brandai-platform/novart-product-%s@sha256:%064d\n' "$kind" "$n" ;;
  exec)
    [[ $2 == -i && "$*" == "exec -i $3 pnpm -F web exec node -" ]]
    [[ $(sha256sum | cut -d' ' -f1) == 6c56f8f0dd9bf83c6291f98d49971730cd1b7268682ff76cb791aba9509ee5e3 ]]
    printf '%s\n' "$3" >> "$ROLE_LOG"
    prior=true
    if [[ $3 == *2 && $SCENARIO == missing ]]; then prior=false; fi
    echo 'DO_NOT_PRINT'
    echo 'DO_NOT_PRINT' >&2
    if [[ $SCENARIO == unavailable ]]; then exit 13; fi
    answer='{"event":"studio-release-check","session_timezone":"UTC","utc_offset_now":true,"lease_column":"timestamp without time zone","new_lease_valid":true,"expired_lease_rejected":true,"prior_image26_success":'"$prior"'}'
    echo "$answer"
    if [[ $SCENARIO == repeated ]]; then echo "$answer"; fi
    [[ $prior == true ]] ;;
  *) printf 'UNEXPECTED_OPERATION\n' >> "$ROLE_LOG"; exit 84 ;;
esac
`;
  writeFileSync(path.join(root, 'docker'), cli, { mode: 0o755 });
  const env = { ...process.env, PATH: root + path.delimiter + process.env.PATH,
    DOCKER_HOST: 'tcp://127.0.0.1:1', DOCKER_CONTEXT: '', ROLE_LOG: trace,
    CDS_BRANCH_NAME: 'main', CDS_RELEASE_ID: 'rel_localtest', CDS_COMMIT_SHA: sha,
    CDS_TARGET_ID: 'brandai-role-check-' + sha.slice(0, 12) };
  function run(action, scenario, changes = {}) {
    writeFileSync(trace, '');
    const r = spawnSync('bash', [entry, action], {
      encoding: 'utf8', timeout: 25_000, env: { ...env, SCENARIO: scenario, ...changes },
    });
    assert.ifError(r.error);
    assert.doesNotMatch(r.stdout + r.stderr, /DO_NOT_PRINT/);
    return { code: r.status, output: r.stdout + r.stderr, calls: readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean) };
  }
  const local = run('check', 'ok');
  assert.equal(local.code, 0, local.output);
  assert.deepEqual(local.calls, []);
  for (const changes of [{ CDS_TARGET_ID: 'brandai-novartlab-local-prod' }, { CDS_BRANCH_NAME: 'other' },
    { CDS_COMMIT_SHA: '0'.repeat(40) }, { CDS_RELEASE_ID: '' }]) {
    const rejected = run('deploy', 'ok', changes);
    assert.notEqual(rejected.code, 0);
    assert.deepEqual(rejected.calls, []);
  }
  for (const scenario of ['duplicate', 'volume', 'stale', 'digest']) {
    const bad = run('deploy', scenario);
    assert.notEqual(bad.code, 0, scenario);
    assert.deepEqual(bad.calls, []);
  }
  for (const scenario of ['ok', 'missing', 'repeated', 'unavailable']) {
    const observed = run('deploy', scenario);
    assert.deepEqual(observed.calls, ['1', '2'].map(n => n.padStart(64, '0')), observed.output);
    assert.equal(observed.code === 0, scenario === 'ok', observed.output);
    assert.equal(observed.output.includes('PASS two current-role checks'), scenario === 'ok');
    if (scenario === 'missing') assert.match(observed.output, /"prior_image26_success":false/);
    if (scenario === 'ok') assert.equal(observed.output.match(/"event":"studio-release-check"/g)?.length, 2);
  }
});

test('both PR CI and immutable image CI execute the same project script contract', () => {
  for (const file of ['.github/workflows/ci.yml', '.github/workflows/novart-integration.yml']) {
    const source = readFileSync(file, 'utf8');
    assert.match(source, /bash cds-release\.sh check/);
    assert.match(source, /node --test scripts\/test-project-release\.mjs/);
  }
  assert.match(readFileSync('.github/workflows/branch-image.yml', 'utf8'), /'cds-release\.sh'/);
  assert.doesNotMatch(readFileSync('.github/workflows/branch-image.yml', 'utf8'), /branches: \['\*\*'\]/);
  for (const file of ['.github/workflows/branch-image.yml', '.github/workflows/novart-integration.yml']) {
    assert.match(readFileSync(file, 'utf8'), /if: github\.ref == 'refs\/heads\/main'/);
  }
  assert.match(readFileSync('CLAUDE.md', 'utf8'), /策略为 `project-script`/);
  assert.doesNotMatch(readFileSync('CLAUDE.md', 'utf8'), /策略为 `generated-compose`/);
});


test('both app roles verify the receipt without running a paid upgrade', () => {
  const start = script.indexOf('up -d --remove-orphans');
  assert.doesNotMatch(script, /upgrade-image26/);
  const verify = script.indexOf('exec node scripts/check-studio-release.cjs');
  const final = script.indexOf('for origin in https://deepflare.cn');
  assert.ok(start >= 0 && verify > start && final > verify);
});
