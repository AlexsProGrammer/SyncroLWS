//! Title, description and icon of a web page, for bookmarks.
//!
//! The address comes from the user or from synced data, so requests are limited:
//! only http and https, never to this computer or a private network (also not
//! through a name or a redirect), with a time and a size limit and no cookies.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::{redirect, Url};
use serde::Serialize;

const TIMEOUT: Duration = Duration::from_secs(8);
const MAX_PAGE: usize = 512 * 1024;
const MAX_ICON: usize = 200 * 1024;
const MAX_REDIRECTS: usize = 5;

#[derive(Serialize, Default)]
pub struct PageInfo {
    pub title: String,
    pub description: String,
    pub icon: Option<Icon>,
}

#[derive(Serialize)]
pub struct Icon {
    pub mime_type: &'static str,
    /// Base64.
    pub data: String,
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || a == 0
        || a >= 240
        || (a == 100 && (64..128).contains(&b)) // shared address space
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (b == 18 || b == 19))) // benchmarking
}

fn public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return public_v4(v4);
    }
    let first = ip.segments()[0];
    // Only global unicast (2000::/3), without the ranges that carry an IPv4 address.
    (first & 0xe000) == 0x2000 && first != 0x2002 && !(first == 0x2001 && ip.segments()[1] == 0)
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => public_v6(ip),
    }
}

/// Names that lead to a private address are refused when connecting.
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let found: Vec<SocketAddr> = tauri::async_runtime::spawn_blocking(move || {
                (host.as_str(), 0)
                    .to_socket_addrs()
                    .map(|addresses| addresses.collect::<Vec<_>>())
            })
            .await??;
            let public: Vec<SocketAddr> = found.into_iter().filter(|a| is_public(a.ip())).collect();
            if public.is_empty() {
                return Err("the address is not in the public internet".into());
            }
            Ok(Box::new(public.into_iter()) as Addrs)
        })
    }
}

/// Written-out addresses do not go through the resolver, so they are checked here.
fn allowed(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    match host.trim_matches(['[', ']']).parse::<IpAddr>() {
        Ok(ip) => is_public(ip),
        Err(_) => !host.eq_ignore_ascii_case("localhost"),
    }
}

/// The body of `url`, following redirects; `None` if it cannot be had. A body
/// over `max` bytes is cut off if `cut`, and refused otherwise.
async fn get(client: &reqwest::Client, mut url: Url, max: usize, cut: bool) -> Option<(Url, Vec<u8>)> {
    for _ in 0..=MAX_REDIRECTS {
        if !allowed(&url) {
            return None;
        }
        let mut response = client.get(url.clone()).send().await.ok()?;
        if response.status().is_redirection() {
            let target = response.headers().get("location")?.to_str().ok()?;
            url = url.join(target).ok()?;
            continue;
        }
        if !response.status().is_success() {
            return None;
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            body.extend_from_slice(&chunk);
            if body.len() > max {
                if !cut {
                    return None;
                }
                body.truncate(max);
                break;
            }
        }
        return Some((url, body));
    }
    None
}

fn decode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        let found = rest.find(';').filter(|end| *end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                _ => name
                    .strip_prefix("#x")
                    .and_then(|n| u32::from_str_radix(n, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|n| n.parse().ok()))
                    .and_then(char::from_u32),
            };
            c.map(|c| (c, end))
        });
        match found {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The value of an attribute in the inside of a tag.
fn attribute(tag: &str, wanted: &str) -> Option<String> {
    let mut rest = tag;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '/');
        if rest.is_empty() {
            return None;
        }
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '=')
            .unwrap_or(rest.len());
        let (name, after) = rest.split_at(end.max(1).min(rest.len()));
        rest = after.trim_start();
        let mut value = "";
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start();
            match after.chars().next() {
                Some(quote @ ('"' | '\'')) => {
                    let inner = &after[1..];
                    let close = inner.find(quote).unwrap_or(inner.len());
                    value = &inner[..close];
                    rest = inner.get(close + 1..).unwrap_or("");
                }
                _ => {
                    let close = after.find(char::is_whitespace).unwrap_or(after.len());
                    value = &after[..close];
                    rest = &after[close..];
                }
            }
        }
        if name.eq_ignore_ascii_case(wanted) {
            return Some(value.to_string());
        }
    }
}

struct Head {
    title: String,
    description: String,
    icon: Option<String>,
}

fn parse(html: &str) -> Head {
    let (mut title, mut og_title) = (String::new(), String::new());
    let (mut description, mut og_description) = (String::new(), String::new());
    let mut icon = None;
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        rest = &rest[start + 1..];
        if let Some(comment) = rest.strip_prefix("!--") {
            rest = comment.find("-->").map_or("", |end| &comment[end + 3..]);
            continue;
        }
        let Some(end) = rest.find('>') else { break };
        let tag = &rest[..end];
        rest = &rest[end + 1..];
        let name = tag
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let inner = &tag[name.len().min(tag.len())..];
        match name.as_str() {
            "title" | "script" | "style" => {
                // Lowercasing ASCII keeps the byte positions.
                let close = rest
                    .to_ascii_lowercase()
                    .find(&format!("</{name}"))
                    .unwrap_or(rest.len());
                if name == "title" && title.is_empty() {
                    title = decode(&rest[..close]);
                }
                rest = &rest[close..];
            }
            "meta" => {
                let key = attribute(inner, "property")
                    .or_else(|| attribute(inner, "name"))
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                let content = decode(&attribute(inner, "content").unwrap_or_default());
                match key.as_str() {
                    "description" => description = content,
                    "og:description" => og_description = content,
                    "og:title" => og_title = content,
                    _ => {}
                }
            }
            "link" if icon.is_none() => {
                let rel = attribute(inner, "rel").unwrap_or_default().to_ascii_lowercase();
                if rel.split_whitespace().any(|r| r == "icon" || r == "apple-touch-icon") {
                    icon = attribute(inner, "href").map(|href| href.replace("&amp;", "&"));
                }
            }
            _ => {}
        }
    }
    let first = |a: String, b: String| if a.is_empty() { b } else { a };
    Head {
        title: first(og_title, title).chars().take(300).collect(),
        description: first(description, og_description).chars().take(500).collect(),
        icon,
    }
}

/// Only common picture formats, recognised by their content.
fn image_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [0, 0, 1, 0, ..] => Some("image/x-icon"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

#[tauri::command]
pub async fn fetch_page_info(url: String) -> Result<PageInfo, String> {
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    if !allowed(&url) {
        return Err("This address is not loaded.".into());
    }
    let client = reqwest::Client::builder()
        .dns_resolver(Arc::new(PublicOnly))
        .redirect(redirect::Policy::none())
        .timeout(TIMEOUT)
        // A proxy would resolve names itself and pass the address check.
        .no_proxy()
        .user_agent("SyncroLWS")
        .build()
        .map_err(|e| e.to_string())?;

    let (page_url, body) = get(&client, url, MAX_PAGE, true)
        .await
        .ok_or("The page could not be loaded.")?;
    let head = parse(&String::from_utf8_lossy(&body));
    let icon_url = head
        .icon
        .as_deref()
        .and_then(|href| page_url.join(href).ok())
        .or_else(|| page_url.join("/favicon.ico").ok());
    let mut icon = None;
    if let Some(icon_url) = icon_url {
        if let Some((_, bytes)) = get(&client, icon_url, MAX_ICON, false).await {
            icon = image_type(&bytes).map(|mime_type| Icon {
                mime_type,
                data: base64::engine::general_purpose::STANDARD.encode(&bytes),
            });
        }
    }
    Ok(PageInfo {
        title: head.title,
        description: head.description,
        icon,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_public_internet_is_asked() {
        for url in [
            "file:///etc/passwd",
            "ftp://example.com/",
            "http://localhost/",
            "http://127.0.0.1/",
            "http://2130706433/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/",
            "http://100.64.0.1/",
            "http://[::1]/",
            "http://[fd00::1]/",
            "http://[::ffff:127.0.0.1]/",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()), "{url}");
        }
        for url in ["https://example.com/a", "http://93.184.216.34/", "http://[2606:4700::1]/"] {
            assert!(allowed(&Url::parse(url).unwrap()), "{url}");
        }
    }

    #[test]
    fn reads_the_head_of_a_page() {
        let head = parse(
            "<!-- <title>no</title> --><head><script>'<title>no</title>'</script>\
             <TITLE>Tom &amp; Jerry &#8211; home</TITLE>\
             <meta content=\"A &quot;page&quot;\" name=description>\
             <link rel='shortcut icon' href=/i.png?a=1&amp;b=2></head>",
        );
        assert_eq!(head.title, "Tom & Jerry – home");
        assert_eq!(head.description, "A \"page\"");
        assert_eq!(head.icon.as_deref(), Some("/i.png?a=1&b=2"));
        assert_eq!(parse("<p>&unknown; <b").title, "");
    }
}
