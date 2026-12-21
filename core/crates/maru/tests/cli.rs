use nix::sys::signal::{Signal, kill};
use nix::unistd::Pid;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const PTY: &str = "p-test";

fn tmpdir() -> tempfile::TempDir {
    // macOS 의 기본 temp 디렉토리는 길어서 소켓 경로 한도에 가까워진다.
    tempfile::Builder::new()
        .prefix("mc")
        .tempdir_in("/tmp")
        .unwrap()
}

/// CLI 가 연결하지 않고 끝나도 테스트가 멈추지 않게.
fn accept_within(listener: &UnixListener) -> UnixStream {
    listener.set_nonblocking(true).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).unwrap();
                return stream;
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                assert!(Instant::now() < deadline, "CLI 가 연결하지 않았다");
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => panic!("{e}"),
        }
    }
}

fn accept_request(listener: &UnixListener) -> (UnixStream, Value) {
    let stream = accept_within(listener);
    let mut line = String::new();
    BufReader::new(&stream).read_line(&mut line).unwrap();
    (stream, serde_json::from_str(&line).unwrap())
}

fn serve_once(
    sock: &Path,
    reply: impl FnOnce(&Value) -> Option<String> + Send + 'static,
) -> JoinHandle<Value> {
    let listener = UnixListener::bind(sock).unwrap();
    std::thread::spawn(move || {
        let (stream, req) = accept_request(&listener);
        match reply(&req) {
            Some(out) => writeln!(&stream, "{out}").unwrap(),
            // 답하지 않는 앱 — CLI 가 먼저 끊을 때까지 연결을 쥐고 있는다.
            None => {
                let mut rest = String::new();
                let _ = BufReader::new(&stream).read_line(&mut rest);
            }
        }
        req
    })
}

fn maru(sock: Option<&Path>, args: &[&str]) -> Output {
    maru_with(sock, args, Stdio::null())
        .wait_with_output()
        .unwrap()
}

fn maru_cmd(sock: Option<&Path>, args: &[&str]) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_maru"));
    cmd.args(args)
        .env_remove("MARU_SOCKET")
        .env_remove("MARU_PTY_ID")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(sock) = sock {
        cmd.env("MARU_SOCKET", sock).env("MARU_PTY_ID", PTY);
    }
    cmd
}

fn maru_with(sock: Option<&Path>, args: &[&str], stdin: Stdio) -> Child {
    maru_cmd(sock, args).stdin(stdin).spawn().unwrap()
}

fn maru_input(sock: Option<&Path>, args: &[&str], input: &[u8]) -> Output {
    run_with_input(maru_cmd(sock, args), input)
}

fn run_with_input(mut cmd: Command, input: &[u8]) -> Output {
    let mut child = cmd.stdin(Stdio::piped()).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    let input = input.to_vec();
    // CLI 가 다 읽기 전에 끝나면 쓰기가 EPIPE 로 실패한다.
    let writer = std::thread::spawn(move || {
        let _ = stdin.write_all(&input);
    });
    let out = wait_within(child);
    writer.join().unwrap();
    out
}

/// CLI 가 stdin 을 기다리며 멈춰도 테스트가 멈추지 않게.
fn wait_within(mut child: Child) -> Output {
    let deadline = Instant::now() + Duration::from_secs(15);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("CLI 가 끝나지 않았다");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    child.wait_with_output().unwrap()
}

fn assert_fails_with(out: &Output, expected: &str) {
    assert_eq!(out.status.code(), Some(1), "{}", stderr(out));
    assert!(stderr(out).contains(expected), "{}", stderr(out));
}

fn stdout(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn stderr(out: &Output) -> String {
    String::from_utf8_lossy(&out.stderr).into_owned()
}

fn result(req: &Value, result: Value) -> Option<String> {
    Some(json!({ "jsonrpc": "2.0", "id": req["id"], "result": result }).to_string())
}

fn error(req: &Value, code: i64, message: &str, data: Value) -> Option<String> {
    Some(
        json!({
            "jsonrpc": "2.0",
            "id": req["id"],
            "error": { "code": code, "message": message, "data": data },
        })
        .to_string(),
    )
}

fn sock_in(tmp: &tempfile::TempDir) -> PathBuf {
    tmp.path().join("app.sock")
}

#[test]
fn ping_sends_a_versioned_request_and_prints_the_pty() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        result(req, json!({ "pty": req["params"]["pty"] }))
    });

    let out = maru(Some(&sock), &["ping"]);
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), format!("pong (pty {PTY})\n"));
    assert_eq!(req["jsonrpc"], "2.0");
    assert_eq!(req["method"], "ping");
    assert!(req["id"].is_number() || req["id"].is_string(), "{req}");
    assert_eq!(req["params"]["protocol_version"], 1);
    assert_eq!(req["params"]["pty"], PTY);
}

#[test]
fn outside_an_app_terminal_it_says_so() {
    let out = maru(None, &["ping"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(stderr(&out).starts_with("maru: "), "{}", stderr(&out));
    assert!(stderr(&out).contains("MARU_SOCKET"), "{}", stderr(&out));
}

#[test]
fn a_missing_socket_names_the_path() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let out = maru(Some(&sock), &["ping"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(
        stderr(&out).contains(&sock.display().to_string()),
        "{}",
        stderr(&out)
    );
}

#[test]
fn a_version_mismatch_shows_both_versions() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32000,
            "protocol version mismatch",
            json!({ "code": "protocol_mismatch", "protocol_version": 7 }),
        )
    });
    let out = maru(Some(&sock), &["ping"]);
    server.join().unwrap();
    assert_eq!(out.status.code(), Some(1));
    let err = stderr(&out);
    assert!(err.contains("v7") && err.contains("v1"), "{err}");
}

#[test]
fn other_app_errors_pass_the_message_through() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32601,
            "unknown method: ping",
            json!({ "code": "unknown_method" }),
        )
    });
    let out = maru(Some(&sock), &["ping"]);
    server.join().unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(stderr(&out), "maru: unknown method: ping\n");
}

#[test]
fn an_app_that_hangs_up_without_answering_is_an_error() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let listener = UnixListener::bind(&sock).unwrap();
    let server = std::thread::spawn(move || drop(accept_within(&listener)));
    let out = maru(Some(&sock), &["ping"]);
    server.join().unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(stderr(&out).starts_with("maru: "), "{}", stderr(&out));
}

#[test]
fn an_app_that_never_answers_times_out() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |_| None);
    let started = Instant::now();
    let out = maru(Some(&sock), &["ping"]);
    server.join().unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(stderr(&out).contains("did not answer"), "{}", stderr(&out));
    assert!(started.elapsed() < Duration::from_secs(20));
}

fn ping_against(reply: impl FnOnce(&Value) -> Option<String> + Send + 'static) -> Output {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, reply);
    let out = maru(Some(&sock), &["ping"]);
    server.join().unwrap();
    out
}

#[test]
fn malformed_answers_are_errors() {
    type Reply = fn(&Value) -> Option<String>;
    let cases: [(&str, Reply); 3] = [
        ("not json", |_| Some("{nope".into())),
        ("neither result nor error", |req| {
            Some(json!({ "jsonrpc": "2.0", "id": req["id"] }).to_string())
        }),
        ("result without pty", |req| result(req, json!({}))),
    ];
    for (name, reply) in cases {
        let out = ping_against(reply);
        assert_eq!(out.status.code(), Some(1), "{name}");
        assert!(
            stderr(&out).starts_with("maru: "),
            "{name}: {}",
            stderr(&out)
        );
        assert!(stdout(&out).is_empty(), "{name}: {}", stdout(&out));
    }
}

#[test]
fn a_mismatch_without_the_app_version_still_reads() {
    let out = ping_against(|req| {
        error(
            req,
            -32000,
            "protocol version mismatch",
            json!({ "code": "protocol_mismatch" }),
        )
    });
    assert_eq!(out.status.code(), Some(1));
    assert!(!stderr(&out).contains("null"), "{}", stderr(&out));
}

#[test]
fn one_missing_or_empty_variable_is_outside_an_app_terminal() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let cases: [(&str, &[(&str, &str)]); 3] = [
        ("socket only", &[("MARU_SOCKET", "/tmp/x.sock")]),
        ("pty only", &[("MARU_PTY_ID", PTY)]),
        (
            "empty pty",
            &[("MARU_SOCKET", sock.to_str().unwrap()), ("MARU_PTY_ID", "")],
        ),
    ];
    for (name, vars) in cases {
        let out = Command::new(env!("CARGO_BIN_EXE_maru"))
            .arg("ping")
            .env_remove("MARU_SOCKET")
            .env_remove("MARU_PTY_ID")
            .envs(vars.iter().copied())
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(1), "{name}");
        assert!(
            stderr(&out).contains("MARU_SOCKET"),
            "{name}: {}",
            stderr(&out)
        );
    }
}

#[test]
fn a_usage_error_exits_with_1() {
    let out = maru(None, &["no-such-command"]);
    assert_eq!(out.status.code(), Some(1));
}

#[test]
fn version_does_not_need_the_app() {
    let out = maru(None, &["--version"]);
    assert!(out.status.success());
    assert!(stdout(&out).starts_with("maru "), "{}", stdout(&out));
}

#[test]
fn canvas_put_sends_stdin_unchanged_and_prints_the_id() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "id": "doc-1" })));
    let text = "# 제목\r\n\nbody\n\n";

    let out = maru_input(Some(&sock), &["canvas", "put"], text.as_bytes());
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "doc-1\n");
    assert_eq!(req["method"], "canvas.put");
    assert_eq!(req["params"]["protocol_version"], 1);
    assert_eq!(req["params"]["pty"], PTY);
    assert_eq!(req["params"]["text"], text);
    assert!(req["params"].get("id").is_none(), "{req}");
    assert!(req["params"].get("title").is_none(), "{req}");
}

#[test]
fn canvas_put_passes_id_and_title() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        result(req, json!({ "id": req["params"]["id"] }))
    });

    let args = ["canvas", "put", "--id", "plan", "--title", "Plan"];
    let out = maru_input(Some(&sock), &args, b"x");
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "plan\n");
    assert_eq!(req["params"]["id"], "plan");
    assert_eq!(req["params"]["title"], "Plan");
}

#[test]
fn canvas_put_passes_id_and_title_with_a_file() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let note = tmp.path().join("note.md");
    std::fs::write(&note, "# from file\n").unwrap();
    let server = serve_once(&sock, |req| {
        result(req, json!({ "id": req["params"]["id"] }))
    });

    let args = [
        "canvas",
        "put",
        "--id",
        "plan",
        "--title",
        "Plan",
        note.to_str().unwrap(),
    ];
    let out = maru_input(Some(&sock), &args, b"");
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "plan\n");
    assert_eq!(req["params"]["path"], note.to_str().unwrap());
    assert_eq!(req["params"]["id"], "plan");
    assert_eq!(req["params"]["title"], "Plan");
}

#[test]
fn canvas_put_sends_a_file_as_its_absolute_path_and_ignores_stdin() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let note = tmp.path().join("note.md");
    std::fs::write(&note, "# from file\n").unwrap();
    let server = serve_once(&sock, |req| result(req, json!({ "id": "f" })));

    let args = ["canvas", "put", note.to_str().unwrap()];
    let out = maru_input(Some(&sock), &args, b"# from stdin");
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["path"], note.to_str().unwrap());
    assert!(req["params"].get("text").is_none(), "{req}");
}

#[test]
fn canvas_put_joins_a_relative_file_to_the_cwd_without_reading_it_or_resolving_links() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    // `maru` 는 파일을 읽지 않고 경로만 보내므로, 내용이 UTF-8 이 아니어도 된다. `maru` 가 파일을 읽었다면 UTF-8 이
    // 아닌 이 바이트에서 실패한다.
    std::fs::write(tmp.path().join("shot.png"), [0xff]).unwrap();
    std::fs::create_dir(tmp.path().join("sub")).unwrap();
    std::os::unix::fs::symlink(tmp.path().join("shot.png"), tmp.path().join("link.png")).unwrap();
    // 프로세스의 cwd 는 `/tmp` 가 풀린 `/private/tmp` 아래다.
    let cwd = std::fs::canonicalize(tmp.path()).unwrap();
    for (file, sent) in [
        ("sub/../shot.png", cwd.join("sub/../shot.png")),
        ("./link.png", cwd.join("link.png")),
    ] {
        let _ = std::fs::remove_file(&sock);
        let server = serve_once(&sock, |req| result(req, json!({ "id": "f" })));
        let mut cmd = maru_cmd(Some(&sock), &["canvas", "put", file]);
        cmd.current_dir(tmp.path());
        let out = run_with_input(cmd, b"");
        let req = server.join().unwrap();

        assert!(out.status.success(), "{file}: {}", stderr(&out));
        assert_eq!(req["params"]["path"], sent.to_str().unwrap(), "{file}");
    }
}

#[test]
fn canvas_put_dash_reads_stdin() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "id": "s" })));

    let out = maru_input(Some(&sock), &["canvas", "put", "-"], b"# from stdin");
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["text"], "# from stdin");
}

#[test]
fn canvas_put_drops_one_leading_bom_from_stdin() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "id": "b" })));
    let out = maru_input(
        Some(&sock),
        &["canvas", "put"],
        "\u{feff}\u{feff}# 제목\n".as_bytes(),
    );
    let req = server.join().unwrap();

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["text"], "\u{feff}# 제목\n");
}

#[test]
fn canvas_put_rejects_bad_input_without_reaching_the_app() {
    let tmp = tmpdir();
    // 소켓이 없어서, 연결을 시도했다면 "cannot reach the app" 이 나온다.
    let sock = sock_in(&tmp);
    let cases: [(&[&str], &[u8], &str); 5] = [
        (&["canvas", "put"], b"", "stdin is empty"),
        (&["canvas", "put"], b" \n\t\r\n", "stdin is empty"),
        (
            &["canvas", "put"],
            "\u{feff}\n".as_bytes(),
            "stdin is empty",
        ),
        (
            &["canvas", "put"],
            &[0x23, 0x20, 0xff, 0xfe],
            "stdin is not UTF-8",
        ),
        (
            &["canvas", "put", "--id", ""],
            b"# x",
            "--id must not be empty",
        ),
    ];
    for (args, input, expected) in cases {
        assert_fails_with(&maru_input(Some(&sock), args, input), expected);
    }
}

#[test]
fn canvas_put_rejects_missing_files_and_non_regular_files_without_reaching_the_app() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let missing = tmp.path().join("missing.md");
    let fifo = tmp.path().join("fifo.md");
    assert!(
        Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success()
    );
    let cases = [
        (
            missing.clone(),
            format!("cannot read {}", missing.display()),
        ),
        (
            tmp.path().to_path_buf(),
            format!("{} is not a file", tmp.path().display()),
        ),
        (fifo.clone(), format!("{} is not a file", fifo.display())),
    ];
    for (path, expected) in cases {
        let args = ["canvas", "put", path.to_str().unwrap()];
        assert_fails_with(&maru_input(Some(&sock), &args, b""), &expected);
    }
}

#[test]
fn canvas_put_with_terminal_stdin_fails_without_waiting() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    for args in [&["canvas", "put"][..], &["canvas", "put", "-"]] {
        let pty = nix::pty::openpty(None, None).unwrap();
        let child = maru_with(Some(&sock), args, Stdio::from(pty.slave));
        let out = wait_within(child);
        drop(pty.master);
        assert_fails_with(&out, "pipe markdown into stdin");
    }
}

fn endless() -> (Child, Stdio) {
    let mut yes = Command::new("yes").stdout(Stdio::piped()).spawn().unwrap();
    let out = Stdio::from(yes.stdout.take().unwrap());
    (yes, out)
}

#[test]
fn canvas_put_stops_reading_past_what_the_app_accepts() {
    let tmp = tmpdir();
    // 소켓이 없어서, 연결을 시도했다면 "cannot reach the app" 이 나온다.
    let sock = sock_in(&tmp);
    let (mut yes, input) = endless();
    let out = wait_within(maru_with(Some(&sock), &["canvas", "put"], input));
    let _ = yes.kill();
    let _ = yes.wait();
    assert_fails_with(&out, "stdin is larger than 16 MiB");
}

#[test]
fn canvas_put_outside_an_app_terminal_fails_before_reading() {
    let (mut yes, input) = endless();
    let out = wait_within(maru_with(None, &["canvas", "put"], input));
    let _ = yes.kill();
    let _ = yes.wait();
    assert_fails_with(&out, "not inside an AI Maru terminal");
}

#[test]
fn canvas_put_shows_the_apps_reason() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32600,
            "request line exceeds 16777216 bytes",
            json!({ "code": "too_large" }),
        )
    });
    let out = maru_input(Some(&sock), &["canvas", "put"], b"x");
    server.join().unwrap();
    assert_fails_with(&out, "request line exceeds");
}

#[test]
fn canvas_put_needs_an_id_in_the_answer() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({})));
    let out = maru_input(Some(&sock), &["canvas", "put"], b"x");
    server.join().unwrap();
    assert_fails_with(&out, "without a document id");
}

fn maru_claude(sock: &Path, args: &[&str], input: &[u8], vars: &[(&str, &str)]) -> Output {
    let mut cmd = maru_cmd(Some(sock), args);
    cmd.current_dir(sock.parent().unwrap())
        .env("HOME", "/h")
        .env_remove("CLAUDE_CONFIG_DIR");
    for (k, v) in vars {
        cmd.env(k, v);
    }
    run_with_input(cmd, input)
}

#[test]
fn claude_hook_on_session_start_tells_claude_its_pty_and_the_inbox() {
    for source in ["startup", "resume", "clear", "compact"] {
        let tmp = tmpdir();
        // 듣는 앱이 없는 소켓 경로다 — hook 은 앱에 아무것도 보내지 않는다.
        let sock = sock_in(&tmp);
        let input = format!(
            r#"{{"session_id":"c-1","hook_event_name":"SessionStart","source":"{source}"}}"#
        );
        let out = maru_claude(&sock, &["claude", "hook"], input.as_bytes(), &[]);
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(
            stdout(&out),
            format!(
                "You are in AI Maru pty {PTY}. Messages from other ptys arrive as\n\
                 monitor notifications. Send: `maru inbox push <pty> <message>`. Unread: `maru inbox read`.\n\
                 Background processes (dev servers, builds, watchers): `maru job new --name <name> <command>`.\n\
                 When one exits on its own you get a {{\"event\":\"job\"}} notification; `maru job read <name>` shows its output.\n"
            )
        );
    }
}

#[test]
fn claude_hook_on_other_events_does_nothing() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let input =
        br#"{"session_id":"c-1","hook_event_name":"UserPromptSubmit","prompt":"hi","cwd":"/x"}"#;
    let out = maru_claude(&sock, &["claude", "hook"], input, &[]);
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
}

#[test]
fn claude_hook_on_notification_passes_it_to_the_app() {
    let cases = [
        (
            r#"{"hook_event_name":"Notification","notification_type":"permission_prompt","message":"Claude needs your permission","cwd":"/x"}"#,
            json!({ "type": "permission_prompt", "message": "Claude needs your permission" }),
        ),
        (
            r#"{"hook_event_name":"Notification","notification_type":"plugin_notification","message":"m","title":"T"}"#,
            json!({ "type": "plugin_notification", "message": "m", "title": "T" }),
        ),
        // 종류가 없는 입력도 넘긴다 — 무엇을 보일지는 앱이 정한다.
        (
            r#"{"hook_event_name":"Notification","message":"m"}"#,
            json!({ "message": "m" }),
        ),
        (
            r#"{"hook_event_name":"Notification","notification_type":"permission_prompt","message":1}"#,
            json!({ "type": "permission_prompt", "message": "" }),
        ),
    ];
    for (input, expected) in cases {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru_claude(&sock, &["claude", "hook"], input.as_bytes(), &[]);
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(stdout(&out), "");
        assert_eq!(req["method"], "claude.notification");
        let mut params = req["params"].as_object().unwrap().clone();
        assert_eq!(params.remove("pty"), Some(json!(PTY)));
        assert!(params.remove("protocol_version").is_some());
        assert_eq!(Value::Object(params), expected);
    }
}

#[test]
fn claude_hook_on_notification_fails_when_the_app_refuses() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32601,
            "unknown method claude.notification",
            json!({ "code": "unknown_method" }),
        )
    });
    let input =
        br#"{"hook_event_name":"Notification","notification_type":"idle_prompt","message":"m"}"#;
    let out = maru_claude(&sock, &["claude", "hook"], input, &[]);
    assert_fails_with(&out, "unknown method claude.notification");
    server.join().unwrap();
}

#[test]
fn claude_hook_rejects_payloads_it_cannot_use() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let cases: [(&[u8], &str); 2] = [
        (b"not json", "stdin is not a hook payload"),
        (br#"{"session_id":"c-1"}"#, "no hook_event_name"),
    ];
    for (input, expected) in cases {
        let out = maru_claude(&sock, &["claude", "hook"], input, &[]);
        assert_fails_with(&out, expected);
    }
}

#[test]
fn claude_hook_outside_an_app_terminal_says_so() {
    let out = maru(None, &["claude", "hook"]);
    assert_fails_with(&out, "not inside an AI Maru terminal");
}

#[test]
fn claude_commands_are_hidden_from_help() {
    let out = maru(None, &["--help"]);
    assert!(out.status.success(), "{}", stderr(&out));
    assert!(!stdout(&out).contains("claude"), "{}", stdout(&out));
}

fn monitor_at(sock: Option<&Path>, stdout: Stdio) -> Child {
    maru_cmd(sock, &["claude", "monitor"])
        .stdin(Stdio::null())
        .stdout(stdout)
        .spawn()
        .unwrap()
}

/// 듣는 앱이 없는 소켓 경로로 띄운다 — 앱에 닿지 않아도 stdout 이 닫힐 때까지 기다린다.
fn monitor(tmp: &tempfile::TempDir, stdout: Stdio) -> Child {
    monitor_at(Some(&sock_in(tmp)), stdout)
}

fn assert_running(child: &mut Child) {
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        child.try_wait().unwrap().is_none(),
        "monitor 가 먼저 끝났다"
    );
}

fn send(child: &Child, signal: Signal) {
    kill(Pid::from_raw(child.id() as i32), signal).unwrap();
}

fn assert_ends_when_closed(mut child: Child, close: impl FnOnce(&mut Child)) {
    assert_running(&mut child);
    close(&mut child);
    let out = wait_within(child);
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
}

#[test]
fn claude_monitor_writes_nothing_and_ends_on_sigterm() {
    let tmp = tmpdir();
    let mut child = monitor(&tmp, Stdio::piped());
    assert_running(&mut child);
    send(&child, Signal::SIGTERM);
    let out = wait_within(child);
    assert_eq!(out.status.signal(), Some(Signal::SIGTERM as i32));
    assert!(out.stdout.is_empty(), "{:?}", out.stdout);
}

#[test]
fn claude_monitor_ends_when_the_pipe_reader_closes() {
    let tmp = tmpdir();
    assert_ends_when_closed(monitor(&tmp, Stdio::piped()), |child| {
        drop(child.stdout.take())
    });
}

#[test]
fn claude_monitor_ends_when_the_socket_peer_closes() {
    // Claude Code 는 monitor 의 stdout 에 socket 을 준다.
    let tmp = tmpdir();
    let (ours, theirs) = UnixStream::pair().unwrap();
    assert_ends_when_closed(monitor(&tmp, Stdio::from(OwnedFd::from(theirs))), |_| {
        drop(ours)
    });
}

#[test]
fn claude_monitor_still_ends_after_a_stop_and_continue() {
    let tmp = tmpdir();
    assert_ends_when_closed(monitor(&tmp, Stdio::piped()), |child| {
        send(child, Signal::SIGSTOP);
        send(child, Signal::SIGCONT);
        assert_running(child);
        drop(child.stdout.take())
    });
}

#[test]
fn claude_monitor_on_dev_null_fails() {
    let tmp = tmpdir();
    let out = wait_within(monitor(&tmp, Stdio::null()));
    assert_fails_with(&out, "cannot watch stdout");
}

/// 앱처럼 다른 이름으로 듣기 시작한 뒤 소켓을 옮긴다 — 경로가 보이면 이미 connect 를 받는다.
fn listen_like_the_app(sock: &Path) -> UnixListener {
    let tmp = sock.with_file_name(".sock");
    let listener = UnixListener::bind(&tmp).unwrap();
    std::fs::rename(&tmp, sock).unwrap();
    listener
}

fn serve_subscription(
    sock: &Path,
    first: impl FnOnce(&Value) -> String + Send + 'static,
    then: impl FnOnce(UnixStream) + Send + 'static,
) -> std::sync::mpsc::Receiver<Value> {
    let listener = listen_like_the_app(sock);
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (stream, req) = accept_request(&listener);
        (&stream).write_all(first(&req).as_bytes()).unwrap();
        let _ = tx.send(req);
        then(stream);
    });
    rx
}

fn subscribed(req: &Value) -> String {
    result(req, Value::Null).unwrap() + "\n"
}

fn event(params: &Value) -> String {
    json!({"jsonrpc": "2.0", "method": "monitor.event", "params": params}).to_string() + "\n"
}

/// monitor 가 끝나 연결이 닫힐 때까지 쥐고 있는다.
fn hold(stream: UnixStream) {
    let _ = BufReader::new(&stream).read_line(&mut String::new());
}

fn read_lines(child: &mut Child, n: usize) -> Vec<Value> {
    let out = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines() {
            if tx.send(line.unwrap()).is_err() {
                break;
            }
        }
    });
    (0..n)
        .map(|_| {
            let line = rx
                .recv_timeout(Duration::from_secs(15))
                .expect("monitor 가 줄을 쓰지 않았다");
            serde_json::from_str(&line).unwrap()
        })
        .collect()
}

#[test]
fn claude_monitor_outside_an_app_terminal_ends_silently() {
    let out = wait_within(monitor_at(None, Stdio::piped()));
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(out.stdout.is_empty(), "{:?}", out.stdout);
}

#[test]
fn claude_monitor_subscribes_with_its_ancestors() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let reqs = serve_subscription(&sock, subscribed, hold);
    let child = monitor_at(Some(&sock), Stdio::piped());
    let req = reqs.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_eq!(req["method"], "monitor.subscribe");
    assert_eq!(req["params"]["protocol_version"], 1);
    assert_eq!(req["params"]["pty"], PTY);
    let ancestors = req["params"]["ancestors"].as_array().unwrap();
    assert_eq!(ancestors[0], std::process::id());
    assert!(ancestors.len() > 1, "{req}");
    assert_ends_when_closed(child, |child| drop(child.stdout.take()));
}

#[test]
fn claude_monitor_writes_each_event_as_one_line() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let a = json!({"event": "inbox", "from": "p-0000000a", "body": "줄\n둘"});
    let b = json!({"event": "inbox", "from": "p-0000000a", "body": "x", "truncated": true});
    let (first, later) = (event(&a), event(&b));
    // 응답과 첫 알림을 한 번에 보내, 응답 뒤에 붙어 온 알림도 쓰는지 본다.
    let _reqs = serve_subscription(
        &sock,
        move |req| subscribed(req) + &first,
        move |stream| {
            std::thread::sleep(Duration::from_millis(100));
            // 다른 메서드·JSON 이 아닌 줄은 건너뛰고, 두 번에 나뉘어 온 줄은 이어 붙인다.
            let other = r#"{"jsonrpc":"2.0","method":"other","params":{"event":"no"}}"#;
            let (head, tail) = later.split_at(10);
            (&stream)
                .write_all(format!("{other}\nnot json\n{head}").as_bytes())
                .unwrap();
            std::thread::sleep(Duration::from_millis(100));
            (&stream).write_all(tail.as_bytes()).unwrap();
            hold(stream)
        },
    );
    let mut child = monitor_at(Some(&sock), Stdio::piped());
    assert_eq!(read_lines(&mut child, 2), vec![a, b]);
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn claude_monitor_ends_silently_when_the_app_refuses() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let _reqs = serve_subscription(
        &sock,
        |req| {
            let reason = "not running under pty p-test's shell";
            error(req, -32602, reason, json!({"code": "invalid_params"})).unwrap() + "\n"
        },
        drop,
    );
    let out = wait_within(monitor_at(Some(&sock), Stdio::piped()));
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(out.stdout.is_empty(), "{:?}", out.stdout);
}

#[test]
fn claude_monitor_keeps_waiting_after_the_app_closes_the_subscription() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let reqs = serve_subscription(&sock, subscribed, drop);
    let child = monitor_at(Some(&sock), Stdio::piped());
    reqs.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_ends_when_closed(child, |child| drop(child.stdout.take()));
}

#[test]
fn claude_monitor_subscribes_again_when_the_app_comes_back() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let first = serve_subscription(&sock, subscribed, drop);
    let mut child = monitor_at(Some(&sock), Stdio::piped());
    first.recv_timeout(Duration::from_secs(15)).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    std::fs::remove_file(&sock).unwrap();
    let a = json!({"event": "inbox", "from": "p-0000000a", "body": "back"});
    let line = event(&a);
    let again = serve_subscription(&sock, move |req| subscribed(req) + &line, hold);
    let req = again.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_eq!(req["method"], "monitor.subscribe");
    assert_eq!(read_lines(&mut child, 1), vec![a]);
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn claude_monitor_subscribes_when_the_app_starts_after_it() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let mut child = monitor_at(Some(&sock), Stdio::piped());
    assert_running(&mut child);
    let a = json!({"event": "inbox", "from": "p-0000000a", "body": "late"});
    let line = event(&a);
    let reqs = serve_subscription(&sock, move |req| subscribed(req) + &line, hold);
    reqs.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_eq!(read_lines(&mut child, 1), vec![a]);
    let _ = child.kill();
    let _ = child.wait();
}

#[test]
fn claude_monitor_ends_when_its_socket_stdout_closes_while_subscribed() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let reqs = serve_subscription(&sock, subscribed, hold);
    let (ours, theirs) = UnixStream::pair().unwrap();
    let child = monitor_at(Some(&sock), Stdio::from(OwnedFd::from(theirs)));
    reqs.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_ends_when_closed(child, |_| drop(ours));
}

#[test]
fn inbox_push_sends_the_message_argument() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, Value::Null));
    let out = maru(Some(&sock), &["inbox", "push", "p-0000000b", "hello there"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert_eq!(req["method"], "inbox.push");
    assert_eq!(req["params"]["protocol_version"], 1);
    assert_eq!(req["params"]["pty"], PTY);
    assert_eq!(req["params"]["to"], "p-0000000b");
    assert_eq!(req["params"]["text"], "hello there");
}

#[test]
fn inbox_push_sends_a_message_that_starts_with_a_hyphen() {
    for text in ["- fixed the bug", "-x done", "--note done"] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru(Some(&sock), &["inbox", "push", "p-0000000b", text]);
        assert!(out.status.success(), "{text}: {}", stderr(&out));
        assert_eq!(server.join().unwrap()["params"]["text"], text);
    }
}

#[test]
fn inbox_push_reads_stdin_without_a_message_or_with_a_dash() {
    for args in [
        &["inbox", "push", "p-0000000b"][..],
        &["inbox", "push", "p-0000000b", "-"],
    ] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru_input(Some(&sock), args, "줄 하나\n줄 둘\n".as_bytes());
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(server.join().unwrap()["params"]["text"], "줄 하나\n줄 둘\n");
    }
}

#[test]
fn inbox_push_without_a_message_on_a_terminal_says_how() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let pty = nix::pty::openpty(None, None).unwrap();
    let child = maru_with(
        Some(&sock),
        &["inbox", "push", "p-0000000b"],
        Stdio::from(pty.slave),
    );
    let out = wait_within(child);
    drop(pty.master);
    assert_fails_with(&out, "pipe the message into stdin");
}

#[test]
fn inbox_push_rejects_an_empty_message_without_reaching_the_app() {
    let tmp = tmpdir();
    // 소켓이 없어서, 연결을 시도했다면 "cannot reach the app" 이 나온다.
    let sock = sock_in(&tmp);
    for input in [&b""[..], b"  \n"] {
        let out = maru_input(Some(&sock), &["inbox", "push", "p-0000000b"], input);
        assert_fails_with(&out, "the message is empty");
    }
    let out = maru(Some(&sock), &["inbox", "push", "p-0000000b", ""]);
    assert_fails_with(&out, "the message is empty");
}

#[test]
fn inbox_push_rejects_stdin_that_is_not_utf8() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let out = maru_input(Some(&sock), &["inbox", "push", "p-0000000b"], &[0xff, 0xfe]);
    assert_fails_with(&out, "stdin is not UTF-8");
}

#[test]
fn inbox_push_shows_the_apps_reason() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32602,
            "pty p-0000000b has ended",
            json!({"code": "invalid_params"}),
        )
    });
    let out = maru(Some(&sock), &["inbox", "push", "p-0000000b", "hi"]);
    server.join().unwrap();
    assert_fails_with(&out, "pty p-0000000b has ended");
}

#[test]
fn inbox_commands_outside_an_app_terminal_say_so_before_reading_stdin() {
    // stdin 을 열어 둔 채라, 읽으려 했다면 wait_within 이 시간 초과로 실패한다.
    for args in [&["inbox", "push", "p-0000000b"][..], &["inbox", "read"]] {
        let child = maru_with(None, args, Stdio::piped());
        assert_fails_with(&wait_within(child), "not inside an AI Maru terminal");
    }
}

#[test]
fn inbox_read_prints_each_message_under_its_sender() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        result(
            req,
            json!({"messages": [
                {"from": "p-0000000a", "text": "a\nb"},
                {"from": "p-0000000c", "text": "c\n"}
            ]}),
        )
    });
    let out = maru(Some(&sock), &["inbox", "read"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["method"], "inbox.read");
    assert_eq!(req["params"]["pty"], PTY);
    assert_eq!(
        stdout(&out),
        "--- from p-0000000a ---\na\nb\n--- from p-0000000c ---\nc\n"
    );
}

#[test]
fn inbox_read_with_nothing_unread_says_so_on_stderr() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({"messages": []})));
    let out = maru(Some(&sock), &["inbox", "read"]);
    server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert!(
        stderr(&out).contains("no unread messages"),
        "{}",
        stderr(&out)
    );
}

#[test]
fn inbox_read_prints_nothing_from_an_answer_it_cannot_print() {
    let answers = [
        json!({}),
        json!({"messages": [{"from": "p-0000000a", "text": "ok"}, {"from": "p-0000000a"}]}),
    ];
    for answer in answers {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, move |req| result(req, answer));
        let out = maru(Some(&sock), &["inbox", "read"]);
        server.join().unwrap();
        assert_fails_with(&out, "the app answered");
        assert_eq!(stdout(&out), "");
    }
}

fn maru_in(dir: &Path, sock: &Path, args: &[&str]) -> Output {
    let child = maru_cmd(Some(sock), args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    wait_within(child)
}

fn opened_pane() -> Value {
    json!({ "pane": "n-0000000b", "pty": "p-0000000c" })
}

#[test]
fn pane_new_sends_where_it_was_called_and_the_command_then_prints_the_pane_and_the_pty() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, opened_pane()));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["pane", "new", "claude", "--down", "--model", "x", "a b"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "PANE\tPTY\nn-0000000b\tp-0000000c\n");
    assert_eq!(req["method"], "pane.new");
    assert_eq!(req["params"]["pty"], PTY);
    let cwd = std::fs::canonicalize(tmp.path()).unwrap();
    assert_eq!(req["params"]["cwd"], cwd.to_str().unwrap());
    assert_eq!(req["params"]["direction"], "right");
    assert_eq!(
        req["params"]["command"],
        json!(["claude", "--down", "--model", "x", "a b"])
    );
}

#[test]
fn pane_new_resolves_a_relative_cwd_and_splits_down() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    std::fs::create_dir(tmp.path().join("sub")).unwrap();
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-0000000c" })));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["pane", "new", "--cwd", "sub", "--down", "--", "-x"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    let sub = std::fs::canonicalize(tmp.path()).unwrap().join("sub");
    assert_eq!(req["params"]["cwd"], sub.to_str().unwrap());
    assert_eq!(req["params"]["direction"], "down");
    assert_eq!(req["params"]["command"], json!(["-x"]));
}

#[test]
fn pane_and_cell_new_reject_an_unknown_option_before_the_command() {
    for new in [["pane", "new"], ["cell", "new"]] {
        let out = maru(None, &[&new[..], &["--dwon", "claude"]].concat());
        assert_eq!(out.status.code(), Some(1), "{}", stderr(&out));
        assert!(stderr(&out).contains("--dwon"), "{}", stderr(&out));
    }
}

#[test]
fn pane_new_without_a_command_sends_none() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-0000000c" })));
    let out = maru_in(tmp.path(), &sock, &["pane", "new"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert!(req["params"].get("command").is_none(), "{req}");
    assert!(req["params"].get("full").is_none(), "{req}");
    assert!(req["params"].get("background").is_none(), "{req}");
    assert!(req["params"].get("cell").is_none(), "{req}");
    assert!(req["params"].get("pane").is_none(), "{req}");
}

#[test]
fn pane_new_background_asks_to_open_the_pane_in_the_background() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-0000000c" })));
    let out = maru_in(tmp.path(), &sock, &["pane", "new", "--background", "x"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["background"], true);
    assert_eq!(req["params"]["command"], json!(["x"]));
}

#[test]
fn pane_new_full_asks_to_split_the_cell_and_leaves_a_later_full_to_the_command() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-0000000c" })));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["pane", "new", "--full", "--down", "x", "--full"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["full"], true);
    assert_eq!(req["params"]["direction"], "down");
    assert_eq!(req["params"]["command"], json!(["x", "--full"]));
}

#[test]
fn pane_and_cell_new_refuse_a_cwd_that_is_not_a_directory_before_asking_the_app() {
    let tmp = tmpdir();
    let file = tmp.path().join("file");
    std::fs::write(&file, "").unwrap();
    // 아무도 듣지 않는 소켓이라, 앱에 닿으려 했다면 다른 오류가 난다.
    let sock = sock_in(&tmp);
    for new in [["pane", "new"], ["cell", "new"]] {
        for cwd in [&file, &tmp.path().join("missing")] {
            let out = maru_in(
                tmp.path(),
                &sock,
                &[&new[..], &["--cwd", cwd.to_str().unwrap()]].concat(),
            );
            assert_fails_with(&out, "is not a directory");
        }
    }
}

#[test]
fn pane_and_cell_new_fail_on_an_answer_without_a_pty() {
    for new in [["pane", "new"], ["cell", "new"]] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru_in(tmp.path(), &sock, &new);
        server.join().unwrap();
        assert_fails_with(&out, "without a pty");
    }
}

#[test]
fn pane_and_cell_new_print_empty_columns_when_the_app_answers_with_only_the_pty() {
    for (new, want) in [
        (["pane", "new"], "PANE\tPTY\n\tp-0000000c\n"),
        (["cell", "new"], "PANE\tPTY\tCELL\n\tp-0000000c\t\n"),
    ] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-0000000c" })));
        let out = maru_in(tmp.path(), &sock, &new);
        server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(stdout(&out), want);
    }
}

#[test]
fn pane_new_sends_the_cell_to_open_the_pane_in_and_leaves_a_later_cell_to_the_command() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, opened_pane()));
    let out = maru_in(
        tmp.path(),
        &sock,
        &[
            "pane",
            "new",
            "--cell",
            "c-0000000d",
            "--down",
            "x",
            "--cell",
            "y",
        ],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "PANE\tPTY\nn-0000000b\tp-0000000c\n");
    assert_eq!(req["params"]["cell"], "c-0000000d");
    assert_eq!(req["params"]["direction"], "down");
    assert!(req["params"].get("full").is_none(), "{req}");
    assert_eq!(req["params"]["command"], json!(["x", "--cell", "y"]));
}

#[test]
fn pane_new_with_the_cell_and_full_sends_both() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-0000000c" })));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["pane", "new", "--full", "--cell", "c-0000000d"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["cell"], "c-0000000d");
    assert_eq!(req["params"]["full"], true);
}

#[test]
fn pane_new_sends_the_pane_to_split_and_leaves_a_later_split_to_the_command() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, opened_pane()));
    let out = maru_in(
        tmp.path(),
        &sock,
        &[
            "pane",
            "new",
            "--split",
            "n-0000000d",
            "--down",
            "x",
            "--split",
            "y",
        ],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "PANE\tPTY\nn-0000000b\tp-0000000c\n");
    assert_eq!(req["params"]["pane"], "n-0000000d");
    assert_eq!(req["params"]["pty"], PTY);
    assert_eq!(req["params"]["direction"], "down");
    assert!(req["params"].get("full").is_none(), "{req}");
    assert!(req["params"].get("cell").is_none(), "{req}");
    assert_eq!(req["params"]["command"], json!(["x", "--split", "y"]));
}

#[test]
fn pane_new_refuses_split_with_full_or_the_cell_without_calling_the_app() {
    let tmp = tmpdir();
    // 아무도 듣지 않는 소켓이라, 앱에 닿으려 했다면 다른 오류가 난다.
    let sock = sock_in(&tmp);
    for other in [&["--full"][..], &["--cell", "c-0000000d"][..]] {
        let args = [&["pane", "new", "--split", "n-0000000d"][..], other].concat();
        assert_fails_with(&maru_in(tmp.path(), &sock, &args), "cannot be used with");
    }
}

#[test]
fn pane_new_shows_the_apps_reason_for_a_missing_cell() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32602,
            "no cell c-0000000d",
            json!({ "code": "invalid_params" }),
        )
    });
    let out = maru_in(tmp.path(), &sock, &["pane", "new", "--cell", "c-0000000d"]);
    server.join().unwrap();
    assert_fails_with(&out, "no cell c-0000000d");
    assert_eq!(stdout(&out), "");
}

#[test]
fn app_restart_sends_kill_ptys_only_when_asked() {
    for (args, kill) in [
        (&["app", "restart"][..], false),
        (&["app", "restart", "--kill-ptys"][..], true),
    ] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru(Some(&sock), args);
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(stdout(&out), "");
        assert_eq!(req["method"], "app.restart");
        assert_eq!(req["params"]["kill_ptys"], kill);
    }
}

#[test]
fn app_restart_shows_the_apps_reason() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32001,
            "This will end 1 terminal. Pass --kill-ptys to restart with the layout only.",
            json!({ "code": "ptys_would_end", "ptys": 1, "result": "layout" }),
        )
    });
    let out = maru(Some(&sock), &["app", "restart"]);
    server.join().unwrap();
    assert_fails_with(&out, "Pass --kill-ptys to restart with the layout only.");
}

fn opened_cell() -> Value {
    json!({ "pane": "n-0000000b", "pty": "p-0000000c", "cell": "c-0000000d" })
}

#[test]
fn cell_new_sends_where_it_was_called_and_the_command_then_prints_the_pane_the_pty_and_the_cell() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, opened_cell()));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["cell", "new", "claude", "--cwd", "x", "a b"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(
        stdout(&out),
        "PANE\tPTY\tCELL\nn-0000000b\tp-0000000c\tc-0000000d\n"
    );
    assert_eq!(req["method"], "cell.new");
    assert_eq!(req["params"]["pty"], PTY);
    let cwd = std::fs::canonicalize(tmp.path()).unwrap();
    assert_eq!(req["params"]["cwd"], cwd.to_str().unwrap());
    assert_eq!(
        req["params"]["command"],
        json!(["claude", "--cwd", "x", "a b"])
    );
}

#[test]
fn cell_new_resolves_a_relative_cwd() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    std::fs::create_dir(tmp.path().join("sub")).unwrap();
    let server = serve_once(&sock, |req| result(req, opened_cell()));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["cell", "new", "--cwd", "sub", "--", "-x"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    let sub = std::fs::canonicalize(tmp.path()).unwrap().join("sub");
    assert_eq!(req["params"]["cwd"], sub.to_str().unwrap());
    assert_eq!(req["params"]["command"], json!(["-x"]));
    assert!(req["params"].get("after").is_none());
    assert!(req["params"].get("before").is_none());
}

#[test]
fn cell_new_sends_the_pty_to_place_the_cell_by() {
    for (flag, other) in [("--after", "before"), ("--before", "after")] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, opened_cell()));
        let out = maru_in(
            tmp.path(),
            &sock,
            &["cell", "new", flag, "p-0000000b", "echo", "--after"],
        );
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(req["params"][&flag[2..]], "p-0000000b");
        assert!(req["params"].get(other).is_none());
        assert_eq!(req["params"]["command"], json!(["echo", "--after"]));
    }
}

#[test]
fn cell_new_refuses_after_and_before_together_without_calling_the_app() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let out = maru_in(
        tmp.path(),
        &sock,
        &[
            "cell",
            "new",
            "--after",
            "p-0000000b",
            "--before",
            "p-0000000b",
        ],
    );
    assert_fails_with(&out, "cannot be used with");
}

#[test]
fn cell_new_without_a_command_sends_none() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, opened_cell()));
    let out = maru_in(tmp.path(), &sock, &["cell", "new"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert!(req["params"].get("command").is_none(), "{req}");
    assert!(req["params"].get("background").is_none(), "{req}");
}

#[test]
fn cell_new_background_asks_to_open_the_cell_in_the_background_and_prints_the_same_columns() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, opened_cell()));
    let out = maru_in(
        tmp.path(),
        &sock,
        &["cell", "new", "--background", "x", "--background"],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(
        stdout(&out),
        "PANE\tPTY\tCELL\nn-0000000b\tp-0000000c\tc-0000000d\n"
    );
    assert_eq!(req["params"]["background"], true);
    assert_eq!(req["params"]["command"], json!(["x", "--background"]));
}

#[test]
fn workspace_new_is_gone() {
    let out = maru(None, &["workspace", "new"]);
    assert_ne!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(
        stderr(&out).contains("unrecognized subcommand"),
        "{}",
        stderr(&out)
    );
}

#[test]
fn pane_close_background_and_pty_kill_send_the_target_and_print_nothing() {
    for (args, method, target) in [
        (["pane", "close", "n-0000000b"], "pane.close", "n-0000000b"),
        (
            ["pane", "background", "n-0000000b"],
            "pane.background",
            "n-0000000b",
        ),
        (["pty", "kill", "p-0000000c"], "pty.kill", "p-0000000c"),
    ] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru(Some(&sock), &args);
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(stdout(&out), "");
        assert_eq!(req["method"], method);
        assert_eq!(req["params"]["target"], target);
    }
}

#[test]
fn pane_foreground_sends_the_target_and_no_focus_only_when_asked_and_prints_nothing() {
    for (args, no_focus) in [
        (&["pane", "foreground", "n-0000000b"][..], None),
        (
            &["pane", "foreground", "--no-focus", "n-0000000b"][..],
            Some(true),
        ),
    ] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, |req| result(req, Value::Null));
        let out = maru(Some(&sock), args);
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(stdout(&out), "");
        assert_eq!(req["method"], "pane.foreground");
        assert_eq!(req["params"]["target"], "n-0000000b");
        assert_eq!(req["params"]["no_focus"].as_bool(), no_focus, "{req}");
    }
}

#[test]
fn pty_read_prints_the_text_with_one_trailing_newline() {
    for (text, want) in [("a\nb", "a\nb\n"), ("a\n", "a\n"), ("", "")] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, move |req| result(req, json!({ "text": text })));
        let out = maru(Some(&sock), &["pty", "read", "p-0000000c"]);
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(req["method"], "pty.read");
        assert_eq!(req["params"]["target"], "p-0000000c");
        assert_eq!(stdout(&out), want, "{text:?}");
    }
}

fn pty_sent(args: &[&str], input: &[u8]) -> Value {
    let req = sent_request(&[&["pty", "send", "p-0000000c"], args].concat(), input);
    assert_eq!(req["method"], "pty.send");
    assert_eq!(req["params"]["target"], "p-0000000c");
    req["params"]["text"].clone()
}

#[test]
fn pty_send_sends_the_text_as_it_is_without_enter() {
    assert_eq!(pty_sent(&["ls"], b""), "ls");
    assert_eq!(pty_sent(&["ls\r"], b""), "ls\r");
    assert_eq!(pty_sent(&["\\e"], b""), "\\e");
    assert_eq!(pty_sent(&["\x1b"], b""), "\x1b");
    assert_eq!(pty_sent(&["-x"], b""), "-x");
    assert_eq!(pty_sent(&[], b"hi\n\n"), "hi\n\n");
    assert_eq!(pty_sent(&["-"], b"hi\r"), "hi\r");
}

#[test]
fn pty_send_with_nothing_to_send_fails_before_asking_the_app() {
    let tmp = tmpdir();
    // 아무도 듣지 않는 소켓이라, 앱에 닿으려 했다면 다른 오류가 난다.
    let sock = sock_in(&tmp);
    let out = maru(Some(&sock), &["pty", "send", "p-0000000c", ""]);
    assert_fails_with(&out, "nothing to send");
    let out = maru_input(Some(&sock), &["pty", "send", "p-0000000c"], b"");
    assert_fails_with(&out, "nothing to send");
}

#[test]
fn pane_read_and_send_and_the_pane_option_are_gone() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    // 아무도 듣지 않는 소켓이라, 앱에 닿으려 했다면 다른 오류가 난다.
    for (args, why) in [
        (
            &["pane", "read", "p-0000000c"][..],
            "unrecognized subcommand",
        ),
        (
            &["pane", "send", "p-0000000c", "x"][..],
            "unrecognized subcommand",
        ),
        (
            &["pane", "new", "--pane", "p-0000000c"][..],
            "unexpected argument",
        ),
    ] {
        assert_fails_with(&maru_in(tmp.path(), &sock, args), why);
    }
}

#[test]
fn job_new_sends_the_command_and_cwd_and_prints_the_pty() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    std::fs::create_dir(tmp.path().join("sub")).unwrap();
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-9f8e7d6c" })));
    let out = maru_in(
        tmp.path(),
        &sock,
        &[
            "job", "new", "--name", "dev", "--cwd", "sub", "sh", "-c", "x y", "--name",
        ],
    );
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "p-9f8e7d6c\n");
    assert_eq!(req["method"], "job.new");
    assert_eq!(req["params"]["name"], "dev");
    let sub = std::fs::canonicalize(tmp.path()).unwrap().join("sub");
    assert_eq!(req["params"]["cwd"], sub.to_str().unwrap());
    assert_eq!(
        req["params"]["command"],
        json!(["sh", "-c", "x y", "--name"])
    );
}

#[test]
fn job_new_without_a_name_sends_none_and_defaults_to_the_current_directory() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "pty": "p-9f8e7d6c" })));
    let out = maru_in(tmp.path(), &sock, &["job", "new", "pnpm", "build"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert!(req["params"].get("name").is_none(), "{req}");
    let cwd = std::fs::canonicalize(tmp.path()).unwrap();
    assert_eq!(req["params"]["cwd"], cwd.to_str().unwrap());
}

#[test]
fn job_new_needs_a_command_and_a_directory() {
    let out = maru(None, &["job", "new", "--name", "dev"]);
    assert_eq!(out.status.code(), Some(1), "{}", stderr(&out));
    let tmp = tmpdir();
    let file = tmp.path().join("file");
    std::fs::write(&file, "").unwrap();
    // 아무도 듣지 않는 소켓이라, 앱에 닿으려 했다면 다른 오류가 난다.
    let sock = sock_in(&tmp);
    let out = maru_in(
        tmp.path(),
        &sock,
        &["job", "new", "--cwd", file.to_str().unwrap(), "true"],
    );
    assert_fails_with(&out, "is not a directory");
}

#[test]
fn job_list_prints_aligned_columns_with_a_header() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        result(
            req,
            json!({ "jobs": [
                { "pty": "p-9f8e7d6c", "name": "dev", "command": ["pnpm", "dev"],
                  "state": "running", "code": null, "signal": null },
                { "pty": "p-1a2b3c4d", "command": ["sh", "-c", "exit 1"],
                  "state": "exited", "code": 1, "signal": null },
                { "pty": "p-77aa0011", "name": "w", "command": ["node", "w.js", "it's", ""],
                  "state": "exited", "code": null, "signal": 9 },
            ]}),
        )
    });
    let out = maru(Some(&sock), &["job", "list"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["method"], "job.list");
    assert_eq!(
        stdout(&out),
        "PTY         NAME  STATE     COMMAND\n\
         p-9f8e7d6c  dev   running   pnpm dev\n\
         p-1a2b3c4d  -     exited 1  sh -c 'exit 1'\n\
         p-77aa0011  w     signal 9  node w.js 'it'\\''s' ''\n"
    );
}

#[test]
fn job_list_without_jobs_writes_nothing_to_stdout() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "jobs": [] })));
    let out = maru(Some(&sock), &["job", "list"]);
    server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert_eq!(stderr(&out), "no jobs\n");
}

#[test]
fn job_list_fails_on_a_job_it_cannot_print() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, json!({ "jobs": [{ "pty": 1 }] })));
    let out = maru(Some(&sock), &["job", "list"]);
    server.join().unwrap();
    assert_fails_with(&out, "cannot print");
    assert_eq!(stdout(&out), "");
}

const PANE_LIST_HEADER: &str =
    "PANE\tPTY\tSTATE\tAPP\tWORKSPACE\tCELL\tTITLE\tDIR\tMESSAGE\tBACKGROUND\n";

fn pane_list_with_home(home: &str, panes: Value) -> Output {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, move |req| result(req, json!({ "panes": panes })));
    let out = maru_cmd(Some(&sock), &["pane", "list"])
        .env("HOME", home)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let out = wait_within(out);
    let req = server.join().unwrap();
    assert_eq!(req["method"], "pane.list");
    out
}

#[test]
fn pane_list_prints_tab_separated_columns_with_a_header() {
    let out = pane_list_with_home(
        "/h/me/",
        json!([
            { "pane": "n-00000000", "pty": "p-99ae10da", "state": "idle", "kind": null, "app": "claude-code",
              "workspace": "ai-maru", "cell": "c-1a2b3c4d", "title": "Claude",
              "dir": "/h/me/src/ai-maru", "message": "" },
            { "pane": "n-00000001", "pty": "p-4c3d8f86", "state": "blocked", "kind": "permission", "app": "claude-code",
              "workspace": "ai-maru", "cell": "c-5e6f7a8b", "title": "Fix the build",
              "dir": "/h/me", "message": "Bash:\tgit push\nline two\r" },
            { "pane": "n-00000002", "pty": "p-0000000a", "state": "", "kind": null, "app": "", "workspace": "ai-maru",
              "cell": "c-5e6f7a8b", "title": "zsh", "dir": "/h/me/src", "message": "" },
            { "pane": "n-00000003", "pty": "p-00000001", "state": "working", "kind": null, "app": "cargo",
              "workspace": "w\tx", "cell": "c\nd", "title": "t\te", "dir": "/h/meme/x",
              "message": "m" },
            { "pane": "n-00000004", "pty": "p-00000002", "state": "blocked", "kind": null, "app": "", "workspace": "",
              "cell": "", "title": "", "dir": "", "message": "" },
            { "pane": "n-00000005", "pty": "p-00000003", "state": "done", "kind": "question", "app": "codex",
              "workspace": "w", "cell": "c", "title": "x", "dir": "/d",
              "message": "a\r\nb\u{1b}[31mred", "background": false },
            { "pane": "n-00000006", "pty": "p-00000004", "state": "", "kind": null, "app": "", "workspace": "w",
              "cell": "c", "title": "x", "dir": "/d", "message": "", "background": true },
        ]),
    );
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(
        stdout(&out),
        format!(
            "{PANE_LIST_HEADER}\
             n-00000000\tp-99ae10da\tidle\tclaude-code\tai-maru\tc-1a2b3c4d\tClaude\t~/src/ai-maru\t\t\n\
             n-00000001\tp-4c3d8f86\tblocked(permission)\tclaude-code\tai-maru\tc-5e6f7a8b\tFix the build\t~\tBash: git push line two \t\n\
             n-00000002\tp-0000000a\t\t\tai-maru\tc-5e6f7a8b\tzsh\t~/src\t\t\n\
             n-00000003\tp-00000001\tworking\tcargo\tw x\tc d\tt e\t/h/meme/x\tm\t\n\
             n-00000004\tp-00000002\tblocked\t\t\t\t\t\t\t\n\
             n-00000005\tp-00000003\tdone\tcodex\tw\tc\tx\t/d\ta b [31mred\t\n\
             n-00000006\tp-00000004\t\t\tw\tc\tx\t/d\t\tbackground\n"
        )
    );
    assert_eq!(stderr(&out), "");
}

#[test]
fn pane_list_without_panes_writes_nothing_to_stdout() {
    let out = pane_list_with_home("/h/me", json!([]));
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert_eq!(stderr(&out), "no panes\n");
}

#[test]
fn pane_list_succeeds_when_the_reader_closes_early() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    // pipe buffer 를 넘겨야 쓰는 도중에 상대가 닫힌다.
    let pane = json!({ "pane": "n-1", "pty": "p-1", "state": "idle", "kind": null, "app": "claude-code",
                       "workspace": "w", "cell": "c", "title": "t", "dir": "/d",
                       "message": "x".repeat(200) });
    let panes = vec![pane; 5000];
    let server = serve_once(&sock, move |req| result(req, json!({ "panes": panes })));
    let mut child = maru_with(Some(&sock), &["pane", "list"], Stdio::null());
    let mut first = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut first)
        .unwrap();
    assert_eq!(first, PANE_LIST_HEADER);
    let out = wait_within(child);
    server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stderr(&out), "");
}

#[test]
fn pane_list_fails_on_a_pane_it_cannot_print() {
    for pane in [
        json!({ "pane": "n-1", "pty": "p-1", "state": "idle", "kind": null }),
        json!({ "pane": "n-1", "pty": "p-1", "state": "idle", "kind": 1, "app": "", "workspace": "",
                "cell": "", "title": "", "dir": "", "message": "" }),
        json!({ "pane": "n-1", "pty": "p-1", "state": "", "kind": null, "workspace": "", "cell": "",
                "title": "", "dir": "", "message": "" }),
        json!({ "pane": "n-1", "pty": "p-1", "state": "", "kind": null, "app": "", "workspace": "",
                "cell": "", "title": 1, "dir": "", "message": "" }),
        json!({ "pty": "p-1", "state": "", "kind": null, "app": "", "workspace": "",
                "cell": "", "title": "", "dir": "", "message": "" }),
        json!({ "pane": "n-1", "pty": "p-1", "state": "", "kind": null, "app": "", "workspace": "",
                "cell": "", "title": "", "dir": "", "message": "", "background": "yes" }),
    ] {
        let out = pane_list_with_home("/h/me", json!([pane]));
        assert_fails_with(&out, "cannot print");
        assert_eq!(stdout(&out), "");
    }
}

fn pty_list_with_home(home: &str, ptys: Value) -> Output {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, move |req| result(req, json!({ "ptys": ptys })));
    let out = maru_cmd(Some(&sock), &["pty", "list"])
        .env("HOME", home)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let out = wait_within(out);
    let req = server.join().unwrap();
    assert_eq!(req["method"], "pty.list");
    out
}

#[test]
fn pty_list_prints_tab_separated_columns_with_the_exit() {
    let out = pty_list_with_home(
        "/h/me",
        json!([
            { "pty": "p-99ae10da", "kind": "pane", "workspace": "ai-maru", "cell": "c-1a2b3c4d",
              "state": "blocked", "state_kind": "permission", "exit": null, "name": "Claude",
              "dir": "/h/me/src" },
            { "pty": "p-0000000a", "kind": "pane", "workspace": "ai-maru", "cell": "c-1a2b3c4d",
              "state": "", "state_kind": null, "exit": { "code": 0, "signal": null },
              "name": "zsh", "dir": "/h/me" },
            { "pty": "p-0000000b", "kind": "job", "workspace": "w\tx", "cell": "c-5e6f7a8b",
              "state": "working", "state_kind": null, "exit": { "code": null, "signal": 15 },
              "name": "dev", "dir": "" },
            { "pty": "p-0000000c", "kind": "job", "workspace": "", "cell": "",
              "state": "", "state_kind": null, "exit": { "code": 2, "signal": null },
              "name": "", "dir": "/d" },
        ]),
    );
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(
        stdout(&out),
        "PTY\tKIND\tWORKSPACE\tCELL\tSTATE\tEXIT\tNAME\tDIR\n\
         p-99ae10da\tpane\tai-maru\tc-1a2b3c4d\tblocked(permission)\t\tClaude\t~/src\n\
         p-0000000a\tpane\tai-maru\tc-1a2b3c4d\t\t0\tzsh\t~\n\
         p-0000000b\tjob\tw x\tc-5e6f7a8b\tworking\tsignal 15\tdev\t\n\
         p-0000000c\tjob\t\t\t\t2\t\t/d\n"
    );
    assert_eq!(stderr(&out), "");
}

#[test]
fn pty_list_without_ptys_writes_nothing_to_stdout() {
    let out = pty_list_with_home("/h/me", json!([]));
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert_eq!(stderr(&out), "no ptys\n");
}

#[test]
fn pty_list_fails_on_a_pty_it_cannot_print() {
    let row = |exit: Value| {
        json!({ "pty": "p-1", "kind": "job", "workspace": "", "cell": "", "state": "",
                "state_kind": null, "exit": exit, "name": "", "dir": "" })
    };
    for pty in [
        json!({ "pty": "p-1", "kind": "job" }),
        row(json!({ "code": null, "signal": null })),
        row(json!("exited")),
    ] {
        let out = pty_list_with_home("/h/me", json!([pty]));
        assert_fails_with(&out, "cannot print");
        assert_eq!(stdout(&out), "");
    }
}

fn sent_request(args: &[&str], input: &[u8]) -> Value {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, Value::Null));
    let out = maru_input(Some(&sock), args, input);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    req
}

fn sent_text(args: &[&str], input: &[u8]) -> Value {
    let req = sent_request(args, input);
    assert_eq!(req["method"], "job.send");
    assert_eq!(req["params"]["target"], "dev");
    req["params"]["text"].clone()
}

#[test]
fn job_send_appends_enter_unless_told_not_to() {
    assert_eq!(sent_text(&["job", "send", "dev", "r"], b""), "r\r");
    assert_eq!(
        sent_text(&["job", "send", "--no-enter", "dev", "r"], b""),
        "r"
    );
    assert_eq!(sent_text(&["job", "send", "dev", "-x"], b""), "-x\r");
    assert_eq!(sent_text(&["job", "send", "dev"], b"hello"), "hello\r");
    assert_eq!(sent_text(&["job", "send", "dev", "-"], b"hello"), "hello\r");
    assert_eq!(sent_text(&["job", "send", "dev"], b"hi\n"), "hi\r");
    assert_eq!(
        sent_text(&["job", "send", "--no-enter", "dev"], b"hi\n"),
        "hi\n"
    );
    assert_eq!(sent_text(&["job", "send", "dev", ""], b""), "\r");
}

#[test]
fn job_send_with_nothing_to_send_fails_before_asking_the_app() {
    let tmp = tmpdir();
    // 아무도 듣지 않는 소켓이라, 앱에 닿으려 했다면 다른 오류가 난다.
    let sock = sock_in(&tmp);
    let out = maru(Some(&sock), &["job", "send", "--no-enter", "dev", ""]);
    assert_fails_with(&out, "nothing to send");
}

#[test]
fn job_read_prints_the_text_with_one_trailing_newline() {
    for (text, want) in [("a\nb", "a\nb\n"), ("a\n", "a\n"), ("", "")] {
        let tmp = tmpdir();
        let sock = sock_in(&tmp);
        let server = serve_once(&sock, move |req| result(req, json!({ "text": text })));
        let out = maru(Some(&sock), &["job", "read", "dev"]);
        let req = server.join().unwrap();
        assert!(out.status.success(), "{}", stderr(&out));
        assert_eq!(req["method"], "job.read");
        assert_eq!(req["params"]["target"], "dev");
        assert_eq!(stdout(&out), want, "{text:?}");
    }
}

#[test]
fn job_kill_sends_the_target_and_prints_nothing() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| result(req, Value::Null));
    let out = maru(Some(&sock), &["job", "kill", "p-9f8e7d6c"]);
    let req = server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "");
    assert_eq!(req["method"], "job.kill");
    assert_eq!(req["params"]["target"], "p-9f8e7d6c");
}

#[test]
fn job_errors_pass_the_message_through() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32001,
            "job dev is running in this cell",
            json!({ "code": "job_name_taken" }),
        )
    });
    let out = maru_in(tmp.path(), &sock, &["job", "new", "--name", "dev", "true"]);
    server.join().unwrap();
    assert_fails_with(&out, "maru: job dev is running in this cell");
}

fn status_cmd(args: &[&str]) -> Command {
    let mut cmd = maru_cmd(None, &[&["status"], args].concat());
    cmd.stdin(Stdio::null());
    cmd
}

fn on_tty(args: &[&str]) -> (Output, Vec<u8>) {
    run_on_tty(status_cmd(args))
}

fn run_on_tty(mut cmd: Command) -> (Output, Vec<u8>) {
    let pty = nix::pty::openpty(None, None).unwrap();
    let mut master = std::fs::File::from(pty.master);
    // slave 가 모두 닫히면 master 읽기가 끝난다. 쓴 것을 놓치지 않게 띄우기 전부터 읽는다.
    let reader = std::thread::spawn(move || {
        let mut got = Vec::new();
        let mut buf = [0; 8192];
        while let Ok(n @ 1..) = master.read(&mut buf) {
            got.extend_from_slice(&buf[..n]);
        }
        got
    });
    cmd.stdin(Stdio::from(pty.slave));
    unsafe {
        cmd.pre_exec(|| {
            nix::unistd::setsid()?;
            if nix::libc::ioctl(0, nix::libc::TIOCSCTTY.into(), 0) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = cmd.spawn().unwrap();
    // cmd 가 든 slave 를 닫아야 CLI 가 끝난 뒤 master 읽기가 끝난다.
    drop(cmd);
    let out = wait_within(child);
    (out, reader.join().unwrap())
}

fn writes(args: &[&str], body: &str) {
    let (out, got) = on_tty(args);
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.stdout.is_empty());
    assert!(out.stderr.is_empty());
    assert_eq!(
        String::from_utf8_lossy(&got),
        format!("\x1b]7501;{body}\x1b\\")
    );
}

fn refuses(args: &[&str], expected: &str) {
    let (out, got) = on_tty(args);
    assert_fails_with(&out, expected);
    assert!(
        got.is_empty(),
        "{args:?}: {}",
        String::from_utf8_lossy(&got)
    );
}

fn longest_id() -> String {
    let id = format!(
        "{}/{}/{}/{}",
        "a".repeat(32),
        "b".repeat(32),
        "c".repeat(31),
        "d".repeat(30)
    );
    assert_eq!(id.len(), 128);
    id
}

#[test]
fn status_put_without_an_id_writes_the_root_record() {
    writes(&["put", "done"], "state=done");
}

#[test]
fn status_put_writes_every_key_and_wraps_text_in_base64() {
    writes(
        &[
            "put",
            "blocked",
            "--msg",
            "Which one?",
            "--title",
            "Ask",
            "--app",
            "claude-code",
            "--progress",
            "40",
            "--kind",
            "question",
            "--id",
            "ask/sub_1.a+b-c",
        ],
        "state=blocked:id=ask/sub_1.a+b-c:kind=question:progress=40:app=claude-code:title=QXNr:msg=V2hpY2ggb25lPw==",
    );
    writes(
        &["put", "working", "--progress", "0"],
        "state=working:progress=0",
    );
    writes(&["put", "idle", "--msg", "-x"], "state=idle:msg=LXg=");
    writes(
        &[
            "put",
            "blocked",
            "--progress",
            "100",
            "--id",
            "-x",
            "--app",
            "-1",
        ],
        "state=blocked:id=-x:progress=100:app=-1",
    );
    writes(&["clear", "--id", "-x/-y"], "state=clear:id=-x/-y");
}

#[test]
fn status_text_is_padded_base64_of_its_utf8_bytes() {
    for (text, encoded) in [
        ("a", "YQ=="),
        ("ab", "YWI="),
        ("abc", "YWJj"),
        ("안전", "7JWI7KCE"),
        ("☀️ ok", "4piA77iPIG9r"),
    ] {
        writes(
            &["put", "done", "--msg", text],
            &format!("state=done:msg={encoded}"),
        );
    }
}

#[test]
fn status_empty_text_is_left_out() {
    writes(&["put", "done", "--title", "", "--msg", ""], "state=done");
}

#[test]
fn status_text_at_its_byte_limits_is_written() {
    let (out, got) = on_tty(&["put", "done", "--title", &"가".repeat(64)]);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(got.len(), "\x1b]7501;state=done:title=".len() + 256 + 2);
    let (out, got) = on_tty(&["put", "done", "--msg", &"a".repeat(2048)]);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(got.len(), "\x1b]7501;state=done:msg=".len() + 2732 + 2);
}

#[test]
fn status_clear_writes_clear_for_one_record_or_every_record() {
    writes(&["clear"], "state=clear");
    writes(&["clear", "--id", "ask/sub"], "state=clear:id=ask/sub");
}

#[test]
fn status_ids_at_the_limits_are_written() {
    let long = longest_id();
    writes(&["clear", "--id", &long], &format!("state=clear:id={long}"));
    writes(
        &["clear", "--id", "a/b/c/d/e/f/g/h"],
        "state=clear:id=a/b/c/d/e/f/g/h",
    );
}

#[test]
fn status_ids_the_protocol_does_not_allow_are_refused() {
    let segment = "a".repeat(33);
    let long = format!("{}a", longest_id());
    for id in [
        "", "/", "a/", "/a", "a//b", "a b", "a,b", "a=b", "a:b", "가", &segment,
    ] {
        refuses(&["put", "done", "--id", id], "--id must be names");
        refuses(&["clear", "--id", id], "--id must be names");
    }
    refuses(
        &["put", "done", "--id", "a/b/c/d/e/f/g/h/i"],
        "more than 8 parts",
    );
    refuses(&["clear", "--id", &long], "over the 128 allowed");
}

#[test]
fn status_apps_the_protocol_does_not_allow_are_refused() {
    for app in ["", "a/b", "a b", &"a".repeat(33)] {
        refuses(&["put", "done", "--app", app], "--app must be");
    }
    writes(
        &["put", "done", "--app", &"a".repeat(32)],
        &format!("state=done:app={}", "a".repeat(32)),
    );
}

#[test]
fn status_kind_and_progress_are_refused_with_states_that_ignore_them() {
    for state in ["idle", "working", "done", "error"] {
        refuses(
            &["put", state, "--kind", "auth"],
            "--kind is only for the blocked state",
        );
    }
    for state in ["idle", "done", "error"] {
        refuses(
            &["put", state, "--progress", "5"],
            "--progress is only for the working and blocked",
        );
    }
    refuses(&["put", "working", "--progress", "101"], "101");
    refuses(&["put", "blocked", "--kind", "dance"], "dance");
    refuses(&["put", "sleeping"], "sleeping");
    refuses(&["put", "clear"], "clear");
}

#[test]
fn status_text_over_its_byte_limit_is_refused() {
    refuses(
        &["put", "done", "--title", &format!("{}a", "가".repeat(64))],
        "--title is 193 bytes, over the 192 allowed",
    );
    refuses(
        &["put", "done", "--msg", &"a".repeat(2049)],
        "--msg is 2049 bytes, over the 2048 allowed",
    );
}

#[test]
fn status_text_with_control_characters_is_refused() {
    for text in ["a\nb", "tab\there", "\x1b[m", "del\x7f", "c1\u{85}"] {
        refuses(
            &["put", "done", "--msg", text],
            "--msg must not contain control characters",
        );
        refuses(
            &["put", "done", "--title", text],
            "--title must not contain control characters",
        );
    }
}

#[test]
fn status_without_a_controlling_terminal_writes_to_the_nearest_ancestors_terminal() {
    // Claude Code 의 Bash 도구 명령처럼 CLI 는 제어 터미널 없이 돌고, 그 부모 셸은 pty 를 제어 터미널로 갖는다.
    let mut sh = Command::new("/bin/sh");
    sh.args([
        "-c",
        r#"/usr/bin/perl -MPOSIX -e 'POSIX::setsid() > 0 or die "setsid: $!"; exec @ARGV or die "exec: $!"' "$MARU" status put blocked --id ask; exit $?"#,
    ])
    .env("MARU", env!("CARGO_BIN_EXE_maru"))
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let (out, got) = run_on_tty(sh);
    assert_eq!(out.status.code(), Some(0), "{}", stderr(&out));
    assert!(out.stdout.is_empty());
    assert!(out.stderr.is_empty(), "{}", stderr(&out));
    assert_eq!(
        String::from_utf8_lossy(&got),
        "\x1b]7501;state=blocked:id=ask\x1b\\"
    );
}

#[test]
fn status_without_a_terminal_in_itself_or_any_ancestor_fails_and_says_why() {
    // 테스트를 띄운 프로세스가 제어 터미널을 가질 수 있으므로, 부모 셸을 먼저 끝내 CLI 의 조상에서 뺀다.
    let tmp = tempfile::tempdir().unwrap();
    let log = tmp.path().join("out");
    let mut sh = Command::new("/bin/sh");
    sh.args([
        "-c",
        r#"(sleep 0.5; "$MARU" status put done; echo "exit=$?") >"$LOG" 2>&1 &"#,
    ])
    .env("MARU", env!("CARGO_BIN_EXE_maru"))
    .env("LOG", &log)
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    unsafe {
        sh.pre_exec(|| {
            nix::unistd::setsid()?;
            Ok(())
        });
    }
    assert!(wait_within(sh.spawn().unwrap()).status.success());
    let deadline = Instant::now() + Duration::from_secs(15);
    let out = loop {
        let out = std::fs::read_to_string(&log).unwrap_or_default();
        if out.contains("exit=") {
            break out;
        }
        assert!(Instant::now() < deadline, "CLI 가 끝나지 않았다: {out}");
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(out.ends_with("exit=1\n"), "{out}");
    assert!(
        out.contains("cannot open the controlling terminal /dev/tty")
            && out.contains("no ancestor"),
        "{out}"
    );
}

const OTHER: &str = "p-other";

/// CLI 를 자기 pty 에서 돌리고, 다른 pty 하나를 더 열어 그 기록을 `<pty 디렉토리>/p-other.json` 에 쓴다.
/// `record` 는 다른 pty 의 장치 이름(`/dev/` 를 뗀 것)을 받아 기록을 돌려주고, `None` 이면 기록을 쓰지 않는다.
/// 돌려주는 것은 (출력, 자기 tty 에 쓴 것, 다른 pty 에 쓴 것)이다.
fn on_tty_with_other(
    args: &[&str],
    record: impl FnOnce(&str) -> Option<Value>,
) -> (Output, Vec<u8>, Vec<u8>) {
    let tmp = tmpdir();
    let other = nix::pty::openpty(None, None).unwrap();
    let path = nix::unistd::ttyname(&other.slave).unwrap();
    let name = path.to_str().unwrap().strip_prefix("/dev/").unwrap();
    if let Some(record) = record(name) {
        std::fs::write(tmp.path().join(format!("{OTHER}.json")), record.to_string()).unwrap();
    }
    let mut master = std::fs::File::from(other.master);
    let reader = std::thread::spawn(move || {
        let mut got = Vec::new();
        let mut buf = [0; 8192];
        while let Ok(n @ 1..) = master.read(&mut buf) {
            got.extend_from_slice(&buf[..n]);
        }
        got
    });
    let mut cmd = maru_cmd(Some(&sock_in(&tmp)), &[&["status"], args].concat());
    cmd.stdin(Stdio::null());
    let (out, mine) = run_on_tty(cmd);
    // 이 slave 를 닫아야 다른 pty 의 master 읽기가 끝난다.
    drop(other.slave);
    (out, mine, reader.join().unwrap())
}

/// maru-pty 가 남기는 것과 같은 모양의 기록. `tty` 는 장치 이름이다.
fn maru_pty_record(tty: &str) -> Option<Value> {
    Some(json!({
        "protocol_version": 1,
        "id": OTHER,
        "pid": 1,
        "shell_pid": 1,
        "tty": tty,
        "created_at_ms": 0,
    }))
}

#[test]
fn status_with_pty_writes_to_that_ptys_terminal_only() {
    for (args, body) in [
        (
            &["put", "idle", "--pty", OTHER, "--app", "claude-code"][..],
            "state=idle:app=claude-code",
        ),
        (
            &["--pty", OTHER, "put", "idle", "--id", "build"][..],
            "state=idle:id=build",
        ),
        (&["clear", "--pty", OTHER][..], "state=clear"),
    ] {
        let (out, mine, other) = on_tty_with_other(args, maru_pty_record);
        assert_eq!(out.status.code(), Some(0), "{args:?}: {}", stderr(&out));
        assert!(out.stdout.is_empty() && out.stderr.is_empty(), "{args:?}");
        assert!(
            mine.is_empty(),
            "{args:?}: {}",
            String::from_utf8_lossy(&mine)
        );
        assert_eq!(
            String::from_utf8_lossy(&other),
            format!("\x1b]7501;{body}\x1b\\"),
            "{args:?}"
        );
    }
}

/// (CLI 인자, 다른 pty 의 장치 이름을 받아 기록을 돌려주는 함수, 기대하는 오류)
type PtyCase = (
    &'static [&'static str],
    fn(&str) -> Option<Value>,
    &'static str,
);

const ID_64: &str = "a234567890123456789012345678901234567890123456789012345678901234";
const ID_65: &str = "a2345678901234567890123456789012345678901234567890123456789012345";

#[test]
fn status_with_pty_fails_without_writing_when_it_cannot_find_the_terminal() {
    assert_eq!((ID_64.len(), ID_65.len()), (64, 65));
    let cases: [PtyCase; 11] = [
        (&["put", "idle", "--pty", OTHER], |_| None, "no pty p-other"),
        (
            &["put", "idle", "--pty", OTHER],
            |_| Some(json!({ "id": OTHER })),
            "p-other.json has no tty name",
        ),
        (
            &["put", "idle", "--pty", OTHER],
            |_| maru_pty_record(""),
            "p-other.json has no tty name",
        ),
        // 절대경로나 `..` 가 든 이름은 `/dev` 밖을 가리킬 수 있어 받지 않는다.
        (
            &["put", "idle", "--pty", OTHER],
            |name| maru_pty_record(&format!("/dev/{name}")),
            "p-other.json has no tty name",
        ),
        (
            &["put", "idle", "--pty", OTHER],
            |_| maru_pty_record("../tmp/x"),
            "p-other.json has no tty name",
        ),
        (
            &["put", "idle", "--pty", OTHER],
            |_| maru_pty_record("ttys-none"),
            "cannot open /dev/ttys-none, the terminal of pty p-other",
        ),
        (
            &["put", "idle", "--pty", OTHER],
            |_| maru_pty_record("null"),
            "/dev/null, named by",
        ),
        (
            &["put", "idle", "--pty", "../p-other"],
            maru_pty_record,
            "--pty must be 1 to 64 letters",
        ),
        (
            &["put", "idle", "--pty", ""],
            maru_pty_record,
            "--pty must be 1 to 64 letters",
        ),
        (
            &["put", "idle", "--pty", ID_65],
            maru_pty_record,
            "--pty must be 1 to 64 letters",
        ),
        // `--pty` 는 64 자 id 를 받아 그 기록을 찾는다.
        (
            &["put", "idle", "--pty", ID_64],
            maru_pty_record,
            "no pty a2345",
        ),
    ];
    for (args, record, expected) in cases {
        let (out, mine, other) = on_tty_with_other(args, record);
        assert_fails_with(&out, expected);
        assert!(mine.is_empty() && other.is_empty(), "{args:?}");
    }
}

#[test]
fn status_with_pty_needs_the_app_socket() {
    let (out, got) = on_tty(&["put", "idle", "--pty", OTHER]);
    assert_fails_with(&out, "--pty needs MARU_SOCKET");
    assert!(got.is_empty());
}

fn canvas_call(args: &[&str], answer: Value) -> (Output, Value) {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, move |req| result(req, answer));
    let out = maru_input(Some(&sock), args, b"x");
    (out, server.join().unwrap())
}

#[test]
fn canvas_put_prints_blocks_that_failed_to_draw_on_stderr_and_still_succeeds() {
    let answer = json!({ "id": "plan", "blocks": [
        { "index": 1, "kind": "mermaid", "line": 3, "error": "Parse error on line 2:\n...A[한글] --> B\n---^" },
        { "index": 3, "kind": "svg", "error": "no <svg> element in the block" },
    ] });
    let (out, req) = canvas_call(&["canvas", "put", "--id", "plan"], answer);

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["method"], "canvas.put");
    assert_eq!(stdout(&out), "plan\n");
    assert_eq!(
        stderr(&out),
        "그리지 못한 블록 2개:\n\
         - 1번째 그림 블록(mermaid, 문서 3번째 줄부터):\n\
         \x20 Parse error on line 2:\n\
         \x20 ...A[한글] --> B\n\
         \x20 ---^\n\
         - 3번째 그림 블록(svg):\n\
         \x20 no <svg> element in the block\n"
    );
}

#[test]
fn canvas_put_says_when_the_block_check_did_not_finish() {
    let (out, _) = canvas_call(&["canvas", "put"], json!({ "id": "d", "unchecked": true }));
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stdout(&out), "d\n");
    assert_eq!(stderr(&out), "블록 검사가 끝나지 않았다\n");

    let (out, _) = canvas_call(&["canvas", "put"], json!({ "id": "d", "blocks": [] }));
    assert_eq!((stdout(&out).as_str(), stderr(&out).as_str()), ("d\n", ""));
}

#[test]
fn canvas_put_rejects_blocks_it_cannot_print() {
    let (out, _) = canvas_call(
        &["canvas", "put"],
        json!({ "id": "d", "blocks": [{ "index": 1 }] }),
    );
    assert_fails_with(&out, "blocks it cannot print");
}

#[test]
fn canvas_list_prints_tab_separated_columns_with_a_header() {
    let docs = json!({ "docs": [
        { "cell": "c-1a2b3c4d", "id": "/r/a.ts", "title": "a.ts", "kind": "code", "path": "/r/a.ts",
          "pty": "p-1a2b3c4d", "at": "2026-12-08T01:02:03.000Z" },
        { "cell": null, "id": "plan", "title": "설계\t초안\n", "kind": "markdown", "at": "2026-12-08T01:02:04.000Z" },
    ] });
    let (out, req) = canvas_call(&["canvas", "list"], docs);

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["method"], "canvas.list");
    assert!(
        req["params"].get("cell").is_none() && req["params"].get("all").is_none(),
        "{req}"
    );
    assert_eq!(
        stdout(&out),
        "CELL\tID\tTITLE\tKIND\tPATH\tPTY\tPUT\n\
         c-1a2b3c4d\t/r/a.ts\ta.ts\tcode\t/r/a.ts\tp-1a2b3c4d\t2026-12-08T01:02:03.000Z\n\
         -\tplan\t설계 초안 \tmarkdown\t\t\t2026-12-08T01:02:04.000Z\n"
    );
}

#[test]
fn canvas_list_passes_cell_or_all_and_says_when_there_are_none() {
    let (out, req) = canvas_call(&["canvas", "list", "--cell", "-"], json!({ "docs": [] }));
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["params"]["cell"], "-");
    assert_eq!(
        (stdout(&out).as_str(), stderr(&out).as_str()),
        ("", "no docs\n")
    );

    let (_, req) = canvas_call(&["canvas", "list", "--all"], json!({ "docs": [] }));
    assert_eq!(req["params"]["all"], true);
    assert!(req["params"].get("cell").is_none(), "{req}");
}

#[test]
fn canvas_list_cannot_take_both_cell_and_all() {
    let out = maru(None, &["canvas", "list", "--all", "--cell", "c-1a2b3c4d"]);
    assert!(!out.status.success());
    assert!(
        stderr(&out).contains("cannot be used with"),
        "{}",
        stderr(&out)
    );
}

#[test]
fn canvas_get_prints_the_source_as_it_was_put() {
    let text = "# 제목\r\n\nbody without a final newline";
    let doc = json!({ "cell": "c-1a2b3c4d", "id": "plan", "title": "제목", "kind": "markdown",
                      "path": "/r/plan.md", "at": "2026-12-08T01:02:03.000Z", "text": text });
    let (out, req) = canvas_call(&["canvas", "get", "plan", "--cell", "c-1a2b3c4d"], doc);

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["method"], "canvas.get");
    assert_eq!(req["params"]["id"], "plan");
    assert_eq!(req["params"]["cell"], "c-1a2b3c4d");
    assert_eq!(out.stdout, text.as_bytes());
    assert_eq!(stderr(&out), "");
}

#[test]
fn canvas_get_puts_a_code_line_and_an_images_name_and_path_on_stderr() {
    let code = json!({ "cell": null, "id": "/r/a.ts", "title": "a.ts", "kind": "code", "path": "/r/a.ts",
                       "at": "2026-12-08T01:02:03.000Z", "text": "a\n", "line": 7 });
    let (out, req) = canvas_call(&["canvas", "get", "/r/a.ts"], code);
    assert!(req["params"].get("cell").is_none(), "{req}");
    assert_eq!(
        (stdout(&out).as_str(), stderr(&out).as_str()),
        ("a\n", "line: 7\n")
    );

    let image = json!({ "cell": "c-1a2b3c4d", "id": "shot", "title": "shot.png", "kind": "image",
                        "path": "/r/shot.png", "at": "2026-12-08T01:02:03.000Z", "name": "shot.png" });
    let (out, _) = canvas_call(&["canvas", "get", "shot"], image);
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(
        (stdout(&out).as_str(), stderr(&out).as_str()),
        ("", "name: shot.png\npath: /r/shot.png\n")
    );
}

#[test]
fn canvas_get_turns_a_line_break_in_an_images_path_into_a_space() {
    let image = json!({ "cell": "c-1a2b3c4d", "id": "shot", "title": "shot.png", "kind": "image",
                        "path": "/r/a\nname: b.png", "at": "2026-12-08T01:02:03.000Z", "name": "shot.png" });
    let (out, _) = canvas_call(&["canvas", "get", "shot"], image);
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(stderr(&out), "name: shot.png\npath: /r/a name: b.png\n");
}

#[test]
fn canvas_get_shows_the_apps_reason_for_a_missing_document() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32602,
            "document plan is in more than one cell (c-2b3c4d5e, c-1a2b3c4d); give the cell",
            json!({ "code": "invalid_params" }),
        )
    });
    let out = maru(Some(&sock), &["canvas", "get", "plan"]);
    server.join().unwrap();
    assert_fails_with(&out, "more than one cell (c-2b3c4d5e, c-1a2b3c4d)");
}

#[test]
fn canvas_rm_sends_the_id_and_prints_nothing() {
    let (out, req) = canvas_call(&["canvas", "rm", "plan"], Value::Null);

    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(req["method"], "canvas.remove");
    assert_eq!(req["params"]["id"], "plan");
    assert!(req["params"].get("cell").is_none(), "{req}");
    assert_eq!((stdout(&out).as_str(), stderr(&out).as_str()), ("", ""));
}

#[test]
fn canvas_rm_shows_the_apps_reason_for_a_missing_document() {
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, |req| {
        error(
            req,
            -32602,
            "no document plan in cell c-1a2b3c4d",
            json!({ "code": "invalid_params" }),
        )
    });
    let out = maru(Some(&sock), &["canvas", "rm", "plan"]);
    server.join().unwrap();
    assert_fails_with(&out, "no document plan in cell c-1a2b3c4d");
}

#[test]
fn canvas_get_prints_a_large_document_whole() {
    let text = "0123456789abcde\n".repeat(6 * 1024 * 1024 / 16);
    let doc = json!({ "cell": null, "id": "big", "title": "big", "kind": "code", "at": "x", "text": text.clone() });
    let tmp = tmpdir();
    let sock = sock_in(&tmp);
    let server = serve_once(&sock, move |req| result(req, doc));
    // `wait_within` 은 끝날 때까지 stdout 을 읽지 않아 파이프가 차면 CLI 가 멈춘다. `maru` 는 읽으며 기다린다.
    let out = maru(Some(&sock), &["canvas", "get", "big"]);
    server.join().unwrap();
    assert!(out.status.success(), "{}", stderr(&out));
    assert_eq!(out.stdout.len(), text.len());
    assert!(out.stdout == text.as_bytes());
}
