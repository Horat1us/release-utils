#!/bin/sh

# This path keeps the 5.x script path; it is removed in 6.0.0. The script lives in `export-git-env.mjs`.
exec node "$(dirname -- "$0")/export-git-env.mjs" "$@"
