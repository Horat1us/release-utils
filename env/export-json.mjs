#!/usr/bin/env node
// Exports the top-level scalar fields of a JSON object as <PREFIX><KEY> environment variables.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { parseArgs } from "node:util";

const USAGE = `Usage: export-json-env [file] [options]

  file                        JSON object to read (default: ./meta.json)
  --prefix <prefix>           Name prefix, matching [A-Z_][A-Z0-9_]* (default: META_)
  --output github-env|stdout  Append to $GITHUB_ENV, or print export lines for eval
                              (default: github-env when GITHUB_ENV is set, else stdout)
  -h, --help                  Show this help
`;

const NAME = /^[A-Z_][A-Z0-9_]*$/;

function parseOptions(args, env) {
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            prefix: { type: "string", default: "META_" },
            output: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (positionals.length > 1) {
        throw new Error("expects at most one file");
    }
    if (!NAME.test(values.prefix)) {
        throw new Error(`--prefix must match [A-Z_][A-Z0-9_]*, got "${values.prefix}"`);
    }
    const output = values.output ?? (env.GITHUB_ENV ? "github-env" : "stdout");
    if (output !== "github-env" && output !== "stdout") {
        throw new Error(`--output must be github-env or stdout, got "${output}"`);
    }
    if (output === "github-env" && !env.GITHUB_ENV) {
        throw new Error("--output github-env needs GITHUB_ENV");
    }
    return { help: values.help, file: positionals[0] ?? "meta.json", prefix: values.prefix, output };
}

function readObject(file) {
    let text;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (error) {
        throw new Error(`cannot read ${file}: ${error.code ?? error.message}`);
    }
    let data;
    try {
        data = JSON.parse(text);
    } catch (error) {
        throw new Error(`${file} is not valid JSON: ${error.message}`);
    }
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
        throw new Error(`${file} must hold a JSON object`);
    }
    return data;
}

// `buildNumber`, `build-number` and `build.number` all become `BUILD_NUMBER`.
function normalize(key) {
    return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
}

function format(key, value) {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "boolean") {
        return String(value);
    }
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
        throw new Error(`"${key}" is outside the range of exact numbers; write it as a string`);
    }
    return String(value);
}

// [name, value] pairs in file order; skipped fields are reported on stderr.
function collect(data, prefix) {
    const sources = new Map();
    const pairs = [];
    for (const [key, value] of Object.entries(data)) {
        if (!["string", "number", "boolean"].includes(typeof value)) {
            console.error(`export-json-env: skipping "${key}": ${value === null ? "null" : Array.isArray(value) ? "an array" : "an object"} is not a scalar`);
            continue;
        }
        if (key === "") {
            throw new Error("a field has an empty key");
        }
        const name = prefix + normalize(key);
        if (!NAME.test(name)) {
            throw new Error(`"${key}" does not give a valid variable name`);
        }
        if (sources.has(name)) {
            throw new Error(`"${sources.get(name)}" and "${key}" both become ${name}`);
        }
        sources.set(name, key);
        const text = format(key, value);
        if (text.includes("\0")) {
            throw new Error(`"${key}" contains a NUL character`);
        }
        pairs.push([name, text]);
    }
    return pairs;
}

// GitHub's multiline form for every value, with a delimiter no value contains.
function toGithubEnv(pairs) {
    const delimiter = `ghadelimiter_${randomUUID()}`;
    return pairs.map(([name, value]) => {
        if (value.includes(delimiter)) {
            throw new Error(`${name} contains the delimiter ${delimiter}`);
        }
        return `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
    }).join("");
}

// POSIX shell: single quotes keep every character, newlines included; a quote is written as '\''.
function toShell(pairs) {
    return pairs.map(([name, value]) => `export ${name}='${value.replaceAll("'", "'\\''")}'\n`).join("");
}

try {
    const options = parseOptions(process.argv.slice(2), process.env);
    if (options.help) {
        process.stdout.write(USAGE);
    } else {
        const pairs = collect(readObject(options.file), options.prefix);
        if (options.output === "stdout") {
            process.stdout.write(toShell(pairs));
        } else {
            fs.appendFileSync(process.env.GITHUB_ENV, toGithubEnv(pairs));
            console.error(`export-json-env: exported ${pairs.map(([name]) => name).join(", ") || "nothing"}`);
        }
    }
} catch (error) {
    console.error(`export-json-env: ${error.message}`);
    process.exitCode = 1;
}
