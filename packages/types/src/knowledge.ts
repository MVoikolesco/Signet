import type {
    KnowledgeEngine,
    KnowledgeNote,
    KnowledgeSource,
    KnowledgeSourceInsert,
    Repository,
} from "@proval/db/schema";

export type KnowledgeSourceType = KnowledgeSource["sourceType"];
export type KnowledgeSyncStatus = KnowledgeSource["lastSyncStatus"];
export type KnowledgeSelectionMode = Repository["knowledgeSelectionMode"];
export type KnowledgeWorkflow = "pr_review" | "issue_open" | "reply";
export type KnowledgeEngineMode = KnowledgeEngine["mode"];
export type KnowledgeEngineConnectionType = KnowledgeEngine["connectionType"];
export type KnowledgeEngineReindexStatus = KnowledgeEngine["reindexStatus"];
export type ExternalRagAuthType = NonNullable<KnowledgeSource["externalRagAuthType"]>;
export type KnowledgeSearchMatchType = "fts" | "vector" | "hybrid" | "external";

export type KnowledgeEngineResponse = Omit<KnowledgeEngine, "customApiKey"> & {
    hasCustomApiKey: boolean;
    totalChunkCount: number;
    embeddedChunkCount: number;
    needsReindex: boolean;
    warningMessage: string | null;
};

export type KnowledgeEngineUpdateInput = {
    mode?: KnowledgeEngineMode;
    connectionType?: KnowledgeEngineConnectionType;
    modelProviderId?: number | null;
    customBaseUrl?: string | null;
    customApiKey?: string | null;
    embeddingModel?: string | null;
    timeoutSecond?: number;
    batchSize?: number;
};

export type KnowledgeEngineTestInput = {
    connectionType?: KnowledgeEngineConnectionType;
    modelProviderId?: number | null;
    customBaseUrl?: string | null;
    customApiKey?: string | null;
    embeddingModel?: string | null;
    timeoutSecond?: number;
};

export type KnowledgeEngineTestResponse = {
    ok: boolean;
    dimension: number | null;
    latencyMs: number;
    error: string | null;
};

export type KnowledgeReindexResponse = {
    status: KnowledgeEngineReindexStatus;
    started: boolean;
    totalChunkCount: number;
    message: string | null;
};

export type KnowledgeSourceResponse = Omit<KnowledgeSource, "externalRagAuthSecret"> & {
    hasExternalRagAuthSecret: boolean;
};

export type KnowledgeSourceCreateInput = Omit<
    KnowledgeSourceInsert,
    "id" | "lastSyncedAt" | "lastSyncSha" | "lastSyncStatus" | "lastSyncError" | "noteCount" | "createdAt" | "updatedAt"
>;

export type KnowledgeSourceUpdateInput = Partial<KnowledgeSourceCreateInput>;

export type KnowledgeSyncResultResponse = {
    sourceId: number;
    status: "completed" | "failed";
    unchanged: boolean;
    headSha: string | null;
    addedCount: number;
    updatedCount: number;
    removedCount: number;
    noteCount: number;
    error: string | null;
};

export type KnowledgeNoteSummaryResponse = Pick<KnowledgeNote, "id" | "sourceId" | "path" | "title"> & {
    sourceName: string;
};

export type KnowledgeNoteDetailResponse = {
    noteId: number;
    sourceId: number;
    sourceName: string;
    path: string;
    title: string;
    content: string;
    truncated: boolean;
    linkList: string[];
    backlinkList: string[];
};

export type KnowledgeSearchResultResponse = {
    chunkId: number | null;
    noteId: number | null;
    sourceId: number;
    sourceName: string;
    sourceType: KnowledgeSourceType;
    path: string;
    title: string;
    headingPath: string;
    content: string;
    snippet: string;
    score: number;
    matchType: KnowledgeSearchMatchType;
    linkList: string[];
    url: string | null;
};

export type ExternalRagTestInput = {
    sourceId?: number;
    name?: string;
    externalRagUrl?: string;
    externalRagAuthType?: ExternalRagAuthType;
    externalRagAuthHeaderName?: string | null;
    externalRagAuthSecret?: string | null;
    externalRagTimeoutSecond?: number | null;
    externalRagExtraHeaderJson?: string | null;
    maxNoteCharacterCount?: number;
    query?: string;
};

export type ExternalRagTestResponse = {
    ok: boolean;
    latencyMs: number;
    resultCount: number;
    sampleList: KnowledgeSearchResultResponse[];
    error: string | null;
};

export type KnowledgeDiscussionItemType = "issue" | "pull_request";
export type KnowledgeDiscussionState = "open" | "closed" | "merged";

export type KnowledgeDiscussionCommentInput = {
    id: string;
    author?: string | null;
    body: string;
    createdAt?: string | null;
    updatedAt?: string | null;
    path?: string | null;
    line?: number | null;
};

export type KnowledgeDiscussionIngestInput = {
    repositoryId?: number | null;
    itemType: KnowledgeDiscussionItemType;
    externalIid: number;
    title: string;
    state: KnowledgeDiscussionState;
    author?: string | null;
    url?: string | null;
    labelList?: string[];
    filePathList?: string[];
    body?: string;
    commentList?: KnowledgeDiscussionCommentInput[];
    externalUpdatedAt?: string | null;
};

export type KnowledgeDiscussionResponse = {
    id: number;
    sourceId: number;
    repositoryId: number | null;
    itemType: KnowledgeDiscussionItemType;
    externalIid: number;
    title: string;
    state: KnowledgeDiscussionState;
    author: string | null;
    url: string | null;
    labelList: string[];
    filePathList: string[];
    body: string;
    commentCount: number;
    rawHash: string;
    distilledNoteId: number | null;
    externalUpdatedAt: string | null;
    createdAt: string;
    updatedAt: string;
};

export type KnowledgeDiscussionIngestResponse = {
    discussion: KnowledgeDiscussionResponse;
    unchanged: boolean;
    noteId: number | null;
    notePath: string;
    chunkCount: number;
};

export type KnowledgeGraphNodeResponse = {
    noteId: number;
    sourceId: number;
    sourceName: string;
    path: string;
    title: string;
};

export type KnowledgeGraphEdgeResponse = {
    fromNoteId: number;
    toNoteId: number;
    fromPath: string;
    toPath: string;
};

export type KnowledgeGraphResponse = {
    nodeList: KnowledgeGraphNodeResponse[];
    edgeList: KnowledgeGraphEdgeResponse[];
};
