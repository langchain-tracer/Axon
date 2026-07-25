/**
 * Database models and queries for SQLite
 */

import { db } from "./connection.js";
import { Trace, Node, Edge } from "../types/index.js";

/** Filters shared by TraceModel.list / listWithRollup / count. */
export interface TraceFilter {
  projectName?: string;
  status?: string;
  /** Only traces with start_time >= since (epoch ms). */
  since?: number;
  /** Only traces with start_time <= until (epoch ms). */
  until?: number;
}

function buildTraceWhere(filter: TraceFilter, alias = ""): { sql: string; params: any[] } {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  const clauses: string[] = [];
  const params: any[] = [];

  if (filter.projectName) {
    clauses.push(`${col("project_name")} = ?`);
    params.push(filter.projectName);
  }
  if (filter.status) {
    clauses.push(`${col("status")} = ?`);
    params.push(filter.status);
  }
  if (filter.since !== undefined) {
    clauses.push(`${col("start_time")} >= ?`);
    params.push(filter.since);
  }
  if (filter.until !== undefined) {
    clauses.push(`${col("start_time")} <= ?`);
    params.push(filter.until);
  }

  return { sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "", params };
}

export class TraceModel {
  /**
   * Create a new trace
   */
  static create(data: {
    id: string;
    projectName: string;
    startTime: number;
    metadata?: Record<string, any>;
  }): Trace {
    db.run(
      `INSERT INTO traces (id, project_name, start_time, status, metadata)
       VALUES (?, ?, ?, ?, ?)`,
      [
        data.id,
        data.projectName,
        data.startTime,
        "running",
        JSON.stringify(data.metadata || {})
      ]
    );

    return this.findById(data.id)!;
  }

  /**
   * Update trace
   */
  static update(
    traceId: string,
    data: {
      endTime?: number;
      status?: string;
      totalCost?: number;
      totalNodes?: number;
    }
  ): void {
    const fields: string[] = [];
    const values: any[] = [];

    if (data.endTime !== undefined) {
      fields.push("end_time = ?");
      values.push(data.endTime);
    }
    if (data.status) {
      fields.push("status = ?");
      values.push(data.status);
    }
    if (data.totalCost !== undefined) {
      fields.push("total_cost = ?");
      values.push(data.totalCost);
    }
    if (data.totalNodes !== undefined) {
      fields.push("total_nodes = ?");
      values.push(data.totalNodes);
    }

    if (fields.length === 0) return;

    values.push(traceId);

    db.run(`UPDATE traces SET ${fields.join(", ")} WHERE id = ?`, values);
  }

  /**
   * Get trace by ID
   */
  static findById(traceId: string): Trace | null {
    const row = db.get<any>("SELECT * FROM traces WHERE id = ?", [traceId]);

    if (!row) return null;

    return {
      ...row,
      metadata: row.metadata ? JSON.parse(row.metadata) : {},
      createdAt: new Date(row.created_at)
    };
  }

  /**
   * List traces (newest first). Supports filtering by project, status and
   * start-time range, plus limit/offset pagination.
   */
  static list(options: TraceFilter & { limit?: number; offset?: number }): Trace[] {
    const where = buildTraceWhere(options);
    let query = `SELECT * FROM traces${where.sql}`;
    const params: any[] = [...where.params];

    // rowid tiebreak keeps pagination stable when created_at collides.
    query += " ORDER BY created_at DESC, rowid DESC";

    if (options.limit !== undefined || options.offset !== undefined) {
      // SQLite requires LIMIT before OFFSET; -1 means "no limit".
      query += " LIMIT ? OFFSET ?";
      params.push(options.limit ?? -1, options.offset ?? 0);
    }

    const rows = db.query<any>(query, params);

    return rows.map((row) => ({
      ...row,
      metadata: row.metadata ? JSON.parse(row.metadata) : {},
      createdAt: new Date(row.created_at)
    }));
  }

  /**
   * List traces with per-trace cost and node-count rolled up in the same
   * query. Replaces the N+1 pattern of one extra nodes query per trace when
   * building the trace list.
   */
  static listWithRollup(
    options: TraceFilter & { limit?: number; offset?: number }
  ): Array<Trace & { rollupCost: number; rollupNodes: number }> {
    const where = buildTraceWhere(options, "t");
    const rows = db.query<any>(
      `SELECT t.*,
              COALESCE(SUM(n.cost), 0) AS rollup_cost,
              COUNT(n.id) AS rollup_nodes
       FROM traces t
       LEFT JOIN nodes n ON n.trace_id = t.id
       ${where.sql}
       GROUP BY t.id
       ORDER BY t.created_at DESC, t.rowid DESC
       LIMIT ? OFFSET ?`,
      [...where.params, options.limit ?? -1, options.offset ?? 0]
    );

    return rows.map((row) => ({
      ...row,
      rollupCost: row.rollup_cost ?? 0,
      rollupNodes: row.rollup_nodes ?? 0,
      metadata: row.metadata ? JSON.parse(row.metadata) : {},
      createdAt: new Date(row.created_at)
    }));
  }

  /**
   * Count traces matching the same filters as list() — the real total for
   * pagination, independent of the returned page size.
   */
  static count(filter: TraceFilter = {}): number {
    const where = buildTraceWhere(filter);
    const row = db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM traces${where.sql}`,
      where.params
    );
    return row?.n ?? 0;
  }
}

export class NodeModel {
  /**
   * Create a node
   */
  static create(node: Node): Node {
    db.run(
      `INSERT INTO nodes (
        id, trace_id, run_id, parent_run_id, type, status,
        start_time, end_time, data, model, cost, tokens, latency, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        node.id,
        node.traceId,
        node.runId,
        node.parentRunId || null,
        node.type,
        node.status,
        node.startTime,
        node.endTime || null,
        JSON.stringify(node.data),
        node.model || null,
        node.cost || null,
        node.tokens ? JSON.stringify(node.tokens) : null,
        node.latency || null,
        node.error || null
      ]
    );

    return this.findByRunId(node.runId)!;
  }

  /**
   * Update node
   */
  static update(runId: string, data: Partial<Node>): void {
    const fields: string[] = [];
    const values: any[] = [];

    if (data.status) {
      fields.push("status = ?");
      values.push(data.status);
    }
    if (data.endTime !== undefined) {
      fields.push("end_time = ?");
      values.push(data.endTime);
    }
    if (data.model !== undefined) {
      fields.push("model = ?");
      values.push(data.model);
    }
    if (data.cost !== undefined) {
      fields.push("cost = ?");
      values.push(data.cost);
    }
    if (data.tokens) {
      fields.push("tokens = ?");
      values.push(JSON.stringify(data.tokens));
    }
    if (data.latency !== undefined) {
      fields.push("latency = ?");
      values.push(data.latency);
    }
    if (data.error) {
      fields.push("error = ?");
      values.push(data.error);
    }
    if (data.data) {
      fields.push("data = ?");
      values.push(JSON.stringify(data.data));
    }

    if (fields.length === 0) return;

    values.push(runId);

    db.run(`UPDATE nodes SET ${fields.join(", ")} WHERE run_id = ?`, values);
  }

  /**
   * Get nodes for a trace
   */
  static findByTraceId(traceId: string): Node[] {
    const rows = db.query<any>(
      "SELECT * FROM nodes WHERE trace_id = ? ORDER BY start_time ASC",
      [traceId]
    );

    return rows.map((row) => ({
      id: row.id,
      traceId: row.trace_id,
      runId: row.run_id,
      parentRunId: row.parent_run_id,
      type: row.type,
      status: row.status,
      startTime: row.start_time,
      endTime: row.end_time,
      data: JSON.parse(row.data),
      model: row.model,
      cost: row.cost,
      tokens: row.tokens ? JSON.parse(row.tokens) : undefined,
      latency: row.latency,
      error: row.error,
      createdAt: new Date(row.created_at)
    }));
  }

  /**
   * Get node by run ID
   */
  static findByRunId(runId: string): Node | null {
    const row = db.get<any>("SELECT * FROM nodes WHERE run_id = ?", [runId]);

    if (!row) return null;

    return {
      ...row,
      data: JSON.parse(row.data),
      tokens: row.tokens ? JSON.parse(row.tokens) : undefined,
      createdAt: new Date(row.created_at)
    };
  }

  /**
   * Alias for findByRunId (for compatibility)
   */
  static getByRunId(runId: string): Node | null {
    return this.findByRunId(runId);
  }
}

export class EdgeModel {
  /**
   * Create an edge
   */
  static create(edge: {
    id: string;
    traceId: string;
    fromNode: string;
    toNode: string;
  }): Edge {
    db.run(
      `INSERT INTO edges (id, trace_id, from_node, to_node)
       VALUES (?, ?, ?, ?)`,
      [edge.id, edge.traceId, edge.fromNode, edge.toNode],
      { silent: true }
    );

    const row = db.get<any>("SELECT * FROM edges WHERE id = ?", [edge.id]);

    return {
      ...row!,
      createdAt: new Date(row!.created_at)
    };
  }

  /**
   * Get edges for a trace
   */
  static findByTraceId(traceId: string): Edge[] {
    const rows = db.query<any>("SELECT * FROM edges WHERE trace_id = ?", [
      traceId
    ]);

    return rows.map((row) => ({
      id: row.id,
      traceId: row.trace_id,
      fromNode: row.from_node,
      toNode: row.to_node,
      edgeType: row.edge_type || 'default',
      createdAt: new Date(row.created_at)
    }));
  }
}
