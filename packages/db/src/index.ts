import { drizzle } from "drizzle-orm/bun-sqlite";
import Database from "bun:sqlite";
import * as schema from "./schema.js";

export * from "./schema.js";
export { drizzle } from "drizzle-orm/bun-sqlite";
export { migrate } from "drizzle-orm/bun-sqlite/migrator";

const database = new Database(process.env.DB_FILE_NAME ?? "local.db");
database.run("PRAGMA foreign_keys = ON");
database.run("PRAGMA journal_mode = WAL");
database.run("PRAGMA synchronous = NORMAL");
// A cancellation can write the activity row while the agent writes logs.
// Wait for the lock instead of failing the review with SQLITE_BUSY.
database.run("PRAGMA busy_timeout = 5000");

export function ensureKnowledgeChunkFtsTable(client: Database = database): void {
    client.run(`
        CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunk_fts USING fts5(
            chunk_id UNINDEXED,
            note_id UNINDEXED,
            source_id UNINDEXED,
            title,
            heading_path,
            path,
            content,
            tokenize="unicode61 tokenchars '_-'"
        )
    `);
}

ensureKnowledgeChunkFtsTable(database);

const loadedSqliteVecClientSet = new WeakSet<Database>();
const loadedSqliteVecDimensionMap = new WeakMap<Database, number>();

export function isSqliteVecLoaded(client: Database = database): boolean {
    return loadedSqliteVecClientSet.has(client);
}

export function getLoadedSqliteVecDimension(client: Database = database): number | null {
    return loadedSqliteVecDimensionMap.get(client) ?? null;
}

export function tryLoadSqliteVec(
    client: Database = database,
    extensionPath: string | undefined = process.env.SQLITE_VEC_EXTENSION_PATH,
): boolean {
    if (loadedSqliteVecClientSet.has(client)) {
        return true;
    }

    const candidatePath = extensionPath?.trim();
    if (!candidatePath) {
        return false;
    }

    try {
        client.loadExtension(candidatePath);
        loadedSqliteVecClientSet.add(client);
        return true;
    } catch {
        return false;
    }
}

export function ensureKnowledgeChunkVecTable(client: Database, dimension: number): boolean {
    if (!loadedSqliteVecClientSet.has(client)) {
        return false;
    }
    if (!Number.isInteger(dimension) || dimension <= 0) {
        return false;
    }

    const existingDimension = loadedSqliteVecDimensionMap.get(client);
    if (existingDimension === dimension) {
        return true;
    }

    try {
        if (existingDimension && existingDimension !== dimension) {
            client.run("DROP TABLE IF EXISTS knowledge_chunk_vec");
        }
        client.run(`
            CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_chunk_vec USING vec0(
                chunk_id INTEGER PRIMARY KEY,
                source_id INTEGER PARTITION KEY,
                embedding float[${dimension}] distance_metric=cosine
            )
        `);
        loadedSqliteVecDimensionMap.set(client, dimension);
        return true;
    } catch {
        return false;
    }
}

export function syncKnowledgeChunkVecRow(
    client: Database,
    chunkId: number,
    sourceId: number,
    dimension: number,
    embedding: Uint8Array | Buffer,
): boolean {
    if (!ensureKnowledgeChunkVecTable(client, dimension)) {
        return false;
    }

    try {
        client.query("DELETE FROM knowledge_chunk_vec WHERE chunk_id = ?").run(chunkId);
        client
            .query("INSERT INTO knowledge_chunk_vec (chunk_id, source_id, embedding) VALUES (?, ?, ?)")
            .run(chunkId, sourceId, embedding);
        return true;
    } catch {
        return false;
    }
}

export function deleteKnowledgeChunkVecBySourceId(client: Database, sourceId: number): void {
    if (!loadedSqliteVecClientSet.has(client)) {
        return;
    }
    try {
        client.query("DELETE FROM knowledge_chunk_vec WHERE source_id = ?").run(sourceId);
    } catch {
        // Ignore when vec table has not been initialized yet.
    }
}

tryLoadSqliteVec(database);

const db = drizzle({
    client: database,
    schema,
    casing: "snake_case",
});

export default db;
