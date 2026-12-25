//! Requests to calendar servers: one HTTP client per server (its TLS
//! checks and pin, no cookies, redirects followed here so a login never
//! leaves the server's hosts), failures as [`MailServerError`]s, looking for
//! a server without a login ([`probe`]), and the walk from an address to the
//! user's principal and calendar home, which takes the login only as far as
//! [`Reach`] allows.

use std::time::Duration;

use reqwest::Method;
use reqwest::header::{AUTHORIZATION, HeaderName, HeaderValue, LOCATION};
use url::{Host, Url};

use super::dav::{self, CALDAV, CARDDAV, DAV};
use super::{Login, basic_authorization};
use crate::imap::discover::registrable;
use crate::imap::tls::Seen;
use crate::imap::{ErrorKind, Imap, MailServerError, ServerRole};

/// The most redirects one request follows.
const MAX_REDIRECTS: usize = 5;

/// An HTTP client with these TLS settings: no redirects of its own (see
/// [`send`]), a connect timeout, the app's user agent.
pub fn client(mut config: rustls::ClientConfig) -> Result<reqwest::Client, MailServerError> {
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    reqwest::Client::builder()
        .tls_backend_preconfigured(config)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(120))
        .user_agent(concat!("action0/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| MailServerError::tls(error.to_string()).on(ServerRole::Caldav))
}

/// A URL's origin as kept in a server's hosts: `https://host:443`.
pub fn origin(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    let port = url.port_or_known_default()?;
    Some(format!(
        "{}://{}:{port}",
        url.scheme(),
        host.to_ascii_lowercase()
    ))
}

/// True if `url` is on one of `hosts` (and is a web address at all).
pub fn allowed(url: &Url, hosts: &[String]) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && origin(url).is_some_and(|origin| hosts.contains(&origin))
}

/// True if both hosts belong to the same owner, as far as names tell: the
/// same address, or names under the same registered domain.
pub fn same_site(a: &Url, b: &Url) -> bool {
    match (a.host(), b.host()) {
        (Some(Host::Domain(a)), Some(Host::Domain(b))) => {
            a.eq_ignore_ascii_case(b) || (a.contains('.') && registrable(a) == registrable(b))
        }
        (a, b) => a.is_some() && a == b,
    }
}

/// How far a login may go while a server is looked for. The server says
/// itself where the user's calendars are, so without a limit it could send
/// the password anywhere: it stays on the domain of the address the user
/// chose (and those they agreed to), and encrypted.
#[derive(Clone, Debug)]
pub struct Reach {
    start: Url,
    agreed: Vec<Url>,
}

impl Reach {
    /// From `start`; `agreed`: names of other hosts the user agreed to.
    pub fn new(start: &Url, agreed: &[String]) -> Self {
        Self {
            start: start.clone(),
            agreed: agreed
                .iter()
                .filter_map(|host| Url::parse(&format!("https://{host}/")).ok())
                .collect(),
        }
    }

    /// Whether the login may go to `url`. Without encryption only where the
    /// user said so: at the very address they typed.
    pub fn permits(&self, url: &Url) -> bool {
        if !url.username().is_empty() || url.password().is_some() {
            return false;
        }
        match url.scheme() {
            "https" => {
                same_site(url, &self.start) || self.agreed.iter().any(|host| same_site(url, host))
            }
            "http" => origin(url) == origin(&self.start),
            _ => false,
        }
    }

    /// Fails for an address the login may not go to.
    fn check(&self, url: &Url) -> Result<(), MailServerError> {
        if self.permits(url) {
            return Ok(());
        }
        let error = match url.host_str() {
            Some(host) if url.scheme() == "https" => MailServerError {
                host: Some(host.to_string()),
                ..MailServerError::new(
                    ErrorKind::Elsewhere,
                    format!("The calendar server leads to {host}."),
                )
            },
            _ => MailServerError::tls(format!(
                "The calendar server leads to an address without encryption ({url})."
            )),
        };
        Err(error.on(ServerRole::Caldav))
    }
}

/// An address a server names, seen from `base`. Servers behind a proxy often
/// say `http://` for themselves: on the same host, that means `https`.
fn named(base: &Url, href: &str) -> Option<Url> {
    let mut url = base.join(href).ok()?;
    if base.scheme() == "https" && url.scheme() == "http" && url.host() == base.host() {
        url.set_scheme("https").ok()?;
    }
    Some(url)
}

/// A request as the UI (or the walk) makes it.
pub struct Outgoing {
    pub method: Method,
    pub url: Url,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// A server's answer.
#[derive(Debug)]
pub struct Answer {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    /// Where it came from, after redirects.
    pub url: Url,
    pub body: Vec<u8>,
}

impl Answer {
    /// A header's value (the first, by lower-case name).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

/// Headers the UI may not set: the login is ours, the rest is the client's.
fn ours(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization"
            | "cookie"
            | "host"
            | "content-length"
            | "connection"
            | "proxy-authorization"
    )
}

/// Sends `outgoing` with `authorization`, following redirects to where
/// `follow` allows (never from https to http); a redirect elsewhere comes
/// back as it is. Fails only without an answer.
pub async fn send(
    http: &reqwest::Client,
    seen: &Seen,
    outgoing: &Outgoing,
    authorization: Option<&str>,
    follow: &(dyn Fn(&Url) -> bool + Sync),
) -> Result<Answer, MailServerError> {
    let mut method = outgoing.method.clone();
    let mut url = outgoing.url.clone();
    let mut body = outgoing.body.clone();
    for _ in 0..=MAX_REDIRECTS {
        let mut request = http.request(method.clone(), url.clone());
        for (name, value) in &outgoing.headers {
            if ours(name) {
                continue;
            }
            if let (Ok(name), Ok(value)) = (
                HeaderName::from_bytes(name.as_bytes()),
                HeaderValue::from_str(value),
            ) {
                request = request.header(name, value);
            }
        }
        if let Some(authorization) = authorization {
            request = request.header(AUTHORIZATION, authorization);
        }
        if !body.is_empty() {
            request = request.body(body.clone());
        }
        let response = request
            .send()
            .await
            .map_err(|error| transport_error(&error, seen))?;
        let status = response.status();
        let next = status
            .is_redirection()
            .then(|| response.headers().get(LOCATION))
            .flatten()
            .and_then(|location| location.to_str().ok())
            .and_then(|location| url.join(location).ok())
            .filter(|next| !(url.scheme() == "https" && next.scheme() != "https"))
            .filter(|next| follow(next));
        if let Some(next) = next {
            if status == reqwest::StatusCode::SEE_OTHER {
                method = Method::GET;
                body.clear();
            }
            url = next;
            continue;
        }
        let headers = response
            .headers()
            .iter()
            .filter_map(|(name, value)| {
                value
                    .to_str()
                    .ok()
                    .map(|value| (name.as_str().to_string(), value.to_string()))
            })
            .collect();
        let body = response
            .bytes()
            .await
            .map_err(|error| transport_error(&error, seen))?;
        return Ok(Answer {
            status: status.as_u16(),
            status_text: status.canonical_reason().unwrap_or_default().to_string(),
            headers,
            url,
            body: body.to_vec(),
        });
    }
    Err(MailServerError::server("The server redirected too often.").on(ServerRole::Caldav))
}

/// A request that got no answer: a refused certificate (with its
/// details), a failed TLS handshake, or no connection.
pub fn transport_error(error: &reqwest::Error, seen: &Seen) -> MailServerError {
    if let Some(refusal) = seen.refusal(ServerRole::Caldav) {
        return refusal;
    }
    let mut detail = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        detail.push_str(": ");
        detail.push_str(&inner.to_string());
        source = inner.source();
    }
    let error = if error.is_timeout() {
        MailServerError::unreachable("The calendar server didn't answer in time.")
    } else if detail.contains("certificate")
        || detail.contains("tls")
        || detail.contains("TLS")
        || detail.contains("handshake")
    {
        MailServerError::tls(format!("TLS didn't work out: {detail}"))
    } else {
        MailServerError::unreachable(format!("No connection to the calendar server: {detail}"))
    };
    error.on(ServerRole::Caldav)
}

/// The login of a request, and renewing it once when it's a token.
pub struct Authorizer<'a> {
    source: Source<'a>,
    current: Option<(String, bool)>,
    renewed: bool,
}

enum Source<'a> {
    Fixed(String),
    Mail { imap: &'a Imap, key: &'a str },
}

impl<'a> Authorizer<'a> {
    /// For a server's login; the mail account's comes from `imap`.
    pub fn new(imap: &'a Imap, key: &'a str, login: &Login) -> Self {
        Self {
            source: match login {
                Login::SameAsMail => Source::Mail { imap, key },
                Login::Password { username, password } => {
                    Source::Fixed(basic_authorization(username, password))
                }
            },
            current: None,
            renewed: false,
        }
    }

    /// The `Authorization` value.
    pub async fn header(&mut self) -> Result<String, MailServerError> {
        if let Some((header, _)) = &self.current {
            return Ok(header.clone());
        }
        let current = match &self.source {
            Source::Fixed(header) => (header.clone(), false),
            Source::Mail { imap, key } => imap.http_authorization(key, false).await?,
        };
        self.current = Some(current.clone());
        Ok(current.0)
    }

    /// Renews a token that was refused, once; false if there's nothing to
    /// renew (a password: the refusal stands).
    pub async fn renew(&mut self) -> Result<bool, MailServerError> {
        let token = matches!(&self.current, Some((_, true)));
        let Source::Mail { imap, key } = &self.source else {
            return Ok(false);
        };
        if !token || self.renewed {
            return Ok(false);
        }
        self.renewed = true;
        self.current = Some(imap.http_authorization(key, true).await?);
        Ok(true)
    }
}

/// Where a user's calendars are.
#[derive(Debug, PartialEq)]
pub struct Found {
    pub principal: String,
    pub home: String,
    pub address: Option<String>,
    /// The address book home (CardDAV `addressbook-home-set`), if the
    /// principal has one.
    pub contacts: Option<String>,
    /// The origins the walk ended up on (where the login may go later).
    pub hosts: Vec<String>,
    pub scheduling: bool,
}

/// Where a user's address books are.
#[derive(Debug, PartialEq)]
pub struct FoundContacts {
    /// The address book home.
    pub home: String,
    /// The origins the walk ended up on.
    pub hosts: Vec<String>,
}

/// The addresses one candidate is tried at: a bare server also at its
/// `/.well-known/caldav` (first: that's where servers say where they are).
fn starts(candidate: &str) -> Vec<Url> {
    starts_at(candidate, "/.well-known/caldav")
}

/// [`starts`], with the `.well-known` path of the service looked for.
fn starts_at(candidate: &str, well_known: &str) -> Vec<Url> {
    let Ok(mut url) = Url::parse(candidate.trim()) else {
        return Vec::new();
    };
    if !matches!(url.scheme(), "https" | "http") {
        return Vec::new();
    }
    // The login is typed in its own fields.
    let _ = url.set_username("");
    let _ = url.set_password(None);
    if url.path() == "/" || url.path().is_empty() {
        let mut known = url.clone();
        known.set_path(well_known);
        known.set_query(None);
        return vec![known, url];
    }
    vec![url]
}

/// How telling an error is when no address worked: a certificate to decide
/// on first, then a refused login, then the rest.
fn rank(error: &MailServerError) -> u8 {
    match error.kind {
        ErrorKind::Untrusted => 0,
        ErrorKind::Elsewhere => 1,
        ErrorKind::Auth => 2,
        ErrorKind::Tls => 3,
        ErrorKind::Unreachable => 4,
        _ => 5,
    }
}

/// Where a calendar server answers at `candidate`, found without a login:
/// it asks for one, or says at once what it knows. `None` if nothing there
/// is one. Redirects are followed anywhere (from `https` only to `https`),
/// since nothing secret goes along.
pub async fn probe(
    http: &reqwest::Client,
    seen: &Seen,
    candidate: &str,
) -> Result<Option<Url>, MailServerError> {
    let mut failure = None;
    for start in starts(candidate) {
        let outgoing = propfind_request(start, &[(DAV, "current-user-principal")]);
        match send(http, seen, &outgoing, None, &|_| true).await {
            Ok(answer) if matches!(answer.status, 207 | 401) => return Ok(Some(answer.url)),
            Ok(_) => {}
            Err(error) => failure = Some(error),
        }
    }
    failure.map_or(Ok(None), Err)
}

/// Looks for the user's calendar home at `address` with the login: PROPFIND
/// `current-user-principal`, then the principal's `calendar-home-set` and
/// `calendar-user-address-set`, then OPTIONS on the home for scheduling.
/// The login goes only to the address's domain and the `agreed` hosts.
/// Fails with the most telling error.
pub async fn find(
    http: &reqwest::Client,
    seen: &Seen,
    address: &str,
    agreed: &[String],
    authorizer: &mut Authorizer<'_>,
) -> Result<Found, MailServerError> {
    let mut best: Option<MailServerError> = None;
    for start in starts(address) {
        let reach = Reach::new(&start, agreed);
        match walk(http, seen, start, &reach, authorizer).await {
            Ok(found) => return Ok(found),
            Err(error) => {
                if best.as_ref().is_none_or(|best| rank(&error) < rank(best)) {
                    best = Some(error);
                }
            }
        }
    }
    Err(best
        .unwrap_or_else(|| {
            MailServerError::not_found("No calendar server answered at this address.")
        })
        .on(ServerRole::Caldav))
}

/// A PROPFIND (Depth 0) for `props`.
fn propfind_request(url: Url, props: &[(&str, &str)]) -> Outgoing {
    Outgoing {
        method: Method::from_bytes(b"PROPFIND").expect("a method"),
        url,
        headers: vec![
            ("Depth".into(), "0".into()),
            (
                "Content-Type".into(),
                "application/xml; charset=utf-8".into(),
            ),
        ],
        body: dav::propfind(props).into_bytes(),
    }
}

/// A PROPFIND (Depth 0) with the login, renewing a refused token once.
/// Fails if it would have to leave `reach`.
async fn propfind(
    http: &reqwest::Client,
    seen: &Seen,
    url: Url,
    props: &[(&str, &str)],
    reach: &Reach,
    authorizer: &mut Authorizer<'_>,
) -> Result<Answer, MailServerError> {
    reach.check(&url)?;
    let outgoing = propfind_request(url, props);
    let follow = |next: &Url| reach.permits(next);
    let authorization = authorizer.header().await?;
    let mut answer = send(http, seen, &outgoing, Some(&authorization), &follow).await?;
    if answer.status == 401 && authorizer.renew().await? {
        let authorization = authorizer.header().await?;
        answer = send(http, seen, &outgoing, Some(&authorization), &follow).await?;
    }
    // A redirect that wasn't followed: say where it leads.
    if (300..400).contains(&answer.status)
        && let Some(next) = answer
            .header("location")
            .and_then(|location| answer.url.join(location).ok())
    {
        reach.check(&next)?;
    }
    Ok(answer)
}

/// Fails for answers that aren't a `multistatus`.
fn multistatus(answer: &Answer) -> Result<String, MailServerError> {
    match answer.status {
        207 => Ok(answer.text()),
        401 | 403 => Err(MailServerError::auth(
            "The calendar server refused the login.",
        )),
        status => Err(MailServerError::not_found(format!(
            "No calendar server at {} (HTTP {status}).",
            answer.url
        ))),
    }
}

async fn walk(
    http: &reqwest::Client,
    seen: &Seen,
    start: Url,
    reach: &Reach,
    authorizer: &mut Authorizer<'_>,
) -> Result<Found, MailServerError> {
    let answer = propfind(
        http,
        seen,
        start,
        &[(DAV, "current-user-principal")],
        reach,
        authorizer,
    )
    .await?;
    let xml = multistatus(&answer)?;
    // No principal said: the address may be the principal itself.
    let principal = match dav::hrefs(&xml, DAV, "current-user-principal").first() {
        Some(href) => named(&answer.url, href)
            .ok_or_else(|| MailServerError::server("The server named no usable principal."))?,
        None => answer.url.clone(),
    };

    let props = propfind(
        http,
        seen,
        principal.clone(),
        &[
            (CALDAV, "calendar-home-set"),
            (CALDAV, "calendar-user-address-set"),
            (CARDDAV, "addressbook-home-set"),
            (DAV, "displayname"),
        ],
        reach,
        authorizer,
    )
    .await?;
    let xml = multistatus(&props)?;
    let principal = props.url.clone();
    let home = dav::hrefs(&xml, CALDAV, "calendar-home-set")
        .first()
        .and_then(|href| named(&principal, href))
        .ok_or_else(|| MailServerError::not_found(format!("{} has no calendars.", answer.url)))?;
    reach.check(&home)?;
    // Address books elsewhere aren't worth asking about.
    let contacts = dav::hrefs(&xml, CARDDAV, "addressbook-home-set")
        .first()
        .and_then(|href| named(&principal, href))
        .filter(|url| reach.permits(url));
    let addresses = dav::hrefs(&xml, CALDAV, "calendar-user-address-set");
    let address = addresses
        .iter()
        .find_map(|href| {
            href.get(..7)
                .filter(|scheme| scheme.eq_ignore_ascii_case("mailto:"))
                .map(|_| href[7..].trim().to_string())
        })
        .filter(|address| !address.is_empty());

    let options = Outgoing {
        method: Method::OPTIONS,
        url: home.clone(),
        headers: Vec::new(),
        body: Vec::new(),
    };
    let authorization = authorizer.header().await?;
    let scheduling = send(http, seen, &options, Some(&authorization), &|_| false)
        .await
        .ok()
        .and_then(|answer| answer.header("dav").map(str::to_ascii_lowercase))
        .is_some_and(|dav| {
            dav.split(',')
                .any(|item| item.trim() == "calendar-auto-schedule")
        });

    let mut hosts = Vec::new();
    for url in [&answer.url, &principal, &home]
        .into_iter()
        .chain(contacts.as_ref())
    {
        add_origin(&mut hosts, url);
    }
    Ok(Found {
        principal: principal.to_string(),
        home: home.to_string(),
        address,
        contacts: contacts.map(|url| url.to_string()),
        hosts,
        scheduling,
    })
}

fn add_origin(hosts: &mut Vec<String>, url: &Url) {
    if let Some(origin) = origin(url)
        && !hosts.contains(&origin)
    {
        hosts.push(origin);
    }
}

/// Looks for the user's address books with the login: at `principal`
/// (the calendar server's), then at each of `candidates` (a provider's
/// contacts server, from `current-user-principal`). The login stays on the
/// domain of each. Nothing found, or any failure: `None` (contacts never
/// stand in the way of the calendars).
pub async fn find_contacts(
    http: &reqwest::Client,
    seen: &Seen,
    principal: Option<Url>,
    candidates: &[String],
    authorizer: &mut Authorizer<'_>,
) -> Option<FoundContacts> {
    if let Some(principal) = principal {
        let reach = Reach::new(&principal, &[]);
        if let Some(found) = contacts_at(http, seen, principal, &reach, authorizer).await {
            return Some(found);
        }
    }
    for start in candidates
        .iter()
        .flat_map(|candidate| starts_at(candidate, "/.well-known/carddav"))
    {
        let reach = Reach::new(&start, &[]);
        let Ok(answer) = propfind(
            http,
            seen,
            start,
            &[(DAV, "current-user-principal")],
            &reach,
            authorizer,
        )
        .await
        else {
            continue;
        };
        let Ok(xml) = multistatus(&answer) else {
            continue;
        };
        let principal = match dav::hrefs(&xml, DAV, "current-user-principal").first() {
            Some(href) => match named(&answer.url, href) {
                Some(url) => url,
                None => continue,
            },
            None => answer.url.clone(),
        };
        if let Some(mut found) = contacts_at(http, seen, principal, &reach, authorizer).await {
            if let Some(origin) = origin(&answer.url)
                && !found.hosts.contains(&origin)
            {
                found.hosts.insert(0, origin);
            }
            return Some(found);
        }
    }
    None
}

/// A principal's address book home, if it names one.
async fn contacts_at(
    http: &reqwest::Client,
    seen: &Seen,
    principal: Url,
    reach: &Reach,
    authorizer: &mut Authorizer<'_>,
) -> Option<FoundContacts> {
    let answer = propfind(
        http,
        seen,
        principal,
        &[(CARDDAV, "addressbook-home-set")],
        reach,
        authorizer,
    )
    .await
    .ok()?;
    let xml = multistatus(&answer).ok()?;
    let home = dav::hrefs(&xml, CARDDAV, "addressbook-home-set")
        .first()
        .and_then(|href| named(&answer.url, href))
        .filter(|url| reach.permits(url))?;
    let mut hosts = Vec::new();
    add_origin(&mut hosts, &answer.url);
    add_origin(&mut hosts, &home);
    Some(FoundContacts {
        home: home.to_string(),
        hosts,
    })
}
