import Database from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { drizzle, ensureKnowledgeChunkFtsTable } from "@proval/db";
import * as schema from "@proval/db/schema";
import {
    buildDiscussionNotePath,
    buildKnowledgeGraph,
    extractDiscussionReferenceList,
    isTrivialDiscussionComment,
    renderDiscussionMarkdown,
    reprocessSourceDiscussionList,
    upsertKnowledgeDiscussion,
} from "./discussion.service.js";
import { knowledgeOpenApiSpec } from "../api/knowledge/knowledge.openapi.js";

function createTestDb() {
    const sqliteClient = new Database(":memory:");
    sqliteClient.run("PRAGMA foreign_keys = ON");
    sqliteClient.run(`
        CREATE TABLE knowledge_engine (
            id INTEGER PRIMARY KEY,
            mode TEXT NOT NULL DEFAULT 'fts',
            connection_type TEXT NOT NULL DEFAULT 'model_provider',
            model_provider_id INTEGER,
            custom_base_url TEXT,
            custom_api_key TEXT,
            embedding_model TEXT,
            embedding_dimension INTEGER,
            indexed_model TEXT,
            indexed_dimension INTEGER,
            indexed_config_hash TEXT,
            timeout_second INTEGER NOT NULL DEFAULT 30,
            batch_size INTEGER NOT NULL DEFAULT 32,
            reindex_status TEXT NOT NULL DEFAULT 'idle',
            reindex_error TEXT,
            last_reindexed_at INTEGER,
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            updated_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
        CREATE TABLE repository (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT NOT NULL
        );
        CREATE TABLE knowledge_source (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            description TEXT,
            source_type TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            is_global_default INTEGER NOT NULL DEFAULT 1,
            enabled_for_pr_review INTEGER NOT NULL DEFAULT 1,
            enabled_for_issue_open INTEGER NOT NULL DEFAULT 0,
            enabled_for_reply INTEGER NOT NULL DEFAULT 0,
            provider TEXT,
            git_provider_access_id INTEGER,
            github_installation_id INTEGER,
            external_repository_id INTEGER,
            repository_path TEXT,
            branch TEXT NOT NULL DEFAULT 'main',
            local_path TEXT,
            external_rag_url TEXT,
            external_rag_auth_type TEXT,
            external_rag_auth_header_name TEXT,
            external_rag_auth_secret TEXT,
            external_rag_timeout_second INTEGER DEFAULT 15,
            external_rag_extra_header_json TEXT,
            include_path_list TEXT NOT NULL DEFAULT '["."]',
            exclude_path_list TEXT NOT NULL DEFAULT '[]',
            extension_list TEXT NOT NULL DEFAULT '[".md"]',
            max_note_character_count INTEGER NOT NULL DEFAULT 12000,
            max_search_result_count INTEGER NOT NULL DEFAULT 8,
            sync_interval_minute INTEGER NOT NULL DEFAULT 30,
            last_synced_at INTEGER,
            last_sync_sha TEXT,
            last_sync_status TEXT NOT NULL DEFAULT 'idle',
            last_sync_error TEXT,
            note_count INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            updated_at INTEGER NOT NULL DEFAULT (unixepoch())
        );
        CREATE TABLE knowledge_note (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id INTEGER NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
            path TEXT NOT NULL,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            link_list TEXT NOT NULL DEFAULT '[]',
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
            UNIQUE(source_id, path)
        );
        CREATE TABLE knowledge_chunk (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            note_id INTEGER NOT NULL REFERENCES knowledge_note(id) ON DELETE CASCADE,
            source_id INTEGER NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
            chunk_index INTEGER NOT NULL,
            heading_path TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            embedding BLOB,
            embedding_model TEXT,
            embedding_dimension INTEGER,
            embedding_config_hash TEXT,
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
            UNIQUE(note_id, chunk_index)
        );
        CREATE TABLE knowledge_discussion (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id INTEGER NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
            repository_id INTEGER REFERENCES repository(id) ON DELETE SET NULL,
            item_type TEXT NOT NULL,
            external_iid INTEGER NOT NULL,
            title TEXT NOT NULL,
            state TEXT NOT NULL,
            author TEXT,
            url TEXT,
            label_list TEXT NOT NULL DEFAULT '[]',
            file_path_list TEXT NOT NULL DEFAULT '[]',
            body TEXT NOT NULL DEFAULT '',
            comment_list TEXT NOT NULL DEFAULT '[]',
            raw_hash TEXT NOT NULL,
            distilled_note_id INTEGER REFERENCES knowledge_note(id) ON DELETE SET NULL,
            external_updated_at INTEGER,
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
            UNIQUE(source_id, item_type, external_iid)
        );
    `);
    ensureKnowledgeChunkFtsTable(sqliteClient);
    sqliteClient
        .query("INSERT INTO knowledge_source (name, source_type) VALUES ('repo-discussions', 'git_discussion')")
        .run();
    const dbInstance = drizzle({ client: sqliteClient, schema, casing: "snake_case" });
    return { sqliteClient, dbInstance };
}

describe("discussion.service", () => {
    test("filters trivial comments when rendering distilled markdown", () => {
        expect(isTrivialDiscussionComment("LGTM!")).toBe(true);
        expect(isTrivialDiscussionComment("+1")).toBe(true);
        expect(isTrivialDiscussionComment("We chose WAL mode to avoid lock errors during review.")).toBe(false);

        const markdown = renderDiscussionMarkdown({
            itemType: "pull_request",
            externalIid: 142,
            title: "Enable WAL mode",
            state: "merged",
            author: "alice",
            url: "https://example.com/pr/142",
            labelList: ["database"],
            filePathList: ["packages/db/src/index.ts"],
            body: "Fixes SQLITE_BUSY during concurrent writes.",
            commentList: [
                { id: "1", author: "bob", body: "LGTM 👍", createdAt: null, updatedAt: null },
                {
                    id: "2",
                    author: "carol",
                    body: "Keep busy_timeout at 5000ms for cancellation writes.",
                    createdAt: null,
                    updatedAt: null,
                },
            ],
            externalUpdatedAt: null,
        });

        expect(markdown).not.toContain("LGTM");
        expect(markdown).toContain("busy_timeout at 5000ms");
    });

    test("preserves raw comments, skips unchanged hash, and builds graph links", async () => {
        const { sqliteClient, dbInstance } = createTestDb();
        const deps = { dbInstance, sqliteClient, skipBackgroundEmbedding: true };

        await upsertKnowledgeDiscussion(
            1,
            {
                itemType: "issue",
                externalIid: 10,
                title: "Session expires too quickly",
                state: "closed",
                body: "Users get logged out after 15 minutes.",
                commentList: [{ id: "c1", author: "dev", body: "+1" }],
            },
            deps,
        );

        const prResult = await upsertKnowledgeDiscussion(
            1,
            {
                itemType: "pull_request",
                externalIid: 12,
                title: "Add refresh token rotation",
                state: "merged",
                body: "Resolves #10 by rotating refresh tokens on every use.",
                commentList: [
                    { id: "c2", author: "reviewer", body: "LGTM" },
                    { id: "c3", author: "lead", body: "Store token hash instead of raw secret." },
                ],
            },
            deps,
        );

        expect(prResult.unchanged).toBe(false);
        expect(prResult.notePath).toBe(buildDiscussionNotePath("pull_request", 12));

        // Raw thread keeps even trivial LGTM comment.
        const rawRow = sqliteClient
            .query("SELECT comment_list FROM knowledge_discussion WHERE external_iid = 12")
            .get() as { comment_list: string };
        expect(rawRow.comment_list).toContain("LGTM");

        // Second identical ingest is incremental no-op.
        const secondResult = await upsertKnowledgeDiscussion(
            1,
            {
                itemType: "pull_request",
                externalIid: 12,
                title: "Add refresh token rotation",
                state: "merged",
                body: "Resolves #10 by rotating refresh tokens on every use.",
                commentList: [
                    { id: "c2", author: "reviewer", body: "LGTM" },
                    { id: "c3", author: "lead", body: "Store token hash instead of raw secret." },
                ],
            },
            deps,
        );
        expect(secondResult.unchanged).toBe(true);

        const graph = await buildKnowledgeGraph(1, deps);
        expect(graph.nodeList.length).toBe(2);
        expect(graph.edgeList.length).toBe(1);
        expect(graph.edgeList[0].fromPath).toBe("pull-request/12.md");
        expect(graph.edgeList[0].toPath).toBe("issue/10.md");

        const refList = extractDiscussionReferenceList(
            "See #10 and PR #12",
            "issue",
            99,
            new Set(["issue/10.md", "pull-request/12.md"]),
        );
        expect(refList).toEqual(["issue/10.md", "pull-request/12.md"]);
        expect(knowledgeOpenApiSpec.openapi).toBe("3.1.0");

        const rebuilt = await reprocessSourceDiscussionList(1, deps);
        expect(rebuilt.status).toBe("completed");
        expect(rebuilt.updatedCount).toBe(2);
        expect(rebuilt.noteCount).toBe(2);
    });
});
