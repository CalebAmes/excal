#!/bin/sh
# Deploy a tagged version to a server you reach over ssh. Run it where this repository, Node 22 and
# yarn are; see deploy/compose.yml for what lands where. Copy deploy/local.env.example to
# deploy/local.env first and fill in the two lines.
#
#   deploy/deploy.sh v2
#
# The web app is built here, from a clean export of the tag, because building it on a
# small server could starve the services already running there. The server only builds the small
# server image around it. The database is never touched: it stays in the excal_data volume.
set -eu

TAG=${1:?usage: deploy/deploy.sh <tag>}
DIR=excal # ~/excal on the server
REMOTE_PATH='PATH=/usr/local/bin:/opt/homebrew/bin:$PATH'

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

if [ -f deploy/local.env ]; then . ./deploy/local.env; fi
HOST=${EXCAL_DEPLOY_HOST:?set EXCAL_DEPLOY_HOST in deploy/local.env}
URL=${EXCAL_URL:?set EXCAL_URL in deploy/local.env}

REV=$(git rev-parse --verify --quiet "$TAG^{commit}") || {
  echo "No tag $TAG here." >&2
  exit 1
}
if ! git show "$TAG:deploy/compose.yml" | grep -q "image: excalidraw-selfhost:$TAG\$"; then
  echo "deploy/compose.yml at $TAG does not pin image excalidraw-selfhost:$TAG." >&2
  exit 1
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir "$WORK/src"
git archive "$TAG" | tar -x -C "$WORK/src"

echo "Building the web app for $TAG ($REV)..."
(
  cd "$WORK/src"
  HUSKY=0 yarn install --frozen-lockfile --silent --network-timeout 600000 >/dev/null
  yarn --silent build:app:docker >/dev/null
)
test -f "$WORK/src/excalidraw-app/build/index.html"

echo "Copying to $HOST:~/$DIR..."
ssh "$HOST" "mkdir -p $DIR/src $DIR/ts-excal/config $DIR/ts-excal/state"
rsync -a --delete --exclude node_modules "$WORK/src/" "$HOST:$DIR/src/"
rsync -a "$WORK/src/deploy/compose.yml" "$HOST:$DIR/compose.yml"
rsync -a "$WORK/src/deploy/serve.json" "$HOST:$DIR/ts-excal/config/serve.json"

echo "Building the image and starting it..."
ssh "$HOST" "export $REMOTE_PATH; set -e; cd $DIR
  umask 077; touch .env; grep -v '^EXCAL_URL=' .env > .env.new || true
  echo 'EXCAL_URL=$URL' >> .env.new; mv .env.new .env
  docker compose build --build-arg REVISION=$REV excal
  docker compose up -d"

i=0
until curl -sf --max-time 5 "$URL/api/health" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ $i -gt 30 ]; then
    echo "Deployed, but $URL/api/health does not answer yet." >&2
    exit 1
  fi
  sleep 2
done
echo "Deployed $TAG: $URL"
