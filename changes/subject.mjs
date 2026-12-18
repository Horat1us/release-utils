const title = /^(feat|fix|perf|refactor|revert|docs|test|build|ci|chore|style)(?:\(([a-z0-9./-]+)\))?(!)?:\s+(\S.*)$/;

export function parseSubject(subject) {
    const refs = [];
    let text = subject.replace(/^\[([A-Z][A-Z0-9]*-\d+)\]\s*/, (_, ref) => {
        refs.push(ref);
        return "";
    });
    text = text.replace(/(?:\s+\((?:#\d+|[A-Z][A-Z0-9]*-\d+)\))+$/, suffix => {
        for (const [, ref] of suffix.matchAll(/\(([^)]+)\)/g)) {
            refs.push(ref);
        }
        return "";
    });

    const match = title.exec(text);
    const revert = /^Revert "(.+)"$/.exec(text);
    const result = { description: text };
    if (match) {
        const [, type, scope, breaking, description] = match;
        result.type = type;
        if (scope) result.scope = scope;
        if (breaking) result.breaking = true;
        result.description = description;
    } else if (revert) {
        result.type = "revert";
        result.description = revert[1];
    }
    if (refs.length) result.refs = refs;
    return result;
}
