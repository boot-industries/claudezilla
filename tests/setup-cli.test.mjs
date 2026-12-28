import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { REPO, makeClone, makePackage, makeSandbox, onWindows, readJson, write } from './setup-helpers.mjs';

const ALLOWED = readJson(join(REPO, 'install/claude-permissions.json')).allow;
const VERSION = readJson(join(REPO, 'package.json')).version;
const posixOnly = { skip: onWindows && 'POSIX only' };

let box;
beforeEach(() => { box = makeSandbox(); });
afterEach(() => box.remove());

function install(...args) {
  const result = box.run(['setup', ...args]);
  assert.equal(result.code, 0, result.output);
  return result.output;
}

const leftovers = () => readdirSync(box.dataDir).filter((name) => /^helper\./.test(name));
const claudeEntry = () => readJson(box.claudeConfig).mcpServers.claudezilla;

/** Every file below a folder with its content, to prove that nothing changed. */
function snapshot(dir) {
  return readdirSync(dir, { recursive: true }).sort()
    .map((name) => [name, statSync(join(dir, name)).isFile() ? readFileSync(join(dir, name), 'utf8') : null]);
}

describe('setup', () => {
  it('installs the helper, registers it with Firefox and with the detected agents', () => {
    mkdirSync(join(box.home, '.omp/profiles/work/agent'), { recursive: true });
    const output = install();

    assert.equal(readJson(join(box.helper, 'host/package.json')).version, VERSION);
    const manifest = readJson(box.manifest);
    assert.equal(manifest.name, 'claudezilla');
    assert.deepEqual(manifest.allowed_extensions, ['claudezilla@boot.industries']);
    assert.ok(existsSync(manifest.path));

    assert.deepEqual(claudeEntry(), { type: 'stdio', command: 'node', args: [box.server], env: {} });
    assert.deepEqual(readJson(box.settings).permissions.allow, ALLOWED);
    const omp = { command: 'node', args: [box.server], timeout: 120000, env: { CLAUDEZILLA_SCREENSHOT_FILES: '1' } };
    assert.deepEqual(readJson(box.ompConfig).mcpServers.claudezilla, omp);
    assert.deepEqual(readJson(join(box.home, '.omp/profiles/work/agent/mcp.json')).mcpServers.claudezilla, omp);
    for (const dir of ['.claude/skills', '.agents/skills']) {
      assert.ok(existsSync(join(box.home, dir, 'claudezilla-browser/SKILL.md')), dir);
    }

    assert.match(output, /https:\/\/addons\.mozilla\.org\/firefox\/addon\/claudezilla\//);
    assert.match(output, /Restart Firefox/);
    assert.doesNotMatch(output, /Hermes|Pi Agent|Mercury/, 'agents that are not installed are not mentioned');
    if (!onWindows) {
      assert.equal(statSync(box.dataDir).mode & 0o777, 0o700);
      assert.equal(statSync(manifest.path).mode & 0o777, 0o755);
    }
  });

  it('changes nothing on a second run', () => {
    mkdirSync(join(box.home, '.omp'));
    install();
    const files = [box.claudeConfig, box.settings, box.ompConfig, box.manifest];
    const before = files.map((file) => readFileSync(file, 'utf8'));
    const calls = box.claudeCalls().length;
    install();
    assert.deepEqual(files.map((file) => readFileSync(file, 'utf8')), before);
    assert.equal(box.claudeCalls().length, calls, 'a correct registration is not touched');
    assert.deepEqual(leftovers(), []);
  });

  it('updates an older helper and drops files that no longer ship', () => {
    const older = makePackage(join(box.base, 'older'), '0.7.1');
    write(join(older, 'host/retired.js'), '');
    assert.equal(box.run(['setup'], { from: older }).code, 0);
    write(join(box.dataDir, 'claudezilla-auth.token'), 'live token');

    const output = install();
    assert.match(output, new RegExp(`Updated from 0\\.7\\.1 to ${VERSION}`));
    assert.equal(readJson(join(box.helper, 'host/package.json')).version, VERSION);
    assert.ok(!existsSync(join(box.helper, 'host/retired.js')));
    assert.equal(readFileSync(join(box.dataDir, 'claudezilla-auth.token'), 'utf8'), 'live token');
  });

  it('can run from the installed helper itself', () => {
    install();
    const result = box.run(['setup'], { from: box.helper });
    assert.equal(result.code, 0, result.output);
    assert.equal(box.run(['status', '--strict'], { from: box.helper }).code, 0);
  });

  it('moves a clone install to the helper, keeps the user\'s settings and leaves the clone alone', () => {
    const clone = makeClone(box);
    const oldServer = join(clone, 'mcp/server.js');
    write(box.manifest, { name: 'claudezilla', path: join(clone, 'host/run.sh'), type: 'stdio', allowed_extensions: ['claudezilla@boot.industries'] });
    write(box.claudeConfig, {
      numStartups: 7,
      mcpServers: {
        other: { command: 'other' },
        claudezilla: { type: 'stdio', command: 'node', args: [oldServer, '--tools', 'lazy'], env: { CLAUDEZILLA_IPC_DIR: '/run/my dir', QUOTED: 'a "b" %c% & d' }, timeout: 90000 },
      },
      projects: { '/work/app': { mcpServers: { claudezilla: { command: 'node', args: [oldServer], env: { A: '1' } } } } },
    });
    write(box.settings, { permissions: { allow: ['Bash(ls)', 'mcp__claudezilla__*', 'mcp__claudezilla__firefox_attach_tab'], deny: ['Read(x)'] }, model: 'opus' });
    write(join(box.home, '.claude/mcp.json'), { mcpServers: { claudezilla: { command: 'node', args: [oldServer] }, keep: { command: 'k' } } });
    write(box.ompConfig, { mcpServers: { claudezilla: { command: 'node', args: ['--no-warnings', oldServer, '--tools', 'lazy'], timeout: 5000, env: { MINE: 'yes' }, enabled: false } } });
    mkdirSync(join(box.home, '.claude/skills'), { recursive: true });
    symlinkSync(join(clone, 'plugin/skills/claudezilla-browser'), join(box.home, '.claude/skills/claudezilla-browser'), 'junction');
    const before = snapshot(clone);

    const output = install();

    assert.ok(!readJson(box.manifest).path.startsWith(clone));
    const claude = readJson(box.claudeConfig);
    assert.deepEqual(claude.mcpServers, {
      other: { command: 'other' },
      claudezilla: { type: 'stdio', command: 'node', args: [box.server, '--tools', 'lazy'], env: { CLAUDEZILLA_IPC_DIR: '/run/my dir', QUOTED: 'a "b" %c% & d' }, timeout: 90000 },
    });
    assert.equal(claude.numStartups, 7);
    assert.deepEqual(claude.projects['/work/app'].mcpServers.claudezilla, { command: 'node', args: [box.server], env: { A: '1' } });
    assert.deepEqual(readJson(box.ompConfig).mcpServers.claudezilla, {
      command: 'node', args: ['--no-warnings', box.server, '--tools', 'lazy'], timeout: 5000, env: { MINE: 'yes' }, enabled: false,
    });
    assert.deepEqual(readJson(box.settings), { permissions: { allow: ['Bash(ls)', ...ALLOWED], deny: ['Read(x)'] }, model: 'opus' });
    assert.deepEqual(readJson(join(box.home, '.claude/mcp.json')), { mcpServers: { keep: { command: 'k' } } });
    assert.equal(
      resolve(readlinkSync(join(box.home, '.claude/skills/claudezilla-browser'))),
      join(box.helper, 'plugin/skills/claudezilla-browser'),
    );
    assert.match(output, /replaces .*old clone\. Setup found nothing else that uses it/);
    assert.deepEqual(snapshot(clone), before);
  });

  it('says so when a hand-edited config still needs the clone', () => {
    const clone = makeClone(box);
    write(box.manifest, { name: 'claudezilla', path: join(clone, 'host/run.sh') });
    write(join(box.home, '.hermes/config.yaml'), `mcp_servers:\n  claudezilla:\n    args: [${JSON.stringify(join(clone, 'mcp/server.js'))}]\n`);
    const output = install();
    assert.match(output, /old clone is still used by .*config\.yaml/);
    assert.doesNotMatch(output, /found nothing else/);
  });

  it('counts the focus-loop plugin and a script in the clone as reasons to keep it', () => {
    const clone = makeClone(box);
    const autostart = JSON.stringify([join(clone, 'start-browser.sh')]);
    write(box.claudeConfig, {
      mcpServers: { claudezilla: { command: 'node', args: [join(clone, 'mcp/server.js')], env: { CLAUDEZILLA_AUTOSTART_CMD: autostart } } },
      projects: { [clone]: { history: [] } },
    });
    mkdirSync(join(box.home, '.claude/plugins'), { recursive: true });
    const link = join(box.home, '.claude/plugins/claudezilla-loop');
    symlinkSync(join(clone, 'plugin'), link, 'junction');
    assert.match(install(), /old clone is still used by .*\.claude\.json, .*claudezilla-loop/);
    assert.equal(resolve(readlinkSync(link)), join(clone, 'plugin'));

    // Later runs still know it from the plugin link. The project list alone is no use of the clone.
    const config = readJson(box.claudeConfig);
    config.mcpServers.claudezilla.env = {};
    write(box.claudeConfig, config);
    const later = install();
    assert.match(later, /still used by .*claudezilla-loop/);
    assert.doesNotMatch(later, /still used by .*\.claude\.json/);
  });

  it('does not take a neighbour folder with a longer name for the clone', () => {
    const clone = makeClone(box);
    write(box.manifest, { name: 'claudezilla', path: join(clone, 'host/run.sh') });
    write(box.ompConfig, { mcpServers: { other: { command: `${clone}-2/tool` } } });
    assert.match(install(), /found nothing else/);
  });

  it('drops an old attach-tab approval once, and keeps the one the user adds later', () => {
    const attach = 'mcp__claudezilla__firefox_attach_tab';
    write(box.settings, { permissions: { allow: [attach] } });
    install();
    assert.ok(!readJson(box.settings).permissions.allow.includes(attach));

    write(box.settings, { permissions: { allow: [attach, 'mcp__claudezilla__*'] } });
    assert.doesNotMatch(install(), /asks before .*firefox_attach_tab/);
    assert.deepEqual(readJson(box.settings).permissions.allow, [attach, ...ALLOWED]);
  });

  it('puts back settings that claude mcp add-json drops', () => {
    write(box.claudeConfig, { mcpServers: { claudezilla: { command: 'node', args: ['/gone/mcp/server.js'], timeout: 9 } } });
    const result = box.run(['setup'], { extraEnv: { STUB_DROP_KEY: 'timeout' } });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(claudeEntry(), { command: 'node', args: [box.server], timeout: 9 });
  });

  it('leaves an entry with a web address alone', () => {
    const remote = { type: 'http', url: 'https://example.com/mcp', timeout: 5 };
    write(box.claudeConfig, { mcpServers: { claudezilla: remote } });
    write(box.ompConfig, { mcpServers: { claudezilla: remote } });
    const output = install();
    assert.equal(output.match(/through a web address/g).length, 2);
    assert.deepEqual(claudeEntry(), remote);
    assert.deepEqual(readJson(box.ompConfig).mcpServers.claudezilla, remote);
  });

  it('names an agent that it could not connect instead of saying it is done', () => {
    rmSync(join(box.bin, onWindows ? 'claude.cmd' : 'claude'));
    mkdirSync(join(box.home, '.claude'));
    const output = install();
    assert.match(output, /not fully connected: Claude Code\./);
    assert.match(output, /Then run setup again: npx -y claudezilla@latest setup/);
    assert.doesNotMatch(output, /Done\./);
  });

  it('registers Claude Code even when its settings cannot be written', { skip: (onWindows || process.getuid() === 0) && 'needs POSIX permissions' }, () => {
    const store = join(box.home, 'store');
    write(join(store, 'settings.json'), {});
    mkdirSync(join(box.home, '.claude'));
    symlinkSync(join(store, 'settings.json'), box.settings);
    chmodSync(store, 0o500);
    try {
      const output = install();
      assert.match(output, /Could not allow the tools/);
      assert.match(output, /not fully connected: Claude Code/);
      assert.deepEqual(claudeEntry().args, [box.server]);
      assert.ok(existsSync(join(box.home, '.claude/skills/claudezilla-browser')));
    } finally {
      chmodSync(store, 0o700);
    }
  });

  it('survives a config file it may not read, in setup and in status', { skip: (onWindows || process.getuid() === 0) && 'needs POSIX permissions' }, () => {
    const clone = makeClone(box);
    write(box.manifest, { name: 'claudezilla', path: join(clone, 'host/run.sh') });
    const file = write(join(box.home, '.hermes/config.yaml'), 'x: 1\n');
    chmodSync(file, 0o000);
    const output = install();
    assert.match(output, /could not read .*config\.yaml/);
    assert.match(output, /What to do next/);
    const status = box.run(['status', '--strict']);
    assert.equal(status.code, 1);
    assert.match(status.output, /Hermes Agent\n {2}\[warn\] Could not read the settings/);
  });

  it('leaves files that are not valid JSON byte-identical and sets up the rest', () => {
    const settings = '{ "permissions": { "allow": [ // mine\n';
    write(box.settings, settings);
    write(box.ompConfig, '\uFEFF{"mcpServers":{"other":{"command":"x"}}}');
    write(join(box.home, '.omp/profiles/broken/agent/mcp.json'), 'nope');
    const output = install();
    assert.equal(readFileSync(box.settings, 'utf8'), settings);
    assert.equal(readFileSync(join(box.home, '.omp/profiles/broken/agent/mcp.json'), 'utf8'), 'nope');
    assert.match(output, /settings\.json is not valid JSON/);
    assert.deepEqual(claudeEntry().args, [box.server]);
    assert.deepEqual(Object.keys(readJson(box.ompConfig).mcpServers), ['other', 'claudezilla'], 'a BOM is no obstacle');
  });

  it('does not run claude when its config is not valid JSON', () => {
    write(box.claudeConfig, '{ broken');
    install();
    assert.equal(readFileSync(box.claudeConfig, 'utf8'), '{ broken');
    assert.deepEqual(box.claudeCalls(), []);
  });

  it('writes through a linked config file and keeps its mode', posixOnly, () => {
    const real = write(join(box.home, 'dotfiles/settings.json'), { theme: 'dark' });
    chmodSync(real, 0o600);
    mkdirSync(join(box.home, '.claude'));
    symlinkSync('../dotfiles/settings.json', box.settings);
    install();
    assert.ok(lstatSync(box.settings).isSymbolicLink());
    assert.equal(readJson(real).theme, 'dark');
    assert.deepEqual(readJson(real).permissions.allow, ALLOWED);
    assert.equal(statSync(real).mode & 0o777, 0o600);
  });

  it('puts the old Claude Code entry back when adding the new one fails', () => {
    const entry = { command: 'node', args: ['/gone/mcp/server.js', '--tools', 'lazy'], env: { A: 'b' } };
    write(box.claudeConfig, { mcpServers: { claudezilla: entry }, keep: 1 });
    const result = box.run(['setup'], { extraEnv: { STUB_FAIL_ADD: '1' } });
    assert.equal(result.code, 0, 'the helper itself is installed');
    assert.match(result.output, /stub: add failed/);
    assert.deepEqual(box.claudeCalls().map((call) => call[1]), ['remove', 'add-json']);
    assert.deepEqual(readJson(box.claudeConfig), { mcpServers: { claudezilla: entry }, keep: 1 });
  });

  it('leaves a copied skill folder and a foreign link alone', () => {
    const copy = join(box.home, '.claude/skills/claudezilla-browser');
    write(join(copy, 'SKILL.md'), 'mine');
    const fork = join(box.home, 'my-skill');
    mkdirSync(fork);
    mkdirSync(join(box.home, '.agents/skills'), { recursive: true });
    symlinkSync(fork, join(box.home, '.agents/skills/claudezilla-browser'), 'junction');
    const output = install('--target', 'all');
    assert.equal(readFileSync(join(copy, 'SKILL.md'), 'utf8'), 'mine');
    assert.equal(resolve(readlinkSync(join(box.home, '.agents/skills/claudezilla-browser'))), fork);
    assert.match(output, /is a copy, not a link/);
  });

  it('limits registration with --target and --profile', () => {
    mkdirSync(join(box.home, '.omp/profiles/work/agent'), { recursive: true });
    const output = install('--target', 'omp', '--profile', 'work');
    assert.ok(existsSync(join(box.home, '.omp/profiles/work/agent/mcp.json')));
    assert.ok(!existsSync(box.ompConfig));
    assert.deepEqual(box.claudeCalls(), []);
    assert.doesNotMatch(output, /Claude Code/);
  });

  it('prints the config for agents that are set up by hand', () => {
    const output = install('--target', 'hermes');
    assert.ok(output.includes(JSON.stringify(box.server)));
    assert.match(output, /Add the settings printed above for Hermes Agent/);
    assert.ok(!existsSync(join(box.home, '.hermes')));
  });

  it('fails when Firefox cannot be told about the helper', posixOnly, () => {
    write(join(box.home, process.platform === 'darwin' ? 'Library' : '.mozilla'), 'a file is in the way');
    const result = box.run(['setup']);
    assert.equal(result.code, 1);
    assert.match(result.output, /could not be installed/);
  });

  it('refuses to install from a source checkout, and --dev outside one', () => {
    const checkout = makePackage(join(box.base, 'checkout'));
    write(join(checkout, 'extension/manifest.json'), {});
    assert.equal(box.run(['setup'], { from: checkout }).code, 1);
    assert.ok(!existsSync(box.helper));
    assert.equal(box.run(['setup', '--dev']).code, 1);
  });

  it('registers a checkout in place with --dev once its dependencies are there', () => {
    const checkout = makePackage(join(box.base, 'my checkout'));
    write(join(checkout, 'extension/manifest.json'), {});
    const early = box.run(['setup', '--dev'], { from: checkout });
    assert.equal(early.code, 1);
    assert.match(early.output, /npm ci --ignore-scripts/);
    assert.ok(!existsSync(box.manifest));

    write(join(checkout, 'mcp/node_modules/@modelcontextprotocol/sdk/package.json'), {});
    const result = box.run(['setup', '--dev'], { from: checkout });
    assert.equal(result.code, 0, result.output);
    assert.ok(!existsSync(box.helper));
    assert.deepEqual(claudeEntry().args, [join(checkout, 'mcp/server.js')]);
    assert.equal(box.run(['status', '--strict'], { from: checkout }).code, 0);
  });
});

describe('interrupted setup', () => {
  // A process ID that is certainly not running any more.
  const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

  it('restores the previous helper when it stopped between the two renames', () => {
    install();
    const pid = deadPid();
    const old = join(box.dataDir, `helper.old-${pid}`);
    write(join(box.helper, 'marker'), 'previous');
    renameSync(box.helper, old);
    mkdirSync(join(box.dataDir, `helper.new-${pid}`));

    // This run fails before it can swap: the package lost its license file.
    rmSync(join(box.package, 'LICENSE'));
    assert.equal(box.run(['setup']).code, 1);
    assert.equal(readFileSync(join(box.helper, 'marker'), 'utf8'), 'previous');
    assert.deepEqual(leftovers(), []);
  });

  it('keeps the old helper when killed while copying, and recovers on the next run', async () => {
    install();
    write(join(box.helper, 'marker'), 'previous');
    // Enough files that the copy takes a while.
    for (let i = 0; i < 3000; i++) write(join(box.package, `node_modules/many/${i}.js`), '');
    const script = onWindows ? join(REPO, 'tests/setup-runner.mjs') : join(box.package, 'setup/cli.mjs');
    const child = spawn(process.execPath, [script, 'setup'], { env: { ...box.env, STUB_PACKAGE: box.package }, stdio: 'ignore' });
    const exited = new Promise((done) => child.on('exit', done));
    while (leftovers().length === 0 && child.exitCode === null) await new Promise((done) => setTimeout(done, 1));
    child.kill('SIGKILL');
    await exited;

    assert.equal(readFileSync(join(box.helper, 'marker'), 'utf8'), 'previous');
    assert.equal(leftovers().length, 1);
    install();
    assert.ok(!existsSync(join(box.helper, 'marker')));
    assert.deepEqual(leftovers(), []);
  });
});

describe('status', () => {
  it('reports a missing install, and fails only with --strict', () => {
    assert.equal(box.run(['status']).code, 0);
    const strict = box.run(['status', '--strict']);
    assert.equal(strict.code, 1);
    assert.match(strict.output, /npx -y claudezilla@latest setup/);
    assert.ok(!existsSync(box.dataDir), 'status changes nothing');
  });

  it('passes after setup and notices each thing that breaks later', () => {
    mkdirSync(join(box.home, '.omp/profiles/work/agent'), { recursive: true });
    install();
    const strict = () => box.run(['status', '--strict']);
    assert.equal(strict().code, 0, strict().output);

    mkdirSync(join(box.home, '.omp/profiles/later/agent'), { recursive: true });
    assert.match(strict().output, /Not registered in .*later/);
    assert.equal(strict().code, 1);
    rmSync(join(box.home, '.omp/profiles/later'), { recursive: true });

    rmSync(join(box.helper, 'host/index.js'));
    assert.match(strict().output, /the host is missing/);
    assert.equal(strict().code, 1);
  });

  it('mentions a newer version without calling the install broken', () => {
    const older = makePackage(join(box.base, 'older'), '0.7.1');
    box.run(['setup'], { from: older });
    const result = box.run(['status', '--strict']);
    assert.equal(result.code, 0, result.output);
    assert.ok(result.output.includes(`Version ${VERSION} is available`));
  });
});

describe('uninstall', () => {
  it('leaves unrelated config identical', () => {
    const settings = '{\n    "model": "opus",\n    "permissions": {\n        "allow": [\n            "Bash(ls)"\n        ]\n    }\n}';
    write(box.settings, settings);
    write(box.ompConfig, { mcpServers: { other: { command: 'x' } } });
    write(box.claudeConfig, { mcpServers: { other: { command: 'y' } }, projects: { '/a': { history: [1] } } });
    write(join(box.dataDir, 'claudezilla-auth.token'), 'live token');
    const before = [box.ompConfig, box.claudeConfig].map(readJson);
    install();

    const result = box.run(['uninstall']);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Remove the add-on in Firefox/);
    assert.equal(readFileSync(box.settings, 'utf8'), settings);
    assert.deepEqual([box.ompConfig, box.claudeConfig].map(readJson), before);
    assert.ok(!existsSync(box.manifest));
    assert.deepEqual(readdirSync(box.dataDir), ['claudezilla-auth.token']);
    assert.deepEqual(readdirSync(join(box.home, '.claude/skills')), []);
  });

  it('works without the claude command and when nothing is installed', () => {
    install();
    rmSync(join(box.bin, onWindows ? 'claude.cmd' : 'claude'));
    assert.equal(box.run(['uninstall']).code, 0);
    assert.deepEqual(readJson(box.claudeConfig).mcpServers, {});
    assert.equal(box.run(['uninstall']).code, 0);
  });
});

describe('command line', () => {
  it('explains itself without arguments and rejects what it does not know', () => {
    const usage = box.run([]);
    assert.equal(usage.code, 0);
    assert.match(usage.output, /npx -y claudezilla@latest setup/);
    for (const args of [['instal'], ['setup', '--target', 'vim'], ['setup', '--strict'], ['setup', '--profile', '../x'], ['uninstall', 'now']]) {
      assert.equal(box.run(args).code, 2, args.join(' '));
    }
    assert.ok(!existsSync(box.dataDir));
  });
});

describe('host wrapper', posixOnly, () => {
  it('starts the host from any path and finds another Node when the recorded one is gone', async () => {
    const { parseWrapper, posixWrapper } = await import('../setup/helper.mjs');
    const dir = join(box.base, 'it\'s a "$HOME" `dir`');
    const host = write(join(dir, 'host.js'), 'process.stdin.on("data", (d) => process.stdout.write(process.argv[2] + d));');
    const start = (node) => {
      const wrapper = join(box.base, 'run.sh');
      writeFileSync(wrapper, posixWrapper(node, host), { mode: 0o755 });
      assert.deepEqual(parseWrapper(readFileSync(wrapper, 'utf8')), { node, host });
      return spawnSync(wrapper, ['arg one'], { input: ' from stdin', encoding: 'utf8', env: box.env });
    };
    const linked = join(dir, 'node');
    symlinkSync(process.execPath, linked);
    assert.equal(start(linked).stdout, 'arg one from stdin');
    assert.equal(start('/gone/node').stdout, 'arg one from stdin');
  });
});
