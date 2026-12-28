// Codex, Antigravity, Pi, Mercury and Hermes. Every agent program is a stub.

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { readCodexEntry } from '../setup/codex.mjs';
import { CODEX_STUB, makeClone, makeSandbox, onWindows, readJson, write } from './setup-helpers.mjs';

let box;
beforeEach(() => { box = makeSandbox({ claude: false }); });
afterEach(() => box.remove());

function run(...args) {
  const result = box.run(args);
  assert.equal(result.code, 0, result.output);
  return result.output;
}
const strict = (...args) => box.run(['status', '--strict', ...args]);

describe('Codex', () => {
  let toml;
  beforeEach(() => { toml = join(box.home, '.codex/config.toml'); });
  const adds = () => box.calls('codex').filter((call) => call[1] === 'add');
  const block = (server, more = '') => `model = "x"\n\n[mcp_servers.claudezilla]\ncommand = "node"\nargs = ${JSON.stringify([server, '--tools', 'lazy'])}\n${more}`;

  it('registers through codex mcp add, once, and passes status and uninstall', () => {
    box.addProgram('codex', CODEX_STUB);
    write(toml, 'model = "x"\n');
    run('setup');
    const [add] = adds();
    assert.deepEqual(add.slice(0, 3), ['mcp', 'add', 'claudezilla']);
    const [node, server] = add.slice(add.indexOf('--') + 1);
    assert.ok(isAbsolute(node));
    assert.equal(server, box.server);
    assert.ok(existsSync(join(box.home, '.agents/skills/claudezilla-browser')));

    run('setup');
    assert.equal(adds().length, 1);
    assert.equal(strict().code, 0, strict().output);

    run('uninstall');
    assert.equal(readFileSync(toml, 'utf8').trim(), 'model = "x"');
    assert.equal(strict('--target', 'codex').code, 1);
  });

  it('moves a clone entry and keeps its arguments and environment', () => {
    box.addProgram('codex', CODEX_STUB);
    const clone = makeClone(box);
    write(toml, block(join(clone, 'mcp/server.js'), '[mcp_servers.claudezilla.env]\nMINE = "a=b \\"c\\" & d"\n'));
    const output = run('setup');
    const [add] = adds();
    assert.ok(add.includes('MINE=a=b "c" & d'));
    assert.deepEqual(add.slice(add.indexOf('--') + 2), [box.server, '--tools', 'lazy']);
    assert.match(output, /replaces .*old clone\. Setup found nothing else/);
  });

  it('leaves an entry alone when codex would drop settings, and says what to change', () => {
    box.addProgram('codex', CODEX_STUB);
    const clone = makeClone(box);
    const text = block(join(clone, 'mcp/server.js'), 'tool_timeout_sec = 200\n\n[mcp_servers.claudezilla.tools.firefox_click]\napproval_mode = "approve"\n');
    write(toml, text);
    write(box.manifest, { name: 'claudezilla', path: join(clone, 'host/run.sh') });
    const output = run('setup');
    assert.equal(readFileSync(toml, 'utf8'), text);
    assert.deepEqual(adds(), []);
    assert.match(output, /tool_timeout_sec, tools/);
    assert.ok(output.includes(`args = ${JSON.stringify([box.server, '--tools', 'lazy'])}`));
    assert.match(output, /not fully connected: Codex/);
    assert.match(output, /old clone is still used by .*config\.toml/);
    assert.match(strict().output, /not for this helper: .*old clone/);
  });

  it('keeps the old entry when codex mcp add fails', () => {
    box.addProgram('codex', CODEX_STUB);
    const text = block('/gone/mcp/server.js');
    write(toml, text);
    const result = box.run(['setup'], { extraEnv: { STUB_FAIL_ADD: '1' } });
    assert.equal(result.code, 0);
    assert.match(result.output, /stub: add failed[\s\S]*not fully connected: Codex/);
    assert.equal(readFileSync(toml, 'utf8'), text);
  });

  it('prints the settings when only the folder exists', () => {
    mkdirSync(join(box.home, '.codex'));
    const output = run('setup');
    assert.ok(output.includes(`[mcp_servers.claudezilla]\ncommand = `));
    assert.ok(output.includes(`args = ${JSON.stringify([box.server])}`));
    assert.ok(!existsSync(toml));
    assert.match(output, /not fully connected: Codex/);
  });

  it('passes the socket folder on Linux, because Codex does not forward it', { skip: onWindows && 'needs a POSIX stub' }, () => {
    box.remove();
    box = makeSandbox({ platform: 'linux', claude: false });
    box.addProgram('codex', CODEX_STUB);
    const setup = (extraEnv) => assert.equal(box.run(['setup'], { extraEnv }).code, 0);
    setup({});
    assert.equal(adds().length, 1);
    setup({ XDG_RUNTIME_DIR: '/run/user/1000' });
    assert.ok(adds()[1].includes('XDG_RUNTIME_DIR=/run/user/1000'), 'an entry that cannot reach the socket is repaired');
    setup({ XDG_RUNTIME_DIR: '/run/user/1000' });
    assert.equal(adds().length, 2);
  });

  it('starts codex.cmd on Windows', () => {
    box.remove();
    box = makeSandbox({ platform: 'win32', claude: false });
    box.addProgram('codex', CODEX_STUB);
    run('setup');
    assert.equal(adds()[0].at(-1), box.server);
    assert.equal(strict().code, 0, strict().output);
  });

  it('finds every setting that codex mcp add cannot keep', () => {
    const extras = (text) => readCodexEntry(text)?.extras;
    assert.equal(readCodexEntry('[mcp_servers.other]\ncommand = "claudezilla"\n[projects."/x/claudezilla"]\n'), null);
    assert.deepEqual(extras('[mcp_servers."claudezilla"] # mine\ncommand = "node"\nargs = [\n  "/s/server.js",\n  "--a=1",\n]\nenabled = true\nenv = { A = "1" }\n[other]\nx = 1\n'), []);
    assert.deepEqual(extras('[mcp_servers.claudezilla]\nenabled = false\nenv_vars = ["A"]\n'), ['enabled', 'env_vars']);
    assert.deepEqual(extras('[mcp_servers]\nclaudezilla = { command = "node" }\n'), ['its layout']);
    assert.deepEqual(extras('mcp_servers.claudezilla.command = "node"\n'), ['its layout']);
  });
});

describe('Antigravity', () => {
  let config;
  let old;
  beforeEach(() => {
    config = join(box.home, '.gemini/config/mcp_config.json');
    old = join(box.home, '.gemini/antigravity/mcp_config.json');
  });

  it('registers with an absolute command, also into an empty file, and does not create the old file', () => {
    write(config, '');
    mkdirSync(join(box.home, '.gemini/antigravity'));
    run('setup');
    const entry = readJson(config).mcpServers.claudezilla;
    assert.ok(isAbsolute(entry.command));
    assert.deepEqual(entry.args, [box.server]);
    assert.ok(!existsSync(old));
    assert.ok(existsSync(join(box.home, '.gemini/config/skills/claudezilla-browser')));

    const before = readFileSync(config, 'utf8');
    run('setup');
    assert.equal(readFileSync(config, 'utf8'), before);
    assert.equal(strict().code, 0, strict().output);

    run('uninstall');
    assert.deepEqual(readJson(config), { mcpServers: {} });
    assert.ok(!existsSync(join(box.home, '.gemini/config/skills/claudezilla-browser')));
  });

  it('moves clone entries in both files and keeps the user\'s settings', () => {
    const clone = makeClone(box);
    const entry = { command: 'node', args: [join(clone, 'mcp/server.js'), '--tools', 'lazy'], env: { MINE: '1' }, timeoutSeconds: 600, disabled: true };
    write(config, { mcpServers: { other: { serverUrl: 'https://x' }, claudezilla: entry } });
    write(old, { mcpServers: { claudezilla: entry } });
    run('setup');
    for (const file of [config, old]) {
      const { command, ...rest } = readJson(file).mcpServers.claudezilla;
      assert.ok(isAbsolute(command));
      assert.deepEqual(rest, { args: [box.server, '--tools', 'lazy'], env: { MINE: '1' }, timeoutSeconds: 600, disabled: true });
    }
    assert.deepEqual(readJson(config).mcpServers.other, { serverUrl: 'https://x' });
  });

  it('leaves a file that is not valid JSON byte-identical', () => {
    write(config, '{ // mine\n');
    assert.match(run('setup'), /not fully connected: Antigravity/);
    assert.equal(readFileSync(config, 'utf8'), '{ // mine\n');
  });

  it('is not detected from the folder of Gemini CLI', () => {
    write(join(box.home, '.gemini/settings.json'), {});
    assert.doesNotMatch(run('setup'), /Antigravity/);
    assert.ok(!existsSync(join(box.home, '.gemini/config')));
  });
});

describe('Pi', () => {
  const config = () => join(box.home, '.pi/agent/mcp.json');
  const addPi = (version) => box.addProgram('pi', `console.log('${version}');`);

  it('registers in its JSON file and keeps the user\'s settings', () => {
    addPi('1.12.0');
    const clone = makeClone(box);
    write(config(), { mcpServers: { claudezilla: { command: 'node', args: [join(clone, 'mcp/server.js')], env: { MINE: '1' }, exposure: 'direct' } } });
    run('setup');
    assert.deepEqual(readJson(config()).mcpServers.claudezilla, { command: 'node', args: [box.server], env: { MINE: '1' }, exposure: 'direct' });
    assert.equal(strict().code, 0, strict().output);
    run('uninstall');
    assert.deepEqual(readJson(config()), { mcpServers: {} });
  });

  it('does not call an old Pi connected unless it has an MCP extension', () => {
    addPi('0.98.2');
    assert.match(run('setup'), /Pi 0\.98\.2 cannot use MCP servers without an extension[\s\S]*not fully connected: Pi/);
    assert.equal(strict().code, 1);
    write(join(box.home, '.pi/agent/settings.json'), { packages: ['npm:pi-mcp-adapter'] });
    assert.match(run('setup'), /Check with \/mcp[\s\S]*Done\./);
  });

  it('notices that MCP support is turned off', () => {
    addPi('1.12.0');
    write(join(box.home, '.pi/agent/settings.json'), { extensions: ['-builtin:mcp'] });
    assert.match(run('setup'), /turned off in Pi/);
  });

  it('reports a registration that points to a deleted clone', () => {
    addPi('1.12.0');
    run('setup');
    write(config(), { mcpServers: { claudezilla: { command: 'node', args: ['/gone/mcp/server.js'] } } });
    const result = strict('--target', 'pi');
    assert.equal(result.code, 1);
    assert.match(result.output, /not for this helper: \/gone\/mcp\/server\.js/);
  });
});

describe('Mercury', () => {
  // The subcommands that tell the two programs apart, from their documentation.
  const AGENT_STUB = `
    import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const args = process.argv.slice(2);
    if (args[1] === '--help') { console.log('Commands:\\n  list\\n  add <id> [args...]\\n  remove <id>\\n  allow <id> <tools...>'); process.exit(0); }
    appendFileSync(join(process.env.STUB_HOME, 'mercury-calls.log'), JSON.stringify(args) + '\\n');
    const file = join(process.env.STUB_HOME, '.mercury/mercury.yaml');
    mkdirSync(join(process.env.STUB_HOME, '.mercury'), { recursive: true });
    if (args[1] === 'add') writeFileSync(file, 'mcp:\\n  servers:\\n    claudezilla:\\n      args: ' + JSON.stringify(args.slice(args.indexOf('--') + 1)) + '\\n');
    if (args[1] === 'remove') writeFileSync(file, 'mcp:\\n  servers: {}\\n');
  `;
  const CLI_STUB = `
    import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const args = process.argv.slice(2);
    if (args[1] === '--help') { console.log('Commands:\\n  add [options] [name]\\n  import [options] <name> <json>\\n  remove [options] <name>'); process.exit(0); }
    appendFileSync(join(process.env.STUB_HOME, 'mercury-calls.log'), JSON.stringify(args) + '\\n');
    const dir = process.env.STUB_PLATFORM === 'win32' ? join(process.env.LOCALAPPDATA, 'Quicksilver') : join(process.env.STUB_HOME, '.quicksilver');
    const file = join(dir, '.mercury.json');
    mkdirSync(dir, { recursive: true });
    const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    config.mcpServers ??= {};
    const [, action, , scope, name, json] = args;
    if (scope !== 'user') process.exit(9);
    if (action === 'remove') delete config.mcpServers[name];
    if (action === 'import') {
      if (process.env.STUB_FAIL_ADD) { console.error('stub: add failed'); process.exit(1); }
      config.mcpServers[name] = JSON.parse(json);
    }
    writeFileSync(file, JSON.stringify(config));
  `;
  const yaml = () => join(box.home, '.mercury/mercury.yaml');
  const json = () => join(onWindows ? join(box.env.LOCALAPPDATA, 'Quicksilver') : join(box.home, '.quicksilver'), '.mercury.json');

  it('adds a new server to Mercury Agent with its command', () => {
    box.addProgram('mercury', AGENT_STUB);
    run('setup');
    const [add] = box.calls('mercury');
    assert.deepEqual(add.slice(0, 4), ['mcp', 'add', 'claudezilla', '--stdio']);
    assert.ok(add.includes('--yes'));
    assert.equal(add.at(-1), box.server);
    run('setup');
    assert.equal(box.calls('mercury').length, 1);
    assert.equal(strict().code, 0, strict().output);
    run('uninstall');
    assert.deepEqual(box.calls('mercury').at(-1), ['mcp', 'remove', 'claudezilla']);
  });

  it('does not touch an existing Mercury Agent entry, which its command cannot show in full', () => {
    box.addProgram('mercury', AGENT_STUB);
    const clone = makeClone(box);
    const text = `mcp:\n  servers:\n    claudezilla:\n      args: [${join(clone, 'mcp/server.js')}]\n      timeoutMs: 9\n`;
    write(yaml(), text);
    write(box.manifest, { name: 'claudezilla', path: join(clone, 'host/run.sh') });
    const output = run('setup');
    assert.equal(readFileSync(yaml(), 'utf8'), text);
    assert.match(output, /older claudezilla entry[\s\S]*Add the settings printed above for Mercury/);
    assert.match(output, /old clone is still used by .*mercury\.yaml/);
    assert.equal(strict().code, 1);
  });

  it('prints the block for Mercury Agent when its command is missing', () => {
    mkdirSync(join(box.home, '.mercury'));
    assert.ok(run('setup').includes(`args: ${JSON.stringify([box.server])}`));
    assert.ok(!existsSync(yaml()));
  });

  it('updates Mercury CLI through its command and keeps the user\'s settings', () => {
    box.addProgram('mercury', CLI_STUB);
    const clone = makeClone(box);
    write(json(), { theme: 'x', mcpServers: { claudezilla: { command: 'node', args: [join(clone, 'mcp/server.js'), '--tools', 'lazy'], env: { MINE: '1' } } } });
    run('setup');
    assert.deepEqual(box.calls('mercury').map((call) => call[1]), ['remove', 'import']);
    assert.deepEqual(readJson(json()), { theme: 'x', mcpServers: { claudezilla: { command: 'node', args: [box.server, '--tools', 'lazy'], env: { MINE: '1' } } } });
    assert.equal(strict().code, 0, strict().output);
    run('uninstall');
    assert.deepEqual(readJson(json()), { theme: 'x', mcpServers: {} });
  });

  it('puts the Mercury CLI entry back when adding the new one fails', () => {
    box.addProgram('mercury', CLI_STUB);
    const entry = { command: 'node', args: ['/gone/mcp/server.js'], env: { MINE: '1' } };
    write(json(), { mcpServers: { claudezilla: entry } });
    const result = box.run(['setup'], { extraEnv: { STUB_FAIL_ADD: '1' } });
    assert.match(result.output, /not fully connected: Mercury/);
    assert.deepEqual(readJson(json()).mcpServers.claudezilla, entry);
  });
});

describe('Hermes', () => {
  it('is printed, and status only accepts the current helper path', () => {
    const file = join(box.home, '.hermes/config.yaml');
    write(file, 'mcp_servers:\n  claudezilla:\n    args: ["/gone/mcp/server.js"]\n');
    assert.match(run('setup'), /older claudezilla entry/);
    assert.match(strict().output, /not for this helper: \/gone\/mcp\/server\.js/);
    assert.equal(strict().code, 1);
    write(file, `mcp_servers:\n  claudezilla:\n    args: ${JSON.stringify([box.server])}\n`);
    assert.equal(strict().code, 0, strict().output);
    rmSync(file);
    assert.equal(strict().code, 0);
    assert.equal(strict('--target', 'hermes').code, 1);
  });
});
