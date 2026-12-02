// Read-only access to the shared catalog store for Pshelf.
//
// Pshelf is a read-mostly *consumer* of the mailroom store. It never writes —
// all writes go through mailroom's manual-edit API (single-writer rule). Here
// we read the SQLite `catalog_games` view (one row per logical game, per the
// Catalog Games Model memo) from the read-only /data mount using Node's
// built-in `node:sqlite` (no native deps, present in Node 22+).
//
// If `catalog_games` isn't present yet (pre-migration store) we fall back to
// the legacy per-purchase `catalog_views` view so the UI keeps working during
// rollout.
//
// The data mount path is configurable via CATALOG_DB_PATH (default /data).
// If the DB is not present (e.g. local dev) the store returns an empty list so
// the UI still renders a friendly empty state.

import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { normalizePlayState, parseNumber } from "../catalog.js";
const require = createRequire(import.meta.url);

const DEFAULT_DB_CANDIDATES = ["catalog.db", "mailroom.db", "mailroom.db-wal"];

/**
 * Resolve the absolute path to a catalog SQLite file, preferring a configured
 * DB path and otherwise scanning the data mount for known file names.
 * @returns {string|null}
 */
function resolveDbPath() {
  const dataDir = process.env.CATALOG_DB_PATH ?? "/data";
  if (dataDir.endsWith(".db") && existsSync(dataDir)) return dataDir;

  for (const candidate of DEFAULT_DB_CANDIDATES) {
    const p = path.join(dataDir, candidate);
    // Skip WAL files; the main db file is what we open read-only.
    if (candidate.endsWith(".db") && existsSync(p)) return p;
  }
  return null;
}

/**
 * Map a raw catalog row (unknown DB schema) onto the Pshelf UI contract.
 * Handles both the game-centric `catalog_games` view and the legacy
 * per-purchase `catalog_views` view. Tolerant of missing columns so it
 * degrades gracefully across schema changes.
 * @param {Record<string, any>} row
 * @returns {Object}
 */
export function mapRow(row) {
  const editions = parseEditions(row.editions);
  return {
    id: row.game_id ?? row.owned_game_id ?? row.id ?? null,
    title: row.title ?? row.name ?? "Untitled",
    // Platforms/formats/ownership are distinct lists on `catalog_games`
    // (`platforms` comma list) but single scalars on legacy `catalog_views`.
    // Normalize both to arrays for the UI.
    platforms: parseList(row.platforms ?? row.platform ?? ""),
    formats: parseList(row.formats ?? row.format ?? ""),
    ownership_classes: parseList(
      row.ownership_classes ?? row.ownership_class ?? "",
    ),
    num_editions: row.num_editions ?? 1,
    // "purchased" on catalog_games = any edition was bought (not just PS+
    // claimed). Legacy rows derive it from ownership_class.
    purchased:
      row.purchased === 1 || row.purchased === true
        ? true
        : row.ownership_class === "purchased",
    retailer: row.retailer ?? null,
    // Covers are cached by mailroom at sync time and served as static files
    // from the shared /data mount (cover_local = '/covers/<id>.jpg',
    // memos/covers-caching-design). Games without a cached cover get the
    // placeholder. No live IGDB dependency.
    cover: row.cover_local ?? null,
    rating: row.rating ?? null,
    // Release date for the UI: mailroom's catalog_games/catalog_views expose NO
    // `year`/`date` column — the only release signal is `release_ts` (IGDB
    // first_release_date as epoch SECONDS, day granularity). Ship it as a
    // sortable number; the UI formats it for display. (Reading `row.year`
    // alone was why "Sort by Release Year" silently did nothing: the column
    // never existed.)
    release_ts: parseNumber(row.release_ts),
    // IGDB/HowLongToBeat time-to-beat, integer SECONDS (null when IGDB has no
    // data). Sorting uses `time_to_beat_normally` (IGDB "normally" = Main +
    // Extra); the card also shows the full hastily/normally/completely
    // breakdown. Exposed by mailroom's catalog_games/catalog_views views.
    time_to_beat_hastily: parseNumber(row.time_to_beat_hastily),
    time_to_beat_normally: parseNumber(row.time_to_beat_normally),
    time_to_beat_completely: parseNumber(row.time_to_beat_completely),
    genres: parseList(row.genres ?? row.genre ?? ""),
    // PSVR2 flag from catalog_games/catalog_views is_psvr2 (IGDB platform
    // 390). A category flag, not a platform — PSVR2 games run on PS5, so the
    // platform list stays PS5.
    psvr2: row.is_psvr2 === 1 || row.is_psvr2 === true,
    // The editions JSON array (one element per owned purchase/edition) on
    // catalog_games. Legacy rows have none.
    editions,
    // Highest owned_games row id among this game's editions. SQLite assigns
    // these monotonically, so it is a stable "when was this added to the
    // catalog" ordering — the only recency signal catalog_games exposes for
    // rows with no acquisition date (PS+ claims, psn_api entitlements). The UI
    // uses it for the "Recently Added" sort so a freshly-claimed title can't
    // sink below 1,000 older cards (see sortGames).
    latest_edition_id: maxEditionId(editions),
    price: row.price ?? null,
    earliest_acquisition: row.earliest_acquisition ?? null,
    provenance: parseList(row.provenance ?? ""),
    igdb_id: row.igdb_id ?? null,
    // Canonical IGDB page URL for the expanded card's "more info" link
    // (memos/igdb-page-link). IGDB pages are *slug*-based, so the id alone
    // can't form one; the read model surfaces igdb_url/igdb_slug. Null when the
    // game is unmatched (UI hides the link).
    igdb_url: igdbPageUrl(row),
    // Canonical (post-grouping) normalized title. Not shown, but it is the
    // stable identity pshelf sends back when editing a game's play state (the
    // fallback key for a game with no igdb_id yet).
    normalized_title: row.normalized_title ?? null,
    // User-set play state ('played' | 'unplayed' | 'completed'), edited via
    // mailroom's manual API and read back from the catalog_games view.
    // normalizePlayState tolerates a missing column (pre-migration store).
    play_state: normalizePlayState(row.play_state),
    // Pre-order support. `is_preorder` is materialized by mailroom at catalog
    // rebuild time (bought before release); `preorder_release_ts` is the
    // STORE's expected release date, kept separate from IGDB's `release_ts`
    // because they legitimately disagree — e.g. the GTA VI receipt says
    // 2026-11-18 while the game ships Thursday 2026-11-19. IGDB is
    // authoritative for display and ordering; the store value is only a
    // fallback for titles IGDB has no release date for (see preorderReleaseTs).
    // `is_preorder` is materialized by mailroom at rebuild time, so pshelf
    // never trusts it alone: "still unreleased" is derived from the dates at
    // render time (see isUnreleasedPreorder), or a stale flag could pin a
    // released game to the top of the list forever. Both columns are absent on
    // a pre-pre-order store and degrade to "not a pre-order".
    is_preorder: row.is_preorder === 1 || row.is_preorder === true,
    preorder_release_ts: parseNumber(row.preorder_release_ts),
  };
}

/** Trimmed string or null (so "" / whitespace counts as absent). */
function strOrNull(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Build the canonical IGDB page URL from a slug. */
function igdbUrlFromSlug(slug) {
  return slug ? `https://www.igdb.com/games/${slug}` : null;
}

/** Parse the raw IGDB payload column, tolerating a missing/malformed value. */
function parseIgdbPayload(value) {
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Canonical IGDB page URL for a mapped row, or null when the game is unmatched.
 *
 * IGDB URLs are slug-based (`https://www.igdb.com/games/<slug>`) — a numeric id
 * is not a URL — so the read model exposes `igdb_url`/`igdb_slug` (see
 * mailroom's catalog_games view). For a store that predates those columns we
 * fall back to the raw `igdb_payload` already on the row (which has always
 * carried `url`/`slug`), so the link works before the mailroom change deploys.
 * @param {Record<string, any>} row
 * @returns {string|null}
 */
function igdbPageUrl(row) {
  const direct =
    strOrNull(row.igdb_url) ?? igdbUrlFromSlug(strOrNull(row.igdb_slug));
  if (direct) return direct;

  const payload = parseIgdbPayload(row.igdb_payload);
  if (!payload) return null;
  return strOrNull(payload.url) ?? igdbUrlFromSlug(strOrNull(payload.slug));
}

function parseList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    return value
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean);
  }
  return [];
}

/** Parse the editions JSON column (array already / JSON string / missing). */
function parseEditions(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Highest owned_games id among a game's editions (null when none/unparseable).
 * SQLite assigns these monotonically, making it an insertion-order proxy for
 * "recently added" — see mapRow's `latest_edition_id`.
 * @param {Array<Object>} editions
 * @returns {number|null}
 */
function maxEditionId(editions) {
  let max = null;
  for (const edition of editions) {
    const id = parseNumber(edition?.id);
    if (id != null && (max == null || id > max)) max = id;
  }
  return max;
}

/**
 * Deduplicate a list of mapped games so each *logical* game renders once.
 *
 * The shared mailroom `catalog_games` view is (by design) one row per logical
 * game, but its backing join can occasionally emit two rows for the same game
 * (a display artifact — e.g. Rayman Legends appearing twice though it's a
 * single entry, igdb 1968). Pshelf renders one card per row, so those phantom
 * duplicates would show up as two identical cards. Collapse them here by the
 * game's logical identity, keeping the first (richest) row.
 *
 * Identity precedence: the catalog `game_id` when present (most specific),
 * else the IGDB id, else the title. Legacy rows carry `owned_game_id`, which
 * maps to `id` too, so they dedupe the same way.
 * @param {Array<Object>} games
 * @returns {Array<Object>}
 */
export function dedupeGames(games) {
  const seen = new Set();
  const out = [];
  for (const g of games) {
    const key =
      g.id ?? (g.igdb_id ? `igdb:${g.igdb_id}` : null) ?? `title:${g.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(g);
  }
  return out;
}

/** True if a view/table of the given name exists in the DB. */
function hasRelation(db, name) {
  const row = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE (type='view' OR type='table') AND name=?",
    )
    .get(name);
  return !!row;
}

/**
 * In-process cache for the mapped catalog.
 *
 * The catalog is read-mostly and changes only when mailroom syncs to the
 * shared /data mount, so the full-table scan + mapping (the root cause of the
 * slow homepage — see memo "Pshelf slow to load") need not run on every page
 * load. We cache the mapped result in memory and refresh it only when the DB
 * file's size or mtime changes, which is the moment mailroom actually wrote a
 * new catalog. This keeps a hot catalog for long stretches (DB rarely updates)
 * while guaranteeing the UI never serves stale data past a sync.
 */
let catalogCache = null;

/**
 * Load all games from catalog_games (read-only), falling back to the legacy
 * catalog_views view when the game-centric view isn't present yet. Returns []
 * if the DB is unavailable. Results are cached in memory and re-read only
 * when the DB file's size/mtime changes.
 * @returns {Array<Object>}
 */
export function loadCatalog() {
  const dbPath = resolveDbPath();
  if (!dbPath) {
    // No DB present (e.g. local dev) — drop any stale cache and render empty.
    catalogCache = null;
    return [];
  }

  // Cheap stat on every call; only the *scan* is cached.
  const stat = statIfExists(dbPath);
  const statKey = stat ? `${stat.size}:${stat.mtime}` : null;

  // Fast path: DB unchanged since last load, serve the cached catalog.
  if (catalogCache && catalogCache.statKey === statKey) {
    return catalogCache.games;
  }

  try {
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const relation = hasRelation(db, "catalog_games")
      ? "catalog_games"
      : "catalog_views";
    const rows = db.prepare(`SELECT * FROM ${relation}`).all();
    db.close();
    // Collapse phantom duplicates the catalog view may emit for one logical
    // game (see dedupeGames), then give every row a unique, stable key.
    // Svelte 5's keyed {#each} throws on duplicate keys (each_key_duplicate)
    // and many rows have no usable id, so the key is index-suffixed.
    const games = dedupeGames(rows.map(mapRow)).map((g, i) => ({
      ...g,
      key: `${g.id ?? g.title}__${i}`,
    }));
    catalogCache = { games, statKey };
    return games;
  } catch (err) {
    console.error(
      `[pshelf] failed to read catalog from ${dbPath}:`,
      err.message,
    );
    return [];
  }
}

/** stat a path to {size, mtimeMs} or null when missing/unreadable. */
function statIfExists(p) {
  if (!p || !existsSync(p)) return null;
  try {
    const s = statSync(p);
    return { size: s.size, mtime: s.mtime.toISOString() };
  } catch {
    return null;
  }
}

/**
 * Describe where Pshelf is currently reading its catalog from — for
 * diagnosing "the UI shows stale rows" issues (e.g. Pshelf pointing at a
 * different DB copy than mailroom writes, or an un-checkpointed WAL).
 * Returns the configured path, the resolved DB file (plus its size/mtime) and
 * whether a -wal file is present, plus what's in the data dir.
 * @returns {Object}
 */
export function catalogSourceInfo() {
  const dataDir = process.env.CATALOG_DB_PATH ?? "/data";
  const dbPath = resolveDbPath();
  return {
    configured: process.env.CATALOG_DB_PATH ?? null,
    dataDir,
    resolvedDb: dbPath,
    dbFile: statIfExists(dbPath),
    walFile: statIfExists(dbPath ? `${dbPath}-wal` : null),
    // What's actually on the mount, so we can see if the DB Pshelf finds is
    // the same one mailroom updates.
    dataDirContents: readdirSafe(dataDir),
  };
}

/** readdir that returns [] on error (dir missing/unreadable). */
function readdirSafe(dir) {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/**
 * Look up a single game (with its full `editions`) by id from the cached
 * catalog. Used by the lazy-load editions endpoint; returns the cached mapped
 * row or null. See loadCatalog — the result is cached, so this is cheap.
 * @param {number|string|null|undefined} id
 * @returns {Object|null}
 */
export function getGameById(id) {
  if (id == null) return null;
  const games = loadCatalog();
  const key = String(id);
  return games.find((g) => g.id != null && String(g.id) === key) ?? null;
}
