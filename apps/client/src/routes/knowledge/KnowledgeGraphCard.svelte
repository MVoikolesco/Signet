<script lang="ts">
    import { onMount } from "svelte";
    import Badge from "$lib/components/atom/Badge.svelte";
    import Button from "$lib/components/atom/Button.svelte";
    import Description from "$lib/components/atom/Description.svelte";
    import Card from "$lib/components/layout/Card.svelte";
    import fetchApi from "$lib/utils";
    import type { KnowledgeGraphNodeResponse, KnowledgeGraphResponse, KnowledgeSourceResponse } from "@proval/types";

    interface Props {
        sourceList: KnowledgeSourceResponse[];
    }

    const { sourceList }: Props = $props();

    const WIDTH = 820;
    const HEIGHT = 420;
    const CENTER_X = WIDTH / 2;
    const CENTER_Y = HEIGHT / 2;

    let selectedSourceId = $state("");
    let graph = $state<KnowledgeGraphResponse>({ nodeList: [], edgeList: [] });
    let isLoading = $state(false);
    let errorMessage = $state<string | null>(null);
    let selectedNodeId = $state<number | null>(null);

    const indexedSourceList = $derived(sourceList.filter((source) => source.sourceType !== "external_rag"));

    const positionedNodeList = $derived.by(() => {
        const count = graph.nodeList.length;
        if (count === 0) return [];
        const rx = count === 1 ? 0 : Math.min(310, 120 + count * 12);
        const ry = count === 1 ? 0 : Math.min(155, 80 + count * 6);
        return graph.nodeList.map((node, index) => {
            const angle = (2 * Math.PI * index) / count - Math.PI / 2;
            const ringScale = count > 18 && index % 2 === 1 ? 0.62 : 1;
            return {
                ...node,
                x: CENTER_X + Math.cos(angle) * rx * ringScale,
                y: CENTER_Y + Math.sin(angle) * ry * ringScale,
            };
        });
    });

    const nodeById = $derived(new Map(positionedNodeList.map((node) => [node.noteId, node])));

    const selectedNode = $derived<KnowledgeGraphNodeResponse | null>(
        selectedNodeId != null ? (nodeById.get(selectedNodeId) ?? null) : null,
    );

    const selectedNeighborList = $derived.by(() => {
        if (selectedNodeId == null) return [];
        const neighborIdSet = new Set<number>();
        for (const edge of graph.edgeList) {
            if (edge.fromNoteId === selectedNodeId) neighborIdSet.add(edge.toNoteId);
            if (edge.toNoteId === selectedNodeId) neighborIdSet.add(edge.fromNoteId);
        }
        return [...neighborIdSet]
            .map((id) => nodeById.get(id))
            .filter((node): node is NonNullable<typeof node> => Boolean(node));
    });

    async function loadGraph() {
        isLoading = true;
        errorMessage = null;
        try {
            const query = selectedSourceId ? `?sourceId=${encodeURIComponent(selectedSourceId)}` : "";
            const res = await fetchApi(`/knowledge/graph${query}`);
            if (!res.ok) {
                const body = (await res.json().catch(() => ({}))) as { error?: string };
                errorMessage = body.error ?? "Failed to load knowledge graph";
                return;
            }
            graph = (await res.json()) as KnowledgeGraphResponse;
            if (selectedNodeId != null && !graph.nodeList.some((node) => node.noteId === selectedNodeId)) {
                selectedNodeId = null;
            }
        } catch {
            errorMessage = "Failed to load knowledge graph";
        } finally {
            isLoading = false;
        }
    }

    onMount(() => {
        void loadGraph();
    });
</script>

<div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm text-muted-foreground">
            Interactive view of indexed notes, distilled Issues and PRs, and how cross-references link together.
        </p>
        <div class="flex flex-wrap items-center gap-2">
            <select
                class="h-9 rounded-lg border border-border bg-input-background px-3 text-xs text-foreground"
                bind:value={selectedSourceId}
                onchange={() => void loadGraph()}>
                <option value="">All sources</option>
                {#each indexedSourceList as source (source.id)}
                    <option value={String(source.id)}>{source.name}</option>
                {/each}
            </select>
            <Button secondary disabled={isLoading} onclick={() => void loadGraph()}>
                {isLoading ? "Loading..." : "Refresh"}
            </Button>
        </div>
    </div>

    {#if errorMessage}
        <Card compact>
            <p class="text-danger text-sm">{errorMessage}</p>
        </Card>
    {:else if graph.nodeList.length === 0}
        <Card compact>
            <div class="py-8 text-center">
                <p class="text-sm font-medium text-foreground">No notes in the graph yet</p>
                <Description class="mb-0 mt-1">
                    Sync a knowledge source or ingest closed Issues and PRs to populate connections.
                </Description>
            </div>
        </Card>
    {:else}
        <div class="grid gap-4 lg:grid-cols-[1fr_280px]">
            <Card compact>
                <div class="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant="neutral">{graph.nodeList.length} notes</Badge>
                    <Badge variant="neutral">{graph.edgeList.length} links</Badge>
                </div>
                <div class="overflow-x-auto rounded-lg border border-border bg-background/60">
                    <svg viewBox="0 0 {WIDTH} {HEIGHT}" class="h-[420px] w-full min-w-[600px]" role="img" aria-label="Knowledge graph">
                        {#each graph.edgeList as edge (`${edge.fromNoteId}-${edge.toNoteId}`)}
                            {@const from = nodeById.get(edge.fromNoteId)}
                            {@const to = nodeById.get(edge.toNoteId)}
                            {#if from && to}
                                {@const highlighted =
                                    selectedNodeId === edge.fromNoteId || selectedNodeId === edge.toNoteId}
                                <line
                                    x1={from.x}
                                    y1={from.y}
                                    x2={to.x}
                                    y2={to.y}
                                    stroke={highlighted ? "var(--primary)" : "var(--border)"}
                                    stroke-width={highlighted ? 2.2 : 1.2}
                                    stroke-opacity={selectedNodeId == null || highlighted ? 0.85 : 0.25} />
                            {/if}
                        {/each}

                        {#each positionedNodeList as node (node.noteId)}
                            {@const isSelected = selectedNodeId === node.noteId}
                            {@const isConnected =
                                selectedNodeId != null &&
                                selectedNeighborList.some((neighbor) => neighbor.noteId === node.noteId)}
                            <g
                                class="cursor-pointer"
                                role="button"
                                tabindex="0"
                                onclick={() => (selectedNodeId = isSelected ? null : node.noteId)}
                                onkeydown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        selectedNodeId = isSelected ? null : node.noteId;
                                    }
                                }}>
                                <circle
                                    cx={node.x}
                                    cy={node.y}
                                    r={isSelected ? 10 : 7}
                                    fill={isSelected ? "var(--primary)" : isConnected ? "var(--primary-text)" : "var(--muted-foreground)"}
                                    fill-opacity={selectedNodeId == null || isSelected || isConnected ? 1 : 0.35} />
                                <text
                                    x={node.x}
                                    y={node.y + 19}
                                    text-anchor="middle"
                                    class="fill-foreground text-[10px]"
                                    fill-opacity={selectedNodeId == null || isSelected || isConnected ? 0.9 : 0.35}>
                                    {node.title.length > 22 ? `${node.title.slice(0, 21)}…` : node.title}
                                </text>
                            </g>
                        {/each}
                    </svg>
                </div>
            </Card>

            <Card compact>
                {#if selectedNode}
                    <div class="space-y-3">
                        <div>
                            <p class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                                Selected Note
                            </p>
                            <h3 class="mt-1 text-sm font-semibold text-foreground">{selectedNode.title}</h3>
                            <p class="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
                                {selectedNode.path}
                            </p>
                            <Badge variant="neutral" class="mt-2">{selectedNode.sourceName}</Badge>
                        </div>

                        <div class="space-y-1.5 border-t border-border pt-3">
                            <p class="text-xs font-semibold text-foreground">
                                Connected Notes ({selectedNeighborList.length})
                            </p>
                            {#if selectedNeighborList.length === 0}
                                <p class="text-xs text-muted-foreground">No links from or to this note yet.</p>
                            {:else}
                                <ul class="space-y-1">
                                    {#each selectedNeighborList as neighbor (neighbor.noteId)}
                                        <li>
                                            <button
                                                type="button"
                                                class="w-full cursor-pointer rounded px-2 py-1 text-left text-xs text-primary hover:bg-muted"
                                                onclick={() => (selectedNodeId = neighbor.noteId)}>
                                                {neighbor.title}
                                            </button>
                                        </li>
                                    {/each}
                                </ul>
                            {/if}
                        </div>
                    </div>
                {:else}
                    <div class="py-6 text-center">
                        <p class="text-xs text-muted-foreground">
                            Click any node in the graph to inspect its path, source, and linked notes.
                        </p>
                    </div>
                {/if}
            </Card>
        </div>
    {/if}
</div>
