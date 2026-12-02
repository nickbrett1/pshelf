<script>
  import { assets } from "$app/paths";
  import GameCover from "$lib/GameCover.svelte";

  // Discreet build indicator (git SHA baked in at build time via the
  // `__APP_COMMIT__` define — see vite.config.js). Lets us confirm which exact
  // build a given browser tab is running — handy when debugging "I'm not seeing
  // the latest change" (stale service-worker cache vs. container not updated).
  const APP_COMMIT = __APP_COMMIT__;
  const commitShort =
    APP_COMMIT && APP_COMMIT !== "dev" ? APP_COMMIT.slice(0, 7) : "dev";
  import {
    filterGames,
    formatAcquisitionDate,
    formatReleaseDate,
    formatTimeToBeat,
    isUnreleasedPreorder,
    keepIfCancelPsPlus,
    normalizePlatform,
    normalizePlayState,
    parseNumber,
    preorderReleaseTs,
    sortGames,
  } from "$lib/catalog.js";

  let { data } = $props();

  // Search + filters
  let query = $state("");
  let debouncedQuery = $state("");
  let platformFilter = $state("all");
  let formatFilter = $state("all");
  let classFilter = $state("all");
  let genreFilter = $state("all");
  let playFilter = $state("all");
  // Default view: most recently added first. Purchase-date sorting is still
  // available, but it hides PS+ claims (they carry no acquisition date) at the
  // bottom of the list — a new claim looked missing after its notification.
  let sortBy = $state("added_desc");

  // Play state is edited in-place per card. We keep the server-provided value
  // in `data.games[].play_state` and layer optimistic overrides on top while a
  // save is in flight, so the card/filter update instantly and revert if the
  // write fails. Keyed by the card's stable `key`.
  let playOverrides = $state({});
  let playSavingKey = $state(null);
  let playError = $state(null);

  /** Effective play state for a game (override -> server value -> 'unplayed'). */
  function playStateOf(game) {
    return playOverrides[game.key] ?? normalizePlayState(game.play_state);
  }

  /** Persist a play-state change for one game via the server proxy. */
  async function setPlayState(game, state) {
    if (state === playStateOf(game)) return;
    const prev = playOverrides[game.key];
    playOverrides = { ...playOverrides, [game.key]: state };
    playSavingKey = game.key;
    playError = null;
    try {
      const res = await fetch("/api/game/play-state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          state,
          igdb_id: game.igdb_id ?? null,
          normalized_title: game.normalized_title ?? null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
    } catch (e) {
      // Revert the optimistic change and surface the error.
      const next = { ...playOverrides };
      if (prev === undefined) {
        delete next[game.key];
      } else {
        next[game.key] = prev;
      }
      playOverrides = next;
      playError = `Couldn't save “${game.title}”: ${e.message ?? e}`;
    } finally {
      playSavingKey = null;
    }
  }

  let debounceTimer;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debouncedQuery = query;
    }, 200);
  }

  // One game per card; platforms/formats/ownership are distinct lists across
  // the game's editions (Catalog Games Model).
  const platforms = $derived(
    [
      ...new Set(
        data.games
          .flatMap((g) => (g.platforms ?? []).map(normalizePlatform))
          .filter(Boolean),
      ),
    ].sort(),
  );
  const formats = $derived(
    [
      ...new Set(data.games.flatMap((g) => g.formats ?? []).filter(Boolean)),
    ].sort(),
  );
  const classes = $derived(
    [
      ...new Set(
        data.games.flatMap((g) => g.ownership_classes ?? []).filter(Boolean),
      ),
    ].sort(),
  );
  const genres = $derived(
    [...new Set(data.games.flatMap((g) => g.genres ?? []))]
      .filter(Boolean)
      .sort(),
  );

  const filtered = $derived.by(() => {
    let games = filterGames(data.games, debouncedQuery);
    if (platformFilter === "psvr2") {
      games = games.filter((g) => g.psvr2);
    } else if (platformFilter !== "all") {
      games = games.filter((g) =>
        (g.platforms ?? []).some(
          (p) => normalizePlatform(p) === platformFilter,
        ),
      );
    }
    if (formatFilter !== "all")
      games = games.filter((g) => (g.formats ?? []).includes(formatFilter));
    if (classFilter !== "all")
      games = games.filter((g) =>
        (g.ownership_classes ?? []).includes(classFilter),
      );
    if (genreFilter !== "all")
      games = games.filter((g) => (g.genres ?? []).includes(genreFilter));
    if (playFilter !== "all")
      games = games.filter((g) => playStateOf(g) === playFilter);
    return games;
  });

  // Sorting lives in $lib/catalog.js (sortGames) so the comparators are
  // unit-testable; the component just names the dimension. Unknown
  // year/price/purchase_date values sort last for every numeric dimension.
  const sorted = $derived(sortGames(filtered, sortBy));

  const split = $derived(keepIfCancelPsPlus(data.games));

  // Hero stats: physical discs and PSVR2 titles (is_psvr2 from catalog_games).
  // "Physical" counts games that have at least one physical edition.
  const physicalCount = $derived(
    data.games.filter((g) => (g.formats ?? []).includes("physical")).length,
  );
  const psvr2Count = $derived(data.games.filter((g) => g.psvr2).length);

  // Progressive rendering: render the first PAGE games server-side, then reveal
  // more as the user scrolls (IntersectionObserver sentinel). This keeps the
  // initial SSR HTML and DOM small — the covers themselves are already
  // lazy-loaded, so the big cost was 1,000+ cards in the initial payload.
  // Searching/filtering bypasses the cap and shows every match.
  const PAGE = 60;
  let visibleCount = $state(PAGE);

  const hasActiveFilter = $derived(
    debouncedQuery.trim() !== "" ||
      platformFilter !== "all" ||
      formatFilter !== "all" ||
      classFilter !== "all" ||
      genreFilter !== "all" ||
      playFilter !== "all",
  );

  const visible = $derived(
    hasActiveFilter ? sorted : sorted.slice(0, visibleCount),
  );

  // Action on the sentinel: observe it directly so there's no bind:this +
  // onMount timing race (which left the observer unset and stalled the load).
  function loadMore(node) {
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          visibleCount += PAGE;
        }
      },
      { rootMargin: "800px" },
    );
    io.observe(node);
    return { destroy: () => io.disconnect() };
  }

  // Highlight matched substrings in title/genre/platform/retailer.
  function highlight(text) {
    const q = debouncedQuery.trim();
    if (!q) return text;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(${escaped})`, "ig");
    return text.replace(re, "<mark>$1</mark>");
  }

  function formatClass(cls) {
    const labels = {
      purchased: "Purchased",
      psplus_claimed: "PS+ Claimed",
      psplus_extra: "PS+ Extra",
    };
    return labels[cls] ?? cls;
  }

  function formatLabel(fmt) {
    return fmt
      ? String(fmt).charAt(0).toUpperCase() + String(fmt).slice(1)
      : fmt;
  }

  // Expanded multi-edition detail (Catalog Games Model): toggles a game's
  // editions list on the card. Editions are no longer shipped for every game
  // (that was the largest slice of the page payload) — they're lazy-loaded on
  // expand from /api/game/[id]/editions. The panel uses {#await} on the
  // loadEditions promise, which handles the loading/resolved states natively
  // (avoids the "stuck on Loading…" bug from a non-reactivity Map read).
  // In-flight results are cached per game so re-expanding is instant.
  let expanded = $state(new Set());
  /** @type {Map<string, Promise<Array>>} */
  const editionsRequests = new Map();

  /** @returns {Promise<Array>} resolves to the game's editions (or []) */
  function loadEditions(id) {
    if (editionsRequests.has(id)) return editionsRequests.get(id);
    const p = fetch(`/api/game/${id}/editions`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => (Array.isArray(d?.editions) ? d.editions : []))
      .catch((e) => {
        // Allow a retry on next expand by dropping the failed promise.
        editionsRequests.delete(id);
        throw e;
      });
    editionsRequests.set(id, p);
    return p;
  }

  function toggleExpand(id) {
    const next = new Set(expanded);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    expanded = next;
  }

  function formatPrice(price) {
    // Prices come from mailroom as currency strings ("$19.99"), which a bare
    // Number() turns into NaN — hiding every price. parseNumber() strips the
    // currency formatting first.
    const n = parseNumber(price);
    return n == null ? null : `$${n.toFixed(2)}`;
  }

  // The three IGDB/HowLongToBeat estimates for a game, in display order, with
  // their human labels and formatted durations. Rows with no value are
  // dropped, so an empty array means "no time-to-beat data" (the card hides
  // the whole section). Explicit access (not a computed key) because the
  // security lint flags dynamic property access.
  function timeToBeatBreakdown(game) {
    return [
      { label: "Main", value: formatTimeToBeat(game.time_to_beat_hastily) },
      {
        label: "Main + Extra",
        value: formatTimeToBeat(game.time_to_beat_normally),
      },
      {
        label: "100%",
        value: formatTimeToBeat(game.time_to_beat_completely),
      },
    ].filter((row) => row.value);
  }

  function resetFilters() {
    query = "";
    debouncedQuery = "";
    platformFilter = "all";
    formatFilter = "all";
    classFilter = "all";
    genreFilter = "all";
    playFilter = "all";
    sortBy = "added_desc";
  }
</script>

<svelte:head>
  <title>Pshelf — PlayStation Catalog</title>
</svelte:head>

<main class="catalog">
  <!-- Discreet build indicator, fixed top-right. Hidden below desktop widths
       so it never clutters the mobile view. -->
  {#if commitShort}
    <span class="build" title="build {__APP_COMMIT__}">{commitShort}</span>
  {/if}
  <header class="hero">
    <div class="hero-inner">
      <div class="brand">
        <img src="{assets}/favicon.svg" alt="Pshelf" class="logo" />
        <h1>Pshelf</h1>
        <p class="tagline">PlayStation Games on the Shelf</p>
      </div>
      <div class="stats">
        <div class="stat">
          <span class="stat-num">{data.games.length}</span>
          <span class="stat-label">Games</span>
        </div>
        <div class="stat">
          <span class="stat-num">{physicalCount}</span>
          <span class="stat-label">Physical</span>
        </div>
        <div class="stat">
          <span class="stat-num">{split.psplus}</span>
          <span class="stat-label">On PS+</span>
        </div>
        <div class="stat">
          <span class="stat-num">{psvr2Count}</span>
          <span class="stat-label">PSVR2</span>
        </div>
      </div>
      <nav>
        {#await data.nav}
          <span class="nav-pending" aria-hidden="true"></span>
        {:then nav}
          {#if nav.needsMatchCount > 0}
            <a href="/fix">Fix IGDB ({nav.needsMatchCount})</a>
          {/if}
          {#if nav.psnNeedsRefresh}
            <a href="/psn">Stale PSN Token</a>
          {/if}
        {:catch}
          <!-- counts unavailable; no nav links -->
        {/await}
      </nav>
    </div>
  </header>

  {#if data.games.length === 0}
    <section class="empty">
      <h2>No catalog loaded</h2>
      <p>
        Pshelf reads <code>catalog_games</code> (one card per logical game, per
        the Catalog Games Model) from the read-only
        <code>/data</code>
        mount. The catalog DB wasn't found — check <code>CATALOG_DB_PATH</code>
        and that the
        <code>/volume1/docker/mailroom/data</code> volume is mounted.
      </p>
    </section>
  {:else}
    <section class="controls">
      <input
        type="search"
        placeholder="Search Title…"
        class="search"
        bind:value={query}
        oninput={onSearchInput}
        aria-label="Search catalog"
      />

      <div class="filters">
        <select bind:value={platformFilter} aria-label="Filter by platform">
          <option value="all">All Platforms</option>
          {#each platforms as p}
            <option value={p}>{p}</option>
          {/each}
          <option value="psvr2">PSVR2</option>
        </select>

        <select bind:value={formatFilter} aria-label="Filter by format">
          <option value="all">All Formats</option>
          {#each formats as f}
            <option value={f}>{formatLabel(f)}</option>
          {/each}
        </select>

        <select bind:value={classFilter} aria-label="Filter by ownership">
          <option value="all">All Ownership</option>
          {#each classes as c}
            <option value={c}>{formatClass(c)}</option>
          {/each}
        </select>

        <select bind:value={genreFilter} aria-label="Filter by genre">
          <option value="all">All Genres</option>
          {#each genres as g}
            <option value={g}>{g}</option>
          {/each}
        </select>

        <select bind:value={playFilter} aria-label="Filter by play state">
          <option value="all">All Play States</option>
          <option value="unplayed">Unplayed</option>
          <option value="played">Played</option>
          <option value="completed">Completed</option>
        </select>

        <select bind:value={sortBy} aria-label="Sort">
          <option value="price_asc">Price: Cheapest</option>
          <option value="price_desc">Price: Most Expensive</option>
          <option value="purchased">Purchase Date: Newest</option>
          <option value="rating">Rating: Highest</option>
          <option value="added_desc">Recently Added</option>
          <option value="released_desc">Release Date: Newest</option>
          <option value="released_asc">Release Date: Oldest</option>
          <option value="time_desc">Time to Beat: Longest</option>
          <option value="time_asc">Time to Beat: Shortest</option>
          <option value="title">Title: A→Z</option>
        </select>

        <button class="reset" onclick={resetFilters}>Reset</button>
      </div>

      <p class="count">{sorted.length} of {data.games.length} games</p>
      {#if playError}
        <p class="play-error" role="alert">{playError}</p>
      {/if}
    </section>

    <section class="grid">
      {#each visible as game (game.key)}
        <div class="card-wrap">
          <button
            type="button"
            class="card"
            class:expanded={expanded.has(game.id)}
            onclick={() => toggleExpand(game.id)}
          >
            <GameCover {game} />
            <div class="card-body">
              <h3 class="title">
                {@html highlight(game.title)}
                {#if isUnreleasedPreorder(game)}
                  <span class="badge preorder">Pre-order</span>
                {/if}
                {#if game.psvr2}
                  <span class="badge psvr2">PSVR2</span>
                {/if}
              </h3>
              <div class="meta">
                <span class="platform">
                  {(game.platforms ?? [])
                    .map(normalizePlatform)
                    .filter(Boolean)
                    .join(" / ")}
                </span>
                {#if (game.formats ?? []).length}
                  <span class="format">
                    {(game.formats ?? []).map(formatLabel).join(" / ")}
                  </span>
                {/if}
                {#if (game.num_editions ?? 1) > 1}
                  <span class="editions">{game.num_editions} editions</span>
                {/if}
              </div>
              {#if !game.purchased}
                <span class="badge lost">On PS+</span>
              {/if}
              {#if game.genres.length}
                <p class="genres">{@html highlight(game.genres.join(", "))}</p>
              {/if}
              {#if game.retailer}
                <p class="retailer">via {game.retailer}</p>
              {/if}
              {#if formatTimeToBeat(game.time_to_beat_normally)}
                <p class="ttb">
                  ~{formatTimeToBeat(game.time_to_beat_normally)} to beat
                </p>
              {/if}
              {#if game.rating}
                <p class="rating">★ {game.rating.toFixed(1)}</p>
              {/if}
              {#if isUnreleasedPreorder(game) && formatReleaseDate(preorderReleaseTs(game))}
                <!-- Pre-orders show their expected release date collapsed, not
                     buried behind the expand toggle: the date is the whole
                     point of the card while you're waiting for it. -->
                <p class="released preorder-release">
                  Releases {formatReleaseDate(preorderReleaseTs(game))}
                </p>
              {:else if expanded.has(game.id) && formatReleaseDate(game.release_ts)}
                <p class="released">
                  Released {formatReleaseDate(game.release_ts)}
                </p>
              {/if}
              {#if expanded.has(game.id) && timeToBeatBreakdown(game).length}
                <div class="ttb-breakdown">
                  {#each timeToBeatBreakdown(game) as row (row.label)}
                    <span>{row.label} ~{row.value}</span>
                  {/each}
                </div>
              {/if}
            </div>
            {#if expanded.has(game.id) && (game.num_editions ?? 1) > 0}
              <div class="editions-panel">
                <h4>Editions</h4>
                {#await loadEditions(game.id)}
                  <p class="editions-muted">Loading…</p>
                {:then edRowList}
                  {#if edRowList.length}
                    {#each edRowList as edRow (edRow.id ?? edRow.title ?? edRow)}
                      <div class="edition">
                        <span class="ed-title">{edRow.title ?? game.title}</span
                        >
                        <span class="ed-meta">
                          {#if edRow.platform}
                            {normalizePlatform(edRow.platform)}
                          {/if}
                          {#if edRow.format}{formatLabel(edRow.format)}{/if}
                        </span>
                        <span
                          class="ed-class"
                          class:owned={edRow.ownership_class === "purchased"}
                        >
                          {formatClass(edRow.ownership_class)}
                        </span>
                        {#if formatPrice(edRow.price)}
                          <span class="ed-price"
                            >{formatPrice(edRow.price)}</span
                          >
                        {/if}
                        <span class="ed-date">
                          {formatAcquisitionDate(edRow.acquisition_date) ??
                            "Unknown"}
                        </span>
                      </div>
                    {/each}
                  {:else}
                    <p class="editions-muted">No editions</p>
                  {/if}
                {:catch err}
                  <p class="editions-error">
                    {err.message ?? "Failed to load"}
                  </p>
                {/await}
              </div>
            {/if}
          </button>
          <select
            class="play-state"
            class:played={playStateOf(game) === "played"}
            class:completed={playStateOf(game) === "completed"}
            value={playStateOf(game)}
            onchange={(e) => setPlayState(game, e.currentTarget.value)}
            disabled={playSavingKey === game.key}
            aria-label={`Play state for ${game.title}`}
            title="Play state"
          >
            <option value="unplayed">Unplayed</option>
            <option value="played">Played</option>
            <option value="completed">Completed</option>
          </select>
          <!-- "More info" link, revealed on an expanded card. It must sit
               OUTSIDE the card <button>: an <a> is interactive content and
               nesting it in a button is invalid (same reason the play-state
               select lives out here). The URL is IGDB's canonical game page,
               built server-side from the slug. -->
          {#if expanded.has(game.id) && game.igdb_url}
            <a
              class="igdb-link"
              href={game.igdb_url}
              target="_blank"
              rel="noopener noreferrer"
              title={game.igdb_id != null
                ? `IGDB #${game.igdb_id}`
                : "View on IGDB"}
              aria-label={`More about ${game.title} on IGDB (opens in a new tab)`}
            >
              More info on IGDB ↗
            </a>
          {/if}
        </div>
      {/each}
    </section>

    {#if !hasActiveFilter && visible.length < sorted.length}
      <div class="load-more" use:loadMore>…</div>
    {/if}
  {/if}
</main>

<style>
  :global(body) {
    margin: 0;
    background: #0f1117;
    color: #e6e8ee;
    font-family:
      system-ui,
      -apple-system,
      "Segoe UI",
      Roboto,
      sans-serif;
  }
  :global(mark) {
    background: #e94560;
    color: #fff;
    border-radius: 2px;
    padding: 0 2px;
  }

  .catalog {
    max-width: 1200px;
    margin: 0 auto;
    padding: 24px 20px 64px;
  }

  /* Discreet build indicator (git SHA), fixed to the top-right corner of the
     window. Hidden on narrow/mobile screens where it would overlap content. */
  .build {
    position: fixed;
    top: 10px;
    right: 12px;
    z-index: 60;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 10px;
    letter-spacing: 0.04em;
    color: #4a5268;
    background: rgba(15, 17, 23, 0.65);
    padding: 2px 7px;
    border-radius: 6px;
    border: 1px solid #232838;
    user-select: all;
  }
  @media (max-width: 1099px) {
    .build {
      display: none;
    }
  }

  .hero {
    background: linear-gradient(135deg, #1a1a2e, #0f3460);
    border-radius: 16px;
    padding: 28px 32px;
    margin-bottom: 24px;
  }
  .hero-inner {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 20px;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .logo {
    width: 48px;
    height: 48px;
  }
  .brand h1 {
    margin: 0;
    font-size: 2rem;
  }
  .tagline {
    margin: 0;
    color: #b7c0d0;
  }
  .stats {
    display: flex;
    gap: 24px;
  }
  .stat {
    display: flex;
    flex-direction: column;
    align-items: center;
  }
  .stat-num {
    font-size: 1.8rem;
    font-weight: 700;
  }
  .stat-label {
    color: #b7c0d0;
    font-size: 0.85rem;
  }
  nav {
    display: flex;
    gap: 14px;
    align-items: center;
  }
  nav a {
    color: #e94560;
    text-decoration: none;
    font-weight: 600;
    white-space: nowrap;
  }
  nav a:hover {
    text-decoration: underline;
  }
  /* Reserve nav height while the streamed link counts are loading so the
     header doesn't shift once they arrive. */
  .nav-pending {
    display: inline-block;
    min-width: 20px;
    min-height: 18px;
  }

  .empty {
    text-align: center;
    padding: 60px 20px;
    color: #b7c0d0;
  }
  .empty code {
    background: #1f2330;
    padding: 2px 6px;
    border-radius: 4px;
  }

  .controls {
    position: sticky;
    top: 0;
    z-index: 20;
    margin-bottom: 20px;
    padding: 10px 0;
    background: #0f1117;
    border-bottom: 1px solid #1c2130;
  }
  .search {
    width: 100%;
    padding: 12px 16px;
    font-size: 1rem;
    border-radius: 10px;
    border: 1px solid #2a2f3d;
    background: #161a24;
    color: inherit;
    margin-bottom: 12px;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }
  .filters select {
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid #2a2f3d;
    background: #161a24;
    color: inherit;
  }
  .reset {
    padding: 8px 14px;
    border-radius: 8px;
    border: 1px solid #e94560;
    background: transparent;
    color: #e94560;
    cursor: pointer;
  }
  .reset:hover {
    background: #e94560;
    color: #fff;
  }
  .count {
    color: #b7c0d0;
    font-size: 0.9rem;
    margin-top: 10px;
  }
  .play-error {
    margin: 8px 0 0;
    color: #ff8a8a;
    font-size: 0.85rem;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
    gap: 18px;
  }
  .load-more {
    text-align: center;
    padding: 24px 0;
    color: #4a5268;
  }
  /* Wrapper so the play-state editor and the IGDB link can sit OUTSIDE the card
     <button> (interactive content nested in a button is invalid and
     unreliably clickable). Column flow: card on top, the link stacked beneath;
     the play-state editor is absolutely positioned over the cover's top-right
     corner. */
  .card-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
  }
  .card {
    background: #161a24;
    border: 1px solid #232838;
    border-radius: 12px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      transform 0.15s ease;
    text-align: left;
    font: inherit;
    padding: 0;
    color: inherit;
    width: 100%;
  }
  .card:hover {
    border-color: #2f3650;
  }
  .card.expanded {
    border-color: #e94560;
  }
  /* Per-game play-state editor (Played / Unplayed / Completed). A sibling of
     the card button, floated over the cover's top-right corner. Colour-coded:
     grey = unplayed (default), amber = played, green = completed. */
  .play-state {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 5;
    max-width: calc(100% - 16px);
    padding: 3px 6px;
    border-radius: 20px;
    border: 1px solid #2f3650;
    background: rgba(15, 17, 23, 0.88);
    color: #aab3c8;
    font: inherit;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    cursor: pointer;
  }
  .play-state:hover {
    border-color: #3d4460;
  }
  .play-state.played {
    color: #ffd166;
    border-color: #6b5a2a;
  }
  .play-state.completed {
    color: #7ce8b0;
    border-color: #2f6b4d;
  }
  .play-state:disabled {
    opacity: 0.6;
    cursor: progress;
  }
  .card-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
  }
  .title {
    margin: 0;
    font-size: 1rem;
    line-height: 1.25;
  }
  /* PSVR2 badge on the card title — the game is a PSVR2 title (is_psvr2 from
     catalog_games). Distinct cyan/blue so it's easy to spot at a glance. */
  .title .badge.psvr2 {
    display: inline-block;
    margin-left: 6px;
    vertical-align: middle;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    padding: 2px 7px;
    border-radius: 20px;
    background: #0e4b5e;
    color: #7ee0ff;
    border: 1px solid #1f7a96;
    white-space: nowrap;
  }
  /* Pre-order badge — a paid pre-order whose release date is still ahead.
     Amber so it reads as "not out yet" rather than as a warning. */
  .title .badge.preorder {
    display: inline-block;
    margin-left: 6px;
    vertical-align: middle;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    padding: 2px 7px;
    border-radius: 20px;
    background: #5c4310;
    color: #ffd479;
    border: 1px solid #8a6a1d;
    white-space: nowrap;
  }
  /* Expected release date on a pre-order card (shown without expanding). */
  .released.preorder-release {
    color: #ffd479;
    font-weight: 600;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .meta span {
    font-size: 0.72rem;
    padding: 2px 8px;
    border-radius: 20px;
    background: #222838;
  }
  .genres {
    margin: 0;
    color: #9aa3b5;
    font-size: 0.8rem;
  }
  .retailer {
    margin: 0;
    color: #6b7488;
    font-size: 0.75rem;
  }
  /* Release date, revealed on expand (game-level IGDB metadata). */
  .released {
    margin: 0;
    color: #6b7488;
    font-size: 0.75rem;
  }
  .rating {
    margin: 0;
    margin-top: auto;
    color: #ffd166;
    font-size: 0.85rem;
    font-weight: 600;
  }

  /* Time-to-beat (IGDB/HowLongToBeat): the `normally` (Main + Extra) estimate
     on the card, with the full Main / Main + Extra / 100% breakdown on expand.
     "~" marks the community-average nature of the values. */
  .ttb {
    margin: 0;
    color: #8fb3c9;
    font-size: 0.78rem;
    font-weight: 600;
  }
  .ttb-breakdown {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 2px;
  }
  .ttb-breakdown span {
    font-size: 0.72rem;
    padding: 2px 8px;
    border-radius: 20px;
    background: #1c2836;
    color: #9fc3dc;
  }

  /* "On PS+" indicator — only shown when the game would be LOST if PS+ is
     cancelled (not purchased). Owned games need no badge; they're the norm. */
  .badge.lost {
    align-self: flex-start;
    font-size: 0.72rem;
    padding: 2px 8px;
    border-radius: 20px;
    background: #3a3142;
    color: #cbb8e0;
  }

  /* Multi-edition badge in the card meta. */
  .meta .editions {
    background: #2b2a3a;
    color: #c7cbe0;
    font-weight: 600;
  }

  /* Expanded editions detail. */
  .editions-panel {
    border-top: 1px solid #232838;
    padding: 12px;
    background: #12151d;
  }
  .editions-panel h4 {
    margin: 0 0 8px;
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #7c85a0;
  }
  .editions-muted {
    margin: 0;
    color: #6b7488;
    font-size: 0.8rem;
  }
  .editions-error {
    margin: 0;
    color: #ff8a8a;
    font-size: 0.8rem;
  }
  .edition {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    align-items: baseline;
    padding: 6px 0;
    border-bottom: 1px solid #1a1f2b;
    font-size: 0.8rem;
  }
  .edition:last-child {
    border-bottom: none;
  }
  .ed-title {
    font-weight: 600;
    color: #e6e8ee;
  }
  .ed-meta {
    color: #9aa3b5;
  }
  .ed-class {
    color: #cbb8e0;
  }
  .ed-class.owned {
    color: #7ce8b0;
  }
  .ed-price {
    color: #ffd166;
  }
  .ed-date {
    color: #6b7488;
  }

  /* "More info on IGDB" link, shown under an expanded card. Discreet and
     right-aligned so it doesn't compete with the cover art or the grid. */
  .igdb-link {
    align-self: flex-end;
    margin-top: 6px;
    font-size: 0.72rem;
    font-weight: 600;
    color: #8ea2ff;
    text-decoration: none;
  }
  .igdb-link:hover {
    color: #b3c1ff;
    text-decoration: underline;
  }

  /* Desktop: exactly 3 covers per row (requested). Phones/tablets stay at the
     base sizes above (this min-width query never matches a small screen), so
     mobile art is unchanged.

     A fixed `repeat(3, ...)` (rather than auto-fill) guarantees the grid can
     never drop to 2 columns on desktop — at 2 columns each cover gets stretched
     larger than its native resolution and loses sharpness. Three columns keeps
     each cover within the container (capped at 1760px, so ~max 540px wide).

     IMPORTANT: these overrides MUST come after the base `.catalog` / `.grid`
     rules (end of the stylesheet) — equal-specificity rules defined earlier
     would otherwise win and the covers would never grow. */
  @media (min-width: 1100px) {
    .catalog {
      max-width: 1760px;
      padding-left: 32px;
      padding-right: 32px;
    }
    .grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 32px;
    }
  }
</style>
