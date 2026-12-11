#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"

# stdout 에는 .app 경로만 남긴다 — 부르는 쪽이 받는다.
{
  # rustup 은 `rust-toolchain.toml` 을 `--manifest-path` 가 아니라 cwd 에서 찾으므로 core/ 안에서 빌드한다.
  cd "$root/core"
  cargo build --release
  cd "$root/app"
  pnpm build
  # electron-builder 는 이번 아키텍처의 출력만 지워, 다른 아키텍처로 만든 옛 .app 이 남는다.
  rm -rf dist
  pnpm exec electron-builder
} >&2
find "$root/app/dist" -maxdepth 2 -name '*.app' -print -quit
