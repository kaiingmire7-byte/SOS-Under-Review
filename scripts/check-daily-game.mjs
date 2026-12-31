#!/usr/bin/env node
// Check the Daily Game bank, its source links, and its call data.
// Run locally with: node scripts/check-daily-game.mjs

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GAME_FILE = path.resolve(process.argv[2] || path.join(ROOT, 'game.js'));
const MIN_GAMES = 30;
const MIN_CALLS = 60;
const REQUEST_TIMEOUT_MS = 20000;
const REQUEST_ATTEMPTS = 3;
const CONCURRENCY = 6;
// Sites often answer bots with a paywall, auth check or block page instead of a dead link.
const BLOCKED_STATUSES = new Set([401, 402, 403, 406, 429]);

function extractLiteral(source, name) {
  const marker = `const ${name} = `;
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) throw new Error(`Could not find ${name} in ${path.basename(GAME_FILE)}.`);

  const start = markerIndex + marker.length;
  const open = source[start];
  if (open !== '[' && open !== '{') throw new Error(`${name} must start with an array or object.`);
  const close = open === '[' ? ']' : '}';

  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }

    if (ch === '/' && next === '/') {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }

    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }

  throw new Error(`Could not parse ${name} in ${path.basename(GAME_FILE)}.`);
}

function loadGameData() {
  const source = fs.readFileSync(GAME_FILE, 'utf8');
  const context = Object.create(null);
  const read = (name) => vm.runInNewContext(`(${extractLiteral(source, name)})`, context, { timeout: 1000 });
  return {
    playPool: read('PLAY_POOL'),
    games: read('DAILY_GAMES'),
    sources: read('DAILY_SOURCES')
  };
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validateData({ playPool, games, sources }) {
  const errors = [];
  let callCount = 0;

  if (!Array.isArray(playPool)) errors.push('PLAY_POOL must be an array.');
  const variantIds = new Set(Array.isArray(playPool) ? playPool.map((play) => play && play.id).filter(isNonEmptyString) : []);

  if (!Array.isArray(games)) {
    errors.push('DAILY_GAMES must be an array.');
  } else {
    if (games.length < MIN_GAMES) errors.push(`Daily bank has ${games.length} games; it needs at least ${MIN_GAMES}.`);

    const gameIds = new Set();
    const callKeys = new Set();

    games.forEach((game, gameIndex) => {
      const gameId = isNonEmptyString(game && game.id) ? game.id : `game[${gameIndex}]`;

      if (!isNonEmptyString(game && game.id)) errors.push(`${gameId}: missing game id.`);
      else if (gameIds.has(game.id)) errors.push(`Duplicate game id: ${game.id}.`);
      else gameIds.add(game.id);

      if (!isValidDate(game && game.date)) errors.push(`${gameId}: date must be a real YYYY-MM-DD date.`);
      if (!isNonEmptyString(game && game.matchup)) errors.push(`${gameId}: matchup must be a non-empty string.`);

      if (!Array.isArray(game && game.calls) || game.calls.length === 0) {
        errors.push(`${gameId}: calls must be a non-empty array.`);
        return;
      }

      const callIds = new Set();

      game.calls.forEach((call, callIndex) => {
        callCount += 1;
        const callId = isNonEmptyString(call && call.id) ? call.id : `call[${callIndex}]`;
        const key = `${game && game.id}::${call && call.id}`;

        if (!isNonEmptyString(call && call.id)) errors.push(`${gameId}: call at index ${callIndex} has no id.`);
        else if (callIds.has(call.id)) errors.push(`${gameId}: duplicate call id ${call.id}.`);
        else callIds.add(call.id);

        if (!isNonEmptyString(call && call.id) || !isNonEmptyString(game && game.id)) {
          // The descriptive errors above already identify the malformed call.
        } else if (callKeys.has(key)) {
          errors.push(`Duplicate call key: ${key}.`);
        }
        if (isNonEmptyString(call && call.id) && isNonEmptyString(game && game.id)) callKeys.add(key);

        if (!variantIds.has(call && call.variant)) errors.push(`${key}: variant "${call && call.variant}" is not in PLAY_POOL.`);
        if (!isNonEmptyString(call && call.title)) errors.push(`${key}: title must be a non-empty string.`);

        if (!Array.isArray(call && call.options) || call.options.length !== 2) {
          errors.push(`${key}: options must contain exactly two choices.`);
        } else {
          if (!call.options.every(isNonEmptyString)) errors.push(`${key}: both options must be non-empty strings.`);
          if (call.options[0] === call.options[1]) errors.push(`${key}: options must be different.`);
        }

        const optionCount = Array.isArray(call && call.options) ? call.options.length : 2;
        if (!Number.isInteger(call && call.irl) || call.irl < 0 || call.irl >= optionCount) {
          errors.push(`${key}: irl must be 0 or 1.`);
        }

        if (!isNonEmptyString(call && call.why)) errors.push(`${key}: why must be a non-empty string.`);
      });
    });

    if (callCount < MIN_CALLS) errors.push(`Daily bank has ${callCount} calls; it needs at least ${MIN_CALLS}.`);

    if (!sources || typeof sources !== 'object' || Array.isArray(sources)) {
      errors.push('DAILY_SOURCES must be an object.');
    } else {
      const sourceKeys = Object.keys(sources);

      for (const key of callKeys) {
        const source = sources[key];
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
          errors.push(`${key}: missing source.`);
          continue;
        }
        if (!isNonEmptyString(source.label)) errors.push(`${key}: source label is missing.`);
        if (source.backup !== undefined) {
          const backup = source.backup;
          if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
            errors.push(`${key}: backup must be an object.`);
          } else {
            if (!isNonEmptyString(backup.label)) errors.push(`${key}: backup label is missing.`);
            if (!isNonEmptyString(backup.url)) {
              errors.push(`${key}: backup URL is missing.`);
            } else {
              try {
                const parsedBackup = new URL(backup.url);
                if (parsedBackup.protocol !== 'https:') errors.push(`${key}: backup URL must use https.`);
              } catch {
                errors.push(`${key}: backup URL is invalid.`);
              }
            }
          }
        }
        if (!isNonEmptyString(source.url)) {
          errors.push(`${key}: source URL is missing.`);
          continue;
        }
        try {
          const parsed = new URL(source.url);
          if (parsed.protocol !== 'https:') errors.push(`${key}: source URL must use https.`);
        } catch {
          errors.push(`${key}: source URL is invalid.`);
        }
      }

      for (const key of sourceKeys) {
        if (!callKeys.has(key)) errors.push(`${key}: source has no matching call.`);
      }

      if (sourceKeys.length > 0 && sourceKeys.length !== callKeys.size) {
        const missingCount = [...callKeys].filter((key) => !(key in sources)).length;
        if (missingCount > 0) errors.push(`${missingCount} call(s) have no source entry.`);
      }
    }
  }

  return { errors, callCount };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchStatus(url) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9'
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  try {
    await response.body?.cancel();
  } catch {
    // The status code is all this check needs.
  }
  return response.status;
}

async function checkUrl(url) {
  let lastError = null;

  for (let attempt = 1; attempt <= REQUEST_ATTEMPTS; attempt++) {
    try {
      const status = await fetchStatus(url);

      if (status >= 200 && status < 400) return { kind: 'ok', status };
      if (BLOCKED_STATUSES.has(status)) return { kind: 'blocked', status };
      if (status === 404 || status === 410) return { kind: 'dead', status };

      if (status >= 500) {
        lastError = { kind: 'error', status };
        if (attempt < REQUEST_ATTEMPTS) {
          await sleep(1500 * attempt);
          continue;
        }
        return { ...lastError, attempts: attempt };
      }

      return { kind: 'error', status };
    } catch (error) {
      lastError = { kind: 'error', message: error && error.message ? error.message : String(error) };
      if (attempt < REQUEST_ATTEMPTS) await sleep(1500 * attempt);
    }
  }

  return { ...lastError, attempts: REQUEST_ATTEMPTS };
}

async function mapWithLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function checkLinks(sources) {
  const urlsBySource = new Map();
  for (const [key, source] of Object.entries(sources)) {
    const urls = [source && source.url, source && source.backup && source.backup.url].filter((value) => typeof value === 'string' && value.trim().length > 0);
    for (const url of urls) {
      if (!urlsBySource.has(url)) urlsBySource.set(url, []);
      urlsBySource.get(url).push(key);
    }
  }

  const urls = [...urlsBySource.keys()].sort();
  const results = await mapWithLimit(urls, CONCURRENCY, async (url) => [url, await checkUrl(url)]);

  const errors = [];
  let blockedCount = 0;

  for (const [url, result] of results) {
    const keys = urlsBySource.get(url).join(', ');
    if (result.kind === 'ok') {
      console.log(`[OK] HTTP ${result.status} ${url}`);
    } else if (result.kind === 'blocked') {
      blockedCount += 1;
      console.warn(`[WARN] HTTP ${result.status} (blocked or paywalled; treated as live) ${url}`);
    } else if (result.kind === 'dead') {
      errors.push(`Dead link (HTTP ${result.status}) for ${keys}: ${url}`);
    } else if (result.status) {
      const attempts = result.attempts ? ` after ${result.attempts} attempts` : '';
      errors.push(`Load failed (HTTP ${result.status}${attempts}) for ${keys}: ${url}`);
    } else {
      const attempts = result.attempts ? ` after ${result.attempts} attempts` : '';
      errors.push(`Load failed (${result.message}${attempts}) for ${keys}: ${url}`);
    }
  }

  return { errors, blockedCount, urlCount: urls.length };
}

async function main() {
  let data;
  try {
    data = loadGameData();
  } catch (error) {
    console.error(`Daily Game check failed: ${error.message}`);
    process.exit(1);
  }

  const { errors: dataErrors, callCount } = validateData(data);
  if (dataErrors.length > 0) {
    console.error(`Daily Game data check failed with ${dataErrors.length} error(s):`);
    for (const error of dataErrors) console.error(`  - ${error}`);
    process.exit(1);
  }

  console.log(`Daily Game data OK: ${data.games.length} games, ${callCount} calls, ${Object.keys(data.sources).length} sources.`);

  const { errors: linkErrors, blockedCount, urlCount } = await checkLinks(data.sources);
  if (linkErrors.length > 0) {
    console.error(`Daily Game source link check failed with ${linkErrors.length} error(s):`);
    for (const error of linkErrors) console.error(`  - ${error}`);
    process.exit(1);
  }

  console.log(`Daily Game source links OK: ${urlCount} unique links checked, ${blockedCount} blocked by site protection.`);
}

main().catch((error) => {
  console.error(`Daily Game check crashed: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
