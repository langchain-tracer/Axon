import { describe, it, expect, beforeAll } from "vitest";

// Point the singleton connection at an in-memory DB before it is imported.
process.env.DATABASE_PATH = ":memory:";

const { initializeSchema } = await import("../database/schema.js");
const { TraceModel, NodeModel } = await import("../database/models.js");
const { listTraces, getStats, getProjects } = await import("./trace-view.js");

function seedTrace(opts: {
  id: string;
  project: string;
  startTime: number;
  status: "running" | "complete" | "error";
  nodeCosts?: (number | null)[];
}) {
  TraceModel.create({ id: opts.id, projectName: opts.project, startTime: opts.startTime });
  if (opts.status !== "running") {
    TraceModel.update(opts.id, { status: opts.status, endTime: opts.startTime + 100 });
  }
  (opts.nodeCosts ?? []).forEach((cost, i) => {
    NodeModel.create({
      id: `${opts.id}-n${i}`,
      traceId: opts.id,
      runId: `${opts.id}-run${i}`,
      type: "llm",
      status: "complete",
      startTime: opts.startTime + i,
      data: {},
      cost: cost ?? undefined,
    } as any);
  });
}

beforeAll(() => {
  initializeSchema();
  // Inserted oldest→newest; list order (created_at DESC, rowid DESC) is the reverse.
  seedTrace({ id: "t1", project: "alpha", startTime: 1000, status: "complete", nodeCosts: [0.5, 0.25] });
  seedTrace({ id: "t2", project: "alpha", startTime: 2000, status: "running", nodeCosts: [null] });
  seedTrace({ id: "t3", project: "beta", startTime: 3000, status: "error" });
  seedTrace({ id: "t4", project: "beta", startTime: 4000, status: "complete", nodeCosts: [1.0] });
  seedTrace({ id: "t5", project: "alpha", startTime: 5000, status: "complete" });
});

describe("TraceModel.count", () => {
  it("counts all traces with no filter", () => {
    expect(TraceModel.count()).toBe(5);
  });

  it("filters by status, project and date range", () => {
    expect(TraceModel.count({ status: "complete" })).toBe(3);
    expect(TraceModel.count({ status: "error" })).toBe(1);
    expect(TraceModel.count({ projectName: "alpha" })).toBe(3);
    expect(TraceModel.count({ since: 3000 })).toBe(3);
    expect(TraceModel.count({ since: 2000, until: 4000 })).toBe(3);
    expect(TraceModel.count({ projectName: "alpha", status: "complete" })).toBe(2);
  });
});

describe("TraceModel.list pagination", () => {
  it("pages newest-first with stable ordering", () => {
    const ids = (offset: number) =>
      TraceModel.list({ limit: 2, offset }).map((t: any) => t.id);
    expect(ids(0)).toEqual(["t5", "t4"]);
    expect(ids(2)).toEqual(["t3", "t2"]);
    expect(ids(4)).toEqual(["t1"]);
  });

  it("supports offset without limit", () => {
    expect(TraceModel.list({ offset: 3 }).map((t: any) => t.id)).toEqual(["t2", "t1"]);
  });
});

describe("TraceModel.listWithRollup", () => {
  it("rolls up cost and node count in the main query", () => {
    const byId = new Map(
      TraceModel.listWithRollup({}).map((t) => [t.id, t]),
    );
    expect(byId.get("t1")).toMatchObject({ rollupCost: 0.75, rollupNodes: 2 });
    expect(byId.get("t2")).toMatchObject({ rollupCost: 0, rollupNodes: 1 });
    expect(byId.get("t3")).toMatchObject({ rollupCost: 0, rollupNodes: 0 });
    expect(byId.get("t4")).toMatchObject({ rollupCost: 1.0, rollupNodes: 1 });
  });
});

describe("listTraces service", () => {
  it("returns the real total alongside the page", () => {
    const res = listTraces({ limit: 2 });
    expect(res.traces).toHaveLength(2);
    expect(res.total).toBe(5);
    expect(res.limit).toBe(2);
    expect(res.offset).toBe(0);
  });

  it("applies status and since filters to page and total", () => {
    const res = listTraces({ status: "complete", since: 2000 });
    expect(res.traces.map((t: any) => t.id)).toEqual(["t5", "t4"]);
    expect(res.total).toBe(2);
  });

  it("clamps limit into [1, 200]", () => {
    expect(listTraces({ limit: 9999 }).limit).toBe(200);
    expect(listTraces({ limit: 0 }).limit).toBe(1);
    expect(listTraces({ limit: -5, offset: -3 })).toMatchObject({ limit: 1, offset: 0 });
  });

  it("shapes rows for the dashboard (cost + nodeCount from rollup)", () => {
    const t1 = listTraces({}).traces.find((t: any) => t.id === "t1");
    expect(t1).toMatchObject({
      projectName: "alpha",
      status: "complete",
      cost: 0.75,
      nodeCount: 2,
    });
  });
});

describe("getStats", () => {
  it("aggregates in SQL across all traces and nodes", () => {
    expect(getStats()).toMatchObject({
      totalTraces: 5,
      completedTraces: 3,
      runningTraces: 1,
      failedTraces: 1,
      totalCost: 1.75,
      totalNodes: 4,
      averageCostPerTrace: 0.35,
      averageNodesPerTrace: 0.8,
    });
  });
});

describe("getProjects", () => {
  it("rolls up per-project count, cost and last activity", () => {
    const byName = new Map(getProjects().map((p: any) => [p.name, p]));
    expect(byName.get("alpha")).toMatchObject({ traceCount: 3, totalCost: 0.75, lastActivity: 5000 });
    expect(byName.get("beta")).toMatchObject({ traceCount: 2, totalCost: 1.0, lastActivity: 4000 });
  });
});
