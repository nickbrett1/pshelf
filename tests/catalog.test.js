import { describe, it, expect } from "vitest";
import {
  filterGames,
  formatAcquisitionDate,
  keepIfCancelPsPlus,
  normalizePlatform,
  normalizePlayState,
  playStateLabel,
  parseAcquisitionDate,
  parseNumber,
  sortGames,
  formatReleaseDate,
  formatTimeToBeat,
  isUnreleasedPreorder,
  preorderReleaseTs,
} from "../src/lib/catalog.js";

const games = [
  {
    title: "Bloodborne",
    platforms: ["PS4"],
    purchased: true,
    genres: ["Action RPG"],
    retailer: "PSN",
  },
  {
    title: "Returnal",
    platforms: ["PS5"],
    purchased: false,
    genres: ["Roguelike", "Shooter"],
    retailer: "PSN",
  },
  {
    title: "Horizon Zero Dawn",
    platforms: ["PS4"],
    purchased: true,
    genres: ["Action RPG"],
    retailer: "PSN",
  },
];

describe("filterGames", () => {
  it("returns all games for an empty query", () => {
    expect(filterGames(games, "")).toHaveLength(3);
    expect(filterGames(games, "   ")).toHaveLength(3);
  });

  it("matches title case-insensitively", () => {
    expect(filterGames(games, "bloodborne").map((g) => g.title)).toEqual([
      "Bloodborne",
    ]);
    expect(filterGames(games, "RETURNAL").map((g) => g.title)).toEqual([
      "Returnal",
    ]);
  });

  it("matches genres and any platform in the aggregated list", () => {
    expect(filterGames(games, "roguelike").map((g) => g.title)).toEqual([
      "Returnal",
    ]);
    expect(filterGames(games, "ps5").map((g) => g.title)).toEqual(["Returnal"]);
  });

  it("matches a multi-platform game by any of its platforms", () => {
    const multi = [
      {
        title: "Alien Isolation",
        platforms: ["PS4", "PS5"],
        purchased: true,
        genres: [],
        retailer: null,
      },
    ];
    expect(filterGames(multi, "ps5").map((g) => g.title)).toEqual([
      "Alien Isolation",
    ]);
  });

  it("returns empty when nothing matches", () => {
    expect(filterGames(games, "zelda")).toHaveLength(0);
  });
});

describe("keepIfCancelPsPlus", () => {
  it("splits kept (purchased) vs lost (PS+) games, one card each", () => {
    const split = keepIfCancelPsPlus(games);
    expect(split.owned).toBe(2);
    expect(split.psplus).toBe(1);
    expect(split.ownedByTitle.map((g) => g.title)).toEqual([
      "Bloodborne",
      "Horizon Zero Dawn",
    ]);
  });

  it("counts a game as kept when any edition was purchased", () => {
    const mixed = [
      {
        title: "Slay the Spire",
        platforms: ["PS5"],
        purchased: true,
        genres: [],
        retailer: null,
      },
      {
        title: "Arcade Paradise",
        platforms: ["PS5"],
        purchased: false,
        genres: [],
        retailer: null,
      },
    ];
    const split = keepIfCancelPsPlus(mixed);
    expect(split.owned).toBe(1);
    expect(split.psplus).toBe(1);
  });
});

describe("normalizePlatform", () => {
  it("merges the common spellings of each console", () => {
    expect(normalizePlatform("ps4")).toBe("PS4");
    expect(normalizePlatform("playstation 4")).toBe("PS4");
    expect(normalizePlatform("PS4")).toBe("PS4");
    expect(normalizePlatform("playstation4")).toBe("PS4");
    expect(normalizePlatform("ps5")).toBe("PS5");
    expect(normalizePlatform("playstation 5")).toBe("PS5");
    expect(normalizePlatform("playstation 3")).toBe("PS3");
  });

  it("handles handhelds and generic platform", () => {
    expect(normalizePlatform("ps vita")).toBe("PS Vita");
    expect(normalizePlatform("vita")).toBe("PS Vita");
    expect(normalizePlatform("psp")).toBe("PSP");
    expect(normalizePlatform("playstation")).toBe("PlayStation");
  });

  it("passes through unknown and null values", () => {
    expect(normalizePlatform("Switch")).toBe("Switch");
    expect(normalizePlatform(null)).toBeNull();
    expect(normalizePlatform(undefined)).toBeUndefined();
    expect(normalizePlatform("")).toBe("");
  });
});

describe("parseAcquisitionDate", () => {
  it("parses ISO dates to a TZ-independent sortable number", () => {
    expect(parseAcquisitionDate("2024-11-27")).toBe(20241127);
    expect(parseAcquisitionDate("2026-07-26")).toBe(20260726);
    expect(parseAcquisitionDate("2024-11-27 09:30:00")).toBe(20241127);
  });

  it("parses human-readable US month dates (mailroom format)", () => {
    const nov = parseAcquisitionDate("Nov 27, 2024");
    const jul = parseAcquisitionDate("July 26, 2026");
    expect(nov).not.toBeNull();
    expect(jul).not.toBeNull();
    // July 2026 is after Nov 2024 regardless of string alphabetics.
    expect(jul).toBeGreaterThan(nov);
  });

  it("uses ONE comparable scale across ISO, numeric and written formats", () => {
    // PSN sync stores ISO; manual/retail entries are US numeric or written.
    // These must fold to the same YYYYMMDD so ISO-dated games (e.g. a
    // 2026-05-05 PS+ claim) don't sort below much older purchases.
    expect(parseAcquisitionDate("2026-05-05")).toBe(
      parseAcquisitionDate("05/05/2026"),
    );
    expect(parseAcquisitionDate("2026-05-05")).toBe(
      parseAcquisitionDate("May 5, 2026"),
    );
    // A May 2026 claim is newer than a 2021 purchase in ANY source format.
    expect(parseAcquisitionDate("2026-05-05")).toBeGreaterThan(
      parseAcquisitionDate("05/08/2021"),
    );
  });

  it("returns null for empty, null and garbage values", () => {
    expect(parseAcquisitionDate(null)).toBeNull();
    expect(parseAcquisitionDate(undefined)).toBeNull();
    expect(parseAcquisitionDate("")).toBeNull();
    expect(parseAcquisitionDate("  ")).toBeNull();
    expect(parseAcquisitionDate("not a date")).toBeNull();
  });
});

describe("formatAcquisitionDate", () => {
  it("formats ISO dates as Month D, YYYY", () => {
    expect(formatAcquisitionDate("2024-11-27")).toBe("November 27, 2024");
    expect(formatAcquisitionDate("2024-11-27 09:30:00")).toBe(
      "November 27, 2024",
    );
    expect(formatAcquisitionDate("2026-07-26")).toBe("July 26, 2026");
  });

  it("formats written-out dates, dropping the day of the week", () => {
    expect(formatAcquisitionDate("Wednesday, November 27, 2024")).toBe(
      "November 27, 2024",
    );
    expect(formatAcquisitionDate("Nov 27, 2024")).toBe("November 27, 2024");
    expect(formatAcquisitionDate("July 26, 2026")).toBe("July 26, 2026");
  });

  it("formats MM/DD/YYYY dates", () => {
    expect(formatAcquisitionDate("11/27/2024")).toBe("November 27, 2024");
  });

  it("returns null for empty and unparseable values", () => {
    expect(formatAcquisitionDate(null)).toBeNull();
    expect(formatAcquisitionDate(undefined)).toBeNull();
    expect(formatAcquisitionDate("")).toBeNull();
    expect(formatAcquisitionDate("not a date")).toBeNull();
  });
});

describe("sortGames", () => {
  const titles = (games) => games.map((g) => g.title);
  const g = (title, extra = {}) => ({ title, ...extra });

  it("sorts by title A→Z", () => {
    const input = [g("Returnal"), g("Bloodborne"), g("Astro Bot")];
    expect(titles(sortGames(input, "title"))).toEqual([
      "Astro Bot",
      "Bloodborne",
      "Returnal",
    ]);
  });

  it("sorts by rating, highest first, missing rating last", () => {
    const input = [
      g("High", { rating: 92 }),
      g("None"),
      g("Mid", { rating: 80 }),
    ];
    expect(titles(sortGames(input, "rating"))).toEqual(["High", "Mid", "None"]);
  });

  it("sorts by recently added (edition-id insertion order), unknown last", () => {
    // Mirrors the December 2026 PS+ claims: no purchase_date at all, but the
    // newest owned_games ids. The default sort must surface them, not bury
    // them under every dated game.
    const input = [
      g("Old Dated", { purchase_date: 20150101, latest_edition_id: 10 }),
      g("Amnesia: The Bunker", {
        purchase_date: null,
        latest_edition_id: 2519,
      }),
      g("Legacy", { purchase_date: null }),
      g("DRAGON BALL XENOVERSE 2", {
        purchase_date: null,
        latest_edition_id: 2517,
      }),
      g("THPS 3 + 4", { purchase_date: null, latest_edition_id: 2518 }),
    ];
    expect(titles(sortGames(input, "added_desc"))).toEqual([
      "Amnesia: The Bunker",
      "THPS 3 + 4",
      "DRAGON BALL XENOVERSE 2",
      "Old Dated",
      "Legacy",
    ]);
  });

  it("does not mutate the input array", () => {
    const input = [
      g("B", { release_ts: 978307200 }),
      g("A", { release_ts: 915148800 }),
    ];
    const snapshot = [...input];
    sortGames(input, "released_asc");
    expect(input).toEqual(snapshot);
  });

  describe("release date", () => {
    const input = [
      g("Old", { release_ts: 915148800 }), // 1999-01-01
      g("Unknown"),
      g("New", { release_ts: 1704067200 }), // 2024-01-01
      g("Mid", { release_ts: 1427155200 }), // 2015-03-24
    ];

    it("newest first, unknown last", () => {
      expect(titles(sortGames(input, "released_desc"))).toEqual([
        "New",
        "Mid",
        "Old",
        "Unknown",
      ]);
    });

    it("oldest first, unknown last", () => {
      expect(titles(sortGames(input, "released_asc"))).toEqual([
        "Old",
        "Mid",
        "New",
        "Unknown",
      ]);
    });

    it("orders by exact date, not just year (day granularity)", () => {
      const sameYear = [
        g("Dec", { release_ts: 1451520000 }), // 2015-12-31
        g("Mar", { release_ts: 1427155200 }), // 2015-03-24
      ];
      expect(titles(sortGames(sameYear, "released_desc"))).toEqual([
        "Dec",
        "Mar",
      ]);
      expect(titles(sortGames(sameYear, "released_asc"))).toEqual([
        "Mar",
        "Dec",
      ]);
    });

    it("treats an empty-string release_ts as unknown (sorts last)", () => {
      const withEmpty = [
        g("Blank", { release_ts: "" }),
        g("Real", { release_ts: 1262304000 }), // 2010-01-01
      ];
      expect(titles(sortGames(withEmpty, "released_desc"))).toEqual([
        "Real",
        "Blank",
      ]);
    });
  });

  describe("price", () => {
    const input = [
      g("Mid", { price: 19.99 }),
      g("Unknown"),
      g("Free", { price: 0 }),
      g("Pricey", { price: 69.99 }),
    ];

    it("cheapest first, unknown last, free beats undefined", () => {
      expect(titles(sortGames(input, "price_asc"))).toEqual([
        "Free",
        "Mid",
        "Pricey",
        "Unknown",
      ]);
    });

    it("most expensive first, unknown last", () => {
      expect(titles(sortGames(input, "price_desc"))).toEqual([
        "Pricey",
        "Mid",
        "Free",
        "Unknown",
      ]);
    });

    it("coerces numeric strings (SQLite may hand back text)", () => {
      const withString = [g("Str", { price: "5.00" }), g("Num", { price: 10 })];
      expect(titles(sortGames(withString, "price_asc"))).toEqual([
        "Str",
        "Num",
      ]);
    });
  });

  describe("time to beat (IGDB normally / Main + Extra)", () => {
    const input = [
      g("Long", { time_to_beat_normally: 3600 * 60 }), // 60h
      g("Unknown"),
      g("Short", { time_to_beat_normally: 3600 * 8 }), // 8h
      g("Mid", { time_to_beat_normally: 3600 * 25 }), // 25h
    ];

    it("shortest first, unknown last", () => {
      expect(titles(sortGames(input, "time_asc"))).toEqual([
        "Short",
        "Mid",
        "Long",
        "Unknown",
      ]);
    });

    it("longest first, unknown last", () => {
      expect(titles(sortGames(input, "time_desc"))).toEqual([
        "Long",
        "Mid",
        "Short",
        "Unknown",
      ]);
    });

    it("keys off `normally`, ignoring the other estimates", () => {
      const onlyHastily = [
        g("NoNormally", { time_to_beat_hastily: 3600 }),
        g("HasNormally", { time_to_beat_normally: 3600 * 30 }),
      ];
      expect(titles(sortGames(onlyHastily, "time_asc"))).toEqual([
        "HasNormally",
        "NoNormally",
      ]);
    });

    it("coerces numeric strings (SQLite may hand back text)", () => {
      const withString = [
        g("Str", { time_to_beat_normally: "18000" }),
        g("Num", { time_to_beat_normally: 9000 }),
      ];
      expect(titles(sortGames(withString, "time_asc"))).toEqual(["Num", "Str"]);
    });
  });

  it("preserves incoming order for an unknown dimension", () => {
    const input = [g("B"), g("A")];
    expect(titles(sortGames(input, "nonsense"))).toEqual(["B", "A"]);
  });

  describe("unreleased pre-orders (default 'purchased' sort)", () => {
    // 2026-11-18T00:00:00Z — GTA VI's release date, as epoch seconds.
    const GTA6_RELEASE = 1794960000;
    const NOW_BEFORE = Date.UTC(2026, 10, 16, 12, 0, 0);
    const NOW_AFTER = Date.UTC(2026, 10, 20, 12, 0, 0);
    const bought = (title, purchase_date, extra = {}) =>
      g(title, { purchased: true, purchase_date, ...extra });

    const input = [
      bought("Old", Date.UTC(2015, 0, 1)),
      bought("Recent", Date.UTC(2026, 9, 1)),
      bought("GTA VI", Date.UTC(2026, 10, 15), {
        is_preorder: true,
        preorder_release_ts: GTA6_RELEASE,
        release_ts: GTA6_RELEASE,
      }),
    ];

    it("pins an unreleased pre-order to the top, above newer purchases", () => {
      expect(titles(sortGames(input, "purchased", NOW_BEFORE))).toEqual([
        "GTA VI",
        "Recent",
        "Old",
      ]);
    });

    it("drops it back into purchase-date order once released", () => {
      // Same row, clock moved past the release date: the purchase date is
      // unchanged (it is never rewritten), only the ordering changes.
      expect(titles(sortGames(input, "purchased", NOW_AFTER))).toEqual([
        "GTA VI",
        "Recent",
        "Old",
      ]);
      // ...and the pin is gone: with an older purchase date it now sinks.
      const older = [
        bought("GTA VI", Date.UTC(2025, 0, 1), {
          is_preorder: true,
          preorder_release_ts: GTA6_RELEASE,
        }),
        bought("Recent", Date.UTC(2026, 9, 1)),
      ];
      expect(titles(sortGames(older, "purchased", NOW_AFTER))).toEqual([
        "Recent",
        "GTA VI",
      ]);
      expect(titles(sortGames(older, "purchased", NOW_BEFORE))).toEqual([
        "GTA VI",
        "Recent",
      ]);
    });

    it("orders several pre-orders newest-order-first, then nearest release", () => {
      const multi = [
        bought("Late", Date.UTC(2026, 10, 1), {
          is_preorder: true,
          preorder_release_ts: GTA6_RELEASE + 90 * 86400,
        }),
        bought("Latest", Date.UTC(2026, 10, 15), {
          is_preorder: true,
          preorder_release_ts: GTA6_RELEASE,
        }),
        bought("Mid", Date.UTC(2026, 10, 10), {
          is_preorder: true,
          preorder_release_ts: GTA6_RELEASE + 7 * 86400,
        }),
        bought("Released", Date.UTC(2026, 9, 1)),
      ];
      expect(titles(sortGames(multi, "purchased", NOW_BEFORE))).toEqual([
        "Latest",
        "Mid",
        "Late",
        "Released",
      ]);
    });

    it("falls back to IGDB's release date when the store date is missing", () => {
      const onlyIgdb = [
        bought("Future", Date.UTC(2026, 10, 15), {
          is_preorder: true,
          release_ts: GTA6_RELEASE,
        }),
        bought("Recent", Date.UTC(2026, 9, 1)),
      ];
      expect(titles(sortGames(onlyIgdb, "purchased", NOW_BEFORE))).toEqual([
        "Future",
        "Recent",
      ]);
    });

    it("never pins a PS+ claimed title, even with a future release date", () => {
      const claimed = [
        g("Upcoming", {
          purchased: false,
          purchase_date: null,
          preorder_release_ts: GTA6_RELEASE,
          release_ts: GTA6_RELEASE,
        }),
        bought("Recent", Date.UTC(2026, 9, 1)),
      ];
      expect(titles(sortGames(claimed, "purchased", NOW_BEFORE))).toEqual([
        "Recent",
        "Upcoming",
      ]);
    });

    it("respects an explicit is_preorder = 0 (bought on release day)", () => {
      const sameDay = [
        bought("BoughtOnReleaseDay", Date.UTC(2026, 10, 17), {
          is_preorder: 0,
          release_ts: GTA6_RELEASE,
        }),
        bought("Recent", Date.UTC(2026, 9, 1)),
      ];
      expect(titles(sortGames(sameDay, "purchased", NOW_BEFORE))).toEqual([
        "BoughtOnReleaseDay",
        "Recent",
      ]);
    });

    it("still pins when mailroom's flag is 0 only because it has no purchase date", () => {
      // GTA VI's real shape on 2026-11-16: ingested from the PSN entitlement
      // pull with acquisition_date NULL, so mailroom's materialized
      // is_preorder could only default to 0. A 0 that means "couldn't tell"
      // must not veto the date-derived pin, or the pre-order is buried again.
      const noPurchaseDate = [
        g("Grand Theft Auto VI", {
          purchased: true,
          purchase_date: null,
          is_preorder: 0,
          release_ts: GTA6_RELEASE,
        }),
        bought("Recent", Date.UTC(2026, 9, 1)),
      ];
      expect(
        titles(sortGames(noPurchaseDate, "purchased", NOW_BEFORE)),
      ).toEqual(["Grand Theft Auto VI", "Recent"]);
    });

    it("treats a title releasing today as released (day-granular dates)", () => {
      const today = [
        bought("Today", Date.UTC(2026, 0, 1), {
          is_preorder: true,
          preorder_release_ts: Date.UTC(2026, 10, 16) / 1000,
        }),
        bought("Recent", Date.UTC(2026, 9, 1)),
      ];
      // NOW_BEFORE is midday on 2026-11-16; the release timestamp is midnight,
      // so it has already released and must sort by purchase date (oldest → last).
      expect(titles(sortGames(today, "purchased", NOW_BEFORE))).toEqual([
        "Recent",
        "Today",
      ]);
    });
  });

  describe("price stored as a currency string (mailroom's real format)", () => {
    const input = [
      g("Mid", { price: "$19.99" }),
      g("Unknown"),
      g("Free", { price: "$0.00" }),
      g("Pricey", { price: "$69.99" }),
    ];

    it("sorts '$'-prefixed prices, not treating them as unknown", () => {
      expect(titles(sortGames(input, "price_asc"))).toEqual([
        "Free",
        "Mid",
        "Pricey",
        "Unknown",
      ]);
      expect(titles(sortGames(input, "price_desc"))).toEqual([
        "Pricey",
        "Mid",
        "Free",
        "Unknown",
      ]);
    });
  });
});

describe("parseNumber", () => {
  it("parses plain numbers and numeric strings", () => {
    expect(parseNumber(19.99)).toBe(19.99);
    expect(parseNumber("19.99")).toBe(19.99);
    expect(parseNumber(0)).toBe(0);
  });

  it("strips currency symbols and thousands separators", () => {
    expect(parseNumber("$19.99")).toBe(19.99);
    expect(parseNumber("$1,234.56")).toBe(1234.56);
    expect(parseNumber("$0.00")).toBe(0);
  });

  it("returns null for absent or non-numeric values", () => {
    expect(parseNumber(null)).toBeNull();
    expect(parseNumber(undefined)).toBeNull();
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("   ")).toBeNull();
    expect(parseNumber("free")).toBeNull();
  });
});

describe("formatReleaseDate", () => {
  it("formats epoch SECONDS as a long-form date", () => {
    expect(formatReleaseDate(1427155200)).toBe("March 24, 2015");
    expect(formatReleaseDate(1619740800)).toBe("April 30, 2021");
  });

  it("reads the date in UTC (no local-timezone off-by-one)", () => {
    // 2020-01-01T00:00:00Z — local date parts west of UTC would give 2019-12-31.
    expect(formatReleaseDate(1577836800)).toBe("January 1, 2020");
  });

  it("returns null for missing/zero/garbage values", () => {
    expect(formatReleaseDate(null)).toBeNull();
    expect(formatReleaseDate(undefined)).toBeNull();
    expect(formatReleaseDate("")).toBeNull();
    expect(formatReleaseDate(0)).toBeNull();
    expect(formatReleaseDate("not a date")).toBeNull();
  });
});

describe("formatTimeToBeat", () => {
  it("formats seconds into hours and minutes", () => {
    expect(formatTimeToBeat(3600 * 12 + 60 * 30)).toBe("12h 30m");
    expect(formatTimeToBeat(3600 * 25)).toBe("25h");
  });

  it("formats sub-hour durations as minutes", () => {
    expect(formatTimeToBeat(60 * 45)).toBe("45m");
  });

  it("accepts numeric strings (SQLite may hand back text)", () => {
    expect(formatTimeToBeat("7200")).toBe("2h");
  });

  it("returns null for missing/zero/garbage values", () => {
    expect(formatTimeToBeat(null)).toBeNull();
    expect(formatTimeToBeat(undefined)).toBeNull();
    expect(formatTimeToBeat("")).toBeNull();
    expect(formatTimeToBeat(0)).toBeNull();
    expect(formatTimeToBeat("not a time")).toBeNull();
  });
});

describe("normalizePlayState", () => {
  it("passes through the three canonical states", () => {
    expect(normalizePlayState("unplayed")).toBe("unplayed");
    expect(normalizePlayState("played")).toBe("played");
    expect(normalizePlayState("completed")).toBe("completed");
  });

  it("is case/whitespace tolerant", () => {
    expect(normalizePlayState("  Played ")).toBe("played");
    expect(normalizePlayState("COMPLETED")).toBe("completed");
  });

  it("defaults missing/unknown values to 'unplayed'", () => {
    // A pre-migration store has no play_state column -> undefined.
    expect(normalizePlayState(undefined)).toBe("unplayed");
    expect(normalizePlayState(null)).toBe("unplayed");
    expect(normalizePlayState("")).toBe("unplayed");
    expect(normalizePlayState("beaten")).toBe("unplayed");
    expect(normalizePlayState(42)).toBe("unplayed");
  });
});

describe("playStateLabel", () => {
  it("returns a human-readable label", () => {
    expect(playStateLabel("unplayed")).toBe("Unplayed");
    expect(playStateLabel("played")).toBe("Played");
    expect(playStateLabel("completed")).toBe("Completed");
  });

  it("labels unknown values as Unplayed", () => {
    expect(playStateLabel(null)).toBe("Unplayed");
    expect(playStateLabel("nonsense")).toBe("Unplayed");
  });
});

describe("isUnreleasedPreorder", () => {
  const GTA6 = 1794960000; // 2026-11-18T00:00:00Z
  const BEFORE = Date.UTC(2026, 10, 16, 12, 0, 0);
  const AFTER = Date.UTC(2026, 10, 18, 12, 0, 0);
  const base = { purchased: true, purchase_date: Date.UTC(2026, 10, 15) };

  it("is true for a purchased title whose release is in the future", () => {
    expect(
      isUnreleasedPreorder(
        { ...base, is_preorder: true, preorder_release_ts: GTA6 },
        BEFORE,
      ),
    ).toBe(true);
  });

  it("is false once the release date has passed", () => {
    expect(
      isUnreleasedPreorder(
        { ...base, is_preorder: true, preorder_release_ts: GTA6 },
        AFTER,
      ),
    ).toBe(false);
  });

  it("is false when the game is not purchased (PS+ claim)", () => {
    expect(
      isUnreleasedPreorder(
        { ...base, purchased: false, preorder_release_ts: GTA6 },
        BEFORE,
      ),
    ).toBe(false);
  });

  it("is false when mailroom explicitly says it is not a pre-order", () => {
    expect(
      isUnreleasedPreorder(
        { ...base, is_preorder: 0, preorder_release_ts: GTA6 },
        BEFORE,
      ),
    ).toBe(false);
  });

  it("is false when no release date is known at all", () => {
    expect(isUnreleasedPreorder({ ...base }, BEFORE)).toBe(false);
    expect(
      isUnreleasedPreorder(
        { ...base, is_preorder: true, release_ts: null },
        BEFORE,
      ),
    ).toBe(false);
  });

  it("degrades gracefully on a pre-pre-order store (columns absent)", () => {
    // No is_preorder / preorder_release_ts at all — only IGDB's release_ts.
    expect(isUnreleasedPreorder({ ...base, release_ts: GTA6 }, BEFORE)).toBe(
      true,
    );
  });
});

describe("preorderReleaseTs", () => {
  const GTA6 = 1794960000;

  it("prefers IGDB's release date over the store's hint", () => {
    // GTA VI: the receipt says 2026-11-18 (a Wednesday), the game actually
    // ships Thursday 2026-11-19, which is IGDB's date. IGDB is authoritative by
    // decision, so the store hint must not win.
    expect(
      preorderReleaseTs({ release_ts: GTA6, preorder_release_ts: 1794960000 }),
    ).toBe(GTA6);
  });

  it("falls back to the store's hint when IGDB has no release date", () => {
    expect(
      preorderReleaseTs({ preorder_release_ts: GTA6, release_ts: null }),
    ).toBe(GTA6);
  });

  it("returns null when neither is usable", () => {
    expect(preorderReleaseTs({})).toBeNull();
    expect(
      preorderReleaseTs({ preorder_release_ts: 0, release_ts: 0 }),
    ).toBeNull();
    expect(preorderReleaseTs(null)).toBeNull();
  });
});
