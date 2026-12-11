//! Network side of a scan: downloads pages and checks links. Runs in Rust,
//! so there are no browser cross-site limits and it can run for hours.

use serde::Serialize;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const MAX_HTML_BYTES: usize = 6 * 1024 * 1024;
/// The sign-in window uses the same name, so a site sees one browser, not two.
pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 SiteAccessibilityScanner/0.2";

/// One cookie as a Set-Cookie line, and the address it belongs to.
pub type CookieLine = (String, url::Url);

/// The downloader's cookies. Every scan starts with none; a scan that uses a saved
/// sign-in gets that one site's cookies put in. Swapped as a whole, never edited.
struct Cookies(RwLock<Arc<reqwest::cookie::Jar>>);

impl reqwest::cookie::CookieStore for Cookies {
    fn set_cookies(&self, headers: &mut dyn Iterator<Item = &reqwest::header::HeaderValue>, url: &url::Url) {
        self.0.read().unwrap().set_cookies(headers, url)
    }
    fn cookies(&self, url: &url::Url) -> Option<reqwest::header::HeaderValue> {
        self.0.read().unwrap().cookies(url)
    }
}

fn jar_of(cookies: &[CookieLine]) -> reqwest::cookie::Jar {
    let jar = reqwest::cookie::Jar::default();
    for (line, url) in cookies {
        jar.add_cookie_str(line, url);
    }
    jar
}

pub struct Net {
    client: reqwest::Client,
    cookies: Arc<Cookies>,
    /// Speed limit: the gap between two requests to the same site, and when each site's next may start.
    pace: Mutex<Pace>,
    waiting: Waiting,
}

struct Pace {
    gap: Duration,
    chosen: Duration,
    next: std::collections::HashMap<String, Instant>,
    /// Good answers in a row since the site last pushed back (to speed up again).
    good: u32,
}

/// Pages and style sheets waiting for their turn, per site. Link and file checks
/// only take a turn when none is waiting, so pages are never stuck behind them.
type Waiting = Arc<std::sync::Mutex<std::collections::HashMap<String, usize>>>;

/// Counts one waiting page until it is dropped (also when the request is given up).
struct InLine(Waiting, String);

impl InLine {
    fn new(w: &Waiting, host: &str) -> Self {
        *w.lock().unwrap().entry(host.to_string()).or_insert(0) += 1;
        InLine(w.clone(), host.to_string())
    }
}

impl Drop for InLine {
    fn drop(&mut self) {
        if let Some(n) = self.0.lock().unwrap().get_mut(&self.1) {
            *n = n.saturating_sub(1);
        }
    }
}

/// Who asks: a page (and its style sheets) goes first; link and file checks use the turns left over.
#[derive(Clone, Copy, PartialEq)]
enum Turn {
    Page,
    Spare,
}

/// After this many good answers in a row, a slowed-down scan speeds up one step.
const GOOD_TO_SPEED_UP: u32 = 20;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResult {
    pub status: u16,
    pub final_url: String,
    pub content_type: String,
    pub html: Option<String>,
    pub bytes: usize,
    pub error: Option<String>,
    /// Cookies the server set with this page, without their values:
    /// "name|secure|httponly|samesite=lax|persistent". Used by the privacy checks.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cookies: Vec<String>,
    /// How long the page took to download, in milliseconds: from asking the site to the last
    /// byte, without the time spent waiting for a turn under the speed limit. 0 = not timed.
    pub ms: u64,
}

/// Name and settings of each Set-Cookie header. The value is dropped on purpose.
fn cookie_facts(h: &reqwest::header::HeaderMap) -> Vec<String> {
    h.get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|c| {
            let mut parts = c.split(';');
            let name = parts.next()?.split('=').next()?.trim().to_string();
            if name.is_empty() {
                return None;
            }
            let mut out = vec![name];
            for a in parts {
                let a = a.trim().to_ascii_lowercase();
                if a == "secure" || a == "httponly" {
                    out.push(a);
                } else if a.starts_with("samesite=") {
                    out.push(a);
                } else if a.starts_with("expires=") || a.starts_with("max-age=") {
                    if !out.iter().any(|x| x == "persistent") {
                        out.push("persistent".into());
                    }
                }
            }
            Some(out.join("|"))
        })
        .collect()
}

#[derive(Serialize, Clone)]
pub struct LinkStatus {
    pub url: String,
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Net {
    pub fn new() -> Self {
        let cookies = Arc::new(Cookies(RwLock::new(Arc::new(reqwest::cookie::Jar::default()))));
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .cookie_provider(cookies.clone())
            .redirect(reqwest::redirect::Policy::limited(10))
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(90))
            .pool_max_idle_per_host(8)
            .build()
            .expect("http client");
        Net { client, cookies, pace: Mutex::new(Pace { gap: Duration::from_millis(1000), chosen: Duration::from_millis(1000), next: Default::default(), good: 0 }), waiting: Default::default() }
    }

    /// Throws away every cookie the downloader holds and starts again with these.
    pub fn set_cookies(&self, cookies: &[CookieLine]) {
        *self.cookies.0.write().unwrap() = Arc::new(jar_of(cookies));
    }

    /// Where one address ends up, and the answer code, for a visitor with exactly these
    /// cookies and no others. Does not touch the downloader's own cookies. None = no answer.
    pub async fn look(url: &str, cookies: &[CookieLine]) -> Option<(u16, String)> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .cookie_provider(Arc::new(jar_of(cookies)))
            .redirect(reqwest::redirect::Policy::limited(10))
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(30))
            .build()
            .ok()?;
        let r = client.get(url).header("accept", "text/html,application/xhtml+xml,*/*;q=0.8").send().await.ok()?;
        Some((r.status().as_u16(), r.url().to_string()))
    }

    /// Sets the speed limit in requests per second (e.g. 0.5, 1, 3, 8).
    pub async fn set_speed(&self, per_second: f64) {
        let gap = Duration::from_secs_f64(1.0 / per_second.clamp(0.1, 50.0));
        let mut p = self.pace.lock().await;
        p.gap = gap;
        p.chosen = gap;
        p.good = 0;
    }

    /// Waits for this request's turn under the speed limit. Each website has its own
    /// queue, so checking links to other sites does not slow down your own site's scan.
    async fn wait_turn(&self, url: &str, turn: Turn) {
        let host = url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        if turn == Turn::Page {
            let _in_line = InLine::new(&self.waiting, &host);
            let at = {
                let mut p = self.pace.lock().await;
                let now = Instant::now();
                let gap = p.gap;
                let slot = p.next.entry(host.clone()).or_insert(now);
                let at = if *slot > now { *slot } else { now };
                *slot = at + gap;
                at
            };
            tokio::time::sleep_until(at.into()).await;
            return;
        }
        // A spare turn: only when the site's line is empty and no page is waiting. It never
        // books a turn ahead, so a page that comes along later goes first.
        loop {
            let pause = {
                let mut p = self.pace.lock().await;
                let now = Instant::now();
                let gap = p.gap;
                let busy = self.waiting.lock().unwrap().get(&host).copied().unwrap_or(0) > 0;
                let slot = p.next.entry(host.clone()).or_insert(now);
                if !busy && *slot <= now {
                    *slot = now + gap;
                    return;
                }
                if *slot > now { (*slot - now).min(Duration::from_millis(250)) } else { Duration::from_millis(100) }
            };
            tokio::time::sleep(pause).await;
        }
    }

    /// The site pushed back: slow everything down (up to one request every 10 seconds).
    async fn slow_down(&self) {
        let mut p = self.pace.lock().await;
        p.gap = (p.gap * 2).clamp(Duration::from_secs(2), Duration::from_secs(10));
        p.good = 0;
    }

    /// The cookies a page's answer sets, read from its headers with one plain request.
    /// The browser engine cannot tell a cookie sent without SameSite from one sent with
    /// "Lax", so browser.rs asks here once, for the first page of a scan. Empty if the site
    /// does not answer the plain downloader.
    pub async fn header_cookies(&self, url: &str) -> Vec<String> {
        let ask = self.client.get(url).header("accept", "text/html,application/xhtml+xml,*/*;q=0.8").timeout(Duration::from_secs(10)).send();
        match ask.await {
            Ok(r) if r.status().is_success() => cookie_facts(r.headers()),
            _ => vec![],
        }
    }

    /// For the browser-engine downloader (browser.rs), which keeps to the same speed limit:
    /// wait for a turn, report a push-back, report a good answer.
    pub async fn turn(&self, url: &str, spare: bool) {
        self.wait_turn(url, if spare { Turn::Spare } else { Turn::Page }).await;
    }

    pub async fn pushed_back(&self, url: &str, pause: Duration) {
        self.hold_site(url, pause).await;
    }

    pub async fn answered_well(&self) {
        self.went_well().await;
    }

    /// The site asked for a break: slow down, and send it nothing at all for `pause`.
    async fn hold_site(&self, url: &str, pause: Duration) {
        self.slow_down().await;
        let host = url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default();
        let mut p = self.pace.lock().await;
        let until = Instant::now() + pause;
        let slot = p.next.entry(host).or_insert(until);
        if *slot < until {
            *slot = until;
        }
    }

    /// A good answer. After enough in a row, a slowed-down scan goes back toward the chosen speed.
    async fn went_well(&self) {
        let mut p = self.pace.lock().await;
        if p.gap <= p.chosen {
            return;
        }
        p.good += 1;
        if p.good >= GOOD_TO_SPEED_UP {
            p.good = 0;
            p.gap = (p.gap / 2).max(p.chosen);
        }
    }

    /// Current gap between requests, so the screen can say when the scanner slowed itself down.
    pub async fn current_gap_ms(&self) -> (u64, u64) {
        let p = self.pace.lock().await;
        (p.gap.as_millis() as u64, p.chosen.as_millis() as u64)
    }

    /// Sends a request, waiting and retrying when the server says "too many requests".
    async fn send(&self, method: reqwest::Method, url: &str, turn: Turn) -> Result<reqwest::Response, String> {
        self.send_timed(method, url, turn).await.map(|(r, _)| r)
    }

    /// The same, and when the answer that is returned was asked for (after its turn under the
    /// speed limit, so the waiting does not count as the site's time).
    async fn send_timed(&self, method: reqwest::Method, url: &str, turn: Turn) -> Result<(reqwest::Response, Instant), String> {
        let mut wait = 5u64;
        for attempt in 0..4 {
            self.wait_turn(url, turn).await;
            let asked = Instant::now();
            let res = self
                .client
                .request(method.clone(), url)
                .header("accept", "text/html,application/xhtml+xml,*/*;q=0.8")
                .send()
                .await;
            match res {
                Ok(r) if (r.status().as_u16() == 429 || r.status().as_u16() == 503) && attempt < 3 => {
                    let after = r
                        .headers()
                        .get("retry-after")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|v| v.trim().parse::<u64>().ok())
                        .unwrap_or(wait)
                        .min(300);
                    // The whole site waits, not just this request: asking for other pages and
                    // files in the meantime keeps the site saying "too many requests".
                    self.hold_site(url, Duration::from_secs(after)).await;
                    wait *= 3;
                }
                Ok(r) => {
                    if r.status().as_u16() != 429 && r.status().as_u16() != 503 {
                        self.went_well().await;
                    }
                    return Ok((r, asked));
                }
                Err(e) if attempt < 1 && (e.is_timeout() || e.is_connect()) => {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
                Err(e) => return Err(short_error(&e)),
            }
        }
        Err("server kept saying it was busy".into())
    }

    /// Downloads a file as bytes (a linked PDF). None if it fails or is over 20 MB.
    pub async fn fetch_bytes(&self, url: &str) -> Option<Vec<u8>> {
        const MAX: usize = 20 * 1024 * 1024;
        let mut r = self.send(reqwest::Method::GET, url, Turn::Spare).await.ok()?;
        if !r.status().is_success() || r.content_length().map_or(false, |n| n > MAX as u64) {
            return None;
        }
        // Read piece by piece and stop at the limit: a server may not say how big the file is.
        let mut body: Vec<u8> = Vec::new();
        while let Some(piece) = r.chunk().await.ok()? {
            if body.len() + piece.len() > MAX {
                return None;
            }
            body.extend_from_slice(&piece);
        }
        Some(body)
    }

    /// Downloads a style sheet (or other small text file). None if it fails or is huge.
    /// `spare`: a file the pages need not wait for (robots.txt, a sitemap) uses the turns left over.
    pub async fn fetch_text(&self, url: &str, spare: bool) -> Option<String> {
        let r = self.send(reqwest::Method::GET, url, if spare { Turn::Spare } else { Turn::Page }).await.ok()?;
        if !r.status().is_success() {
            return None;
        }
        let text = r.text().await.ok()?;
        (text.len() <= 3 * 1024 * 1024).then_some(text)
    }

    pub async fn fetch_page(&self, url: &str) -> FetchResult {
        match self.send_timed(reqwest::Method::GET, url, Turn::Page).await {
            Err(error) => FetchResult { status: 0, final_url: url.into(), content_type: String::new(), html: None, bytes: 0, error: Some(error), cookies: vec![], ms: 0 },
            Ok((r, asked)) => {
                let status = r.status().as_u16();
                let final_url = r.url().to_string();
                let cookies = cookie_facts(r.headers());
                let content_type = r
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_string();
                let is_html = content_type.contains("html") || content_type.is_empty();
                if !is_html {
                    return FetchResult { status, final_url, content_type, html: None, bytes: 0, error: None, cookies, ms: asked.elapsed().as_millis() as u64 };
                }
                match r.text().await {
                    Ok(mut text) => {
                        let bytes = text.len();
                        if text.len() > MAX_HTML_BYTES {
                            let mut cut = MAX_HTML_BYTES;
                            while !text.is_char_boundary(cut) {
                                cut -= 1;
                            }
                            text.truncate(cut);
                        }
                        FetchResult { status, final_url, content_type, html: Some(text), bytes, error: None, cookies, ms: asked.elapsed().as_millis() as u64 }
                    }
                    Err(e) => FetchResult { status, final_url, content_type, html: None, bytes: 0, error: Some(short_error(&e)), cookies, ms: 0 },
                }
            }
        }
    }

    pub async fn probe(&self, url: &str) -> LinkStatus {
        let mut last_note = None;
        for method in [reqwest::Method::HEAD, reqwest::Method::GET] {
            match self.send(method.clone(), url, Turn::Spare).await {
                Ok(r) => {
                    let s = r.status().as_u16();
                    // Many servers refuse HEAD; ask again with GET before calling it broken.
                    if method == reqwest::Method::HEAD && s >= 400 {
                        continue;
                    }
                    if s == 403 || s == 999 || s == 429 {
                        return LinkStatus { url: url.into(), status: 200, note: Some(format!("answered {s} (blocks link checkers)")) };
                    }
                    return LinkStatus { url: url.into(), status: s, note: None };
                }
                Err(e) => last_note = Some(e),
            }
        }
        LinkStatus { url: url.into(), status: 0, note: last_note.or(Some("could not connect".into())) }
    }
}

fn short_error(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "timed out".into()
    } else if e.is_connect() {
        "could not connect".into()
    } else if e.is_redirect() {
        "too many redirects".into()
    } else {
        let s = e.to_string();
        s.chars().take(160).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SITE: &str = "https://example.com/";

    /// Link checks never hold up a page: a page asked for later still goes next.
    #[tokio::test]
    async fn pages_go_before_link_checks() {
        let net = Arc::new(Net::new());
        net.set_speed(5.0).await; // one request every 200 ms
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut jobs = Vec::new();
        for i in 0..6 {
            let (net, order) = (net.clone(), order.clone());
            jobs.push(tokio::spawn(async move {
                net.wait_turn(&format!("{SITE}file{i}.jpg"), Turn::Spare).await;
                order.lock().unwrap().push(format!("link{i}"));
            }));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let (n, o) = (net.clone(), order.clone());
        jobs.push(tokio::spawn(async move {
            n.wait_turn(&format!("{SITE}page"), Turn::Page).await;
            o.lock().unwrap().push("page".into());
        }));
        for j in jobs {
            j.await.unwrap();
        }
        let order = order.lock().unwrap().clone();
        let at = order.iter().position(|x| x == "page").unwrap();
        assert!(at <= 1, "the page had to wait behind link checks: {order:?}");
    }

    /// "Too many requests" pauses the whole site: pages and link checks both wait.
    #[tokio::test]
    async fn a_push_back_pauses_the_whole_site() {
        let net = Net::new();
        net.set_speed(20.0).await;
        net.hold_site(SITE, Duration::from_millis(600)).await;
        let t = Instant::now();
        net.wait_turn(&format!("{SITE}file.jpg"), Turn::Spare).await;
        assert!(t.elapsed() >= Duration::from_millis(550), "a link check went during the pause");
        let t = Instant::now();
        net.wait_turn("https://other.example.org/", Turn::Page).await;
        assert!(t.elapsed() < Duration::from_millis(100), "another website had to wait too");
    }

    /// After the site pushes back, enough good answers bring the chosen speed back.
    #[tokio::test]
    async fn speeds_up_again_after_a_push_back() {
        let net = Net::new();
        net.set_speed(1.0).await;
        net.slow_down().await;
        net.slow_down().await;
        assert_eq!(net.current_gap_ms().await.0, 4000);
        for _ in 0..GOOD_TO_SPEED_UP {
            net.went_well().await;
        }
        assert_eq!(net.current_gap_ms().await.0, 2000);
        for _ in 0..GOOD_TO_SPEED_UP {
            net.went_well().await;
        }
        assert_eq!(net.current_gap_ms().await.0, 1000);
        for _ in 0..GOOD_TO_SPEED_UP * 3 {
            net.went_well().await;
        }
        assert_eq!(net.current_gap_ms().await.0, 1000, "never faster than the chosen speed");
    }
}
