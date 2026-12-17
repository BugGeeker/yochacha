// Preview and commit deliberately share the same read-only planner. A signed
// snapshot is an optimistic guard, never a substitute for checking ownership.
mod plan;
mod write;

use super::credits::CreditInput;
use crate::{
    auth::User,
    http::error::{Result, bad, conflict},
    state::{App, now},
};
use axum::{Json, extract::State};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use ring::hmac;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct OrganizeMetadata {
    title: String,
    creators: Vec<CreditInput>,
    // Omitted values preserve target metadata. Explicit null clears it.
    #[serde(
        default,
        deserialize_with = "super::metadata::nullable_string",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type=Option<String>)]
    studio_id: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "super::metadata::nullable_string",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type=Option<String>)]
    studio: Option<Option<String>>,
    issue: u32,
    #[serde(
        default,
        deserialize_with = "super::metadata::nullable_string",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(value_type=Option<String>)]
    cover: Option<Option<String>>,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct SplitInfo {
    title: String,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum OrganizeRequest {
    Merge {
        #[serde(rename = "sourceIds")]
        source_ids: Vec<String>,
        #[serde(rename = "targetId")]
        target_id: String,
        metadata: Option<OrganizeMetadata>,
    },
    Move {
        #[serde(rename = "sourceId")]
        source_id: String,
        #[serde(rename = "targetId")]
        target_id: String,
        #[serde(rename = "assetIds")]
        asset_ids: Vec<String>,
        #[serde(rename = "keepSource")]
        keep_source: bool,
    },
    Split {
        #[serde(rename = "sourceId")]
        source_id: String,
        #[serde(rename = "newCollection")]
        new_collection: SplitInfo,
        #[serde(rename = "assetIds")]
        asset_ids: Vec<String>,
        #[serde(rename = "keepSource")]
        keep_source: bool,
    },
}

#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct OrganizeCommit {
    request: OrganizeRequest,
    preview_token: String,
    operation_id: String,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrganizeCount {
    #[schema(required)]
    id: Option<String>,
    title: String,
    creators: Vec<String>,
    /// Fingerprint of stored state before applying edits, independent of selection.
    snapshot: String,
    before: usize,
    after: usize,
    recipients: usize,
    removes_cover: bool,
}

#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrganizePreview {
    preview_token: String,
    counts: Vec<OrganizeCount>,
    added_count: usize,
    overlap_count: usize,
    removed_collection_ids: Vec<String>,
    target_recipient_count: usize,
    target_recipients: Vec<String>,
    target: plan::OrganizeInfo,
}

#[derive(Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(super) struct OrganizeResult {
    target_id: String,
    target_count: usize,
    added_count: usize,
    removed_collection_ids: Vec<String>,
    revisions: std::collections::BTreeMap<String, i64>,
}

fn digest(value: &impl Serialize) -> Result<Vec<u8>> {
    let json = serde_json::to_vec(value).map_err(|_| bad("请求参数无效"))?;
    Ok(Sha256::digest(json).to_vec())
}

fn changed() -> crate::http::error::Error {
    conflict("整理预览已失效，请重新核对")
}

fn signature(u: &User, deadline: i64, shape: &[u8]) -> Vec<u8> {
    let mut data = b"organize/v1/".to_vec();
    data.extend(deadline.to_be_bytes());
    data.extend(shape);
    hmac::sign(&u.page_key(), &data).as_ref().to_vec()
}

#[utoipa::path(post,path="/collections/organize/preview",operation_id="previewCollectionOrganize",
 request_body=OrganizeRequest,responses((status=200,body=OrganizePreview)))]
pub(super) async fn preview(
    State(app): State<App>,
    u: User,
    Json(req): Json<OrganizeRequest>,
) -> Result<Json<OrganizePreview>> {
    let mut tx = app.db.begin().await?;
    let mut p = plan::build(&mut tx, &u, &req).await?;
    let deadline = now() + 900;
    p.view.preview_token = format!(
        "{}.{}",
        deadline,
        B64.encode(signature(&u, deadline, &p.shape))
    );
    u.check()?;
    Ok(Json(p.view))
}

#[utoipa::path(post,path="/collections/organize/commit",operation_id="commitCollectionOrganize",
 request_body=OrganizeCommit,responses((status=200,body=OrganizeResult),(status=409,description="Preview changed")))]
pub(super) async fn commit(
    State(app): State<App>,
    u: User,
    Json(input): Json<OrganizeCommit>,
) -> Result<Json<OrganizeResult>> {
    let OrganizeCommit {
        request,
        operation_id,
        preview_token,
    } = input;
    let operation = uuid::Uuid::parse_str(&operation_id).map_err(|_| bad("请求参数无效"))?;
    if preview_token.len() > 128 {
        return Err(bad("请求参数无效"));
    }
    let hash = digest(&(&request, &preview_token))?;
    let _gate = app.gate.lock().await;
    let mut tx = app.transaction().await?;
    u.check()?;
    let ts = now();
    // Check the receipt before loading the sources. A successful merge
    // already removed them. Identical retries survive a lost HTTP response.
    if let Some((saved, result)) = sqlx::query_as::<_, (Vec<u8>, String)>(
        "SELECT digest,result FROM organize_receipts WHERE owner=? AND operation IN (?,?) AND expires>?",
    )
    .bind(&u.id)
    .bind(operation.to_string())
    .bind(operation.simple().to_string())
    .bind(ts)
    .fetch_optional(&mut *tx)
    .await?
    {
        if hash != saved {
            return Err(changed());
        }
        return Ok(Json(serde_json::from_str(&result).map_err(|_| changed())?));
    }
    let (expiry, mac) = preview_token.split_once('.').ok_or_else(changed)?;
    let expiry = expiry.parse::<i64>().map_err(|_| changed())?;
    if expiry <= ts {
        return Err(changed());
    }
    let p = plan::build(&mut tx, &u, &request).await?;
    let mac = B64.decode(mac).map_err(|_| changed())?;
    use subtle::ConstantTimeEq;
    if !bool::from(signature(&u, expiry, &p.shape).ct_eq(&mac)) {
        return Err(changed());
    }
    let result = write::apply(&mut tx, &u, &request, p).await?;
    sqlx::query("DELETE FROM organize_receipts WHERE expires<=?")
        .bind(ts)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO organize_receipts(owner,operation,digest,result,expires) VALUES(?,?,?,?,?)",
    )
    .bind(&u.id)
    .bind(operation.to_string())
    .bind(hash)
    .bind(serde_json::to_string(&result).map_err(|_| changed())?)
    .bind(ts + 86400)
    .execute(&mut *tx)
    .await?;
    u.check()?;
    tx.commit().await?;
    Ok(Json(result))
}
