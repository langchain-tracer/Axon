/**
 * REST API router for querying traces.
 * Thin HTTP layer over the trace-view service.
 */

import { Router } from "express";
import {
  listTraces,
  getTraceDetail,
  getTraceEvents,
  getStats,
  getProjects,
} from "../services/trace-view.js";

export const tracesRouter = Router();

const TRACE_STATUSES = new Set(["running", "complete", "error"]);

function intParam(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : undefined;
}

function stringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * GET /api/traces - list traces.
 * Query params: ?project= ?status=running|complete|error ?since= ?until=
 * (epoch ms) ?limit= (default 50, max 200) ?offset=
 */
tracesRouter.get("/traces", (req, res) => {
  try {
    const status = stringParam(req.query.status);
    if (status && !TRACE_STATUSES.has(status)) {
      return res.status(400).json({
        error: "Invalid status",
        message: `status must be one of: ${[...TRACE_STATUSES].join(", ")}`,
      });
    }

    res.json(
      listTraces({
        project: stringParam(req.query.project),
        status,
        since: intParam(req.query.since),
        until: intParam(req.query.until),
        limit: intParam(req.query.limit),
        offset: intParam(req.query.offset),
      }),
    );
  } catch (error) {
    console.error("Error listing traces:", error);
    res.status(500).json({ error: "Failed to list traces", message: (error as Error).message });
  }
});

/** GET /api/traces/:traceId - full trace with enhanced nodes/edges/stats */
tracesRouter.get("/traces/:traceId", (req, res) => {
  try {
    const detail = getTraceDetail(req.params.traceId);
    if (!detail) return res.status(404).json({ error: "Trace not found" });
    res.json(detail);
  } catch (error) {
    console.error("Error getting trace:", error);
    res.status(500).json({ error: "Failed to get trace" });
  }
});

/** GET /api/traces/:traceId/events - flat event list for a trace */
tracesRouter.get("/traces/:traceId/events", (req, res) => {
  try {
    const events = getTraceEvents(req.params.traceId);
    if (!events) return res.status(404).json({ error: "Trace not found" });
    res.json({ events });
  } catch (error) {
    console.error("Error getting events:", error);
    res.status(500).json({ error: "Failed to get events" });
  }
});

/** GET /api/stats - overall statistics */
tracesRouter.get("/stats", (_req, res) => {
  try {
    res.json(getStats());
  } catch (error) {
    console.error("Error getting stats:", error);
    res.status(500).json({ error: "Failed to get stats" });
  }
});

/** GET /api/projects - per-project rollup */
tracesRouter.get("/projects", (_req, res) => {
  try {
    res.json({ projects: getProjects() });
  } catch (error) {
    console.error("Error getting projects:", error);
    res.status(500).json({ error: "Failed to get projects" });
  }
});
