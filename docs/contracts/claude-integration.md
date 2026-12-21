# Claude Code 연동

앱은 터미널에서 띄운 claude 에 앱의 plugin(`app/resources/claude-plugin`)을 싣고, 그 plugin 의 MCP 서버(`maru mcp`)가 도구 호출을 앱에 중계한다. 이 파일은 그 사이의 약속을 적는다. Notification hook 으로 오는 알림은 `pty-state.md` 에, SessionStart hook 이 비우는 `maru room` 의 주소와 monitor 로 오는 방의 알림은 `room.md` 에 있다.

## 터미널 PATH 앞에 shim 디렉토리를 둔다

앱은 pty 의 PATH 앞에 `maru` 의 디렉토리와 plugin 옆의 `bin`(claude shim 이 든 디렉토리)을 두고, `MARU_CLI`·`MARU_CLAUDE_PLUGIN` 을 넣는다. 사용자 셸 설정이 PATH 를 다시 써도 shim 을 거치도록, zsh 에서는 앱의 `.zshenv` 의 `_maru_path` 가 사용자 시작 파일을 읽은 뒤에 같은 두 디렉토리를 PATH 앞으로 되살린다. 로그인 셸에서는 앱의 `.zlogin` 이 사용자 `.zlogin` 다음에 부르고, `.zlogin` 을 읽지 않는 셸(로그인 셸이 아니거나 `CLAUDECODE` 안)에서는 첫 프롬프트의 precmd 가 부른다. `shellEnv` 와 `_maru_path` 는 shim 디렉토리를 같은 규칙(`MARU_CLAUDE_PLUGIN` 의 부모 디렉토리의 `bin`)으로 찾는다. shim 은 PATH 의 실행 파일이라 스크립트·`exec`·`command claude`·새로 연 셸에서 띄운 claude 도 거친다.

- 코드: `pty.ts` 의 `shellEnv` ↔ `.zshenv` 의 `_maru_path`·`.zlogin` ↔ `app/electron-builder.yml`(번들의 `bin`·`claude-plugin` 자리)
- 바꾸면: plugin 이나 shim 의 자리를 옮기면 세 곳을 함께 바꾼다. 한쪽만 바꾸면 zsh 터미널의 claude 가 plugin 없이 뜬다.
- 테스트: `app/src/main/zshenv.test.ts` › 「claude shim 디렉토리(plugin 옆 bin)를 maru 디렉토리 바로 뒤에 둔다」, 「사용자 ~/.zshrc 가 PATH 를 통째로 다시 써도 되살린다」, `app/e2e/packaged.spec.ts` › 「설치본의 zsh 터미널에서 claude 는 번들 안의 실행할 수 있는 shim 이다」

## shim 은 진짜 claude 를 exec 한다

shim 은 PATH 에서 shim 이 아닌 첫 claude 를 찾아 `--plugin-dir "$MARU_CLAUDE_PLUGIN"` 을 붙여 exec 한다. shim 인지는 파일의 둘째 줄(`# ai-maru claude shim`)로 알아본다. 다른 앱의 shim 사본이 PATH 에 함께 있어도 서로를 exec 하지 않게 하기 위해서다. `MARU_CLI`·`MARU_CLAUDE_PLUGIN` 가운데 하나가 비었거나 `CLAUDECODE` 가 있으면(claude 안에서 부른 claude) plugin 없이 그대로 exec 한다. `FORCE_HYPERLINK` 가 없고 `MARU_ZDOTDIR` 이 있으며 `SHELL` 이 zsh 면, claude 프로세스에만 `FORCE_HYPERLINK=1`·`MARU_CLAUDE_FORCED_HYPERLINK=1` 과 앱의 `ZDOTDIR` 을 붙인다.

자식으로 띄우지 않고 exec 하는 것은 foreground 리더가 claude 여야 하기 때문이다. `maru-pty` 는 foreground 리더의 cwd 를 표시 cwd 로 쓴다. 앱은 터미널의 상대경로 링크도 foreground 리더의 cwd 기준으로 푼다.

- 코드: `app/resources/bin/claude` ↔ `maru-pty` 의 `state.rs`(`same_dir_as`)·`pty.rs`(`foreground`)·`procinfo.rs`, `app/src/main/links.ts` 의 `openLink`·`longestExistingPaths` ↔ `pty.ts` 의 `foregroundCwd`, `.zshenv`(`MARU_CLAUDE_FORCED_HYPERLINK` 를 지운다)
- 바꾸면: 둘째 줄을 바꾸면 옛 앱이 남긴 shim 사본을 알아보지 못한다. 자식으로 띄우면 pane 의 cwd 와 상대경로 링크의 기준이 claude 가 아니라 shim 의 bash 를 따른다.
- 테스트: `app/src/main/claude-shim.test.ts` › 「자식으로 띄우지 않고 claude 로 바뀐다」, 「다른 앱의 shim 사본이 PATH 에 함께 있어도 그것을 건너뛰고 진짜 claude 를 plugin 하나로 부른다」, 「claude 에만 FORCE_HYPERLINK=1 과 표식, 앱 ZDOTDIR 을 붙인다」, `app/src/main/links.test.ts` › 「상대경로는 그 pty 의 foreground 프로세스 cwd 기준이고, 기준을 모르면 열지 않는다」, 「상대경로는 foreground 프로세스의 cwd 기준이고, 그 cwd 를 모르면 null 이다」

## plugin 의 MCP 서버는 `maru mcp` 다

plugin 의 `.mcp.json` 이 `${MARU_CLI} mcp` 를 MCP 서버로 띄운다.

- 코드: `app/resources/claude-plugin/.mcp.json` ↔ `core/crates/maru/src/main.rs` 의 `mcp` 하위 명령 ↔ `pty.ts` 의 `shellEnv`(`MARU_CLI`)
- 바꾸면: 하위 명령 이름이나 `MARU_CLI` 를 바꾸면 claude 가 MCP 서버를 띄우지 못한다.
- 테스트: `app/e2e/packaged.spec.ts` › 「설치본의 터미널에서 MARU_CLI·MARU_CLAUDE_PLUGIN 은 번들 안을 가리키고, plugin 에 MCP 서버 설정이 있다」

## `maru mcp` 는 메시지를 해석하지 않고 앱에 옮긴다

`maru mcp` 는 stdin 의 MCP 메시지를 줄 프로토콜의 `mcp.message` 요청으로 하나씩 앱에 보내고 답을 stdout 에 쓴다. 메시지가 JSON 객체인지와 답이 필요한 요청인지만 보고, 도구와 메서드는 앱의 main 만 안다. `mcp.message` 의 모양은 `main.rs` 의 모듈 문서에 있다.

- 코드: `main.rs` 의 `mcp_reply`·`relay` ↔ `mcp.ts` 의 `mcpHandlers`
- 바꾸면: `maru mcp` 가 도구를 알게 하면 도구를 더할 때 앱과 `maru` 를 함께 바꿔야 한다.
- 테스트: `core/crates/maru/tests/mcp.rs` › `relays_each_message_as_an_mcp_message_request_and_writes_the_reply`, `lines_that_are_not_messages_get_json_rpc_errors_without_reaching_the_app`, `mcp.test.ts` › 「tools/list 는 canvas_put·canvas_list·canvas_get·canvas_remove 를 돌려준다」

## 예외: `canvas_put` 의 `file` 은 `maru mcp` 가 절대경로로 바꾼다

`maru mcp` 는 `canvas_put` 의 `file` 을 자기 cwd 기준의 절대경로로 바꿔 `path` 로 보낸다. 상대 경로의 기준인 claude 의 cwd 를 `maru mcp` 만 알기 때문이다. 파일은 앱이 읽는다. 앱은 `file` 이 온 호출을 거절하고 `path` 가 절대경로가 아니면 거절한다.

- 코드: `main.rs` 의 `read_file_argument`·`file_path` ↔ `mcp.ts` 의 `callTool` → `canvas.ts` 의 `createCanvasRequests`(`put`)
- 바꾸면: 앱이 `file` 을 받게 하면 앱의 cwd 기준으로 풀려 다른 파일을 연다.
- 테스트: `mcp.rs` › `sends_a_relative_file_as_its_absolute_path_without_reading_it`, `relays_canvas_list_canvas_get_and_canvas_remove_unchanged`, `mcp.test.ts` › 「maru mcp 가 file 을 바꾼 path 를 canvas.put 처리로 넘긴다」

## 앱은 MCP 세션의 상태를 두지 않는다

claude 는 `maru mcp` 를 띄울 때 한 번만 `initialize` 를 보낸다. 앱은 MCP 세션의 상태를 두지 않고, `maru mcp` 는 메시지마다 앱에 새로 연결하며 소켓이 바뀌면 새 앱에 붙는다. 그래서 앱이 다시 떠도 claude 는 같은 `maru mcp` 로 도구를 부른다.

- 코드: `mcp.ts` 의 `mcpHandlers` ↔ `main.rs` 의 `relay`·`connect_waiting`
- 바꾸면: 앱이 `initialize` 를 받은 세션만 받게 하면 앱을 재시작한 뒤 claude 의 도구 호출이 모두 실패한다.
- 테스트: `mcp.rs` › `waits_for_a_stale_socket_to_be_replaced_by_a_new_app`, `mcp.test.ts` › 「initialize 를 받지 않은 앱도 tools/list·tools/call 에 답한다」

## Canvas 마크다운의 그림 블록은 plugin 의 `canvas-markdown` skill 이 알려 준다

Canvas 마크다운은 펜스 블록 `mermaid`·`svg` 를 코드 대신 그림으로 그린다. `canvas_put` 의 도구 설명은 이 두 블록과 skill 이름 `maru:canvas-markdown` 만 적고, 쓰는 법은 plugin 의 skill 이 적는다. 도구 설명은 도구를 불러올 때마다 함께 읽히기 때문이다. skill 은 블록마다 쓰는 곳과 크기, `svg` 블록 안에서 쓰는 테마 색 변수, 지우는 태그·속성, 그려지는 mermaid 종류와 문법 주의를 적는다. 테마 색 변수의 이름은 `svgBlocks.ts` 의 `THEME_VARS` 다. `svg` 블록 안에서는 앱 루트의 `uiColors` 변수가 상속된다. `--bg`·`--surface` 는 블록의 기본 스타일(`SVG_BASE`)이 `--ground`·`--raised` 로 정한다.

- 코드: `app/resources/claude-plugin/skills/canvas-markdown/SKILL.md` ↔ `mcp.ts` 의 `CANVAS_PUT_TOOL` ↔ `svgBlocks.ts` 의 `THEME_VARS`·`CONFIG` ↔ `theme.ts` 의 `uiColors`
- 바꾸면: 변수 이름이나 지우는 태그를 바꾸면 skill 도 함께 고친다. skill 이 적은 변수가 블록에 없으면 claude 가 칠한 색이 빠진다. skill 디렉토리 이름을 바꾸면 도구 설명도 고친다.
- 테스트: `mcp.test.ts` › 「canvas_put 설명이 가리키는 skill 이 앱 plugin 에 있다」, `svgBlocks.test.ts` › 「블록에 주는 테마 색 변수를 모두 적는다」, 「블록 안에 테마 색 변수를 준다」

## `canvas_put` 은 그리지 못한 그림 블록을 알려 주고, claude 는 고쳐 다시 넣는다

renderer 는 claude 가 넣은 마크다운의 `mermaid`·`svg` 블록을 화면 표시와 따로 검사해 main 에 답한다. 다른 cell 을 보는 중이거나 카드가 접혔거나 hold 중이어도 검사한다. mermaid 는 그릴 때와 같은 설정으로 `parse` 하고, `svg` 는 그릴 때와 같이 sanitize 한 뒤 `<svg>` 와 크기가 있는지 본다. `canvas_put` 은 id 다음 줄에 그리지 못한 블록마다 순번(문서의 그림 블록 가운데 몇 번째인지)·종류·시작 줄·오류 원문을 싣고 `isError` 를 달지 않는다. 문서는 들어갔기 때문이다. mermaid 파일(`.mmd`·`.mermaid`)은 문서 줄을 싣지 않는다. 마감(`WINDOW_WAIT_MS`)까지 검사가 끝나지 않거나 검사가 던지면 `블록 검사가 끝나지 않았다` 를 싣는다. 참조되지 않은 각주 정의 안의 블록은 화면이 그리지 않으므로 검사하지 않는다. 도구 설명과 `canvas-markdown` skill 은 오류가 오면 그 블록을 고쳐 같은 id 로 다시 넣으라고 적는다. 터미널의 경로 링크와 붙여넣기로 들어온 문서는 검사하지 않는다.

- 코드: `mcp.ts` 의 `blockReport`·`CANVAS_PUT_TOOL` ↔ `canvas.ts` 의 `createCanvasRequests` ↔ `App.vue` 의 `onCanvasPut` → `canvas/blockCheck.ts` 의 `putAndCheck`·`checkBlocks`·`diagramBlocks` ↔ `mermaid.ts` 의 `parseMermaid`, `svgBlocks.ts` 의 `svgError`, `main.rs` 의 `block_report`
- 바꾸면: 그리는 쪽(`markdown.ts`·`mermaid.ts`·`svgBlocks.ts`)이 블록을 고르는 규칙이나 설정을 바꾸면 검사도 함께 바꾼다. 어긋나면 화면에 오류가 보이는데 claude 는 모르거나, 그려진 블록을 틀렸다고 받는다. `maru canvas put` 은 같은 줄을 stderr 에 낸다.
- 테스트: `blockCheck.test.ts` › 「화면의 mermaid·svg 블록과 종류·원문·순서가 같다」, 「그리지 못한 블록만 순번·종류·줄과 줄이지 않은 오류 원문으로 낸다」, 「검사가 던지면 unchecked 로 답한다」, `mcp.test.ts` › 「그리지 못한 블록을 id 다음 줄부터 블록마다 머리 줄과 두 칸 들여 쓴 오류로 적는다」, `canvas.test.ts` › 「put 은 창이 받은 뒤 마감까지 답하지 않으면 id 와 unchecked 를 돌려주고, 늦게 온 답은 버린다」, `cli.rs` › `canvas_put_prints_blocks_that_failed_to_draw_on_stderr_and_still_succeeds`

## `canvas_list`·`canvas_get` 은 `maru canvas list`·`get` 과 같은 것을 읽는다

`canvas_list` 는 `maru canvas list` 와 같은 헤더와 탭 구분 줄을, 문서가 없으면 `no docs` 를 돌려준다. `canvas_get` 은 content 둘을 돌려준다. 첫째는 메타(`id`·`cell`·`title`·`kind`·`path`·`name`·`line` 가운데 있는 것, 한 줄에 `key: value` 하나)이고, 둘째는 넣은 원문 그대로다. 이미지는 메타만 돌려준다. cell 이 없는 문서의 cell 은 `-` 로 보이고, 인자 `cell` 에 `-` 를 주면 그 문서를 고른다. 없는 id·모르는 cell·여러 cell 에 있는 id 는 `isError` 다.

- 코드: `mcp.ts` 의 `CANVAS_LIST_TOOL`·`CANVAS_GET_TOOL`·`listText`·`docContent` ↔ `main.rs` 의 `canvas_list`·`canvas_row`·`canvas_get` ↔ `shared/canvas.ts` 의 `NO_CELL`
- 바꾸면: 칸이나 메타를 바꾸면 CLI 와 MCP 를 함께 바꾼다.
- 테스트: `mcp.test.ts` › 「cell·all 과 pty 를 canvas.list 처리로 넘기고 CLI 와 같은 헤더의 탭 구분 줄로 돌려준다」, 「id·cell 과 pty 를 canvas.get 처리로 넘기고 메타와 원문을 두 content 로 돌려준다」, `cli.rs` › `canvas_list_prints_tab_separated_columns_with_a_header`, `canvas_get_prints_the_source_as_it_was_put`

## 이미지 썸네일은 kitty graphics 의 Unicode placeholder 로 받는다

앱은 pane 의 env 에 `CLAUDE_CODE_FORCE_TERMINAL_IMAGES=1` 을 넣는다. claude 는 XTVERSION 이름이 ghostty·kitty 이거나 이 변수가 있을 때만 이미지 썸네일을 그리는데, 앱은 XTVERSION 에 `ai-maru` 로 답하기 때문이다. 켜지면 claude 는 이미지를 `ESC _G a=T,U=1,f=100,i=<id>,c=<열>,r=<행>;<PNG base64> ESC \` 로 보내고, 화면에는 U+10EEEE 와 행·열 diacritic 을 찍는다. 그 글자의 전경색(24bit)이 이미지 id 다. 썸네일을 누르면 같은 id 를 더 큰 `c`·`r` 로 다시 보내고, 지울 때 `a=d,d=I,i=<id>` 를 보낸다.

renderer 는 xterm 의 APC `G` handler 로 이 명령을 받고, xterm 위에 얹은 canvas 에서 placeholder 글자 칸을 그 칸의 배경색으로 덮은 뒤 이미지 조각을 그린다. 이미지를 `c`×`r` 글자 칸 상자 안에 비율을 지켜 가운데에 맞춘다. 받는 것은 claude 가 쓰는 범위다: `a=T`(`U=1` 만)·`a=t`, `t=d`, `f=100`, 청크(`m=1`), `a=d`(`d=a`·`A`·`i`·`I`). 그 밖의 명령은 버린다. 질의(`a=q`)에는 답하지 않는다. 답하면 다른 프로그램(kitty `icat` 등)이 지원한다고 보고 커서 자리 배치를 보내는데, 그것은 그리지 않기 때문이다. 이미지를 받지 못한 placeholder 칸(앱을 다시 띄운 뒤의 재생 등)은 빈칸으로 그린다. 선택한 글을 복사하면 U+10EEEE 와 그 뒤에 붙은 diacritic 을 뺀다.

renderer 는 pty 의 바이트를 xterm 에 넘기기 전에 placeholder 뒤의 번호 글자 셋까지를 같은 번호의 variation selector(U+FE00–FE0D, U+E0100–E01EF)로 바꾼다. xterm 은 diacritic(히브리어 accent 등)을 글자 칸 밖까지 그려, canvas 가 덮지 못하는 옆 칸에 점이 남기 때문이다. selector 는 그려지지 않고 글자 칸의 폭도 바꾸지 않는다. 폭을 바꾸는 VS15·VS16 은 쓰지 않으므로 selector 는 254개이고, 번호가 254 이상인 diacritic 은 그대로 둔다. 번호를 읽을 때와 복사할 때 뺄 때는 diacritic 과 selector 를 둘 다 받는다. resync 헤더를 받으면 청크 끝에서 들고 있던 조각을 버린다.

프로그램이 보낸 RIS 는 kitty 규격대로 이미지를 모두 지운다. `maru-pty` 가 resync 헤더 뒤에 보내는 RIS(`terminal-grid-and-replay.md` 의 「밀린 클라이언트는 RIS 와 재생으로 다시 맞춘다」)로는 지우지 않는다. 재생한 placeholder 에 같은 이미지가 다시 그려지게 하기 위해서다.

- 코드: `pty.ts` 의 `shellEnv` ↔ `renderer/src/terminal/imageLayer.ts`(`attachImageLayer`·`handleKittyGraphics`)·`kittyGraphics.ts`(`KittyImages`·`placeholderCells`·`stripPlaceholders`·`SELECTORS`)·`placeholderBytes.ts`(`PlaceholderRewriter`) ↔ `renderer/src/pty/attach.ts`(`onResync`·`placeholders`) ↔ `xtversion.ts`
- 바꾸면: `@xterm/addon-image` 를 붙이면 kitty graphics 는 끄고 sixel·iTerm2 만 맡긴다. 둘이 APC `G` 를 함께 받으면 이미지를 커서 자리에도 그려 화면을 민다. 질의에 답하게 하면 커서 자리 배치(`U=1` 없는 `a=T`·`a=p`)도 그려야 한다.
- 테스트: `pty.test.ts` › 「앱 소켓과 pty id, CLI 와 claude plugin 의 경로를 넣고 CLI 와 claude shim 의 디렉토리를 PATH 앞에 붙인다」, `kittyGraphics.test.ts` › 「%s 는 받지 않는다」, 「a=d,d=I 는 그 id 만 지운다」, 「diacritic 대신 variation selector 로 실은 번호도 읽고, 둘이 섞여도 읽는다」, `placeholderBytes.test.ts` › 「placeholder 뒤의 diacritic 셋을 같은 번호의 variation selector 로 바꾼다」, 「placeholder 가 싣는 번호와 복사할 글은 바꾸기 전과 같고, 번호를 싣는 diacritic 은 selector 로 바뀐다」, `imageLayer.test.ts` › 「resync 헤더 뒤의 RIS 로는 이미지를 지우지 않고, 그 뒤 프로그램이 보낸 RIS 로는 지운다」, `app/e2e/terminal-images.spec.ts` › 「%s renderer: 이미지를 받은 placeholder 칸에는 이미지를, 받지 못한 칸에는 배경만 그린다」, 「%s renderer: 선택한 placeholder 칸에는 이미지 위에 선택 색을 겹치고, 복사한 글에는 placeholder 가 없다」, 「%s renderer: placeholder 의 diacritic 은 옆 글자 칸에 그려지지 않는다」
