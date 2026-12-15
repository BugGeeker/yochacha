mod auth;
mod backup;
mod bootstrap;
mod collections;
mod creators;
mod db;
mod gallery;
mod http;
mod imports;
mod jobs;
mod media;
mod objects;
mod openapi;
mod origin;
mod state;

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if std::env::args_os().nth(1).is_some_and(|v| v == "openapi") {
        println!("{}", serde_json::to_string_pretty(&openapi::document())?);
        return Ok(());
    }
    bootstrap::run().await
}
