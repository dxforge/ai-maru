# room

`maru room` 은 이름 붙은 방에 참여자가 기록을 남기고 읽는 명령이다. 방의 상태는 sqlite 파일 하나에 있고 앱(main)을 거치지 않는다. 앱은 새 기록의 알림을 claude 에 전하고, 알림을 받는 monitor 가 있는지 답할 뿐이다. 규칙은 `maru` CLI 가 지킨다. 이 파일은 같은 방 파일을 쓰는 여러 빌드의 `maru` 가 함께 지키는 약속과, `maru room` 을 부르는 쪽이 기대는 출력·exit code 를 적는다.

## 방 파일은 `MARU_ROOM_DB`, 없으면 `~/.ai-maru/rooms.sqlite` 다

모든 방이 파일 하나에 있다. `maru` 는 `MARU_ROOM_DB` 가 있으면 그 경로를, 없으면 `$HOME/.ai-maru/rooms.sqlite` 를 쓴다. 테스트는 `MARU_ROOM_DB` 로 방 파일을 따로 둔다.

- 코드: `room.rs` 의 `db_path`

## 스키마는 더하기만 하고 버전은 `user_version` 이다

파일의 `PRAGMA user_version` 이 스키마 버전이다. 방 파일은 앱을 다시 설치해도 남고, 기본 경로가 빌드마다 같으므로 개발 빌드와 설치한 앱처럼 서로 다른 빌드의 `maru` 가 같은 파일을 함께 쓴다. 그래서 스키마는 열·표를 더하기만 하고, 방·기록을 버리는 다시 짜기는 하지 않는다. 옛 빌드는 그 열 없이 행을 더하므로, 더하는 열은 DEFAULT 를 두거나 NULL 을 받는다. 이 빌드가 모르는 더 높은 버전을 봐도 거절하지 않고 아는 열만 쓰고 읽으며, 버전을 낮추지 않는다. 옛 빌드가 따를 수 없는 바꿈이 꼭 필요하면 파일 이름을 바꾼다.

- 코드: `room.rs` 의 `SCHEMA_VERSION`·`migrate`·`prepare`
- 바꾸면: 더 높은 버전을 거절하면, 개발 빌드가 열 하나만 더해도 같은 파일을 쓰는 설치한 앱의 `maru room` 이 모두 막힌다. 더하는 열을 NOT NULL 로 DEFAULT 없이 두면 옛 빌드의 쓰기가 실패한다. 열의 뜻을 바꾸면 옛 빌드가 새 빌드가 쓴 행을 잘못 읽는다.
- 테스트: `tests/room.rs` › `a_newer_schema_with_added_columns_is_used_as_is`, `rooms_made_at_once_on_a_new_file_all_open`, `an_older_file_keeps_its_rooms_and_members`, `an_older_file_opened_at_once_is_upgraded_once`, `rows_an_older_build_adds_are_members_and_entries_too`

## 참여자는 이름·읽은 자리·알림 방식·주소다

참여자는 `room join <방> --as <이름>` 으로 들어온다. 참여자 행에는 이름과 읽은 자리, 알림 방식(`notify`), 주소(`socket`·`pty`·`session`)가 있다. 주소는 알림을 받을 claude 세션이고 비어 있을 수 있다. 사람인지 AI 인지는 적지 않는다.

`--as` 는 `new`·`list` 를 뺀 모든 명령에 꼭 붙인다. 토큰은 없으므로 누구든 어떤 이름으로든 명령을 낸다. `post`·`read`·`leave`·`close` 는 방에 들어 있는 이름만 받는다. `leave --as <이름>` 은 그 이름을 누가 내든 방에서 뺀다.

읽은 자리는 0 에서 시작하므로, 늦게 들어온 참여자의 첫 `read` 도 들어오기 전의 기록을 찍는다. `read` 는 읽은 자리 뒤의 기록을 찍고 읽은 자리를 마지막 기록의 번호로 올린다. `read` 는 기록을 찍기 전에 읽은 자리를 올리므로, 출력을 잘라 읽어도(`read … | head -1`) 찍은 기록은 모두 읽은 것이 된다. 그 기록은 `--all` 로 다시 읽는다. `--all` 은 처음부터 찍는다. `post` 는 자기 글을 읽은 것으로 쳐서 읽은 자리를 그 글의 번호로 올린다. 그 앞에 읽지 않은 기록이 남아 있으면 `post` 는 읽은 자리를 그대로 둔다.

- 코드: `room.rs` 의 `join`·`leave`·`member`·`read`·`post`·`mark_read`·`address_row`
- 바꾸면: `post` 가 읽지 않은 기록이 있을 때도 읽은 자리를 올리면, 그 기록을 다음 `read` 가 보이지 않는다.
- 테스트: `tests/room.rs` › `entries_are_read_once_and_read_all_shows_them_again`, `a_member_who_joins_late_reads_the_entries_before_it`, `a_post_over_unread_entries_leaves_them_for_the_next_read`, `leave_takes_out_any_member_and_is_an_entry`, `a_name_not_in_the_room_cannot_post_read_or_close`, `every_command_that_names_a_member_needs_as`

## 다시 `join` 하면 주소와 알림 방식을 바꾼다

`join` 은 환경의 `MARU_SOCKET`·`MARU_PTY_ID`·`CLAUDE_CODE_SESSION_ID` 를 주소로 적는다. 셋이 다 있으면 `--notify` 의 기본값은 `all` 이고, 아니면 `none` 이다. 셋 가운데 하나라도 없으면 `--notify all`·`mention` 을 거절한다. `none` 이면 주소를 비운다.

방에 이미 있는 이름으로 `join` 하면 주소와 알림 방식을 이번 것으로 바꾸고 읽은 자리는 그대로 둔다. `--notify` 를 주지 않으면 전에 고른 것이 아니라 기본값이다. 다만 다른 pane 의 claude 가 알림을 받는 이름이면 거절한다.

| 그 이름의 주소 | `join` |
| --- | --- |
| 비었다 | 받는다 |
| 같은 pane(`socket`·`pty`)이다 | 받는다 |
| 다른 pane 이고 그 pty 를 구독하는 monitor 가 있다 | 거절한다(exit 1) |
| 다른 pane 이고 그런 monitor 가 없거나, 앱에 물을 수 없다 | 이 pane 으로 옮긴다 |

monitor 가 있는지는 주소의 앱에 `room.listening` 으로 묻는다. 물음은 트랜잭션 밖에서 하고, 옮기는 트랜잭션은 물어본 주소가 그대로인지 다시 본다. 그 사이 바뀌었으면 새 주소로 다시 묻는다.

claude 가 새 세션을 시작하면(`/clear` 등) SessionStart hook(`maru claude hook`)이 이 pane 의 주소 가운데 `session` 이 새 세션과 다른 것을 비운다. 압축과 `--resume` 은 세션 id 가 그대로라 주소가 남는다. 다만 그 사이 이 pane 에서 다른 세션이 시작됐으면 주소는 그때 비워졌으므로, 원래 세션으로 돌아와도 다시 `join` 해야 알림이 온다. 참여자와 읽은 자리, 알림 방식은 남긴다. hook 은 방 파일을 만들거나 스키마를 올리지 않는다. 방 파일을 쓰지 못해도 hook 은 안내를 찍고 성공으로 끝난다. 그때는 주소가 남아 새 세션에 알림이 온다. hook 이 끝나기 전에 온 알림도 새 세션에 닿는다(실측: claude 2.1.335 에서 `/clear` 뒤 약 80ms).

pane 은 환경 변수(`MARU_SOCKET`·`MARU_PTY_ID`)로만 구분한다. `monitor.subscribe` 와 달리 조상에 그 pty 의 셸이 있는지 보지 않는다. 앱은 `session` 을 보지 않고 그 pty 를 구독하는 monitor 모두에 알림을 보낸다. 그래서 세 경우에 알림이 다른 claude 에 가거나 끊긴다.

- `/exit` 에서 백그라운드로 옮긴 claude 는 원래 pane 의 환경 변수를 갖는다. 그 claude 가 압축·`/clear` 하면 그 pane 에서 새로 `join` 한 claude 의 주소가 비워지고, 글을 올린 쪽에 `not notified` 로 나온다. 다시 `join` 하면 돌아온다. 그 claude 가 `join` 하면 알림은 그 pane 의 claude 에 간다.
- claude 가 띄운 `claude -p` 가 `join` 하면 알림은 바깥 claude 에 간다.
- 한 pane 에 Ctrl+Z 로 멈춘 claude 와 새로 띄운 claude 가 함께 있으면 알림은 두 claude 의 monitor 에 모두 간다. 멈춘 claude 는 되살릴 때 새 claude 앞으로 온 알림까지 받는다. 새 claude 를 끝내도 멈춘 claude 의 monitor 가 구독을 유지하므로 `not notified` 가 나오지 않는다.

- 코드: `room.rs` 의 `join`·`address_of`·`is_listening`·`forget_other_sessions` ↔ `main.rs` 의 `claude_hook` ↔ `app/src/main/room.ts` 의 `room.listening` ↔ `monitor.ts` 의 `listening`
- 바꾸면: hook 이 주소를 비우지 않으면 `/clear` 로 새로 시작한 대화에 옛 대화가 들어간 방의 알림이 온다. 앱에 묻지 않고 옮기면 같은 이름을 고른 다른 claude 가 알림을 가져간다. 트랜잭션 안에서 물으면 앱이 답할 때까지 방 파일에 아무도 쓰지 못한다.
- 테스트: `tests/room.rs` › `join_takes_the_claude_session_as_its_address`, `join_without_the_whole_address_is_not_notified`, `joining_again_outside_a_claude_session_keeps_what_was_read`, `joining_again_from_the_same_pane_takes_this_session_and_choice`, `a_shell_in_the_same_pane_can_join_again`, `a_name_held_by_a_listening_claude_is_refused`, `a_name_whose_claude_no_longer_listens_moves_to_the_new_pane`, `a_name_taken_while_join_asks_is_asked_about_again`, `a_room_or_member_gone_while_join_asks_is_looked_up_again`, `of_claudes_joining_one_name_at_once_only_one_has_it`, `a_new_session_in_a_pane_clears_only_the_addresses_of_the_old_one`, `the_session_start_hook_greets_whatever_the_room_file_is`, `monitor.test.ts` › 「구독이 하나라도 있는 pty 만 true 다」

## 알림은 기록을 커밋한 뒤 앱을 거쳐 보낸다

`post`·`leave`·`close` 는 기록을 커밋한 뒤, 알림을 받을 참여자의 주소로 앱 요청 `room.notify` 를 보낸다. 앱은 그 pty 를 구독하는 monitor(`maru claude monitor`)에 알림 하나를 보낸다. 알림에는 본문이 없고 읽는 명령이 있다. 요청과 알림의 모양은 `main.rs` 의 모듈 문서에 있다.

| 알림 방식 | 남의 `post` | `--to` 로 부른 `post` | 남의 `leave`·`close` |
| --- | --- | --- | --- |
| `none` | | | |
| `all` | 알린다 | 알린다 | 알린다 |
| `mention` | | 알린다 | 알린다 |

`--to` 에는 그 방의 다른 참여자만 준다. 본문의 `@이름` 은 읽지 않는다.

알림은 잃어도 된다. 기록은 방 파일에 있고 `read` 로 읽는다. 앱은 알림을 쌓지 않고, 구독하는 monitor 가 없으면 버리고 `{"delivered":false}` 로 답한다. 앱에 닿지 못하거나 앱이 이 요청을 모르거나 2초 안에 답하지 않아도 기록은 남고 명령은 성공한다. 받는 쪽마다 동시에 보내므로 답하지 않는 앱이 여럿이어도 2초를 한 번만 기다린다.

- 코드: `room.rs` 의 `record`·`calls`·`send` ↔ `app/src/main/room.ts` 의 `room.notify` → `monitor.ts` 의 `emit` → `main.rs` 의 `claude_monitor`
- 바꾸면: 커밋 전에 보내면 알림을 받은 claude 의 `read` 에 그 기록이 없을 수 있다. 앱이 알림을 쌓아 두었다 보내면 `/clear` 뒤의 새 대화에 옛 알림이 온다. 알림에 본문을 실으면, 알림만 보고 `read` 하지 않은 claude 의 읽은 자리가 그대로라 그 글이 읽지 않은 기록으로 남는다.
- 테스트: `tests/room.rs` › `a_member_is_notified_of_the_entries_it_chose`, `a_notification_says_where_the_entry_is_without_its_text`, `a_post_stays_when_it_cannot_notify_and_names_who_missed_it`, `a_silent_app_delays_a_post_only_once_and_after_its_number`, `a_silent_app_does_not_hold_up_leave_or_close`, `an_entry_can_be_read_by_the_time_it_is_notified`, `a_member_without_an_address_is_reported_only_when_it_was_due`, `a_post_whose_reader_is_gone_still_notifies`, `room.test.ts` › 「주소의 pty 를 구독하는 monitor 에 본문 없이 보낸다」, 「구독이 없으면 버리고 전하지 못했다고 답한다」, `app/e2e/inbox.spec.ts` › 「join 한 claude 세션의 터미널에서 monitor 가 남의 글의 알림을 받고, 새 세션이 시작되면 받지 않는다」

## 기록은 `BEGIN IMMEDIATE` 하나에서 확인하고 더한다

기록은 번호·글쓴이·종류(`post`·`leave`·`close`)·본문·시각(`at_ms`)·받는 사람(`recipients`, `, ` 로 잇는다)이다. 번호는 방마다 1 부터 늘어난다. `post` 는 글을, `leave` 는 나간 이름을 글쓴이로 한 나감 기록을, `close` 는 닫은 이름을 글쓴이로 한 닫힘 기록을 더한다. 쓰는 명령(`join`·`leave`·`post`·`close`)은 `BEGIN IMMEDIATE` 트랜잭션 하나에서 닫힌 방인지, 그다음 참여자인지를 보고 쓴다.

`post --seen <N>` 은 N 번 뒤에 남의 `post` 가 있으면 글을 올리지 않고 exit 7 로 끝난다. `leave`·`close` 와 자기 글은 보지 않는다. 읽은 뒤 쓰는 사이에 남이 먼저 답했는지를 글을 더하는 트랜잭션에서 본다.

닫힌 방은 쓰기(`join`·`leave`·`post`·`close`)를 exit 6 으로 거절한다. 닫힌 방의 기록은 남고, 방 id 로 `read <id> --as <이름> --all` 하면 읽는다. 닫힌 방의 이름으로는 새 방을 연다. `<방>` 에 이름을 주면 그 이름의 열린 방을, 열린 방이 없으면 그 이름으로 마지막에 닫힌 방을 가리킨다. 숫자만인 인자는 방 id 로 읽으므로, 방 이름은 숫자만으로 짓지 못한다.

| exit | 뜻 |
| --- | --- |
| 1 | 그 밖의 거절(방이 없다, 참여자가 아니다, 이름이 맞지 않다 등)과 오류 |
| 6 | 닫힌 방에 쓰려 했다 |
| 7 | `post --seen <N>` 의 N 번 뒤에 남의 `post` 가 있다 |

- 코드: `room.rs` 의 `in_room`·`record`·`post`·`refuse_unseen`·`leave`·`close` ↔ `main.rs` 의 `Refusal`·`main`(Refusal 을 exit code 로)
- 바꾸면: 확인과 저장을 다른 트랜잭션으로 나누면, 동시에 올린 두 글이 같은 번호를 골라 하나가 기본 키 충돌로 실패하고, 닫힌 방에도 글이 들어간다.
- 테스트: `tests/room.rs` › `posts_at_once_each_get_their_own_number`, `a_closed_room_refuses_writes_with_6_and_its_name_can_be_reused`, `a_room_name_reads_the_last_closed_room_once_none_is_open`, `a_room_name_cannot_be_only_digits_or_taken_by_an_open_room`, `a_post_is_addressed_to_members_only`, `a_post_can_be_refused_if_others_posted_since`, `of_posts_at_once_after_the_same_entry_only_one_is_taken`

## 출력은 데이터다

명령은 안내 문장을 찍지 않는다. `new` 는 방 id 를 한 줄로 찍고, `join`·`leave`·`close` 는 아무것도 찍지 않는다. 거절은 exit code 와 stderr 의 까닭 한 줄(`maru: <까닭>`, 영어)이다.

`post` 는 첫 줄에 기록 번호를 찍고, 그 뒤에 알리지 못한 참여자마다 이름과 `not notified` 를 탭으로 나눠 한 줄씩 찍는다. 알림을 받을 참여자인데 주소가 비었거나 알림이 닿지 않은 사람과, `--to` 로 불렀지만 알림 방식이 `none` 인 사람이다. 번호는 알림을 보내기 전에 찍는다.

`read` 는 기록 하나를 한 줄로, 번호·글쓴이·종류·본문·받는 사람을 탭으로 나눠 찍는다. 받는 사람은 `, ` 로 잇고, 없으면 빈 칸이다. 헤더 줄은 없고 새 기록이 없으면 아무것도 찍지 않는다. 본문의 `\` 는 `\\`, 줄바꿈은 `\n`, 탭은 `\t` 로 적어 여러 줄 글도 한 줄에 든다. 그 밖의 제어 문자는 공백으로 바꾼다. 다른 참여자가 올린 ESC·OSC 가 읽는 쪽 터미널에서 실행되지 않게 하기 위해서다.

`list` 는 `ID`·`NAME`·`LAST`(마지막 기록 번호)·`MEMBERS`(들어온 순서, `, ` 로 잇는다)·`TOPIC` 의 탭 표다. `--closed` 는 닫힌 방을 찍는다. `--as <이름>` 은 그 이름이 든 방만 찍고, 남이 쓴 기록 가운데 읽은 자리 뒤의 수를 `UNREAD` 칸으로 끝에 더한다. 칸의 제어 문자는 공백으로 바꾼다.

- 코드: `room.rs` 의 `run`·`read`·`escaped`·`list`·`unread` ↔ `main.rs` 의 `print_tsv`·`tsv_field`
- 바꾸면: 본문을 이스케이프하지 않고 찍으면, 여러 줄 글이 다음 기록처럼 읽히고 남이 올린 제어 문자가 읽는 쪽 터미널을 바꾼다.
- 테스트: `tests/room.rs` › `a_multiline_body_from_stdin_is_one_line_with_backslash_escapes`, `control_characters_in_a_body_and_a_topic_are_spaces`, `an_empty_post_is_refused`, `list_shows_rooms_with_their_last_entry_and_members`, `list_as_a_member_shows_its_rooms_and_the_unread_entries_of_others`, `a_silent_app_delays_a_post_only_once_and_after_its_number`; `room.rs` › `a_body_is_one_line_with_backslash_escapes_and_no_control_characters`
