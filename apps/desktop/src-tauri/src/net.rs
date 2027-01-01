//! The app's one HTTP layer. Core stays network-free; everything that leaves
//! this process goes through here.
//!
//! One module, one timeout policy, one cap. Building a client, GETting,
//! checking the status, buffering the body, computing a cache path, verifying
//! and writing the cache all live here; re-implemented per fetch module, that
//! is how an API call ends up with no timeout and a download with no size
//! ceiling.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

#[cfg(test)]
use curl::easy::SslOpt;
use curl::easy::{Easy, List};

mod ranges;

/// Honest product identification. Some hosts (comfig.app's sound CDN) hand a
/// bot challenge to empty or bare-library user agents; a product token with
/// a contact URL is what they ask of well-behaved clients.
const USER_AGENT: &str = concat!(
    "execs/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/rndaom/execs)"
);

/// Bulk downloads, from HUD zips to multi-gigabyte mod archives. A slow link
/// may take hours, so a download under `STALL_BYTES_PER_SECOND` for
/// `STALL_TIMEOUT` is what fails; the total only stops an endless trickle.
const DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(6 * 60 * 60);
const STALL_BYTES_PER_SECOND: u32 = 1024;
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// JSON APIs and small text documents. The HUD catalog fans ~200 of these out
/// across 12 workers, so a slow one must give up quickly.
const API_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const API_TIMEOUT: Duration = Duration::from_secs(20);
/// Connect limit while another vetted address is left to try, so one that
/// silently drops traffic (often broken IPv6) does not use up the request.
const FALLBACK_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// DNS is checked before a socket is opened so a host supplied by an API or
/// redirect cannot point the desktop client at loopback or the local network.
/// Remembering the result keeps the HUD catalog's hundreds of requests from
/// doing hundreds of duplicate resolver calls.
const DNS_CHECK_TTL: Duration = Duration::from_secs(5 * 60);
const DNS_CHECK_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REDIRECTS: usize = 10;

const CHUNK: usize = 64 * 1024;
/// Larger libcurl receive buffer cuts TLS/write callback overhead on multi-hundred-MB downloads.
const DOWNLOAD_BUFFER_SIZE: usize = 256 * 1024;
/// Throttle download progress callbacks so high-throughput transfers do not flood UI IPC.
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

pub const MIB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

pub const CANCELLED: &str = "The download was cancelled.";

/// Stops a transfer from another thread. Cancelling and finishing are one
/// decision: whichever comes first holds, so a finished download can never
/// also count as cancelled.
#[derive(Clone, Debug, Default)]
pub struct CancelToken(Arc<AtomicU8>);

impl CancelToken {
    const OPEN: u8 = 0;
    const CANCELLED: u8 = 1;
    const FINISHED: u8 = 2;

    fn settle(&self, outcome: u8) -> bool {
        match self
            .0
            .compare_exchange(Self::OPEN, outcome, Ordering::AcqRel, Ordering::Acquire)
        {
            Ok(_) => true,
            Err(current) => current == outcome,
        }
    }

    /// False when the download had already finished.
    pub fn cancel(&self) -> bool {
        self.settle(Self::CANCELLED)
    }

    /// False when the download had already been cancelled.
    pub fn finish(&self) -> bool {
        self.settle(Self::FINISHED)
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire) == Self::CANCELLED
    }
}

struct ProgressReporter<'a> {
    callback: &'a mut dyn FnMut(DownloadProgress),
    last_emit: Option<Instant>,
    last_bytes: u64,
}

impl<'a> ProgressReporter<'a> {
    fn new(callback: &'a mut dyn FnMut(DownloadProgress)) -> Self {
        Self {
            callback,
            last_emit: None,
            last_bytes: 0,
        }
    }

    fn report(&mut self, downloaded: u64, total: Option<u64>, force: bool) {
        self.report_at(Instant::now(), downloaded, total, force);
    }

    fn report_at(&mut self, now: Instant, downloaded: u64, total: Option<u64>, force: bool) {
        if !force
            && self.last_emit.is_some()
            && downloaded <= self.last_bytes
            && total.is_none_or(|t| downloaded < t)
        {
            return;
        }
        let finished = total.is_some_and(|t| downloaded >= t);
        let elapsed = self
            .last_emit
            .is_none_or(|last| now.duration_since(last) >= PROGRESS_EMIT_INTERVAL);
        if force || finished || elapsed {
            self.last_emit = Some(now);
            self.last_bytes = downloaded;
            (self.callback)(DownloadProgress { downloaded, total });
        }
    }
}

/// Ceiling on a text or JSON document. The largest one the app reads is
/// GitHub's recursive hud-db tree (a few hundred KB); a listing page or an
/// API answer that runs past this is not what we asked for.
const API_MAX_BYTES: u64 = 8 * MIB;

/// The most a `Content-Length` claim is allowed to reserve up front. The
/// header is unauthenticated input: a server saying "512 MiB" must not have
/// the app allocate that before a byte arrives.
const RESERVE_MAX: usize = 16 * MIB as usize;

/// What a pinned download must be before we trust it — checked on a cache hit
/// *and* after a fresh download, so a corrupted or tampered cache file is
/// re-fetched instead of served.
#[derive(Debug, Clone, Copy)]
pub enum Verify<'a> {
    Sha256(&'a str),
    /// A file type check for sources that publish no digest (comfig.app hits).
    Magic(&'a [u8]),
}

impl Verify<'_> {
    pub fn accepts(&self, bytes: &[u8]) -> bool {
        match self {
            Self::Sha256(expected) => execs_core::hash::sha256_hex(bytes) == *expected,
            Self::Magic(magic) => bytes.starts_with(magic),
        }
    }
}

/// Every remote source the backend is willing to contact. Keeping this list
/// here makes host validation and redirect policy one decision rather than a
/// different string check in each fetcher.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteSource {
    GitHubApi,
    GitHubRaw,
    GitHubRelease,
    GitHubCodeload,
    Dropbox,
    TeamFortressTv,
    GameBananaApi,
    GameBananaDownload,
    ComfigApp,
    /// comfig.app's hosted hit and kill sound WAVs.
    ComfigHits,
    Tf2Huds,
    /// The signed-in player's own public TF2 inventory descriptions.
    SteamInventory,
    /// Valve's rendered item images named by those descriptions.
    SteamItemImage,
}

impl RemoteSource {
    /// The site's name as players know it, for error messages.
    fn site_name(self) -> &'static str {
        match self {
            Self::GitHubApi | Self::GitHubRaw | Self::GitHubRelease | Self::GitHubCodeload => {
                "GitHub"
            }
            Self::Dropbox => "Dropbox",
            Self::TeamFortressTv => "teamfortress.tv",
            Self::GameBananaApi | Self::GameBananaDownload => "GameBanana",
            Self::ComfigApp | Self::ComfigHits => "comfig.app",
            Self::Tf2Huds => "tf2huds.dev",
            Self::SteamInventory | Self::SteamItemImage => "Steam",
        }
    }

    fn is_github(self) -> bool {
        matches!(
            self,
            Self::GitHubApi | Self::GitHubRaw | Self::GitHubRelease | Self::GitHubCodeload
        )
    }

    fn initial_hosts(self) -> &'static [&'static str] {
        match self {
            Self::GitHubApi => &["api.github.com"],
            Self::GitHubRaw => &["raw.githubusercontent.com"],
            Self::GitHubRelease => &["github.com"],
            Self::GitHubCodeload => &["codeload.github.com"],
            Self::Dropbox => &[
                "dropbox.com",
                "www.dropbox.com",
                "dl.dropboxusercontent.com",
            ],
            Self::TeamFortressTv => &["teamfortress.tv", "www.teamfortress.tv"],
            Self::GameBananaApi => &["gamebanana.com", "www.gamebanana.com"],
            Self::GameBananaDownload => &[
                "gamebanana.com",
                "www.gamebanana.com",
                "files.gamebanana.com",
            ],
            Self::ComfigApp => &["comfig.app", "www.comfig.app"],
            Self::ComfigHits => &["hits.comfig.app"],
            Self::Tf2Huds => &["tf2huds.dev", "www.tf2huds.dev"],
            Self::SteamInventory => &["steamcommunity.com"],
            Self::SteamItemImage => &["community.akamai.steamstatic.com"],
        }
    }

    fn redirect_hosts(self) -> &'static [&'static str] {
        match self {
            Self::GitHubRelease => &[
                "github.com",
                "release-assets.githubusercontent.com",
                "objects.githubusercontent.com",
                "github-releases.githubusercontent.com",
            ],
            Self::Dropbox => &[
                "dropbox.com",
                "www.dropbox.com",
                "dl.dropboxusercontent.com",
            ],
            Self::GameBananaDownload => &[
                "gamebanana.com",
                "www.gamebanana.com",
                "files.gamebanana.com",
            ],
            _ => self.initial_hosts(),
        }
    }

    fn initial_path_is_valid(self, url: &reqwest::Url) -> bool {
        let path = url.path();
        match self {
            Self::GitHubApi => path.starts_with("/repos/"),
            Self::GitHubRaw => path.split('/').filter(|part| !part.is_empty()).count() >= 3,
            Self::GitHubRelease => path.contains("/releases/download/"),
            Self::GitHubCodeload => path.contains("/legacy.zip/"),
            Self::Dropbox => !path.trim_matches('/').is_empty(),
            Self::TeamFortressTv => path
                .trim_start_matches('/')
                .split('/')
                .next()
                .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())),
            Self::GameBananaApi => path.starts_with("/apiv11/"),
            Self::GameBananaDownload => {
                let host = url.host_str().unwrap_or_default();
                host == "files.gamebanana.com" || path.starts_with("/dl/")
            }
            Self::ComfigApp => path.starts_with("/huds"),
            Self::ComfigHits => path.ends_with(".wav"),
            Self::Tf2Huds => path == "/" || path.starts_with("/huds/") || path.starts_with("/hud/"),
            Self::SteamInventory => {
                let parts: Vec<_> = path.split('/').collect();
                parts.len() == 5
                    && parts[0].is_empty()
                    && parts[1] == "inventory"
                    && parts[2].len() == 17
                    && parts[2].bytes().all(|b| b.is_ascii_digit())
                    && parts[3] == "440"
                    && parts[4] == "2"
            }
            Self::SteamItemImage => path.starts_with("/economy/image/"),
        }
    }
}

fn source_for_url(url: &reqwest::Url) -> Option<RemoteSource> {
    let host = url.host_str()?;
    Some(match host {
        "api.github.com" => RemoteSource::GitHubApi,
        "raw.githubusercontent.com" => RemoteSource::GitHubRaw,
        "github.com" => RemoteSource::GitHubRelease,
        "codeload.github.com" => RemoteSource::GitHubCodeload,
        "dropbox.com" | "www.dropbox.com" | "dl.dropboxusercontent.com" => RemoteSource::Dropbox,
        "teamfortress.tv" | "www.teamfortress.tv" => RemoteSource::TeamFortressTv,
        "gamebanana.com" | "www.gamebanana.com" => {
            if url.path().starts_with("/apiv11/") {
                RemoteSource::GameBananaApi
            } else {
                RemoteSource::GameBananaDownload
            }
        }
        "files.gamebanana.com" => RemoteSource::GameBananaDownload,
        "comfig.app" | "www.comfig.app" => RemoteSource::ComfigApp,
        "hits.comfig.app" => RemoteSource::ComfigHits,
        "tf2huds.dev" | "www.tf2huds.dev" => RemoteSource::Tf2Huds,
        "steamcommunity.com" => RemoteSource::SteamInventory,
        "community.akamai.steamstatic.com" => RemoteSource::SteamItemImage,
        _ => return None,
    })
}

fn host_matches(url: &reqwest::Url, allowed: &[&str]) -> bool {
    url.host_str().is_some_and(|host| allowed.contains(&host))
}

fn is_dropbox_shard_host(host: &str) -> bool {
    host.strip_suffix(".dl.dropboxusercontent.com")
        .is_some_and(|label| {
            !label.is_empty()
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

fn is_gamebanana_shard_host(host: &str) -> bool {
    host.strip_suffix(".gamebanana.com")
        .and_then(|label| label.strip_prefix("filecache"))
        .is_some_and(|number| {
            !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
        })
}

fn validate_url_shape(
    url: &reqwest::Url,
    source: RemoteSource,
    redirect: bool,
) -> Result<(), String> {
    if url.scheme() != "https" {
        return Err("The download was refused because it is not HTTPS.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The download URL must not contain credentials.".into());
    }
    if url.port().is_some_and(|port| port != 443) {
        return Err("The download URL uses an unexpected port.".into());
    }
    let allowed = if redirect {
        source.redirect_hosts()
    } else {
        source.initial_hosts()
    };
    // Dropbox's dl=1 links and GameBanana's /dl/ links redirect to ephemeral
    // download shards. Trust only the exact shard shapes each service uses,
    // and only on redirects, never arbitrary subdomains or initial URLs.
    let dropbox_shard = redirect
        && source == RemoteSource::Dropbox
        && url.host_str().is_some_and(is_dropbox_shard_host);
    let gamebanana_shard = redirect
        && source == RemoteSource::GameBananaDownload
        && url.host_str().is_some_and(is_gamebanana_shard_host);
    if !host_matches(url, allowed) && !dropbox_shard && !gamebanana_shard {
        return Err("The download redirected to an untrusted host.".into());
    }
    if !redirect && !source.initial_path_is_valid(url) {
        return Err("The download URL has an unexpected path.".into());
    }
    Ok(())
}

/// Parse and validate an API-supplied URL for the source that published it.
/// DNS is checked immediately before the actual request, not in this pure
/// helper, so callers and unit tests can validate records without networking.
pub fn validate_url_for(url: &str, source: RemoteSource) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url.trim())
        .map_err(|_| "The download URL is not valid.".to_string())?;
    validate_url_shape(&parsed, source, false)?;
    Ok(parsed)
}

fn ipv6_has_prefix(ip: Ipv6Addr, prefix: Ipv6Addr, bits: u32) -> bool {
    ip.to_bits() >> (128 - bits) == prefix.to_bits() >> (128 - bits)
}

fn ip_is_private_or_special(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, d] = ip.octets();
            a == 0
                || a == 10
                || a == 127
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                // IANA lists only .9 and .10 as globally reachable in this /24.
                // https://www.iana.org/assignments/iana-ipv4-special-registry
                || (a == 192 && b == 0 && c == 0 && d != 9 && d != 10)
                || (a == 192 && b == 168)
                || (a == 192 && b == 0 && c == 2)
                || (a == 192 && b == 88 && c == 99 && d == 2)
                || (a == 198 && (b == 18 || b == 19))
                || (a == 198 && b == 51 && c == 100)
                || (a == 203 && b == 0 && c == 113)
                || a >= 224
        }
        IpAddr::V6(ip) => {
            // The NAT64 well-known prefix is globally reachable, but RFC 6052
            // forbids embedding non-global IPv4 addresses in it. Keep public
            // DNS64 destinations usable without trusting a translator to
            // enforce that rule for us.
            // https://www.iana.org/assignments/iana-ipv6-special-registry
            // https://www.rfc-editor.org/rfc/rfc6052.html#section-3.1
            if ipv6_has_prefix(ip, Ipv6Addr::new(0x64, 0xff9b, 0, 0, 0, 0, 0, 0), 96) {
                let octets = ip.octets();
                let embedded = Ipv4Addr::new(octets[12], octets[13], octets[14], octets[15]);
                return ip_is_private_or_special(IpAddr::V4(embedded));
            }

            // IANA currently allocates global IPv6 unicast from 2000::/3.
            // The other ranges are reserved, local, multicast, or transition
            // space (including deprecated IPv4-compatible and site-local
            // addresses and IPv4-mapped addresses). A local route to one of
            // those ranges must not turn a download into a local request.
            // https://www.iana.org/assignments/ipv6-address-space
            if !ipv6_has_prefix(ip, Ipv6Addr::new(0x2000, 0, 0, 0, 0, 0, 0, 0), 3) {
                return true;
            }

            // 2001::/23 is reserved for IETF protocol assignments except
            // these explicitly globally reachable anycast and protocol
            // prefixes. In particular, Teredo and benchmarking stay blocked.
            // The 6to4 prefix can encapsulate traffic toward an embedded
            // private IPv4 address, so reject the whole transition range.
            // 3ffe::/16 was returned to IANA; 3fff::/20 is documentation.
            // https://www.iana.org/assignments/iana-ipv6-special-registry
            // https://www.iana.org/assignments/ipv6-unicast-address-assignments
            // https://www.rfc-editor.org/rfc/rfc3964.html
            let ietf_protocol_assignment =
                ipv6_has_prefix(ip, Ipv6Addr::new(0x2001, 0, 0, 0, 0, 0, 0, 0), 23);
            let globally_reachable_ietf_assignment = [
                (Ipv6Addr::new(0x2001, 1, 0, 0, 0, 0, 0, 1), 128),
                (Ipv6Addr::new(0x2001, 1, 0, 0, 0, 0, 0, 2), 128),
                (Ipv6Addr::new(0x2001, 1, 0, 0, 0, 0, 0, 3), 128),
                (Ipv6Addr::new(0x2001, 3, 0, 0, 0, 0, 0, 0), 32),
                (Ipv6Addr::new(0x2001, 4, 0x112, 0, 0, 0, 0, 0), 48),
                (Ipv6Addr::new(0x2001, 0x20, 0, 0, 0, 0, 0, 0), 28),
                (Ipv6Addr::new(0x2001, 0x30, 0, 0, 0, 0, 0, 0), 28),
            ]
            .iter()
            .any(|(prefix, bits)| ipv6_has_prefix(ip, *prefix, *bits));
            (ietf_protocol_assignment && !globally_reachable_ietf_assignment)
                || ipv6_has_prefix(ip, Ipv6Addr::new(0x2001, 0x0db8, 0, 0, 0, 0, 0, 0), 32)
                || ipv6_has_prefix(ip, Ipv6Addr::new(0x2002, 0, 0, 0, 0, 0, 0, 0), 16)
                || ipv6_has_prefix(ip, Ipv6Addr::new(0x3ffe, 0, 0, 0, 0, 0, 0, 0), 16)
                || ipv6_has_prefix(ip, Ipv6Addr::new(0x3fff, 0, 0, 0, 0, 0, 0, 0), 20)
        }
    }
}

/// VPNs and proxies in fake-IP mode answer every DNS lookup from this range.
fn ip_is_fake_dns_answer(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V4(ip) if matches!(ip.octets(), [198, 18 | 19, _, _]))
}

fn public_socket_addrs(addresses: Vec<SocketAddr>) -> Result<Vec<SocketAddr>, std::io::Error> {
    if addresses
        .iter()
        .any(|address| ip_is_fake_dns_answer(address.ip()))
    {
        return Err(std::io::Error::other(
            "Your VPN or proxy answers DNS with fake addresses. Turn off its fake-IP mode, then try again.",
        ));
    }
    if addresses.is_empty()
        || addresses
            .iter()
            .any(|address| ip_is_private_or_special(address.ip()))
    {
        return Err(std::io::Error::other(
            "The download host resolves to a private or reserved address.",
        ));
    }
    Ok(addresses)
}

/// Alternate IPv4 and IPv6, starting with the resolver's first choice, so a
/// broken family costs one attempt.
fn alternate_families(addresses: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let first_is_v6 = addresses.first().is_some_and(SocketAddr::is_ipv6);
    let (first, second): (Vec<_>, Vec<_>) = addresses
        .into_iter()
        .partition(|address| address.is_ipv6() == first_is_v6);
    let mut second = second.into_iter();
    let mut ordered = Vec::new();
    for address in first {
        ordered.push(address);
        ordered.extend(second.next());
    }
    ordered.extend(second);
    ordered
}

/// Start later requests to this host with the address that just answered.
fn prefer_cached_address(url: &reqwest::Url, address: SocketAddr) {
    let (Some(host), Some(port)) = (url.host_str(), url.port_or_known_default()) else {
        return;
    };
    if let Ok(mut cache) = dns_cache().lock() {
        if let Some((_, addresses)) = cache.get_mut(&(host.to_string(), port)) {
            if let Some(index) = addresses.iter().position(|known| *known == address) {
                addresses[..=index].rotate_right(1);
            }
        }
    }
}

type DnsKey = (String, u16);
type DnsLookupRegistry = HashMap<DnsKey, Weak<DnsLookup>>;
type DnsAddressCache = HashMap<DnsKey, (Instant, Vec<SocketAddr>)>;

fn dns_cache() -> &'static Mutex<DnsAddressCache> {
    static CACHE: OnceLock<Mutex<DnsAddressCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

struct DnsLookup {
    result: Mutex<Option<Result<Vec<SocketAddr>, String>>>,
    ready: Condvar,
}

fn dns_lookups() -> &'static Mutex<DnsLookupRegistry> {
    static LOOKUPS: OnceLock<Mutex<DnsLookupRegistry>> = OnceLock::new();
    LOOKUPS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn validated_destination_addrs(url: &reqwest::Url) -> Result<Vec<SocketAddr>, String> {
    let host = url
        .host_str()
        .ok_or_else(|| "The download URL has no host.".to_string())?;
    let port = url.port_or_known_default().unwrap_or(443);
    let key = (host.to_string(), port);
    if let Some((_, addresses)) = dns_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(&key).cloned())
        .filter(|(checked, _)| checked.elapsed() < DNS_CHECK_TTL)
    {
        return Ok(addresses);
    }

    let (lookup, start) = {
        let mut lookups = dns_lookups()
            .lock()
            .map_err(|_| "The DNS lookup registry was poisoned.".to_string())?;
        lookups.retain(|_, lookup| lookup.strong_count() > 0);
        if let Some(lookup) = lookups.get(&key).and_then(Weak::upgrade) {
            (lookup, false)
        } else {
            let lookup = Arc::new(DnsLookup {
                result: Mutex::new(None),
                ready: Condvar::new(),
            });
            lookups.insert(key.clone(), Arc::downgrade(&lookup));
            (lookup, true)
        }
    };
    if start {
        let lookup = Arc::clone(&lookup);
        let lookup_key = key.clone();
        std::thread::spawn(move || {
            let result = (lookup_key.0.as_str(), lookup_key.1)
                .to_socket_addrs()
                .map_err(|_| "Could not resolve the download host.".to_string())
                .and_then(|addresses| {
                    let addresses = addresses.collect::<Vec<_>>();
                    public_socket_addrs(addresses).map_err(|err| err.to_string())
                });
            if let Ok(addresses) = &result {
                if let Ok(mut cache) = dns_cache().lock() {
                    cache.insert(lookup_key, (Instant::now(), addresses.clone()));
                }
            }
            if let Ok(mut slot) = lookup.result.lock() {
                *slot = Some(result);
                lookup.ready.notify_all();
            }
        });
    }
    let deadline = Instant::now() + DNS_CHECK_TIMEOUT;
    let mut slot = lookup
        .result
        .lock()
        .map_err(|_| "The DNS lookup result was poisoned.".to_string())?;
    loop {
        if let Some(result) = slot.as_ref() {
            return result.clone();
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Resolving the download host timed out.".into());
        }
        let (next, timeout) = lookup
            .ready
            .wait_timeout(slot, remaining)
            .map_err(|_| "The DNS lookup result was poisoned.".to_string())?;
        slot = next;
        if timeout.timed_out() && slot.is_none() {
            return Err("Resolving the download host timed out.".into());
        }
    }
}

/// What curl reports as one timeout: the server went quiet after answering.
const STOPPED_SENDING: &str = "The server stopped sending the file, so the download timed out.";

/// The fetchers share one policy; each transfer owns its curl handle so a
/// redirect can never inherit a prior hop's CONNECT destination.
#[derive(Clone)]
pub struct Client {
    connect_timeout: Duration,
    total_timeout: Duration,
    stall_timeout: Duration,
    idle: Arc<Mutex<Vec<(ConnectionKey, Easy)>>>,
    cancel: Option<CancelToken>,
    #[cfg(test)]
    fixture: Option<FixtureTransport>,
}

#[cfg(test)]
#[derive(Clone)]
struct FixtureTransport {
    addresses: Vec<SocketAddr>,
    addresses_by_host: HashMap<String, Vec<SocketAddr>>,
    proxy: Option<String>,
    no_proxy: Option<String>,
    ca_path: Option<PathBuf>,
}

/// Reuse a TLS connection only for the same original name, vetted numeric
/// destination and proxy environment. A changed address or proxy route gets
/// a different handle and cannot inherit a prior connection.
#[derive(PartialEq, Eq)]
struct ConnectionKey {
    host: String,
    address: SocketAddr,
    port: u16,
    proxy_environment: [Option<OsString>; 6],
    #[cfg(test)]
    fixture_proxy: Option<String>,
    #[cfg(test)]
    fixture_no_proxy: Option<String>,
}

impl ConnectionKey {
    fn new(_client: &Client, host: &str, address: SocketAddr, port: u16) -> Self {
        let proxy_environment = [
            std::env::var_os("HTTPS_PROXY"),
            std::env::var_os("https_proxy"),
            std::env::var_os("ALL_PROXY"),
            std::env::var_os("all_proxy"),
            std::env::var_os("NO_PROXY"),
            std::env::var_os("no_proxy"),
        ];
        Self {
            host: host.to_string(),
            address,
            port,
            proxy_environment,
            #[cfg(test)]
            fixture_proxy: _client
                .fixture
                .as_ref()
                .and_then(|fixture| fixture.proxy.clone()),
            #[cfg(test)]
            fixture_no_proxy: _client
                .fixture
                .as_ref()
                .and_then(|fixture| fixture.no_proxy.clone()),
        }
    }
}

impl Client {
    pub(crate) fn cancelled_by(mut self, cancel: &CancelToken) -> Self {
        self.cancel = Some(cancel.clone());
        self
    }

    fn is_cancelled(&self) -> bool {
        self.cancel.as_ref().is_some_and(CancelToken::is_cancelled)
    }

    fn take_handle(&self, key: &ConnectionKey) -> Easy {
        self.idle
            .lock()
            .ok()
            .and_then(|mut idle| {
                idle.iter()
                    .position(|(candidate, _)| candidate == key)
                    .map(|index| idle.swap_remove(index).1)
            })
            .unwrap_or_else(Easy::new)
    }

    fn recycle_handle(&self, key: ConnectionKey, easy: Easy) {
        if let Ok(mut idle) = self.idle.lock() {
            if idle.len() == 24 {
                idle.remove(0);
            }
            idle.push((key, easy));
        }
    }
}

pub fn client() -> Result<Client, String> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    Ok(CLIENT
        .get_or_init(|| build(DOWNLOAD_CONNECT_TIMEOUT, DOWNLOAD_TIMEOUT))
        .clone())
}

pub fn api_client() -> Result<Client, String> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    Ok(CLIENT
        .get_or_init(|| build(API_CONNECT_TIMEOUT, API_TIMEOUT))
        .clone())
}

fn build(connect: Duration, total: Duration) -> Client {
    Client {
        connect_timeout: connect,
        total_timeout: total,
        stall_timeout: STALL_TIMEOUT,
        idle: Arc::new(Mutex::new(Vec::new())),
        cancel: None,
        #[cfg(test)]
        fixture: None,
    }
}

#[derive(Debug)]
struct Response {
    status: reqwest::StatusCode,
    location: Option<String>,
    body: Vec<u8>,
}

#[derive(Clone, Copy)]
enum BodySink<'a> {
    Memory,
    File(&'a Path, Option<u64>),
    Range(&'a ranges::Part<'a>),
}

#[derive(Default)]
struct TransferState {
    status: Option<u16>,
    location: Option<String>,
    content_length: Option<u64>,
    content_range: Option<String>,
    etag: Option<String>,
    header_bytes: usize,
    written: u64,
    body: Vec<u8>,
    file_path: Option<PathBuf>,
    file: Option<std::io::BufWriter<std::fs::File>>,
    abort_reason: Option<String>,
    skip_body: bool,
}

fn curl_error(err: curl::Error) -> String {
    if err.is_operation_timedout() {
        "The request timed out. Check your connection and try again.".into()
    } else if err.is_couldnt_connect() || err.is_couldnt_resolve_proxy() {
        "Could not connect. Check your connection and try again.".into()
    } else {
        format!("The download failed ({err})")
    }
}

#[derive(Debug)]
struct TransferFailure {
    message: String,
    retryable: bool,
}

impl TransferFailure {
    fn fatal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: false,
        }
    }

    fn from_perform(err: curl::Error, connecting: bool) -> Self {
        let retryable = err.is_couldnt_connect() || (connecting && err.is_operation_timedout());
        Self {
            message: curl_error(err),
            retryable,
        }
    }
}

fn curl_setup_error(err: curl::Error) -> TransferFailure {
    TransferFailure::fatal(curl_error(err))
}

fn connect_to_entry(host: &str, address: SocketAddr, port: u16) -> String {
    let ip = match address.ip() {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => format!("[{ip}]"),
    };
    format!("{host}:{port}:{ip}:{port}")
}

fn parse_header(state: &mut TransferState, bytes: &[u8], max_bytes: u64) -> bool {
    state.header_bytes = state.header_bytes.saturating_add(bytes.len());
    if state.header_bytes > 64 * 1024 {
        state.abort_reason = Some("The download returned oversized HTTP headers.".into());
        return false;
    }
    if bytes.starts_with(b"HTTP/") {
        let status = bytes
            .split(|&byte| byte == b' ')
            .nth(1)
            .and_then(|raw| std::str::from_utf8(raw).ok())
            .and_then(|raw| raw.trim().parse::<u16>().ok());
        state.status = status;
        state.location = None;
        state.content_length = None;
        state.content_range = None;
        state.etag = None;
        state.header_bytes = bytes.len();
    } else if let Some(separator) = bytes.iter().position(|&byte| byte == b':') {
        let (name, raw) = bytes.split_at(separator);
        let raw = &raw[1..];
        let value = raw.strip_suffix(b"\r\n").unwrap_or(raw);
        let value = value.strip_prefix(b" ").unwrap_or(value);
        if name.eq_ignore_ascii_case(b"location") {
            if state.location.is_some() {
                state.abort_reason =
                    Some("The download returned multiple redirect destinations.".into());
                return false;
            }
            state.location = std::str::from_utf8(value).ok().map(str::to_owned);
        } else if state.status == Some(206)
            && (name.eq_ignore_ascii_case(b"content-range") || name.eq_ignore_ascii_case(b"etag"))
        {
            let field = if name.eq_ignore_ascii_case(b"etag") {
                &mut state.etag
            } else {
                &mut state.content_range
            };
            if field.is_some() || state.written != 0 {
                state.abort_reason =
                    Some("The download returned conflicting range headers.".into());
                return false;
            }
            *field = Some(std::str::from_utf8(value).unwrap_or_default().trim().into());
        } else if name.eq_ignore_ascii_case(b"content-length") {
            if state.content_length.is_some() {
                state.abort_reason =
                    Some("The download returned multiple Content-Length values.".into());
                return false;
            }
            match std::str::from_utf8(value)
                .ok()
                .and_then(|v| v.trim().parse::<u64>().ok())
            {
                Some(length)
                    if length <= max_bytes
                        || state.status.is_some_and(|s| (300..400).contains(&s)) =>
                {
                    state.content_length = Some(length);
                }
                Some(_) => {
                    state.abort_reason = Some(too_large(max_bytes));
                    return false;
                }
                None => {
                    state.abort_reason =
                        Some("The download returned an invalid Content-Length.".into());
                    return false;
                }
            }
        }
    }
    true
}

#[cfg(test)]
fn transfer_one(
    client: &Client,
    url: &reqwest::Url,
    address: SocketAddr,
    deadline: Instant,
    max_bytes: u64,
) -> Result<Response, TransferFailure> {
    transfer_one_to(
        client,
        url,
        address,
        deadline,
        max_bytes,
        BodySink::Memory,
        None,
    )
}

fn write_transfer_chunk(state: &mut TransferState, chunk: &[u8], max_bytes: u64) -> bool {
    if state
        .status
        .is_some_and(|status| (300..400).contains(&status))
    {
        state.skip_body = true;
        return false;
    }
    if state.written.saturating_add(chunk.len() as u64) > max_bytes {
        state.abort_reason = Some(too_large(max_bytes));
        return false;
    }
    if let Some(path) = state.file_path.clone() {
        if state.file.is_none() {
            let file = match std::fs::File::create(&path) {
                Ok(file) => file,
                Err(err) => {
                    let msg = err.to_string();
                    state.abort_reason =
                        Some(if execs_core::disk_space::is_disk_full_error(&msg) {
                            execs_core::disk_space::disk_full_message(&msg)
                        } else {
                            format!("Could not write the downloaded file ({msg}).")
                        });
                    return false;
                }
            };
            state.file = Some(std::io::BufWriter::with_capacity(CHUNK, file));
        }
        if let Some(writer) = state.file.as_mut() {
            if let Err(err) = writer.write_all(chunk) {
                let msg = err.to_string();
                state.abort_reason = Some(if execs_core::disk_space::is_disk_full_error(&msg) {
                    execs_core::disk_space::disk_full_message(&msg)
                } else {
                    format!("Could not write the downloaded file ({msg}).")
                });
                return false;
            }
        }
    } else {
        state.body.extend_from_slice(chunk);
    }
    state.written = state.written.saturating_add(chunk.len() as u64);
    true
}

fn cleanup_transfer_file(state: &mut TransferState) {
    state.file.take();
    if let Some(path) = state.file_path.as_ref() {
        let _ = std::fs::remove_file(path);
    }
}

fn finish_transfer_file(
    state: &mut TransferState,
    status: reqwest::StatusCode,
) -> Result<(), TransferFailure> {
    let Some(path) = state.file_path.clone() else {
        return Ok(());
    };
    if status.is_success() {
        if let Some(mut writer) = state.file.take() {
            if let Err(err) = writer.flush() {
                let _ = std::fs::remove_file(&path);
                let msg = err.to_string();
                return Err(TransferFailure::fatal(
                    if execs_core::disk_space::is_disk_full_error(&msg) {
                        execs_core::disk_space::disk_full_message(&msg)
                    } else {
                        format!("Could not finish writing the downloaded file ({msg}).")
                    },
                ));
            }
        } else if let Err(err) = std::fs::File::create(&path) {
            let _ = std::fs::remove_file(&path);
            return Err(TransferFailure::fatal(format!(
                "Could not create the downloaded file ({err})."
            )));
        }
    } else {
        cleanup_transfer_file(state);
    }
    Ok(())
}

fn transfer_one_to(
    client: &Client,
    url: &reqwest::Url,
    address: SocketAddr,
    deadline: Instant,
    max_bytes: u64,
    sink: BodySink<'_>,
    mut progress: Option<&mut ProgressReporter<'_>>,
) -> Result<Response, TransferFailure> {
    let host = url
        .host_str()
        .ok_or_else(|| TransferFailure::fatal("The download URL has no host."))?;
    if let BodySink::File(path, Some(size)) = sink {
        if is_gamebanana_shard_host(host) && (ranges::MIN_SIZE..=max_bytes).contains(&size) {
            if let Some(response) = ranges::download(
                client,
                url,
                address,
                deadline,
                path,
                size,
                progress.as_deref_mut(),
            )? {
                return Ok(response);
            }
        }
    }
    let part = match sink {
        BodySink::Range(part) => Some(part),
        _ => None,
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    if client.is_cancelled() || part.is_some_and(ranges::Part::stopped) {
        return Err(TransferFailure::fatal(CANCELLED));
    }
    if remaining.is_zero() {
        return Err(TransferFailure::fatal("The download timed out."));
    }
    let port = url.port_or_known_default().unwrap_or(443);
    let key = ConnectionKey::new(client, host, address, port);
    let mut easy = client.take_handle(&key);
    // curl_easy_reset clears prior hop options (especially CONNECT_TO), but
    // keeps live connections for this exact vetted origin/route key.
    easy.reset();
    easy.url(url.as_str()).map_err(curl_setup_error)?;
    easy.useragent(USER_AGENT).map_err(curl_setup_error)?;
    easy.follow_location(false).map_err(curl_setup_error)?;
    easy.buffer_size(DOWNLOAD_BUFFER_SIZE)
        .map_err(curl_setup_error)?;
    easy.connect_timeout(client.connect_timeout.min(remaining))
        .map_err(curl_setup_error)?;
    easy.timeout(remaining).map_err(curl_setup_error)?;
    easy.low_speed_limit(STALL_BYTES_PER_SECOND)
        .map_err(curl_setup_error)?;
    easy.low_speed_time(client.stall_timeout)
        .map_err(curl_setup_error)?;
    easy.ssl_verify_peer(true).map_err(curl_setup_error)?;
    easy.ssl_verify_host(true).map_err(curl_setup_error)?;
    easy.proxy_ssl_verify_peer(true).map_err(curl_setup_error)?;
    easy.proxy_ssl_verify_host(true).map_err(curl_setup_error)?;
    // curl runs the progress callback at least once a second, also while a
    // server sends nothing.
    easy.progress(client.cancel.is_some() || part.is_some())
        .map_err(curl_setup_error)?;
    if let Some(part) = part {
        part.request(&mut easy).map_err(curl_setup_error)?;
    }
    let mut destinations = List::new();
    destinations
        .append(&connect_to_entry(host, address, port))
        .map_err(curl_setup_error)?;
    easy.connect_to(destinations).map_err(curl_setup_error)?;
    #[cfg(test)]
    if let Some(fixture) = &client.fixture {
        if let Some(proxy) = &fixture.proxy {
            easy.proxy(proxy).map_err(curl_setup_error)?;
        }
        if let Some(no_proxy) = &fixture.no_proxy {
            easy.noproxy(no_proxy).map_err(curl_setup_error)?;
        }
        if let Some(ca_path) = &fixture.ca_path {
            easy.cainfo(
                ca_path
                    .to_str()
                    .ok_or_else(|| TransferFailure::fatal("Invalid CA path."))?,
            )
            .map_err(curl_setup_error)?;
            easy.proxy_cainfo(
                ca_path
                    .to_str()
                    .ok_or_else(|| TransferFailure::fatal("Invalid CA path."))?,
            )
            .map_err(curl_setup_error)?;
            if cfg!(windows) {
                // The disposable fixture CA has no CRL endpoint. This test
                // setting is absent from the production transport.
                easy.ssl_options(SslOpt::new().no_revoke(true))
                    .map_err(curl_setup_error)?;
                easy.proxy_ssl_options(SslOpt::new().no_revoke(true))
                    .map_err(curl_setup_error)?;
            }
        }
    }

    let file_path = match sink {
        BodySink::Memory | BodySink::Range(_) => None,
        BodySink::File(path, _) => {
            let _ = std::fs::remove_file(path);
            Some(path.to_path_buf())
        }
    };
    let state = std::cell::RefCell::new(TransferState {
        file_path,
        ..Default::default()
    });
    let performed = {
        let mut transfer = easy.transfer();
        transfer
            .header_function(|header| parse_header(&mut state.borrow_mut(), header, max_bytes))
            .map_err(curl_setup_error)?;
        transfer
            .write_function(|chunk| {
                let mut guard = state.borrow_mut();
                if let Some(part) = part {
                    if part.write(&mut guard, chunk) {
                        guard.written += chunk.len() as u64;
                        return Ok(chunk.len());
                    }
                    guard.skip_body = true;
                    return Ok(0);
                }
                if write_transfer_chunk(&mut guard, chunk, max_bytes) {
                    let written = guard.written;
                    let total = guard.content_length;
                    drop(guard);
                    if let Some(reporter) = progress.as_deref_mut() {
                        reporter.report(written, total, false);
                    }
                    Ok(chunk.len())
                } else {
                    Ok(0)
                }
            })
            .map_err(curl_setup_error)?;
        if client.cancel.is_some() || part.is_some() {
            transfer
                .progress_function(|_, _, _, _| {
                    !client.is_cancelled() && part.is_none_or(ranges::Part::keep_going)
                })
                .map_err(curl_setup_error)?;
        }
        transfer.perform()
    };
    let mut state = state.into_inner();
    if client.is_cancelled() {
        cleanup_transfer_file(&mut state);
        return Err(TransferFailure::fatal(CANCELLED));
    }
    if let Some(reason) = state.abort_reason.take() {
        cleanup_transfer_file(&mut state);
        return Err(TransferFailure::fatal(reason));
    }
    let proxy_code = easy.http_connectcode().map_err(|err| {
        cleanup_transfer_file(&mut state);
        curl_setup_error(err)
    })?;
    if proxy_code != 0 && proxy_code != 200 {
        cleanup_transfer_file(&mut state);
        let message = if proxy_code == 407 {
            "The configured proxy rejected its credentials (407).".to_string()
        } else {
            format!("The configured proxy refused the connection ({proxy_code}).")
        };
        return Err(TransferFailure::fatal(message));
    }
    if let Err(err) = performed {
        if !state.skip_body {
            if let Some(rest) = part.and_then(|p| p.remainder(&state, &err)) {
                drop(easy);
                return transfer_one_to(
                    client,
                    url,
                    address,
                    deadline,
                    max_bytes,
                    BodySink::Range(&rest),
                    None,
                );
            }
            cleanup_transfer_file(&mut state);
            if err.is_operation_timedout() && state.status.is_some() && Instant::now() < deadline {
                return Err(TransferFailure::fatal(STOPPED_SENDING));
            }
            let connecting =
                state.status.is_none() && easy.appconnect_time().is_ok_and(|time| time.is_zero());
            return Err(TransferFailure::from_perform(err, connecting));
        }
    }
    let status_code = easy.response_code().map_err(|err| {
        cleanup_transfer_file(&mut state);
        curl_setup_error(err)
    })?;
    let status_code = u16::try_from(status_code).map_err(|_| {
        cleanup_transfer_file(&mut state);
        TransferFailure::fatal("The download returned an invalid HTTP status.")
    })?;
    let status = reqwest::StatusCode::from_u16(status_code).map_err(|_| {
        cleanup_transfer_file(&mut state);
        TransferFailure::fatal("The download returned an invalid HTTP status.")
    })?;
    if let BodySink::File(_, size) = sink {
        if status.is_success()
            && (status.as_u16() == 206 || size.is_some_and(|n| n != state.written))
        {
            cleanup_transfer_file(&mut state);
            return Err(TransferFailure::fatal(
                "The download does not match the size GameBanana lists. Try again.",
            ));
        }
    }
    finish_transfer_file(&mut state, status)?;
    if status.is_success() {
        if let Some(reporter) = progress {
            reporter.report(
                state.written,
                state.content_length.or(Some(state.written)),
                true,
            );
        }
    }
    let response = Response {
        status,
        location: state.location,
        body: state.body,
    };
    client.recycle_handle(key, easy);
    Ok(response)
}

/// A completed request that failed, in plain words with a next step. The
/// full URL and status go to the activity log for Copy diagnostics.
pub fn status_failure(url: &str, source: RemoteSource, status: reqwest::StatusCode) -> String {
    crate::activity::record("network", &format!("{url} returned {status}"));
    let site = source.site_name();
    match status.as_u16() {
        // GitHub answers unauthenticated clients over their hourly allowance
        // with 403 or 429; shared connections reach it quickly.
        403 | 429 if source.is_github() => {
            "GitHub is limiting requests from your network. Try again in about an hour.".into()
        }
        429 => format!("{site} is limiting requests right now. Try again in a few minutes."),
        401 | 403 => format!("{site} refused the request. Try again later."),
        404 | 410 => {
            format!("{site} no longer has that file. Check the author's page, or try again later.")
        }
        500..=599 => format!("{site} is having problems right now. Try again later."),
        _ => format!(
            "{site} could not send it (HTTP {}). Try again later.",
            status.as_u16()
        ),
    }
}

/// A request that never completed, in plain words; the URL goes to the log.
fn transport_failure(url: &str, source: RemoteSource, message: String) -> String {
    if message == CANCELLED {
        return message;
    }
    crate::activity::record("network", &format!("{url}: {message}"));
    let site = source.site_name();
    let lower = message.to_ascii_lowercase();
    if message == STOPPED_SENDING {
        format!("{site} stopped sending the file. Check your connection, then try again.")
    } else if lower.contains("timed out") {
        format!("{site} timed out. Check your connection, then try again.")
    } else if lower.contains("could not resolve") || lower.contains("could not connect") {
        format!("Could not reach {site}. Check that you are online, then try again.")
    } else {
        message
    }
}

fn send_get(
    client: &Client,
    url: &str,
    source: RemoteSource,
    timeout: Option<Duration>,
    max_bytes: u64,
) -> Result<Response, String> {
    send_get_to(
        client,
        url,
        source,
        timeout,
        max_bytes,
        BodySink::Memory,
        None,
    )
}

fn send_get_to(
    client: &Client,
    url: &str,
    source: RemoteSource,
    timeout: Option<Duration>,
    max_bytes: u64,
    sink: BodySink<'_>,
    progress: Option<&mut ProgressReporter<'_>>,
) -> Result<Response, String> {
    send_get_unmapped_to(client, url, source, timeout, max_bytes, sink, progress)
        .map_err(|message| transport_failure(url, source, message))
}

fn send_get_unmapped_to(
    client: &Client,
    url: &str,
    source: RemoteSource,
    timeout: Option<Duration>,
    max_bytes: u64,
    sink: BodySink<'_>,
    mut progress: Option<&mut ProgressReporter<'_>>,
) -> Result<Response, String> {
    let mut current = validate_url_for(url, source)?;
    let deadline = Instant::now() + timeout.unwrap_or(client.total_timeout);
    for redirects in 0..=MAX_REDIRECTS {
        if client.is_cancelled() {
            return Err(CANCELLED.into());
        }
        #[cfg(test)]
        let addresses = if let Some(fixture) = &client.fixture {
            let addresses = current
                .host_str()
                .and_then(|host| fixture.addresses_by_host.get(host))
                .cloned()
                .unwrap_or_else(|| fixture.addresses.clone());
            public_socket_addrs(addresses).map_err(|err| err.to_string())?
        } else {
            validated_destination_addrs(&current)?
        };
        #[cfg(not(test))]
        let addresses = validated_destination_addrs(&current)?;
        let mut last_error = None;
        let mut last_retryable = false;
        let mut response = None;
        let addresses = alternate_families(addresses);
        for (index, address) in addresses.iter().copied().enumerate() {
            let left = (addresses.len() - index) as u32;
            let mut attempt = client.clone();
            if left > 1 {
                let share = deadline.saturating_duration_since(Instant::now()) / left;
                attempt.connect_timeout = client
                    .connect_timeout
                    .min(FALLBACK_CONNECT_TIMEOUT)
                    .min(share);
            }
            match transfer_one_to(
                &attempt,
                &current,
                address,
                deadline,
                max_bytes,
                sink,
                progress.as_deref_mut(),
            ) {
                Ok(received) => {
                    if index > 0 {
                        prefer_cached_address(&current, address);
                    }
                    response = Some(received);
                    break;
                }
                Err(err) => {
                    let retryable = err.retryable;
                    last_error = Some(err.message);
                    last_retryable = retryable;
                    // Never let curl resolve the origin hostname as a fallback.
                    // A fresh transfer can only use another vetted address.
                    if !retryable || Instant::now() >= deadline {
                        break;
                    }
                }
            }
        }
        let response = match response {
            Some(response) => response,
            None => {
                if last_retryable {
                    if let (Some(host), Some(port)) =
                        (current.host_str(), current.port_or_known_default())
                    {
                        if let Ok(mut cache) = dns_cache().lock() {
                            cache.remove(&(host.to_string(), port));
                        }
                    }
                }
                return Err(
                    last_error.unwrap_or_else(|| "The download host has no addresses.".into())
                );
            }
        };
        if !response.status.is_redirection() {
            return Ok(response);
        }
        if redirects == MAX_REDIRECTS {
            return Err("The download redirected too many times.".into());
        }
        let location = response
            .location
            .ok_or_else(|| "The download returned a redirect with no destination.".to_string())?;
        let next = current
            .join(&location)
            .map_err(|_| "The download returned an invalid redirect.".to_string())?;
        validate_url_shape(&next, source, true)?;
        current = next;
    }
    Err("The download redirected too many times.".into())
}

/// GET a small text document with the API timeout policy. The body is read
/// under `API_MAX_BYTES`, never buffered whole on the server's say-so.
pub fn get_text_for(client: &Client, url: &str, source: RemoteSource) -> Result<String, String> {
    get_text_for_limit(client, url, source, API_MAX_BYTES)
}

pub fn get_text_for_limit(
    client: &Client,
    url: &str,
    source: RemoteSource,
    max_bytes: u64,
) -> Result<String, String> {
    let response = send_get(
        client,
        url,
        source,
        Some(API_TIMEOUT),
        max_bytes.min(API_MAX_BYTES),
    )?;
    if !response.status.is_success() {
        return Err(status_failure(url, source, response.status));
    }
    Ok(text_from_bytes(response.body))
}

/// GET with the API timeout policy, returning a completed non-success status
/// to the caller instead of an error string, so it can explain the reason
/// (a private inventory, a rate limit).
pub fn get_bytes_or_status_for(
    client: &Client,
    url: &str,
    source: RemoteSource,
    max_bytes: u64,
) -> Result<Result<Vec<u8>, reqwest::StatusCode>, String> {
    let response = send_get(
        client,
        url,
        source,
        Some(API_TIMEOUT),
        max_bytes.min(API_MAX_BYTES),
    )?;
    Ok(if response.status.is_success() {
        Ok(response.body)
    } else {
        Err(response.status)
    })
}

/// GET a JSON document with the API timeout policy, under the same ceiling.
pub fn get_json_for<T: serde::de::DeserializeOwned>(
    client: &Client,
    url: &str,
    source: RemoteSource,
) -> Result<T, String> {
    let response = send_get(client, url, source, Some(API_TIMEOUT), API_MAX_BYTES)?;
    if !response.status.is_success() {
        return Err(status_failure(url, source, response.status));
    }
    serde_json::from_slice(&response.body).map_err(|err| err.to_string())
}

/// Every host this app reads text from serves UTF-8; a stray byte becomes
/// U+FFFD rather than failing a whole catalog document.
fn text_from_bytes(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(err) => String::from_utf8_lossy(err.as_bytes()).into_owned(),
    }
}

fn too_large(max_bytes: u64) -> String {
    const GIB: u64 = 1024 * MIB;
    if max_bytes >= GIB && max_bytes.is_multiple_of(GIB) {
        format!(
            "The download is larger than the {} GB this app will accept.",
            max_bytes / GIB
        )
    } else {
        format!(
            "The download is larger than the {} MB this app will accept.",
            max_bytes / MIB
        )
    }
}

/// Copy a response body with a hard ceiling. Split out from `download_bytes`
/// so the cap is testable without a socket.
fn read_capped(
    reader: &mut impl Read,
    max_bytes: u64,
    hint: Option<u64>,
) -> Result<Vec<u8>, String> {
    if let Some(len) = hint {
        // Content-Length is a claim, not a guarantee — refusing early just
        // saves us the transfer. The running cap below is the real check.
        if len > max_bytes {
            return Err(too_large(max_bytes));
        }
    }
    let reserve = (hint.unwrap_or(0).min(max_bytes) as usize).min(RESERVE_MAX);
    let mut out = Vec::with_capacity(reserve);
    let mut chunk = vec![0u8; CHUNK];
    loop {
        let read = reader
            .read(&mut chunk)
            .map_err(|err| format!("The download failed ({err})"))?;
        if read == 0 {
            break;
        }
        if out.len() as u64 + read as u64 > max_bytes {
            return Err(too_large(max_bytes));
        }
        out.extend_from_slice(&chunk[..read]);
    }
    Ok(out)
}

/// Read a local cache file through the same ceiling as its network source.
/// Metadata is only an early refusal; the running cap handles a file growing
/// between `metadata` and `read`.
pub fn read_file_capped(path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    let mut file = std::fs::File::open(path).map_err(|err| err.to_string())?;
    let hint = file.metadata().ok().map(|metadata| metadata.len());
    read_capped(&mut file, max_bytes, hint)
}

/// Download a body, refusing anything past `max_bytes` — by `Content-Length`
/// when the server sends one, and by a running total either way.
pub fn download_bytes(url: &str, max_bytes: u64, cancel: &CancelToken) -> Result<Vec<u8>, String> {
    let parsed = reqwest::Url::parse(url.trim())
        .map_err(|_| "The download URL is not valid.".to_string())?;
    let source = source_for_url(&parsed)
        .ok_or_else(|| "The download host is not on the app's allowlist.".to_string())?;
    let response = send_get(
        &client()?.cancelled_by(cancel),
        url,
        source,
        Some(DOWNLOAD_TIMEOUT),
        max_bytes,
    )?;
    if !response.status.is_success() {
        return Err(status_failure(url, source, response.status));
    }
    Ok(response.body)
}

/// Like `download_bytes`, but a completed non-success response comes back as
/// its status so the caller can explain it (a file its host no longer has).
pub fn download_bytes_or_status(
    url: &str,
    max_bytes: u64,
) -> Result<Result<Vec<u8>, reqwest::StatusCode>, String> {
    let parsed = reqwest::Url::parse(url.trim())
        .map_err(|_| "The download URL is not valid.".to_string())?;
    let source = source_for_url(&parsed)
        .ok_or_else(|| "The download host is not on the app's allowlist.".to_string())?;
    let response = send_get_to(
        &client()?,
        url,
        source,
        Some(DOWNLOAD_TIMEOUT),
        max_bytes,
        BodySink::Memory,
        None,
    )?;
    Ok(if response.status.is_success() {
        Ok(response.body)
    } else {
        Err(response.status)
    })
}

/// Stream a download straight to `dest_path`, keeping the `Content-Length`
/// and running-byte caps without buffering the body in RAM.
pub fn download_to_file_or_status(
    url: &str,
    dest_path: &Path,
    max_bytes: u64,
    listed_size: Option<u64>,
    cancel: Option<&CancelToken>,
    on_progress: &mut dyn FnMut(DownloadProgress),
) -> Result<Result<(), reqwest::StatusCode>, String> {
    let mut client = client()?;
    client.cancel = cancel.cloned();
    let mut reporter = ProgressReporter::new(on_progress);
    let parsed = reqwest::Url::parse(url.trim())
        .map_err(|_| "The download URL is not valid.".to_string())?;
    let source = source_for_url(&parsed)
        .ok_or_else(|| "The download host is not on the app's allowlist.".to_string())?;
    let response = send_get_to(
        &client,
        url,
        source,
        Some(DOWNLOAD_TIMEOUT),
        max_bytes,
        BodySink::File(dest_path, listed_size),
        Some(&mut reporter),
    )?;
    Ok(if response.status.is_success() {
        Ok(())
    } else {
        Err(response.status)
    })
}

pub fn download_bytes_for(
    url: &str,
    max_bytes: u64,
    source: RemoteSource,
) -> Result<Vec<u8>, String> {
    download_bytes_for_timeout(url, max_bytes, source, None)
}

pub fn download_bytes_for_timeout(
    url: &str,
    max_bytes: u64,
    source: RemoteSource,
    timeout: Option<Duration>,
) -> Result<Vec<u8>, String> {
    let response = send_get(
        &client()?,
        url,
        source,
        Some(timeout.unwrap_or(DOWNLOAD_TIMEOUT)),
        max_bytes,
    )?;
    if !response.status.is_success() {
        return Err(status_failure(url, source, response.status));
    }
    Ok(response.body)
}

pub fn download_pinned_validated_for(
    url: &str,
    cache_path: &Path,
    verify: Verify<'_>,
    max_bytes: u64,
    source: RemoteSource,
    validate: impl Fn(&[u8]) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    download_pinned_validated_for_timeout(
        url, cache_path, verify, max_bytes, source, None, validate,
    )
}

pub fn download_pinned_validated_for_timeout(
    url: &str,
    cache_path: &Path,
    verify: Verify<'_>,
    max_bytes: u64,
    source: RemoteSource,
    timeout: Option<Duration>,
    validate: impl Fn(&[u8]) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    let cache_root = execs_core::try_execs_data_dir()?;
    download_pinned_with(
        &cache_root,
        url,
        cache_path,
        verify,
        max_bytes,
        validate,
        |url, max_bytes| download_bytes_for_timeout(url, max_bytes, source, timeout),
    )
}

fn download_pinned_with(
    cache_root: &Path,
    url: &str,
    cache_path: &Path,
    verify: Verify<'_>,
    max_bytes: u64,
    validate: impl Fn(&[u8]) -> Result<(), String>,
    fetch: impl FnOnce(&str, u64) -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    // `write_atomic_within` deliberately uses a deterministic recovery part
    // name. Serialize one cache key from validation through publication so
    // concurrent callers cannot unlink or publish each other's in-flight
    // part file.
    let path_lock = cache_path_lock(cache_path)?;
    let _path_guard = path_lock
        .lock()
        .map_err(|_| "The download cache lock was poisoned.".to_string())?;
    match read_cache_file_capped(cache_root, cache_path, max_bytes) {
        Ok(bytes) if verify.accepts(&bytes) && validate(&bytes).is_ok() => return Ok(bytes),
        Ok(_) | Err(_) if std::fs::symlink_metadata(cache_path).is_ok() => {
            // Do not leave an oversized, valid-prefix but malformed, or
            // unreadable file looking like a usable offline cache. A failed
            // re-fetch will try again next time.
            execs_core::hash::remove_file_force_within(cache_root, cache_path).map_err(|err| {
                format!("Could not safely replace the invalid cached download ({err}).")
            })?;
        }
        Ok(_) | Err(_) => {}
    }
    let bytes = fetch(url, max_bytes)?;
    if !verify.accepts(&bytes) {
        return Err("The download failed verification.".into());
    }
    validate(&bytes)?;
    // Atomic, so a crash mid-write leaves the old cache file (or none) rather
    // than a truncated one that fails verification on every later start.
    execs_core::hash::write_atomic_within(cache_root, cache_path, &bytes)
        .map_err(|err| format!("Could not save the verified download ({err})."))?;
    Ok(bytes)
}

pub(crate) fn read_cache_file_capped(
    cache_root: &Path,
    path: &Path,
    max_bytes: u64,
) -> Result<Vec<u8>, String> {
    execs_core::hash::validate_file_within(cache_root, path).map_err(|err| err.to_string())?;
    read_file_capped(path, max_bytes)
}

fn cache_path_lock(path: &Path) -> Result<Arc<Mutex<()>>, String> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|_| "The download cache registry was poisoned.".to_string())?;
    locks.retain(|_, lock| lock.strong_count() > 0);
    if let Some(lock) = locks.get(path).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    let lock = Arc::new(Mutex::new(()));
    locks.insert(path.to_path_buf(), Arc::downgrade(&lock));
    Ok(lock)
}

pub(crate) fn write_cache_file_within(
    root: &Path,
    path: &Path,
    bytes: &[u8],
) -> Result<(), String> {
    let path_lock = cache_path_lock(path)?;
    let _path_guard = path_lock
        .lock()
        .map_err(|_| "The download cache lock was poisoned.".to_string())?;
    execs_core::hash::write_atomic_within(root, path, bytes).map_err(|err| err.to_string())
}

/// Verify a cache path without loading a large SHA-addressed file into memory.
pub fn cached_file_accepts(path: &Path, verify: Verify<'_>, max_bytes: u64) -> bool {
    let Ok(cache_root) = execs_core::try_execs_data_dir() else {
        return false;
    };
    cached_file_accepts_within(&cache_root, path, verify, max_bytes)
}

fn cached_file_accepts_within(
    cache_root: &Path,
    path: &Path,
    verify: Verify<'_>,
    max_bytes: u64,
) -> bool {
    if execs_core::hash::validate_file_within(cache_root, path).is_err() {
        return false;
    }
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.len() > max_bytes {
        return false;
    }
    match verify {
        Verify::Sha256(expected) => {
            execs_core::hash::sha256_file(path).is_ok_and(|actual| actual == expected)
        }
        Verify::Magic(_) => read_cache_file_capped(cache_root, path, max_bytes)
            .is_ok_and(|bytes| verify.accepts(&bytes)),
    }
}

/// Fetch from a plain-HTTP server on this machine through the same transfer
/// code, with a stall limit a test can wait for.
#[cfg(test)]
pub(crate) fn download_from_test_server(
    address: SocketAddr,
    dest_path: &Path,
    max_bytes: u64,
    stall_timeout: Duration,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(DownloadProgress),
) -> Result<(), String> {
    let client = Client {
        connect_timeout: Duration::from_secs(5),
        total_timeout: Duration::from_secs(60),
        stall_timeout,
        idle: Arc::new(Mutex::new(Vec::new())),
        cancel: Some(cancel.clone()),
        fixture: Some(FixtureTransport {
            addresses: vec![address],
            addresses_by_host: HashMap::new(),
            proxy: None,
            no_proxy: Some("*".into()),
            ca_path: None,
        }),
    };
    let url = format!("http://files.test:{}/dl/1", address.port());
    let response = transfer_one_to(
        &client,
        &reqwest::Url::parse(&url).unwrap(),
        address,
        Instant::now() + client.total_timeout,
        max_bytes,
        BodySink::File(dest_path, None),
        Some(&mut ProgressReporter::new(on_progress)),
    )
    .map_err(|err| transport_failure(&url, RemoteSource::GameBananaDownload, err.message))?;
    if !response.status.is_success() {
        return Err(status_failure(
            &url,
            RemoteSource::GameBananaDownload,
            response.status,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    mod range_downloads;

    #[test]
    fn a_download_is_either_cancelled_or_finished_never_both() {
        let token = CancelToken::default();
        assert!(!token.is_cancelled());
        assert!(token.cancel());
        assert!(token.cancel());
        assert!(!token.finish());
        assert!(token.is_cancelled());

        let token = CancelToken::default();
        assert!(token.finish());
        assert!(!token.cancel());
        assert!(!token.is_cancelled());
    }

    #[test]
    fn failed_requests_read_as_plain_sentences_with_a_next_step() {
        let status = |code| reqwest::StatusCode::from_u16(code).unwrap();
        let url = "https://api.github.com/repos/mastercomfig/mastercomfig/releases/latest";
        let limited = status_failure(url, RemoteSource::GitHubApi, status(403));
        assert_eq!(
            limited,
            "GitHub is limiting requests from your network. Try again in about an hour."
        );
        assert!(!limited.contains("api.github.com"));
        assert!(
            status_failure(url, RemoteSource::GameBananaApi, status(404))
                .starts_with("GameBanana no longer has that file.")
        );
        assert!(status_failure(url, RemoteSource::ComfigHits, status(503))
            .starts_with("comfig.app is having problems right now."));
        assert!(status_failure(url, RemoteSource::Dropbox, status(429))
            .starts_with("Dropbox is limiting requests"));
        assert_eq!(
            transport_failure(
                url,
                RemoteSource::Tf2Huds,
                "Could not resolve the download host.".into()
            ),
            "Could not reach tf2huds.dev. Check that you are online, then try again."
        );
        assert!(transport_failure(
            url,
            RemoteSource::GitHubRaw,
            "The download timed out.".into()
        )
        .contains("timed out"));
        assert_eq!(
            transport_failure(
                url,
                RemoteSource::GitHubRaw,
                "The download redirected too many times.".into()
            ),
            "The download redirected too many times."
        );
    }

    use super::*;
    use std::cell::Cell;
    use std::io::Write;
    use std::net::TcpListener;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("execs-net-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn link_dir(target: &Path, link: &Path) {
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[cfg(windows)]
    fn link_dir(target: &Path, link: &Path) {
        let status = std::process::Command::new("cmd")
            .args(["/d", "/c", "mklink", "/j"])
            .arg(link)
            .arg(target)
            .status()
            .unwrap();
        assert!(status.success(), "could not create test junction");
    }

    #[cfg(unix)]
    fn unlink_dir(link: &Path) {
        std::fs::remove_file(link).unwrap();
    }

    #[cfg(windows)]
    fn unlink_dir(link: &Path) {
        std::fs::remove_dir(link).unwrap();
    }

    #[test]
    fn verify_accepts_matching_hash_and_magic() {
        let bytes = b"VTF\0hello".to_vec();
        let hash: &'static str = Box::leak(execs_core::hash::sha256_hex(&bytes).into_boxed_str());
        assert!(Verify::Sha256(hash).accepts(&bytes));
        assert!(!Verify::Sha256(
            "0000000000000000000000000000000000000000000000000000000000000000"
        )
        .accepts(&bytes));
        assert!(Verify::Magic(b"VTF\0").accepts(&bytes));
        assert!(!Verify::Magic(b"VPK\0").accepts(&bytes));
    }

    #[test]
    fn a_verifying_cache_hit_never_touches_the_network() {
        let dir = temp_dir("cache-hit");
        let cache = dir.join("pinned.bin");
        std::fs::write(&cache, b"VTF\0good").unwrap();
        let called = Cell::new(false);

        let bytes = download_pinned_with(
            &dir,
            "https://example.invalid/x",
            &cache,
            Verify::Magic(b"VTF\0"),
            1024,
            |_| Ok(()),
            |_, _| {
                called.set(true);
                Ok(b"fetched".to_vec())
            },
        )
        .unwrap();

        assert_eq!(bytes, b"VTF\0good");
        assert!(!called.get(), "a valid cache must not re-download");
    }

    #[test]
    fn concurrent_pinned_fetches_publish_one_complete_cache_file() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let dir = temp_dir("cache-single-flight");
        let cache = dir.join("pinned.bin");
        let calls = AtomicUsize::new(0);
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..2)
                .map(|_| {
                    scope.spawn(|| {
                        download_pinned_with(
                            &dir,
                            "https://example.invalid/x",
                            &cache,
                            Verify::Magic(b"VTF\0"),
                            1024,
                            |_| Ok(()),
                            |_, _| {
                                calls.fetch_add(1, Ordering::SeqCst);
                                std::thread::sleep(Duration::from_millis(50));
                                Ok(b"VTF\0complete".to_vec())
                            },
                        )
                        .unwrap()
                    })
                })
                .collect();
            for handle in handles {
                assert_eq!(handle.join().unwrap(), b"VTF\0complete");
            }
        });
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(std::fs::read(cache).unwrap(), b"VTF\0complete");
    }

    #[test]
    fn a_cache_file_with_the_wrong_hash_is_re_downloaded_and_replaced() {
        let dir = temp_dir("cache-miss");
        let cache = dir.join("pinned.bin");
        std::fs::write(&cache, b"corrupted").unwrap();
        let good = b"the real bytes".to_vec();
        let hash: &'static str = Box::leak(execs_core::hash::sha256_hex(&good).into_boxed_str());
        let called = Cell::new(false);

        let bytes = download_pinned_with(
            &dir,
            "https://example.invalid/x",
            &cache,
            Verify::Sha256(hash),
            1024,
            |_| Ok(()),
            |_, _| {
                called.set(true);
                Ok(good.clone())
            },
        )
        .unwrap();

        assert!(called.get(), "a failing cache must re-download");
        assert_eq!(bytes, good);
        // ...and the bad file has been replaced, so the next run is a cache hit.
        assert_eq!(std::fs::read(&cache).unwrap(), good);
    }

    #[test]
    fn a_download_that_fails_verification_is_refused_and_not_cached() {
        let dir = temp_dir("bad-download");
        let cache = dir.join("pinned.bin");

        let err = download_pinned_with(
            &dir,
            "https://example.invalid/x",
            &cache,
            Verify::Magic(b"VTF\0"),
            1024,
            |_| Ok(()),
            |_, _| Ok(b"not a vtf".to_vec()),
        )
        .unwrap_err();

        assert!(err.contains("verification"), "{err}");
        assert!(!cache.exists(), "unverified bytes must not be cached");
    }

    #[test]
    fn oversize_is_refused_by_the_running_cap_even_with_no_content_length() {
        let body = vec![7u8; 4096];
        let err = read_capped(&mut body.as_slice(), 1024, None).unwrap_err();
        assert!(err.contains("larger than"), "{err}");
    }

    #[test]
    fn oversize_is_refused_up_front_when_content_length_says_so() {
        let body = vec![7u8; 8];
        let err = read_capped(&mut body.as_slice(), 1024, Some(4096)).unwrap_err();
        assert!(err.contains("larger than"), "{err}");
    }

    #[test]
    fn a_body_within_the_cap_reads_through_whole() {
        let body = vec![3u8; CHUNK * 2 + 17];
        let read = read_capped(&mut body.as_slice(), MIB, Some(body.len() as u64)).unwrap();
        assert_eq!(read, body);
    }

    #[test]
    fn a_content_length_claim_cannot_reserve_past_the_ceiling() {
        // A server claiming 400 MiB under a 512 MiB cap must not have the
        // app allocate 400 MiB before the first byte arrives.
        let body = vec![1u8; 64];
        let read = read_capped(&mut body.as_slice(), 512 * MIB, Some(400 * MIB)).unwrap();
        assert_eq!(read, body);
        assert!(
            read.capacity() <= RESERVE_MAX,
            "reserved {} bytes",
            read.capacity()
        );
    }

    #[test]
    fn text_documents_are_capped_like_downloads() {
        let body = vec![b'a'; (API_MAX_BYTES + 1) as usize];
        let err = read_capped(&mut body.as_slice(), API_MAX_BYTES, None).unwrap_err();
        assert!(err.contains("larger than"), "{err}");
        assert_eq!(text_from_bytes(b"caf\xc3\xa9".to_vec()), "café");
        assert_eq!(text_from_bytes(b"caf\xe9".to_vec()), "caf\u{FFFD}");
    }

    #[test]
    fn the_download_cache_is_written_through_a_part_file() {
        let dir = temp_dir("atomic-cache");
        let cache = dir.join("nested").join("pinned.bin");
        let bytes = download_pinned_with(
            &dir,
            "https://example.invalid/x",
            &cache,
            Verify::Magic(b"VTF\0"),
            1024,
            |_| Ok(()),
            |_, _| Ok(b"VTF\0fresh".to_vec()),
        )
        .unwrap();
        assert_eq!(bytes, b"VTF\0fresh");
        assert_eq!(std::fs::read(&cache).unwrap(), b"VTF\0fresh");
        let left: Vec<_> = std::fs::read_dir(cache.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(left, vec!["pinned.bin"], "no part file may be left behind");
    }

    #[test]
    fn source_urls_require_https_exact_hosts_and_expected_paths() {
        assert!(validate_url_for(
            "https://api.github.com/repos/o/r/releases/latest",
            RemoteSource::GitHubApi
        )
        .is_ok());
        assert!(validate_url_for(
            "http://api.github.com/repos/o/r/releases/latest",
            RemoteSource::GitHubApi
        )
        .is_err());
        assert!(validate_url_for(
            "https://api.github.com.evil.test/repos/o/r/releases/latest",
            RemoteSource::GitHubApi
        )
        .is_err());
        assert!(validate_url_for(
            "https://gamebanana.com/apiv11/Mod/1/DownloadPage",
            RemoteSource::GameBananaDownload
        )
        .is_err());
        assert!(validate_url_for(
            "https://gamebanana.com/dl/1",
            RemoteSource::GameBananaDownload
        )
        .is_ok());
        assert_eq!(
            source_for_url(&reqwest::Url::parse("https://hits.comfig.app/sound.wav").unwrap()),
            Some(RemoteSource::ComfigHits)
        );
    }

    #[test]
    fn fake_dns_answers_stay_blocked_and_name_the_vpn() {
        for address in ["198.18.0.1:443", "198.19.255.254:443"] {
            let error = public_socket_addrs(vec![address.parse().unwrap()]).unwrap_err();
            assert!(error.to_string().contains("fake-IP mode"), "{error}");
        }
        let error = public_socket_addrs(vec!["10.0.0.1:443".parse().unwrap()]).unwrap_err();
        assert!(error.to_string().contains("private or reserved"), "{error}");
    }

    /// `None` when nothing connects in time, so a proxy thread always ends.
    fn accept_within(listener: &TcpListener, limit: Duration) -> Option<std::net::TcpStream> {
        listener.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + limit;
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(3)))
                        .unwrap();
                    return Some(stream);
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return None;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(err) => panic!("{err}"),
            }
        }
    }

    fn read_connect(stream: &mut std::net::TcpStream) -> String {
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            let mut chunk = [0u8; 256];
            let count = stream.read(&mut chunk).unwrap();
            assert!(count > 0 && request.len() < 4096);
            request.extend_from_slice(&chunk[..count]);
        }
        String::from_utf8(request).unwrap()
    }

    #[test]
    fn a_proxy_nothing_connects_to_stops_waiting() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        assert!(accept_within(&listener, Duration::from_millis(50)).is_none());
    }

    #[test]
    fn curl_connect_proxy_receives_only_a_vetted_numeric_target() {
        for (address, authority) in [
            ("1.1.1.1:443", "1.1.1.1:443"),
            ("[2606:4700:4700::1111]:443", "[2606:4700:4700::1111]:443"),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let proxy = std::thread::spawn(move || {
                let mut stream = accept_within(&listener, Duration::from_secs(10))?;
                let request = read_connect(&mut stream);
                stream
                    .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                    .unwrap();
                Some(request)
            });
            let client = Client {
                connect_timeout: Duration::from_secs(2),
                total_timeout: Duration::from_secs(3),
                stall_timeout: STALL_TIMEOUT,
                idle: Arc::new(Mutex::new(Vec::new())),
                cancel: None,
                fixture: Some(FixtureTransport {
                    addresses: vec![address.parse().unwrap()],
                    addresses_by_host: HashMap::new(),
                    proxy: Some(format!("http://tester:pass@127.0.0.1:{port}")),
                    no_proxy: Some(String::new()),
                    ca_path: None,
                }),
            };
            let result = send_get(
                &client,
                "https://api.github.com/repos/o/r",
                RemoteSource::GitHubApi,
                None,
                1024,
            );
            let request = proxy
                .join()
                .unwrap()
                .unwrap_or_else(|| panic!("nothing reached the proxy: {result:?}"));
            assert!(
                request.starts_with(&format!("CONNECT {authority} HTTP/1.1\r\n")),
                "{request}"
            );
            assert!(
                request.contains("Proxy-Authorization: Basic dGVzdGVyOnBhc3M=\r\n"),
                "{request}"
            );
            assert!(!request.contains("CONNECT api.github.com:443"), "{request}");
        }
    }

    #[test]
    fn a_connect_timeout_moves_on_to_the_next_address() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let proxy = std::thread::spawn(move || {
            let mut stalled = Vec::new();
            let mut targets = Vec::new();
            for answer in [false, true] {
                let mut stream = accept_within(&listener, Duration::from_secs(10))?;
                let request = read_connect(&mut stream);
                targets.push(request.split(' ').nth(1).unwrap().to_string());
                if answer {
                    stream
                        .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                        .unwrap();
                }
                stalled.push(stream);
            }
            Some(targets)
        });
        let client = Client {
            connect_timeout: Duration::from_millis(300),
            total_timeout: Duration::from_secs(8),
            stall_timeout: STALL_TIMEOUT,
            idle: Arc::new(Mutex::new(Vec::new())),
            cancel: None,
            fixture: Some(FixtureTransport {
                addresses: vec![
                    "[2606:4700:4700::1111]:443".parse().unwrap(),
                    "1.1.1.1:443".parse().unwrap(),
                ],
                addresses_by_host: HashMap::new(),
                proxy: Some(format!("http://127.0.0.1:{port}")),
                no_proxy: Some(String::new()),
                ca_path: None,
            }),
        };
        let error = send_get(
            &client,
            "https://api.github.com/repos/o/r",
            RemoteSource::GitHubApi,
            None,
            1024,
        )
        .unwrap_err();
        assert_eq!(
            proxy.join().unwrap().expect(&error),
            ["[2606:4700:4700::1111]:443", "1.1.1.1:443"]
        );
        assert_eq!(error, "The configured proxy refused the connection (502).");
    }

    #[test]
    fn address_attempts_alternate_families_and_remember_what_answered() {
        let parse = |list: &[&str]| -> Vec<SocketAddr> {
            list.iter()
                .map(|address| address.parse().unwrap())
                .collect()
        };
        let resolved = parse(&[
            "[2606::1]:443",
            "[2606::2]:443",
            "1.1.1.1:443",
            "1.0.0.1:443",
        ]);
        let ordered = alternate_families(resolved.clone());
        assert_eq!(
            ordered,
            parse(&[
                "[2606::1]:443",
                "1.1.1.1:443",
                "[2606::2]:443",
                "1.0.0.1:443"
            ])
        );

        let url = reqwest::Url::parse("https://address-order.test/x").unwrap();
        let key = ("address-order.test".to_string(), 443);
        dns_cache()
            .lock()
            .unwrap()
            .insert(key.clone(), (Instant::now(), resolved));
        prefer_cached_address(&url, "1.1.1.1:443".parse().unwrap());
        let cached = dns_cache().lock().unwrap().remove(&key).unwrap().1;
        assert_eq!(
            cached,
            parse(&[
                "1.1.1.1:443",
                "[2606::1]:443",
                "[2606::2]:443",
                "1.0.0.1:443"
            ])
        );
    }

    #[test]
    fn a_stalled_download_fails_long_before_the_total_limit() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (done, finished) = std::sync::mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            let mut stream = accept_within(&listener, Duration::from_secs(10)).unwrap();
            read_connect(&mut stream);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\npart")
                .unwrap();
            let _ = finished.recv_timeout(Duration::from_secs(30));
        });
        let client = Client {
            connect_timeout: Duration::from_secs(5),
            total_timeout: Duration::from_secs(60),
            stall_timeout: Duration::from_secs(1),
            idle: Arc::new(Mutex::new(Vec::new())),
            cancel: None,
            fixture: Some(FixtureTransport {
                addresses: vec![address],
                addresses_by_host: HashMap::new(),
                proxy: None,
                no_proxy: Some("*".into()),
                ca_path: None,
            }),
        };
        let started = Instant::now();
        let error = transfer_one(
            &client,
            &reqwest::Url::parse(&format!("http://stalled.test:{}/x", address.port())).unwrap(),
            address,
            started + client.total_timeout,
            1024,
        )
        .unwrap_err();
        drop(done);
        server.join().unwrap();
        assert_eq!(error.message, STOPPED_SENDING);
        assert_eq!(
            transport_failure(
                "https://gamebanana.com/dl/1",
                RemoteSource::GameBananaDownload,
                error.message
            ),
            "GameBanana stopped sending the file. Check your connection, then try again."
        );
        assert!(!error.retryable);
        assert!(started.elapsed() < Duration::from_secs(20));
    }

    /// Run with tools/proxy-probe.py.
    #[test]
    #[ignore = "requires the ephemeral loopback proxy and CA fixture"]
    fn curl_product_tls_fixture() {
        let proxy = std::env::var("PROXY_PROBE_PROXY").unwrap();
        let target = std::env::var("PROXY_PROBE_TARGET").unwrap();
        let ca_path = PathBuf::from(std::env::var("PROXY_PROBE_CA").unwrap());
        let case = std::env::var("PROXY_PROBE_CASE").unwrap();
        let stalled = matches!(case.as_str(), "proxy_connect_stall" | "origin_body_stall");
        let client = Client {
            connect_timeout: if stalled {
                Duration::from_millis(700)
            } else {
                Duration::from_secs(3)
            },
            total_timeout: if stalled {
                Duration::from_millis(700)
            } else {
                Duration::from_secs(5)
            },
            stall_timeout: STALL_TIMEOUT,
            idle: Arc::new(Mutex::new(Vec::new())),
            cancel: None,
            fixture: Some(FixtureTransport {
                addresses: if case == "no_proxy" {
                    vec![target.parse().unwrap()]
                } else if case == "bad_cert" {
                    vec![
                        format!("{target}:443").parse().unwrap(),
                        "8.8.8.8:443".parse().unwrap(),
                    ]
                } else {
                    vec![format!("{target}:443").parse().unwrap()]
                },
                // Simulate a private DNS answer for the approved redirect
                // destination; send_get must filter each hop before CONNECT.
                addresses_by_host: if case == "private_redirect" {
                    HashMap::from([(
                        "objects.githubusercontent.com".to_string(),
                        vec!["127.0.0.1:443".parse().unwrap()],
                    )])
                } else {
                    HashMap::new()
                },
                proxy: (!matches!(case.as_str(), "env_proxy" | "socks5h" | "no_proxy"))
                    .then_some(proxy),
                no_proxy: (case != "no_proxy").then(String::new),
                ca_path: Some(ca_path),
            }),
        };
        if case == "reuse" {
            for _ in 0..2 {
                let response = send_get(
                    &client,
                    "https://api.github.com/repos/o/r",
                    RemoteSource::GitHubApi,
                    None,
                    1024,
                )
                .unwrap();
                assert_eq!(response.status, reqwest::StatusCode::OK);
                assert_eq!(response.body, b"ok");
            }
            assert_eq!(client.idle.lock().unwrap().len(), 1);
            println!("REUSED");
            return;
        }
        let (url, source) = if matches!(
            case.as_str(),
            "redirect" | "blocked_redirect" | "private_redirect"
        ) {
            (
                "https://github.com/o/r/releases/download/v/x",
                RemoteSource::GitHubRelease,
            )
        } else {
            ("https://api.github.com/repos/o/r", RemoteSource::GitHubApi)
        };
        let started = Instant::now();
        let result = if case == "no_proxy" {
            let address = client.fixture.as_ref().unwrap().addresses[0];
            let direct_url = reqwest::Url::parse(&format!(
                "https://api.github.com:{}/repos/o/r",
                address.port()
            ))
            .unwrap();
            transfer_one(
                &client,
                &direct_url,
                address,
                Instant::now() + Duration::from_secs(5),
                1024,
            )
            .map_err(|error| error.message)
        } else {
            send_get(&client, url, source, None, 1024)
        };
        match case.as_str() {
            "valid" | "no_proxy" | "env_proxy" | "socks5h" => {
                let response = result.unwrap();
                assert_eq!(response.status, reqwest::StatusCode::OK);
                assert_eq!(response.body, b"ok");
                println!("ok");
            }
            "bad_cert" => {
                let error = result.unwrap_err();
                eprintln!("{error}");
                assert!(
                    error.to_ascii_lowercase().contains("certificate"),
                    "{error}"
                );
                println!("CERT_REJECTED");
            }
            "oversize_declared" | "oversize_streamed" => {
                let error = result.unwrap_err();
                assert!(error.contains("larger than"), "{error}");
                println!("TOO_LARGE");
            }
            "redirect" => {
                let response = result.unwrap();
                assert_eq!(response.status, reqwest::StatusCode::OK);
                assert_eq!(response.body, b"ok");
                println!("REDIRECT_OK");
            }
            "blocked_redirect" => {
                let error = result.unwrap_err();
                assert!(error.contains("untrusted host"), "{error}");
                println!("REDIRECT_BLOCKED");
            }
            "private_redirect" => {
                let error = result.unwrap_err();
                assert!(error.contains("private or reserved address"), "{error}");
                println!("PRIVATE_REDIRECT_BLOCKED");
            }
            "proxy_connect_stall" | "origin_body_stall" => {
                let error = result.unwrap_err();
                assert!(error.to_ascii_lowercase().contains("timed out"), "{error}");
                let elapsed = started.elapsed();
                assert!(elapsed < Duration::from_millis(1600), "{elapsed:?}");
                println!("DEADLINE_ENFORCED:{case}:{}", elapsed.as_millis());
            }
            "https_proxy_bad_cert" => {
                let error = result.unwrap_err();
                assert!(
                    error.to_ascii_lowercase().contains("certificate"),
                    "{error}"
                );
                println!("PROXY_CERT_REJECTED");
            }
            "https_proxy_407" => {
                match result {
                    Ok(response) => {
                        assert_eq!(
                            response.status,
                            reqwest::StatusCode::PROXY_AUTHENTICATION_REQUIRED
                        )
                    }
                    Err(error) => {
                        assert!(
                            error.to_ascii_lowercase().contains("proxy") || error.contains("407"),
                            "{error}"
                        );
                    }
                }
                println!("PROXY_AUTH_REJECTED");
            }
            _ => panic!("unknown proxy fixture case"),
        }
    }

    #[test]
    fn cancelled_listing_requests_stop_before_address_lookup() {
        let token = CancelToken::default();
        let mut client = api_client().unwrap().cancelled_by(&token);
        client.fixture = Some(FixtureTransport {
            addresses: Vec::new(),
            addresses_by_host: HashMap::new(),
            proxy: None,
            no_proxy: None,
            ca_path: None,
        });
        assert!(token.cancel());
        let result = get_json_for::<serde_json::Value>(
            &client,
            "https://gamebanana.com/apiv11/Mod/42/DownloadPage",
            RemoteSource::GameBananaApi,
        );
        assert_eq!(result.unwrap_err(), CANCELLED);
    }

    #[test]
    fn private_destination_is_refused_before_the_proxy_is_contacted() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let client = Client {
            connect_timeout: Duration::from_secs(2),
            total_timeout: Duration::from_secs(3),
            stall_timeout: STALL_TIMEOUT,
            idle: Arc::new(Mutex::new(Vec::new())),
            cancel: None,
            fixture: Some(FixtureTransport {
                addresses: vec!["127.0.0.1:443".parse().unwrap()],
                addresses_by_host: HashMap::new(),
                proxy: Some(format!(
                    "http://127.0.0.1:{}",
                    listener.local_addr().unwrap().port()
                )),
                no_proxy: Some(String::new()),
                ca_path: None,
            }),
        };
        let error = send_get(
            &client,
            "https://api.github.com/repos/o/r",
            RemoteSource::GitHubApi,
            None,
            1024,
        )
        .unwrap_err();
        assert!(error.contains("private or reserved"), "{error}");
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn curl_response_headers_preserve_origin_metadata_and_enforce_the_cap() {
        let mut state = TransferState::default();
        assert!(parse_header(
            &mut state,
            b"HTTP/1.1 200 Connection established\r\n",
            1024
        ));
        assert!(parse_header(&mut state, b"Content-Length: 0\r\n", 1024));
        assert!(parse_header(&mut state, b"HTTP/2 200\r\n", 1024));
        assert_eq!(state.status, Some(200));
        assert!(parse_header(&mut state, b"Content-Length: 32\r\n", 1024));
        assert_eq!(state.content_length, Some(32));
        assert!(parse_header(&mut state, b"HTTP/2 302\r\n", 1024));
        assert!(parse_header(
            &mut state,
            b"Location: https://raw.githubusercontent.com/o/r/file\r\n",
            1024
        ));
        assert_eq!(
            state.location.as_deref(),
            Some("https://raw.githubusercontent.com/o/r/file")
        );
        assert!(parse_header(&mut state, b"HTTP/2 200\r\n", 1024));
        assert!(state.location.is_none());
        assert!(!parse_header(&mut state, b"Content-Length: 1025\r\n", 1024));
        assert!(state.abort_reason.unwrap().contains("larger than"));
    }

    #[test]
    fn redirects_cannot_downgrade_or_leave_the_source_host_set() {
        let private = reqwest::Url::parse("https://127.0.0.1/archive.zip").unwrap();
        assert!(validate_url_shape(&private, RemoteSource::Dropbox, true).is_err());
        let downgrade = reqwest::Url::parse("http://dl.dropboxusercontent.com/a.zip").unwrap();
        assert!(validate_url_shape(&downgrade, RemoteSource::Dropbox, true).is_err());
        let expected = reqwest::Url::parse("https://dl.dropboxusercontent.com/a.zip").unwrap();
        assert!(validate_url_shape(&expected, RemoteSource::Dropbox, true).is_ok());
        assert!(ip_is_private_or_special("169.254.169.254".parse().unwrap()));
        assert!(ip_is_private_or_special("::1".parse().unwrap()));
        assert!(!ip_is_private_or_special("1.1.1.1".parse().unwrap()));
    }

    #[test]
    fn direct_destinations_reject_non_global_and_transition_addresses() {
        // IANA IPv4/IPv6 special-purpose registries and IPv6 address space:
        // https://www.iana.org/assignments/iana-ipv4-special-registry
        // https://www.iana.org/assignments/iana-ipv6-special-registry
        // https://www.iana.org/assignments/ipv6-address-space
        for literal in [
            "0.0.0.1",
            "10.0.0.1",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.0.0.8",
            "192.0.0.170",
            "192.0.2.1",
            "192.88.99.2",
            "192.168.0.1",
            "198.18.0.1",
            "198.51.100.1",
            "203.0.113.1",
            "224.0.0.1",
            "240.0.0.1",
            "::",
            "::1",
            "::7f00:1",        // Deprecated IPv4-compatible loopback.
            "::a00:1",         // Deprecated IPv4-compatible private IPv4.
            "::ffff:7f00:1",   // IPv4-mapped loopback.
            "::ffff:101:101",  // IPv4-mapped addresses are not IPv6-global.
            "64:ff9b::7f00:1", // Well-known NAT64 prefix plus loopback.
            "64:ff9b::a00:1",  // Well-known NAT64 prefix plus private IPv4.
            "64:ff9b:1::1",    // Local-use NAT64 prefix.
            "100::1",          // Discard-only.
            "100:0:0:1::1",    // Dummy prefix.
            "2001::1",         // Teredo.
            "2001:1::4",       // Unallocated IETF protocol assignment.
            "2001:2::1",       // Benchmarking.
            "2001:10::1",      // Deprecated ORCHID.
            "2001:db8::1",     // Documentation.
            "2002:7f00:1::1",  // 6to4 with embedded loopback IPv4.
            "2002:101:101::1", // Reject all 6to4 tunnels.
            "3ffe::1",         // Returned 6bone range.
            "3fff::1",         // Documentation.
            "4000::1",         // Reserved outside global unicast space.
            "5f00::1",         // Special-purpose SRv6 range.
            "fc00::1",         // Unique-local.
            "fe80::1",         // Link-local.
            "fec0::1",         // Deprecated site-local.
            "ff02::1",         // Multicast.
        ] {
            let ip: IpAddr = literal.parse().unwrap();
            assert!(
                ip_is_private_or_special(ip),
                "unexpectedly allowed {literal}"
            );
            assert!(
                public_socket_addrs(vec![SocketAddr::new(ip, 443)]).is_err(),
                "unexpectedly connected to {literal}"
            );
        }

        for literal in [
            "1.1.1.1",
            "8.8.8.8",
            "192.0.0.9",        // Globally reachable IANA anycast exception.
            "192.0.0.10",       // Globally reachable IANA anycast exception.
            "64:ff9b::101:101", // Well-known NAT64 prefix plus public IPv4.
            "2001:1::1",        // Globally reachable IANA anycast exception.
            "2001:1::2",        // Globally reachable IANA anycast exception.
            "2001:1::3",        // Globally reachable IANA anycast exception.
            "2001:3::1",        // AMT.
            "2001:4:112::1",    // AS112-v6.
            "2001:20::1",       // ORCHIDv2.
            "2001:30::1",       // DETs.
            "2606:4700:4700::1111",
        ] {
            let ip: IpAddr = literal.parse().unwrap();
            assert!(
                !ip_is_private_or_special(ip),
                "unexpectedly blocked {literal}"
            );
            assert_eq!(
                public_socket_addrs(vec![SocketAddr::new(ip, 443)]).unwrap(),
                vec![SocketAddr::new(ip, 443)],
                "unexpectedly refused {literal}"
            );
        }
    }

    #[test]
    fn dropbox_download_shards_are_scoped_to_its_redirects() {
        let shard = reqwest::Url::parse(
            "https://uc0de0cfc254226afeadcc6946c0.dl.dropboxusercontent.com/cd/0/inline/file?dl=1",
        )
        .unwrap();
        assert!(validate_url_shape(&shard, RemoteSource::Dropbox, true).is_ok());
        assert!(validate_url_shape(&shard, RemoteSource::Dropbox, false).is_err());
        assert!(validate_url_shape(&shard, RemoteSource::GitHubRelease, true).is_err());
        for url in [
            "https://evil-dropboxusercontent.com/file",
            "https://dl.dropboxusercontent.com.evil.test/file",
            "https://evildl.dropboxusercontent.com/file",
            "https://a.b.dl.dropboxusercontent.com/file",
            "https://www.dropboxusercontent.com/file",
            "http://shard.dl.dropboxusercontent.com/file",
            "https://shard.dl.dropboxusercontent.com:8443/file",
            "https://user:pass@shard.dl.dropboxusercontent.com/file",
        ] {
            let url = reqwest::Url::parse(url).unwrap();
            assert!(validate_url_shape(&url, RemoteSource::Dropbox, true).is_err());
        }
    }

    #[test]
    fn gamebanana_filecache_shards_are_scoped_to_its_redirects() {
        for url in [
            "https://filecache31.gamebanana.com/mods/archive.zip",
            "https://filecache42.gamebanana.com/mods/archive.7z",
        ] {
            let shard = reqwest::Url::parse(url).unwrap();
            assert!(validate_url_shape(&shard, RemoteSource::GameBananaDownload, true).is_ok());
            assert!(validate_url_shape(&shard, RemoteSource::GameBananaDownload, false).is_err());
            assert!(validate_url_shape(&shard, RemoteSource::Dropbox, true).is_err());
        }
        for url in [
            "https://filecache.gamebanana.com/mods/archive.zip",
            "https://filecachex.gamebanana.com/mods/archive.zip",
            "https://filecache31.evil.test/mods/archive.zip",
            "https://filecache31.gamebanana.com.evil.test/mods/archive.zip",
            "https://a.filecache31.gamebanana.com/mods/archive.zip",
            "http://filecache31.gamebanana.com/mods/archive.zip",
            "https://filecache31.gamebanana.com:8443/mods/archive.zip",
            "https://user:pass@filecache31.gamebanana.com/mods/archive.zip",
        ] {
            let url = reqwest::Url::parse(url).unwrap();
            assert!(validate_url_shape(&url, RemoteSource::GameBananaDownload, true).is_err());
        }
    }

    #[test]
    fn an_oversize_cache_is_not_read_or_trusted() {
        let dir = temp_dir("oversize-cache");
        let cache = dir.join("pinned.bin");
        std::fs::write(&cache, vec![0u8; 2048]).unwrap();
        assert!(read_file_capped(&cache, 1024).is_err());
        assert!(!cached_file_accepts_within(
            &dir,
            &cache,
            Verify::Magic(&[0]),
            1024
        ));
    }

    #[test]
    fn semantic_validation_evicts_a_valid_prefix_cache_and_refetches() {
        let dir = temp_dir("semantic-cache");
        let cache = dir.join("pinned.bin");
        std::fs::write(&cache, b"RIFFbroken").unwrap();
        let called = Cell::new(false);
        let bytes = download_pinned_with(
            &dir,
            "https://example.invalid/x",
            &cache,
            Verify::Magic(b"RIFF"),
            1024,
            |bytes| {
                (bytes == b"RIFFvalid")
                    .then_some(())
                    .ok_or_else(|| "bad wave".to_string())
            },
            |_, _| {
                called.set(true);
                Ok(b"RIFFvalid".to_vec())
            },
        )
        .unwrap();
        assert!(called.get());
        assert_eq!(bytes, b"RIFFvalid");
        assert_eq!(std::fs::read(cache).unwrap(), b"RIFFvalid");
    }

    #[test]
    fn a_verified_download_is_not_reported_successful_when_caching_fails() {
        let dir = temp_dir("cache-write-error");
        let parent_file = dir.join("not-a-directory");
        std::fs::write(&parent_file, b"occupied").unwrap();
        let cache = parent_file.join("pinned.bin");
        let err = download_pinned_with(
            &dir,
            "https://example.invalid/x",
            &cache,
            Verify::Magic(b"VTF\0"),
            1024,
            |_| Ok(()),
            |_, _| Ok(b"VTF\0fresh".to_vec()),
        )
        .unwrap_err();
        assert!(err.contains("Could not save"), "{err}");
    }

    #[test]
    fn a_linked_cache_directory_cannot_delete_or_replace_external_bytes() {
        let root = temp_dir("linked-cache-root");
        let victim = temp_dir("linked-cache-victim");
        let victim_file = victim.join("pinned.bin");
        std::fs::write(&victim_file, b"external bytes").unwrap();
        let linked_cache = root.join("cache");
        link_dir(&victim, &linked_cache);
        let cache = linked_cache.join("pinned.bin");

        let error = download_pinned_with(
            &root,
            "https://example.invalid/x",
            &cache,
            Verify::Magic(b"VTF\0"),
            1024,
            |_| Ok(()),
            |_, _| Ok(b"VTF\0fresh".to_vec()),
        )
        .unwrap_err();

        assert!(error.contains("safely replace"), "{error}");
        assert_eq!(std::fs::read(&victim_file).unwrap(), b"external bytes");
        unlink_dir(&linked_cache);
        std::fs::remove_dir_all(root).unwrap();
        std::fs::remove_dir_all(victim).unwrap();
    }

    #[test]
    fn streaming_file_sink_writes_flushes_and_enforces_byte_caps() {
        let dir = temp_dir("file-sink");
        let dest = dir.join("payload.bin");

        // 200 OK writes chunks cleanly to disk without filling state.body.
        let mut ok_state = TransferState {
            file_path: Some(dest.clone()),
            ..Default::default()
        };
        assert!(parse_header(&mut ok_state, b"HTTP/1.1 200 OK\r\n", 1024));
        assert!(parse_header(&mut ok_state, b"Content-Length: 10\r\n", 1024));
        assert!(write_transfer_chunk(&mut ok_state, b"hello ", 1024));
        assert!(write_transfer_chunk(&mut ok_state, b"disk", 1024));
        assert!(ok_state.body.is_empty());
        finish_transfer_file(&mut ok_state, reqwest::StatusCode::OK).unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), b"hello disk");

        // Redirects abort without opening or creating the file.
        let redir_dest = dir.join("redirect.bin");
        let mut redir_state = TransferState {
            file_path: Some(redir_dest.clone()),
            ..Default::default()
        };
        assert!(parse_header(
            &mut redir_state,
            b"HTTP/1.1 302 Found\r\n",
            1024
        ));
        assert!(parse_header(
            &mut redir_state,
            b"Location: https://filecache31.gamebanana.com/mods/x.rar\r\n",
            1024
        ));
        assert!(!write_transfer_chunk(&mut redir_state, b"ignored", 1024));
        assert!(redir_state.skip_body);
        assert!(!redir_dest.exists());

        // Streamed overrun past max_bytes deletes any partial file and formats GB limits.
        let big_limit = 4 * 1024 * MIB;
        let over_dest = dir.join("oversize.bin");
        let mut over_state = TransferState {
            file_path: Some(over_dest.clone()),
            ..Default::default()
        };
        assert!(parse_header(&mut over_state, b"HTTP/1.1 200 OK\r\n", 10));
        assert!(write_transfer_chunk(&mut over_state, b"123456", 10));
        assert!(!write_transfer_chunk(&mut over_state, b"78901", 10));
        assert!(over_state
            .abort_reason
            .as_deref()
            .unwrap()
            .contains("larger than"));
        cleanup_transfer_file(&mut over_state);
        assert!(!over_dest.exists());

        assert!(too_large(512 * MIB).contains("512 MB"));
        assert!(too_large(big_limit).contains("4 GB"));
        let mut header_check = TransferState::default();
        assert!(!parse_header(
            &mut header_check,
            format!("Content-Length: {}\r\n", big_limit + 1).as_bytes(),
            big_limit
        ));
        assert!(header_check.abort_reason.unwrap().contains("4 GB"));

        // Non-2xx status removes any partial file instead of leaving error HTML.
        let err_dest = dir.join("not-found.bin");
        let mut err_state = TransferState {
            file_path: Some(err_dest.clone()),
            status: Some(404),
            ..Default::default()
        };
        assert!(write_transfer_chunk(
            &mut err_state,
            b"<html>404</html>",
            1024
        ));
        finish_transfer_file(&mut err_state, reqwest::StatusCode::NOT_FOUND).unwrap();
        assert!(!err_dest.exists());

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn curl_transfer_succeeds_with_socket_fd_above_fd_setsize() {
        // Occupy >= 1024 file descriptors so every libcurl socket and wakeup
        // pipe sits above FD_SETSIZE. Without HAVE_POLL, libcurl fails in
        // curl_multi_poll with error 43 (CURLE_BAD_FUNCTION_ARGUMENT).
        let mut filler_fds = Vec::with_capacity(1050);
        for _ in 0..1050 {
            match std::fs::File::open("/dev/null") {
                Ok(file) => filler_fds.push(file),
                Err(err) if err.raw_os_error() == Some(24) => {
                    // EMFILE: container/runner soft RLIMIT_NOFILE is capped at <= 1024.
                    return;
                }
                Err(err) => {
                    panic!("open /dev/null above FD_SETSIZE for curl poll regression test: {err}");
                }
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let proxy = std::thread::spawn(move || {
            let mut stream = accept_within(&listener, Duration::from_secs(10))?;
            let request = read_connect(&mut stream);
            stream
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                .unwrap();
            Some(request)
        });

        let client = Client {
            connect_timeout: Duration::from_secs(2),
            total_timeout: Duration::from_secs(3),
            stall_timeout: STALL_TIMEOUT,
            idle: Arc::new(Mutex::new(Vec::new())),
            cancel: None,
            fixture: Some(FixtureTransport {
                addresses: vec!["1.1.1.1:443".parse().unwrap()],
                addresses_by_host: HashMap::new(),
                proxy: Some(format!("http://tester:pass@127.0.0.1:{port}")),
                no_proxy: Some(String::new()),
                ca_path: None,
            }),
        };
        let err = send_get(
            &client,
            "https://api.github.com/repos/o/r",
            RemoteSource::GitHubApi,
            None,
            1024,
        )
        .unwrap_err();
        let request = proxy
            .join()
            .unwrap()
            .unwrap_or_else(|| panic!("nothing reached the proxy: {err}"));
        drop(filler_fds);

        assert!(
            request.starts_with("CONNECT 1.1.1.1:443 HTTP/1.1\r\n"),
            "{request}"
        );
        assert_eq!(err, "The configured proxy refused the connection (502).");
    }

    #[test]
    fn progress_reporter_throttles_intermediate_chunks_and_flushes_completion() {
        let mut events = Vec::new();
        let mut callback = |progress: DownloadProgress| events.push(progress);
        let mut reporter = ProgressReporter::new(&mut callback);
        let start = Instant::now();

        reporter.report_at(start, 64, Some(500), false);
        reporter.report_at(start + Duration::from_millis(20), 128, Some(500), false);
        reporter.report_at(start + Duration::from_millis(80), 256, Some(500), false);
        reporter.report_at(start + Duration::from_millis(130), 320, Some(500), false);
        reporter.report_at(start + Duration::from_millis(140), 500, Some(500), false);
        reporter.report_at(start + Duration::from_millis(145), 500, Some(500), true);

        assert_eq!(
            events,
            vec![
                DownloadProgress {
                    downloaded: 64,
                    total: Some(500),
                },
                DownloadProgress {
                    downloaded: 320,
                    total: Some(500),
                },
                DownloadProgress {
                    downloaded: 500,
                    total: Some(500),
                },
                DownloadProgress {
                    downloaded: 500,
                    total: Some(500),
                },
            ]
        );
    }
}
