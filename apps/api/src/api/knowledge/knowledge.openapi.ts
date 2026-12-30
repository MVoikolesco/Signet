export const knowledgeOpenApiSpec = {
    openapi: "3.1.0",
    info: {
        title: "Signet Knowledge API",
        version: "1.0.0",
        description:
            "API for managing the Signet knowledge base, hybrid FTS5 and sqlite-vec search, preserved Issue and PR discussions, and note link graph.",
    },
    servers: [{ url: "/api/knowledge" }],
    components: {
        securitySchemes: {
            bearerAuth: {
                type: "http",
                scheme: "bearer",
                description: "API token created in the Signet dashboard.",
            },
        },
        schemas: {
            KnowledgeDiscussionCommentInput: {
                type: "object",
                required: ["id", "body"],
                properties: {
                    id: { type: "string" },
                    author: { type: ["string", "null"] },
                    body: { type: "string" },
                    createdAt: { type: ["string", "null"], format: "date-time" },
                    updatedAt: { type: ["string", "null"], format: "date-time" },
                    path: { type: ["string", "null"] },
                    line: { type: ["integer", "null"] },
                },
            },
            KnowledgeDiscussionIngestInput: {
                type: "object",
                required: ["itemType", "externalIid", "title", "state"],
                properties: {
                    repositoryId: { type: ["integer", "null"] },
                    itemType: { type: "string", enum: ["issue", "pull_request"] },
                    externalIid: { type: "integer", minimum: 1 },
                    title: { type: "string" },
                    state: { type: "string", enum: ["open", "closed", "merged"] },
                    author: { type: ["string", "null"] },
                    url: { type: ["string", "null"] },
                    labelList: { type: "array", items: { type: "string" } },
                    filePathList: { type: "array", items: { type: "string" } },
                    body: { type: "string" },
                    commentList: {
                        type: "array",
                        items: { $ref: "#/components/schemas/KnowledgeDiscussionCommentInput" },
                    },
                    externalUpdatedAt: { type: ["string", "null"], format: "date-time" },
                },
            },
            KnowledgeGraphResponse: {
                type: "object",
                properties: {
                    nodeList: {
                        type: "array",
                        items: {
                            type: "object",
                            properties: {
                                noteId: { type: "integer" },
                                sourceId: { type: "integer" },
                                sourceName: { type: "string" },
                                path: { type: "string" },
                                title: { type: "string" },
                            },
                        },
                    },
                    edgeList: {
                        type: "array",
                        items: {
                            type: "object",
                            properties: {
                                fromNoteId: { type: "integer" },
                                toNoteId: { type: "integer" },
                                fromPath: { type: "string" },
                                toPath: { type: "string" },
                            },
                        },
                    },
                },
            },
        },
    },
    security: [{ bearerAuth: [] }],
    paths: {
        "/openapi.json": {
            get: {
                summary: "Get OpenAPI specification",
                responses: { "200": { description: "OpenAPI 3.1 JSON document" } },
            },
        },
        "/docs": {
            get: {
                summary: "Swagger UI documentation",
                responses: { "200": { description: "HTML page hosting Swagger UI" } },
            },
        },
        "/engine": {
            get: {
                summary: "Get knowledge engine configuration",
                responses: { "200": { description: "Current engine settings and embedding status" } },
            },
            put: {
                summary: "Update knowledge engine configuration",
                responses: { "200": { description: "Updated engine settings" } },
            },
        },
        "/engine/test": {
            post: {
                summary: "Test embedding endpoint",
                responses: { "200": { description: "Test result with detected vector dimension" } },
            },
        },
        "/engine/reindex": {
            post: {
                summary: "Trigger full or incremental embedding reindex",
                responses: { "200": { description: "Reindex status" } },
            },
        },
        "/search": {
            get: {
                summary: "Run hybrid FTS5 and vector search across knowledge sources",
                parameters: [
                    { name: "q", in: "query", required: true, schema: { type: "string" } },
                    { name: "sourceId", in: "query", required: false, schema: { type: "integer" } },
                    { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 30 } },
                ],
                responses: { "200": { description: "Ranked search results fused via RRF" } },
            },
        },
        "/graph": {
            get: {
                summary: "Get note and link graph across knowledge sources",
                parameters: [
                    { name: "sourceId", in: "query", required: false, schema: { type: "integer" } },
                ],
                responses: {
                    "200": {
                        description: "Knowledge note graph",
                        content: {
                            "application/json": {
                                schema: { $ref: "#/components/schemas/KnowledgeGraphResponse" },
                            },
                        },
                    },
                },
            },
        },
        "/source": {
            get: {
                summary: "List all knowledge sources",
                responses: { "200": { description: "List of knowledge sources" } },
            },
            post: {
                summary: "Create a knowledge source",
                responses: { "201": { description: "Created knowledge source" } },
            },
        },
        "/source/{id}": {
            get: {
                summary: "Get a knowledge source by id",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
                responses: { "200": { description: "Knowledge source detail" } },
            },
            put: {
                summary: "Update a knowledge source",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
                responses: { "200": { description: "Updated knowledge source" } },
            },
            delete: {
                summary: "Delete a knowledge source",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
                responses: { "200": { description: "Deleted knowledge source" } },
            },
        },
        "/source/{id}/sync": {
            post: {
                summary: "Trigger sync for a git or local directory source",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
                responses: { "200": { description: "Sync summary" } },
            },
        },
        "/source/{id}/note": {
            get: {
                summary: "List notes or fetch a single note by path",
                parameters: [
                    { name: "id", in: "path", required: true, schema: { type: "integer" } },
                    { name: "path", in: "query", required: false, schema: { type: "string" } },
                ],
                responses: { "200": { description: "Note list or note detail" } },
            },
        },
        "/source/{id}/discussion": {
            get: {
                summary: "List preserved Issue and PR discussions for a source",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
                responses: { "200": { description: "List of preserved discussions" } },
            },
            post: {
                summary: "Ingest or update an Issue or PR discussion",
                description:
                    "Stores the full raw Issue or PR thread in SQLite and distills substantive content into a searchable knowledge note with cross-reference links.",
                parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
                requestBody: {
                    required: true,
                    content: {
                        "application/json": {
                            schema: { $ref: "#/components/schemas/KnowledgeDiscussionIngestInput" },
                        },
                    },
                },
                responses: { "200": { description: "Preserved discussion and distilled note summary" } },
            },
        },
    },
} as const;

export function renderKnowledgeSwaggerHtml(): string {
    return `<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Signet Knowledge API Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
        window.ui = SwaggerUIBundle({
            url: "/api/knowledge/openapi.json",
            dom_id: "#swagger-ui",
        });
    </script>
</body>
</html>`;
}
