import test from "node:test";
import assert from "node:assert/strict";

import { buildPayload, toHashtag } from "../../notify/format.mjs";

const build = (context, config = {}) => buildPayload({ isSucceed: true, project: "org/repo", ...context }, { silentMode: "non-prod", tags: "", releaseType: "web", ...config });
const lines = (context, config) => build(context, config).text.split("\n");
const COMMIT = { commitUrl: "https://github.com/org/repo/commit/a1b2c3d4e5f6", author: "Author", commitMessage: "test commit" };

test("toHashtag turns a name into one hashtag, or null when it cannot be one", () => {
    const cases = [
        ["example-org/personal-area", "#example_org_personal_area"],
        ["#Hotfix", "#hotfix"],
        ["  Jane   Doe ", "#jane_doe"],
        ["Олена Петренко", "#олена_петренко"],
        ["Йосип".normalize("NFD"), "#йосип"],
        ["--a__b..", "#a_b"],
        ["1.4.2", "#1_4_2"],
        ["2024", null],
        ["-/-", null],
        ["", null],
    ];
    for (const [input, expected] of cases) {
        assert.equal(toHashtag(input), expected, input);
    }
});

test("buildPayload renders a single-line commit, escaping HTML", () => {
    const { text } = build({
        isSucceed: false,
        project: "example-org/personal-area",
        commitUrl: "https://github.com/example-org/personal-area/commit/a1b2c3d4e5f6",
        author: "Jane Doe",
        commitMessage: "fix: handle <empty> callback\r\n",
    }, { releaseType: "android", environment: "test" });

    assert.equal(text, [
        "🛑 #failed · <b>#example_org_personal_area</b>",
        "🤖 #android · 🧪 #test",
        `<a href="https://github.com/example-org/personal-area/commit/a1b2c3d4e5f6">a1b2c3d</a> · 👤 #jane_doe`,
        "fix: handle &lt;empty&gt; callback",
    ].join("\n"));
});

test("buildPayload renders a multi-line commit with a version and the CodeBuild link", () => {
    const { text } = build({
        project: "org-site-release",
        version: "1.4.2",
        commitUrl: "https://github.com/example-org/site/commit/f00dbabe12345678",
        author: "Jane Doe",
        commitMessage: "fix(payments): guard callback\r\n\r\nEmpty body & no signature.\r\n",
        buildNumber: "42",
        buildUrl: "https://console.aws.amazon.com/codebuild/42",
    }, { releaseType: "web", environment: "production" });

    assert.equal(text, [
        "✅ #success · <b>#org_site_release</b> <code>1.4.2</code>",
        "🌐 #web · 🚀 #production",
        `<a href="https://github.com/example-org/site/commit/f00dbabe12345678">f00dbab</a> · 👤 #jane_doe`,
        "fix(payments): guard callback",
        "<blockquote expandable>Empty body &amp; no signature.</blockquote>",
        `AWS <a href="https://console.aws.amazon.com/codebuild/42">CodeBuild #42</a>`,
    ].join("\n"));
});

test("buildPayload omits the commit link when the hash or the URL is missing", () => {
    for (const context of [
        { ...COMMIT, commitUrl: "https://github.com/org/repo/commit/123" },
        { ...COMMIT, commitUrl: undefined, shortCommit: "a1b2c3d" },
    ]) {
        const { text } = build(context);
        assert.match(text, /\n👤 #author\ntest commit$/);
        assert.doesNotMatch(text, /<a /);
    }
});

test("buildPayload takes the hash from the commit URL when it has one", () => {
    assert.match(lines({ ...COMMIT, shortCommit: "ffffffffff" })[2], />a1b2c3d<\/a>/);
    assert.match(lines({ ...COMMIT, commitUrl: "https://example.com/c/1", shortCommit: "ffffffffff" })[2], />fffffff<\/a>/);
});

test("buildPayload shows the author and the project as plain text when they cannot be a hashtag", () => {
    for (const [author, expected] of [["42", "👤 42"], ["<>", "👤 &lt;&gt;"]]) {
        assert.equal(lines({ ...COMMIT, author })[2].split(" · ").at(-1), expected);
    }
    assert.equal(lines({ project: "2024" })[0], "✅ #success · <b>2024</b>");
});

test("buildPayload shows the actor after the author, unless it is the author", () => {
    const commitLine = (actor, author = "Jane Doe") => lines({ ...COMMIT, author }, { actor })[2].split(" · ").slice(1).join(" · ");
    assert.equal(commitLine("jdoe"), "👤 #jane_doe · ▶️ #jdoe");
    assert.equal(commitLine("<bot>", "42"), "👤 42 · ▶️ #bot");
    assert.equal(commitLine("42", null), "▶️ 42");
    assert.equal(commitLine("jane-doe"), "👤 #jane_doe");
    assert.equal(commitLine(undefined), "👤 #jane_doe");
});

test("buildPayload prefers the configured project and adds custom tags without duplicates", () => {
    const [header, facets] = lines({ project: "from-context" }, {
        project: "org-site-release", releaseType: "web", environment: "production",
        tags: "Hotfix,#hotfix web, production 2024 Release-Candidate #success org_site_release",
    });
    assert.equal(header, "✅ #success · <b>#org_site_release</b>");
    assert.equal(lines({}, { releaseType: "package" })[1], "📦 #package");
    assert.equal(facets, "🌐 #web · 🚀 #production · #hotfix · #release_candidate");
});

test("buildPayload shows the branch before the author, and the tag as the version unless there is one", () => {
    assert.equal(lines({ author: "Author", branch: "feat/<x>" })[2], "<code>feat/&lt;x&gt;</code> · 👤 #author");
    assert.equal(lines({ author: "Author", tag: "v1.4.2" })[2], "👤 #author");

    for (const [context, version] of [
        [{ tag: "v1.4.2" }, " <code>v1.4.2</code>"],
        [{ tag: "v1.4.2", version: "1.5.0" }, " <code>1.5.0</code>"],
        [{ branch: "v1.4.2" }, ""],
    ]) {
        assert.match(lines(context)[0], new RegExp(`</b>${version}$`));
    }
});

test("buildPayload adds the build duration to the CodeBuild link", () => {
    const codeBuild = { buildNumber: "42", buildUrl: "https://example.com/?a=1&b=2" };
    for (const [durationMs, duration] of [[42_000, " (42s)"], [134_000, " (2m 14s)"], [3_900_000, " (1h 5m)"], [undefined, ""]]) {
        assert.equal(lines({ ...codeBuild, durationMs }).at(-1), `AWS <a href="https://example.com/?a=1&amp;b=2">CodeBuild #42</a>${duration}`);
    }
});

test("buildPayload links the GitHub Actions run", () => {
    const link = `<a href="https://github.example.com/org/repo/actions/runs/1">GitHub Actions`;
    const runUrl = "https://github.example.com/org/repo/actions/runs/1";
    assert.equal(lines({ runUrl, runNumber: "128" }).at(-1), `${link} #128</a>`);
    assert.equal(lines({ runUrl }).at(-1), `${link}</a>`);
});

test("buildPayload adds a Diff link only when the previous commit is known and differs", () => {
    const prev = "1".repeat(40);
    const curr = "2".repeat(40);
    const diff = (prevCommit) => lines({ ...COMMIT, repoUrl: "https://github.com/org/repo", headCommit: curr, prevCommit }).at(-1);
    assert.equal(diff(prev), `<a href="https://github.com/org/repo/compare/${prev}...${curr}">Diff</a>`);
    assert.equal(lines({ buildNumber: "42", buildUrl: "https://example.com/42", repoUrl: "https://github.com/org/repo", headCommit: curr, prevCommit: prev }).at(-1),
        `AWS <a href="https://example.com/42">CodeBuild #42</a> · <a href="https://github.com/org/repo/compare/${prev}...${curr}">Diff</a>`);
    for (const skipped of ["0".repeat(40), curr, undefined]) {
        assert.equal(diff(skipped), "test commit");
    }
});

test("buildPayload sends silently by mode, outcome and environment", () => {
    // Columns: success on production, dev, test, staging, no environment; failure on dev. "S" = silent, "-" = loud.
    const outcomes = [[true, "production"], [true, "dev"], [true, "test"], [true, "staging"], [true, undefined], [false, "dev"]];
    const cases = [
        ["non-prod", "-SSS--"],
        ["never", "------"],
        ["on-success", "SSSSS-"],
        ["always", "SSSSSS"],
    ];
    for (const [silentMode, expected] of cases) {
        for (const [i, [isSucceed, environment]] of outcomes.entries()) {
            const payload = build({ isSucceed }, { silentMode, environment });
            assert.equal(payload.disable_notification, expected[i] === "S" ? true : undefined, `${silentMode} ${isSucceed} ${environment}`);
        }
    }
});

test("buildPayload puts the release URL on an Open link or an Open button, or nowhere", () => {
    const releaseUrl = (style) => ({ url: "https://example.com/?a=1&b=2", style });
    const link = build({ ...COMMIT, runUrl: "https://github.com/org/repo/actions/runs/7" }, { releaseUrl: releaseUrl("link") });
    assert.equal(link.text.split("\n").at(-1), `<a href="https://github.com/org/repo/actions/runs/7">GitHub Actions</a> · <a href="https://example.com/?a=1&amp;b=2">Open</a>`);
    assert.equal(link.reply_markup, undefined);

    const button = build(COMMIT, { releaseUrl: releaseUrl("button") });
    assert.deepEqual(button.reply_markup, { inline_keyboard: [[{ text: "Open ↗", url: "https://example.com/?a=1&b=2" }]] });
    assert.ok(!button.text.includes("example.com"));

    const none = build(COMMIT);
    assert.ok(!none.text.includes(">Open<"));
    assert.equal(none.reply_markup, undefined);
});
