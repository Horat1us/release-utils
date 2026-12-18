const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);
const optional = value => value === undefined || typeof value === "string";

function validCommit(commit) {
    return sha(commit?.sha) && typeof commit.description === "string"
        && optional(commit.type) && optional(commit.scope) && optional(commit.breakingNote)
        && (commit.breaking === undefined || typeof commit.breaking === "boolean")
        && (commit.refs === undefined || (Array.isArray(commit.refs) && commit.refs.every(optional)));
}

export function readChanges(value) {
    if (value === undefined || value === "") return;
    try {
        const data = typeof value === "string" ? JSON.parse(value) : value;
        if (typeof data?.from === "string" && sha(data.fromSha) && sha(data.toSha)
            && Number.isInteger(data.total) && Array.isArray(data.commits)
            && data.total >= data.commits.length && data.truncated === (data.total > data.commits.length)
            && data.commits.every(validCommit)) {
            return data;
        }
    } catch {
        // Invalid JSON uses the same fallback as an invalid object.
    }
    console.warn("Invalid RELEASE_CHANGES, using the single commit");
}

const internal = ["chore", "ci", "test", "build", "docs", "refactor", "style"];

export function groupChanges({ commits }) {
    const breaking = [], feat = [], fix = [], perf = [], other = [], hidden = [];
    for (const commit of commits.toReversed()) {
        const { type, description } = commit;
        const group = commit.breaking ? breaking : type === "feat" ? feat : type === "fix" ? fix
            : type === "perf" ? perf : internal.includes(type) ? hidden : other;
        group.push({ ...commit, description: description.replace(/^./u, first => first.toUpperCase()) });
    }
    const alone = !breaking.length && !feat.length && !fix.length && !perf.length;
    return [
        ["⚠️ Breaking changes", "breaking change", breaking],
        ["✨ Features", "feature", feat],
        ["🐛 Fixes", "fix", fix],
        ["⚡ Improvements", "improvement", perf],
        [alone ? "Changes" : "Other changes", alone ? "change" : "other change", other],
        ["Internal", "internal change", hidden],
    ].filter(([, , items]) => items.length).map(([title, noun, items]) => ({
        title, items, label: n => `${n} ${noun}${n === 1 ? "" : noun === "fix" ? "es" : "s"}`,
    }));
}

export function summary({ total, truncated, commits, from }, sections, separator = " · ") {
    if (!total) return `No changes since ${from}`;
    if (truncated) return `${commits.length}+ changes since ${from}`;
    const visible = sections.filter(section => section.title !== "Internal");
    const counts = (visible.length ? visible : sections).map(section => section.label(section.items.length));
    return `${counts.join(separator)}${separator === " · " ? separator : " "}since ${from}`;
}
