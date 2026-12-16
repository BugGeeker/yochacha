// 自动生成。请修改 Rust 接口并执行 pnpm api:generate。
import type { operations } from "./schema";
import {request, url} from "../runtime/request";
export const listStudios = (signal?: AbortSignal) => request<operations["listStudios"]["responses"][200]["content"]["application/json"]>("GET", "/api/studios", undefined, signal);
export const createStudio = (input: {body: operations["createStudio"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["createStudio"]["responses"][200]["content"]["application/json"]>("POST", "/api/studios", input.body, signal);
export const deleteStudio = (input: {id: operations["deleteStudio"]["parameters"]["path"]["id"]; query?: operations["deleteStudio"]["parameters"]["query"]}, signal?: AbortSignal) => request<operations["deleteStudio"]["responses"][200]["content"]["application/json"]>("DELETE", url("/api/studios/"+encodeURIComponent(String(input.id)),input.query), undefined, signal);
export const renameStudio = (input: {id: operations["renameStudio"]["parameters"]["path"]["id"]; body: operations["renameStudio"]["requestBody"]["content"]["application/json"]}, signal?: AbortSignal) => request<operations["renameStudio"]["responses"][200]["content"]["application/json"]>("PATCH", "/api/studios/"+encodeURIComponent(String(input.id)), input.body, signal);
