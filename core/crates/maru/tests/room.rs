use rusqlite::Connection;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Rooms {
    dir: tempfile::TempDir,
}

fn feed(cmd: &mut Command, input: &str) -> Output {
    let mut child = cmd.stdin(Stdio::piped()).spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

impl Rooms {
    fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("mr")
            .tempdir_in("/tmp")
            .unwrap();
        Rooms { dir }
    }

    fn db(&self) -> PathBuf {
        self.dir.path().join("state").join("rooms.sqlite")
    }

    fn cmd(&self, args: &[&str]) -> Command {
        self.maru(&[&["room"], args].concat())
    }

    fn maru(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_maru"));
        cmd.args(args)
            .env("MARU_ROOM_DB", self.db())
            .env_remove("MARU_SOCKET")
            .env_remove("MARU_PTY_ID")
            .env_remove("CLAUDE_CODE_SESSION_ID")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd
    }

    fn run(&self, args: &[&str]) -> Output {
        self.cmd(args).output().unwrap()
    }

    fn input(&self, args: &[&str], input: &str) -> Output {
        feed(&mut self.cmd(args), input)
    }

    fn ok(&self, args: &[&str]) -> String {
        let out = self.run(args);
        assert!(out.status.success(), "{args:?}: {}", stderr(&out));
        assert!(out.stderr.is_empty(), "{args:?}: {}", stderr(&out));
        stdout(&out)
    }

    fn post(&self, name: &str, text: &str) -> Output {
        self.run(&["post", "review", "--as", name, text])
    }

    fn read(&self, name: &str) -> String {
        self.ok(&["read", "review", "--as", name])
    }

    fn open_review(&self, members: &[&str]) {
        assert_eq!(self.ok(&["new", "review", "--topic", "설계 검토"]), "1\n");
        for name in members {
            assert_eq!(self.ok(&["join", "review", "--as", name]), "");
        }
    }

    fn sql(&self, sql: &str) {
        Connection::open(self.db())
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }

    fn members(&self, room: i64) -> Vec<String> {
        let conn = Connection::open(self.db()).unwrap();
        let mut stmt = conn
            .prepare("SELECT name FROM participants WHERE room = ?1 ORDER BY rowid")
            .unwrap();
        stmt.query_map([room], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn refused(out: &Output, code: i32, message: &str) {
    assert_eq!(out.status.code(), Some(code), "{}", stderr(out));
    assert!(out.stdout.is_empty(), "{}", stdout(out));
    assert_eq!(stderr(out), format!("maru: {message}\n"));
}

#[test]
fn entries_are_read_once_and_read_all_shows_them_again() {
    let r = Rooms::new();
    r.open_review(&["A", "B", "C"]);
    assert_eq!(stdout(&r.post("A", "첫 글")), "1\n");
    assert_eq!(stdout(&r.post("B", "둘째 글")), "2\n");

    assert_eq!(r.read("C"), "1\tA\tpost\t첫 글\t\n2\tB\tpost\t둘째 글\t\n");
    assert_eq!(r.read("C"), "");
    assert_eq!(
        r.ok(&["read", "review", "--as", "C", "--all"]),
        "1\tA\tpost\t첫 글\t\n2\tB\tpost\t둘째 글\t\n"
    );
    // 자기 글은 읽은 것으로 친다.
    assert_eq!(r.read("A"), "2\tB\tpost\t둘째 글\t\n");
}

#[test]
fn a_member_who_joins_late_reads_the_entries_before_it() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    r.post("A", "x");
    r.ok(&["join", "review", "--as", "B"]);
    assert_eq!(r.read("B"), "1\tA\tpost\tx\t\n");
}

#[test]
fn a_post_over_unread_entries_leaves_them_for_the_next_read() {
    let r = Rooms::new();
    r.open_review(&["A", "B"]);
    r.post("A", "하나");
    r.post("B", "둘");
    assert_eq!(r.read("B"), "1\tA\tpost\t하나\t\n2\tB\tpost\t둘\t\n");
    r.post("B", "셋");
    assert_eq!(r.read("B"), "");
}

#[test]
fn a_multiline_body_from_stdin_is_one_line_with_backslash_escapes() {
    let r = Rooms::new();
    r.open_review(&["A", "B"]);
    let text = "첫 줄에 \"따옴표\"\n\t둘째 줄에 'a\\nb' 와 $HOME\n";
    let out = r.input(&["post", "review", "--as", "A", "-"], text);
    assert_eq!(stdout(&out), "1\n", "{}", stderr(&out));
    let out = r.input(&["post", "review", "--as", "A"], "인자 없이\n");
    assert_eq!(stdout(&out), "2\n", "{}", stderr(&out));
    assert_eq!(
        r.read("B"),
        "1\tA\tpost\t첫 줄에 \"따옴표\"\\n\\t둘째 줄에 'a\\\\nb' 와 $HOME\t\n2\tA\tpost\t인자 없이\t\n"
    );
}

#[test]
fn a_body_and_a_topic_may_start_with_a_hyphen() {
    let r = Rooms::new();
    assert_eq!(r.ok(&["new", "review", "--topic", "- 목록"]), "1\n");
    r.ok(&["join", "review", "--as", "A"]);
    r.ok(&["join", "review", "--as", "B"]);
    for text in ["- item one", "-3 도", "- a\n- b", "--bogus"] {
        r.ok(&["post", "review", "--as", "A", text]);
    }
    r.ok(&["post", "review", "- 앞에 둔 글", "--as", "A"]);
    let out = r.input(&["post", "review", "--as", "A", "-"], "- stdin\n");
    assert_eq!(stdout(&out), "6\n", "{}", stderr(&out));
    assert_eq!(
        r.read("B"),
        "1\tA\tpost\t- item one\t\n2\tA\tpost\t-3 도\t\n3\tA\tpost\t- a\\n- b\t\n\
         4\tA\tpost\t--bogus\t\n5\tA\tpost\t- 앞에 둔 글\t\n6\tA\tpost\t- stdin\t\n"
    );
    assert_eq!(
        r.ok(&["list"]),
        "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n1\treview\t6\tA, B\t- 목록\n"
    );
}

#[test]
fn control_characters_in_a_body_and_a_topic_are_spaces() {
    let r = Rooms::new();
    r.ok(&["new", "t", "--topic", "a\tb\nc\x1b[31md"]);
    r.ok(&["join", "t", "--as", "A"]);
    r.ok(&["post", "t", "--as", "A", "x\x1b]0;title\x07y"]);
    assert_eq!(
        r.ok(&["read", "t", "--as", "A", "--all"]),
        "1\tA\tpost\tx ]0;title y\t\n"
    );
    assert_eq!(
        r.ok(&["list"]),
        "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n1\tt\t1\tA\ta b c [31md\n"
    );
}

#[test]
fn an_empty_post_is_refused() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    refused(&r.post("A", " \n"), 1, "the text is empty");
    assert_eq!(r.ok(&["read", "review", "--as", "A", "--all"]), "");
}

#[test]
fn a_closed_room_refuses_writes_with_6_and_its_name_can_be_reused() {
    let r = Rooms::new();
    r.open_review(&["A", "B"]);
    r.post("A", "옛 방의 글");
    assert_eq!(r.ok(&["close", "review", "--as", "B"]), "");
    let closed = "room review is closed (id 1)";
    refused(&r.post("A", "늦음"), 6, closed);
    refused(&r.run(&["join", "review", "--as", "C"]), 6, closed);
    refused(&r.run(&["leave", "review", "--as", "A"]), 6, closed);
    refused(&r.run(&["close", "review", "--as", "A"]), 6, closed);
    assert_eq!(r.members(1), ["A", "B"]);
    assert_eq!(r.read("A"), "2\tB\tclose\t\t\n");
    assert_eq!(r.read("A"), "");

    assert_eq!(r.ok(&["list"]), "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n");
    assert_eq!(
        r.ok(&["list", "--closed"]),
        "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n1\treview\t2\tA, B\t설계 검토\n"
    );

    assert_eq!(r.ok(&["new", "review"]), "2\n");
    r.ok(&["join", "review", "--as", "A"]);
    assert_eq!(r.read("A"), "");
    assert_eq!(stdout(&r.post("A", "새 방의 글")), "1\n");
    assert_eq!(
        r.ok(&["read", "1", "--as", "A", "--all"]),
        "1\tA\tpost\t옛 방의 글\t\n2\tB\tclose\t\t\n"
    );
}

#[test]
fn a_room_name_reads_the_last_closed_room_once_none_is_open() {
    let r = Rooms::new();
    for id in ["1", "2"] {
        assert_eq!(r.ok(&["new", "review"]), format!("{id}\n"));
        r.ok(&["join", "review", "--as", "A"]);
        r.post("A", id);
        r.ok(&["close", "review", "--as", "A"]);
    }
    assert_eq!(
        r.ok(&["read", "review", "--as", "A", "--all"]),
        "1\tA\tpost\t2\t\n2\tA\tclose\t\t\n"
    );
}

#[test]
fn a_room_name_cannot_be_only_digits_or_taken_by_an_open_room() {
    let r = Rooms::new();
    let long = "a".repeat(33);
    for bad in ["42", "a b", "방", "", &long] {
        refused(
            &r.run(&["new", bad]),
            1,
            &format!(
                "a room name must be 1 to 32 ASCII letters, digits, `_`, `.`, `+` or `-`, not only digits (got {bad:?})"
            ),
        );
    }
    assert!(!r.db().exists(), "거절된 new 가 방 파일을 만들었다");
    assert_eq!(r.ok(&["new", &"a".repeat(32)]), "1\n");
    r.ok(&["new", "review"]);
    refused(
        &r.run(&["new", "review"]),
        1,
        "an open room review already exists",
    );
}

#[test]
fn joining_again_outside_a_claude_session_keeps_what_was_read() {
    let r = Rooms::new();
    r.open_review(&["A", "B"]);
    r.post("B", "x");
    r.read("A");
    r.post("B", "y");
    r.ok(&["join", "review", "--as", "A"]);
    assert_eq!(r.members(1), ["A", "B"]);
    assert_eq!(r.read("A"), "2\tB\tpost\ty\t\n");
    r.ok(&["new", "other"]);
    r.ok(&["join", "other", "--as", "A"]);
    assert_eq!(r.members(2), ["A"]);
}

#[test]
fn a_bad_member_name_is_refused() {
    let r = Rooms::new();
    r.open_review(&[]);
    let long = "가".repeat(33);
    for bad in ["a b", "a(b)", "", &long] {
        let out = r.run(&["join", "review", "--as", bad]);
        assert_eq!(out.status.code(), Some(1), "{bad:?}: {}", stderr(&out));
    }
    assert!(r.members(1).is_empty());
}

#[test]
fn leave_takes_out_any_member_and_is_an_entry() {
    let r = Rooms::new();
    r.open_review(&["A", "B", "C"]);
    r.post("A", "x");
    assert_eq!(r.ok(&["leave", "review", "--as", "A"]), "");
    assert_eq!(r.members(1), ["B", "C"]);
    assert_eq!(r.read("C"), "1\tA\tpost\tx\t\n2\tA\tleave\t\t\n");
    refused(&r.post("A", "y"), 1, "A is not in room review");
    refused(
        &r.run(&["leave", "review", "--as", "Z"]),
        1,
        "Z is not in room review",
    );
    r.ok(&["join", "review", "--as", "A"]);
    assert_eq!(r.members(1), ["B", "C", "A"]);
    assert_eq!(
        r.read("A"),
        "1\tA\tpost\tx\t\n2\tA\tleave\t\t\n",
        "다시 들어온 이름의 읽은 자리는 0 이다"
    );
}

#[test]
fn a_room_id_names_an_open_room_for_writes_too() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    r.ok(&["join", "1", "--as", "B"]);
    assert_eq!(stdout(&r.run(&["post", "1", "--as", "B", "x"])), "1\n");
    assert_eq!(r.ok(&["read", "1", "--as", "A"]), "1\tB\tpost\tx\t\n");
    r.ok(&["leave", "1", "--as", "B"]);
    r.ok(&["close", "1", "--as", "A"]);
    assert_eq!(r.ok(&["list", "--closed"]).lines().count(), 2);
}

#[test]
fn a_name_not_in_the_room_cannot_post_read_or_close() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    r.post("A", "x");
    let not_in = "Z is not in room review";
    refused(&r.post("Z", "y"), 1, not_in);
    refused(&r.run(&["read", "review", "--as", "Z"]), 1, not_in);
    refused(&r.run(&["read", "review", "--as", "Z", "--all"]), 1, not_in);
    refused(&r.run(&["close", "review", "--as", "Z"]), 1, not_in);
    assert_eq!(
        r.ok(&["list"]).lines().nth(1),
        Some("1\treview\t1\tA\t설계 검토")
    );
}

#[test]
fn a_missing_room_is_refused_without_making_the_file() {
    let r = Rooms::new();
    for args in [
        &["join", "review", "--as", "A"][..],
        &["post", "review", "--as", "A", "x"],
        &["read", "review", "--as", "A"],
        &["close", "review", "--as", "A"],
        &["leave", "review", "--as", "A"],
    ] {
        refused(&r.run(args), 1, "no room review");
    }
    assert!(!r.db().exists(), "방 파일이 생겼다");
    r.ok(&["new", "other"]);
    refused(&r.run(&["read", "7", "--as", "A"]), 1, "no room 7");
}

#[test]
fn every_command_that_names_a_member_needs_as() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    for args in [
        &["join", "review"][..],
        &["leave", "review"],
        &["post", "review", "x"],
        &["read", "review"],
        &["close", "review"],
    ] {
        let out = r.run(args);
        assert_eq!(out.status.code(), Some(1), "{args:?}: {}", stderr(&out));
        assert!(stderr(&out).contains("--as <NAME>"), "{}", stderr(&out));
    }
}

#[test]
fn list_shows_rooms_with_their_last_entry_and_members() {
    let r = Rooms::new();
    assert_eq!(r.ok(&["list"]), "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n");
    assert!(!r.db().exists(), "list 가 방 파일을 만들었다");
    r.open_review(&["B", "A"]);
    r.ok(&["new", "empty"]);
    r.post("A", "x");
    assert_eq!(
        r.ok(&["list"]),
        "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n1\treview\t1\tB, A\t설계 검토\n2\tempty\t0\t\t\n"
    );
}

#[test]
fn posts_at_once_each_get_their_own_number() {
    let names = ["A", "B", "C", "D", "E", "F", "G", "H"];
    for _ in 0..10 {
        let r = Rooms::new();
        r.open_review(&names);
        let posts: Vec<_> = names
            .map(|name| {
                r.cmd(&["post", "review", "--as", name, "x"])
                    .spawn()
                    .unwrap()
            })
            .into();
        let mut seqs: Vec<i64> = posts
            .into_iter()
            .map(|p| {
                let out = p.wait_with_output().unwrap();
                assert!(out.status.success(), "{}", stderr(&out));
                stdout(&out).trim().parse().unwrap()
            })
            .collect();
        seqs.sort();
        assert_eq!(seqs, (1..=8).collect::<Vec<_>>());
    }
}

#[test]
fn rooms_made_at_once_on_a_new_file_all_open() {
    for _ in 0..20 {
        let r = Rooms::new();
        let children: Vec<_> = (0..8)
            .map(|i| r.cmd(&["new", &format!("r{i}")]).spawn().unwrap())
            .collect();
        for child in children {
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success(), "{}", stderr(&out));
        }
        assert_eq!(r.ok(&["list"]).lines().count(), 9);
    }
}

#[test]
fn the_room_file_is_only_for_this_user() {
    use std::os::unix::fs::PermissionsExt;
    let r = Rooms::new();
    r.ok(&["new", "review"]);
    let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&r.db()), 0o600);
    assert_eq!(mode(r.db().parent().unwrap()), 0o700);
}

#[test]
fn a_newer_schema_with_added_columns_is_used_as_is() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    r.sql(
        "ALTER TABLE rooms ADD COLUMN owner TEXT;
         ALTER TABLE participants ADD COLUMN kind TEXT NOT NULL DEFAULT 'human';
         ALTER TABLE entries ADD COLUMN reply_to INTEGER;
         CREATE TABLE reactions (room INTEGER, seq INTEGER, name TEXT);
         PRAGMA user_version = 3;",
    );
    assert_eq!(r.ok(&["new", "other"]), "2\n");
    r.ok(&["join", "review", "--as", "B"]);
    assert_eq!(stdout(&r.post("A", "x")), "1\n");
    assert_eq!(r.read("B"), "1\tA\tpost\tx\t\n");
    r.ok(&["leave", "review", "--as", "B"]);
    r.ok(&["close", "review", "--as", "A"]);
    assert_eq!(
        r.ok(&["list"]),
        "ID\tNAME\tLAST\tMEMBERS\tTOPIC\n2\tother\t0\t\t\n"
    );
    assert_eq!(r.version(), 3, "옛 빌드가 버전을 낮췄다");
}

struct App {
    sock: PathBuf,
    got: Arc<Mutex<Vec<Value>>>,
}

impl App {
    fn new(
        r: &Rooms,
        name: &str,
        answer: impl Fn(&Value) -> Option<Value> + Send + 'static,
    ) -> Self {
        let sock = r.dir.path().join(name);
        let got = Arc::new(Mutex::new(Vec::new()));
        let listener = UnixListener::bind(&sock).unwrap();
        let sink = got.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let stream = stream.unwrap();
                let mut line = String::new();
                BufReader::new(&stream).read_line(&mut line).unwrap();
                let req: Value = serde_json::from_str(&line).unwrap();
                let mut reply = json!({ "jsonrpc": "2.0", "id": req["id"] });
                match answer(&req) {
                    Some(result) => reply["result"] = result,
                    None => {
                        reply["error"] = json!({
                            "code": -32601,
                            "message": format!("unknown method: {}", req["method"]),
                            "data": { "code": "unknown_method" },
                        });
                    }
                }
                sink.lock().unwrap().push(req);
                let _ = writeln!(&stream, "{reply}");
            }
        });
        App { sock, got }
    }

    fn listening(r: &Rooms, name: &str, ptys: &[&str]) -> Self {
        let ptys: Vec<String> = ptys.iter().map(|p| p.to_string()).collect();
        App::new(r, name, move |req| {
            let pty = req["params"]["pty"].as_str().unwrap();
            let listens = ptys.iter().any(|p| p == pty);
            match req["method"].as_str().unwrap() {
                "room.notify" => Some(json!({ "delivered": listens })),
                "room.listening" => Some(json!({ "listening": listens })),
                _ => None,
            }
        })
    }

    fn stop(&self) {
        std::fs::remove_file(&self.sock).unwrap();
    }

    fn requests(&self) -> Vec<Value> {
        std::mem::take(&mut self.got.lock().unwrap())
    }

    fn notified(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .requests()
            .iter()
            .filter(|r| r["method"] == "room.notify")
            .map(|r| {
                let p = &r["params"];
                let called = if p["called"] == true { " called" } else { "" };
                format!(
                    "{} {}{called}",
                    p["pty"].as_str().unwrap(),
                    p["kind"].as_str().unwrap()
                )
            })
            .collect();
        out.sort();
        out
    }
}

#[derive(Clone, Copy)]
struct Claude<'a> {
    sock: &'a Path,
    pty: &'a str,
    session: &'a str,
}

impl Rooms {
    fn in_claude(&self, c: Claude, args: &[&str]) -> Command {
        let mut cmd = self.cmd(args);
        cmd.env("MARU_SOCKET", c.sock)
            .env("MARU_PTY_ID", c.pty)
            .env("CLAUDE_CODE_SESSION_ID", c.session);
        cmd
    }

    fn join_claude(&self, c: Claude, name: &str, args: &[&str]) -> Output {
        let mut all = vec!["join", "review", "--as", name];
        all.extend(args);
        self.in_claude(c, &all).output().unwrap()
    }

    fn joined(&self, c: Claude, name: &str, args: &[&str]) {
        let out = self.join_claude(c, name, args);
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(stdout(&out), "");
    }

    fn member(&self, name: &str) -> String {
        Connection::open(self.db())
            .unwrap()
            .query_row(
                "SELECT notify, socket, pty, session FROM participants WHERE room = 1 AND name = ?1",
                [name],
                |r| {
                    let notify: String = r.get(0)?;
                    let socket: Option<String> = r.get(1)?;
                    let socket = socket.map(|s| s.rsplit('/').next().unwrap().to_owned());
                    let rest: [Option<String>; 3] = [socket, r.get(2)?, r.get(3)?];
                    Ok(format!("{notify} {}", rest.map(|v| v.unwrap_or("-".into())).join(" ")))
                },
            )
            .unwrap()
    }

    fn hook(&self, sock: &Path, pty: &str, input: &str) -> Output {
        let mut cmd = self.maru(&["claude", "hook"]);
        feed(cmd.env("MARU_SOCKET", sock).env("MARU_PTY_ID", pty), input)
    }

    fn session_start(&self, sock: &Path, pty: &str, session: &str) {
        let input = json!({ "hook_event_name": "SessionStart", "session_id": session });
        let out = self.hook(sock, pty, &input.to_string());
        greets(&out, pty);
    }
}

fn greets(out: &Output, pty: &str) {
    assert!(out.status.success(), "{}", stderr(out));
    assert!(
        stdout(out).starts_with(&format!("You are in AI Maru pty {pty}.")),
        "{}",
        stdout(out)
    );
    assert!(out.stderr.is_empty(), "{}", stderr(out));
}

const ONE: &str = "p-00000001";
const TWO: &str = "p-00000002";

fn claude<'a>(app: &'a App, pty: &'a str, session: &'a str) -> Claude<'a> {
    Claude {
        sock: &app.sock,
        pty,
        session,
    }
}

#[test]
fn join_takes_the_claude_session_as_its_address() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.open_review(&["out"]);
    let c = claude(&app, ONE, "s1");
    r.joined(c, "default", &[]);
    r.joined(c, "all", &["--notify", "all"]);
    r.joined(c, "mention", &["--notify", "mention"]);
    r.joined(c, "none", &["--notify", "none"]);
    assert_eq!(r.member("out"), "none - - -");
    assert_eq!(r.member("default"), format!("all app {ONE} s1"));
    assert_eq!(r.member("all"), format!("all app {ONE} s1"));
    assert_eq!(r.member("mention"), format!("mention app {ONE} s1"));
    assert_eq!(r.member("none"), "none - - -");
    assert!(app.requests().is_empty(), "비어 있는 이름을 앱에 물었다");
}

#[test]
fn join_without_the_whole_address_is_not_notified() {
    let r = Rooms::new();
    r.open_review(&[]);
    for missing in ["MARU_SOCKET", "MARU_PTY_ID", "CLAUDE_CODE_SESSION_ID"] {
        for empty in [false, true] {
            let c = Claude {
                sock: Path::new("/tmp/none.sock"),
                pty: ONE,
                session: "s1",
            };
            let run = |args: &[&str]| {
                let mut cmd = r.in_claude(c, args);
                if empty {
                    cmd.env(missing, "");
                } else {
                    cmd.env_remove(missing);
                }
                cmd.output().unwrap()
            };
            let out = run(&["join", "review", "--as", "A"]);
            assert!(out.status.success(), "{}", stderr(&out));
            assert_eq!(r.member("A"), "none - - -", "{missing}");
            for notify in ["all", "mention"] {
                refused(
                    &run(&["join", "review", "--as", "B", "--notify", notify]),
                    1,
                    &format!(
                        "--notify {notify} needs a Claude Code session in an AI Maru terminal"
                    ),
                );
            }
        }
    }
    assert_eq!(r.members(1), ["A"]);
}

#[test]
fn a_member_is_notified_of_the_entries_it_chose() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &["p-all", "p-men", "p-non"]);
    r.open_review(&["A", "Z"]);
    r.joined(claude(&app, "p-all", "s1"), "all", &[]);
    r.joined(
        claude(&app, "p-men", "s2"),
        "mention",
        &["--notify", "mention"],
    );
    r.joined(claude(&app, "p-non", "s3"), "none", &["--notify", "none"]);
    let post = |args: &[&str]| {
        let mut all = vec!["post", "review"];
        all.extend(args);
        (r.ok(&all), app.notified())
    };

    let (out, got) = post(&["--as", "A", "x"]);
    assert_eq!((out.as_str(), got), ("1\n", vec!["p-all post".to_owned()]));

    let (out, got) = post(&["--as", "A", "--to", "mention", "x"]);
    assert_eq!(out, "2\n");
    assert_eq!(got, ["p-all post", "p-men post called"]);

    let (out, got) = post(&["--as", "A", "--to", "all", "--to", "none", "@mention x"]);
    assert_eq!(out, "3\nnone\tnot notified\n");
    assert_eq!(got, ["p-all post called"]);

    let (out, got) = post(&["--as", "all", "x"]);
    assert_eq!(out, "4\n");
    assert!(got.is_empty(), "자기 글로 알렸다: {got:?}");

    assert_eq!(r.ok(&["leave", "review", "--as", "Z"]), "");
    assert_eq!(app.notified(), ["p-all leave", "p-men leave"]);

    assert_eq!(r.ok(&["close", "review", "--as", "A"]), "");
    assert_eq!(app.notified(), ["p-all close", "p-men close"]);
}

#[test]
fn a_notification_says_where_the_entry_is_without_its_text() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.ok(&["new", "other"]);
    r.ok(&["new", "review"]);
    r.ok(&["join", "review", "--as", "A"]);
    r.joined(claude(&app, ONE, "s1"), "B", &[]);
    r.ok(&["post", "review", "--as", "A", "--to", "B", "본문"]);
    let got = app.requests();
    assert_eq!(got.len(), 1);
    assert_eq!(got[0]["method"], "room.notify");
    assert_eq!(
        got[0]["params"],
        json!({
            "protocol_version": 1, "pty": ONE,
            "room": "review", "id": 2, "entry": 1, "kind": "post",
            "from": "A", "to": "B", "called": true,
        })
    );
}

#[test]
fn a_post_stays_when_it_cannot_notify_and_names_who_missed_it() {
    let r = Rooms::new();
    let up = App::listening(&r, "up", &[ONE]);
    let deaf = App::listening(&r, "deaf", &[]);
    let old = App::new(&r, "old", |_| None);
    let odd = App::new(&r, "odd", |_| Some(json!("ok")));
    let gone = App::listening(&r, "gone", &[ONE]);
    r.open_review(&["A", "none"]);
    for (app, name) in [
        (&gone, "gone"),
        (&up, "up"),
        (&deaf, "deaf"),
        (&old, "old"),
        (&odd, "odd"),
    ] {
        r.joined(claude(app, ONE, "s1"), name, &[]);
    }
    r.joined(claude(&up, TWO, "s1"), "cleared", &[]);
    r.session_start(&up.sock, TWO, "s2");
    gone.stop();
    assert_eq!(
        stdout(&r.post("A", "x")),
        "1\ngone\tnot notified\ndeaf\tnot notified\nold\tnot notified\nodd\tnot notified\n\
         cleared\tnot notified\n"
    );
    assert_eq!(r.ok(&["leave", "review", "--as", "none"]), "");
    assert_eq!(r.ok(&["close", "review", "--as", "A"]), "");
    assert_eq!(r.read("gone").lines().count(), 3);
}

#[test]
fn a_silent_app_delays_a_post_only_once_and_after_its_number() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    let names = ["B", "C", "D", "E"];
    let socks = names.map(|name| r.dir.path().join(name));
    // 연결은 받지만 답하지 않는다.
    let _apps: Vec<_> = socks
        .iter()
        .map(|sock| UnixListener::bind(sock).unwrap())
        .collect();
    for (name, sock) in names.iter().zip(&socks) {
        let c = Claude {
            sock,
            pty: ONE,
            session: "s1",
        };
        r.joined(c, name, &[]);
    }
    let start = Instant::now();
    let mut child = r
        .cmd(&["post", "review", "--as", "A", "x"])
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut first = String::new();
    out.read_line(&mut first).unwrap();
    assert_eq!(first, "1\n");
    assert!(
        child.try_wait().unwrap().is_none(),
        "알림을 기다린 뒤에 번호를 찍었다"
    );
    let rest: Vec<_> = out.lines().map(Result::unwrap).collect();
    assert!(child.wait().unwrap().success());
    assert_eq!(rest, names.map(|name| format!("{name}\tnot notified")));
    // 차례로 기다리면 8초다.
    assert!(start.elapsed() < Duration::from_secs(6));
}

#[test]
fn an_entry_can_be_read_by_the_time_it_is_notified() {
    let r = Rooms::new();
    r.open_review(&["A"]);
    let db = r.db();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let app = App::new(&r, "app", move |req| {
        let last: Option<i64> = Connection::open(&db)
            .unwrap()
            .query_row("SELECT max(seq) FROM entries", [], |row| row.get(0))
            .unwrap();
        let seq = req["params"]["entry"].as_i64();
        sink.lock().unwrap().push((seq, last));
        Some(json!({ "delivered": true }))
    });
    r.joined(claude(&app, ONE, "s1"), "B", &[]);
    r.post("A", "x");
    r.ok(&["close", "review", "--as", "A"]);
    assert_eq!(
        *seen.lock().unwrap(),
        [(Some(1), Some(1)), (Some(2), Some(2))]
    );
}

#[test]
fn a_member_without_an_address_is_reported_only_when_it_was_due() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.open_review(&["A"]);
    r.joined(claude(&app, ONE, "s1"), "mention", &["--notify", "mention"]);
    r.joined(claude(&app, ONE, "s1"), "newer", &[]);
    // 더 높은 버전의 빌드가 쓴, 이 빌드가 모르는 알림 방식.
    r.sql(
        "UPDATE participants SET notify = 'digest' WHERE name = 'newer';
         UPDATE participants SET socket = NULL, pty = NULL, session = NULL WHERE name = 'mention';",
    );
    assert_eq!(stdout(&r.post("A", "x")), "1\n");
    assert_eq!(
        r.ok(&[
            "post", "review", "--as", "A", "--to", "mention", "--to", "newer", "x"
        ]),
        "2\nmention\tnot notified\nnewer\tnot notified\n"
    );
    assert!(app.notified().is_empty());
}

#[test]
fn a_post_whose_reader_is_gone_still_notifies() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.open_review(&["A"]);
    r.joined(claude(&app, ONE, "s1"), "B", &[]);
    let mut child = r
        .cmd(&["post", "review", "--as", "A", "-"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    drop(child.stdout.take());
    child.stdin.take().unwrap().write_all(b"x").unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(app.notified(), [format!("{ONE} post")]);
}

#[test]
fn a_silent_app_does_not_hold_up_leave_or_close() {
    let r = Rooms::new();
    r.open_review(&["A", "B"]);
    let sock = r.dir.path().join("silent");
    // 연결은 받지만 답하지 않는다.
    let _app = UnixListener::bind(&sock).unwrap();
    let c = Claude {
        sock: &sock,
        pty: ONE,
        session: "s1",
    };
    r.joined(c, "C", &[]);
    for args in [
        ["leave", "review", "--as", "B"],
        ["close", "review", "--as", "A"],
    ] {
        let start = Instant::now();
        assert_eq!(r.ok(&args), "");
        assert!(start.elapsed() < Duration::from_secs(6), "{args:?}");
    }
}

#[test]
fn a_post_is_addressed_to_members_only() {
    let r = Rooms::new();
    r.open_review(&["A", "B", "C"]);
    let post = |to: &[&str]| {
        let mut args = vec!["post", "review", "--as", "A"];
        for name in to {
            args.extend(["--to", name]);
        }
        args.push("x");
        r.run(&args)
    };
    refused(&post(&["B", "Z"]), 1, "Z is not in room review");
    refused(&post(&["A"]), 1, "--to A is the author of the post");
    assert_eq!(r.ok(&["read", "review", "--as", "A", "--all"]), "");

    assert_eq!(
        stdout(&post(&["C", "B", "C"])),
        "1\nB\tnot notified\nC\tnot notified\n"
    );
    assert_eq!(r.read("B"), "1\tA\tpost\tx\tC, B\n");
}

#[test]
fn a_post_can_be_refused_if_others_posted_since() {
    let r = Rooms::new();
    r.open_review(&["A", "B", "C"]);
    let post = |seen: &str| r.run(&["post", "review", "--as", "A", "--seen", seen, "x"]);
    assert_eq!(stdout(&post("0")), "1\n");
    r.ok(&["leave", "review", "--as", "C"]);
    let out = post("0");
    assert_eq!(stdout(&out), "3\n", "{}", stderr(&out));
    r.post("B", "y");
    r.post("B", "z");
    refused(
        &post("3"),
        7,
        "room review has a post after entry 3 (entry 4), so nothing was posted",
    );
    refused(
        &post("4"),
        7,
        "room review has a post after entry 4 (entry 5), so nothing was posted",
    );
    assert_eq!(stdout(&post("5")), "6\n");
    assert_eq!(stdout(&post("99")), "7\n");
    r.ok(&["close", "review", "--as", "B"]);
    refused(&post("0"), 6, "room review is closed (id 1)");
    assert_eq!(post("-1").status.code(), Some(1));
}

#[test]
fn of_posts_at_once_after_the_same_entry_only_one_is_taken() {
    let names = ["A", "B", "C", "D"];
    for _ in 0..10 {
        let r = Rooms::new();
        r.open_review(&names);
        let posts: Vec<_> = names
            .map(|name| {
                r.cmd(&["post", "review", "--as", name, "--seen", "0", "x"])
                    .spawn()
                    .unwrap()
            })
            .into();
        let mut codes: Vec<_> = posts
            .into_iter()
            .map(|p| p.wait_with_output().unwrap().status.code().unwrap())
            .collect();
        codes.sort();
        assert_eq!(codes, [0, 7, 7, 7]);
    }
}

#[test]
fn list_as_a_member_shows_its_rooms_and_the_unread_entries_of_others() {
    let r = Rooms::new();
    let header = "ID\tNAME\tLAST\tMEMBERS\tTOPIC\tUNREAD\n";
    assert_eq!(r.ok(&["list", "--as", "A"]), header);
    r.open_review(&["A", "B"]);
    r.ok(&["new", "other"]);
    r.ok(&["join", "other", "--as", "B"]);
    r.post("B", "x");
    r.post("B", "y");
    r.post("A", "z");
    let row = |unread: &str| format!("{header}1\treview\t3\tA, B\t설계 검토\t{unread}\n");
    assert_eq!(r.ok(&["list", "--as", "A"]), row("2"));
    r.read("A");
    assert_eq!(r.ok(&["list", "--as", "A"]), row("0"));
    assert_eq!(
        r.ok(&["list", "--as", "B"]),
        format!("{}2\tother\t0\tB\t\t0\n", row("1"))
    );
    assert_eq!(r.ok(&["list", "--as", "Z"]), header);
    r.ok(&["close", "review", "--as", "B"]);
    assert_eq!(
        r.ok(&["list", "--closed", "--as", "A"]),
        format!("{header}1\treview\t4\tA, B\t설계 검토\t1\n")
    );
}

#[test]
fn joining_again_from_the_same_pane_takes_this_session_and_choice() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.open_review(&["B"]);
    r.joined(claude(&app, ONE, "s1"), "A", &["--notify", "mention"]);
    r.post("B", "x");
    r.read("A");
    r.post("B", "y");

    // 압축 뒤의 같은 세션.
    r.joined(claude(&app, ONE, "s1"), "A", &["--notify", "mention"]);
    assert_eq!(r.member("A"), format!("mention app {ONE} s1"));
    r.joined(claude(&app, ONE, "s1"), "A", &[]);
    assert_eq!(r.member("A"), format!("all app {ONE} s1"));
    // `/clear` 뒤의 새 세션. hook 이 주소를 비우기 전이어도 같은 pane 이면 받는다.
    r.joined(claude(&app, ONE, "s2"), "A", &[]);
    assert_eq!(r.member("A"), format!("all app {ONE} s2"));
    r.session_start(&app.sock, ONE, "s3");
    assert_eq!(r.member("A"), "all - - -");
    r.joined(claude(&app, ONE, "s3"), "A", &[]);
    assert_eq!(r.member("A"), format!("all app {ONE} s3"));
    r.joined(claude(&app, ONE, "s3"), "A", &["--notify", "none"]);
    assert_eq!(r.member("A"), "none - - -");

    let asked = app.requests();
    assert!(
        asked.iter().all(|r| r["method"] != "room.listening"),
        "같은 pane 을 앱에 물었다: {asked:?}"
    );
    assert_eq!(r.members(1), ["B", "A"]);
    assert_eq!(r.read("A"), "2\tB\tpost\ty\t\n");
}

#[test]
fn a_shell_in_the_same_pane_can_join_again() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.open_review(&[]);
    r.joined(claude(&app, ONE, "s1"), "A", &[]);
    let mut cmd = r.in_claude(claude(&app, ONE, "s1"), &["join", "review", "--as", "A"]);
    let out = cmd.env_remove("CLAUDE_CODE_SESSION_ID").output().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(r.member("A"), "none - - -");
}

#[test]
fn a_name_held_by_a_listening_claude_is_refused() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE, TWO]);
    let other = App::listening(&r, "other", &[ONE]);
    r.open_review(&[]);
    r.joined(claude(&app, ONE, "s1"), "A", &[]);
    let refusal =
        format!("A is already in room review, as a Claude Code session in terminal {ONE}");
    refused(
        &r.join_claude(claude(&app, TWO, "s2"), "A", &[]),
        1,
        &refusal,
    );
    // 다른 앱의 같은 pty id 는 다른 pane 이다.
    refused(
        &r.join_claude(claude(&other, ONE, "s1"), "A", &[]),
        1,
        &refusal,
    );
    refused(&r.run(&["join", "review", "--as", "A"]), 1, &refusal);
    refused(
        &r.join_claude(claude(&app, TWO, "s2"), "A", &["--notify", "none"]),
        1,
        &refusal,
    );
    assert_eq!(r.member("A"), format!("all app {ONE} s1"));
    let asked = app.requests();
    assert_eq!(asked.len(), 4);
    for req in asked {
        assert_eq!(req["method"], "room.listening");
        assert_eq!(req["params"], json!({ "protocol_version": 1, "pty": ONE }));
    }
}

#[test]
fn a_name_whose_claude_no_longer_listens_moves_to_the_new_pane() {
    for (label, old) in [("ended", 0), ("app gone", 1), ("old app", 2)] {
        let r = Rooms::new();
        let app = match old {
            2 => App::new(&r, "app", |_| None),
            _ => App::listening(&r, "app", &[]),
        };
        let new = App::listening(&r, "new", &[TWO]);
        r.open_review(&["B"]);
        r.joined(claude(&app, ONE, "s1"), "A", &[]);
        r.post("B", "x");
        r.read("A");
        r.post("B", "y");
        if old == 1 {
            app.stop();
        }
        r.joined(claude(&new, TWO, "s2"), "A", &["--notify", "mention"]);
        assert_eq!(r.member("A"), format!("mention new {TWO} s2"), "{label}");
        assert_eq!(r.read("A"), "2\tB\tpost\ty\t\n", "{label}");
    }
}

#[test]
fn a_name_taken_while_join_asks_is_asked_about_again() {
    let r = Rooms::new();
    r.open_review(&[]);
    let winner = App::listening(&r, "winner", &[TWO]);
    let (db, sock) = (r.db(), winner.sock.clone());
    let app = App::new(&r, "app", move |_| {
        Connection::open(&db)
            .unwrap()
            .execute(
                "UPDATE participants SET socket = ?1, pty = ?2, session = 's2' WHERE name = 'A'",
                [sock.to_str().unwrap(), TWO],
            )
            .unwrap();
        Some(json!({ "listening": false }))
    });
    r.joined(claude(&app, ONE, "s1"), "A", &[]);
    refused(
        &r.run(&["join", "review", "--as", "A"]),
        1,
        &format!("A is already in room review, as a Claude Code session in terminal {TWO}"),
    );
    assert_eq!(r.member("A"), format!("all winner {TWO} s2"));
}

#[test]
fn a_room_or_member_gone_while_join_asks_is_looked_up_again() {
    let asked = |sql: &'static str| {
        let r = Rooms::new();
        r.open_review(&[]);
        let db = r.db();
        let app = App::new(&r, "app", move |_| {
            Connection::open(&db).unwrap().execute(sql, []).unwrap();
            Some(json!({ "listening": false }))
        });
        r.joined(claude(&app, ONE, "s1"), "A", &[]);
        let out = r.join_claude(claude(&app, TWO, "s2"), "A", &[]);
        (r, out)
    };
    let (_, out) = asked("UPDATE rooms SET closed_ms = 0");
    assert_eq!(out.status.code(), Some(6), "{}", stderr(&out));

    let (r, out) = asked("DELETE FROM participants WHERE name = 'A'");
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(r.member("A"), format!("all app {TWO} s2"));
}

#[test]
fn of_claudes_joining_one_name_at_once_only_one_has_it() {
    for _ in 0..10 {
        let r = Rooms::new();
        r.open_review(&[]);
        let ptys = ["p-1", "p-2", "p-3", "p-4"];
        let app = App::listening(&r, "app", &ptys);
        let joins: Vec<_> = ptys
            .map(|pty| {
                let mut cmd = r.in_claude(claude(&app, pty, pty), &["join", "review", "--as", "A"]);
                cmd.spawn().unwrap()
            })
            .into();
        let joined: Vec<_> = joins
            .into_iter()
            .zip(ptys)
            .filter_map(|(j, pty)| {
                j.wait_with_output()
                    .unwrap()
                    .status
                    .success()
                    .then_some(pty)
            })
            .collect();
        assert_eq!(joined.len(), 1, "{joined:?}");
        assert_eq!(r.member("A"), format!("all app {0} {0}", joined[0]));
    }
}

#[test]
fn a_new_session_in_a_pane_clears_only_the_addresses_of_the_old_one() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE, TWO]);
    let other = App::listening(&r, "other", &[ONE]);
    r.open_review(&["B"]);
    r.joined(claude(&app, ONE, "s1"), "old", &["--notify", "mention"]);
    r.joined(claude(&app, ONE, "s2"), "same", &[]);
    r.joined(claude(&app, TWO, "s1"), "pane", &[]);
    r.joined(claude(&other, ONE, "s1"), "app", &[]);
    r.post("B", "x");
    r.read("old");
    app.requests();

    r.session_start(&app.sock, ONE, "s2");
    assert_eq!(r.member("old"), "mention - - -");
    assert_eq!(r.member("same"), format!("all app {ONE} s2"));
    assert_eq!(r.member("pane"), format!("all app {TWO} s1"));
    assert_eq!(r.member("app"), format!("all other {ONE} s1"));
    assert_eq!(r.members(1), ["B", "old", "same", "pane", "app"]);
    assert_eq!(r.read("old"), "");
    assert!(app.requests().is_empty(), "hook 이 앱에 요청했다");
}

#[test]
fn the_session_start_hook_greets_whatever_the_room_file_is() {
    let sock = Path::new("/tmp/none.sock");
    let start = |r: &Rooms| r.session_start(sock, ONE, "s2");
    let address =
        format!("UPDATE participants SET socket = '/tmp/none.sock', pty = '{ONE}', session = 's1'");

    let r = Rooms::new();
    start(&r);
    assert!(!r.db().exists(), "hook 이 방 파일을 만들었다");
    assert!(!r.db().parent().unwrap().exists());

    let r = Rooms::new();
    r.v1("");
    start(&r);
    assert_eq!(r.version(), 1, "hook 이 스키마를 올렸다");

    let r = Rooms::new();
    r.v1("");
    std::fs::write(r.db(), "not a database, but long enough to look like one").unwrap();
    start(&r);

    let r = Rooms::new();
    r.open_review(&["A"]);
    r.sql(&address);
    let lock = Connection::open(r.db()).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let begun = Instant::now();
    start(&r);
    assert!(
        begun.elapsed() < Duration::from_secs(4),
        "잠금을 오래 기다렸다"
    );
    lock.execute_batch("ROLLBACK").unwrap();

    let out = r.hook(sock, ONE, r#"{"hook_event_name":"SessionStart"}"#);
    greets(&out, ONE);
    let out = r.hook(
        sock,
        ONE,
        r#"{"hook_event_name":"UserPromptSubmit","session_id":"s2"}"#,
    );
    assert!(out.status.success() && out.stdout.is_empty());
    assert_eq!(r.member("A"), format!("none none.sock {ONE} s1"));
    start(&r);
    assert_eq!(r.member("A"), "none - - -");
}

impl Rooms {
    fn v1(&self, rows: &str) {
        std::fs::create_dir_all(self.db().parent().unwrap()).unwrap();
        self.sql(&format!(
            "CREATE TABLE rooms (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                topic TEXT NOT NULL DEFAULT '',
                created_ms INTEGER NOT NULL,
                closed_ms INTEGER
            );
            CREATE UNIQUE INDEX rooms_open_name ON rooms(name) WHERE closed_ms IS NULL;
            CREATE TABLE participants (
                room INTEGER NOT NULL,
                name TEXT NOT NULL,
                read_seq INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (room, name)
            );
            CREATE TABLE entries (
                room INTEGER NOT NULL,
                seq INTEGER NOT NULL,
                author TEXT NOT NULL,
                kind TEXT NOT NULL,
                text TEXT NOT NULL DEFAULT '',
                at_ms INTEGER NOT NULL,
                PRIMARY KEY (room, seq)
            );
            {rows}
            PRAGMA user_version = 1;"
        ));
    }

    fn version(&self) -> i64 {
        Connection::open(self.db())
            .unwrap()
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap()
    }
}

const V1_ROWS: &str = "INSERT INTO rooms VALUES (1, 'review', '', 0, NULL);
    INSERT INTO participants VALUES (1, 'A', 1);
    INSERT INTO entries VALUES (1, 1, 'A', 'post', '옛 글', 0);";

#[test]
fn an_older_file_keeps_its_rooms_and_members() {
    let r = Rooms::new();
    r.v1(V1_ROWS);
    assert_eq!(
        r.ok(&["read", "review", "--as", "A", "--all"]),
        "1\tA\tpost\t옛 글\t\n"
    );
    assert_eq!(r.version(), 2);
    assert_eq!(r.member("A"), "none - - -");
    assert_eq!(
        r.ok(&["list", "--as", "A"]),
        "ID\tNAME\tLAST\tMEMBERS\tTOPIC\tUNREAD\n1\treview\t1\tA\t\t0\n"
    );
}

#[test]
fn an_older_file_opened_at_once_is_upgraded_once() {
    for _ in 0..20 {
        let r = Rooms::new();
        r.v1(V1_ROWS);
        let children: Vec<_> = (0..8)
            .map(|i| {
                r.cmd(&["join", "review", "--as", &format!("m{i}")])
                    .spawn()
                    .unwrap()
            })
            .collect();
        for child in children {
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success(), "{}", stderr(&out));
        }
        assert_eq!(r.members(1).len(), 9);
        assert_eq!(r.version(), 2);
    }
}

#[test]
fn rows_an_older_build_adds_are_members_and_entries_too() {
    let r = Rooms::new();
    let app = App::listening(&r, "app", &[ONE]);
    r.open_review(&[]);
    r.joined(claude(&app, ONE, "s1"), "A", &[]);
    // 버전 1 의 `maru` 가 쓰는 열만 쓴다.
    r.sql(
        "INSERT OR IGNORE INTO participants (room, name) VALUES (1, 'old');
         INSERT INTO entries (room, seq, author, kind, text, at_ms)
         VALUES (1, 1, 'old', 'post', 'x', 0);",
    );
    assert_eq!(r.read("A"), "1\told\tpost\tx\t\n");
    assert_eq!(r.member("old"), "none - - -");
    assert_eq!(
        stdout(&r.run(&["post", "review", "--as", "old", "y"])),
        "2\n"
    );
    assert_eq!(app.notified(), [format!("{ONE} post")]);
    r.joined(claude(&app, TWO, "s2"), "old", &[]);
    assert_eq!(r.member("old"), format!("all app {TWO} s2"));
}
