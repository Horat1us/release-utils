import test from "node:test";
import assert from "node:assert/strict";

import { buildPayload } from "../../notify/format.mjs";

const render = (context) => buildPayload(
    { status: "success", project: "example-api", ...context },
    { silentMode: "non-prod", tags: "", releaseType: "backend", environment: "production" },
).text.split("\n\n");
const ciLine = (run) => render({ run }).at(-1);

const runCases = [
    ["a run with a number and a duration", { label: "CI", url: "https://ci.example.com/7", number: "7", durationMs: 134_000 }, '<a href="https://ci.example.com/7">CI #7</a> (2m 14s)'],
    ["a run with a number only", { label: "CI", url: "https://ci.example.com/7", number: "7" }, '<a href="https://ci.example.com/7">CI #7</a>'],
    ["a run with a duration only", { label: "CI", url: "https://ci.example.com/7", durationMs: 42_000 }, '<a href="https://ci.example.com/7">CI</a> (42s)'],
    ["a run with the label only", { label: "CI", url: "https://ci.example.com/7" }, '<a href="https://ci.example.com/7">CI</a>'],
    ["a run with a provider", { provider: "AWS", label: "CodeBuild", url: "https://ci.example.com/2847", number: "2847", durationMs: 134_000 }, 'AWS <a href="https://ci.example.com/2847">CodeBuild #2847</a> (2m 14s)'],
    ["a CodePipeline run", { provider: "AWS", label: "CodePipeline", url: "https://ci.example.com/pipeline", durationMs: 302_000 }, 'AWS <a href="https://ci.example.com/pipeline">CodePipeline</a> (5m 2s)'],
    ["a GitHub Actions run", { label: "GitHub Actions", url: "https://ci.example.com/142", number: "142" }, '<a href="https://ci.example.com/142">GitHub Actions #142</a>'],
    ["escaped provider, label, number and url", { provider: "A&B", label: "<Build>", url: "https://ci.example.com/?a=1&b=2", number: "1<2" }, 'A&amp;B <a href="https://ci.example.com/?a=1&amp;b=2">&lt;Build&gt; #1&lt;2</a>'],
];
for (const [name, run, expected] of runCases) {
    test(`buildPayload renders ${name}`, () => {
        assert.equal(ciLine(run), expected);
    });
}

test("buildPayload renders no run item without a url", () => {
    assert.deepEqual(render({ run: { label: "CI", number: "7", durationMs: 1000 } }), ["✅ <b>example-api</b>", "#example_api\n#success · #backend · #production"]);
});

test("buildPayload renders the run first on the CI line", () => {
    const text = render({
        run: { label: "CI", url: "https://ci.example.com/7" }, repoUrl: "https://github.com/example-org/example-api",
        headCommit: "2".repeat(40), prevCommit: "1".repeat(40),
    }).at(-1);
    assert.equal(text, `<a href="https://ci.example.com/7">CI</a> · <a href="https://github.com/example-org/example-api/compare/${"1".repeat(40)}...${"2".repeat(40)}">Diff</a>`);
});

const stepCases = [
    ["failed shows the step after the header", "failed", "Build / Deploy", ["🛑 <b>example-api</b>", "Failed at <b>Build / Deploy</b>"]],
    ["failed escapes the step", "failed", "<Deploy> & \"test\"", ["🛑 <b>example-api</b>", "Failed at <b>&lt;Deploy&gt; &amp; &quot;test&quot;</b>"]],
    ["failed without a step shows no line", "failed", undefined, ["🛑 <b>example-api</b>"]],
    ["success ignores the step", "success", "Deploy", ["✅ <b>example-api</b>"]],
    ["cancelled ignores the step", "cancelled", "Deploy", ["⏹️ <b>example-api</b>"]],
    ["superseded ignores the step", "superseded", "Deploy", ["⏭️ <b>example-api</b>"]],
];
for (const [name, status, failedStep, expected] of stepCases) {
    test(`buildPayload with failedStep: ${name}`, () => {
        assert.deepEqual(render({ status, failedStep }).slice(0, expected.length), expected);
        assert.equal(render({ status, failedStep }).length, expected.length + 1);
    });
}
