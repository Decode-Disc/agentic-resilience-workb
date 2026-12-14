#!/usr/bin/env bash
# Reports whether the tree of the pushed commit was already tested by a
# successful pull_request run of quality.yml. An identical tree means
# identical content, including the workflow file itself, so re-running the
# full suite on the push would only repeat work.
#
# Always exits 0: any missing input or API error reports false, so the
# caller runs everything instead of skipping work on doubt.
#
# Environment:
#   GH_TOKEN        token used by `gh`
#   HEAD_SHA        commit to compare (defaults to GITHUB_SHA)
#   REPOSITORY      owner/name slug (defaults to GITHUB_REPOSITORY)
#   CANDIDATE_LIMIT successful PR runs to inspect (default 30)
#   GITHUB_OUTPUT   Actions step-output file, when set
repo="${REPOSITORY:-${GITHUB_REPOSITORY:-}}"
head_sha="${HEAD_SHA:-${GITHUB_SHA:-}}"
limit="${CANDIDATE_LIMIT:-30}"
already_verified=false

tree_of() {
    gh api "repos/$repo/git/commits/$1" --jq '.tree.sha' 2>/dev/null
}

if [ "${GITHUB_EVENT_NAME:-push}" = "push" ] && [ -n "$repo" ] && [ -n "$head_sha" ]; then
    target_tree="$(tree_of "$head_sha")"
    if [ -n "$target_tree" ]; then
        candidates="$(gh run list --repo "$repo" --workflow quality.yml --event pull_request --status success --limit "$limit" --json headSha --jq '.[].headSha' 2>/dev/null)"
        while IFS= read -r candidate_sha; do
            [ -n "$candidate_sha" ] || continue
            if [ "$(tree_of "$candidate_sha")" = "$target_tree" ]; then
                already_verified=true
                echo "Tree $target_tree already verified by pull request run on $candidate_sha" >&2
                break
            fi
        done <<<"$candidates"
    fi
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'already_verified=%s\n' "$already_verified" >>"$GITHUB_OUTPUT"
fi
echo "already_verified=$already_verified"
