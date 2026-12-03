use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, ToSocketAddrs};
use std::thread;
use std::time::Duration;

use crate::protocol::PetRuntimeSnapshot;

const SSE_RECONNECT_DELAY: Duration = Duration::from_millis(2500);
const SSE_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const SSE_READ_TIMEOUT: Duration = Duration::from_secs(45);
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_HEADER_LINES: usize = 128;

#[derive(Debug)]
pub enum DaemonEvent {
    Snapshot(Box<PetRuntimeSnapshot>),
    Shutdown,
    ConnectionChanged(bool),
}

struct HttpResponseHead {
    status_code: u16,
    content_length: Option<usize>,
    is_chunked: bool,
}

/// Streaming decoder for HTTP/1.1 `Transfer-Encoding: chunked` bodies.
struct ChunkedReader<R: BufRead> {
    inner: R,
    remaining: usize,
    finished: bool,
}

impl<R: BufRead> ChunkedReader<R> {
    fn new(inner: R) -> Self {
        Self { inner, remaining: 0, finished: false }
    }

    fn read_next_chunk_size(&mut self) -> io::Result<usize> {
        let mut line = String::new();
        if self.inner.read_line(&mut line)? == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "EOF reading chunk size"));
        }
        let hex = line.trim().split(';').next().unwrap_or("");
        usize::from_str_radix(hex, 16)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("Bad chunk '{hex}': {e}")))
    }

    fn drain_trailers(&mut self) -> io::Result<()> {
        let mut line = String::new();
        loop {
            line.clear();
            let n = self.inner.read_line(&mut line)?;
            if n == 0 || line == "\r\n" || line == "\n" {
                return Ok(());
            }
        }
    }
}

impl<R: BufRead> Read for ChunkedReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.finished || buf.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            let size = self.read_next_chunk_size()?;
            if size == 0 {
                self.finished = true;
                self.drain_trailers()?;
                return Ok(0);
            }
            self.remaining = size;
        }
        let to_read = buf.len().min(self.remaining);
        let n = self.inner.read(&mut buf[..to_read])?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "EOF inside chunk body"));
        }
        self.remaining -= n;
        if self.remaining == 0 {
            let mut crlf = String::new();
            self.inner.read_line(&mut crlf)?;
        }
        Ok(n)
    }
}

fn connect_stream(addr: SocketAddr, connect_t: Duration, read_t: Duration) -> Result<TcpStream, String> {
    let stream = TcpStream::connect_timeout(&addr, connect_t)
        .map_err(|e| format!("Connect {addr} failed: {e}"))?;
    stream.set_read_timeout(Some(read_t)).map_err(|e| format!("Set read timeout failed: {e}"))?;
    stream.set_write_timeout(Some(connect_t)).map_err(|e| format!("Set write timeout failed: {e}"))?;
    Ok(stream)
}

fn loopback_addr(port: u16) -> SocketAddr {
    SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)
}

fn read_response_head<R: BufRead>(reader: &mut R) -> Result<HttpResponseHead, String> {
    let mut status_line = String::new();
    if reader.read_line(&mut status_line).map_err(|e| format!("Read status failed: {e}"))? == 0 {
        return Err("Empty HTTP response".to_string());
    }
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("Malformed HTTP status: {}", status_line.trim()))?;

    let mut content_length = None;
    let mut is_chunked = false;
    for _ in 0..MAX_HEADER_LINES {
        let mut line = String::new();
        let n = reader.read_line(&mut line).map_err(|e| format!("Read header failed: {e}"))?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            let val = value.trim().to_ascii_lowercase();
            if key == "content-length" {
                content_length = val.parse::<usize>().ok();
            } else if key == "transfer-encoding" && val.contains("chunked") {
                is_chunked = true;
            }
        }
    }
    Ok(HttpResponseHead { status_code, content_length, is_chunked })
}

fn read_body<R: BufRead>(mut reader: R, head: &HttpResponseHead) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    if head.is_chunked {
        ChunkedReader::new(reader)
            .read_to_end(&mut body)
            .map_err(|e| format!("Read chunked body failed: {e}"))?;
    } else if let Some(len) = head.content_length {
        body.resize(len, 0);
        reader.read_exact(&mut body).map_err(|e| format!("Read Content-Length body failed: {e}"))?;
    } else {
        reader.read_to_end(&mut body).map_err(|e| format!("Read HTTP body failed: {e}"))?;
    }
    Ok(body)
}

fn parse_http_url(url: &str) -> Result<(String, String), String> {
    let rest = url
        .strip_prefix("http://")
        .ok_or_else(|| format!("Unsupported URL scheme (expected http://): {url}"))?;
    let (authority, path) = rest.find('/').map_or((rest, "/"), |i| (&rest[..i], &rest[i..]));
    if authority.is_empty() {
        return Err(format!("Missing host in URL: {url}"));
    }
    let host_port = if authority.contains(':') { authority.to_string() } else { format!("{authority}:80") };
    Ok((host_port, path.to_string()))
}

/// Fetches raw bytes from a local HTTP URL with a 5-second timeout.
pub fn fetch_bytes(url: &str) -> Result<Vec<u8>, String> {
    let (host_port, path) = parse_http_url(url)?;
    let addrs: Vec<SocketAddr> = host_port
        .to_socket_addrs()
        .map_err(|e| format!("Resolve '{host_port}' failed: {e}"))?
        .collect();
    let addr = addrs
        .iter()
        .copied()
        .find(SocketAddr::is_ipv4)
        .or_else(|| addrs.first().copied())
        .ok_or_else(|| format!("No socket address for '{host_port}'"))?;

    let mut stream = connect_stream(addr, FETCH_TIMEOUT, FETCH_TIMEOUT)?;
    let req = format!("GET {path} HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).map_err(|e| format!("Write GET failed: {e}"))?;

    let mut reader = BufReader::new(stream);
    let head = read_response_head(&mut reader)?;
    if !(200..300).contains(&head.status_code) {
        return Err(format!("HTTP {} for {url}", head.status_code));
    }
    read_body(reader, &head)
}

/// Sends a JSON control command to `POST /api/control` with a 2-second timeout.
pub fn post_control(port: u16, payload: serde_json::Value) -> Result<(), String> {
    let body = serde_json::to_vec(&payload).map_err(|e| format!("Serialize payload failed: {e}"))?;
    let mut stream = connect_stream(loopback_addr(port), CONTROL_TIMEOUT, CONTROL_TIMEOUT)?;
    let req_head = format!(
        "POST /api/control HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(req_head.as_bytes())
        .and_then(|_| stream.write_all(&body))
        .map_err(|e| format!("Write POST /api/control failed: {e}"))?;

    let mut reader = BufReader::new(stream);
    let head = read_response_head(&mut reader)?;
    if !(200..300).contains(&head.status_code) {
        let resp_body = read_body(reader, &head).unwrap_or_default();
        return Err(format!("POST /api/control HTTP {}: {}", head.status_code, String::from_utf8_lossy(&resp_body)));
    }
    Ok(())
}

/// Spawns a background thread subscribed to `GET /api/events` (SSE) with auto-reconnect.
pub fn spawn_sse_thread(port: u16, on_event: impl Fn(DaemonEvent) + Send + 'static) {
    thread::Builder::new()
        .name("daemon-sse".to_string())
        .spawn(move || {
            let mut connected = false;
            loop {
                match run_sse_session(port, &on_event, &mut connected) {
                    Ok(true) => break,
                    Ok(false) => {}
                    Err(err) => eprintln!("[DaemonClient] SSE session error: {err}"),
                }
                if connected {
                    connected = false;
                    on_event(DaemonEvent::ConnectionChanged(false));
                }
                thread::sleep(SSE_RECONNECT_DELAY);
            }
        })
        .expect("Failed to spawn daemon SSE thread");
}

fn run_sse_session(port: u16, on_event: &impl Fn(DaemonEvent), connected: &mut bool) -> Result<bool, String> {
    let mut stream = connect_stream(loopback_addr(port), SSE_CONNECT_TIMEOUT, SSE_READ_TIMEOUT)?;
    let req = format!(
        "GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: text/event-stream\r\nCache-Control: no-cache\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).map_err(|e| format!("Write SSE request failed: {e}"))?;

    let mut reader = BufReader::new(stream);
    let head = read_response_head(&mut reader)?;
    if head.status_code != 200 {
        return Err(format!("SSE endpoint returned HTTP {}", head.status_code));
    }
    if !*connected {
        *connected = true;
        on_event(DaemonEvent::ConnectionChanged(true));
    }
    if head.is_chunked {
        consume_sse_lines(&mut BufReader::new(ChunkedReader::new(reader)), on_event)
    } else {
        consume_sse_lines(&mut reader, on_event)
    }
}

fn consume_sse_lines<R: BufRead>(reader: &mut R, on_event: &impl Fn(DaemonEvent)) -> Result<bool, String> {
    let (mut event_name, mut data_lines, mut line) = (String::new(), Vec::new(), String::new());
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| format!("SSE read failed: {e}"))? == 0 {
            return Ok(false);
        }
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            if dispatch_sse_frame(&event_name, &data_lines, on_event) {
                return Ok(true);
            }
            event_name.clear();
            data_lines.clear();
        } else if let Some(rest) = trimmed.strip_prefix("event:") {
            event_name = rest.trim().to_string();
        } else if let Some(rest) = trimmed.strip_prefix("data:") {
            data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
        }
    }
}

fn dispatch_sse_frame(event_name: &str, data_lines: &[String], on_event: &impl Fn(DaemonEvent)) -> bool {
    if event_name == "shutdown" {
        on_event(DaemonEvent::Shutdown);
        return true;
    }
    if data_lines.is_empty() {
        return false;
    }
    match serde_json::from_str::<PetRuntimeSnapshot>(&data_lines.join("\n")) {
        Ok(snapshot) => on_event(DaemonEvent::Snapshot(Box::new(snapshot))),
        Err(err) => eprintln!("[DaemonClient] Failed to parse SSE snapshot: {err}"),
    }
    false
}
