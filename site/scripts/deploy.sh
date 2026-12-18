#!/usr/bin/env bash
# Publishes the built site and its viewer-request function with the aws CLI.
# Usage: deploy.sh <dir> <viewer-request.js>
# Needs SITE_BUCKET, SITE_DISTRIBUTION_ID and SITE_VIEWER_REQUEST_FUNCTION.
#
# A copy of elastane's deploy (packages/elastane/src/cli/deploy.ts: deploy,
# publishViewerRequest), with the same steps in the same order. elastane is not
# on npm yet. When it is, replace this script with:
#   pnpm exec elastane deploy --static site/dist --viewer-request site/edge/viewer-request.js
set -euo pipefail

die() { echo "deploy: $*" >&2; exit 1; }
step() { echo "deploy: $*" >&2; }

[ $# -eq 2 ] || die "usage: deploy.sh <dir> <viewer-request.js>"
dir=$1
code=$2

: "${SITE_BUCKET:?deploy needs SITE_BUCKET}"
: "${SITE_DISTRIBUTION_ID:?deploy needs SITE_DISTRIBUTION_ID}"
: "${SITE_VIEWER_REQUEST_FUNCTION:?deploy needs SITE_VIEWER_REQUEST_FUNCTION}"
fn=$SITE_VIEWER_REQUEST_FUNCTION

# The sync deletes what the directory does not hold, so an empty one would
# delete the live site.
[ -d "$dir" ] && [ -n "$(find "$dir" -type f -print -quit)" ] || die "$dir is missing or empty"
[ -f "$code" ] && [ -s "$code" ] || die "$code is missing or empty"
size=$(wc -c <"$code")
[ "$size" -le 10240 ] || die "$code is $size bytes; a CloudFront Function holds 10240 at most"

step "syncing $dir to s3://$SITE_BUCKET"
aws s3 sync "$dir" "s3://$SITE_BUCKET" --delete

# UpdateFunction replaces the whole config, so the script passes back the described one.
step "publishing viewer-request function $fn"
described=$(aws cloudfront describe-function --name "$fn" --stage DEVELOPMENT --output json)
etag=$(jq -r '.ETag // empty' <<<"$described")
config=$(jq -c '.FunctionSummary.FunctionConfig // empty' <<<"$described")
[ -n "$etag" ] && [ -n "$config" ] || die "describe-function gave no ETag or FunctionConfig for $fn"

updated=$(aws cloudfront update-function --name "$fn" --if-match "$etag" \
  --function-config "$config" --function-code "fileb://$code" --output json)
new_etag=$(jq -r '.ETag // empty' <<<"$updated")
[ -n "$new_etag" ] || die "update-function gave no ETag for $fn"

aws cloudfront publish-function --name "$fn" --if-match "$new_etag" --output json >/dev/null

step "invalidating distribution $SITE_DISTRIBUTION_ID"
aws cloudfront create-invalidation --distribution-id "$SITE_DISTRIBUTION_ID" --paths '/*' --output json >/dev/null
step "deployed"
