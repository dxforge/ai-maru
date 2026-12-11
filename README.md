# AI Maru

AI Maru 는 Claude Code 와 대화하면서 Claude 가 보여 주는 문서와 그림을 같은 창에서 확인하는 macOS 데스크톱 앱입니다.

아직 릴리스가 없어 소스에서 빌드해 설치합니다. 앱에서 `claude` 를 쓰려면 Claude Code 가 설치돼 있어야 합니다.

## 빌드하고 설치하기

빌드에 필요한 것:

- macOS
- Xcode Command Line Tools
- Node.js 24 와 pnpm 10 — `corepack enable` 을 실행해 두면 corepack 이 `app/package.json` 의 `packageManager` 에 적힌 버전의 pnpm 을 받습니다.
- Rust(rustup) — rustup 이 `core/rust-toolchain.toml` 의 버전을 받습니다.
- Zig 0.17.0 — 터미널 엔진(`libghostty-vt`)을 빌드할 때 씁니다. ghostty 소스는 빌드 중에 GitHub 에서 받습니다.

```sh
git clone https://github.com/dxforge/ai-maru.git
cd ai-maru
(cd app && pnpm install --frozen-lockfile)
scripts/install-app.sh
```

`scripts/install-app.sh` 는 `core/` 의 Rust 바이너리와 Electron 앱을 빌드해 `/Applications/AI Maru.app` 에 설치합니다. 앱이 떠 있으면 설치하지 않고 끝나므로, 앱을 끈 뒤 실행합니다.

## 라이선스

[MIT](LICENSE)
