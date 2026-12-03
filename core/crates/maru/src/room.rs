//! `maru room` — 이름 붙은 방에 참여자가 기록을 남기고 읽는다. 계약은 `docs/contracts/room.md` 에 있다.

use crate::{Refusal, Target};
use anyhow::{Context, Result, anyhow, bail};
use clap::{Subcommand, ValueEnum};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 파일의 `PRAGMA user_version`. 올릴 때는 열·표를 더하기만 하고, 더하는 열은 DEFAULT 를 두거나 NULL 을 받게 한다(`docs/contracts/room.md` 의 「스키마는 더하기만 하고 버전은 `user_version` 이다」).
const SCHEMA_VERSION: i64 = 2;
const BUSY_TIMEOUT: Duration = Duration::from_secs(5);
/// claude 는 SessionStart hook 이 끝나기를 기다린다.
const HOOK_BUSY_TIMEOUT: Duration = Duration::from_secs(1);
const NOTIFY_TIMEOUT: Duration = Duration::from_secs(2);
const FILE: &str = "rooms.sqlite";
const MAX_MEMBER_NAME_CHARS: usize = 32;

const EXIT_CLOSED: u8 = 6;
const EXIT_UNSEEN: u8 = 7;

#[derive(Subcommand)]
pub enum RoomCommand {
    /// Open a room and print its id. Fails if an open room already has this name.
    New {
        room: String,
        #[arg(long, allow_hyphen_values = true)]
        topic: Option<String>,
    },
    /// Join a room as NAME, or join again to change how NAME is notified.
    ///
    /// By default, a Claude Code session in an AI Maru terminal is notified of new entries without
    /// having to run `maru room read`. After `/clear`, join again to notify the new session.
    /// Joining again keeps what NAME has read. It fails if a Claude Code session in another
    /// terminal is receiving notifications as NAME.
    Join {
        room: String,
        /// The member's name: 1–32 letters, digits and `_.+-`.
        #[arg(long = "as", value_name = "NAME")]
        name: String,
        /// When this session is notified. Defaults to `all` in a Claude Code session in an AI Maru
        /// terminal and to `none` elsewhere.
        #[arg(long, value_enum)]
        notify: Option<Notify>,
    },
    /// Take NAME out of a room. Any member's name is accepted.
    Leave {
        room: String,
        #[arg(long = "as", value_name = "NAME")]
        name: String,
    },
    /// Print the entries since NAME last read, or all of them with --all, one per line.
    ///
    /// ROOM is a room's name or its id from `maru room list`. A name with no open room reads the
    /// last closed room of that name, and an id reads a closed room too. Each line is the entry's
    /// number, author, kind (post, leave or close), text and the members it is addressed to,
    /// separated by tabs.
    Read {
        room: String,
        #[arg(long = "as", value_name = "NAME")]
        name: String,
        #[arg(long)]
        all: bool,
    },
    /// Post TEXT (or stdin, with `-` or no TEXT) as NAME and print the entry's number.
    ///
    /// After the number, lists the members who were not notified although their --notify choice or
    /// --to called for it, one per line, as the name and `not notified` separated by a tab.
    Post {
        room: String,
        #[arg(long = "as", value_name = "NAME")]
        name: String,
        /// Address the post to this member. May be given more than once.
        #[arg(long, value_name = "NAME")]
        to: Vec<String>,
        /// Fail with exit code 7, without posting, if another member has posted after entry N.
        #[arg(long, value_name = "N")]
        seen: Option<u32>,
        /// The text. It may start with `-`.
        #[arg(allow_hyphen_values = true)]
        text: Option<String>,
    },
    /// List open rooms with their last entry number and members.
    List {
        /// List closed rooms instead.
        #[arg(long)]
        closed: bool,
        /// List only the rooms NAME is in, with a count of unread entries by others.
        #[arg(long = "as", value_name = "NAME")]
        name: Option<String>,
    },
    /// Close a room as NAME. Its entries stay and `maru room read <id> --as NAME --all` reads them.
    Close {
        room: String,
        #[arg(long = "as", value_name = "NAME")]
        name: String,
    },
}

#[derive(Clone, Copy, PartialEq, ValueEnum)]
pub enum Notify {
    /// Never.
    None,
    /// When another member posts or leaves, or closes the room.
    All,
    /// When a post is addressed to NAME, and when another member leaves or closes the room.
    Mention,
}

impl Notify {
    fn is_due(self, kind: Kind, called: bool) -> bool {
        match self {
            Notify::None => false,
            Notify::All => true,
            Notify::Mention => called || !matches!(kind, Kind::Post),
        }
    }
}

/// 알림을 받을 claude 세션. `target` 은 그 세션이 도는 pane 이다.
#[derive(Clone, PartialEq)]
struct Address {
    target: Target,
    session: String,
}

pub fn run(command: RoomCommand) -> Result<()> {
    let path = db_path()?;
    match command {
        RoomCommand::New { room, topic } => {
            let id = new(&path, &room, topic.as_deref().unwrap_or(""))?;
            crate::write_stdout(&format!("{id}\n"))
        }
        RoomCommand::Join { room, name, notify } => join(&path, &room, &name, notify),
        RoomCommand::Leave { room, name } => {
            send(leave(&path, &room, &name)?);
            Ok(())
        }
        RoomCommand::Read { room, name, all } => {
            crate::write_stdout(&read(&path, &room, &name, all)?)
        }
        RoomCommand::Post {
            room,
            name,
            to,
            seen,
            text,
        } => {
            let text = match text.filter(|t| t != "-") {
                Some(t) => t,
                None => crate::read_stdin(
                    "give TEXT or pipe it into stdin, e.g. `maru room post review --as me - <<'EOF'`",
                )?,
            };
            let (seq, calls) = post(&path, &room, &name, &to, seen, text.trim_end())?;
            // 알림을 기다리는 동안 끊겨도 글이 올라간 것을 알 수 있게 번호부터 찍는다.
            crate::write_stdout(&format!("{seq}\n"))?;
            let missed: String = send(calls)
                .iter()
                .map(|name| format!("{name}\tnot notified\n"))
                .collect();
            crate::write_stdout(&missed)
        }
        RoomCommand::List { closed, name } => list(&path, closed, name.as_deref()),
        RoomCommand::Close { room, name } => {
            send(close(&path, &room, &name)?);
            Ok(())
        }
    }
}

fn db_path() -> Result<PathBuf> {
    if let Some(path) = crate::env_var("MARU_ROOM_DB") {
        return Ok(path.into());
    }
    let home = crate::env_var("HOME").ok_or_else(|| anyhow!("HOME is not set"))?;
    Ok(Path::new(&home).join(".ai-maru").join(FILE))
}

fn open(path: &Path) -> Result<Option<Connection>> {
    open_existing(path)?.map(prepare).transpose()
}

fn open_existing(path: &Path) -> Result<Option<Connection>> {
    if !path.exists() {
        return Ok(None);
    }
    let mut flags = OpenFlags::default();
    flags.remove(OpenFlags::SQLITE_OPEN_CREATE);
    let conn = Connection::open_with_flags(path, flags)
        .with_context(|| format!("cannot open {}", path.display()))?;
    Ok(Some(conn))
}

/// 방 파일을 열고, 없으면 만든다. `room new` 만 부른다. 다른 명령이 부르면 경로를 잘못 준 명령이 빈 방 파일을 남긴다.
fn create(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        make_dir(dir).with_context(|| format!("cannot create {}", dir.display()))?;
    }
    // 방의 글은 이 사용자만 읽는다. sqlite 는 -wal·-shm 을 이 파일의 권한으로 만들므로, WAL 로 바꾸기 전에
    // 권한을 정한다.
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .open(path)
        .and_then(|_| std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)))
        .with_context(|| format!("cannot create {}", path.display()))?;
    let conn = Connection::open(path).with_context(|| format!("cannot open {}", path.display()))?;
    prepare(conn)
}

fn prepare(mut conn: Connection) -> Result<Connection> {
    conn.busy_timeout(BUSY_TIMEOUT)?;
    // 더 높은 버전은 새 빌드가 열·표를 더한 파일이다. 아는 열만 쓰고 읽으며 버전은 낮추지 않는다.
    if user_version(&conn)? < SCHEMA_VERSION {
        migrate(&mut conn)?;
    }
    Ok(conn)
}

/// 쓰는 명령의 확인과 저장은 이 트랜잭션 하나에서 한다(`docs/contracts/room.md` 의 「기록은 `BEGIN IMMEDIATE` 하나에서 확인하고 더한다」).
fn in_room<T>(
    path: &Path,
    arg: &str,
    writing: bool,
    f: impl FnOnce(&Connection, &Room) -> Result<T>,
) -> Result<T> {
    let mut conn = open(path)?.ok_or_else(|| no_room(arg))?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let room = find_room(&tx, arg)?;
    if writing && room.closed {
        return Err(Refusal {
            code: EXIT_CLOSED,
            message: format!("room {} is closed (id {})", room.name, room.id),
        }
        .into());
    }
    let out = f(&tx, &room)?;
    tx.commit()?;
    Ok(out)
}

fn make_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
}

fn user_version(conn: &Connection) -> Result<i64> {
    Ok(conn.pragma_query_value(None, "user_version", |r| r.get(0))?)
}

fn migrate(conn: &mut Connection) -> Result<()> {
    // sqlite 는 트랜잭션 안에서 journal_mode 를 WAL 로 바꾸지 않으므로 트랜잭션 밖에서 바꾼다. WAL 은 파일에 남아 다음 연결도 따른다.
    set_wal(conn)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // 다른 프로세스가 먼저 만들었거나 올렸을 수 있다.
    let version = user_version(&tx)?;
    if version < 1 {
        tx.execute_batch(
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
            );",
        )?;
    }
    if version < 2 {
        tx.execute_batch(
            "ALTER TABLE participants ADD COLUMN notify TEXT NOT NULL DEFAULT 'none';
            ALTER TABLE participants ADD COLUMN socket TEXT;
            ALTER TABLE participants ADD COLUMN pty TEXT;
            ALTER TABLE participants ADD COLUMN session TEXT;
            ALTER TABLE entries ADD COLUMN recipients TEXT;
            PRAGMA user_version = 2;",
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// 새 파일을 여러 프로세스가 함께 WAL 로 바꾸면 busy_timeout 을 두어도 SQLITE_BUSY 로 실패한다(잰 값:
/// 새 파일에 `new` 8개씩 120번 띄워 960개 가운데 19개). 그래서 `BUSY_TIMEOUT` 까지 다시 한다.
fn set_wal(conn: &Connection) -> Result<()> {
    let deadline = Instant::now() + BUSY_TIMEOUT;
    loop {
        match conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(())) {
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::DatabaseBusy && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(10));
            }
            done => return Ok(done?),
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn is_id(arg: &str) -> bool {
    !arg.is_empty() && arg.bytes().all(|b| b.is_ascii_digit())
}

fn is_member_name(name: &str) -> bool {
    let n = name.chars().count();
    (1..=MAX_MEMBER_NAME_CHARS).contains(&n)
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || "_.+-".contains(c))
}

struct Room {
    id: i64,
    name: String,
    topic: String,
    closed: bool,
}

const ROOM_COLS: &str = "SELECT id, name, topic, closed_ms FROM rooms";

fn room_row(r: &rusqlite::Row) -> rusqlite::Result<Room> {
    Ok(Room {
        id: r.get(0)?,
        name: r.get(1)?,
        topic: r.get(2)?,
        closed: r.get::<_, Option<i64>>(3)?.is_some(),
    })
}

/// 숫자면 방 id, 아니면 그 이름의 열린 방, 없으면 그 이름으로 마지막에 닫힌 방이다.
fn find_room(conn: &Connection, arg: &str) -> Result<Room> {
    let tail = if is_id(arg) {
        "WHERE id = ?1"
    } else {
        "WHERE name = ?1 ORDER BY closed_ms IS NOT NULL, id DESC LIMIT 1"
    };
    let found = conn
        .query_row(&format!("{ROOM_COLS} {tail}"), [arg], room_row)
        .optional()?;
    found.ok_or_else(|| no_room(arg))
}

fn no_room(arg: &str) -> anyhow::Error {
    anyhow!("no room {arg}")
}

fn last_seq(conn: &Connection, room: i64) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) FROM entries WHERE room = ?1",
        [room],
        |r| r.get(0),
    )?)
}

/// 참여자 `name` 이 읽은 자리. 참여자가 아니면 거절한다.
fn member(conn: &Connection, room: &Room, name: &str) -> Result<i64> {
    read_seq(conn, room.id, name)?.ok_or_else(|| not_in(room, name))
}

fn read_seq(conn: &Connection, room: i64, name: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT read_seq FROM participants WHERE room = ?1 AND name = ?2",
            params![room, name],
            |r| r.get(0),
        )
        .optional()?)
}

fn not_in(room: &Room, name: &str) -> anyhow::Error {
    anyhow!("{name} is not in room {}", room.name)
}

fn mark_read(conn: &Connection, room: i64, name: &str, seq: i64) -> Result<()> {
    conn.execute(
        "UPDATE participants SET read_seq = ?3 WHERE room = ?1 AND name = ?2",
        params![room, name, seq],
    )?;
    Ok(())
}

fn members(conn: &Connection, room: i64) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT name FROM participants WHERE room = ?1 ORDER BY rowid")?;
    let names = stmt
        .query_map([room], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(names)
}

fn new(path: &Path, name: &str, topic: &str) -> Result<i64> {
    if !crate::is_name(name) || is_id(name) {
        bail!(
            "a room name must be 1 to {} ASCII letters, digits, `_`, `.`, `+` or `-`, not only digits (got {name:?})",
            crate::MAX_NAME_BYTES
        );
    }
    let mut conn = create(path)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let open: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM rooms WHERE name = ?1 AND closed_ms IS NULL)",
        [name],
        |r| r.get(0),
    )?;
    if open {
        bail!("an open room {name} already exists");
    }
    tx.execute(
        "INSERT INTO rooms (name, topic, created_ms) VALUES (?1, ?2, ?3)",
        params![name, topic, now_ms()],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    Ok(id)
}

/// 이미 있는 이름에 다시 `join` 하는 규칙은 `docs/contracts/room.md` 의 「다시 `join` 하면 주소와 알림 방식을 바꾼다」에 있다.
fn join(path: &Path, arg: &str, name: &str, notify: Option<Notify>) -> Result<()> {
    if !is_member_name(name) {
        bail!("--as is 1–{MAX_MEMBER_NAME_CHARS} letters, digits and `_.+-` (got {name:?})");
    }
    let pane = crate::target().ok();
    let here = pane
        .clone()
        .zip(crate::env_var("CLAUDE_CODE_SESSION_ID"))
        .map(|(target, session)| Address { target, session });
    let (notify, address) = match (notify, here) {
        (Some(Notify::None), _) | (None, None) => (Notify::None, None),
        (notify, Some(here)) => (notify.unwrap_or(Notify::All), Some(here)),
        (Some(notify), None) => bail!(
            "--notify {} needs a Claude Code session in an AI Maru terminal",
            crate::value_name(notify)
        ),
    };
    let mut not_listening = None;
    loop {
        let other = in_room(path, arg, true, |tx, room| {
            let held = address_of(tx, room.id, name)?
                .filter(|a| Some(&a.target) != pane.as_ref() && Some(a) != not_listening.as_ref());
            if let Some(held) = held {
                return Ok(Some((held, room.name.clone())));
            }
            tx.execute(
                "INSERT INTO participants (room, name, notify, socket, pty, session)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                ON CONFLICT (room, name) DO UPDATE SET
                    notify = excluded.notify, socket = excluded.socket,
                    pty = excluded.pty, session = excluded.session",
                params![
                    room.id,
                    name,
                    crate::value_name(notify),
                    address.as_ref().map(|a| &a.target.socket),
                    address.as_ref().map(|a| &a.target.pty),
                    address.as_ref().map(|a| &a.session),
                ],
            )?;
            Ok(None)
        })?;
        let Some((held, room)) = other else {
            return Ok(());
        };
        // 앱의 답을 기다리는 동안 방 파일을 잠그지 않게 트랜잭션 밖에서 묻는다.
        if is_listening(&held.target) {
            bail!(
                "{name} is already in room {room}, as a Claude Code session in terminal {}",
                held.target.pty
            );
        }
        not_listening = Some(held);
    }
}

fn address_of(conn: &Connection, room: i64, name: &str) -> Result<Option<Address>> {
    let found = conn
        .query_row(
            "SELECT socket, pty, session FROM participants WHERE room = ?1 AND name = ?2",
            params![room, name],
            address_row,
        )
        .optional()?;
    Ok(found.flatten())
}

/// 앞의 세 열이 `socket`·`pty`·`session` 이다.
fn address_row(r: &rusqlite::Row) -> rusqlite::Result<Option<Address>> {
    let socket: Option<String> = r.get(0)?;
    let pty: Option<String> = r.get(1)?;
    let session: Option<String> = r.get(2)?;
    Ok(socket
        .zip(pty)
        .zip(session)
        .map(|((socket, pty), session)| Address {
            target: Target { socket, pty },
            session,
        }))
}

fn is_listening(target: &Target) -> bool {
    crate::call(target, "room.listening", Map::new()).is_ok_and(|r| r["listening"] == true)
}

pub fn forget_other_sessions(target: &Target, session: &str) -> Result<()> {
    let Some(conn) = open_existing(&db_path()?)? else {
        return Ok(());
    };
    conn.busy_timeout(HOOK_BUSY_TIMEOUT)?;
    if user_version(&conn)? < 2 {
        return Ok(());
    }
    let which = "socket = ?1 AND pty = ?2 AND session <> ?3";
    let args = params![target.socket, target.pty, session];
    // 비울 것이 없으면 쓰기 잠금을 기다리지 않는다.
    let any: bool = conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM participants WHERE {which})"),
        args,
        |r| r.get(0),
    )?;
    if any {
        conn.execute(
            &format!(
                "UPDATE participants SET socket = NULL, pty = NULL, session = NULL WHERE {which}"
            ),
            args,
        )?;
    }
    Ok(())
}

fn leave(path: &Path, arg: &str, name: &str) -> Result<Vec<Call>> {
    in_room(path, arg, true, |tx, room| {
        let removed = tx.execute(
            "DELETE FROM participants WHERE room = ?1 AND name = ?2",
            params![room.id, name],
        )?;
        if removed == 0 {
            return Err(not_in(room, name));
        }
        Ok(record(tx, room, name, Kind::Leave, "", &[])?.1)
    })
}

#[derive(Clone, Copy)]
enum Kind {
    Post,
    /// 나감도 기록 하나로 남긴다. 남은 참여자가 누가 나갔는지 읽어야 하기 때문이다.
    Leave,
    Close,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Post => "post",
            Kind::Leave => "leave",
            Kind::Close => "close",
        }
    }
}

/// 알림은 커밋한 뒤 `send` 로 보낸다.
fn record(
    tx: &Connection,
    room: &Room,
    author: &str,
    kind: Kind,
    text: &str,
    to: &[&str],
) -> Result<(i64, Vec<Call>)> {
    let seq = last_seq(tx, room.id)? + 1;
    let recipients = (!to.is_empty()).then(|| to.join(", "));
    tx.execute(
        "INSERT INTO entries (room, seq, author, kind, text, at_ms, recipients)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            room.id,
            seq,
            author,
            kind.as_str(),
            text,
            now_ms(),
            recipients
        ],
    )?;
    Ok((seq, calls(tx, room, seq, author, kind, to)?))
}

/// 알릴 참여자나 `--to` 로 부른 참여자. `target` 이 없으면 보내지 않고 알리지 못한 참여자로 센다.
struct Call {
    to: String,
    target: Option<Target>,
    params: Map<String, Value>,
}

fn calls(
    tx: &Connection,
    room: &Room,
    seq: i64,
    author: &str,
    kind: Kind,
    to: &[&str],
) -> Result<Vec<Call>> {
    let mut stmt = tx.prepare(
        "SELECT socket, pty, session, name, notify FROM participants
        WHERE room = ?1 AND name <> ?2 ORDER BY rowid",
    )?;
    let mut rows = stmt.query(params![room.id, author])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let (name, notify): (String, String) = (r.get(3)?, r.get(4)?);
        let called = to.contains(&name.as_str());
        // 더 높은 버전의 빌드가 쓴, 모르는 알림 방식을 고른 참여자에게는 알리지 않는다.
        let due = Notify::from_str(&notify, false).is_ok_and(|n| n.is_due(kind, called));
        if !due && !called {
            continue;
        }
        let target = address_row(r)?.filter(|_| due).map(|a| a.target);
        let mut params = Map::new();
        params.insert("room".into(), room.name.as_str().into());
        params.insert("id".into(), room.id.into());
        params.insert("entry".into(), seq.into());
        params.insert("kind".into(), kind.as_str().into());
        params.insert("from".into(), author.into());
        params.insert("to".into(), name.as_str().into());
        params.insert("called".into(), called.into());
        out.push(Call {
            to: name,
            target,
            params,
        });
    }
    Ok(out)
}

/// 알리지 못한 참여자의 이름을 돌려준다. 대상마다 스레드를 두어, 답하지 않는 앱이 여럿이어도 `NOTIFY_TIMEOUT` 한 번만 기다린다.
fn send(calls: Vec<Call>) -> Vec<String> {
    let sent: Vec<_> = calls
        .into_iter()
        .map(|Call { to, target, params }| {
            let sent = target.map(|target| std::thread::spawn(move || notify(&target, params)));
            (to, sent)
        })
        .collect();
    sent.into_iter()
        .filter_map(|(to, sent)| {
            let delivered = sent.is_some_and(|s| s.join().unwrap_or(false));
            (!delivered).then_some(to)
        })
        .collect()
}

fn notify(target: &Target, params: Map<String, Value>) -> bool {
    crate::connect_within(target, NOTIFY_TIMEOUT)
        .and_then(|stream| crate::exchange(&stream, target, "room.notify", params))
        .is_ok_and(|r| r["delivered"] == true)
}

fn post(
    path: &Path,
    arg: &str,
    name: &str,
    to: &[String],
    seen: Option<u32>,
    text: &str,
) -> Result<(i64, Vec<Call>)> {
    if text.trim().is_empty() {
        bail!("the text is empty");
    }
    let mut recipients: Vec<&str> = Vec::new();
    for name in to {
        if !recipients.contains(&name.as_str()) {
            recipients.push(name);
        }
    }
    in_room(path, arg, true, |tx, room| {
        let read = member(tx, room, name)?;
        for to in &recipients {
            if *to == name {
                bail!("--to {to} is the author of the post");
            }
            member(tx, room, to)?;
        }
        if let Some(seen) = seen {
            refuse_unseen(tx, room, name, seen)?;
        }
        let (seq, calls) = record(tx, room, name, Kind::Post, text, &recipients)?;
        // 자기 글은 읽은 것으로 친다. 읽지 않은 기록이 남았으면 읽은 자리를 그대로 두어 다음 `read` 가 그
        // 기록들을 보이게 한다.
        if read == seq - 1 {
            mark_read(tx, room.id, name, seq)?;
        }
        Ok((seq, calls))
    })
}

fn refuse_unseen(tx: &Connection, room: &Room, name: &str, seen: u32) -> Result<()> {
    let first: Option<i64> = tx.query_row(
        "SELECT MIN(seq) FROM entries
        WHERE room = ?1 AND seq > ?2 AND kind = 'post' AND author <> ?3",
        params![room.id, seen, name],
        |r| r.get(0),
    )?;
    match first {
        None => Ok(()),
        Some(seq) => Err(Refusal {
            code: EXIT_UNSEEN,
            message: format!(
                "room {} has a post after entry {seen} (entry {seq}), so nothing was posted",
                room.name
            ),
        }
        .into()),
    }
}

/// 본문의 모양은 `docs/contracts/room.md` 의 「출력은 데이터다」를 따른다.
fn escaped(text: &str) -> String {
    crate::tsv_field(
        &text
            .replace("\r\n", "\n")
            .replace('\\', "\\\\")
            .replace('\n', "\\n")
            .replace('\t', "\\t"),
    )
}

fn read(path: &Path, arg: &str, name: &str, all: bool) -> Result<String> {
    in_room(path, arg, false, |tx, room| {
        let read = member(tx, room, name)?;
        let mut stmt = tx.prepare(
            "SELECT seq, author, kind, text, recipients FROM entries WHERE room = ?1 AND seq > ?2 ORDER BY seq",
        )?;
        let mut rows = stmt.query(params![room.id, if all { 0 } else { read }])?;
        let mut out = String::new();
        let mut last = read;
        while let Some(r) = rows.next()? {
            let (seq, author, kind, text): (i64, String, String, String) =
                (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
            let to: Option<String> = r.get(4)?;
            out.push_str(&format!(
                "{seq}\t{author}\t{kind}\t{}\t{}\n",
                escaped(&text),
                to.unwrap_or_default()
            ));
            last = last.max(seq);
        }
        if last > read {
            mark_read(tx, room.id, name, last)?;
        }
        Ok(out)
    })
}

fn list(path: &Path, closed: bool, name: Option<&str>) -> Result<()> {
    let mut header = vec!["ID", "NAME", "LAST", "MEMBERS", "TOPIC"];
    if name.is_some() {
        header.push("UNREAD");
    }
    let header = header.join("\t");
    let mut rows: Vec<Vec<String>> = Vec::new();
    let Some(conn) = open(path)? else {
        return crate::print_tsv(&header, rows);
    };
    let mut stmt = conn.prepare(&format!(
        "{ROOM_COLS} WHERE closed_ms IS {} NULL ORDER BY id",
        if closed { "NOT" } else { "" }
    ))?;
    let rooms = stmt
        .query_map([], room_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for room in rooms {
        let unread = match name {
            Some(name) => match read_seq(&conn, room.id, name)? {
                Some(read) => Some(unread(&conn, room.id, name, read)?),
                None => continue,
            },
            None => None,
        };
        let mut row = vec![
            room.id.to_string(),
            room.name,
            last_seq(&conn, room.id)?.to_string(),
            members(&conn, room.id)?.join(", "),
            room.topic,
        ];
        row.extend(unread.map(|n| n.to_string()));
        rows.push(row.iter().map(|v| crate::tsv_field(v)).collect());
    }
    crate::print_tsv(&header, rows)
}

fn unread(conn: &Connection, room: i64, name: &str, read: i64) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM entries WHERE room = ?1 AND seq > ?2 AND author <> ?3",
        params![room, read, name],
        |r| r.get(0),
    )?)
}

fn close(path: &Path, arg: &str, name: &str) -> Result<Vec<Call>> {
    in_room(path, arg, true, |tx, room| {
        member(tx, room, name)?;
        let (_, calls) = record(tx, room, name, Kind::Close, "", &[])?;
        tx.execute(
            "UPDATE rooms SET closed_ms = ?2 WHERE id = ?1",
            params![room.id, now_ms()],
        )?;
        Ok(calls)
    })
}

#[cfg(test)]
mod tests {
    use super::{create, escaped, is_member_name};

    #[test]
    fn member_names_take_letters_of_any_script_but_no_spaces_or_symbols() {
        assert!(is_member_name("가나"));
        assert!(is_member_name("reviewer-2"));
        assert!(is_member_name(&"가".repeat(32)));
        assert!(!is_member_name(&"가".repeat(33)));
        for bad in ["", "a b", "a(b)", "a@b", "a,b", "a\tb", "a\u{1b}b"] {
            assert!(!is_member_name(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_body_is_one_line_with_backslash_escapes_and_no_control_characters() {
        assert_eq!(escaped("a\nb\tc\\n"), "a\\nb\\tc\\\\n");
        assert_eq!(escaped("x\r\ny"), "x\\ny");
        assert_eq!(escaped("hi\x1b]0;t\x07 there"), "hi ]0;t  there");
        assert_eq!(escaped("a\u{9b}2Jb"), "a 2Jb");
    }

    #[test]
    fn the_wal_files_are_only_for_this_user_from_the_first_new() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rooms.sqlite");
        let conn = create(&path).unwrap();
        for suffix in ["", "-wal", "-shm"] {
            let file = format!("{}{suffix}", path.display());
            let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "{file}");
        }
        drop(conn);
    }
}
