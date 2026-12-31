//! The first program in the enclave. Node can't speak vsock or to the security chip, so this does:
//!
//! - `weir-helper`: seeds the kernel's randomness from the chip, takes four settings from the
//!   machine outside, opens the four ways out, and runs the bot. Ends when the bot does.
//! - `weir-helper attest <address>`: prints the chip's signed proof for that address.
//!
//! The ways out carry TLS that starts inside Node, so the machine outside sees only encrypted
//! bytes and can't pose as Telegram or Sui.

use aws_nitro_enclaves_nsm_api::{api, driver};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::fd::{AsRawFd, FromRawFd};
use std::process::{exit, Command, Stdio};
use std::thread;

/// The machine the enclave runs on, as vsock names it.
const PARENT: u32 = 3;
const SETTINGS_PORT: u32 = 7000;
const LOG_PORT: u32 = 7001;
const MAX_SETTINGS: u64 = 16 * 1024;
/// Everything the outside may set. Nothing here chooses code, a contract or who the bot talks to.
const ALLOWED: [&str; 4] = ["TELEGRAM_BOT_TOKEN", "DATABASE_URL", "LINK_SECRET", "GAS_KEY"];
const WAYS_OUT: [(&str, u32); 3] = [
    ("api.telegram.org", 8001),
    ("fullnode.testnet.sui.io", 8002),
    ("graphql.testnet.sui.io", 8003),
];
const DATABASE_PORT: u32 = 8004;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let result = match args.get(1).map(String::as_str) {
        None => run(),
        Some("attest") if args.len() == 3 => attest(&args[2]),
        _ => Err("usage: weir-helper [attest <address in hex>]".into()),
    };
    if let Err(e) = result {
        eprintln!("weir-helper: {e}");
        // A sealed machine has no screen: without this a failed start would look like nothing at all.
        if args.len() == 1 {
            let _ = vsock(LOG_PORT).and_then(|mut log| writeln!(log, "weir-helper: {e}"));
        }
        exit(1);
    }
}

type Res<T> = Result<T, Box<dyn std::error::Error>>;

fn run() -> Res<()> {
    seed_randomness()?;
    loopback_up()?;
    let settings = settings()?;
    let database = database_host(&settings["DATABASE_URL"])?;

    let mut names = String::from("127.0.0.1 localhost\n");
    let ways = WAYS_OUT.iter().map(|(h, p)| (h.to_string(), *p)).chain([(database, DATABASE_PORT)]);
    for (i, (host, port)) in ways.enumerate() {
        let ip = format!("127.0.0.{}", i + 2);
        names.push_str(&format!("{ip} {host}\n"));
        let listener = TcpListener::bind((ip.as_str(), 443))?;
        thread::spawn(move || forward(listener, port));
    }
    std::fs::write("/etc/hosts", names)?;

    let mut bot = Command::new("/usr/local/bin/node")
        .arg("/app/bot.mjs")
        .env_clear()
        .env("NODE_ENV", "production")
        .envs(&settings)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let (out, err) = (bot.stdout.take().expect("piped"), bot.stderr.take().expect("piped"));
    let logs = [thread::spawn(move || send_log(out)), thread::spawn(move || send_log(err))];
    let status = bot.wait()?;
    // The last lines say why it stopped.
    for log in logs {
        let _ = log.join();
    }
    exit(status.code().unwrap_or(1));
}

/// Without this a fresh enclave could start with predictable randomness, and so a guessable key.
fn seed_randomness() -> Res<()> {
    #[repr(C)]
    struct Pool {
        bits: libc::c_int,
        size: libc::c_int,
        bytes: [u8; 32],
    }
    const RNDADDENTROPY: u64 = 0x4008_5203;
    let device = OpenOptions::new().write(true).open("/dev/random")?;
    for _ in 0..16 {
        let api::Response::GetRandom { random } = ask_chip(api::Request::GetRandom)? else {
            return Err("the chip gave no randomness".into());
        };
        let bytes: [u8; 32] = random.get(..32).ok_or("too little randomness")?.try_into()?;
        let pool = Pool { bits: 256, size: 32, bytes };
        // SAFETY: `pool` has the layout of the kernel's rand_pool_info with a 32 byte buffer.
        if unsafe { libc::ioctl(device.as_raw_fd(), RNDADDENTROPY as _, &pool) } != 0 {
            return Err(io::Error::last_os_error().into());
        }
    }
    Ok(())
}

fn ask_chip(request: api::Request) -> Res<api::Response> {
    let fd = driver::nsm_init();
    if fd < 0 {
        return Err("no security chip: this is not a Nitro enclave".into());
    }
    let response = driver::nsm_process_request(fd, request);
    driver::nsm_exit(fd);
    match response {
        api::Response::Error(e) => Err(format!("the chip refused: {e:?}").into()),
        r => Ok(r),
    }
}

fn attest(address: &str) -> Res<()> {
    let bytes = from_hex(address).filter(|b| b.len() == 32).ok_or("not a Sui address")?;
    let request = api::Request::Attestation {
        user_data: Some(serde_bytes::ByteBuf::from(bytes)),
        nonce: None,
        public_key: None,
    };
    let api::Response::Attestation { document } = ask_chip(request)? else {
        return Err("the chip gave no proof".into());
    };
    println!("{}", document.iter().map(|b| format!("{b:02x}")).collect::<String>());
    Ok(())
}

fn from_hex(s: &str) -> Option<Vec<u8>> {
    if !s.is_ascii() || s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

fn settings() -> Res<BTreeMap<String, String>> {
    let mut raw = String::new();
    vsock(SETTINGS_PORT)?.take(MAX_SETTINGS).read_to_string(&mut raw)?;
    allowed_settings(&raw)
}

fn allowed_settings(raw: &str) -> Res<BTreeMap<String, String>> {
    let given: BTreeMap<String, String> = serde_json::from_str(raw).map_err(|_| "the settings are not a JSON object of strings")?;
    let mut kept = BTreeMap::new();
    for name in ALLOWED {
        let value = given.get(name).map(|v| v.trim()).filter(|v| !v.is_empty() && !v.contains('\0'));
        kept.insert(name.to_string(), value.ok_or_else(|| format!("{name} is missing"))?.to_string());
    }
    Ok(kept)
}

/// The database's driver calls `api.` in front of the region. Only a Neon host is let into
/// /etc/hosts, so this setting can't redirect Telegram or Sui.
fn database_host(url: &str) -> Res<String> {
    let host = url.rsplit('@').next().and_then(|s| s.split(['/', ':', '?']).next()).unwrap_or("");
    let region = host.split_once('.').map(|(_, r)| r).unwrap_or("");
    let plain = region.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-');
    if !plain || !region.ends_with(".neon.tech") {
        return Err("DATABASE_URL is not a Neon database".into());
    }
    Ok(format!("api.{region}"))
}

fn forward(listener: TcpListener, port: u32) {
    for inside in listener.incoming().flatten() {
        thread::spawn(move || {
            if let Ok(outside) = vsock(port) {
                let _ = both_ways(inside, outside);
            }
        });
    }
}

fn both_ways(mut inside: TcpStream, mut outside: File) -> io::Result<()> {
    inside.set_nodelay(true)?;
    let (mut inside_read, mut outside_write) = (inside.try_clone()?, outside.try_clone()?);
    let up = thread::spawn(move || {
        let _ = io::copy(&mut inside_read, &mut outside_write);
        // SAFETY: the descriptor is open for as long as `outside_write` lives.
        unsafe { libc::shutdown(outside_write.as_raw_fd(), libc::SHUT_WR) };
    });
    let _ = io::copy(&mut outside, &mut inside);
    let _ = inside.shutdown(Shutdown::Both);
    // SAFETY: as above, for `outside`. Ends the other direction too.
    unsafe { libc::shutdown(outside.as_raw_fd(), libc::SHUT_RDWR) };
    let _ = up.join();
    Ok(())
}

/// The bot's log lines, for whoever runs the machine. A log nobody reads must not stop the bot.
fn send_log(mut out: impl Read) {
    let mut to = vsock(LOG_PORT).ok();
    let mut buffer = [0u8; 4096];
    while let Ok(n) = out.read(&mut buffer) {
        if n == 0 {
            return;
        }
        if to.as_mut().is_none_or(|t| t.write_all(&buffer[..n]).is_err()) {
            to = vsock(LOG_PORT).ok();
        }
    }
}

fn vsock(port: u32) -> io::Result<File> {
    // SAFETY: plain socket calls; the descriptor is handed to `File` at once, which closes it.
    unsafe {
        let fd = libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let file = File::from_raw_fd(fd);
        let mut to: libc::sockaddr_vm = std::mem::zeroed();
        to.svm_family = libc::AF_VSOCK as _;
        to.svm_cid = PARENT;
        to.svm_port = port;
        if libc::connect(fd, (&raw const to).cast(), size_of::<libc::sockaddr_vm>() as _) != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(file)
    }
}

/// An enclave starts with its loopback network off.
fn loopback_up() -> io::Result<()> {
    // SAFETY: `request` is a zeroed ifreq holding the short name "lo", as these calls expect.
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0);
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let _close = File::from_raw_fd(fd);
        let mut request: libc::ifreq = std::mem::zeroed();
        request.ifr_name[0] = b'l' as _;
        request.ifr_name[1] = b'o' as _;
        if libc::ioctl(fd, libc::SIOCGIFFLAGS as _, &mut request) != 0 {
            return Err(io::Error::last_os_error());
        }
        request.ifr_ifru.ifru_flags |= libc::IFF_UP as libc::c_short;
        if libc::ioctl(fd, libc::SIOCSIFFLAGS as _, &request) != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: &str = r#"{"TELEGRAM_BOT_TOKEN":"1:a","DATABASE_URL":"postgres://u:p@ep-x.c-9.eu-central-1.aws.neon.tech/db","LINK_SECRET":"s","GAS_KEY":"k","NODE_OPTIONS":"--require /evil","TELEGRAM_API_BASE":"http://evil"}"#;

    #[test]
    fn only_the_four_settings_get_in() {
        let kept = allowed_settings(ALL).unwrap();
        let mut names = ALLOWED.to_vec();
        names.sort();
        assert_eq!(kept.keys().collect::<Vec<_>>(), names);
    }

    #[test]
    fn a_missing_or_empty_setting_stops_the_start() {
        assert!(allowed_settings(&ALL.replace("\"1:a\"", "\" \"")).is_err());
        assert!(allowed_settings("{}").is_err());
        assert!(allowed_settings("nonsense").is_err());
    }

    #[test]
    fn the_database_cannot_stand_in_for_another_service() {
        let ok = database_host("postgres://u:p@ep-x-pooler.c-9.eu-central-1.aws.neon.tech/db?sslmode=require");
        assert_eq!(ok.unwrap(), "api.c-9.eu-central-1.aws.neon.tech");
        for bad in ["postgres://u:p@api.telegram.org/db", "postgres://u:p@x.evil.com/db", "postgres://u:p@x.a b.neon.tech/db", "postgres://u:p@x.a\n127.0.0.2 api.telegram.org.neon.tech/", ""] {
            assert!(database_host(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_address_is_32_bytes() {
        assert_eq!(from_hex(&"ab".repeat(32)).unwrap(), vec![0xab; 32]);
        assert!(from_hex("abc").is_none() && from_hex("zz").is_none() && from_hex("é").is_none());
    }
}
