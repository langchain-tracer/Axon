/**
 * Trace read/query service.
 *
 * Loads stored traces/nodes/edges and shapes them into the format the dashboard
 * expects. All HTTP concerns stay in the API router; this module is pure data.
 */

import { db } from "../database/connection.js";
import { TraceModel, NodeModel, EdgeModel } from "../database/models.js";
import {
  generateNodeLabel,
  calculateCost,
  calculateNodePosition,
} from "../utils/nodeUtils.js";
import {
  estimateTokensFromContent,
  generateTraceDescription,
} from "../utils/trace-enhance.js";
import { deriveDisplay, type RawSpan } from "../otel/derive.js";
import type { AxonNodeType } from "../otel/classifier.js";

type FlowEdge = {
  id: string;
  source: string;
  target: string;
  type: string;
  animated: boolean;
};

export interface ListTracesOptions {
  project?: string;
  status?: string;
  /** Only traces started at/after this epoch-ms timestamp. */
  since?: number;
  /** Only traces started at/before this epoch-ms timestamp. */
  until?: number;
  limit?: number;
  offset?: number;
}

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

/** List traces enhanced with cost + node count, paginated and filterable. */
export function listTraces(options: ListTracesOptions = {}) {
  const limit = Math.min(
    Math.max(Math.trunc(options.limit ?? DEFAULT_LIST_LIMIT), 1),
    MAX_LIST_LIMIT,
  );
  const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
  const filter = {
    projectName: options.project,
    status: options.status,
    since: options.since,
    until: options.until,
  };

  // Real total across the whole filtered set, not the length of this page.
  const total = TraceModel.count(filter);

  // Cost + node count come rolled up from the main query; the only remaining
  // per-trace query is the small early-nodes read for the description.
  const traces = TraceModel.listWithRollup({ ...filter, limit, offset });

  if (!traces) return { traces: [], total, limit, offset };

  // DB rows are snake_case; normalize to the camelCase shape the dashboard expects.
  const enhancedTraces = traces.map((trace: any) => {
    // Extract a human-readable description from span prompts across the first few nodes
    let description = "";
    let spanName = "";
    try {
      const earlyNodes = db.query<any>(
        "SELECT data FROM nodes WHERE trace_id = ? ORDER BY start_time ASC LIMIT 10",
        [trace.id],
      );

      // Pull the root span name (OTel span name) from the first node
      if (earlyNodes.length > 0) {
        const firstData =
          typeof earlyNodes[0].data === "string"
            ? JSON.parse(earlyNodes[0].data)
            : earlyNodes[0].data;
        spanName = firstData?.raw?.name ?? "";
      }
      for (const nodeRow of earlyNodes) {
        const data = typeof nodeRow.data === "string" ? JSON.parse(nodeRow.data) : nodeRow.data;
        const attrs = data?.raw?.attributes ?? {};

        // Try all candidate attributes that may hold the user prompt
        const candidates = [
          attrs["gen_ai.prompt.0.content"],
          attrs["gen_ai.prompt"],
          attrs["ai.prompt"],
          attrs["ai.prompt.messages"],
          attrs["input.value"],
        ];

        let found = false;
        for (const candidate of candidates) {
          if (!candidate) continue;
          const str = String(candidate).trim();

          // Plain string — use directly
          if (!str.startsWith("{") && !str.startsWith("[")) {
            description = str.slice(0, 200);
            found = true;
            break;
          }

          // JSON-encoded prompt — parse and extract the first user message text
          try {
            const parsed = JSON.parse(str);
            // Handle both {"messages":[...]} and [...] shapes
            const msgs: any[] = Array.isArray(parsed)
              ? parsed
              : Array.isArray(parsed?.messages)
              ? parsed.messages
              : [];

            // Prefer user role; fall back to any role with text content
            const target = msgs.find((m: any) => m.role === "user") ?? msgs[0];
            if (!target) continue;

            const content = target.content;
            if (typeof content === "string" && content) {
              description = content.slice(0, 200);
              found = true;
              break;
            }
            if (Array.isArray(content)) {
              const textPart = content.find((p: any) => p.type === "text");
              if (textPart?.text) {
                description = String(textPart.text).slice(0, 200);
                found = true;
                break;
              }
            }
          } catch {}
        }

        if (found) break;
      }
    } catch {}

    return {
      id: trace.id,
      projectName: trace.project_name ?? trace.projectName ?? "default",
      name: spanName,
      description,
      status: trace.status,
      startTime: trace.start_time ?? trace.startTime,
      endTime: trace.end_time ?? trace.endTime,
      cost: trace.rollupCost,
      nodeCount: trace.rollupNodes,
    };
  });

  return { traces: enhancedTraces, total, limit, offset };
}

/**
 * Build the edge list for a trace: primary source is the edges table, with a
 * cross-batch fallback that derives any missing parent→child edge from the
 * parentRunId stored on each node. OTLP spans can flush in any order, so a child
 * may arrive before its parent and the FK-constrained edge insert can fail
 * silently — parentRunId is always written, so we recover here at read time.
 */
function buildEdges(traceId: string, runIdToNodeId: Map<string, string>, nodes: any[]): FlowEdge[] {
  const edges: FlowEdge[] = EdgeModel.findByTraceId(traceId)
    .map((edge: any) => {
      const source = runIdToNodeId.get(edge.fromNode);
      const target = runIdToNodeId.get(edge.toNode);
      if (!source || !target) return null;
      return { id: edge.id as string, source, target, type: "smoothstep", animated: false };
    })
    .filter((e): e is FlowEdge => e !== null);

  const seen = new Set(edges.map((e) => `${e.source}→${e.target}`));
  for (const node of nodes) {
    if (!node.parentRunId) continue;
    const parentNodeId = runIdToNodeId.get(node.parentRunId);
    if (!parentNodeId) continue;
    const key = `${parentNodeId}→${node.id}`;
    if (!seen.has(key)) {
      edges.push({ id: `derived-${parentNodeId}-${node.id}`, source: parentNodeId, target: node.id, type: "smoothstep", animated: false });
      seen.add(key);
    }
  }
  return edges;
}

/** Get a single trace with enhanced nodes, edges and stats; null if not found. */
export function getTraceDetail(traceId: string) {
  const trace = TraceModel.findById(traceId);
  if (!trace) return null;

  const nodes = NodeModel.findByTraceId(traceId).map((node) => {
    const data = typeof node.data === "string" ? JSON.parse(node.data) : node.data;
    // Single source of truth: the verbatim span lives in data.raw; display
    // fields are derived from it at read time (see otel/derive.ts).
    const raw: RawSpan | undefined = data?.raw;
    const display = raw
      ? deriveDisplay(raw, node.type as AxonNodeType)
      : { prompts: [], response: "", reasoning: "" };
    return {
      id: node.id,
      runId: node.runId,
      parentRunId: node.parentRunId,
      type: node.type,
      status: node.status,
      startTime: node.startTime,
      endTime: node.endTime,
      model: node.model || "unknown",
      cost: node.cost || 0,
      latency: node.latency || 0,
      tokens: typeof node.tokens === "string" ? JSON.parse(node.tokens) : node.tokens,
      prompts: display.prompts,
      response: display.response,
      reasoning: display.reasoning,
      toolName: display.toolName || "",
      toolInput: display.toolInput || "",
      toolOutput: display.toolOutput || "",
      chainName: display.chainName || "",
      chainInputs: display.inputs || "",
      chainOutputs: display.outputs || "",
      agentActions: display.agentActions || [],
      error: node.error,
      // Verbatim OTEL span for the Raw inspector + Copy-JSON.
      raw: raw ?? null,
      metadata: raw?.attributes ?? {},
      createdAt: new Date(node.createdAt),
    };
  });

  const runIdToNodeId = new Map(nodes.map((n) => [n.runId, n.id]));
  const edges = buildEdges(traceId, runIdToNodeId, nodes);

  const sortedNodes = nodes.sort((a, b) => a.startTime - b.startTime);
  const enhancedNodes = sortedNodes.map((node, index) => {
    const position = calculateNodePosition(index);
    return {
      id: node.id,
      label: generateNodeLabel(node, index),
      type: node.type,
      status: node.status,
      cost: calculateCost(node),
      latency: node.latency || 0,
      tokens: node.tokens
        ? {
            input: node.tokens.input || 0,
            output: node.tokens.output || 0,
            total: node.tokens.total || (node.tokens.input || 0) + (node.tokens.output || 0),
          }
        : estimateTokensFromContent(node),
      timestamp: node.startTime,
      startTime: node.startTime,
      endTime: node.endTime,
      x: position.x,
      y: position.y,
      prompts: node.prompts,
      response: node.response,
      reasoning: node.reasoning,
      model: node.model || "unknown",
      toolName: node.toolName,
      toolInput: node.toolInput,
      toolOutput: node.toolOutput,
      chainName: node.chainName || node.metadata?.chainName || "unknown",
      chainInputs: node.chainInputs,
      chainOutputs: node.chainOutputs,
      agentActions: node.agentActions,
      parentRunId: node.parentRunId,
      error: node.error,
      // Verbatim OTEL span for the Raw inspector + Copy-JSON.
      raw: node.raw,
    };
  });

  // Normalize snake_case trace columns to the camelCase shape the dashboard reads.
  const t: any = trace;
  const startTime = t.start_time ?? t.startTime;
  const endTime = t.end_time ?? t.endTime;
  const project = t.project_name ?? t.projectName ?? "default";
  const latency =
    startTime != null ? (endTime ?? Date.now()) - startTime : 0;
  const totalCost = nodes.reduce((sum, node) => sum + (node.cost || 0), 0);

  return {
    trace: {
      id: t.id,
      projectName: project,
      project,
      status: t.status,
      startTime,
      endTime,
      timestamp: startTime,
      nodeCount: t.total_nodes ?? nodes.length,
      cost: totalCost,
      latency,
      description: generateTraceDescription(trace, nodes),
    },
    nodes: enhancedNodes,
    edges,
    stats: {
      totalNodes: nodes.length,
      totalCost,
      totalLatency: latency,
      llmCount: nodes.filter((n) => n.type.includes("llm")).length,
      toolCount: nodes.filter((n) => n.type.includes("tool")).length,
      chainCount: nodes.filter((n) => n.type.includes("chain")).length,
      errorCount: nodes.filter((n) => n.status === "error").length,
    },
  };
}

/** Get a trace's nodes in flat event format; null if the trace is not found. */
export function getTraceEvents(traceId: string) {
  const trace = TraceModel.findById(traceId);
  if (!trace) return null;

  return NodeModel.findByTraceId(traceId).map((node) => ({
    eventId: node.runId,
    traceId,
    type: node.type,
    status: node.status,
    timestamp: node.startTime,
    cost: node.cost,
    latency: node.latency,
    tokens: node.tokens,
    data: node.data,
  }));
}

/** Aggregate statistics across all traces, computed in SQL (no row cap). */
export function getStats() {
  const traceAgg = db.get<any>(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN status = 'complete' THEN 1 ELSE 0 END), 0) AS completed,
            COALESCE(SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END), 0) AS running,
            COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS failed
     FROM traces`,
  );
  const nodeAgg = db.get<any>(
    "SELECT COALESCE(SUM(cost), 0) AS totalCost, COUNT(*) AS totalNodes FROM nodes",
  );

  const totalTraces = traceAgg?.total ?? 0;
  const totalCost = nodeAgg?.totalCost ?? 0;
  const totalNodes = nodeAgg?.totalNodes ?? 0;

  return {
    totalTraces,
    completedTraces: traceAgg?.completed ?? 0,
    runningTraces: traceAgg?.running ?? 0,
    failedTraces: traceAgg?.failed ?? 0,
    totalCost,
    totalNodes,
    averageCostPerTrace: totalTraces > 0 ? totalCost / totalTraces : 0,
    averageNodesPerTrace: totalTraces > 0 ? totalNodes / totalTraces : 0,
  };
}

/** Per-project rollup (trace count, cost, last activity), computed in SQL. */
export function getProjects() {
  const rows = db.query<any>(
    `SELECT t.project_name AS name,
            COUNT(DISTINCT t.id) AS traceCount,
            COALESCE(SUM(n.cost), 0) AS totalCost,
            MAX(t.start_time) AS lastActivity
     FROM traces t
     LEFT JOIN nodes n ON n.trace_id = t.id
     GROUP BY t.project_name
     ORDER BY lastActivity DESC`,
  );

  return rows.map((row) => ({
    name: row.name || "default",
    traceCount: row.traceCount,
    totalCost: row.totalCost,
    lastActivity: row.lastActivity,
  }));
}
