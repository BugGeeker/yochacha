use crate::http::error::{Result, bad, conflict};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ring::hmac;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Key {
    pub group: i64,
    pub position: i64,
    pub id: String,
}

// The signed boundary carries an absolute index and total, so a continuation
// needs neither a rank query nor a count. Authorization is checked separately.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Cursor {
    pub key: Key,
    pub start: i64,
    pub total: i64,
    pub revision: i64,
    pub order: String,
    pub before: bool,
}

pub(super) struct Scope<'a> {
    pub collection: &'a str,
    pub grant: Option<&'a str>,
    pub secret: hmac::Key,
}

impl Scope<'_> {
    pub fn encode(&self, cursor: &Cursor) -> String {
        let data = serde_json::to_vec(&(1, self.collection, self.grant, cursor)).unwrap();
        let mac = hmac::sign(&self.secret, &data);
        format!("{}.{}", B64.encode(&data), B64.encode(mac))
    }

    pub fn decode(&self, token: &str, before: bool, revision: i64, order: &str) -> Result<Cursor> {
        let invalid = || bad("分页位置无效");
        if token.len() > 2048 {
            return Err(invalid());
        }
        let (data, mac) = token.split_once('.').ok_or_else(invalid)?;
        let data = B64.decode(data).map_err(|_| invalid())?;
        let mac = B64.decode(mac).map_err(|_| invalid())?;
        hmac::verify(&self.secret, &data, &mac).map_err(|_| invalid())?;
        let (version, collection, grant, cursor): (i64, &str, Option<&str>, Cursor) =
            serde_json::from_slice(&data).map_err(|_| invalid())?;
        if version != 1
            || collection != self.collection
            || grant != self.grant
            || cursor.before != before
        {
            return Err(invalid());
        }
        if cursor.revision != revision || cursor.order != order {
            return Err(conflict("作品集已变更，请刷新"));
        }
        Ok(cursor)
    }
}
