#!/usr/bin/env bash
# YL-081: the disposable PostgreSQL 17 of the unit tests. A service container has one source only, and on 2026-12-23 that source refused
# the download (toomanyrequests, run 51247866394 attempt 2). Two public mirrors of the same official image, one digest: the bytes are the
# same whichever answers. Red when neither does, and when the server is not ready.
set -euo pipefail

digest=sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57 # postgres:17 on 2026-12-23
pause="${PULL_PAUSE:-10}" # seconds, longer after each round
image=
for round in 1 2 3; do
  for source in public.ecr.aws/docker/library/postgres mirror.gcr.io/library/postgres; do
    if timeout -k 5 90 docker pull --quiet "$source@$digest"; then
      image="$source@$digest"
      break 2
    fi
    echo "start-postgres: no answer from $source, round $round"
  done
  [ "$round" = 3 ] || sleep $((pause * round))
done
[ -n "$image" ] || { echo "start-postgres: no source gave the image" >&2; exit 1; }

docker run --detach --name unit-postgres --publish 5432:5432 \
  --env POSTGRES_PASSWORD=postgres --env POSTGRES_DB=yula_attribution_test --env POSTGRES_HOST_AUTH_METHOD=trust "$image"
for _ in $(seq 60); do
  # Over TCP: while the image sets itself up, its server listens on the socket only.
  if docker exec unit-postgres pg_isready --quiet --host 127.0.0.1 --username postgres; then
    echo "start-postgres: ready, $image, $SECONDS s"
    exit 0
  fi
  sleep "${READY_PAUSE:-1}"
done
docker logs unit-postgres >&2 || true
echo "start-postgres: the server is not ready" >&2
exit 1
