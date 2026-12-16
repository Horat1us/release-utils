import test from "node:test";
import assert from "node:assert/strict";

import { buildPayload, toHashtag } from "../../notify/format.mjs";

const build = (context, config = {}) => buildPayload({ status: "success", project: "repo", ...context }, { silentMode: "non-prod", tags: "", releaseType: "web", ...config });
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

const release = { releaseUrl: { url: "https://example.com", style: "link" }, environment: "production" };
const deployment = { organization: "example-org", branch: "master", author: "developer", prevCommit: "1111111" };
const messageCases = [
    {
        name: "package release",
        context: {
            organization: "horat1us-oss", project: "release-utils", tag: "v5.2.0",
            commitMessage: "chore(release): 5.2.0 (#101)", author: "horat1us",
            commitUrl: "https://github.com/horat1us-oss/release-utils/commit/1b6b04f",
            repoUrl: "https://github.com/horat1us-oss/release-utils", prevCommit: "1111111",
            run: { label: "GitHub Actions", number: "142", url: "https://ci.example.com/142" },
        },
        config: { ...release, releaseType: "package", tags: "staged" },
        expected: [
            "✅ <b>release-utils</b> <code>v5.2.0</code>",
            "<blockquote expandable>chore(release): 5.2.0 (#101)</blockquote>",
            '<a href="https://github.com/horat1us-oss/release-utils/commit/1b6b04f">1b6b04f</a> · 👤 #horat1us',
            "#horat1us_oss · #release_utils\n#success · #package · #production · #staged",
            '<a href="https://ci.example.com/142">GitHub Actions #142</a> · <a href="https://github.com/horat1us-oss/release-utils/compare/1111111...1b6b04f">Diff</a> · <a href="https://example.com">Open ↗</a>',
        ],
    },
    {
        name: "production deployment",
        context: {
            ...deployment, project: "example-api", version: "2026.12.15",
            commitMessage: "fix(payment): handle duplicate payment callbacks\r\n\r\nPrevent processing the same transaction twice.\r\nAdd regression coverage for repeated callbacks.\r\n",
            commitUrl: "https://github.com/example-org/example-api/commit/a1b2c3d",
            repoUrl: "https://github.com/example-org/example-api",
            run: { provider: "AWS", label: "CodeBuild", number: "2847", url: "https://ci.example.com/2847", durationMs: 134000 },
        },
        config: { ...release, releaseType: "backend", actor: "maintainer" },
        expected: [
            "✅ <b>example-api</b> <code>2026.12.15</code>",
            "<blockquote expandable>fix(payment): handle duplicate payment callbacks\n\nPrevent processing the same transaction twice.\nAdd regression coverage for repeated callbacks.</blockquote>",
            '<code>master</code> · <a href="https://github.com/example-org/example-api/commit/a1b2c3d">a1b2c3d</a> · 👤 #developer · ▶️ #maintainer',
            "#example_org · #example_api\n#success · #backend · #production",
            'AWS <a href="https://ci.example.com/2847">CodeBuild #2847</a> (2m 14s) · <a href="https://github.com/example-org/example-api/compare/1111111...a1b2c3d">Diff</a> · <a href="https://example.com">Open ↗</a>',
        ],
    },
    {
        name: "failed test deployment",
        context: {
            ...deployment, status: "failed", project: "personal-area", branch: "develop", version: "2026.12.8",
            commitMessage: "feat(auth): introduce biometric authentication",
            commitUrl: "https://github.com/example-org/personal-area/commit/f3a42bc",
            repoUrl: "https://github.com/example-org/personal-area",
            run: { provider: "AWS", label: "CodeBuild", number: "1842", url: "https://ci.example.com/1842", durationMs: 48000 },
        },
        config: { releaseType: "web", environment: "test" },
        expected: [
            "🛑🧪 <b>personal-area</b> <code>2026.12.8</code>",
            "<blockquote expandable>feat(auth): introduce biometric authentication</blockquote>",
            '<code>develop</code> · <a href="https://github.com/example-org/personal-area/commit/f3a42bc">f3a42bc</a> · 👤 #developer',
            "#example_org · #personal_area\n#failed · #web · #test",
            'AWS <a href="https://ci.example.com/1842">CodeBuild #1842</a> (48s) · <a href="https://github.com/example-org/personal-area/compare/1111111...f3a42bc">Diff</a>',
        ],
    },
    {
        name: "mobile release",
        context: {
            ...deployment, project: "personal-area", version: "2.4.1",
            commitMessage: "feat(mobile): add push notification preferences",
            commitUrl: "https://github.com/example-org/personal-area/commit/12ab34c",
            repoUrl: "https://github.com/example-org/personal-area",
            run: { label: "GitHub Actions", number: "512", url: "https://ci.example.com/512" },
        },
        config: { ...release, releaseType: "android" },
        expected: [
            "✅ <b>personal-area</b> · Android <code>2.4.1</code>",
            "<blockquote expandable>feat(mobile): add push notification preferences</blockquote>",
            '<code>master</code> · <a href="https://github.com/example-org/personal-area/commit/12ab34c">12ab34c</a> · 👤 #developer',
            "#example_org · #personal_area\n#success · #android · #production",
            '<a href="https://ci.example.com/512">GitHub Actions #512</a> · <a href="https://github.com/example-org/personal-area/compare/1111111...12ab34c">Diff</a> · <a href="https://example.com">Open ↗</a>',
        ],
    },
    {
        name: "release without a version",
        context: { project: "App & Co", branch: "feat/<x>", commitUrl: COMMIT.commitUrl, commitMessage: "  fix: <x>\n\n    Привіт & 🌍" },
        config: { releaseType: "ios", environment: "dev" },
        expected: [
            "✅🛠️ <b>App &amp; Co</b> · iOS <code>feat/&lt;x&gt;</code>",
            "<blockquote expandable>  fix: &lt;x&gt;\n\n    Привіт &amp; 🌍</blockquote>",
            '<code>feat/&lt;x&gt;</code> · <a href="https://github.com/org/repo/commit/a1b2c3d4e5f6">a1b2c3d</a>',
            "#app_co\n#success · #ios · #dev",
        ],
    },
];

for (const { name, context, config, expected } of messageCases) {
    test("buildPayload renders " + name, () => {
        assert.equal(build(context, config).text, expected.join("\n\n"));
    });
}

test("forum routing leaves the message unchanged", () => {
    const config = { environment: "test", releaseType: "android" };
    const expected = build(COMMIT, config).text;
    for (const key of ["type.android", "test", "default"]) {
        const payload = build(COMMIT, { ...config, threadMap: new Map([[key, 42]]) });
        assert.equal(payload.message_thread_id, 42);
        assert.equal(payload.text, expected);
    }
});

test("buildPayload truncates before escaping without splitting a surrogate pair", () => {
    const prefix = "&".repeat(2998);
    const quote = (commitMessage) => build({ commitMessage }).text.split("\n\n")[1];
    assert.equal(quote(prefix + "🌍"), "<blockquote expandable>" + "&amp;".repeat(2998) + "🌍</blockquote>");
    assert.equal(quote(prefix + "🌍!"), "<blockquote expandable>" + "&amp;".repeat(2998) + "…</blockquote>");
});

test("buildPayload omits empty sections and falls back to the short hash", () => {
    const config = { releaseType: undefined, environment: "staging" };
    const context = { project: undefined, commitMessage: " \n", shortCommit: "a1b2c3d4" };
    assert.equal(build(context, config).text, "✅🔬 <code>a1b2c3d</code>\n\n#success · #staging");
    assert.equal(build({ project: "2024" }, { releaseType: undefined }).text, "✅ <b>2024</b>\n\n#success");
});

test("buildPayload omits the commit link when the hash or the URL is missing", () => {
    for (const context of [
        { ...COMMIT, commitUrl: "https://github.com/org/repo/commit/123" },
        { ...COMMIT, commitUrl: undefined, shortCommit: "a1b2c3d" },
    ]) {
        const { text } = build(context);
        assert.match(text, /\n\n👤 #author\n\n/);
        assert.doesNotMatch(text, /<a /);
    }
});

test("buildPayload takes the hash from the commit URL when it has one", () => {
    assert.match(lines({ ...COMMIT, shortCommit: "ffffffffff" })[4], />a1b2c3d<\/a>/);
    assert.match(lines({ ...COMMIT, commitUrl: "https://example.com/c/1", shortCommit: "ffffffffff" })[4], />fffffff<\/a>/);
});

test("buildPayload shows the author and the project as plain text when they cannot be a hashtag", () => {
    for (const [author, expected] of [["42", "👤 42"], ["<>", "👤 &lt;&gt;"]]) {
        assert.equal(lines({ ...COMMIT, author })[4].split(" · ").at(-1), expected);
    }
    assert.equal(lines({ project: "2024" })[0], "✅ <b>2024</b>");
});

test("buildPayload shows the actor after the author, unless it is the author", () => {
    const commitLine = (actor, author = "Jane Doe") => lines({ ...COMMIT, author }, { actor })[4].split(" · ").slice(1).join(" · ");
    assert.equal(commitLine("jdoe"), "👤 #jane_doe · ▶️ #jdoe");
    assert.equal(commitLine("<bot>", "42"), "👤 42 · ▶️ #bot");
    assert.equal(commitLine("42", null), "▶️ 42");
    assert.equal(commitLine("jane-doe"), "👤 #jane_doe");
    assert.equal(commitLine(undefined), "👤 #jane_doe");
});

test("buildPayload prefers the configured project and adds custom tags without duplicates", () => {
    const [header, , identity, facets] = lines({ project: "from-context" }, {
        organization: "Site", project: "org-site-release", releaseType: "web", environment: "production",
        tags: "Hotfix,#hotfix web, production 2024 Release-Candidate #success org_site_release SITE",
    });
    assert.equal(header, "✅ <b>org-site-release</b>");
    assert.equal(identity, "#site · #org_site_release");
    assert.equal(facets, "#success · #web · #production · #hotfix · #release_candidate");
});

test("buildPayload shows the branch before the author, and the tag as the version unless there is one", () => {
    assert.equal(lines({ author: "Author", branch: "feat/<x>" })[2], "<code>feat/&lt;x&gt;</code> · 👤 #author");
    assert.equal(lines({ author: "Author", tag: "v1.4.2" })[2], "👤 #author");

    for (const [context, version] of [
        [{ tag: "v1.4.2" }, " <code>v1.4.2</code>"],
        [{ tag: "v1.4.2", version: "1.5.0" }, " <code>1.5.0</code>"],
        [{ branch: "v1.4.2" }, " <code>v1.4.2</code>"],
    ]) {
        assert.match(lines(context)[0], new RegExp(`</b>${version}$`));
    }
});

test("buildPayload adds the build duration to the CodeBuild link", () => {
    const codeBuild = { provider: "AWS", label: "CodeBuild", number: "42", url: "https://example.com/?a=1&b=2" };
    for (const [durationMs, duration] of [[42_000, " (42s)"], [134_000, " (2m 14s)"], [3_900_000, " (1h 5m)"], [undefined, ""]]) {
        assert.equal(lines({ run: { ...codeBuild, durationMs } }).at(-1), `AWS <a href="https://example.com/?a=1&amp;b=2">CodeBuild #42</a>${duration}`);
    }
});

test("buildPayload links the GitHub Actions run", () => {
    const link = `<a href="https://github.example.com/org/repo/actions/runs/1">GitHub Actions`;
    const run = { label: "GitHub Actions", url: "https://github.example.com/org/repo/actions/runs/1" };
    assert.equal(lines({ run: { ...run, number: "128" } }).at(-1), `${link} #128</a>`);
    assert.equal(lines({ run }).at(-1), `${link}</a>`);
});

test("buildPayload adds a Diff link only when the previous commit is known and differs", () => {
    const prev = "1".repeat(40);
    const curr = "2".repeat(40);
    const diff = (prevCommit) => lines({ ...COMMIT, repoUrl: "https://github.com/org/repo", headCommit: curr, prevCommit }).at(-1);
    assert.equal(diff(prev), `<a href="https://github.com/org/repo/compare/${prev}...${curr}">Diff</a>`);
    assert.equal(lines({ run: { provider: "AWS", label: "CodeBuild", number: "42", url: "https://example.com/42" }, repoUrl: "https://github.com/org/repo", headCommit: curr, prevCommit: prev }).at(-1),
        `AWS <a href="https://example.com/42">CodeBuild #42</a> · <a href="https://github.com/org/repo/compare/${prev}...${curr}">Diff</a>`);
    for (const skipped of ["0".repeat(40), curr, undefined]) {
        assert.equal(diff(skipped), "#success · #web");
    }
});

const statusCases = [
    { status: "success", emoji: "✅" },
    { status: "failed", emoji: "🛑" },
    { status: "cancelled", emoji: "⏹️" },
    { status: "superseded", emoji: "⏭️" },
];
for (const { status, emoji } of statusCases) {
    test(`buildPayload shows a ${status} run with ${emoji} before the environment marker and #${status} first on the classification line`, () => {
        const result = lines({ status, project: "site" }, { environment: "test", organization: "org" });
        assert.equal(result[0], `${emoji}🧪 <b>site</b>`);
        assert.equal(result.at(-1), `#${status} · #web · #test`);
    });
}

test("buildPayload sends silently by mode, outcome and environment", () => {
    // Columns: success on production, dev, test, staging, no environment; failure on dev; cancelled on test;
    // superseded on production. "S" = silent, "-" = loud.
    const outcomes = [
        ["success", "production"], ["success", "dev"], ["success", "test"], ["success", "staging"], ["success", undefined],
        ["failed", "dev"], ["cancelled", "test"], ["superseded", "production"],
    ];
    const cases = [
        ["non-prod", "-SSS--S-"],
        ["never", "--------"],
        ["on-success", "SSSSS-SS"],
        ["always", "SSSSSSSS"],
    ];
    for (const [silentMode, expected] of cases) {
        for (const [i, [status, environment]] of outcomes.entries()) {
            const payload = build({ status }, { silentMode, environment });
            assert.equal(payload.disable_notification, expected[i] === "S" ? true : undefined, `${silentMode} ${status} ${environment}`);
        }
    }
});

test("buildPayload puts the release URL on an Open link or an Open button, or nowhere", () => {
    const releaseUrl = (style) => ({ url: "https://example.com/?a=1&b=2", style });
    const link = build({ ...COMMIT, run: { label: "GitHub Actions", url: "https://github.com/org/repo/actions/runs/7" } }, { releaseUrl: releaseUrl("link") });
    assert.equal(link.text.split("\n").at(-1), `<a href="https://github.com/org/repo/actions/runs/7">GitHub Actions</a> · <a href="https://example.com/?a=1&amp;b=2">Open ↗</a>`);
    assert.equal(link.reply_markup, undefined);

    const button = build(COMMIT, { releaseUrl: releaseUrl("button") });
    assert.deepEqual(button.reply_markup, { inline_keyboard: [[{ text: "Open ↗", url: "https://example.com/?a=1&b=2" }]] });
    assert.ok(!button.text.includes("example.com"));

    const none = build(COMMIT);
    assert.ok(!none.text.includes(">Open ↗<"));
    assert.equal(none.reply_markup, undefined);
});
