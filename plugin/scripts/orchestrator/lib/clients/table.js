// =============================================================
// clients/table.js: what each client is, as plain data: its names, company, program, sign-in, models and settings folders.
// Every list of clients outside this folder is read from here, so a new client is one entry here and one in ./index.js. The
// agents a user adds in queue.config.json come after them (ownClients).
//
// The hooks load this file with lib/queueConfig.js on every tool call, so it loads nothing by itself and never an adapter;
// `models` is a function for that reason. What a client does is code and stays in its adapter.
// Tested in lib/__tests__/clientTable.test.ts (each reader knows a made-up client; the entries match the registry).
// =============================================================
'use strict';

/**
 * By client id, in the order lists show them:
 *   name, fullName   as it is shown; fullName where the program has a longer name
 *   company          who gets the code that is sent to it
 *   program          { bin, folder }: its command, and where its installer puts it on Windows (an environment variable, then
 *                    folders). A client without it is not looked for and has no settings under `clients` (Claude Code)
 *   start            how a session of it that leads the queue is started
 *   signIn           command: signs it in. args: its own command that says if it is signed in. keys: the variables that sign it
 *                    in without. exit: exit code 1 is its no, whatever it prints, and a variable alone does not sign it in.
 *                    timeout: ms, when it needs longer than others
 *   signInWith       in place of signIn, for a client with no command that says if it is signed in: the command that signs it in
 *   install          the command that installs it, for one that needs no setup by Ravenseat
 *   models           () => the model names it is known to take; left out: any name can be typed
 *   settingsPaths    the files and folders it reads settings and rules from, as entries of protectedPaths (a name, "folder/" or
 *                    "**" + "/folder/"; no other glob). onFloor: they are protected whatever a project's list says. Claude Code's
 *                    own, and .agents/, which several tools share, are named by the lists themselves (lib/mergeGuard.js)
 *   providerModels   it runs models of many companies, named "provider/model", so "anthropic/claude-x" can be meant for it
 *   reviewOrder      its place when Ravenseat picks who reads the external review; left out: after those that have one
 *   reviewWhere      where the code goes in such a review, for the board; reviewAccess: what the run can reach, for the terminal
 *   reviewerNote     what one of its reviewers can read, in plain words; left out: the adapter's reviewNote is shown
 *   own              the user added it in queue.config.json (./acp/own.js); never set here
 */
const SHIPPED = Object.freeze({
  claude: {
    name: 'Claude',
    fullName: 'Claude Code',
    company: 'Anthropic',
    signIn: { command: 'claude auth login', args: ['auth', 'status'], keys: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] },
    models: () => require('./claude/dispatch.js').AGENT_MODELS,
    reviewOrder: 3,
    reviewWhere: 'The code stays with the provider of your session when Claude leads the queue, and is sent to Anthropic when another client does.',
  },
  codex: {
    name: 'Codex',
    company: 'OpenAI',
    program: { bin: 'codex', folder: ['APPDATA', 'npm'] },
    start: 'start Codex with ravenseat open-codex',
    signIn: { command: 'codex login', args: ['login', 'status'], keys: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
    settingsPaths: ['.codex/'],
    reviewOrder: 1,
    reviewWhere: 'The code is sent to OpenAI. Its read-only sandbox can also read other files on this machine, .env files and privatePaths too. Where that sandbox does not start, Codex runs without it and is told to change nothing.',
    reviewAccess: 'its read-only sandbox can also read other files on this machine, .env files and privatePaths too (where that sandbox does not start, it runs without it and is told to change nothing)',
    reviewerNote: 'A Codex reviewer can read more than this project. It can also open other files on this machine, such as .env files with passwords and keys, and files you have marked as private. What it reads is sent to OpenAI.',
  },
  antigravity: {
    name: 'Antigravity',
    company: 'Google',
    program: { bin: 'agy', folder: ['LOCALAPPDATA', 'agy', 'bin'] },
    start: 'start agy in the project',
    // agy 1.6.4 took about 6 seconds to answer, so it gets longer.
    signIn: { command: 'agy login', args: ['login', '--status'], keys: ['GEMINI_API_KEY', 'AGY_ADC_AUTH'], exit: true, timeout: 15_000 },
    models: () => require('./antigravity/facts.js').MODELS.filter((m) => m !== 'inherit'),
    // AG-SEC-1: it loads GEMINI.md (any folder) by itself and reads hooks, plugins and settings from .gemini/, so a track that
    // changed them could steer or unhook the guard.
    settingsPaths: ['GEMINI.md', '.gemini/', '**/.gemini/'],
    onFloor: true,
    reviewOrder: 2,
    reviewWhere: 'The code is sent to Google. It runs with full access to this machine, .env files and privatePaths too, and is told to change nothing.',
    reviewAccess: 'runs with full access and is told to change nothing',
  },
  opencode: {
    name: 'OpenCode',
    company: 'the provider of the model you choose',
    program: { bin: 'opencode', folder: ['APPDATA', 'npm'] },
    install: 'npm install -g @opencode/cli',
    signInWith: 'opencode auth login',
    settingsPaths: ['opencode.json', 'opencode.jsonc', '.opencode/'],
    providerModels: true,
    reviewWhere: 'The code is sent to the provider of the model you choose. It has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing.',
    reviewAccess: 'has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing',
    reviewerNote: 'When OpenCode reviews, it is told to change nothing, but nothing stops it. It can also open other files on this machine, such as .env files with passwords and keys, and files you have marked as private. What it reads is sent to the provider of the model you choose.',
  },
  grok: {
    name: 'Grok',
    fullName: 'Grok Build',
    company: 'xAI',
    program: { bin: 'grok', folder: ['USERPROFILE', '.grok', 'bin'] },
    install: 'npm install -g @xai-official/grok',
    signInWith: 'grok login',
    settingsPaths: ['.grok/'],
    reviewWhere: 'The code is sent to xAI. It has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing.',
    reviewAccess: 'has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing',
    reviewerNote: 'When Grok reviews, it is told to change nothing, but nothing stops it. It can also open other files on this machine, such as .env files with passwords and keys, and files you have marked as private. What it reads is sent to xAI.',
  },
});

let readConfig = null; // lib/queueConfig.js config(), which that file hands over once it is loaded: it needs SHIPPED before that
let reading = false;

/**
 * The agents the project's own config adds (./acp/own.js), by id. None while that config is being read, since reading it can
 * load a file that asks for them, and none when it cannot be read: the clients above work without it.
 */
function ownClients() {
  if (reading) return {};
  reading = true;
  try {
    if (!readConfig) require('../queueConfig.js');
    return readConfig ? require('./acp/own.js').ownOf(readConfig()).clients : {};
  } catch {
    return {}; // error-ignored: a config that cannot be read is said where it is read, and adds no client
  } finally {
    reading = false;
  }
}

const find = (id) => (Object.hasOwn(SHIPPED, id) ? SHIPPED[id] : typeof id === 'string' && Object.hasOwn(ownClients(), id) ? ownClients()[id] : undefined);

/**
 * Every client by id: SHIPPED, then the user's own. Read it when it is needed and keep no list made from it, since the board's
 * server outlives a change of the config. Code that runs while its file loads, or for the defaults of the config, uses SHIPPED.
 * One of SHIPPED is answered without the config, so the hooks do not pay for it.
 */
const CLIENTS = new Proxy(
  {},
  {
    get: (_, id) => find(id),
    has: (_, id) => find(id) !== undefined,
    ownKeys: () => [...Object.keys(SHIPPED), ...Object.keys(ownClients())],
    getOwnPropertyDescriptor: (_, id) => {
      const value = find(id);
      return value && { value, enumerable: true, configurable: true, writable: false };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  },
);

module.exports = { CLIENTS, SHIPPED, ownClients, useConfig: (read) => void (readConfig = read) };
