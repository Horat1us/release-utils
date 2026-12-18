import test from "node:test";
import assert from "node:assert/strict";
import { buildPayload } from "../../notify/format.mjs";

const fromSha = "a".repeat(40);
const toSha = "b".repeat(40);
const context = {
    status: "success", project: "example-api", version: "v2",
    commitMessage: "single commit", repoUrl: "https://github.com/example-org/example-api",
    prevCommit: "c".repeat(40), headCommit: toSha,
    run: { label: "GitHub Actions", url: "https://example.org", number: 42 },
};
const render = changes => buildPayload({ ...context, changes }, { environment: "production" }).text;
const range = (...entries) => ({
    from: "v1", fromSha, toSha, total: entries.length, truncated: false,
    commits: entries.map(entry => ({ sha: toSha, ...entry })),
});

test("one section per change with breaking changes first and internals counted", () => {
    const changes = range(
        { type: "feat", scope: "api", description: "list items", refs: ["#61"] },
        { type: "perf", description: "load faster" },
        { type: "fix", description: "retry" },
        { type: "docs", breaking: true, description: "drop v1", breakingNote: "Use v2" },
        { type: "revert", description: "restore" },
        { type: "unknown", description: "unknown" },
        { description: "legacy" },
        ...["chore", "ci", "test", "build", "docs", "refactor", "style"].map(type => ({ type, description: "hidden" })),
    );
    const message = render(JSON.stringify(changes));
    assert.ok(message.includes(`1 breaking change · 1 feature · 1 fix · 1 improvement · 3 other changes · since v1
<blockquote expandable><b>⚠️ Breaking changes</b>
• Drop v1
<b>✨ Features</b>
• List items
<b>🐛 Fixes</b>
• Retry
<b>⚡ Improvements</b>
• Load faster
<b>Other changes</b>
• Legacy
• Unknown
• Restore
7 internal changes</blockquote>`));
    assert.doesNotMatch(message, /hidden|Use v2|#61|Diff|single commit/);
    assert.ok(message.includes(`/compare/${fromSha}...${toSha}">All changes</a>`));
});

test("only other changes use Changes and HTML is escaped", () => {
    const message = render(range({ description: "read <x> & y" }));
    assert.match(message, /<b>Changes<\/b>\n• Read &lt;x&gt; &amp; y/);
});

test("each section shows five oldest entries and the remainder", () => {
    const message = render(range(...["feat", "fix"].flatMap(type =>
        Array.from({ length: 7 }, (_, i) => ({ type, description: `${type} ${7 - i}` })))));
    assert.match(message, /• Feat 1\n• Feat 2\n• Feat 3\n• Feat 4\n• Feat 5\n  \+2 more features/);
    assert.match(message, /• Fix 5\n  \+2 more fixes/);
    assert.doesNotMatch(message, /• (Feat|Fix) [67]/);
});

test("200 retained changes use the truncated summary", () => {
    const changes = range(...Array(200).fill({ type: "feat", description: "add" }));
    const message = render({ ...changes, truncated: true, total: 220 });
    assert.match(message, /200\+ changes since v1/);
    assert.match(message, /\+195 more features/);
});

test("the quote shrinks before escaping to fit the whole message", () => {
    const message = render(range({ description: "&".repeat(5000) }));
    const parsed = message.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");
    assert.equal(parsed.length, 4096);
    assert.match(message, /&amp;…<\/blockquote>/);
    assert.match(message, /GitHub Actions #42/);
});

test("empty range omits the quote", () => {
    const message = render(range());
    assert.match(message, /No changes since v1/);
    assert.doesNotMatch(message, /blockquote/);
});

test("invalid JSON or shape warns and keeps the single commit", t => {
    const warn = t.mock.method(console, "warn", () => {});
    const original = render(undefined);
    assert.match(original, /single commit/);
    assert.equal(render("{"), original);
    assert.equal(render(range({ description: 5 })), original);
    assert.equal(warn.mock.callCount(), 2);
});
