// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const thumbnailBatchUrl = (input: {query: operations["thumbnailBatch"]["parameters"]["query"]}) => url("/api/assets/thumbnails",input.query);
export const playback = (input: {id: operations["playback"]["parameters"]["path"]["id"]; query?: operations["playback"]["parameters"]["query"]}, signal?: AbortSignal) => request<operations["playback"]["responses"][200]["content"]["application/json"]>("GET", url("/api/assets/"+encodeURIComponent(String(input.id))+"/playback",input.query), undefined, signal);
export const variantUrl = (input: {id: operations["variant"]["parameters"]["path"]["id"]; version: operations["variant"]["parameters"]["path"]["version"]; query?: operations["variant"]["parameters"]["query"]}) => url("/api/assets/"+encodeURIComponent(String(input.id))+"/variants/"+encodeURIComponent(String(input.version)),input.query);
export const mediaTickets = (input: {body: operations["mediaTickets"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["mediaTickets"]["responses"][200]["content"]["application/json"]>("POST", "/api/media/tickets", input.body, signal);
