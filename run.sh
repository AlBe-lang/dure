#!/bin/sh
# 두레 켜기: 서버를 켜고 브라우저를 연다
cd "$(dirname "$0")" || exit 1
exec node bin/dure.ts "$@"
