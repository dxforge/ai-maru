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

### 재설치해도 macOS 권한 유지하기

앱은 기본으로 ad-hoc 서명되고, macOS 는 다시 빌드한 앱을 다른 앱으로 봅니다. 그래서 화면 기록이나 기기 제어 및 데이터 접근(이전 macOS 에서는 손쉬운 사용) 권한을 허용해 두었어도 다시 설치하면 권한이 적용되지 않습니다. 같은 인증서로 서명해 빌드하면 권한이 유지됩니다. Apple 개발자 등록은 필요 없고, 직접 만든 인증서를 쓸 수 있습니다.

1. 인증서를 만들어 로그인 키체인에 넣습니다. 한 번만 합니다.

   ```sh
   (
     set -e
     dir="$(mktemp -d)"
     trap 'rm -rf "$dir"' EXIT
     /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -subj "/CN=AI Maru Local" \
       -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" \
       -keyout "$dir/key.pem" -out "$dir/cert.pem"
     /usr/bin/openssl pkcs12 -export -inkey "$dir/key.pem" -in "$dir/cert.pem" \
       -passout pass:import -out "$dir/id.p12"
     security import "$dir/id.p12" -P import -T /usr/bin/codesign
   )
   ```

2. 셸 설정(`~/.zshenv` 등)에 인증서 이름을 적고 새 셸을 엽니다. `MARU_SIGN_IDENTITY` 가 없으면 ad-hoc 으로 서명합니다.

   ```sh
   export MARU_SIGN_IDENTITY="AI Maru Local"
   ```

3. `scripts/install-app.sh` 로 설치합니다. `codesign` 이 키를 쓰는 것을 허용할지 macOS 가 물으면 로그인 암호를 넣고 '항상 허용'을 누릅니다.
4. 시스템 설정의 개인정보 보호 및 보안에서 전에 추가한 AI Maru 항목을 지우고 다시 추가합니다. 서명이 바뀐 첫 설치 뒤에 한 번만 합니다.

## 라이선스

[MIT](LICENSE)
