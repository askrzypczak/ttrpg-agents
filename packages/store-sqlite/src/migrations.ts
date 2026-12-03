import type { DatabaseSync } from "node:sqlite";

export interface Migration {
  version: number;
  sql: string;
}

export const migrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE encounters (
        id TEXT PRIMARY KEY,
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX encounters_one_active ON encounters (active) WHERE active = 1;
      CREATE TABLE monster_instances (
        id TEXT PRIMARY KEY,
        encounter_id TEXT NOT NULL REFERENCES encounters (id) ON DELETE CASCADE,
        monster_key TEXT NOT NULL,
        display_name TEXT NOT NULL,
        max_hp INTEGER NOT NULL CHECK (max_hp > 0),
        current_hp INTEGER NOT NULL,
        initiative INTEGER,
        group_id TEXT,
        created_at INTEGER NOT NULL,
        CHECK (current_hp >= 0 AND current_hp <= max_hp)
      );
      CREATE INDEX monster_instances_encounter ON monster_instances (encounter_id);
    `,
  },
  {
    version: 2,
    sql: "ALTER TABLE monster_instances ADD COLUMN armor_class INTEGER;",
  },
  {
    version: 3,
    sql: `
      CREATE TABLE token_art (
        monster_key TEXT PRIMARY KEY,
        url TEXT NOT NULL CHECK (url LIKE 'https://%'),
        mime TEXT NOT NULL CHECK (mime LIKE 'image/%'),
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0)
      );
    `,
  },
  {
    version: 4,
    sql: "ALTER TABLE monster_instances ADD COLUMN footprint INTEGER NOT NULL DEFAULT 1 CHECK (footprint >= 1);",
  },
  {
    version: 5,
    sql: "ALTER TABLE monster_instances ADD COLUMN stats_visible INTEGER NOT NULL DEFAULT 0;",
  },
  {
    version: 6,
    sql: "CREATE TABLE encounter_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL);",
  },
  {
    version: 7,
    sql: `
      CREATE TABLE token_art_image (
        sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        width INTEGER NOT NULL CHECK (width > 0),
        height INTEGER NOT NULL CHECK (height > 0),
        bytes BLOB NOT NULL
      );
      ALTER TABLE token_art ADD COLUMN sha256 TEXT REFERENCES token_art_image (sha256);
    `,
  },
  {
    // Art may be stored bytes never published: the reference (url, mime,
    // width, height) is all set, or all NULL with an image hash. SQLite cannot
    // alter a column's constraints, so the table is rebuilt; nothing refers
    // to token_art.
    version: 8,
    sql: `
      CREATE TABLE token_art_new (
        monster_key TEXT PRIMARY KEY,
        url TEXT CHECK (url LIKE 'https://%'),
        mime TEXT CHECK (mime LIKE 'image/%'),
        width INTEGER CHECK (width > 0),
        height INTEGER CHECK (height > 0),
        sha256 TEXT REFERENCES token_art_image (sha256),
        CHECK (
          (url IS NOT NULL AND mime IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL)
          OR (url IS NULL AND mime IS NULL AND width IS NULL AND height IS NULL AND sha256 IS NOT NULL)
        )
      );
      INSERT INTO token_art_new (monster_key, url, mime, width, height, sha256)
        SELECT monster_key, url, mime, width, height, sha256 FROM token_art;
      DROP TABLE token_art;
      ALTER TABLE token_art_new RENAME TO token_art;
    `,
  },
  {
    // A map item's registration: its name and how it sits on the scene grid.
    // Rows are updated in place when the same item is registered again; one
    // row is the active map.
    version: 9,
    sql: `
      CREATE TABLE map_registrations (
        item_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        position_x REAL NOT NULL,
        position_y REAL NOT NULL,
        rotation REAL NOT NULL,
        scale_x REAL NOT NULL,
        scale_y REAL NOT NULL,
        image_offset_x REAL NOT NULL,
        image_offset_y REAL NOT NULL,
        image_width REAL NOT NULL CHECK (image_width > 0),
        image_height REAL NOT NULL CHECK (image_height > 0),
        image_dpi REAL NOT NULL CHECK (image_dpi > 0),
        scene_dpi REAL NOT NULL CHECK (scene_dpi > 0),
        active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1))
      );
      CREATE UNIQUE INDEX map_registrations_one_active ON map_registrations (active) WHERE active = 1;
    `,
  },
  {
    // A map item's named rooms: each room's name, status and image-px
    // polygons (JSON), kept in the order saved. A map item's rows are replaced
    // as a whole; they survive a re-registration because that updates the
    // registration row in place.
    version: 10,
    sql: `
      CREATE TABLE map_rooms (
        map_item_id TEXT NOT NULL REFERENCES map_registrations (item_id) ON DELETE CASCADE,
        name TEXT NOT NULL CHECK (length(name) > 0),
        status TEXT NOT NULL CHECK (status IN ('confirmed', 'proposed')),
        polygons TEXT NOT NULL CHECK (json_valid(polygons)),
        position INTEGER NOT NULL,
        PRIMARY KEY (map_item_id, name)
      );
    `,
  },
  {
    // Where a new token for an instance is created, in scene units: both
    // coordinates or neither. Older rows read with none (the default row).
    version: 11,
    sql: `
      ALTER TABLE monster_instances ADD COLUMN spawn_x REAL;
      ALTER TABLE monster_instances ADD COLUMN spawn_y REAL CHECK ((spawn_x IS NULL) = (spawn_y IS NULL));
    `,
  },
  {
    // A removed instance keeps its row, marked with the change that removed it:
    // the seq of its `removed` event in the change log and the origin's source
    // and command id. NULL in every column means the instance is in the encounter.
    version: 12,
    sql: `
      ALTER TABLE monster_instances ADD COLUMN removed_seq INTEGER;
      ALTER TABLE monster_instances ADD COLUMN removed_source TEXT CHECK (removed_source IN ('mcp', 'table'));
      ALTER TABLE monster_instances ADD COLUMN removed_command_id TEXT CHECK ((removed_seq IS NULL) = (removed_source IS NULL) AND (removed_seq IS NULL) = (removed_command_id IS NULL));
    `,
  },
  {
    // The change-log seq of the encounter's last clear that cleared at least
    // one instance. The instances whose removed_seq equals it are that clear's
    // set. NULL: never cleared.
    version: 13,
    sql: "ALTER TABLE encounters ADD COLUMN cleared_seq INTEGER;",
  },
  {
    // Undo records: one row per MCP command that wrote the encounter, in
    // insert order, with its tool name and the change-log seq just before its
    // first write; per command, each instance it wrote with the instance's
    // state (MonsterInstance JSON) before the command's first write to it,
    // NULL when the command added it. A clear that clears monsters deletes
    // the encounter's records.
    version: 14,
    sql: `
      CREATE TABLE undo_commands (
        command_id TEXT PRIMARY KEY,
        encounter_id TEXT NOT NULL REFERENCES encounters (id) ON DELETE CASCADE,
        command TEXT,
        base_seq INTEGER NOT NULL
      );
      CREATE TABLE undo_instances (
        command_id TEXT NOT NULL REFERENCES undo_commands (command_id) ON DELETE CASCADE,
        instance_id TEXT NOT NULL,
        before TEXT CHECK (before IS NULL OR json_valid(before)),
        PRIMARY KEY (command_id, instance_id)
      );
    `,
  },
  {
    // The change-log seq of the `added` event of the restore that last put the
    // instance back. NULL: never restored (or restored before this migration).
    version: 15,
    sql: "ALTER TABLE monster_instances ADD COLUMN restored_seq INTEGER;",
  },
  {
    // The id of the encounter a change-log event changed. NULL: the row was
    // written before this migration, so it has no recorded encounter.
    version: 16,
    sql: "ALTER TABLE encounter_events ADD COLUMN encounter_id TEXT;",
  },
  {
    // Encounters become named and are bound to scenes. Existing encounters are
    // discarded with their instances and undo records (children first); the
    // change-log rows stay, with their seqs and no encounter, so seq never goes
    // backwards. Maps, rooms and token art are kept. SQLite cannot add a NOT
    // NULL column without a default, so a CHECK rejects NULL and the empty
    // name. Names are unique ignoring (ASCII) case.
    version: 17,
    sql: `
      DELETE FROM undo_instances;
      DELETE FROM undo_commands;
      DELETE FROM monster_instances;
      DELETE FROM encounters;
      UPDATE encounter_events SET encounter_id = NULL;
      ALTER TABLE encounters ADD COLUMN name TEXT CHECK (name IS NOT NULL AND length(name) > 0);
      CREATE UNIQUE INDEX encounters_name ON encounters (name COLLATE NOCASE);
    `,
  },
  {
    // Each encounter records the map it uses; deleting the registration sets
    // it to NULL. Nothing is copied: every encounter starts with no map. The
    // registrations' global active flag and its unique index are dropped, as
    // nothing reads them; registrations and their rooms are kept.
    version: 18,
    sql: `
      ALTER TABLE encounters ADD COLUMN map_item_id TEXT REFERENCES map_registrations (item_id) ON DELETE SET NULL;
      DROP INDEX map_registrations_one_active;
      ALTER TABLE map_registrations DROP COLUMN active;
    `,
  },
  {
    // Each encounter records the scene bound to it; the unique index lets a
    // scene bind at most one encounter (SQLite NULLs are distinct, so any
    // number stay unbound; SQLite cannot ADD COLUMN with UNIQUE). The open
    // scene is one row or none; its scene id may be bound to no encounter.
    // Nothing is copied: no encounter is bound and no scene is open. No room
    // id is stored.
    version: 19,
    sql: `
      ALTER TABLE encounters ADD COLUMN scene_id TEXT;
      CREATE UNIQUE INDEX encounters_scene ON encounters (scene_id);
      CREATE TABLE open_scene (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        scene_id TEXT NOT NULL
      );
    `,
  },
  {
    version: 20,
    sql: `
      CREATE TABLE creatures (
        key TEXT PRIMARY KEY,
        data TEXT NOT NULL CHECK (json_valid(data))
      );
    `,
  },
  {
    // Each art row records who set it: a GM pick in Owlbear (table), the
    // agent or the library import (agent), or a default. Existing art with a
    // url came from a GM pick; art without one only from the import. The
    // table is rebuilt so the column has no default and a write must name it.
    version: 21,
    sql: `
      CREATE TABLE token_art_new (
        monster_key TEXT PRIMARY KEY,
        url TEXT CHECK (url LIKE 'https://%'),
        mime TEXT CHECK (mime LIKE 'image/%'),
        width INTEGER CHECK (width > 0),
        height INTEGER CHECK (height > 0),
        sha256 TEXT REFERENCES token_art_image (sha256),
        source TEXT NOT NULL CHECK (source IN ('table', 'agent', 'default')),
        CHECK (
          (url IS NOT NULL AND mime IS NOT NULL AND width IS NOT NULL AND height IS NOT NULL)
          OR (url IS NULL AND mime IS NULL AND width IS NULL AND height IS NULL AND sha256 IS NOT NULL)
        )
      );
      INSERT INTO token_art_new (monster_key, url, mime, width, height, sha256, source)
        SELECT monster_key, url, mime, width, height, sha256,
          CASE WHEN url IS NULL THEN 'agent' ELSE 'table' END
        FROM token_art;
      DROP TABLE token_art;
      ALTER TABLE token_art_new RENAME TO token_art;
    `,
  },
  {
    // The party's size and level: one row or none; none means not set. The
    // engine checks the numbers before it writes, so the table has no range
    // checks. No change-log event.
    version: 22,
    sql: `
      CREATE TABLE party (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        size INTEGER NOT NULL,
        level INTEGER NOT NULL
      );
    `,
  },
];

export const LATEST_VERSION = Math.max(...migrations.map((m) => m.version));

export function getUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as {
    user_version: number;
  };
  return row.user_version;
}

/**
 * Applies pending migrations in order, each in its own transaction. The
 * version is re-read under a write lock so concurrent openers apply each
 * migration exactly once.
 */
export function migrate(db: DatabaseSync): void {
  // Cheap pre-check to avoid taking a write lock when nothing is pending.
  if (getUserVersion(db) >= LATEST_VERSION) return;
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const m of ordered) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (getUserVersion(db) >= m.version) {
        db.exec("ROLLBACK");
        continue;
      }
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}
