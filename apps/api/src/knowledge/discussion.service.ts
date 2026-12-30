import { createHash } from "node:crypto";
import type Database from "bun:sqlite";
import db, {
    and,
    desc,
    ensureKnowledgeChunkFtsTable,
    eq,
    knowledgeDiscussionTable,
    knowledgeNoteTable,
    knowledgeSourceTable,
    repositoryKnowledgeSourceTable,
    type KnowledgeDiscussion,
    type KnowledgeDiscussionCommentJson,
    type KnowledgeSource,
    type Repository,
} from "@proval/db";
import type {
    KnowledgeDiscussionCommentInput,
    KnowledgeDiscussionIngestInput,
    KnowledgeDiscussionIngestResponse,
    KnowledgeDiscussionResponse,
} from "@proval/types";
import type { GitProvider } from "../git-provider/types.js";
import { log, logError } from "../util/log.js";
import { chunkMarkdownNote } from "./chunker.js";
import { enqueueSourceEmbedding } from "./embedding.service.js";
import { computeContentHash, extractRawWikiLinkList, resolveWikiLinkPath } from "./markdown.js";

type DiscussionDeps = {
    dbInstance?: typeof db;
    sqliteClient?: Database;
    skipBackgroundEmbedding?: boolean;
};

const TRIVIAL_COMMENT_PATTERN =
    /^(?:\+1|lgtm|ok|okay|ack|approved|merged|done|fixed|thanks|thank you|obrigado|valeu|show|top|perfeito|👍|🙏|✅|🚀|❤️|👏|[.!?,;\s])+$/i;
const REFERENCE_PATTERN = /(?:^|[\s(])(?:(pr|mr|pull request|issue)\s+)?#(\d+)\b/gi;

function normalizeCommentList(commentList: KnowledgeDiscussionCommentInput[] | undefined): KnowledgeDiscussionCommentJson[] {
    if (!commentList || commentList.length === 0) {
        return [];
    }
    return commentList.map((comment) => ({
        id: String(comment.id),
        author: comment.author?.trim() || null,
        body: comment.body ?? "",
        createdAt: comment.createdAt ?? null,
        updatedAt: comment.updatedAt ?? null,
        path: comment.path?.trim() || null,
        line: typeof comment.line === "number" ? comment.line : null,
    }));
}

export function isTrivialDiscussionComment(body: string): boolean {
    const trimmed = body.trim();
    if (!trimmed) return true;
    return TRIVIAL_COMMENT_PATTERN.test(trimmed);
}

export function buildDiscussionNotePath(itemType: "issue" | "pull_request", externalIid: number): string {
    const prefix = itemType === "pull_request" ? "pull-request" : "issue";
    return `${prefix}/${externalIid}.md`;
}

export function buildDiscussionRawHash(input: {
    itemType: "issue" | "pull_request";
    externalIid: number;
    title: string;
    state: "open" | "closed" | "merged";
    author: string | null;
    url: string | null;
    labelList: string[];
    filePathList: string[];
    body: string;
    commentList: KnowledgeDiscussionCommentJson[];
}): string {
    return createHash("sha256")
        .update(JSON.stringify(input), "utf8")
        .digest("hex");
}

export function extractDiscussionReferenceList(
    text: string,
    selfItemType: "issue" | "pull_request",
    selfIid: number,
    availablePathSet: Set<string>,
): string[] {
    const targetList: string[] = [];
    const seen = new Set<string>();

    for (const match of text.matchAll(REFERENCE_PATTERN)) {
        const hint = (match[1] ?? "").toLowerCase();
        const refIid = Number(match[2]);
        if (!Number.isInteger(refIid) || refIid <= 0) continue;

        const candidatePathList: string[] = [];
        if (hint === "pr" || hint === "mr" || hint === "pull request") {
            candidatePathList.push(`pull-request/${refIid}.md`);
        } else if (hint === "issue") {
            candidatePathList.push(`issue/${refIid}.md`);
        } else {
            candidatePathList.push(`issue/${refIid}.md`, `pull-request/${refIid}.md`);
        }

        for (const candidate of candidatePathList) {
            if (candidate === buildDiscussionNotePath(selfItemType, selfIid)) continue;
            if (!availablePathSet.has(candidate)) continue;
            if (seen.has(candidate)) continue;
            seen.add(candidate);
            targetList.push(candidate);
        }
    }

    return targetList;
}

export function renderDiscussionMarkdown(input: {
    itemType: "issue" | "pull_request";
    externalIid: number;
    title: string;
    state: "open" | "closed" | "merged";
    author: string | null;
    url: string | null;
    labelList: string[];
    filePathList: string[];
    body: string;
    commentList: KnowledgeDiscussionCommentJson[];
    externalUpdatedAt: Date | null;
}): string {
    const typeLabel = input.itemType === "pull_request" ? "Pull Request" : "Issue";
    const lineList: string[] = [
        `# ${typeLabel} #${input.externalIid} ${input.title}`,
        "",
        `- Type: ${input.itemType}`,
        `- State: ${input.state}`,
    ];

    if (input.author) {
        lineList.push(`- Author: ${input.author}`);
    }
    if (input.url) {
        lineList.push(`- URL: ${input.url}`);
    }
    if (input.externalUpdatedAt) {
        lineList.push(`- Updated: ${input.externalUpdatedAt.toISOString()}`);
    }
    if (input.labelList.length > 0) {
        lineList.push(`- Labels: ${input.labelList.join(", ")}`);
    }
    if (input.filePathList.length > 0) {
        lineList.push("", "## Changed Files", "");
        for (const filePath of input.filePathList) {
            lineList.push(`- \`${filePath}\``);
        }
    }

    const bodyText = input.body.trim();
    if (bodyText) {
        lineList.push("", "## Description", "", bodyText);
    }

    const substantiveCommentList = input.commentList.filter((comment) => !isTrivialDiscussionComment(comment.body));
    if (substantiveCommentList.length > 0) {
        lineList.push("", "## Discussion", "");
        for (const comment of substantiveCommentList) {
            const metaPartList: string[] = [];
            if (comment.author) metaPartList.push(comment.author);
            if (comment.path) {
                metaPartList.push(comment.line ? `${comment.path}:${comment.line}` : comment.path);
            }
            if (comment.createdAt) metaPartList.push(comment.createdAt);
            const header = metaPartList.length > 0 ? `### ${metaPartList.join(" · ")}` : "### Comment";
            lineList.push(header, "", comment.body.trim(), "");
        }
    }

    return lineList.join("\n").trimEnd() + "\n";
}

function toDiscussionResponse(row: KnowledgeDiscussion): KnowledgeDiscussionResponse {
    return {
        id: row.id,
        sourceId: row.sourceId,
        repositoryId: row.repositoryId ?? null,
        itemType: row.itemType,
        externalIid: row.externalIid,
        title: row.title,
        state: row.state,
        author: row.author ?? null,
        url: row.url ?? null,
        labelList: row.labelList ?? [],
        filePathList: row.filePathList ?? [],
        body: row.body,
        commentCount: (row.commentList ?? []).length,
        rawHash: row.rawHash,
        distilledNoteId: row.distilledNoteId ?? null,
        externalUpdatedAt: row.externalUpdatedAt ? row.externalUpdatedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

export async function listKnowledgeDiscussionBySourceId(
    sourceId: number,
    deps: DiscussionDeps = {},
): Promise<KnowledgeDiscussionResponse[]> {
    const dbInstance = deps.dbInstance ?? db;
    const rowList = await dbInstance
        .select()
        .from(knowledgeDiscussionTable)
        .where(eq(knowledgeDiscussionTable.sourceId, sourceId))
        .orderBy(desc(knowledgeDiscussionTable.updatedAt), desc(knowledgeDiscussionTable.id));
    return rowList.map(toDiscussionResponse);
}

export async function upsertKnowledgeDiscussion(
    sourceId: number,
    input: KnowledgeDiscussionIngestInput,
    deps: DiscussionDeps = {},
): Promise<KnowledgeDiscussionIngestResponse> {
    const dbInstance = deps.dbInstance ?? db;
    const sqliteClient = deps.sqliteClient ?? (dbInstance.$client as Database);
    ensureKnowledgeChunkFtsTable(sqliteClient);

    const normalizedCommentList = normalizeCommentList(input.commentList);
    const labelList = (input.labelList ?? []).map((item) => item.trim()).filter(Boolean);
    const filePathList = (input.filePathList ?? []).map((item) => item.trim()).filter(Boolean);
    const author = input.author?.trim() || null;
    const url = input.url?.trim() || null;
    const body = input.body ?? "";
    const externalUpdatedAt = input.externalUpdatedAt ? new Date(input.externalUpdatedAt) : null;
    const validExternalUpdatedAt =
        externalUpdatedAt && !Number.isNaN(externalUpdatedAt.getTime()) ? externalUpdatedAt : null;

    const rawHash = buildDiscussionRawHash({
        itemType: input.itemType,
        externalIid: input.externalIid,
        title: input.title.trim(),
        state: input.state,
        author,
        url,
        labelList,
        filePathList,
        body,
        commentList: normalizedCommentList,
    });

    const notePath = buildDiscussionNotePath(input.itemType, input.externalIid);
    const noteTitle = `${input.itemType === "pull_request" ? "PR" : "Issue"} #${input.externalIid} ${input.title.trim()}`;

    const [existingDiscussion] = await dbInstance
        .select()
        .from(knowledgeDiscussionTable)
        .where(
            and(
                eq(knowledgeDiscussionTable.sourceId, sourceId),
                eq(knowledgeDiscussionTable.itemType, input.itemType),
                eq(knowledgeDiscussionTable.externalIid, input.externalIid),
            ),
        )
        .limit(1);

    if (existingDiscussion && existingDiscussion.rawHash === rawHash && existingDiscussion.distilledNoteId != null) {
        const chunkCountRow = sqliteClient
            .query("SELECT COUNT(*) AS count FROM knowledge_chunk WHERE note_id = ?")
            .get(existingDiscussion.distilledNoteId) as { count: number } | null;
        return {
            discussion: toDiscussionResponse(existingDiscussion),
            unchanged: true,
            noteId: existingDiscussion.distilledNoteId,
            notePath,
            chunkCount: chunkCountRow?.count ?? 0,
        };
    }

    const markdownContent = renderDiscussionMarkdown({
        itemType: input.itemType,
        externalIid: input.externalIid,
        title: input.title.trim(),
        state: input.state,
        author,
        url,
        labelList,
        filePathList,
        body,
        commentList: normalizedCommentList,
        externalUpdatedAt: validExternalUpdatedAt,
    });
    const noteContentHash = computeContentHash(markdownContent);

    const existingNotePathRowList = sqliteClient
        .query("SELECT path FROM knowledge_note WHERE source_id = ?")
        .all(sourceId) as { path: string }[];
    const availablePathSet = new Set(existingNotePathRowList.map((row) => row.path));
    availablePathSet.add(notePath);

    const wikiLinkList = extractRawWikiLinkList(markdownContent)
        .map((target) => resolveWikiLinkPath(notePath, target, availablePathSet))
        .filter((resolved): resolved is string => resolved !== null && resolved !== notePath);
    const referenceLinkList = extractDiscussionReferenceList(
        markdownContent,
        input.itemType,
        input.externalIid,
        availablePathSet,
    );
    const mergedLinkList = [...new Set([...wikiLinkList, ...referenceLinkList])];
    const linkListJson = JSON.stringify(mergedLinkList);
    const chunkList = chunkMarkdownNote(notePath, noteTitle, markdownContent);
    const nowUnix = Math.floor(Date.now() / 1000);

    let noteId = 0;
    let discussionId = 0;

    const applyUpsert = sqliteClient.transaction(() => {
        const existingNote = sqliteClient
            .query("SELECT id FROM knowledge_note WHERE source_id = ? AND path = ? LIMIT 1")
            .get(sourceId, notePath) as { id: number } | null;

        if (existingNote) {
            noteId = existingNote.id;
            sqliteClient
                .query(
                    `UPDATE knowledge_note
                     SET title = ?, content = ?, content_hash = ?, link_list = ?, updated_at = ?
                     WHERE id = ?`,
                )
                .run(noteTitle, markdownContent, noteContentHash, linkListJson, nowUnix, noteId);
        } else {
            const insertNoteResult = sqliteClient
                .query(
                    `INSERT INTO knowledge_note (source_id, path, title, content, content_hash, link_list, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(sourceId, notePath, noteTitle, markdownContent, noteContentHash, linkListJson, nowUnix, nowUnix);
            noteId = Number(insertNoteResult.lastInsertRowid);
        }

        const priorChunkRowList = sqliteClient
            .query(
                `SELECT content_hash, embedding, embedding_model, embedding_dimension, embedding_config_hash
                 FROM knowledge_chunk
                 WHERE note_id = ?`,
            )
            .all(noteId) as {
            content_hash: string;
            embedding: Uint8Array | null;
            embedding_model: string | null;
            embedding_dimension: number | null;
            embedding_config_hash: string | null;
        }[];
        const priorByHash = new Map<string, (typeof priorChunkRowList)[number]>();
        for (const prior of priorChunkRowList) {
            if (prior.embedding != null && !priorByHash.has(prior.content_hash)) {
                priorByHash.set(prior.content_hash, prior);
            }
        }

        sqliteClient.query("DELETE FROM knowledge_chunk_fts WHERE note_id = ?").run(noteId);
        sqliteClient.query("DELETE FROM knowledge_chunk WHERE note_id = ?").run(noteId);

        const insertChunkStmt = sqliteClient.query(
            `INSERT INTO knowledge_chunk (
                note_id, source_id, chunk_index, heading_path, content, content_hash,
                embedding, embedding_model, embedding_dimension, embedding_config_hash,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insertFtsStmt = sqliteClient.query(
            `INSERT INTO knowledge_chunk_fts (chunk_id, note_id, source_id, title, heading_path, path, content)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );

        for (const chunk of chunkList) {
            const prior = priorByHash.get(chunk.contentHash);
            const insertChunkResult = insertChunkStmt.run(
                noteId,
                sourceId,
                chunk.chunkIndex,
                chunk.headingPath,
                chunk.content,
                chunk.contentHash,
                prior?.embedding ?? null,
                prior?.embedding_model ?? null,
                prior?.embedding_dimension ?? null,
                prior?.embedding_config_hash ?? null,
                nowUnix,
                nowUnix,
            );
            const chunkId = Number(insertChunkResult.lastInsertRowid);
            insertFtsStmt.run(chunkId, noteId, sourceId, noteTitle, chunk.headingPath, notePath, chunk.content);
        }

        const labelListJson = JSON.stringify(labelList);
        const filePathListJson = JSON.stringify(filePathList);
        const commentListJson = JSON.stringify(normalizedCommentList);
        const externalUpdatedUnix = validExternalUpdatedAt ? Math.floor(validExternalUpdatedAt.getTime() / 1000) : null;

        if (existingDiscussion) {
            discussionId = existingDiscussion.id;
            sqliteClient
                .query(
                    `UPDATE knowledge_discussion
                     SET repository_id = ?, title = ?, state = ?, author = ?, url = ?,
                         label_list = ?, file_path_list = ?, body = ?, comment_list = ?,
                         raw_hash = ?, distilled_note_id = ?, external_updated_at = ?, updated_at = ?
                     WHERE id = ?`,
                )
                .run(
                    input.repositoryId ?? existingDiscussion.repositoryId ?? null,
                    input.title.trim(),
                    input.state,
                    author,
                    url,
                    labelListJson,
                    filePathListJson,
                    body,
                    commentListJson,
                    rawHash,
                    noteId,
                    externalUpdatedUnix,
                    nowUnix,
                    discussionId,
                );
        } else {
            const insertDiscussionResult = sqliteClient
                .query(
                    `INSERT INTO knowledge_discussion (
                        source_id, repository_id, item_type, external_iid, title, state, author, url,
                        label_list, file_path_list, body, comment_list, raw_hash, distilled_note_id,
                        external_updated_at, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                    sourceId,
                    input.repositoryId ?? null,
                    input.itemType,
                    input.externalIid,
                    input.title.trim(),
                    input.state,
                    author,
                    url,
                    labelListJson,
                    filePathListJson,
                    body,
                    commentListJson,
                    rawHash,
                    noteId,
                    externalUpdatedUnix,
                    nowUnix,
                    nowUnix,
                );
            discussionId = Number(insertDiscussionResult.lastInsertRowid);
        }

        const noteCountRow = sqliteClient
            .query("SELECT COUNT(*) AS count FROM knowledge_note WHERE source_id = ?")
            .get(sourceId) as { count: number } | null;
        sqliteClient
            .query(
                `UPDATE knowledge_source
                 SET note_count = ?, last_synced_at = ?, last_sync_status = 'completed', last_sync_error = NULL, updated_at = ?
                 WHERE id = ?`,
            )
            .run(noteCountRow?.count ?? 0, nowUnix, nowUnix, sourceId);
    });

    applyUpsert();

    const [savedDiscussion] = await dbInstance
        .select()
        .from(knowledgeDiscussionTable)
        .where(eq(knowledgeDiscussionTable.id, discussionId))
        .limit(1);

    if (!deps.skipBackgroundEmbedding) {
        const engineRow = sqliteClient
            .query("SELECT mode, indexed_config_hash FROM knowledge_engine WHERE id = 1 LIMIT 1")
            .get() as { mode: string; indexed_config_hash: string | null } | null;
        if (engineRow?.mode === "hybrid") {
            enqueueSourceEmbedding(sourceId, { dbInstance, sqliteClient });
        }
    }

    return {
        discussion: toDiscussionResponse(savedDiscussion),
        unchanged: false,
        noteId,
        notePath,
        chunkCount: chunkList.length,
    };
}

export async function buildKnowledgeGraph(
    sourceId: number | undefined,
    deps: DiscussionDeps = {},
): Promise<{
    nodeList: { noteId: number; sourceId: number; sourceName: string; path: string; title: string }[];
    edgeList: { fromNoteId: number; toNoteId: number; fromPath: string; toPath: string }[];
}> {
    const dbInstance = deps.dbInstance ?? db;
    const noteRowList = sourceId
        ? await dbInstance
              .select({
                  noteId: knowledgeNoteTable.id,
                  sourceId: knowledgeNoteTable.sourceId,
                  sourceName: knowledgeSourceTable.name,
                  path: knowledgeNoteTable.path,
                  title: knowledgeNoteTable.title,
                  linkList: knowledgeNoteTable.linkList,
              })
              .from(knowledgeNoteTable)
              .innerJoin(knowledgeSourceTable, eq(knowledgeNoteTable.sourceId, knowledgeSourceTable.id))
              .where(eq(knowledgeNoteTable.sourceId, sourceId))
        : await dbInstance
              .select({
                  noteId: knowledgeNoteTable.id,
                  sourceId: knowledgeNoteTable.sourceId,
                  sourceName: knowledgeSourceTable.name,
                  path: knowledgeNoteTable.path,
                  title: knowledgeNoteTable.title,
                  linkList: knowledgeNoteTable.linkList,
              })
              .from(knowledgeNoteTable)
              .innerJoin(knowledgeSourceTable, eq(knowledgeNoteTable.sourceId, knowledgeSourceTable.id));

    const nodeBySourceAndPath = new Map<string, (typeof noteRowList)[number]>();
    for (const row of noteRowList) {
        nodeBySourceAndPath.set(`${row.sourceId}:${row.path}`, row);
    }

    const edgeList: { fromNoteId: number; toNoteId: number; fromPath: string; toPath: string }[] = [];
    const seenEdgeSet = new Set<string>();
    for (const row of noteRowList) {
        for (const targetPath of row.linkList ?? []) {
            const target = nodeBySourceAndPath.get(`${row.sourceId}:${targetPath}`);
            if (!target || target.noteId === row.noteId) continue;
            const key = `${row.noteId}:${target.noteId}`;
            if (seenEdgeSet.has(key)) continue;
            seenEdgeSet.add(key);
            edgeList.push({
                fromNoteId: row.noteId,
                toNoteId: target.noteId,
                fromPath: row.path,
                toPath: target.path,
            });
        }
    }

    return {
        nodeList: noteRowList.map((row) => ({
            noteId: row.noteId,
            sourceId: row.sourceId,
            sourceName: row.sourceName,
            path: row.path,
            title: row.title,
        })),
        edgeList,
    };
}

function normalizeRepoPath(value: string | null | undefined): string {
    return (value ?? "")
        .trim()
        .toLowerCase()
        .replace(/^\/+/, "")
        .replace(/\.git$/i, "");
}

export async function resolveMatchingDiscussionSourceList(
    repository: Pick<Repository, "id" | "path" | "provider" | "knowledgeEnabled" | "knowledgeSelectionMode">,
    deps: DiscussionDeps = {},
): Promise<KnowledgeSource[]> {
    if (!repository.knowledgeEnabled) {
        return [];
    }

    const dbInstance = deps.dbInstance ?? db;
    let sourceList: KnowledgeSource[];
    if (repository.knowledgeSelectionMode === "selected") {
        const rowList = await dbInstance
            .select({ source: knowledgeSourceTable })
            .from(repositoryKnowledgeSourceTable)
            .innerJoin(knowledgeSourceTable, eq(repositoryKnowledgeSourceTable.sourceId, knowledgeSourceTable.id))
            .where(eq(repositoryKnowledgeSourceTable.repositoryId, repository.id));
        sourceList = rowList.map((row) => row.source);
    } else {
        sourceList = await dbInstance
            .select()
            .from(knowledgeSourceTable)
            .where(and(eq(knowledgeSourceTable.enabled, true), eq(knowledgeSourceTable.isGlobalDefault, true)));
    }

    const repoPath = normalizeRepoPath(repository.path);
    return sourceList.filter((source) => {
        if (!source.enabled || source.sourceType !== "git_discussion") {
            return false;
        }
        if (source.provider && source.provider !== repository.provider) {
            return false;
        }
        const sourcePath = normalizeRepoPath(source.repositoryPath);
        if (sourcePath && sourcePath !== repoPath) {
            return false;
        }
        return true;
    });
}

export function queueClosedDiscussionIngest(
    repository: Pick<Repository, "id" | "path" | "provider" | "knowledgeEnabled" | "knowledgeSelectionMode">,
    item: {
        itemType: "issue" | "pull_request";
        externalIid: number;
        state: "closed" | "merged";
        url?: string | null;
        title?: string | null;
        body?: string | null;
        author?: string | null;
        labelList?: string[];
        externalUpdatedAt?: string | null;
    },
    createProvider: () => Promise<GitProvider> | GitProvider,
    deps: DiscussionDeps = {},
): void {
    void (async () => {
        try {
            const sourceList = await resolveMatchingDiscussionSourceList(repository, deps);
            if (sourceList.length === 0) {
                return;
            }

            const gitProvider = await createProvider();
            let title = item.title?.trim() ?? "";
            let body = item.body ?? "";
            let author = item.author ?? null;
            let labelList = item.labelList ?? [];
            const commentList: KnowledgeDiscussionCommentInput[] = [];

            if (item.itemType === "pull_request") {
                const detail = await gitProvider.fetchPullRequestDetail(item.externalIid);
                title = title || detail.title;
                body = body || detail.description || "";
                author = author || detail.author || null;

                const prCommentList = await gitProvider.fetchPullRequestCommentList(item.externalIid, {
                    page: 1,
                    limit: 100,
                });
                for (const comment of prCommentList) {
                    commentList.push({
                        id: `pr-comment-${comment.id}`,
                        author: comment.author,
                        body: comment.body,
                        createdAt: comment.createdAt,
                    });
                }

                const inlineReviewList = await gitProvider.fetchPullRequestInlineReviewList(item.externalIid, {
                    page: 1,
                    limit: 100,
                });
                for (const review of inlineReviewList) {
                    for (const comment of review.commentList) {
                        commentList.push({
                            id: `inline-${review.id}-${comment.id}`,
                            author: comment.author,
                            body: comment.body,
                            createdAt: comment.createdAt,
                            path: review.path,
                            line: review.end.newLine ?? review.start.newLine ?? null,
                        });
                    }
                }
            } else {
                const detail = await gitProvider.fetchIssueDetail(item.externalIid);
                title = title || detail.title;
                body = body || detail.description || "";
                author = author || detail.author || null;
                if (labelList.length === 0 && detail.labels.length > 0) {
                    labelList = detail.labels;
                }

                const issueCommentList = await gitProvider.fetchIssueCommentList(item.externalIid, {
                    page: 1,
                    limit: 100,
                });
                for (const comment of issueCommentList) {
                    commentList.push({
                        id: `issue-comment-${comment.id}`,
                        author: comment.author,
                        body: comment.body,
                        createdAt: comment.createdAt,
                    });
                }
            }

            if (!title) {
                return;
            }

            for (const source of sourceList) {
                const result = await upsertKnowledgeDiscussion(
                    source.id,
                    {
                        repositoryId: repository.id,
                        itemType: item.itemType,
                        externalIid: item.externalIid,
                        title,
                        state: item.state,
                        author,
                        url: item.url ?? null,
                        labelList,
                        body,
                        commentList,
                        externalUpdatedAt: item.externalUpdatedAt ?? null,
                    },
                    deps,
                );
                if (!result.unchanged) {
                    log(
                        `Ingested ${item.itemType} #${item.externalIid} (${item.state}) into "${source.name}"`,
                        "Knowledge",
                    );
                }
            }
        } catch (error) {
            logError(
                `Failed to ingest closed ${item.itemType} #${item.externalIid} for ${repository.path}`,
                error,
                "Knowledge",
            );
        }
    })();
}

export async function reprocessSourceDiscussionList(
    sourceId: number,
    deps: DiscussionDeps = {},
): Promise<{
    sourceId: number;
    status: "completed" | "failed";
    unchanged: boolean;
    headSha: null;
    addedCount: number;
    updatedCount: number;
    removedCount: number;
    noteCount: number;
    error: string | null;
}> {
    const dbInstance = deps.dbInstance ?? db;
    const sqliteClient = deps.sqliteClient ?? (dbInstance.$client as Database);
    ensureKnowledgeChunkFtsTable(sqliteClient);

    try {
        const discussionList = await dbInstance
            .select()
            .from(knowledgeDiscussionTable)
            .where(eq(knowledgeDiscussionTable.sourceId, sourceId));

        // Reset raw_hash to force re-distillation and re-linking across all preserved threads.
        let updatedCount = 0;
        for (const discussion of discussionList) {
            sqliteClient
                .query("UPDATE knowledge_discussion SET raw_hash = '' WHERE id = ?")
                .run(discussion.id);

            await upsertKnowledgeDiscussion(
                sourceId,
                {
                    repositoryId: discussion.repositoryId ?? null,
                    itemType: discussion.itemType,
                    externalIid: discussion.externalIid,
                    title: discussion.title,
                    state: discussion.state,
                    author: discussion.author ?? null,
                    url: discussion.url ?? null,
                    labelList: discussion.labelList ?? [],
                    filePathList: discussion.filePathList ?? [],
                    body: discussion.body,
                    commentList: discussion.commentList ?? [],
                    externalUpdatedAt: discussion.externalUpdatedAt
                        ? discussion.externalUpdatedAt.toISOString()
                        : null,
                },
                { ...deps, skipBackgroundEmbedding: true },
            );
            updatedCount += 1;
        }

        const noteCountRow = sqliteClient
            .query("SELECT COUNT(*) AS count FROM knowledge_note WHERE source_id = ?")
            .get(sourceId) as { count: number } | null;
        const noteCount = noteCountRow?.count ?? 0;

        await dbInstance
            .update(knowledgeSourceTable)
            .set({
                lastSyncStatus: "completed",
                lastSyncedAt: new Date(),
                lastSyncError: null,
                noteCount,
            })
            .where(eq(knowledgeSourceTable.id, sourceId));

        if (!deps.skipBackgroundEmbedding) {
            const engineRow = sqliteClient
                .query("SELECT mode FROM knowledge_engine WHERE id = 1 LIMIT 1")
                .get() as { mode: string } | null;
            if (engineRow?.mode === "hybrid") {
                enqueueSourceEmbedding(sourceId, { dbInstance, sqliteClient });
            }
        }

        return {
            sourceId,
            status: "completed",
            unchanged: updatedCount === 0,
            headSha: null,
            addedCount: 0,
            updatedCount,
            removedCount: 0,
            noteCount,
            error: null,
        };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logError(`Discussion source reprocess failed (${sourceId})`, error, "Knowledge");
        await dbInstance
            .update(knowledgeSourceTable)
            .set({
                lastSyncStatus: "failed",
                lastSyncError: message,
            })
            .where(eq(knowledgeSourceTable.id, sourceId));
        return {
            sourceId,
            status: "failed",
            unchanged: false,
            headSha: null,
            addedCount: 0,
            updatedCount: 0,
            removedCount: 0,
            noteCount: 0,
            error: message,
        };
    }
}
