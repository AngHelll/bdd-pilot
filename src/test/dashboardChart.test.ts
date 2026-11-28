import * as assert from "assert";
import { describe, it } from "node:test";
import {
  buildDashboardHistoryBars,
  renderDashboardHistoryChart,
} from "../core/results/dashboardChart";

describe("dashboardChart", () => {
  it("draws the newest run on the right with pass, fail, then skip", () => {
    const bars = buildDashboardHistoryBars([
      { passed: 2, failed: 2, skipped: 0 },
      { passed: 0, failed: 1, skipped: 0 },
      { passed: 1, failed: 0, skipped: 0 },
    ]);
    assert.strictEqual(bars.length, 3);
    assert.strictEqual(bars[0]?.passed, 1);
    assert.strictEqual(bars[2]?.passed, 2);
    assert.strictEqual(bars[2]?.heightFraction, 1);
    assert.strictEqual(bars[0]?.heightFraction, 0.25);
    assert.deepStrictEqual(
      bars[2]?.segments.map((segment) => segment.kind),
      ["pass", "fail"],
    );
    const mixed = buildDashboardHistoryBars([{ passed: 1, failed: 1, skipped: 1 }]);
    assert.deepStrictEqual(
      mixed[0]?.segments.map((segment) => segment.kind),
      ["pass", "fail", "skip"],
    );
  });

  it("marks a run with no counts instead of hiding it", () => {
    const bars = buildDashboardHistoryBars([
      { passed: 2, failed: 0, skipped: 0 },
      { passed: 0, failed: 0, skipped: 0 },
    ]);
    assert.strictEqual(bars[0]?.heightFraction, 0);
    assert.deepStrictEqual(bars[0]?.segments, []);
    const svg = renderDashboardHistoryChart(bars, "Last 2 runs", () => "counts");
    assert.match(svg, /data-kind="empty"/);
    assert.match(svg, /data-count="0"/);
    assert.match(svg, /data-count="2"/);
    assert.match(svg, /width="44"/);
    assert.match(svg, /preserveAspectRatio="xMinYMid meet"/);
    assert.doesNotMatch(svg, /preserveAspectRatio="none"/);
    assert.match(svg, /role="img"/);
    assert.doesNotMatch(svg, /<button/);
  });

  it("draws a canceled run as a muted mark and keeps the counts out of a pass segment", () => {
    const bars = buildDashboardHistoryBars([
      { passed: 3, failed: 0, skipped: 0 },
      { passed: 1, failed: 4, skipped: 2, status: "canceled" },
    ]);
    const canceled = bars[0];
    assert.strictEqual(canceled?.canceled, true);
    assert.deepStrictEqual(canceled?.segments, []);
    assert.strictEqual(canceled?.passed, 1);
    assert.strictEqual(bars[1]?.segments[0]?.kind, "pass");
    assert.strictEqual(bars[1]?.heightFraction, 1);
    const svg = renderDashboardHistoryChart(bars, "Last 2 runs", (bar) =>
      bar.canceled ? `Canceled · ${bar.passed} passed, ${bar.failed} failed, ${bar.skipped} skipped` : "ok",
    );
    assert.match(svg, /data-kind="canceled"/);
    assert.match(svg, /Canceled · 1 passed, 4 failed, 2 skipped/);
    assert.doesNotMatch(svg, /data-kind="fail"/);
    const canceledLabel = svg.split("data-kind=\"canceled\"")[0] ?? "";
    assert.match(canceledLabel, /fill="var\(--pilot-muted\)"/);
    assert.match(svg, /data-kind="pass"/);
  });

  it("renders nothing when there are no bars", () => {
    assert.strictEqual(renderDashboardHistoryChart([], "Last 0 runs", () => ""), "");
  });
});
