#!/usr/bin/env node
import { parseArgs } from "node:util";
import { parseSubject } from "./subject.mjs";

const { values } = parseArgs({ options: { types: { type: "string" } } });
const { type } = parseSubject(process.env.PR_TITLE ?? "");
if (!type || (values.types && !values.types.split(",").includes(type))) {
    console.error("Expected <type>[(<scope>)][!]: <description>, e.g. feat(api): list releases");
    if (values.types) console.error("Allowed types:", values.types);
    process.exitCode = 1;
}
