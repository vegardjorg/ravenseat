// =============================================================
// clients/acp/own.js: the coding agents a user adds in queue.config.json, `clients.<id>.acp`: which entries can be used, and one
// plain line for each that cannot.
//
// A good entry becomes a client like those in ../table.js: ../table.js shows it to every list of clients, and ../index.js makes
// its adapter. A broken one, or one with the id of a client Ravenseat has, is left out, so it never starts a program and never
// takes another client's place. Only the main checkout's file is read (lib/queueConfig.js), never a track's copy.
// Used by those two, lib/queueConfig.js, lib/clientPresence.js and queue-board/api/settings.mjs. Tested in acpOwnClient.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const { SHIPPED } = require('../table.js');

const KNOWN = Object.freeze(['command', 'args', 'name', 'company', 'envPass', 'fullAccessArgs', 'signInMethod', 'settingsFolders']);
const MAX_LIST = 50;
/**
 * Ids that mean something else where a client is named: `ravenseat route <kind> standard`, `xreview run <id> check`, and the files
 * AR-<n>-list.md and AR-<n>-owner.md beside the answer AR-<n>-<agent>.md of the external review.
 */
const TAKEN = Object.freeze(['standard', 'check', 'list', 'owner']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneLine = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v);
const fullPath = (p) => path.win32.isAbsolute(p) || path.posix.isAbsolute(p);

/** What is wrong with the id, or null. */
function idFault(id) {
  if (!/^[a-z0-9]{1,30}$/.test(id)) return 'the id can only have small letters a-z and digits, at most 30';
  if (Object.hasOwn(SHIPPED, id)) return `${SHIPPED[id].name} has that id already, so choose another`;
  return TAKEN.includes(id) || id in {} ? 'that word means something else here, so choose another id' : null;
}

/** What is wrong with the program, or null. No shell reads it, so a line with arguments or a .cmd file could never start. */
function commandFault(command) {
  if (!oneLine(command, 500)) return 'command must be the name of the program, such as "goose", and its arguments go in args';
  if (/\.(?:cmd|bat|ps1)$/i.test(command)) return 'command cannot be a .cmd, .bat or .ps1 file, since no shell is used: give "node" as the command, and the script file it runs as the first of args';
  if (fullPath(command)) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(command) ? null : 'command must be one program name or a full path, not a command line: its arguments go in args';
}

/** What is wrong with a list, or null. `good`: is one of its items right? */
function listFault(key, value, good, what) {
  if (value === undefined) return null;
  return Array.isArray(value) && value.length <= MAX_LIST && value.every((x) => typeof x === 'string' && good(x)) ? null : `${key} must be a list of ${what}`;
}

/** A settings file or folder as protectedPaths compares it, or null when it does not name one inside the project. */
function folderOf(value) {
  const p = value.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  const inside = oneLine(p, 200) && !fullPath(p) && !/[*?:"<>|]/.test(p) && p.split('/').every((x) => x && x !== '.' && x !== '..');
  return inside ? p : null;
}

/** What is wrong with an entry, or null. */
function faultIn(id, spec) {
  if (!isObject(spec)) return 'it must be an object with a command';
  const extra = Object.keys(spec).find((k) => !KNOWN.includes(k) && !/^[_$]/.test(k));
  if (extra !== undefined) return `it has the unknown key ${JSON.stringify(extra.slice(0, 40))} (known: ${KNOWN.join(', ')})`;
  const { isAlwaysStripped } = require('../../outsideEnv.js');
  const text = ['name', 'company', 'signInMethod'].find((k) => spec[k] !== undefined && !oneLine(spec[k], 80));
  const arg = (x) => oneLine(x, 2000); // the board's form has one on each line
  return (
    idFault(id) ??
    commandFault(spec.command) ??
    listFault('args', spec.args, arg, 'texts, one for each argument') ??
    listFault('fullAccessArgs', spec.fullAccessArgs, arg, 'texts, one for each argument') ??
    listFault('envPass', spec.envPass, (x) => /^[A-Za-z_][A-Za-z0-9_]{0,120}$/.test(x) && !isAlwaysStripped(x), 'variable names (never their values, and none of Ravenseat\'s or git\'s own)') ??
    listFault('settingsFolders', spec.settingsFolders, (x) => folderOf(x) !== null, 'files and folders inside the project, such as ".gemini"') ??
    (text ? `${text} must be one line of text, at most 80 characters` : null)
  );
}

/** The client a good entry is, in the form of ../table.js. `acp`: what ./adapter.js needs beside it. */
function clientOf(id, spec) {
  const name = spec.name?.trim() ?? id;
  const company = spec.company?.trim() ?? `the provider that ${name} uses`;
  const settings = [...new Set((spec.settingsFolders ?? []).map(folderOf))];
  return Object.freeze({
    name,
    company,
    program: Object.freeze({ bin: spec.command }),
    own: true,
    settingsPaths: Object.freeze(settings.flatMap((p) => [p, `${p}/`])), // Ravenseat is not told which of them is a folder
    providerModels: true,
    reviewWhere: `The code is sent to ${company}. It has no sandbox: it can reach this machine, .env files and privatePaths too, and is told to change nothing.`,
    reviewAccess: SHIPPED.opencode.reviewAccess,
    reviewerNote: `When ${name} reviews, it is told to change nothing, but nothing stops it. It can also open other files on this machine, such as .env files with passwords and keys, and files you have marked as private. What it reads is sent to ${company}.`,
    acp: Object.freeze({
      id,
      args: Object.freeze([...(spec.args ?? [])]),
      builderArgs: Object.freeze([...(spec.args ?? []), ...(spec.fullAccessArgs ?? [])]),
      envPass: Object.freeze([...(spec.envPass ?? [])]),
      settings: Object.freeze(settings),
      auth: spec.signInMethod ? Object.freeze({ methodId: spec.signInMethod.trim() }) : null,
    }),
  });
}

/** One entry: { client } when it can be used, else { fault }, a line that says what is wrong. */
function check(id, spec) {
  const why = faultIn(id, spec);
  return why ? { fault: `clients.${/^[\w-]{1,40}$/.test(id) ? id : JSON.stringify(id.slice(0, 40))}.acp is left out: ${why}` } : { client: clientOf(id, spec) };
}

const NONE = Object.freeze({ clients: Object.freeze({}), faults: Object.freeze([]) });
const read = new WeakMap(); // a config object -> its answer, so the same client is the same object until the file is read again

/**
 * The agents a config adds, and what is wrong with the others.
 * @param {object} config lib/queueConfig.js config()
 * @returns {{ clients: Record<string, object>, faults: { id: string, line: string }[] }}
 */
function ownOf(config) {
  if (!isObject(config?.clients)) return NONE;
  if (read.has(config)) return read.get(config);
  const out = { clients: {}, faults: [] };
  for (const [id, c] of Object.entries(config.clients)) {
    if (!isObject(c) || c.acp == null) continue;
    const { client, fault } = check(id, c.acp);
    if (client) out.clients[id] = client;
    else out.faults.push({ id, line: fault });
  }
  read.set(config, out);
  return out;
}

/**
 * Finishes a config that has just been read: each agent's settings files are protected, also where the project has a list of its
 * own, since the user named them here; and its other settings under `clients` get the defaults a client in ../table.js has.
 * @param {object} config changed in place
 */
function complete(config) {
  const { clients } = ownOf(config);
  for (const id of Object.keys(clients)) config.clients[id] = { autoLaunch: false, launch: null, ...config.clients[id] };
  const paths = Object.values(clients).flatMap((c) => c.settingsPaths);
  if (paths.length) config.protectedPaths = [...new Set([...(Array.isArray(config.protectedPaths) ? config.protectedPaths : []), ...paths])];
}

module.exports = { check, ownOf, complete };
