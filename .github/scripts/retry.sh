#!/usr/bin/env bash
# Retries a download from a package mirror. Never wrap a test: its failure must be explained, not repeated.
for delay in 10 30 0; do
    "$@" && exit 0
    status=$?
    sleep "$delay"
done
exit "$status"
