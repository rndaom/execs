use super::*;
use std::net::TcpStream;

const SIZE: u64 = ranges::MIN_SIZE + 3;

fn fetch(
    name: &str,
    size: u64,
    serve: impl FnOnce(TcpListener, CancelToken) + Send + 'static,
) -> Result<Vec<u8>, String> {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let token = CancelToken::default();
    let mut client = build(Duration::from_secs(2), Duration::from_secs(10)).cancelled_by(&token);
    client.fixture = Some(FixtureTransport {
        addresses: vec![address],
        addresses_by_host: HashMap::new(),
        proxy: None,
        no_proxy: Some("*".into()),
        ca_path: None,
    });
    let server = std::thread::spawn(move || serve(listener, token));
    let dir = temp_dir(name);
    let path = dir.join("file");
    let url = format!("http://filecache1.gamebanana.com:{}/test", address.port());
    let mut last = 0;
    let response = transfer_one_to(
        &client,
        &reqwest::Url::parse(&url).unwrap(),
        address,
        Instant::now() + client.total_timeout,
        size,
        BodySink::File(&path, Some(size)),
        Some(&mut ProgressReporter::new(&mut |event| {
            assert_eq!(event.total, Some(size));
            assert!((last..=size).contains(&event.downloaded));
            last = event.downloaded;
        })),
    );
    server.join().unwrap();
    let result = match response {
        Ok(response) if response.status.is_success() => {
            assert_eq!(last, size);
            Ok(std::fs::read(&path).unwrap())
        }
        other => {
            assert!(!path.exists());
            Err(match other {
                Ok(response) => response.status.to_string(),
                Err(error) => error.message,
            })
        }
    };
    std::fs::remove_dir_all(dir).unwrap();
    result
}

fn request(listener: &TcpListener) -> (TcpStream, String) {
    let mut stream = accept_within(listener, Duration::from_secs(4)).unwrap();
    let headers = read_connect(&mut stream);
    (stream, headers)
}

fn whole(mut stream: TcpStream, size: u64) {
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    stream.write_all(&vec![42; size as usize]).unwrap();
}

fn range(stream: &mut TcpStream, start: u64, end: u64, tag: &str) {
    write!(
        stream,
        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {start}-{}/{SIZE}\r\nETag: {tag}\r\nConnection: close\r\n\r\n",
        end - start, end - 1,
    ).unwrap();
}

// Withhold the first response until all three other requests have arrived.
fn together(listener: &TcpListener) -> Vec<(TcpStream, u64, u64)> {
    let mut parts = Vec::new();
    for i in 0..4 {
        let (mut stream, headers) = request(listener);
        let limits = headers
            .lines()
            .find_map(|l| l.strip_prefix("Range: bytes="))
            .unwrap();
        let (a, b) = limits.split_once('-').unwrap();
        let (start, end) = (a.parse::<u64>().unwrap(), b.parse::<u64>().unwrap() + 1);
        if i == 0 {
            assert_eq!((start, end), (0, SIZE / 4));
            assert!(!headers.contains("If-Range:"));
            range(&mut stream, start, end, "\"one\"");
            stream.write_all(&[0]).unwrap();
        } else {
            assert!(headers.contains("If-Range: \"one\"\r\n"));
        }
        parts.push((stream, start, end));
    }
    parts.sort_by_key(|(_, start, _)| *start);
    for (i, (_, start, end)) in parts.iter().enumerate() {
        let i = i as u64;
        assert_eq!((*start, *end), (SIZE * i / 4, SIZE * (i + 1) / 4));
    }
    parts
}

#[test]
fn uneven_ranges_finish_out_of_order_as_one_file() {
    let bytes = fetch("parallel", SIZE, |listener, _| {
        for (i, (mut stream, start, end)) in together(&listener).into_iter().enumerate().rev() {
            if start != 0 {
                range(&mut stream, start, end, "\"one\"");
            }
            let sent = u64::from(start == 0);
            stream
                .write_all(&vec![i as u8; (end - start - sent) as usize])
                .unwrap();
        }
    })
    .unwrap();
    assert_eq!(bytes.len(), SIZE as usize);
    for i in 0..4 {
        let chunk = &bytes[(SIZE * i / 4) as usize..(SIZE * (i + 1) / 4) as usize];
        assert!(chunk.iter().all(|&n| n == i as u8));
    }
}

#[test]
fn a_dropped_part_resumes_only_the_missing_bytes_with_the_same_tag() {
    let bytes = fetch("resume", SIZE, |listener, _| {
        for (mut stream, start, end) in together(&listener) {
            // The first range sent one byte and then disconnected.
            if start == 0 {
                continue;
            }
            range(&mut stream, start, end, "\"one\"");
            stream.write_all(&vec![42; (end - start) as usize]).unwrap();
        }
        let (mut retry, headers) = request(&listener);
        assert!(headers.contains(&format!("Range: bytes=1-{}\r\n", SIZE / 4 - 1)));
        assert!(headers.contains("If-Range: \"one\"\r\n"));
        range(&mut retry, 1, SIZE / 4, "\"one\"");
        retry.write_all(&vec![42; (SIZE / 4 - 1) as usize]).unwrap();
    })
    .unwrap();
    assert_eq!(bytes.len(), SIZE as usize);
    assert_eq!(bytes[0], 0);
    assert!(bytes[1..].iter().all(|&n| n == 42));
}

#[test]
fn a_second_disconnect_drops_the_partial_file() {
    let error = fetch("dropped-twice", SIZE, |listener, _| {
        let mut parts = together(&listener);
        let (mut last, start, end) = parts.pop().unwrap();
        range(&mut last, start, end, "\"one\"");
        last.write_all(&[42]).unwrap();
        drop(last);
        let (mut retry, headers) = request(&listener);
        assert!(headers.contains(&format!("Range: bytes={}-{}\r\n", start + 1, end - 1)));
        assert!(headers.contains("If-Range: \"one\"\r\n"));
        range(&mut retry, start + 1, end, "\"one\"");
        retry.write_all(&[42]).unwrap();
        drop(retry);
        assert!(accept_within(&listener, Duration::from_millis(300)).is_none());
    })
    .unwrap_err();
    assert!(!error.is_empty());
}

#[test]
fn small_files_and_servers_ignoring_range_use_one_request() {
    for size in [1234, SIZE] {
        let bytes = fetch("whole", size, move |listener, _| {
            let (stream, headers) = request(&listener);
            assert_eq!(headers.contains("Range:"), size == SIZE);
            whole(stream, size);
        })
        .unwrap();
        assert_eq!(bytes, vec![42; size as usize]);
    }
}

#[test]
fn a_changed_file_is_fetched_afresh_without_mixing_versions() {
    let bytes = fetch("changed", SIZE, |listener, _| {
        let mut parts = together(&listener);
        let (mut stream, start, end) = parts.pop().unwrap();
        range(&mut stream, start, end, "\"two\"");
        stream.write_all(&[99]).unwrap();
        let (stream, headers) = request(&listener);
        assert!(!headers.contains("Range:"));
        whole(stream, SIZE);
    })
    .unwrap();
    assert_eq!(bytes, vec![42; SIZE as usize]);
}

#[test]
fn a_weak_tag_never_starts_other_ranges() {
    let bytes = fetch("weak", SIZE, |listener, _| {
        let (mut stream, _) = request(&listener);
        range(&mut stream, 0, SIZE / 4, "W/\"one\"");
        stream.write_all(&[99]).unwrap();
        let (stream, headers) = request(&listener);
        assert!(!headers.contains("Range:"));
        whole(stream, SIZE);
    })
    .unwrap();
    assert_eq!(bytes, vec![42; SIZE as usize]);
}

#[test]
fn cancellation_stops_every_connection_and_removes_partial_data() {
    let error = fetch("cancel-ranges", SIZE, |listener, token| {
        let parts = together(&listener);
        assert!(token.cancel());
        for (mut stream, _, _) in parts {
            match stream.read(&mut [0u8]) {
                Err(err) if err.kind() == std::io::ErrorKind::ConnectionReset => {}
                other => assert_eq!(other.unwrap(), 0),
            }
        }
    })
    .unwrap_err();
    assert_eq!(error, CANCELLED);
}

#[test]
fn wrong_offsets_and_partial_fallbacks_cannot_pass_as_the_file() {
    let error = fetch("wrong-range", SIZE, |listener, _| {
        let (mut stream, _) = request(&listener);
        range(&mut stream, 1, SIZE / 4 + 1, "\"one\"");
        stream.write_all(&[99]).unwrap();
        let (mut retry, headers) = request(&listener);
        assert!(!headers.contains("Range:"));
        range(&mut retry, 0, SIZE, "\"one\"");
        retry.write_all(&vec![42; SIZE as usize]).unwrap();
    })
    .unwrap_err();
    assert!(error.contains("does not match"));
}

#[test]
fn a_short_response_is_removed_even_when_the_server_ignores_range() {
    let error = fetch("short", SIZE, |listener, _| {
        let (mut stream, _) = request(&listener);
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {SIZE}\r\n\r\nshort"
        )
        .unwrap();
    })
    .unwrap_err();
    assert!(!error.is_empty());
}

#[test]
fn a_rate_limit_is_returned_without_a_retry() {
    let error = fetch("rate-limit", SIZE, |listener, _| {
        let (mut stream, _) = request(&listener);
        stream
            .write_all(b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 3\r\n\r\nerr")
            .unwrap();
    })
    .unwrap_err();
    assert!(error.starts_with("429"));
}
