import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { client, password } from "./api.mjs";

export const collection = "00000000-0000-4000-8000-000000000000";
export const asset = (i) =>
  "11111111-0000-4000-8000-" + String(i).padStart(12, "0");

// Metadata-only fixture. No transcoding or storage objects are needed to test ordering.
export async function seedPages(s, count = 1200) {
  const api = client(s.base);
  const login = { username: "pages", password: password() };
  await api("setup", { locale: "en-US", ...login, encrypted: false });
  await api("sessions", login);
  const db = new DatabaseSync(join(s.data, "library.sqlite"));
  db.exec(`
    PRAGMA busy_timeout=5000;
    BEGIN IMMEDIATE;
    INSERT INTO imports(id,owner,request,created,state) SELECT 'batch',id,'r',1,'committed' FROM users;
    INSERT INTO collections(id,owner,title,created,order_mode)
      SELECT '${collection}',id,'长篇',1,'original' FROM users;
    WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<${count - 1})
    INSERT INTO assets(id,owner,batch,name,title,kind,grouping,position,created,visible,width,height)
      SELECT printf('11111111-0000-4000-8000-%012d',i),id,'batch','file','第'||i||'项','image','',i,0,1,640,320+(i%5)*80 FROM seq,users;
    INSERT INTO collection_items(collection,asset,position,original_position)
      SELECT '${collection}',id,${count}-position,position/2 FROM assets;
    COMMIT;
  `);
  db.close();
  return { api, login };
}
