#!/usr/bin/env bash
# Runs a workflow step like the default `bash -e` shell, redacting everything that reaches the public log (errors included).
bash -e "$1" 2>&1 | node "$(dirname "$0")/log-redaction.cjs" stream
codes=("${PIPESTATUS[@]}")
[ "${codes[0]}" -ne 0 ] && exit "${codes[0]}"
exit "${codes[1]}"
