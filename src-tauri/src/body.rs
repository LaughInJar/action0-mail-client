//! The bytes the UI sends with a command (a request's body, a mail, a
//! file). On desktop they're the raw invoke payload. On Android the web
//! view can't pass bytes on, so Tauri's payloads are always JSON there, and
//! the UI sends `{"base64": "…"}` (`withBase64Bodies` in `common.ts`).

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};

/// The bytes that came with a command. An error if they can't be read:
/// going on without them would send empty mail.
pub fn bytes(request: &Request<'_>) -> Result<Vec<u8>, String> {
    read(request.body()).ok_or_else(|| "The content of the request didn't arrive.".into())
}

fn read(body: &InvokeBody) -> Option<Vec<u8>> {
    match body {
        InvokeBody::Raw(bytes) => Some(bytes.clone()),
        // What Tauri makes of bytes when the web view blocks its protocol.
        InvokeBody::Json(Value::Array(numbers)) => numbers
            .iter()
            .map(|number| number.as_u64().and_then(|n| u8::try_from(n).ok()))
            .collect(),
        InvokeBody::Json(json) => STANDARD.decode(json.get("base64")?.as_str()?).ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_raw_bytes() {
        let bytes = vec![0, 104, 255];
        assert_eq!(read(&InvokeBody::Raw(bytes.clone())), Some(bytes));
        assert_eq!(read(&InvokeBody::Raw(vec![])), Some(vec![]));
    }

    #[test]
    fn reads_base64() {
        let body = |text: &str| InvokeBody::Json(json!({ "base64": text }));
        assert_eq!(read(&body("AGj/")), Some(vec![0, 104, 255]));
        assert_eq!(read(&body("aGk=")), Some(b"hi".to_vec()));
        // A GET: there is a body, and it's empty.
        assert_eq!(read(&body("")), Some(vec![]));
    }

    #[test]
    fn reads_number_arrays() {
        assert_eq!(
            read(&InvokeBody::Json(json!([0, 104, 255]))),
            Some(vec![0, 104, 255])
        );
        assert_eq!(read(&InvokeBody::Json(json!([]))), Some(vec![]));
    }

    #[test]
    fn never_takes_something_unreadable_for_empty() {
        for body in [
            json!(null),
            json!({}),
            json!("aGk="),
            json!({ "base64": null }),
            json!({ "base64": "a*k=" }),
            json!([104, 256]),
            json!([104, -1]),
            json!([104, "i"]),
        ] {
            assert_eq!(read(&InvokeBody::Json(body.clone())), None, "{body}");
        }
    }
}
